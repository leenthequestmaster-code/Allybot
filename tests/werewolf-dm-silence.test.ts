/**
 * Regresi: aksi DM Werewolf tidak boleh ditelan diam-diam.
 *
 * Laporan member 16 Des 2026: DM vote/kill/terawang kadang tidak direspons
 * bot dan suara tidak masuk, hanya pada beberapa orang. Penyebab: sesi tidak
 * ditemukan untuk pengirim (pasangan identitas LID/nomor belum tercatat,
 * identitas join beda bentuk dengan DM) atau fase aksi sudah lewat — dua
 * jalur itu sebelumnya return handled:false tanpa balasan dan tanpa log.
 *
 * Perbaikan yang dikunci tes ini:
 * 1. Aksi eksplisit tanpa sesi dikenal -> balasan jujur + dmFailureReason.
 * 2. Angka polos tanpa sesi -> tetap tidak ditangani (obrolan biasa ke AI).
 * 3. Pemain dikenal, fase aksi DM tidak berjalan -> balasan fase selesai.
 * 4. Pasangan LID<->nomor dari participant/participantAlt (dan bentuk DM
 *    remoteJid/remoteJidAlt) dikenali dan tercatat ke identity_map.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CoreMessage,
  PluginContext,
  WhatsAppPort,
} from '../src/framework/contracts.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import { createArcadePlugin } from '../src/framework/plugins/arcade.js';
import { identityPairFromJids } from '../src/whatsapp.js';
import { GatekeeperService } from '../src/services/gatekeeper-service.js';

const GROUP = '120363000888@g.us';
const JID = {
  host: '6282220001@s.whatsapp.net',
  p2: '6282220002@s.whatsapp.net',
  p3: '6282220003@s.whatsapp.net',
  p4: '6282220004@s.whatsapp.net',
  p5: '6282220005@s.whatsapp.net',
  stranger: '6282220999@s.whatsapp.net',
} as const;
const NAMES: Record<keyof typeof JID, string> = {
  host: 'Andi',
  p2: 'Budi',
  p3: 'Citra',
  p4: 'Dewi',
  p5: 'Eka',
  stranger: 'Orang Asing',
};

describe('Werewolf DM tidak diam (dispatchDirectMessageAction)', () => {
  let dir: string;
  let service: ArcadeService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'allybot-ww-dm-silence-'));
    service = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
  });

  afterEach(() => {
    service.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  test('aksi eksplisit tanpa sesi dikenal dibalas jujur, bukan diam', async () => {
    for (const text of ['vote 3', 'kill 2', 'terawang 4', 'lindungi 1', '!ww skip', 'peranku']) {
      const out = await service.dispatchDirectMessageAction({
        senderJid: JID.stranger,
        text,
        renderPng: false,
      });
      assert.equal(out.handled, true, `"${text}" harus ditangani`);
      assert.equal(out.dmFailureReason, 'ww_dm_no_session', `"${text}" reason`);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /tidak tercatat/);
      assert.equal(out.groupJid, undefined);
    }
  });

  test('angka polos dan obrolan biasa tanpa sesi tetap tidak ditangani', async () => {
    for (const text of ['3', '#3', 'halo', 'skip', 'cek', 'kartu']) {
      const out = await service.dispatchDirectMessageAction({
        senderJid: JID.stranger,
        text,
        renderPng: false,
      });
      assert.equal(out.handled, false, `"${text}" tidak boleh dibajak`);
      assert.equal(out.dmFailureReason, undefined);
    }
  });

  async function openLobbyWithFivePlayers(): Promise<void> {
    const start = await service.startGame({
      groupJid: GROUP,
      gameType: 'werewolf',
      hostJid: JID.host,
      hostName: NAMES.host,
      customConfig: { seed: 7, minDiscussionMs: 0 },
      renderPng: false,
    });
    assert.equal(start.result?.success, true, start.result?.error);
    for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
      const join = await service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'JOIN', playerJid: JID[who], payload: { playerName: NAMES[who] } },
      });
      assert.equal(join.result?.success, true, join.result?.error);
    }
  }

  test('pemain dikenal mengirim aksi saat fase DM tidak berjalan dibalas fase selesai', async () => {
    await openLobbyWithFivePlayers();
    // Masih lobi: belum ada fase aksi DM.
    for (const text of ['vote 3', '3']) {
      const out = await service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text,
        renderPng: false,
      });
      assert.equal(out.handled, true, `"${text}" harus ditangani`);
      assert.equal(out.dmFailureReason, 'ww_dm_phase_closed', `"${text}" reason`);
      assert.equal(out.groupJid, GROUP);
      assert.match(out.result?.error ?? '', /tidak tercatat/);
    }
  });

  test('obrolan biasa pemain dikenal tetap tidak ditangani', async () => {
    await openLobbyWithFivePlayers();
    const out = await service.dispatchDirectMessageAction({
      senderJid: JID.p2,
      text: 'halo bot',
      renderPng: false,
    });
    assert.equal(out.handled, false);
  });

  test('identitas LID pemain dikenali setelah pasangan tercatat (alias resolver)', async () => {
    await openLobbyWithFivePlayers();
    const lid = '100000000000777@lid';
    // Belum ada pasangan: DM aksi dari LID tidak menemukan sesi.
    const before = await service.dispatchDirectMessageAction({
      senderJid: lid,
      text: 'vote 3',
      renderPng: false,
    });
    assert.equal(before.dmFailureReason, 'ww_dm_no_session');

    // Pasangan tercatat (seperti yang dilakukan transport dari
    // participant/participantAlt): DM yang sama kini menemukan sesi.
    service.setIdentityAliasResolver((jid) =>
      jid === lid ? [lid, JID.p2] : jid === JID.p2 ? [JID.p2, lid] : [jid],
    );
    const after = await service.dispatchDirectMessageAction({
      senderJid: lid,
      text: 'vote 3',
      renderPng: false,
    });
    assert.equal(after.dmFailureReason, 'ww_dm_phase_closed');
    assert.equal(after.groupJid, GROUP);
  });
});

describe('Werewolf DM tidak diam (plugin message.received)', () => {
  test('DM aksi dari pengirim tak dikenal menerima balasan jujur; angka polos tidak', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-dm-plugin-'));
    const service = new ArcadeService({
      dbPath: join(dir, 'arcade.sqlite'),
      enableAutoTimers: false,
    });
    const dms: Array<[string, string]> = [];
    const whatsapp = {
      isConnected: true,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      sendText: async (to: string, text: string) => {
        dms.push([to, text]);
      },
    } as unknown as WhatsAppPort;
    const handlers: Array<(message: CoreMessage) => Promise<void> | void> = [];
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const plugin = createArcadePlugin(whatsapp, { service });
    await plugin.load?.({
      logger,
      config: { commandPrefix: '!' },
      events: {
        on: (event: string, handler: (message: CoreMessage) => Promise<void> | void) => {
          if (event === 'message.received') handlers.push(handler);
        },
      },
      commands: { register: () => undefined },
      services: { has: () => false, get: () => undefined },
      messageGates: {},
    } as unknown as PluginContext);

    const dm = async (text: string): Promise<void> => {
      const message = {
        id: `MSG-${text}`,
        remoteJid: JID.stranger,
        senderJid: JID.stranger,
        pushName: NAMES.stranger,
        text,
        timestamp: Date.now(),
        fromMe: false,
      } as CoreMessage;
      for (const handler of handlers) await handler(message);
    };

    await dm('vote 3');
    assert.equal(dms.length, 1);
    assert.equal(dms[0][0], JID.stranger);
    assert.match(dms[0][1], /tidak tercatat/);

    await dm('3');
    assert.equal(dms.length, 1, 'angka polos tidak boleh dibalas sebagai aksi game');

    service.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('pasangan identitas LID<->nomor dari kunci pesan', () => {
  const LID = '100000000000001@lid';
  const PN = '6289900000001@s.whatsapp.net';

  test('participant LID + participantAlt nomor dikenali', () => {
    assert.deepEqual(identityPairFromJids(LID, PN), { lidJid: LID, phoneJid: PN });
  });

  test('bentuk terbalik (nomor + LID) dikenali', () => {
    assert.deepEqual(identityPairFromJids(PN, LID), { lidJid: LID, phoneJid: PN });
  });

  test('bukan pasangan LID/nomor ditolak', () => {
    assert.equal(identityPairFromJids(PN, '6289900000002@s.whatsapp.net'), undefined);
    assert.equal(identityPairFromJids('120363000000099@g.us', PN), undefined);
    assert.equal(identityPairFromJids(LID, undefined), undefined);
    assert.equal(identityPairFromJids(undefined, undefined), undefined);
  });

  test('pasangan tercatat ke identity_map gatekeeper dan terbaca sebagai alias', () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-identity-pair-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;
    const gatekeeper = new GatekeeperService(join(dir, 'gatekeeper.sqlite'), logger);
    const pair = identityPairFromJids(LID, PN);
    assert.ok(pair);
    gatekeeper.recordIdentity(pair.lidJid, pair.phoneJid);
    assert.ok(gatekeeper.getIdentityAliases(LID).includes(PN));
    assert.ok(gatekeeper.getIdentityAliases(PN).includes(LID));
    rmSync(dir, { recursive: true, force: true });
  });
});
