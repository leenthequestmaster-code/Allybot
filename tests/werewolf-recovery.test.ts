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
}): WhatsAppPort {
  return {
    isConnected: true,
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
