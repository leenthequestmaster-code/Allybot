/**
 * P0 audit 2026-12-18 (A1/A3/A4/A5): kejujuran hasil operasi WhatsApp dan
 * ketahanan timer game. Setiap test di sini gagal pada kode sebelum fix:
 * - A1: callback timer yang throw menjadi unhandledRejection -> shutdown bot.
 * - A3: status peserta != ok/200 tetap diumumkan sukses; SP tercatat palsu.
 * - A4: cancel lobi Werewolf membuka grup announcement.
 * - A5: snapshot DB lama menimpa daftar admin terdemote yang belum tersimpan.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import pino from 'pino';
import { afterEach, describe, test, vi } from 'vitest';
import { ApplicationFramework } from '../src/framework/application.js';
import {
  assertParticipantActionsSucceeded,
  type WhatsAppPort,
} from '../src/framework/contracts.js';
import { createModerationSuitePlugin } from '../src/framework/plugins/moderation-suite.js';
import { createPermissionResolver } from '../src/permissions.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import { ChessService } from '../src/services/chess-service.js';
import { GroupConfigurationService } from '../src/services/group-configuration-service.js';
import { GroupModerationSuiteService } from '../src/services/group-moderation-suite-service.js';
import { GroupSafetyService } from '../src/services/group-safety-service.js';
import { PlatformGuardrailService } from '../src/services/platform-guardrail-service.js';

const GROUP = '120363000555@g.us';
const HOST = '6282220001@s.whatsapp.net';
const ADMIN = '6281110002@s.whatsapp.net';
const BOT = '6285181696890@s.whatsapp.net';

function makeLogger(errors: unknown[]) {
  const logger: Record<string, unknown> = {
    debug() {},
    info() {},
    warn() {},
    error(...args: unknown[]) {
      errors.push(args);
    },
  };
  logger.child = () => logger;
  return logger as never;
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-p0-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('A1: callback timer game tidak menjatuhkan proses', () => {
  test('timer sesi arcade yang throw ditangkap dan dicatat, bukan rejection', async () => {
    const errors: unknown[] = [];
    const svc = new ArcadeService({
      dbPath: join(tempDir(), 'arcade.sqlite'),
      enableAutoTimers: true,
      logger: makeLogger(errors),
    });
    (svc as unknown as { triggerTurnTimeout: () => Promise<never> }).triggerTurnTimeout =
      async () => {
        throw new Error('boom-timer');
      };
    vi.useFakeTimers();
    await svc.startGame({
      groupJid: GROUP,
      gameType: 'wordle',
      hostJid: HOST,
      hostName: 'Host',
      renderPng: false,
    });
    // Wordle defaultTurnTimeoutMs 180_000. Sebelum fix ini unhandledRejection.
    await vi.advanceTimersByTimeAsync(180_000);
    assert.ok(errors.length >= 1, 'kegagalan timer harus dicatat di log');
    svc.shutdown();
  });

  test('timer jam catur yang throw ditangkap dan dicatat', async () => {
    const errors: unknown[] = [];
    const logger = makeLogger(errors);
    const chess = new ChessService(join(tempDir(), 'allybot-chess.sqlite'), logger);
    chess.initialize({
      logger,
      config: { commandPrefix: '!', defaultCooldownMs: 0 },
      services: null,
    } as never);
    (chess as unknown as { checkClockTimeout: () => never }).checkClockTimeout = () => {
      throw new Error('boom-clock');
    };
    vi.useFakeTimers();
    chess.createGame({
      chatJid: GROUP,
      whiteJid: HOST,
      whiteName: 'Putih',
      blackJid: ADMIN,
      blackName: 'Hitam',
      timeControl: 'bullet',
    });
    // Bullet maxTurnMs 90_000 (+25ms margin jadwal).
    await vi.advanceTimersByTimeAsync(90_025);
    assert.ok(errors.length >= 1, 'kegagalan timer catur harus dicatat di log');
    chess.shutdown({ logger } as never);
  });
});

describe('A3: status peserta WhatsApp divalidasi', () => {
  test('helper assert menolak status bukan ok/200 dan hasil kosong', () => {
    assert.throws(
      () =>
        assertParticipantActionsSucceeded(
          [{ participantJid: ADMIN, status: '403' }],
          'remove',
        ),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
    );
    assert.throws(() => assertParticipantActionsSucceeded([], 'promote'));
    assert.throws(() => assertParticipantActionsSucceeded(undefined, 'demote'));
    assertParticipantActionsSucceeded([{ participantJid: ADMIN, status: 'ok' }], 'remove');
    assertParticipantActionsSucceeded([{ participantJid: ADMIN, status: '200' }], 'add');
  });

  test('SP tidak tercatat bila kick ditolak WhatsApp (403), tercatat bila ok', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'allybot.sqlite');
    const logger = pino({ level: 'silent' });
    const guardrails = new PlatformGuardrailService(dbPath, logger);
    const safety = new GroupSafetyService(dbPath, logger, { pollIntervalMs: 0 });
    const context = {
      logger,
      config: { commandPrefix: '!', defaultCooldownMs: 0 },
      services: {
        has: (name: string) => name === 'platform-guardrails',
        get: () => guardrails,
      },
    } as never;
    guardrails.initialize(context);
    safety.initialize(context);

    const member = '6283330003@s.whatsapp.net';
    const sent: string[] = [];
    let kickStatus = '403';
    const wa = {
      isConnected: true,
      userJid: BOT,
      sendText: async (_jid: string, text: string) => {
        sent.push(text);
      },
      getGroupMetadata: async () => ({
        jid: GROUP,
        subject: 'Grup Uji',
        ownerJid: HOST,
        participants: [
          { jid: BOT, role: 'admin' },
          { jid: HOST, role: 'superadmin' },
          { jid: ADMIN, role: 'admin' },
          { jid: member, role: 'member' },
        ],
      }),
      groupParticipantsUpdate: async (_g: string, jids: readonly string[]) =>
        jids.map((jid) => ({ participantJid: jid, status: kickStatus })),
    } as unknown as WhatsAppPort;

    for (let i = 1; i <= 5; i += 1) {
      safety.issueWarning(GROUP, member, ADMIN, `pelanggaran-${i}`);
    }
    const failed = await safety.enforceWarnThreshold({
      groupJid: GROUP,
      targetJid: member,
      actorJid: ADMIN,
      reason: '5 warn',
      limit: 5,
      whatsapp: wa,
      announceInGroup: true,
    });
    assert.equal(failed.action, 'kick_failed');
    assert.equal(safety.getSpState(GROUP, member).spLevel, 0, 'SP tidak boleh naik');
    assert.equal(
      safety.listSpSchedules(GROUP, 'scheduled').length,
      0,
      'tidak boleh ada jadwal re-entry untuk kick yang tidak terjadi',
    );
    assert.ok(
      !sent.some((t) => /dikeluarkan dari grup \(\*SP/.test(t)),
      'pengumuman tidak boleh mengklaim member dikeluarkan',
    );

    kickStatus = 'ok';
    const ok = await safety.enforceWarnThreshold({
      groupJid: GROUP,
      targetJid: member,
      actorJid: ADMIN,
      reason: '5 warn',
      limit: 5,
      whatsapp: wa,
      announceInGroup: true,
    });
    assert.equal(ok.action, 'kicked_sp');
    assert.equal(safety.getSpState(GROUP, member).spLevel, 1);
    assert.equal(safety.listSpSchedules(GROUP, 'scheduled').length, 1);

    safety.shutdown(context);
    guardrails.shutdown(context);
  });

  test('!kick/!promote/!demote tidak mengklaim sukses saat WhatsApp menolak (403)', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'allybot.sqlite');
    const logger = pino({ level: 'silent' });
    const sentTexts: string[] = [];
    const listeners: Array<(msg: unknown) => Promise<void>> = [];
    const member = '6283333333333@s.whatsapp.net';
    const admin = '6282222222222@s.whatsapp.net';
    const whatsapp = {
      userJid: BOT,
      onMessage(cb: (msg: unknown) => Promise<void>) {
        listeners.push(cb);
        return () => {};
      },
      onGroupParticipantUpdate() {
        return () => {};
      },
      onConnectionState() {
        return () => {};
      },
      async sendText(_jid: string, text: string) {
        sentTexts.push(text);
      },
      async deleteMessage() {},
      async groupParticipantsUpdate(_g: string, targets: readonly string[]) {
        return targets.map((jid) => ({ participantJid: jid, status: '403' }));
      },
      async groupSettingUpdate() {},
      async getGroupMetadata(groupJid: string) {
        return {
          jid: groupJid,
          subject: 'Grup Uji',
          ownerJid: '6281111111111@s.whatsapp.net',
          participants: [
            { jid: '6281111111111@s.whatsapp.net', role: 'superadmin' },
            { jid: admin, role: 'admin' },
            { jid: member, role: 'member' },
            { jid: BOT, role: 'admin' },
          ],
        };
      },
      async getGroupInviteLink() {
        return 'https://chat.whatsapp.com/TESTCODE123';
      },
      async start() {},
      async close() {},
    };

    const framework = new ApplicationFramework(
      { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath },
      logger,
      whatsapp as never,
      { permissionResolver: createPermissionResolver(whatsapp as never, '6281111111111') },
    );
    framework.registerService(new GroupModerationSuiteService(dbPath, logger));
    framework.registerService(new GroupConfigurationService(dbPath, logger));
    framework.registerService(new PlatformGuardrailService(dbPath, logger));
    framework.registerService(new GroupSafetyService(dbPath, logger, { pollIntervalMs: 0 }));
    framework.registerPlugin(createModerationSuitePlugin(whatsapp as never));
    await framework.start();

    const emit = async (text: string, target: string) => {
      for (const cb of listeners) {
        await cb({
          id: `msg-${text}`,
          remoteJid: GROUP,
          senderJid: admin,
          text,
          mentionedJids: [target],
          timestamp: Date.now(),
          fromMe: false,
        });
      }
    };

    await emit('!kick @6283333333333', member);
    assert.ok(!/telah dikeluarkan dari grup/.test(sentTexts.at(-1) ?? ''));
    assert.match(sentTexts.at(-1) ?? '', /belum berhasil/);

    await emit('!promote @6283333333333', member);
    assert.ok(!/berhasil dipromosikan/.test(sentTexts.at(-1) ?? ''));
    assert.match(sentTexts.at(-1) ?? '', /belum berhasil/);

    await emit('!demote @6282222222222', admin);
    assert.ok(!/telah dicabut/.test(sentTexts.at(-1) ?? ''));
    assert.match(sentTexts.at(-1) ?? '', /belum berhasil/);

    await framework.stop?.();
  });
});

describe('A4: cancel lobi Werewolf tidak membuka grup announcement', () => {
  test('cancelSession lobi tanpa snapshot recovery tidak memanggil groupSettingUpdate', async () => {
    const svc = new ArcadeService({
      dbPath: join(tempDir(), 'arcade.sqlite'),
      enableAutoTimers: false,
    });
    await svc.startGame({
      groupJid: GROUP,
      gameType: 'werewolf',
      hostJid: HOST,
      hostName: 'Host',
      renderPng: false,
    });
    const settingUpdates: string[] = [];
    const wa = {
      isConnected: true,
      sendText: async () => undefined,
      groupSettingUpdate: async (_g: string, setting: string) => {
        settingUpdates.push(setting);
      },
      groupParticipantsUpdate: async (_g: string, jids: readonly string[]) =>
        jids.map((jid) => ({ participantJid: jid, status: 'ok' })),
    } as unknown as WhatsAppPort;

    const cancelled = await svc.cancelSession(GROUP, wa);
    assert.equal(cancelled, true);
    assert.deepEqual(settingUpdates, [], 'lobi belum mengubah grup, jangan dibuka');

    // restore tanpa record: no-op sukses, tetap tanpa menyentuh pengaturan.
    const restored = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(restored, true);
    assert.deepEqual(settingUpdates, []);

    // Regresi: game yang benar-benar berjalan (ada snapshot, grup tadinya
    // terbuka) tetap dibuka kembali saat restore.
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'WW-REGRESI',
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
    });
    const restoredRunning = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(restoredRunning, true);
    assert.deepEqual(settingUpdates, ['not_announcement']);
    svc.shutdown();
  });
});

describe('A5: daftar admin terdemote tidak hilang saat persist DB gagal', () => {
  test('snapshot DB lama tidak menimpa memori yang belum tersimpan', () => {
    const dbPath = join(tempDir(), 'arcade.sqlite');
    const svc = new ArcadeService({ dbPath, enableAutoTimers: false });
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'WW-A5',
      wasClosedBefore: false,
      originalAdminJids: [ADMIN],
      demotedAdminJids: [],
    });

    // Simulasikan kegagalan tulis: tabel hilang saat niat demote dicatat.
    const raw = new Database(dbPath);
    raw.exec('DROP TABLE werewolf_group_recovery');
    const recorded = svc.addWerewolfDemotedAdmins(GROUP, [ADMIN]);
    assert.deepEqual(recorded?.demotedAdminJids, [ADMIN]);

    // Tabel kembali dengan baris lama (demoted kosong) seperti sebelum demote.
    raw.exec(`
      CREATE TABLE werewolf_group_recovery (
        group_jid TEXT PRIMARY KEY,
        game_id TEXT NOT NULL,
        was_closed_before INTEGER NOT NULL DEFAULT 0,
        original_admin_jids TEXT NOT NULL DEFAULT '[]',
        demoted_admin_jids TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_phase TEXT,
        restart_notice_sent INTEGER NOT NULL DEFAULT 0
      );
    `);
    raw
      .prepare(
        `INSERT INTO werewolf_group_recovery
           (group_jid, game_id, was_closed_before, original_admin_jids, demoted_admin_jids, created_at, updated_at, last_phase, restart_notice_sent)
         VALUES (?, 'WW-A5', 0, ?, '[]', 1, 1, NULL, 0)`,
      )
      .run(GROUP, JSON.stringify([ADMIN]));

    const after = svc.getWerewolfRecovery(GROUP);
    assert.deepEqual(
      after?.demotedAdminJids,
      [ADMIN],
      'baris DB lama tidak boleh menghapus daftar promote-ulang dari memori',
    );

    // Membaca menyembuhkan DB: baris kini memuat ADMIN.
    const row = raw
      .prepare('SELECT demoted_admin_jids FROM werewolf_group_recovery WHERE group_jid = ?')
      .get(GROUP) as { demoted_admin_jids: string };
    assert.deepEqual(JSON.parse(row.demoted_admin_jids), [ADMIN]);
    raw.close();

    // Rekonsiliasi demote gagal: buang dari daftar tanpa menghapus record.
    const removed = svc.removeWerewolfDemotedAdmins(GROUP, [ADMIN]);
    assert.deepEqual(removed?.demotedAdminJids, []);
    assert.ok(svc.getWerewolfRecovery(GROUP), 'record recovery tetap ada');
    svc.shutdown();
  });
});
