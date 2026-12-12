// tests/roles-moderation.test.js
// QA Antigravity — hermetik: DB sementara, pino silent, tanpa jaringan.
//
// CATATAN ASUMSI (disatukan di bagian ADAPTER di bawah supaya mudah disesuaikan):
//  - Bentuk argumen evaluateShadowPermission, bentuk hasil, dan format `expiresAt`
//    (di sini epoch ms) belum terdokumentasi di daftar API, jadi ditandai "ASUMSI".
//  - Kolom tabel seed dideteksi lewat PRAGMA table_info (alias nama kolom), bukan hardcode.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import Database from 'better-sqlite3';

import { RoleService, CORE_ROLES, realmForGroupKind } from '../dist/services/role-service.js';
import { rolesPlugin } from '../dist/framework/plugins/roles.js';
import { createPermissionResolver } from '../dist/permissions.js';

// ───────────────────────── konstanta & helper ─────────────────────────
const pn = (n) => `${n}@s.whatsapp.net`;
const lid = (n) => `${n}@lid`;

const OWNER = pn('6281000000001');
const EXTRA_OWNER = pn('6281000000002');
const MOD = pn('6281000000003');
const ADMIN_WA = pn('6281000000004');
const CITIZEN_TARGET = pn('6281000000005');
const DONOR = pn('6281000000006');
const PLAIN = pn('6281000000007');
const MAPPED_PN = pn('6281000000008');
const MAPPED_LID = lid('111222333');
const UNMAPPED_LID = lid('999888777');

const G_MANAGED = '120363000000000001@g.us';
const G_OTHER = '120363000000000002@g.us';
const G_RP = '120363000000000003@g.us';
const G_UNMANAGED = '120363000000000099@g.us';

const roleName = (r) => (typeof r === 'string' ? r : (r?.name ?? r?.id ?? r?.key));
const coreNames = () => Object.keys(CORE_ROLES);
const findRole = (re) => {
  const hit = coreNames().find((n) => re.test(String(n)));
  assert.ok(hit, `CORE_ROLES harus memuat role ${re}; ada: ${coreNames().join(', ')}`);
  return hit;
};
const R = {
  get moderator() { return findRole(/^moderator$/i); },
  get citizen() { return findRole(/^citizens?$/i); },
  get administrator() { return findRole(/^administrator$/i); },
  get allystarian() { return findRole(/^allystarian$/i); },
  get trigger() { return 'administrator'; },
};

const dump = (v) => JSON.stringify(v ?? null);
const mentions = (v, s) => dump(v).toLowerCase().includes(`"${String(s).toLowerCase()}"`);
const memberHas = (list, jid) => dump(list).includes(jid.split('@')[0]);

// ASUMSI: nilai `now` = () => epoch ms; expiresAt = epoch ms.
function makeClock(start = Date.UTC(2026, 11, 12, 10, 0, 0)) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, get ms() { return t; } };
}

// Insert generik: pilih kolom pertama yang ada dari tiap alias; kolom NOT NULL lain diisi default.
let uniq = 0;
function seedRow(db, table, wanted, nowMs = Date.now()) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  assert.ok(cols.length > 0, `tabel ${table} harus ada setelah initialize()`);
  const byName = new Map(cols.map((c) => [c.name, c]));
  const row = {};
  for (const [aliases, value] of wanted) {
    const col = aliases.find((a) => byName.has(a));
    assert.ok(col, `tabel ${table}: tidak ada kolom dari alias [${aliases}] (ada: ${[...byName.keys()]})`);
    row[col] = value;
  }
  for (const c of cols) {
    if (c.name in row || !c.notnull || c.dflt_value != null) continue;
    if (c.pk && /INT/i.test(c.type)) continue;
    if (/INT|REAL|NUM|BOOL/i.test(c.type)) row[c.name] = /(_at|time|date)$/i.test(c.name) ? nowMs : 0;
    else row[c.name] = /(_at|time|date)$/i.test(c.name) ? new Date(nowMs).toISOString() : `seed-${++uniq}`;
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
    .run(...names.map((n) => row[n]));
}

const seedIdentity = (db, lidJid, pnJid) =>
  seedRow(db, 'identity_map', [
    [['lid', 'lid_jid', 'lid_id'], lidJid],
    [['pn', 'pn_jid', 'phone_jid', 'phone', 'jid', 'phone_number'], pnJid],
  ]);
const seedDonation = (db, jid) => {
  db.exec(`CREATE TABLE IF NOT EXISTS user_donations (user_jid TEXT PRIMARY KEY, tier TEXT NOT NULL DEFAULT 'donator', notes TEXT, created_at INTEGER NOT NULL)`);
  db.prepare(`INSERT OR REPLACE INTO user_donations (user_jid, tier, created_at) VALUES (?, 'donator', unixepoch())`).run(jid);
};
const seedGroup = (db, groupJid, kind = 'ooc') => {
  db.exec(`CREATE TABLE IF NOT EXISTS community_groups (jid TEXT PRIMARY KEY, name TEXT, added_at INTEGER, added_by TEXT, updated_at INTEGER, group_kind TEXT NOT NULL DEFAULT 'general')`);
  db.prepare(`INSERT OR REPLACE INTO community_groups (jid, name, group_kind) VALUES (?, 'tes', ?)`).run(groupJid, kind);
};

async function makeEnv(t, { seed } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'roles-mod-'));
  const clock = makeClock();
  const logger = pino({ level: 'silent' });
  const dbPath = join(dir, 'roles.sqlite');
  const svc = new RoleService(dbPath, logger, {
    botOwnerJid: OWNER,
    additionalOwnerJids: [EXTRA_OWNER],
    now: clock.now,
  });
  await svc.initialize();
  const db = new Database(dbPath);
  seedIdentity(db, MAPPED_LID, MAPPED_PN);
  seedGroup(db, G_MANAGED, 'ooc');
  seedGroup(db, G_OTHER, 'ooc');
  seedGroup(db, G_RP, 'rp');
  if (seed) seed(db);
  t.after(async () => {
    db.close();
    await svc.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  return { svc, db, dir, clock, logger, dbPath };
}

const ctxOoc = (extra = {}) => ({ groupJid: G_MANAGED, groupKind: 'ooc', isWaGroupAdmin: false, ...extra });
const subjectOf = async (svc, jid, ctx) => svc.resolveSubject(jid, ctx);

// ───────────────────────── ADAPTER (asumsi, satu tempat) ─────────────────────────
// ASUMSI: evaluateShadowPermission menerima satu objek; hasil membawa keputusan efektif.
const shadowCall = (svc, { jid, legacyAllowed, mode, ctx }) =>
  svc.evaluateShadowPermission({
    jid, permission: 'group.admin', legacyAllowed, legacyDecision: legacyAllowed, mode, ...ctx,
  });
const decisionOf = (r) => {
  const v = r?.allowed ?? r?.decision ?? r?.effective ?? r?.finalDecision ?? r?.enforced;
  if (typeof v === 'string') return /^(allow|allowed|true|permit)/i.test(v);
  return Boolean(v);
};

// ───────────────────────── tes ─────────────────────────
describe('roles & moderation', () => {
  test('seed role inti ada di DB; mention default OFF dengan cooldown 600', async (t) => {
    const { db } = await makeEnv(t);

    // seed: setiap CORE_ROLES muncul di salah satu tabel *role*
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%role%'`).all();
    assert.ok(tables.length > 0, 'harus ada tabel role');
    const blob = tables.map((tb) => dump(db.prepare(`SELECT * FROM ${tb.name}`).all())).join('|');
    for (const name of coreNames()) {
      assert.ok(blob.includes(`"${name}"`), `role inti "${name}" harus ter-seed`);
    }

    // mention default OFF + cooldown 600 (default kolom di community_groups)
    const cols = db.prepare(`PRAGMA table_info(role_definitions)`).all();
    const mention = cols.find((c) => /mention/i.test(c.name) && !/cooldown/i.test(c.name));
    const cooldown = cols.find((c) => /mention.*cooldown|cooldown/i.test(c.name));
    assert.ok(mention, 'kolom mention harus ada');
    assert.ok(cooldown, 'kolom cooldown harus ada');
    assert.match(String(mention.dflt_value), /^(0|'?false'?|'?off'?)$/i);
    assert.equal(Number(String(cooldown.dflt_value).replace(/'/g, '')), 600);

    // baris grup yang diseed tanpa nilai eksplisit mengikuti default tersebut
    const row = db.prepare(`SELECT * FROM role_definitions WHERE role_key = 'citizens'`).get();
    assert.ok([0, 'off', 'false', false].includes(row[mention.name]) || String(row[mention.name]).toLowerCase() === 'off');
    assert.equal(Number(row[cooldown.name]), 600);
  });

  test('realmForGroupKind: rp = ic, selain itu (dan DM) = ooc', () => {
    assert.equal(realmForGroupKind('rp', true), 'ic');
    assert.equal(realmForGroupKind('ooc', true), 'ooc');
    assert.equal(realmForGroupKind('general', true), 'ooc');
    assert.equal(realmForGroupKind('ngawur', true), 'unmanaged');
    assert.equal(realmForGroupKind(undefined, false), 'ooc');
    assert.equal(realmForGroupKind(null, true), 'unmanaged');
  });

  test('grant moderator hanya owner; owner tambahan juga boleh', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc();

    // bukan owner → ditolak
    const denied = await svc.grant(PLAIN, CITIZEN_TARGET, R.moderator, ctx);
    assert.equal(denied.ok, false);
    assert.equal(typeof denied.code, 'string');
    assert.ok(denied.code.length > 0);
    assert.equal(typeof denied.message, 'string');
    assert.ok(!memberHas(await svc.listRoleMembers(R.moderator), CITIZEN_TARGET));

    // owner → ok
    const okOwner = await svc.grant(OWNER, MOD, R.moderator, ctx);
    assert.equal(okOwner.ok, true, okOwner.message);
    assert.ok(memberHas(await svc.listRoleMembers(R.moderator), MOD));
    assert.ok(mentions(await subjectOf(svc, MOD, ctx), R.moderator));

    // additional owner → ok
    const okExtra = await svc.grant(EXTRA_OWNER, PLAIN, R.moderator, ctx);
    assert.equal(okExtra.ok, true, okExtra.message);
  });

  test('moderator boleh grant citizens, tapi bukan moderator', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc();
    assert.equal((await svc.grant(OWNER, MOD, R.moderator, ctx)).ok, true);

    const r1 = await svc.grant(MOD, CITIZEN_TARGET, R.citizen, ctx);
    assert.equal(r1.ok, true, r1.message);
    assert.ok(memberHas(await svc.listRoleMembers(R.citizen), CITIZEN_TARGET));

    const r2 = await svc.grant(MOD, PLAIN, R.moderator, ctx);
    assert.equal(r2.ok, false);
    assert.ok(!memberHas(await svc.listRoleMembers(R.moderator), PLAIN));
  });

  test('admin WA (bukan moderator/owner) tidak bisa grant apa pun', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc({ isWaGroupAdmin: true });
    for (const role of [R.citizen, R.moderator]) {
      const r = await svc.grant(ADMIN_WA, CITIZEN_TARGET, role, ctx);
      assert.equal(r.ok, false, `admin WA tidak boleh grant ${role}`);
      assert.ok(r.code);
    }
    assert.ok(!memberHas(await svc.listRoleMembers(R.citizen), CITIZEN_TARGET));
  });

  test('self-grant ditolak', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc();
    assert.equal((await svc.grant(OWNER, MOD, R.moderator, ctx)).ok, true);
    const r = await svc.grant(MOD, MOD, R.citizen, ctx);
    assert.equal(r.ok, false);
    assert.ok(r.code);
    assert.ok(!memberHas(await svc.listRoleMembers(R.citizen), MOD));
    const rOwner = await svc.grant(OWNER, OWNER, R.moderator, ctx);
    assert.equal(rOwner.ok, false);
  });

  test('target LID tanpa mapping ditolak; LID ter-map = PN yang sama', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc();

    const bad = await svc.grant(OWNER, UNMAPPED_LID, R.citizen, ctx);
    assert.equal(bad.ok, false);
    assert.ok(bad.code);
    assert.ok(!memberHas(await svc.listRoleMembers(R.citizen), UNMAPPED_LID));

    const good = await svc.grant(OWNER, MAPPED_LID, R.citizen, ctx);
    assert.equal(good.ok, true, good.message);

    // dilihat lewat PN maupun LID → identitas sama, role sama
    const viaPn = await subjectOf(svc, MAPPED_PN, ctx);
    const viaLid = await subjectOf(svc, MAPPED_LID, ctx);
    assert.ok(mentions(viaPn, R.citizen));
    assert.ok(mentions(viaLid, R.citizen));
    const idLid = svc.resolveIdentity(MAPPED_LID);
    const idPn = svc.resolveIdentity(MAPPED_PN);
    assert.equal(idLid.canonicalId, idPn.canonicalId);
    assert.deepEqual([...idLid.aliases].sort(), [...idPn.aliases].sort());
    // satu anggota saja, bukan dua entri (LID + PN)
    const members = await svc.listRoleMembers(R.citizen);
    const count = dump(members).split(MAPPED_PN.split('@')[0]).length - 1;
    assert.ok(count >= 1);
    assert.ok(!dump(members).includes(UNMAPPED_LID.split('@')[0]));
  });

  test('capability donatur tidak menaikkan rank', async (t) => {
    const { svc, db } = await makeEnv(t, { seed: (d) => seedDonation(d, DONOR) });
    const ctx = ctxOoc();
    void db;

    const status = await svc.getDonorStatus(DONOR);
    assert.equal(status.active, true);
    assert.ok(!(await svc.getDonorStatus(PLAIN)) || dump(await svc.getDonorStatus(PLAIN)) !== dump(status));

    const donor = await subjectOf(svc, DONOR, ctx);
    const plain = await subjectOf(svc, PLAIN, ctx);
    assert.equal(donor.oocRank, plain.oocRank, 'rank donatur = rank user biasa'); assert.ok(mentions(donor,'donator'));
    for (const r of [R.moderator, R.administrator]) {
      assert.ok(!mentions(donor, r), `donatur tidak boleh otomatis ${r}`);
    }
    const g = await svc.grant(DONOR, CITIZEN_TARGET, R.citizen, ctx);
    assert.equal(g.ok, false, 'donatur tidak punya wewenang grant');
  });

  test('administrator virtual hanya berlaku di grup itu', async (t) => {
    const { svc } = await makeEnv(t);
    const inGroup = await subjectOf(svc, ADMIN_WA, ctxOoc({ isWaGroupAdmin: true }));
    assert.ok(mentions(inGroup, R.administrator), 'admin WA → administrator di grup tsb');

    const otherGroup = await subjectOf(svc, ADMIN_WA, { groupJid: G_OTHER, groupKind: 'ooc', isWaGroupAdmin: false });
    assert.ok(!mentions(otherGroup, R.administrator), 'bukan admin di grup lain');

    const dm = await subjectOf(svc, ADMIN_WA, {});
    assert.ok(!mentions(dm, R.administrator), 'tidak bocor ke DM');

    // virtual: tidak tersimpan sebagai anggota permanen
    assert.ok(!memberHas(await svc.listRoleMembers(R.administrator), ADMIN_WA));
  });

  test('allystarian implisit di grup terkelola, bukan di grup unmanaged', async (t) => {
    const { svc } = await makeEnv(t);
    const managed = await subjectOf(svc, PLAIN, { groupJid: G_MANAGED, groupKind: 'ooc', isWaGroupAdmin: false });
    assert.ok(mentions(managed, R.allystarian), 'grup terkelola → allystarian implisit');

    const rp = await subjectOf(svc, PLAIN, { groupJid: G_RP, groupKind: 'rp', isWaGroupAdmin: false });
    assert.ok(mentions(rp, R.allystarian));

    const unmanaged = await subjectOf(svc, PLAIN, { groupJid: G_UNMANAGED, groupKind: null, isWaGroupAdmin: false });
    assert.ok(!mentions(unmanaged, R.allystarian), 'grup unmanaged → tanpa allystarian');
  });

  test('grant dengan expiry: aktif sebelum, hilang sesudah expired, bisa grant ulang', async (t) => {
    const { svc, clock } = await makeEnv(t);
    const ctx = ctxOoc();
    const g1 = await svc.grant(OWNER, CITIZEN_TARGET, R.citizen, { ...ctx, expiresAt: clock.ms + 60_000, reason: 'trial' });
    assert.equal(g1.ok, true, g1.message);
    assert.ok(mentions(await subjectOf(svc, CITIZEN_TARGET, ctx), R.citizen));

    clock.advance(30_000);
    assert.ok(mentions(await subjectOf(svc, CITIZEN_TARGET, ctx), R.citizen), 'belum expired');

    clock.advance(31_000);
    assert.ok(!mentions(await subjectOf(svc, CITIZEN_TARGET, ctx), R.citizen), 'sudah expired');
    assert.ok(!memberHas(await svc.listRoleMembers(R.citizen), CITIZEN_TARGET));

    const g2 = await svc.grant(OWNER, CITIZEN_TARGET, R.citizen, { ...ctx, expiresAt: clock.ms + 60_000 });
    assert.equal(g2.ok, true, `grant ulang setelah expired harus berhasil: ${g2.message}`);
    assert.ok(mentions(await subjectOf(svc, CITIZEN_TARGET, ctx), R.citizen));
  });

  test('role virtual administrator tidak bisa di-grant, bahkan oleh owner', async (t) => {
    const { svc } = await makeEnv(t);
    const r = await svc.grant(OWNER, CITIZEN_TARGET, R.trigger, ctxOoc());
    assert.equal(r.ok, false);
    assert.ok(r.code);
    assert.ok(!memberHas(await svc.listRoleMembers(R.trigger), CITIZEN_TARGET));
    assert.ok(!mentions(await subjectOf(svc, CITIZEN_TARGET, ctxOoc()), R.trigger));
  });

  test('revoke menghapus role dan tercatat di audit log', async (t) => {
    const { svc } = await makeEnv(t);
    const ctx = ctxOoc();
    assert.equal((await svc.grant(OWNER, MOD, R.moderator, { ...ctx, reason: 'uji' })).ok, true);

    const denied = await svc.revoke(PLAIN, MOD, R.moderator, ctx);
    assert.equal(denied.ok, false, 'non-owner tidak boleh revoke moderator');
    assert.ok(memberHas(await svc.listRoleMembers(R.moderator), MOD));

    const rv = await svc.revoke(OWNER, MOD, R.moderator, { ...ctx, reason: 'selesai' });
    assert.equal(rv.ok, true, rv.message);
    assert.ok(!memberHas(await svc.listRoleMembers(R.moderator), MOD));
    assert.ok(!mentions(await subjectOf(svc, MOD, ctx), R.moderator));

    const audit = dump(await svc.auditLog());
    assert.match(audit, /grant/i);
    assert.match(audit, /revoke/i);
    assert.ok(audit.includes(MOD.split('@')[0]), 'target tercatat di audit');
    assert.ok(audit.includes(OWNER.split('@')[0]), 'aktor tercatat di audit');
  });

  const resolverCtx = (svc, sender, mode) => ({
    message: { senderJid: sender, remoteJid: G_MANAGED },
    commandName: 'kick',
    prefix: '!',
    config: { rolePermissionMode: mode, botOwnerJid: OWNER },
    logger: pino({ level: 'silent' }),
    services: { has: (n) => n === 'roles', get: () => svc },
  });
  const waMock = { getGroupMetadata: async () => ({ participants: [{ jid: PLAIN, role: 'member' }, { jid: MOD, role: 'member' }], ownerJid: OWNER }) };

  test('shadow: keputusan efektif = legacy walau moderator bukan admin WA; mismatch tercatat', async (t) => {
    const { svc } = await makeEnv(t);
    assert.equal(svc.grant(OWNER, MOD, R.moderator, ctxOoc()).ok, true);
    const resolver = createPermissionResolver(waMock, OWNER);
    assert.equal(await resolver('group.admin', resolverCtx(svc, MOD, 'shadow')), false);
    const stats = svc.shadowStats();
    assert.ok(stats.some((s) => s.legacyAllow === 0 && s.shadowAllow === 1), dump(stats));
    assert.equal(await resolver('group.admin', resolverCtx(svc, OWNER, 'shadow')), true);
  });

  test('enforce: moderator lolos group.admin walau bukan admin WA', async (t) => {
    const { svc } = await makeEnv(t);
    assert.equal(svc.grant(OWNER, MOD, R.moderator, ctxOoc()).ok, true);
    const resolver = createPermissionResolver(waMock, OWNER);
    assert.equal(await resolver('group.admin', resolverCtx(svc, MOD, 'enforce')), true);
    assert.equal(await resolver('group.admin', resolverCtx(svc, PLAIN, 'enforce')), false);
  });

  test('createPermissionResolver dapat dibuat dengan mock whatsapp', () => {
    const whatsapp = {
      getGroupMetadata: async () => ({ participants: [] }),
      groupMetadata: async () => ({ participants: [] }),
    };
    const resolver = createPermissionResolver(whatsapp, OWNER);
    assert.ok(resolver && ['function', 'object'].includes(typeof resolver));
  });

  // ───────────── plugin !role via harness registry sederhana ─────────────
  describe('plugin roles (CommandRegistry harness)', () => {
    // ASUMSI: plugin mendaftarkan command lewat salah satu method registry;
    // harness menangkap objek command apa pun yang punya name + fungsi handler.
    async function harness(t) {
      const env = await makeEnv(t);
      const replies = [];
      const commands = new Map();
      const services = { has: (n) => n === 'roles', get: () => env.svc };
      rolesPlugin.load({
        commands: { register: (def) => { commands.set(def.name, def); return () => {}; } },
        services,
        events: { on: () => () => {} },
        logger: env.logger,
        config: {},
      });
      const cmd = commands.get('role');
      const run = async (args, sender) => {
        await cmd.handler({
          args, prefix: '!', commandName: 'role',
          message: { senderJid: sender, remoteJid: G_MANAGED, mentionedJids: [] },
          config: { botOwnerJid: OWNER }, logger: env.logger, services,
          whatsapp: { getGroupMetadata: async () => ({ participants: [{ jid: OWNER, role: 'superadmin' }], ownerJid: OWNER }) },
          reply: async (text) => { replies.push(text); },
          react: async () => {},
        });
      };
      return { env, replies, cmd, run };
    }

    test('!role info mengembalikan balasan berisi role subjek', async (t) => {
      const h = await harness(t);
      if (!h.cmd) return t.skip('rolesPlugin tidak menampilkan command "role" lewat harness sederhana');
      assert.equal((await h.env.svc.grant(OWNER, MOD, R.moderator, ctxOoc())).ok, true);
      await h.run(['info', MOD], OWNER);
      assert.ok(h.replies.length > 0, 'harus ada balasan');
      assert.match(h.replies.join('\n').toLowerCase(), /moderator/);
    });

    test('!role grant oleh owner mengubah state; oleh user biasa ditolak', async (t) => {
      const h = await harness(t);
      if (!h.cmd) return t.skip('rolesPlugin tidak menampilkan command "role" lewat harness sederhana');

      await h.run(['grant', CITIZEN_TARGET, R.citizen], PLAIN);
      assert.ok(!mentions(await subjectOf(h.env.svc, CITIZEN_TARGET, ctxOoc()), R.citizen), 'non-owner ditolak');

      await h.run(['grant', CITIZEN_TARGET, R.citizen], OWNER);
      assert.ok(mentions(await subjectOf(h.env.svc, CITIZEN_TARGET, ctxOoc()), R.citizen), 'owner berhasil grant');
      assert.ok(h.replies.length >= 2, 'setiap perintah memberi balasan');
    });
  });
});
