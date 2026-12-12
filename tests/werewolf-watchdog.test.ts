/**
 * W-M3: watchdog fase Werewolf non-lobi sebagai safety net.
 * Runner pacing memiliki timer normal; watchdog hanya menyelamatkan fase
 * yang macet sesudah phaseTimeoutMs + margin (mis. enableAutoTimers mati
 * sehingga sub-timer runner tidak pernah terdaftar).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import {
  ArcadeService,
  WEREWOLF_WATCHDOG_MARGIN_MS,
  type ArcadeDispatchOutput,
} from '../src/services/arcade/arcade-service.js';

const GROUP = '120363000777@g.us';
const HOST = '6282220001@s.whatsapp.net';
const MARGIN = 1_000;
// phaseTimeoutMs engine: prologue 8_000, role_distribution 10_000.
const PROLOGUE_WATCHDOG_MS = 8_000 + MARGIN;
const ROLE_WATCHDOG_MS = 10_000 + MARGIN;

describe('W-M3: watchdog fase non-lobi', () => {
  let dir: string;
  let svc: ArcadeService;
  let broadcasts: Array<{ previousStatus?: string; status?: string }>;

  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), 'allybot-ww-watchdog-'));
    broadcasts = [];
    svc = new ArcadeService({
      dbPath: join(dir, 'arcade.sqlite'),
      // Sengaja mati: sub-timer runner tidak terdaftar pada skenario ini,
      // watchdog tetap harus memajukan game lewat handleTurnTimeout.
      enableAutoTimers: false,
      werewolfWatchdogMarginMs: MARGIN,
      onTimeoutBroadcast: async (_groupJid: string, out: ArcadeDispatchOutput) => {
        broadcasts.push({
          previousStatus: out.previousStatus,
          status: out.result?.state?.status,
        });
      },
    });
    svc.setWerewolfPacingManaged(true);
  });

  afterEach(() => {
    svc.shutdown();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  async function startToPrologue(): Promise<void> {
    await svc.startGame({
      groupJid: GROUP,
      gameType: 'werewolf',
      hostJid: HOST,
      hostName: 'Host',
      renderPng: false,
    });
    for (const n of [2, 3, 4, 5]) {
      await svc.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: {
          type: 'JOIN',
          playerJid: '628222000' + n + '@s.whatsapp.net',
          payload: { playerName: 'P' + n },
        },
      });
    }
    const out = await svc.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'START', playerJid: HOST },
    });
    assert.equal(out.result?.success, true);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
  }

  test('margin default menutup selisih pacing runner terlama', () => {
    // day_investigation runner s.d. 180 dtk vs phaseTimeout 120 dtk;
    // role_distribution runner ~75 dtk vs phaseTimeout 10 dtk.
    assert.ok(120_000 + WEREWOLF_WATCHDOG_MARGIN_MS > 180_000);
    assert.ok(10_000 + WEREWOLF_WATCHDOG_MARGIN_MS > 75_000);
    assert.equal(WEREWOLF_WATCHDOG_MARGIN_MS, 180_000);
  });

  test('enableAutoTimers mati: watchdog memajukan prologue -> role -> night', async () => {
    await startToPrologue();

    await vi.advanceTimersByTimeAsync(PROLOGUE_WATCHDOG_MS - 1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
    assert.equal(broadcasts.length, 0);

    await vi.advanceTimersByTimeAsync(1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
    assert.deepEqual(broadcasts, [
      { previousStatus: 'prologue', status: 'role_distribution' },
    ]);

    // Watchdog fase berikutnya ikut ter-arm tanpa runner.
    await vi.advanceTimersByTimeAsync(ROLE_WATCHDOG_MS - 1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'night');
    assert.deepEqual(broadcasts[1], {
      previousStatus: 'role_distribution',
      status: 'night',
    });
  });

  test('aksi sesama fase tidak menggeser deadline watchdog', async () => {
    await startToPrologue();
    await vi.advanceTimersByTimeAsync(8_000);
    const statusOut = await svc.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'STATUS', playerJid: HOST },
    });
    assert.equal(statusOut.result?.success, true);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');

    await vi.advanceTimersByTimeAsync(MARGIN - 1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
  });

  test('bumpSessionGeneration tidak membunuh watchdog', async () => {
    await startToPrologue();
    const bumped = svc.bumpSessionGeneration(GROUP);
    assert.ok(bumped);

    await vi.advanceTimersByTimeAsync(PROLOGUE_WATCHDOG_MS - 1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
  });

  test('runner memajukan fase lebih dulu: watchdog lama tidak menembak fase baru', async () => {
    await startToPrologue();
    // Simulasikan sub-timer runner yang memajukan prologue pada 3 dtk.
    svc.registerSessionSubTimer(GROUP, 3_000, async () => {
      await svc.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'ADVANCE_PROLOGUE', playerJid: HOST },
      });
    });

    await vi.advanceTimersByTimeAsync(3_000);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');

    // Lewati deadline watchdog prologue lama: fase baru tidak boleh lompat.
    await vi.advanceTimersByTimeAsync(PROLOGUE_WATCHDOG_MS - 3_000);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
    assert.equal(broadcasts.length, 0);

    // Runner kemudian macet di role_distribution: watchdog fase itu
    // (ter-arm saat transisi pada t=3 dtk) menyelamatkan ke night.
    await vi.advanceTimersByTimeAsync(ROLE_WATCHDOG_MS - PROLOGUE_WATCHDOG_MS + 3_000 - 1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'role_distribution');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'night');
    assert.deepEqual(broadcasts, [
      { previousStatus: 'role_distribution', status: 'night' },
    ]);
  });

  test('cancelSession membersihkan watchdog', async () => {
    await startToPrologue();
    assert.equal(await svc.cancelSession(GROUP), true);
    assert.equal(svc.getActiveSession(GROUP), undefined);

    await vi.advanceTimersByTimeAsync(120_000);
    assert.equal(broadcasts.length, 0);
    assert.equal(svc.getActiveSession(GROUP), undefined);
  });

  test('tanpa pacingManaged dan tanpa autoTimers tidak ada watchdog (harness manual)', async () => {
    svc.setWerewolfPacingManaged(false);
    await startToPrologue();
    await vi.advanceTimersByTimeAsync(120_000);
    assert.equal(svc.getActiveSession(GROUP)?.state.status, 'prologue');
    assert.equal(broadcasts.length, 0);
  });
});
