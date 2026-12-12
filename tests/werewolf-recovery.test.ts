/**
 * R1 (review playbook 2026-12-07): restoreWerewolfGroup membedakan
 * error 403 (sementara — bot saat ini bukan admin) dari 404 (terminal —
 * target keluar grup). Baris recovery dipertahankan saat 403, dihapus
 * saat 404.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, test } from 'vitest';
import type { WhatsAppPort } from '../src/framework/contracts.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';

const GROUP = '120363000999@g.us';
const ADMIN = '6281110002@s.whatsapp.net';

function errWithStatus(statusCode: number): Error {
  const err = new Error(`wa ${statusCode}`) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

type PromoteResult = readonly { participantJid: string; status: string }[];

function makeWa(impl: {
  groupSettingUpdate?: (group: string, setting: string) => Promise<void>;
  groupParticipantsUpdate?: (
    group: string,
    jids: readonly string[],
    action: string,
  ) => Promise<PromoteResult>;
  sendText?: (group: string, text: string) => Promise<undefined>;
}): WhatsAppPort {
  return {
    isConnected: true,
    sendText: impl.sendText ?? (async () => undefined),
    groupSettingUpdate: impl.groupSettingUpdate ?? (async () => undefined),
    groupParticipantsUpdate:
      impl.groupParticipantsUpdate ??
      (async (_group: string, jids: readonly string[]) =>
        jids.map((j) => ({ participantJid: j, status: 'ok' }))),
  } as unknown as WhatsAppPort;
}

describe('R1: restoreWerewolfGroup — 403 sementara, 404 terminal', () => {
  let dir: string;
  let svc: ArcadeService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'allybot-ww-recovery-'));
    svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-test-1',
      wasClosedBefore: false,
      originalAdminJids: [ADMIN],
      demotedAdminJids: [ADMIN],
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('403 saat unlock → baris recovery dipertahankan', async () => {
    const wa = makeWa({ groupSettingUpdate: async () => { throw errWithStatus(403); } });
    const ok = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(ok, false);
    const record = svc.getWerewolfRecovery(GROUP);
    assert.ok(record, 'baris recovery harus tetap ada setelah 403');
    assert.equal(record?.gameId, 'ww-test-1');
  });

  test('403 hasil promote batch → admin tetap pending, baris dipertahankan', async () => {
    const wa = makeWa({
      groupParticipantsUpdate: async (_g, jids) =>
        jids.map((j) => ({ participantJid: j, status: '403' })),
    });
    const ok = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(ok, false);
    const record = svc.getWerewolfRecovery(GROUP);
    assert.ok(record, 'baris recovery harus tetap ada setelah promote 403');
    assert.deepEqual([...(record?.demotedAdminJids ?? [])], [ADMIN]);
  });

  test('403 throw saat promote batch → admin tetap pending (fallback per-admin dilewati untuk 1 admin)', async () => {
    const wa = makeWa({
      groupParticipantsUpdate: async () => { throw errWithStatus(403); },
    });
    const ok = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(ok, false);
    const record = svc.getWerewolfRecovery(GROUP);
    assert.ok(record, 'baris recovery harus tetap ada setelah promote throw 403');
    assert.deepEqual([...(record?.demotedAdminJids ?? [])], [ADMIN]);
  });

  test('404 hasil promote batch → baris dihapus', async () => {
    const wa = makeWa({
      groupParticipantsUpdate: async (_g, jids) =>
        jids.map((j) => ({ participantJid: j, status: '404' })),
    });
    const ok = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(ok, true);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });

  test('404 saat unlock → baris dihapus', async () => {
    const wa = makeWa({ groupSettingUpdate: async () => { throw errWithStatus(404); } });
    const ok = await svc.restoreWerewolfGroup(GROUP, wa);
    assert.equal(ok, true);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });
});

describe('W-H4: pengumuman pembatalan restart saat boot', () => {
  let dir: string;
  let svc: ArcadeService;
  let sent: Array<{ group: string; text: string }>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'allybot-ww-restart-notice-'));
    svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    sent = [];
  });

  afterEach(() => {
    svc.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  function waCapture(extra?: Parameters<typeof makeWa>[0]): WhatsAppPort {
    return makeWa({
      sendText: async (group: string, text: string) => {
        sent.push({ group, text });
        return undefined;
      },
      ...extra,
    });
  }

  test('record game berjalan (last_phase night) -> diumumkan sekali, grup direstore', async () => {
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-crash-night',
      wasClosedBefore: false,
      originalAdminJids: [ADMIN],
      demotedAdminJids: [ADMIN],
      lastPhase: 'night',
    });
    const recovered = await svc.recoverCrashedWerewolfGroups(waCapture());
    assert.equal(recovered, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.group, GROUP);
    assert.match(sent[0]?.text ?? '', /dibatalkan/);
    assert.match(sent[0]?.text ?? '', /restart/);
    assert.doesNotMatch(sent[0]?.text ?? '', /night/);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });

  test('record lama tanpa last_phase dianggap game berjalan -> diumumkan', async () => {
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-crash-legacy',
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
    });
    await svc.recoverCrashedWerewolfGroups(waCapture());
    assert.equal(sent.length, 1);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });

  test('last_phase finished/cancelled -> tidak diumumkan, restore tetap jalan', async () => {
    const group2 = '120363000998@g.us';
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-finished',
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
      lastPhase: 'finished',
    });
    svc.saveWerewolfRecovery({
      groupJid: group2,
      gameId: 'ww-cancelled',
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
      lastPhase: 'cancelled',
    });
    const recovered = await svc.recoverCrashedWerewolfGroups(waCapture());
    assert.equal(recovered, 2);
    assert.equal(sent.length, 0);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
    assert.equal(svc.getWerewolfRecovery(group2), undefined);
  });

  test('restore gagal (promote 403) -> pengumuman tidak diulang pada retry', async () => {
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-crash-retry',
      wasClosedBefore: false,
      originalAdminJids: [ADMIN],
      demotedAdminJids: [ADMIN],
      lastPhase: 'day_vote_dm',
    });
    let promoteStatus = '403';
    const wa = waCapture({
      groupParticipantsUpdate: async (_g, jids) =>
        jids.map((j) => ({ participantJid: j, status: promoteStatus })),
    });
    const first = await svc.recoverCrashedWerewolfGroups(wa);
    assert.equal(first, 0);
    assert.equal(sent.length, 1);
    const pending = svc.getWerewolfRecovery(GROUP);
    assert.ok(pending, 'record harus tersisa untuk retry restore');
    assert.equal(pending?.restartNoticeSent, true);
    assert.equal(pending?.lastPhase, 'day_vote_dm');

    promoteStatus = 'ok';
    const second = await svc.recoverCrashedWerewolfGroups(wa);
    assert.equal(second, 1);
    assert.equal(sent.length, 1, 'pengumuman tidak boleh terkirim dua kali');
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });

  test('kirim pengumuman gagal -> restore grup tetap jalan', async () => {
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: 'ww-crash-sendfail',
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
      lastPhase: 'prologue',
    });
    const wa = makeWa({
      sendText: async () => {
        throw errWithStatus(500);
      },
    });
    const recovered = await svc.recoverCrashedWerewolfGroups(wa);
    assert.equal(recovered, 1);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });

  test('skema lama tanpa kolom baru dimigrasi dan record lama diumumkan', async () => {
    const legacyDir = mkdtempSync(join(tmpdir(), 'allybot-ww-legacy-schema-'));
    const dbPath = join(legacyDir, 'arcade.sqlite');
    const seed = new Database(dbPath);
    seed.exec(
      'CREATE TABLE werewolf_group_recovery (' +
        'group_jid TEXT PRIMARY KEY, game_id TEXT NOT NULL, ' +
        'was_closed_before INTEGER NOT NULL DEFAULT 0, ' +
        "original_admin_jids TEXT NOT NULL DEFAULT '[]', " +
        "demoted_admin_jids TEXT NOT NULL DEFAULT '[]', " +
        'created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    );
    seed
      .prepare(
        'INSERT INTO werewolf_group_recovery VALUES (?, ?, 0, ?, ?, ?, ?)',
      )
      .run(GROUP, 'ww-legacy-row', '[]', '[]', Date.now(), Date.now());
    seed.close();

    const legacySvc = new ArcadeService({ dbPath, enableAutoTimers: false });
    try {
      const recovered = await legacySvc.recoverCrashedWerewolfGroups(waCapture());
      assert.equal(recovered, 1);
      assert.equal(sent.length, 1);
      assert.equal(legacySvc.getWerewolfRecovery(GROUP), undefined);
    } finally {
      legacySvc.shutdown();
    }
    const check = new Database(dbPath, { readonly: true });
    const columns = check
      .prepare('PRAGMA table_info(werewolf_group_recovery)')
      .all() as Array<{ name: string }>;
    check.close();
    rmSync(legacyDir, { recursive: true, force: true });
    const names = columns.map((c) => c.name);
    assert.ok(names.includes('last_phase'));
    assert.ok(names.includes('restart_notice_sent'));
  });

  test('last_phase mengikuti transisi dispatch; cancel menandai cancelled', async () => {
    const host = '6281110001@s.whatsapp.net';
    await svc.startGame({
      groupJid: GROUP,
      gameType: 'werewolf',
      hostJid: host,
      hostName: 'Host',
      renderPng: false,
    });
    for (const n of [2, 3, 4, 5]) {
      await svc.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: {
          type: 'JOIN',
          playerJid: '628111000' + n + '@s.whatsapp.net',
          payload: { playerName: 'P' + n },
        },
      });
    }
    const session = svc.getActiveSession(GROUP);
    assert.ok(session);
    svc.saveWerewolfRecovery({
      groupJid: GROUP,
      gameId: session.gameId,
      wasClosedBefore: false,
      originalAdminJids: [],
      demotedAdminJids: [],
      lastPhase: 'lobby',
    });

    await svc.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'START', playerJid: host },
    });
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
    assert.equal(svc.getWerewolfRecovery(GROUP)?.lastPhase, 'prologue');

    await svc.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'ADVANCE_PROLOGUE', playerJid: host },
    });
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
    assert.equal(svc.getWerewolfRecovery(GROUP)?.lastPhase, 'role_distribution');

    // Cancel dengan unlock gagal 403: record tersisa berstatus cancelled,
    // sehingga boot berikutnya tidak mengumumkan pembatalan restart.
    const waFailUnlock = makeWa({
      groupSettingUpdate: async () => {
        throw errWithStatus(403);
      },
    });
    assert.equal(await svc.cancelSession(GROUP, waFailUnlock), true);
    assert.equal(svc.getWerewolfRecovery(GROUP)?.lastPhase, 'cancelled');

    const recovered = await svc.recoverCrashedWerewolfGroups(waCapture());
    assert.equal(recovered, 1);
    assert.equal(sent.length, 0);
    assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
  });
});
