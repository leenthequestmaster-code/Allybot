/**
 * W-H5 + W-M2 + W-M4 (audit Werewolf 2026-12-11):
 * - pemain keluar grup terdeteksi, gugur netral tanpa bocor peran;
 * - DM tidak salah rute saat 2 game Werewolf bersamaan;
 * - DM gagal terkirim dicatat + diumumkan sekali, `ww kartu` kirim ulang.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'vitest';
import type {
  CoreGroupParticipantUpdate,
  CoreMessage,
  PluginContext,
  WhatsAppPort,
} from '../src/framework/contracts.js';
import { createArcadePlugin } from '../src/framework/plugins/arcade.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import {
  WerewolfEngine,
  type WerewolfRole,
  type WerewolfState,
} from '../src/services/arcade/index.js';

const GROUP_A = '120363000111@g.us';
const GROUP_B = '120363000222@g.us';
const jid = (n: number) => `62811100${String(n).padStart(3, '0')}@s.whatsapp.net`;
const NAMES = ['Andi', 'Budi', 'Citra', 'Dewi', 'Eka', 'Fajar', 'Gita', 'Hadi', 'Intan', 'Joko', 'Kiki', 'Lina', 'Miko', 'Nina', 'Oki', 'Putri'];

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function makeService(): ArcadeService {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-left-'));
  const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
  cleanups.push(() => {
    svc.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  return svc;
}

async function openLobby(
  svc: ArcadeService,
  groupJid: string,
  firstPlayer: number,
  count = 5,
): Promise<void> {
  const out = await svc.startGame({
    groupJid,
    gameType: 'werewolf',
    hostJid: jid(firstPlayer),
    hostName: NAMES[firstPlayer - 1],
    customConfig: { seed: 42, minDiscussionMs: 0 },
    renderPng: false,
  });
  assert.equal(out.result?.success, true, out.result?.error);
  for (let i = 1; i < count; i += 1) {
    const joined = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: {
        type: 'JOIN',
        playerJid: jid(firstPlayer + i),
        payload: { playerName: NAMES[firstPlayer + i - 1] },
      },
    });
    assert.equal(joined.result?.success, true, joined.result?.error);
  }
}

async function startToNight(svc: ArcadeService, groupJid: string, host: number): Promise<WerewolfState> {
  for (const type of ['START', 'ADVANCE_PROLOGUE', 'START_NIGHT'] as const) {
    const out = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type, playerJid: jid(host) },
    });
    assert.equal(out.result?.success, true, out.result?.error);
  }
  const state = svc.getActiveSession(groupJid)?.state as WerewolfState;
  assert.equal(state.status, 'night');
  return state;
}

function assignRoles(state: WerewolfState, roles: WerewolfRole[]): void {
  state.players.forEach((p, i) => {
    p.role = roles[i];
    p.originalRole = roles[i];
    p.isEliminated = false;
  });
}

function engineNightState(roles: WerewolfRole[]): { engine: WerewolfEngine; state: WerewolfState } {
  const engine = new WerewolfEngine();
  let state = engine.createInitialState({
    gameId: 'ww-left-test',
    groupJid: GROUP_A,
    host: { jid: jid(1), name: NAMES[0], joinedAt: 1 },
    customConfig: { seed: 42, minDiscussionMs: 0 },
  });
  for (let i = 2; i <= roles.length; i += 1) {
    const res = engine.processAction(state, {
      type: 'JOIN',
      playerJid: jid(i),
      payload: { playerName: NAMES[i - 1] },
    });
    assert.equal(res.success, true, res.error);
    state = res.state;
  }
  for (const type of ['START', 'ADVANCE_PROLOGUE', 'START_NIGHT'] as const) {
    const res = engine.processAction(state, { type, playerJid: jid(1) });
    assert.equal(res.success, true, res.error);
    state = res.state;
  }
  assignRoles(state, roles);
  return { engine, state };
}

describe('W-H5: pemain keluar grup (engine)', () => {
  test('satu-satunya serigala keluar -> warga menang, peran tidak diumumkan', () => {
    const { engine, state } = engineNightState(['werewolf', 'seer', 'guardian', 'villager', 'villager']);
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(1),
      payload: { targetJid: jid(1) },
    });
    assert.equal(res.success, true, res.error);
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerFaction, 'villagers');
    const wolf = res.state.players[0];
    assert.equal(wolf.isEliminated, true);
    assert.equal(wolf.eliminatedBy, 'left');
    assert.doesNotMatch(res.broadcastMessage ?? '', /🐺 Werewolf/);
    assert.match(res.broadcastMessage ?? '', /keluar dari grup/);
    const leftLine = res.state.chronology.find((line) => line.includes('keluar dari grup'));
    assert.ok(leftLine, res.state.chronology.join(' | '));
    assert.doesNotMatch(leftLine, /🐺 Werewolf/);
  });

  test('warga keluar saat voting -> gugur, suaranya dibuang, game lanjut, roster tidak bocorkan peran', () => {
    const { engine, state } = engineNightState(['werewolf', 'seer', 'guardian', 'villager', 'villager', 'villager']);
    state.status = 'day_vote_dm';
    state.day = 1;
    state.dayVotes = { [jid(4)]: jid(1), [jid(2)]: jid(1) };
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(4),
      payload: { targetJid: jid(4) },
    });
    assert.equal(res.success, true, res.error);
    assert.equal(res.state.status, 'day_vote_dm');
    assert.equal(res.state.players[3].eliminatedBy, 'left');
    assert.equal(res.state.dayVotes[jid(4)], undefined);
    assert.doesNotMatch(res.broadcastMessage ?? '', /Villager/);
    const status = engine.processAction(res.state, { type: 'STATUS', playerJid: jid(2) });
    assert.match(status.broadcastMessage ?? '', /#4 Dewi \(keluar grup\)/);
    assert.doesNotMatch(status.broadcastMessage ?? '', /#4 Dewi \(🏡/);
  });

  test('host keluar di tengah game -> host berpindah ke pemain hidup pertama', () => {
    const { engine, state } = engineNightState(['villager', 'werewolf', 'seer', 'guardian', 'villager', 'villager']);
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(1),
      payload: { targetJid: jid(1) },
    });
    assert.equal(res.success, true, res.error);
    assert.equal(res.state.status, 'night');
    assert.equal(res.state.hostJid, jid(2));
    assert.match(res.broadcastMessage ?? '', /Host baru/);
  });

  test('lobi: non-host keluar dikeluarkan + nomor urut rapat; host keluar membatalkan lobi', () => {
    const engine = new WerewolfEngine();
    let state = engine.createInitialState({
      gameId: 'ww-left-lobby',
      groupJid: GROUP_A,
      host: { jid: jid(1), name: NAMES[0], joinedAt: 1 },
      customConfig: { seed: 42 },
    });
    for (let i = 2; i <= 5; i += 1) {
      state = engine.processAction(state, {
        type: 'JOIN',
        playerJid: jid(i),
        payload: { playerName: NAMES[i - 1] },
      }).state;
    }
    const left = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(3),
      payload: { targetJid: jid(3) },
    });
    assert.equal(left.success, true, left.error);
    assert.equal(left.state.status, 'lobby');
    assert.deepEqual(left.state.players.map((p) => p.jid), [jid(1), jid(2), jid(4), jid(5)]);
    assert.deepEqual(left.state.players.map((p) => p.seat), [1, 2, 3, 4]);

    const hostLeft = engine.processAction(left.state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(1),
      payload: { targetJid: jid(1) },
    });
    assert.equal(hostLeft.success, true, hostLeft.error);
    assert.equal(hostLeft.state.status, 'finished');
    assert.equal(hostLeft.isGameOver, true);
    assert.match(hostLeft.broadcastMessage ?? '', /LOBI WEREWOLF DIBATALKAN/);
  });

  test('target Executioner keluar -> berubah jadi Jester via DM', () => {
    const { engine, state } = engineNightState(['werewolf', 'executioner', 'seer', 'guardian', 'villager', 'villager']);
    state.players[1].executionerTargetJid = jid(5);
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(5),
      payload: { targetJid: jid(5) },
    });
    assert.equal(res.success, true, res.error);
    assert.equal(res.state.players[1].role, 'jester');
    assert.equal(res.directMessages?.[0]?.recipientJid, jid(2));
  });

  test('Pemburu antre tembakan keluar grup -> gilirannya dilewati', () => {
    const { engine, state } = engineNightState(['werewolf', 'hunter', 'seer', 'guardian', 'villager', 'villager']);
    state.status = 'hunter_shot';
    state.players[1].isEliminated = true;
    state.players[1].eliminatedBy = 'werewolf';
    state.pendingHunterJids = [jid(2)];
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(2),
      payload: { targetJid: jid(2) },
    });
    assert.equal(res.success, true, res.error);
    assert.deepEqual(res.state.pendingHunterJids, []);
    assert.match(res.broadcastMessage ?? '', /giliran tembakan terakhirnya dilewati/);
  });

  test('Seer keluar di tengah malam -> Murid Seer dapat prompt terawangan malam itu juga', () => {
    const { engine, state } = engineNightState(['werewolf', 'seer', 'apprentice_seer', 'guardian', 'villager', 'villager']);
    const res = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(2),
      payload: { targetJid: jid(2) },
    });
    assert.equal(res.success, true, res.error);
    assert.equal(res.state.status, 'night');
    const prompt = res.directMessages?.find((dm) => dm.recipientJid === jid(3));
    assert.ok(prompt, JSON.stringify(res.directMessages));
    assert.match(prompt.text, /mewarisi kemampuan terawangan/);
  });

  test('bukan peserta / sudah gugur biasa -> ditolak tanpa perubahan', () => {
    const { engine, state } = engineNightState(['werewolf', 'seer', 'guardian', 'villager', 'villager']);
    const stranger = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(9),
      payload: { targetJid: jid(9) },
    });
    assert.equal(stranger.success, false);
    state.players[3].isEliminated = true;
    const dead = engine.processAction(state, {
      type: 'PLAYER_LEFT',
      playerJid: jid(4),
      payload: { targetJid: jid(4) },
    });
    assert.equal(dead.success, false);
  });
});

describe('W-M2: satu pemain satu game Werewolf + routing DM', () => {
  test('JOIN lobi kedua dan buka lobi kedua ditolak dengan penjelasan', async () => {
    const svc = makeService();
    await openLobby(svc, GROUP_A, 1);
    await openLobby(svc, GROUP_B, 11, 1);
    // Host grup B adalah pemain 11 (bukan peserta A); pemain 2 dari A coba gabung B.
    const join = await svc.dispatchAction({
      groupJid: GROUP_B,
      renderPng: false,
      action: { type: 'JOIN', playerJid: jid(2), payload: { playerName: NAMES[1] } },
    });
    assert.equal(join.result?.success, false);
    assert.match(join.result?.error ?? '', /masih bermain Werewolf di grup lain/);

    const svc2 = makeService();
    await openLobby(svc2, GROUP_A, 1);
    const secondLobby = await svc2.startGame({
      groupJid: GROUP_B,
      gameType: 'werewolf',
      hostJid: jid(2),
      hostName: NAMES[1],
      renderPng: false,
    });
    assert.equal(secondLobby.result?.success, false);
    assert.match(secondLobby.result?.error ?? '', /masih bermain Werewolf di grup lain/);
    assert.equal(svc2.getActiveSession(GROUP_B), undefined);
  });

  test('START ditolak bila ada peserta yang masih aktif di game lain', async () => {
    const svc = makeService();
    await openLobby(svc, GROUP_A, 1);
    await openLobby(svc, GROUP_B, 11);
    // Simulasikan peserta yang terlanjur ada di dua lobi (jalur lama):
    const stateB = svc.getActiveSession(GROUP_B)?.state as WerewolfState;
    stateB.players.push({
      jid: jid(2),
      name: NAMES[1],
      seat: 6,
      isEliminated: false,
      score: 0,
      joinedAt: 1,
    });
    const started = await svc.dispatchAction({
      groupJid: GROUP_B,
      renderPng: false,
      action: { type: 'START', playerJid: jid(11) },
    });
    assert.equal(started.result?.success, false);
    assert.match(started.result?.error ?? '', /belum bisa dimulai/);
    assert.equal((svc.getActiveSession(GROUP_B)?.state as WerewolfState).status, 'lobby');
  });

  test('2 game terlanjur bersamaan: DM ambigu tidak diterapkan; DM yang hanya ditunggu satu game masuk ke game itu', async () => {
    const svc = makeService();
    await openLobby(svc, GROUP_A, 1);
    await openLobby(svc, GROUP_B, 11);
    const stateA = await startToNight(svc, GROUP_A, 1);
    const stateB = await startToNight(svc, GROUP_B, 11);
    // Pemain yang sama (jid 2) jadi Seer di kedua game (keadaan lama).
    assignRoles(stateA, ['werewolf', 'seer', 'guardian', 'villager', 'villager']);
    assignRoles(stateB, ['werewolf', 'villager', 'guardian', 'villager', 'villager']);
    stateB.players[1].jid = jid(2);
    stateB.players[1].role = 'seer';
    stateB.players[1].originalRole = 'seer';
    // Indeks ulang lewat dispatch STATUS.
    await svc.dispatchAction({ groupJid: GROUP_A, renderPng: false, action: { type: 'STATUS', playerJid: jid(1) } });
    await svc.dispatchAction({ groupJid: GROUP_B, renderPng: false, action: { type: 'STATUS', playerJid: jid(11) } });
    assert.equal(svc.getActiveSessionsForPlayerDm(jid(2)).length, 2);

    const ambiguous = await svc.dispatchDirectMessageAction({ senderJid: jid(2), text: '4' });
    assert.equal(ambiguous.handled, true);
    assert.equal(ambiguous.result?.success, false);
    assert.match(ambiguous.result?.error ?? '', /ambigu dan TIDAK diterapkan/);
    const afterA = svc.getActiveSession(GROUP_A)?.state as WerewolfState;
    const afterB = svc.getActiveSession(GROUP_B)?.state as WerewolfState;
    assert.equal(afterA.nightActions.seerTargetJid, undefined);
    assert.equal(afterB.nightActions.seerTargetJid, undefined);

    // Game B pindah ke investigasi siang: hanya A yang menunggu aksi malam.
    afterB.status = 'day_investigation';
    const routed = await svc.dispatchDirectMessageAction({ senderJid: jid(2), text: '4' });
    assert.equal(routed.handled, true);
    assert.equal(routed.groupJid, GROUP_A);
    assert.equal(routed.result?.success, true, routed.result?.error);
    const finalA = svc.getActiveSession(GROUP_A)?.state as WerewolfState;
    assert.equal(finalA.nightActions.seerTargetJid, jid(4));
  });
});

describe('W-M4: DM gagal + ww kartu', () => {
  test('ww kartu via DM mengirim ulang kartu sendiri; di grup ditolak', async () => {
    const svc = makeService();
    await openLobby(svc, GROUP_A, 1);
    const state = await startToNight(svc, GROUP_A, 1);
    assignRoles(state, ['werewolf', 'seer', 'guardian', 'villager', 'villager']);
    const out = await svc.dispatchDirectMessageAction({ senderJid: jid(2), text: 'ww kartu' });
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(out.result?.broadcastMessage, '');
    assert.equal(out.result?.directMessages?.[0]?.recipientJid, jid(2));
    assert.match(out.result?.directMessages?.[0]?.text ?? '', /PERANMU: 🔮 PENERAWANG/);

    const inGroup = await svc.dispatchAction({
      groupJid: GROUP_A,
      renderPng: false,
      action: { type: 'SHOW_ROLE_CARD', playerJid: jid(2) },
    });
    assert.equal(inGroup.result?.success, false);
    assert.match(inGroup.result?.error ?? '', /lewat DM/);
  });
});

interface PluginHarness {
  svc: ArcadeService;
  groupTexts: string[];
  dmTexts: Array<[string, string]>;
  warnings: unknown[];
  emitParticipant(event: CoreGroupParticipantUpdate): Promise<void>;
  emitDm(text: string, who: number): Promise<void>;
}

async function makePluginHarness(failDmFor: ReadonlySet<string> = new Set()): Promise<PluginHarness> {
  const svc = makeService();
  const groupTexts: string[] = [];
  const dmTexts: Array<[string, string]> = [];
  const warnings: unknown[] = [];
  const whatsapp = {
    isConnected: true,
    onMessage: () => () => undefined,
    onGroupParticipantUpdate: () => () => undefined,
    onConnectionState: () => () => undefined,
    sendText: async (to: string, text: string) => {
      if (to.endsWith('@g.us')) {
        groupTexts.push(text);
        return undefined;
      }
      if (failDmFor.has(to)) throw new Error('dm blocked');
      dmTexts.push([to, text]);
      return undefined;
    },
  } as unknown as WhatsAppPort;
  const handlers = new Map<string, (event: never) => Promise<void>>();
  const plugin = createArcadePlugin(whatsapp, {
    service: svc,
    werewolfTiming: {
      prologueBeatMs: 0,
      roleDmDelayMs: 0,
      roleDmRetryDelayMs: 0,
      postRolePauseMs: 0,
      nightDmDelayMs: 0,
      dawnBeatMs: 0,
      voteDmDelayMs: 0,
      voteResolutionBeatMs: 0,
      epilogueBeatMs: 0,
      awardBeatMs: 0,
      enablePhaseTimers: false,
    },
  });
  await plugin.load?.({
    logger: {
      debug() {},
      info() {},
      warn(obj: unknown) { warnings.push(obj); },
      error() {},
    },
    config: { commandPrefix: '!' },
    events: {
      on: (name: string, handler: (event: never) => Promise<void>) => {
        handlers.set(name, handler);
        return () => undefined;
      },
    },
    commands: { register: () => undefined },
    services: { has: () => false, get: () => undefined },
    messageGates: { register: () => undefined },
  } as unknown as PluginContext);
  return {
    svc,
    groupTexts,
    dmTexts,
    warnings,
    emitParticipant: async (event) => {
      await handlers.get('group.participants.changed')?.(event as never);
    },
    emitDm: async (text, who) => {
      const message: CoreMessage = {
        id: `MSG-${Date.now()}-${who}`,
        remoteJid: jid(who),
        senderJid: jid(who),
        pushName: NAMES[who - 1],
        text,
        timestamp: Date.now(),
        fromMe: false,
      } as CoreMessage;
      await handlers.get('message.received')?.(message as never);
    },
  };
}

describe('W-H5/W-M4: plugin (event peserta + DM gagal)', () => {
  test('event remove warga saat malam -> pengumuman netral di grup, game lanjut', async () => {
    const h = await makePluginHarness();
    await openLobby(h.svc, GROUP_A, 1, 6);
    const state = await startToNight(h.svc, GROUP_A, 1);
    assignRoles(state, ['werewolf', 'seer', 'guardian', 'villager', 'villager', 'villager']);
    await h.emitParticipant({
      groupJid: GROUP_A,
      action: 'remove',
      participantJids: [jid(4)],
      at: Date.now(),
    });
    const after = h.svc.getActiveSession(GROUP_A)?.state as WerewolfState;
    assert.equal(after.status, 'night');
    assert.equal(after.players[3].isEliminated, true);
    assert.equal(after.players[3].eliminatedBy, 'left');
    const announcement = h.groupTexts.find((text) => text.includes('PEMAIN KELUAR GRUP'));
    assert.ok(announcement, h.groupTexts.join('\n---\n'));
    assert.doesNotMatch(announcement, /Villager/);
  });

  test('event remove bukan peserta / action add -> tidak ada pengumuman', async () => {
    const h = await makePluginHarness();
    await openLobby(h.svc, GROUP_A, 1);
    await startToNight(h.svc, GROUP_A, 1);
    await h.emitParticipant({
      groupJid: GROUP_A,
      action: 'remove',
      participantJids: [jid(9)],
      at: Date.now(),
    });
    await h.emitParticipant({
      groupJid: GROUP_A,
      action: 'add',
      participantJids: [jid(2)],
      at: Date.now(),
    });
    assert.equal(h.groupTexts.filter((text) => text.includes('PEMAIN KELUAR')).length, 0);
  });

  test('DM kartu gagal -> dicatat, diumumkan sekali tanpa peran, permintaan kedua tidak spam', async () => {
    const h = await makePluginHarness(new Set([jid(2)]));
    await openLobby(h.svc, GROUP_A, 1);
    const state = await startToNight(h.svc, GROUP_A, 1);
    assignRoles(state, ['werewolf', 'seer', 'guardian', 'villager', 'villager']);
    await h.emitDm('ww kartu', 2);
    const announcements = h.groupTexts.filter((text) => text.includes('DM TIDAK TERKIRIM'));
    assert.equal(announcements.length, 1, h.groupTexts.join('\n---\n'));
    assert.match(announcements[0], /#2 Budi/);
    assert.doesNotMatch(announcements[0], /Seer/);
    assert.equal(h.warnings.length >= 1, true);
    await h.emitDm('ww kartu', 2);
    assert.equal(h.groupTexts.filter((text) => text.includes('DM TIDAK TERKIRIM')).length, 1);
  });
});
