import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WerewolfEngine,
  WEREWOLF_BANNERS,
  allocateWerewolfRoles,
  buildWerewolfAwardInput,
  getAliveWerewolfPlayers,
  getAliveNightActors,
  isActiveWolf,
} from '../dist/services/arcade/index.js';
import { computeWerewolfAwards } from '../dist/services/arcade/werewolf-awards.js';

const GROUP = '120363000000000001@g.us';

function makePlayers(count) {
  const names = [
    'Andi', 'Budi', 'Citra', 'Dewi', 'Eka', 'Fajar', 'Gita', 'Hadi',
    'Intan', 'Joko', 'Kiki', 'Lina', 'Miko', 'Nina', 'Oki', 'Putri', 'Qori',
  ];
  return Array.from({ length: count }, (_, i) => ({
    jid: `62811100${String(i + 1).padStart(3, '0')}@s.whatsapp.net`,
    name: names[i] || `Pemain${i + 1}`,
  }));
}

function setupLobby(engine, count, customConfig = {}) {
  const players = makePlayers(count);
  let state = engine.createInitialState({
    gameId: `ww-test-${count}`,
    groupJid: GROUP,
    host: { jid: players[0].jid, name: players[0].name, joinedAt: 1000 },
    customConfig: { seed: 42, minDiscussionMs: 0, ...customConfig },
  });
  for (let i = 1; i < count; i++) {
    const res = engine.processAction(state, {
      type: 'JOIN',
      playerJid: players[i].jid,
      payload: { playerName: players[i].name },
    });
    assert.equal(res.success, true, res.error);
    state = res.state;
  }
  return { state, players };
}

function startToNight1(engine, count, customConfig = {}) {
  const { state: lobbyState } = setupLobby(engine, count, customConfig);
  const started = engine.processAction(lobbyState, {
    type: 'START',
    playerJid: lobbyState.hostJid,
  });
  assert.equal(started.success, true, started.error);
  assert.equal(started.state.status, 'prologue');

  const dist = engine.processAction(started.state, {
    type: 'ADVANCE_PROLOGUE',
    playerJid: lobbyState.hostJid,
  });
  assert.equal(dist.success, true, dist.error);
  assert.equal(dist.state.status, 'role_distribution');

  const n1 = engine.processAction(dist.state, {
    type: 'START_NIGHT',
    playerJid: lobbyState.hostJid,
  });
  assert.equal(n1.success, true, n1.error);
  assert.equal(n1.state.status, 'night');
  assert.equal(n1.state.day, 1);

  return { startRes: started, distRes: dist, night1Res: n1, state: n1.state };
}

function assignExplicitRoles(state, roleMap) {
  const clone = structuredClone(state);
  let wolfCount = 0;
  for (const p of clone.players) {
    const r = roleMap[p.seat];
    assert.ok(r, `Missing explicit role for seat ${p.seat}`);
    p.role = r;
    p.originalRole = r;
    p.isEliminated = false;
    p.isTransformed = false;
    p.transformedFromExecutioner = false;
    p.isRevealedMayor = false;
    p.voteWeight = 1;
    p.bulletsLeft = r === 'sheriff' ? 2 : undefined;
    p.executionerTargetJid = undefined;
    p.consecutiveAfkRounds = 0;
    if (r === 'werewolf' || r === 'alpha_wolf' || r === 'infected') wolfCount += 1;
  }
  clone.telemetry.initialWolfCount = wolfCount;
  return clone;
}

function advanceDayNoLynchToNextNight(engine, state) {
  assert.equal(state.status, 'day_investigation');
  const open = engine.processAction(state, { type: 'OPEN_VOTE', playerJid: state.hostJid });
  assert.equal(open.success, true, open.error);
  assert.equal(open.state.status, 'day_vote_dm');

  let cur = open.state;
  for (const p of getAliveWerewolfPlayers(cur)) {
    const v = engine.processAction(cur, {
      type: 'VOTE',
      playerJid: p.jid,
      isDirectMessage: true,
      payload: { skip: true },
    });
    assert.equal(v.success, true, v.error);
    cur = v.state;
  }
  assert.equal(cur.status, 'vote_resolution');

  const nextNight = engine.processAction(cur, { type: 'START_NIGHT', playerJid: cur.hostJid });
  assert.equal(nextNight.success, true, nextNight.error);
  assert.equal(nextNight.state.status, 'night');
  return nextNight;
}

// ============================================================================
// 1. 12-ROLE ALLOCATION TABLE & LOBBY BOUNDS (5..16)
// ============================================================================

test('1. 12-role allocation table matches exact specs for 5..16 players and enforces min=5 max=16', () => {
  const engine = new WerewolfEngine();
  assert.equal(engine.minPlayers, 5);
  assert.equal(engine.maxPlayers, 16);

  const countRoles = (roles) =>
    roles.reduce((acc, r) => {
      acc[r] = (acc[r] || 0) + 1;
      return acc;
    }, {});

  const expected = {
    5: { werewolf: 1, seer: 1, guardian: 1, villager: 2 },
    6: { werewolf: 1, seer: 1, guardian: 1, sheriff: 1, jester: 1, villager: 1 },
    7: { werewolf: 1, seer: 1, guardian: 1, sheriff: 1, jester: 1, villager: 2 },
    8: { werewolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, jester: 1, villager: 1 },
    9: { alpha_wolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, villager: 1 },
    10: { alpha_wolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, executioner: 1, villager: 1 },
    11: { alpha_wolf: 1, werewolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, serial_killer: 1, villager: 1 },
    12: { alpha_wolf: 1, werewolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, serial_killer: 1, villager: 2 },
    13: { alpha_wolf: 1, werewolf: 1, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, executioner: 1, serial_killer: 1, villager: 2 },
    14: { alpha_wolf: 1, werewolf: 2, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, executioner: 1, serial_killer: 1, villager: 2 },
    15: { alpha_wolf: 1, werewolf: 2, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, executioner: 1, serial_killer: 1, villager: 3 },
    16: { alpha_wolf: 1, werewolf: 2, infected: 1, seer: 1, guardian: 1, sheriff: 1, mayor: 1, tracker: 1, jester: 1, executioner: 1, serial_killer: 1, villager: 4 },
  };

  for (let n = 5; n <= 16; n++) {
    const { roles } = allocateWerewolfRoles(n, 100 + n);
    assert.equal(roles.length, n);
    assert.deepEqual(countRoles(roles), expected[n], `Mismatch for ${n} players`);
  }

  // Reject < 5 players on START
  const { state: lobby4 } = setupLobby(engine, 4);
  const start4 = engine.processAction(lobby4, { type: 'START', playerJid: lobby4.hostJid });
  assert.equal(start4.success, false);

  // Reject 17th player on JOIN
  const { state: lobby16 } = setupLobby(engine, 16);
  const join17 = engine.processAction(lobby16, {
    type: 'JOIN',
    playerJid: '62811100099@s.whatsapp.net',
    payload: { playerName: 'Extra' },
  });
  assert.equal(join17.success, false);

  // Executioner target strictly excludes infected across many seeds
  for (let seed = 1; seed <= 25; seed++) {
    const { state } = startToNight1(engine, 10, { seed });
    const exec = state.players.find((p) => p.role === 'executioner');
    assert.ok(exec);
    const target = state.players.find((p) => p.jid === exec.executionerTargetJid);
    assert.ok(target);
    assert.notEqual(target.role, 'infected');
    assert.ok(['villager', 'seer', 'guardian', 'sheriff', 'mayor', 'tracker'].includes(target.role));
  }
});

// ============================================================================
// 2. TRUE SLEEPER INFECTED (PRE-N3 CARD, SEER, SHERIFF MISFIRE, PRE-N3 WIN, N3 TRANSFORM)
// ============================================================================

test('2. True Sleeper infected: Villager card pre-N3, scans clean, Sheriff misfires on pre-N3, transforms on N3', () => {
  const engine = new WerewolfEngine();
  const { distRes, state: baseState } = startToNight1(engine, 8, { seed: 7 });

  const infectedFromStart = distRes.state.players.find((p) => p.role === 'infected');
  assert.ok(infectedFromStart);
  const infectedDm = distRes.directMessages.find((d) => d.recipientJid === infectedFromStart.jid);
  assert.ok(infectedDm);
  assert.match(infectedDm.text, /VILLAGER/i);
  assert.doesNotMatch(infectedDm.text, /INFECTED/i);
  assert.equal(infectedDm.imageAsset, WEREWOLF_BANNERS.roles.villager);

  // Build deterministic 8p state on Night 1
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'jester',
    8: 'villager',
  });
  const [wolf, infected, seer, guard, sheriff] = state.players;

  // Infected cannot act on Night 1
  const infActN1 = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: infected.jid,
    isDirectMessage: true,
    payload: { targetNumber: 8 },
  });
  assert.equal(infActN1.success, false);

  // Night 1: Seer scans Infected -> scans as Villager (Tidak Mencurigakan), 0 seerEnemyHits
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  const n1Resolved = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { targetNumber: infected.seat },
  });
  assert.equal(n1Resolved.success, true);
  assert.equal(n1Resolved.state.status, 'day_investigation');
  const seerDmN1 = n1Resolved.directMessages.find(
    (d) => d.recipientJid === seer.jid && /Hasil Terawangan/i.test(d.text),
  );
  assert.ok(seerDmN1);
  assert.match(seerDmN1.text, /Tidak Mencurigakan/i);
  assert.equal(n1Resolved.state.telemetry.seerEnemyHitsByJid[seer.jid] ?? 0, 0);

  // Branch A: All active wolves die BEFORE Night 3 -> Villagers win even though Infected is alive!
  const branchPreN3Win = engine.processAction(n1Resolved.state, {
    type: 'MODERATE_ELIMINATE',
    playerJid: wolf.jid,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(branchPreN3Win.state.status, 'epilogue_win');
  assert.equal(branchPreN3Win.state.winnerFaction, 'villagers');

  // Branch B: Advance to Night 2 -> Sheriff shoots untransformed Infected -> BOTH die (misfire)!
  const night2Res = advanceDayNoLynchToNextNight(engine, n1Resolved.state);
  assert.equal(night2Res.state.day, 2);
  let branchMisfire = night2Res.state;
  branchMisfire = engine.processAction(branchMisfire, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  branchMisfire = engine.processAction(branchMisfire, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  branchMisfire = engine.processAction(branchMisfire, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  const misfireEnd = engine.processAction(branchMisfire, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: infected.seat },
  });
  assert.equal(misfireEnd.state.players.find((p) => p.jid === infected.jid).isEliminated, true);
  assert.equal(misfireEnd.state.players.find((p) => p.jid === sheriff.jid).isEliminated, true);
  assert.equal(misfireEnd.state.players.find((p) => p.jid === sheriff.jid).eliminatedBy, 'sheriff_misfire');
  assert.ok(misfireEnd.state.telemetry.sheriffMisfiredJids.includes(sheriff.jid));

  // Branch C: Skip Night 2 -> Advance to Night 3 -> Infected transforms + DM notif + pack notif!
  let n2Skip = night2Res.state;
  n2Skip = engine.processAction(n2Skip, { type: 'RESOLVE_NIGHT', playerJid: n2Skip.hostJid }).state;
  const night3Res = advanceDayNoLynchToNextNight(engine, n2Skip);
  assert.equal(night3Res.state.day, 3);
  const transformedInf = night3Res.state.players.find((p) => p.jid === infected.jid);
  assert.equal(transformedInf.isTransformed, true);
  assert.equal(isActiveWolf(transformedInf), true);
  assert.ok(night3Res.state.telemetry.infectedTransformedJids.includes(infected.jid));

  const infTransformDm = night3Res.directMessages.find((d) => d.recipientJid === infected.jid);
  assert.ok(infTransformDm);
  assert.match(infTransformDm.text, /TRANSFORMASI MALAM KE-3/i);
  const wolfPackNotifDm = night3Res.directMessages.find((d) => d.recipientJid === wolf.jid);
  assert.ok(wolfPackNotifDm);
  assert.match(wolfPackNotifDm.text, /KABAR KAWANAN/i);

  // Night 3: Seer scans transformed Infected -> WEREWOLF + seerEnemyHits++!
  // AND Sheriff shoots transformed Infected -> Infected dies, Sheriff LIVES, sheriffHits++!
  let n3 = night3Res.state;
  // Transformed infected CAN now act as wolf
  const infActN3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: infected.jid,
    isDirectMessage: true,
    payload: { skip: true },
  });
  assert.equal(infActN3.success, true);
  n3 = infActN3.state;
  n3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  n3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  n3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { targetNumber: infected.seat },
  }).state;
  const n3End = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: infected.seat },
  });
  const seerDmN3 = n3End.directMessages.find(
    (d) => d.recipientJid === seer.jid && /Hasil Terawangan/i.test(d.text),
  );
  assert.ok(seerDmN3);
  assert.match(seerDmN3.text, /WEREWOLF/i);
  assert.equal(n3End.state.telemetry.seerEnemyHitsByJid[seer.jid], 1);
  assert.equal(n3End.state.players.find((p) => p.jid === infected.jid).isEliminated, true);
  assert.equal(n3End.state.players.find((p) => p.jid === sheriff.jid).isEliminated, false);
  assert.equal(n3End.state.telemetry.sheriffHitsByJid[sheriff.jid], 1);
  assert.equal(n3End.state.telemetry.sheriffMisfiredJids.length, 0);
});

// ============================================================================
// 3. ALPHA WOLF: N1 LOCK, 2 DISTINCT TARGETS, GUARDIAN BLOCK, 3-NIGHT COOLDOWN, SUCCESS
// ============================================================================

test('3. Alpha Wolf Bloodlust: N1 lock, distinct target validation, Guardian block, 3-night cooldown, double-kill telemetry', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 9, { seed: 11 });
  let state = assignExplicitRoles(baseState, {
    1: 'alpha_wolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'tracker',
    8: 'jester',
    9: 'villager',
  });
  const [alpha, , seer, guard, , mayor, tracker, jester, villager] = state.players;

  // Night 1: Bloodlust locked!
  const n1Bloodlust = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: 8, secondTargetNumber: 9, bloodlust: true },
  });
  assert.equal(n1Bloodlust.success, false);
  assert.match(n1Bloodlust.error, /Malam ke-1/i);

  // Resolve Night 1 without kills -> advance to Night 2
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  state = advanceDayNoLynchToNextNight(engine, state).state;
  assert.equal(state.day, 2);

  // Night 2: Duplicate targets rejected
  const dupTarget = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: 9, secondTargetNumber: 9, bloodlust: true },
  });
  assert.equal(dupTarget.success, false);

  // Night 2: Bloodlust targeting Mayor (#6) & Villager (#9), but Guardian protects Mayor (#6)!
  const n2Alpha = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: mayor.seat, secondTargetNumber: villager.seat, bloodlust: true },
  });
  assert.equal(n2Alpha.success, true, n2Alpha.error);
  state = n2Alpha.state;
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: mayor.seat },
  }).state;
  // Tracker tracks Alpha during Bloodlust -> sees BOTH targets + killer catch!
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: tracker.jid,
    isDirectMessage: true,
    payload: { targetNumber: alpha.seat },
  }).state;
  const n2End = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });

  // Mayor survived due to Guardian, Villager died -> NOT a successful double-kill!
  assert.equal(n2End.state.players.find((p) => p.jid === mayor.jid).isEliminated, false);
  assert.equal(n2End.state.players.find((p) => p.jid === villager.jid).isEliminated, true);
  assert.equal(n2End.state.telemetry.guardianSavesByJid[guard.jid], 1);
  assert.ok(n2End.state.telemetry.closeCallJids.includes(mayor.jid));
  assert.equal(n2End.state.telemetry.alphaDoubleKillSuccessJids.length, 0);
  assert.equal(n2End.state.alphaBloodlustLastUsedDay, 2);

  // Tracker caught Alpha visiting both Mayor & Villager
  const trackerDm = n2End.directMessages.find((d) => d.recipientJid === tracker.jid);
  assert.ok(trackerDm);
  assert.match(trackerDm.text, new RegExp(mayor.name));
  assert.match(trackerDm.text, new RegExp(villager.name));
  assert.equal(n2End.state.telemetry.trackerKillerCatchesByJid[tracker.jid], 1);

  // Night 3: Bloodlust blocked by 3-night cooldown (2 + 3 = 5)
  let n3 = advanceDayNoLynchToNextNight(engine, n2End.state).state;
  assert.equal(n3.day, 3);
  const cd3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat, secondTargetNumber: jester.seat, bloodlust: true },
  });
  assert.equal(cd3.success, false);
  assert.match(cd3.error, /cooldown/i);

  // Night 4: Still blocked by cooldown
  n3 = engine.processAction(n3, { type: 'RESOLVE_NIGHT', playerJid: n3.hostJid }).state;
  let n4 = advanceDayNoLynchToNextNight(engine, n3).state;
  assert.equal(n4.day, 4);
  const cd4 = engine.processAction(n4, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat, secondTargetNumber: jester.seat, bloodlust: true },
  });
  assert.equal(cd4.success, false);

  // Night 5: Cooldown expired! Unblocked double-kill succeeds & records alphaDoubleKillSuccessJids!
  n4 = engine.processAction(n4, { type: 'RESOLVE_NIGHT', playerJid: n4.hostJid }).state;
  let n5 = advanceDayNoLynchToNextNight(engine, n4).state;
  assert.equal(n5.day, 5);
  const ok5 = engine.processAction(n5, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat, secondTargetNumber: jester.seat, bloodlust: true },
  });
  assert.equal(ok5.success, true, ok5.error);
  const n5End = engine.processAction(ok5.state, { type: 'RESOLVE_NIGHT', playerJid: n5.hostJid });
  assert.equal(n5End.state.players.find((p) => p.jid === seer.jid).isEliminated, true);
  assert.equal(n5End.state.players.find((p) => p.jid === jester.jid).isEliminated, true);
  assert.ok(n5End.state.telemetry.alphaDoubleKillSuccessJids.includes(alpha.jid));
});

// ============================================================================
// 4. SHERIFF: N1 LOCK, 2 BULLETS, MISFIRE VS JESTER KILL, GUARDIAN BLOCK
// ============================================================================

test('4. Sheriff: N1 lock, max 2 bullets, Jester kill does not misfire or win Jester, Double-Tap hits', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 7, { seed: 21 });
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'seer',
    3: 'guardian',
    4: 'sheriff',
    5: 'jester',
    6: 'villager',
    7: 'villager',
  });
  const [wolf, , , sheriff, jester, v1] = state.players;

  // Night 1: Sheriff cannot shoot; also not required in getAliveNightActors on Night 1
  assert.equal(getAliveNightActors(state).some((p) => p.jid === sheriff.jid), false);
  const n1Shot = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(n1Shot.success, false);

  // Move to Night 2
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  state = advanceDayNoLynchToNextNight(engine, state).state;
  assert.equal(state.day, 2);

  // Night 2: Sheriff shoots Jester -> Jester dies, Sheriff LIVES, Jester does NOT win, bullets=1
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: jester.seat },
  }).state;
  const n2End = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });
  assert.equal(n2End.state.status, 'day_investigation'); // Jester did NOT win!
  assert.equal(n2End.state.players.find((p) => p.jid === jester.jid).isEliminated, true);
  assert.equal(n2End.state.players.find((p) => p.jid === sheriff.jid).isEliminated, false);
  assert.equal(n2End.state.players.find((p) => p.jid === sheriff.jid).bulletsLeft, 1);
  assert.equal(n2End.state.telemetry.sheriffShotsFiredByJid[sheriff.jid], 1);
  assert.equal(n2End.state.telemetry.sheriffMisfiredJids.length, 0);

  // Move to Night 3: Sheriff shoots Villager protected by Guardian -> Villager lives, Sheriff lives, bullets=0
  let n3 = advanceDayNoLynchToNextNight(engine, n2End.state).state;
  const guard = n3.players.find((p) => p.role === 'guardian');
  n3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat },
  }).state;
  n3 = engine.processAction(n3, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat },
  }).state;
  const n3End = engine.processAction(n3, { type: 'RESOLVE_NIGHT', playerJid: n3.hostJid });
  assert.equal(n3End.state.players.find((p) => p.jid === v1.jid).isEliminated, false);
  assert.equal(n3End.state.players.find((p) => p.jid === sheriff.jid).isEliminated, false);
  assert.equal(n3End.state.players.find((p) => p.jid === sheriff.jid).bulletsLeft, 0);
  assert.equal(n3End.state.telemetry.sheriffShotsFiredByJid[sheriff.jid], 2);
  assert.equal(n3End.state.telemetry.sheriffMisfiredJids.length, 0);

  // Night 4: Out of bullets -> Sheriff shot rejected!
  const n4 = advanceDayNoLynchToNextNight(engine, n3End.state).state;
  const emptyShot = engine.processAction(n4, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(emptyShot.success, false);
  assert.match(emptyShot.error, /habis/i);
});

// ============================================================================
// 5. MAYOR: 2X DECISIVE VOTE & GUARDIAN NO-PROTECT AFTER REVEAL
// ============================================================================

test('5. Mayor: reveal gives permanent 2x vote, records mayorDecisiveVoteJids, blocks Guardian protection', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 8, { seed: 31 });
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'jester',
    8: 'villager',
  });
  const [wolf, , seer, guard, , mayor, , villager] = state.players;

  // Night 1: Seer scans Wolf (records seerEnemyHits + seerDiscoveredEnemyJids)
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  }).state;
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  assert.equal(state.status, 'day_investigation');

  // Mayor reveals during day_investigation
  const rev = engine.processAction(state, { type: 'REVEAL_MAYOR', playerJid: mayor.jid });
  assert.equal(rev.success, true, rev.error);
  state = rev.state;
  assert.equal(state.players.find((p) => p.jid === mayor.jid).isRevealedMayor, true);
  assert.equal(state.players.find((p) => p.jid === mayor.jid).voteWeight, 2);

  // Open secret vote: Mayor (weight 2) votes Wolf, Wolf votes Villager (1), Villager votes SKIP (1)
  // Without Mayor's +1 bonus, Wolf would have 1 vote (tied with Villager & SKIP, and < 2)!
  // With Mayor's 2x vote, Wolf gets 2 votes -> Wolf lynched -> Villagers win (pre-N3)!
  state = engine.processAction(state, { type: 'OPEN_VOTE', playerJid: state.hostJid }).state;
  state = engine.processAction(state, {
    type: 'VOTE',
    playerJid: mayor.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  }).state;
  state = engine.processAction(state, {
    type: 'VOTE',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  state = engine.processAction(state, {
    type: 'VOTE',
    playerJid: villager.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;

  const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
  assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, true);
  assert.ok(res.state.telemetry.mayorDecisiveVoteJids.includes(mayor.jid));
  assert.ok(res.state.telemetry.seerLynchedHitJids.includes(seer.jid));
  assert.equal(res.state.telemetry.totalVotesReceivedByJid[wolf.jid], 2);
  assert.equal(res.state.telemetry.correctEnemyVotesByJid[mayor.jid], 1);
  assert.equal(res.state.status, 'epilogue_win');
  assert.equal(res.state.winnerFaction, 'villagers');

  // Also test Guardian blocked from protecting revealed Mayor on Night 2
  let state2 = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'jester',
    8: 'villager',
  });
  state2 = engine.processAction(state2, { type: 'RESOLVE_NIGHT', playerJid: state2.hostJid }).state;
  state2 = engine.processAction(state2, { type: 'REVEAL_MAYOR', playerJid: mayor.jid }).state;
  state2 = advanceDayNoLynchToNextNight(engine, state2).state;

  const guardMayor = engine.processAction(state2, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: mayor.seat },
  });
  assert.equal(guardMayor.success, false);
  assert.match(guardMayor.error, /Mayor/i);
});

// ============================================================================
// 6. EXECUTIONER WIN & EXECUTIONER -> JESTER TRANSFORMATION + PLOT TWIST WIN
// ============================================================================

test('6. Executioner wins on target lynch; transforms to Jester on target night death and can win as Jester', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 10, { seed: 55 });
  let state = assignExplicitRoles(baseState, {
    1: 'alpha_wolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'tracker',
    8: 'jester',
    9: 'executioner',
    10: 'villager',
  });
  const [alpha, , , , , , , , exec, villager] = state.players;
  state.players.find((p) => p.jid === exec.jid).executionerTargetJid = villager.jid;

  // Path A: Target lynched on Day 1 -> Executioner wins immediately!
  let dayA = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  dayA = engine.processAction(dayA, { type: 'OPEN_VOTE', playerJid: dayA.hostJid }).state;
  dayA = engine.processAction(dayA, {
    type: 'VOTE',
    playerJid: exec.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  dayA = engine.processAction(dayA, {
    type: 'VOTE',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  const execWin = engine.processAction(dayA, { type: 'RESOLVE_VOTES', playerJid: dayA.hostJid });
  assert.equal(execWin.state.status, 'epilogue_win');
  assert.equal(execWin.state.winnerFaction, 'neutral');
  assert.equal(execWin.state.winnerRole, 'executioner');
  assert.deepEqual(execWin.state.winnerJids, [exec.jid]);

  // Path B: Alpha kills Villager on Night 1 -> Executioner turns into Jester -> gets lynched -> Plot Twist win!
  let nightB = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  const dawnB = engine.processAction(nightB, { type: 'RESOLVE_NIGHT', playerJid: nightB.hostJid });
  const turned = dawnB.state.players.find((p) => p.jid === exec.jid);
  assert.equal(turned.role, 'jester');
  assert.equal(turned.transformedFromExecutioner, true);
  assert.ok(dawnB.state.telemetry.executionerTurnedJesterJids.includes(exec.jid));
  assert.equal(dawnB.state.telemetry.firstNightVictimJid, villager.jid);
  const transformDm = dawnB.directMessages.find((d) => d.recipientJid === exec.jid);
  assert.ok(transformDm);
  assert.match(transformDm.text, /JESTER/i);

  let voteB = engine.processAction(dawnB.state, { type: 'OPEN_VOTE', playerJid: dawnB.state.hostJid }).state;
  voteB = engine.processAction(voteB, {
    type: 'VOTE',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: exec.seat },
  }).state;
  voteB = engine.processAction(voteB, {
    type: 'VOTE',
    playerJid: state.players[2].jid,
    isDirectMessage: true,
    payload: { targetNumber: exec.seat },
  }).state;
  const plotTwistWin = engine.processAction(voteB, { type: 'RESOLVE_VOTES', playerJid: voteB.hostJid });
  assert.equal(plotTwistWin.state.status, 'epilogue_win');
  assert.equal(plotTwistWin.state.winnerFaction, 'neutral');
  assert.equal(plotTwistWin.state.winnerRole, 'jester');
  assert.deepEqual(plotTwistWin.state.winnerJids, [exec.jid]);
  assert.equal(plotTwistWin.state.telemetry.jesterWinDay, 1);
});

// ============================================================================
// 7. SERIAL KILLER SOLO WIN & JESTER VOTE WIN VS MODERATION NON-WIN
// ============================================================================

test('7. Serial Killer solo win, Jester vote win vs MODERATE_ELIMINATE non-win, and ceremony flow', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 11, { seed: 77 });
  let state = assignExplicitRoles(baseState, {
    1: 'alpha_wolf',
    2: 'werewolf',
    3: 'infected',
    4: 'seer',
    5: 'guardian',
    6: 'sheriff',
    7: 'mayor',
    8: 'tracker',
    9: 'jester',
    10: 'serial_killer',
    11: 'villager',
  });
  const [alpha, wolf, , seer, , , , , jester, sk, villager] = state.players;

  // Seer scans Jester -> Tidak Mencurigakan
  let sCheck = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { targetNumber: jester.seat },
  }).state;
  const sCheckRes = engine.processAction(sCheck, { type: 'RESOLVE_NIGHT', playerJid: sCheck.hostJid });
  const jesterScanDm = sCheckRes.directMessages.find((d) => d.recipientJid === seer.jid);
  assert.match(jesterScanDm.text, /Tidak Mencurigakan/i);

  // MODERATE_ELIMINATE on Jester -> Jester NEVER wins!
  const modJester = engine.processAction(sCheckRes.state, {
    type: 'MODERATE_ELIMINATE',
    playerJid: jester.jid,
    payload: { targetNumber: jester.seat, reason: '2x media warn' },
  });
  assert.equal(modJester.success, true);
  assert.equal(modJester.state.players.find((p) => p.jid === jester.jid).eliminatedBy, 'moderation');
  assert.equal(modJester.state.status, 'day_investigation'); // Game continues, Jester did NOT win!

  // Jester lynched in day vote -> Jester WINS!
  let jesterVoteState = engine.processAction(sCheckRes.state, {
    type: 'OPEN_VOTE',
    playerJid: sCheckRes.state.hostJid,
  }).state;
  jesterVoteState = engine.processAction(jesterVoteState, {
    type: 'VOTE',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: jester.seat },
  }).state;
  jesterVoteState = engine.processAction(jesterVoteState, {
    type: 'VOTE',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: jester.seat },
  }).state;
  const jesterWin = engine.processAction(jesterVoteState, {
    type: 'RESOLVE_VOTES',
    playerJid: jesterVoteState.hostJid,
  });
  assert.equal(jesterWin.state.status, 'epilogue_win');
  assert.equal(jesterWin.state.winnerFaction, 'neutral');
  assert.equal(jesterWin.state.winnerRole, 'jester');
  assert.deepEqual(jesterWin.state.winnerJids, [jester.jid]);
  assert.equal(jesterWin.state.telemetry.jesterWinDay, 1);

  // Serial Killer solo win scenario: only SK + Alpha + Villager alive -> SK kills Alpha at night -> SK + Villager remain -> SK WINS!
  let skState = structuredClone(state);
  for (const p of skState.players) {
    if (![alpha.jid, sk.jid, villager.jid].includes(p.jid)) {
      p.isEliminated = true;
    }
  }
  skState = engine.processAction(skState, {
    type: 'NIGHT_ACTION',
    playerJid: sk.jid,
    isDirectMessage: true,
    payload: { targetNumber: alpha.seat },
  }).state;
  skState = engine.processAction(skState, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { skip: true },
  }).state;
  assert.equal(skState.status, 'epilogue_win');
  assert.equal(skState.winnerFaction, 'neutral');
  assert.equal(skState.winnerRole, 'serial_killer');
  assert.deepEqual(skState.winnerJids, [sk.jid]);
  assert.equal(skState.telemetry.skKillsByJid[sk.jid], 1);

  // Award snapshot + full ceremony completion
  const snapshot = buildWerewolfAwardInput(skState);
  assert.equal(snapshot.winnerFaction, 'neutral');
  assert.deepEqual(snapshot.winnerJids, [sk.jid]);
  assert.equal(snapshot.telemetry.skKillsByJid[sk.jid], 1);

  const awards = engine.processAction(skState, { type: 'START_AWARDS', playerJid: skState.hostJid });
  assert.equal(awards.state.status, 'award_ceremony');
  assert.equal(awards.isGameOver, false);

  const finished = engine.processAction(awards.state, {
    type: 'FINISH_CEREMONY',
    playerJid: awards.state.hostJid,
  });
  assert.equal(finished.state.status, 'finished');
  assert.equal(finished.isGameOver, true);
  assert.match(finished.broadcastMessage, /PENGUNGKAPAN PERAN/i);
  assert.match(finished.broadcastMessage, /Kronologi Singkat/i);
});

// ============================================================================
// 8. STRICTLY ANONYMOUS DM VOTING, READY_TO_VOTE GATE, TIE / <2 NO-LYNCH & AFK KILL
// ============================================================================

test('8. Anonymous DM voting, locked ballot, READY_TO_VOTE min discussion gate, tie/No Lynch & 2x AFK idle-kill', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 5, { seed: 99, minDiscussionMs: 30_000 });
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'seer',
    3: 'guardian',
    4: 'villager',
    5: 'villager',
  });
  const [p1, p2, p3, p4, p5] = state.players;

  const t0 = 1_000_000;
  state = engine.processAction(state, {
    type: 'RESOLVE_NIGHT',
    playerJid: state.hostJid,
    payload: { now: t0 },
  }).state;
  assert.equal(state.status, 'day_investigation');

  // READY_TO_VOTE: 3/5 (>50%) ready before minDiscussionMs -> waits!
  state = engine.processAction(state, { type: 'READY_TO_VOTE', playerJid: p1.jid, payload: { now: t0 + 5_000 } }).state;
  state = engine.processAction(state, { type: 'READY_TO_VOTE', playerJid: p2.jid, payload: { now: t0 + 6_000 } }).state;
  const r3Early = engine.processAction(state, { type: 'READY_TO_VOTE', playerJid: p3.jid, payload: { now: t0 + 10_000 } });
  assert.equal(r3Early.success, true);
  assert.equal(r3Early.state.status, 'day_investigation');
  assert.match(r3Early.broadcastMessage, /menunggu sisa waktu minimal diskusi/i);

  // After minDiscussionMs elapsed -> advances to day_vote_dm!
  const r4After = engine.processAction(r3Early.state, {
    type: 'READY_TO_VOTE',
    playerJid: p4.jid,
    payload: { now: t0 + 35_000 },
  });
  assert.equal(r4After.state.status, 'day_vote_dm');
  assert.equal(r4After.directMessages.length, 5);
  state = r4After.state;

  // Group (non-DM) vote is REJECTED!
  const groupVote = engine.processAction(state, {
    type: 'VOTE',
    playerJid: p1.jid,
    isDirectMessage: false,
    payload: { targetNumber: 2 },
  });
  assert.equal(groupVote.success, false);

  // Valid DM vote is LOCKED once cast (cannot change!)
  const v1 = engine.processAction(state, {
    type: 'VOTE',
    playerJid: p1.jid,
    isDirectMessage: true,
    payload: { targetNumber: 2 },
  });
  assert.equal(v1.success, true);
  assert.equal(v1.broadcastMessage, ''); // Never broadcasts individual vote!
  const revote = engine.processAction(v1.state, {
    type: 'VOTE',
    playerJid: p1.jid,
    isDirectMessage: true,
    payload: { targetNumber: 3 },
  });
  assert.equal(revote.success, false);
  assert.match(revote.error, /terkunci/i);

  // Self-vote is REJECTED!
  const selfVote = engine.processAction(v1.state, {
    type: 'VOTE',
    playerJid: p2.jid,
    isDirectMessage: true,
    payload: { targetNumber: 2 },
  });
  assert.equal(selfVote.success, false);

  // Tie (2 votes for #2 [from p1 & p4], 2 votes for #4 [from p2 & p3]; p5 AFK #1) -> No Lynch & STRICTLY ANONYMOUS tally!
  state = v1.state;
  state = engine.processAction(state, { type: 'VOTE', playerJid: p4.jid, isDirectMessage: true, payload: { targetNumber: 2 } }).state;
  state = engine.processAction(state, { type: 'VOTE', playerJid: p2.jid, isDirectMessage: true, payload: { targetNumber: 4 } }).state;
  state = engine.processAction(state, { type: 'VOTE', playerJid: p3.jid, isDirectMessage: true, payload: { targetNumber: 4 } }).state;

  const tieRes = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
  assert.equal(tieRes.state.status, 'vote_resolution');
  assert.match(tieRes.broadcastMessage, /NO LYNCH/i);
  // Strict anonymity: voter names p1/p3/p5 must NOT appear in tally!
  assert.doesNotMatch(tieRes.broadcastMessage, new RegExp(p1.name));
  assert.doesNotMatch(tieRes.broadcastMessage, new RegExp(p3.name));
  assert.doesNotMatch(tieRes.broadcastMessage, new RegExp(p5.name));
  // Close call recorded for tied candidates #2 & #4
  assert.ok(tieRes.state.telemetry.closeCallJids.includes(p2.jid));
  assert.ok(tieRes.state.telemetry.closeCallJids.includes(p4.jid));
  // p5 missed 1 vote -> consecutiveAfkRounds === 1 (still alive)
  assert.equal(tieRes.state.players.find((p) => p.jid === p5.jid).consecutiveAfkRounds, 1);
  assert.equal(tieRes.state.players.find((p) => p.jid === p5.jid).isEliminated, false);

  // Night 2 -> Day 2 Vote: p5 AFK 2nd consecutive round -> AFK idle-kill!
  let n2 = engine.processAction(tieRes.state, { type: 'START_NIGHT', playerJid: tieRes.state.hostJid }).state;
  n2 = engine.processAction(n2, { type: 'RESOLVE_NIGHT', playerJid: n2.hostJid }).state;
  let d2Vote = engine.processAction(n2, { type: 'OPEN_VOTE', playerJid: n2.hostJid }).state;
  // Everyone except p5 votes SKIP; p1 casts 1 vote for p2 (< 2 votes = No Lynch)
  d2Vote = engine.processAction(d2Vote, { type: 'VOTE', playerJid: p1.jid, isDirectMessage: true, payload: { targetNumber: 2 } }).state;
  d2Vote = engine.processAction(d2Vote, { type: 'VOTE', playerJid: p2.jid, isDirectMessage: true, payload: { skip: true } }).state;
  d2Vote = engine.processAction(d2Vote, { type: 'VOTE', playerJid: p3.jid, isDirectMessage: true, payload: { skip: true } }).state;
  d2Vote = engine.processAction(d2Vote, { type: 'VOTE', playerJid: p4.jid, isDirectMessage: true, payload: { skip: true } }).state;

  const d2Res = engine.processAction(d2Vote, { type: 'RESOLVE_VOTES', playerJid: d2Vote.hostJid });
  assert.equal(d2Res.state.players.find((p) => p.jid === p2.jid).isEliminated, false); // < 2 votes & SKIP > top
  assert.equal(d2Res.state.players.find((p) => p.jid === p5.jid).isEliminated, true);
  assert.equal(d2Res.state.players.find((p) => p.jid === p5.jid).eliminatedBy, 'afk');
  assert.equal(d2Res.state.telemetry.votingRoundsCompleted, 2);
});

// ============================================================================
// 9. TIMEOUT PHASE PIPELINE, DAWN TRANSITION & TELEMETRY -> AWARDS CONTRACT
// ============================================================================

test('9. handleTurnTimeout walks full phase pipeline, Sheriff double-tap & awards contract integration', () => {
  const engine = new WerewolfEngine();
  const { state: lobby } = setupLobby(engine, 11, { seed: 123, useDawnTransition: true });

  const s1 = engine.processAction(lobby, { type: 'START', playerJid: lobby.hostJid });
  assert.equal(s1.state.status, 'prologue');
  const s2 = engine.handleTurnTimeout(s1.state);
  assert.equal(s2.state.status, 'role_distribution');
  const s3 = engine.handleTurnTimeout(s2.state);
  assert.equal(s3.state.status, 'night');
  assert.equal(s3.state.day, 1);

  // Assign deterministic 11p roles & test dawn_transition + Sheriff double-tap across Night 2 & Night 3
  let st = assignExplicitRoles(s3.state, {
    1: 'alpha_wolf',
    2: 'werewolf',
    3: 'infected',
    4: 'seer',
    5: 'guardian',
    6: 'sheriff',
    7: 'mayor',
    8: 'tracker',
    9: 'jester',
    10: 'serial_killer',
    11: 'villager',
  });
  const [alpha, wolf, , , , sheriff, , , , sk, villager] = st.players;

  // Night 1: Alpha kills Villager (firstNightVictimJid) -> dawn_transition -> day_investigation
  st = engine.processAction(st, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  const dawnTrans = engine.handleTurnTimeout(st);
  assert.equal(dawnTrans.state.status, 'dawn_transition');
  assert.equal(dawnTrans.state.telemetry.firstNightVictimJid, villager.jid);

  const dayInv = engine.handleTurnTimeout(dawnTrans.state);
  assert.equal(dayInv.state.status, 'day_investigation');

  // Timeout day_investigation -> day_vote_dm -> vote_resolution -> night 2
  const voteDm = engine.handleTurnTimeout(dayInv.state);
  assert.equal(voteDm.state.status, 'day_vote_dm');
  const voteRes = engine.handleTurnTimeout(voteDm.state);
  assert.equal(voteRes.state.status, 'vote_resolution');
  const n2 = engine.handleTurnTimeout(voteRes.state);
  assert.equal(n2.state.status, 'night');
  assert.equal(n2.state.day, 2);

  // Night 2: Sheriff shoots Wolf (#2) (hit 1/2), then eliminate SK on Night 3 (hit 2/2)
  let cur = engine.processAction(n2.state, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  }).state;
  cur = engine.handleTurnTimeout(cur).state; // dawn_transition
  cur = engine.handleTurnTimeout(cur).state; // day_investigation
  // Skip vote via all players SKIP to avoid AFK kill
  cur = advanceDayNoLynchToNextNight(engine, cur).state; // night 3 (infected transforms!)
  assert.equal(cur.day, 3);

  // Night 3: Sheriff shoots SK (#10) -> 2/2 hits, 0 misfires!
  cur = engine.processAction(cur, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: sk.seat },
  }).state;
  cur = engine.handleTurnTimeout(cur).state; // dawn_transition
  cur = engine.handleTurnTimeout(cur).state; // day_investigation
  assert.equal(cur.telemetry.sheriffShotsFiredByJid[sheriff.jid], 2);
  assert.equal(cur.telemetry.sheriffHitsByJid[sheriff.jid], 2);
  assert.equal(cur.telemetry.sheriffMisfiredJids.length, 0);

  // Eliminate remaining wolves via moderation to trigger villagers epilogue_win
  cur = engine.processAction(cur, { type: 'MODERATE_ELIMINATE', playerJid: alpha.jid, payload: { targetNumber: alpha.seat } }).state;
  const winRes = engine.processAction(cur, { type: 'MODERATE_ELIMINATE', playerJid: cur.players[2].jid, payload: { targetNumber: 3 } });
  assert.equal(winRes.state.status, 'epilogue_win');
  assert.equal(winRes.state.winnerFaction, 'villagers');

  // Verify buildWerewolfAwardInput integrates seamlessly with computeWerewolfAwards!
  const awardInput = buildWerewolfAwardInput(winRes.state);
  const awards = computeWerewolfAwards(awardInput);
  assert.ok(awards.length >= 1 && awards.length <= 4);
  assert.ok(
    awards.some((a) => a.awardId === 'double-tap' && a.recipientJid === sheriff.jid),
    'Expected Sheriff to receive Mythic double-tap award',
  );
  assert.ok(
    awards.some((a) => a.awardId === 'first-blood' && a.recipientJid === villager.jid),
    'Expected Night 1 victim to receive Bronze first-blood award',
  );

  // Timeout epilogue_win -> award_ceremony -> finished
  const awPhase = engine.handleTurnTimeout(winRes.state);
  assert.equal(awPhase.state.status, 'award_ceremony');
  assert.equal(awPhase.isGameOver, false);
  const finPhase = engine.handleTurnTimeout(awPhase.state);
  assert.equal(finPhase.state.status, 'finished');
  assert.equal(finPhase.isGameOver, true);
});

// ============================================================================
// 10. W3 AUDIT: NON-HOST OPEN_VOTE REJECTED & PRE-N3 INFECTED DEATH REVEAL
// ============================================================================

test('10. Non-host OPEN_VOTE is rejected (directed to siap vote) & pre-N3 infected death reveals Villager only', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 8, { seed: 201 });
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'infected',
    3: 'seer',
    4: 'guardian',
    5: 'sheriff',
    6: 'mayor',
    7: 'jester',
    8: 'villager',
  });
  const [wolf, infected, seer] = state.players;

  // Night 1: Wolf kills untransformed Infected -> death broadcast MUST reveal Villager, NOT Infected!
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: infected.seat },
  }).state;
  const dawnRes = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });
  assert.equal(dawnRes.state.status, 'day_investigation');
  assert.equal(dawnRes.state.players.find((p) => p.jid === infected.jid).isEliminated, true);
  assert.match(dawnRes.broadcastMessage, /Villager/i);
  assert.doesNotMatch(dawnRes.broadcastMessage, /Infected/i);

  // STATUS dead roster must also conceal untransformed Infected as Villager
  const statusRes = engine.processAction(dawnRes.state, { type: 'STATUS', playerJid: seer.jid });
  assert.equal(statusRes.success, true);
  assert.match(statusRes.broadcastMessage, /Villager/i);
  assert.doesNotMatch(statusRes.broadcastMessage, /Infected/i);

  // Non-host OPEN_VOTE is rejected and directed to `siap vote`
  const nonHostOpen = engine.processAction(dawnRes.state, {
    type: 'OPEN_VOTE',
    playerJid: seer.jid,
  });
  assert.equal(nonHostOpen.success, false);
  assert.match(nonHostOpen.error, /siap vote/i);

  // Host OPEN_VOTE succeeds
  const hostOpen = engine.processAction(dawnRes.state, {
    type: 'OPEN_VOTE',
    playerJid: dawnRes.state.hostJid,
  });
  assert.equal(hostOpen.success, true);
  assert.equal(hostOpen.state.status, 'day_vote_dm');

  // End match -> FINISH_CEREMONY reveals the true original Infected role!
  const modEnd = engine.processAction(hostOpen.state, {
    type: 'MODERATE_ELIMINATE',
    playerJid: wolf.jid,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(modEnd.state.status, 'epilogue_win');
  const fin = engine.processAction(modEnd.state, {
    type: 'FINISH_CEREMONY',
    playerJid: modEnd.state.hostJid,
  });
  assert.match(fin.broadcastMessage, /Infected \(True Sleeper/i);
});

// ============================================================================
// 11. W3 AUDIT: ALPHA BLOODLUST MULTI-WOLF COLLISION & ALPHA DEATH CANCELS BLOODLUST
// ============================================================================

test('11. Alpha Bloodlust resolves multi-wolf collision cleanly & Alpha death cancels Bloodlust without burning cooldown', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 14, { seed: 303 });
  let state = assignExplicitRoles(baseState, {
    1: 'alpha_wolf',
    2: 'werewolf',
    3: 'werewolf',
    4: 'infected',
    5: 'seer',
    6: 'guardian',
    7: 'sheriff',
    8: 'mayor',
    9: 'tracker',
    10: 'jester',
    11: 'executioner',
    12: 'serial_killer',
    13: 'villager',
    14: 'villager',
  });
  const [alpha, w2, w3, , , , , , , , , , v1, v2] = state.players;

  // Move to Night 2
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  const n2Base = advanceDayNoLynchToNextNight(engine, state).state;
  assert.equal(n2Base.day, 2);

  // Branch A: Multi-wolf collision — Alpha chooses (v1, v2), BOTH w2 & w3 vote v2!
  // Engine must exclude v2 from primary pack tally so BOTH v1 and v2 are attacked & killed!
  let col = n2Base;
  col = engine.processAction(col, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat, secondTargetNumber: v2.seat, bloodlust: true },
  }).state;
  col = engine.processAction(col, {
    type: 'NIGHT_ACTION',
    playerJid: w2.jid,
    isDirectMessage: true,
    payload: { targetNumber: v2.seat },
  }).state;
  col = engine.processAction(col, {
    type: 'NIGHT_ACTION',
    playerJid: w3.jid,
    isDirectMessage: true,
    payload: { targetNumber: v2.seat },
  }).state;
  const colEnd = engine.processAction(col, { type: 'RESOLVE_NIGHT', playerJid: col.hostJid });
  assert.equal(colEnd.state.players.find((p) => p.jid === v1.jid).isEliminated, true);
  assert.equal(colEnd.state.players.find((p) => p.jid === v2.jid).isEliminated, true);
  assert.ok(colEnd.state.telemetry.alphaDoubleKillSuccessJids.includes(alpha.jid));
  assert.equal(colEnd.state.alphaBloodlustLastUsedDay, 2);

  // Branch B: Alpha dies via MODERATE_ELIMINATE during Night 2 after queuing Bloodlust ->
  // Bloodlust is cancelled, v2 is NOT killed by Bloodlust, and alphaBloodlustLastUsedDay is NOT set!
  let cancelSt = n2Base;
  cancelSt = engine.processAction(cancelSt, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat, secondTargetNumber: v2.seat, bloodlust: true },
  }).state;
  cancelSt = engine.processAction(cancelSt, {
    type: 'NIGHT_ACTION',
    playerJid: w2.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat },
  }).state;
  cancelSt = engine.processAction(cancelSt, {
    type: 'MODERATE_ELIMINATE',
    playerJid: alpha.jid,
    payload: { targetNumber: alpha.seat },
  }).state;
  assert.equal(cancelSt.nightActions.alphaSecondTargetJid, undefined);
  const cancelEnd = engine.processAction(cancelSt, { type: 'RESOLVE_NIGHT', playerJid: cancelSt.hostJid });
  assert.equal(cancelEnd.state.players.find((p) => p.jid === v1.jid).isEliminated, true);
  assert.equal(cancelEnd.state.players.find((p) => p.jid === v2.jid).isEliminated, false);
  assert.equal(cancelEnd.state.alphaBloodlustLastUsedDay, undefined);
  assert.equal(cancelEnd.state.telemetry.alphaDoubleKillSuccessJids.length, 0);

  // Branch C: Alpha queues Bloodlust (v1, v2), but v1 dies via MODERATE_ELIMINATE mid-night ->
  // Only 1 distinct target (v2) remains; v2 is killed as single wolf kill & Bloodlust cooldown is NOT consumed!
  let singleSt = n2Base;
  singleSt = engine.processAction(singleSt, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: v1.seat, secondTargetNumber: v2.seat, bloodlust: true },
  }).state;
  singleSt = engine.processAction(singleSt, {
    type: 'MODERATE_ELIMINATE',
    playerJid: v1.jid,
    payload: { targetNumber: v1.seat },
  }).state;
  const singleEnd = engine.processAction(singleSt, { type: 'RESOLVE_NIGHT', playerJid: singleSt.hostJid });
  assert.equal(singleEnd.state.players.find((p) => p.jid === v2.jid).isEliminated, true);
  assert.equal(singleEnd.state.alphaBloodlustLastUsedDay, undefined);
  assert.equal(singleEnd.state.telemetry.alphaDoubleKillSuccessJids.length, 0);
});

// ============================================================================
// 12. W3 AUDIT: MODERATE_ELIMINATE CLEANS NIGHT ACTIONS & SHERIFF BULLET + SIMULTANEOUS + GUARDIAN MISFIRE
// ============================================================================

test('12. MODERATE_ELIMINATE clears all nightActions & spares Sheriff bullet on dead target; Sheriff simultaneous wolf kill & Guardian misfire block', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 11, { seed: 404 });
  let state = assignExplicitRoles(baseState, {
    1: 'alpha_wolf',
    2: 'werewolf',
    3: 'infected',
    4: 'seer',
    5: 'guardian',
    6: 'sheriff',
    7: 'mayor',
    8: 'tracker',
    9: 'jester',
    10: 'serial_killer',
    11: 'villager',
  });
  const [alpha, wolf, , seer, guard, sheriff, mayor, tracker, jester, sk, villager] = state.players;

  // Move to Night 2
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  const n2Base = advanceDayNoLynchToNextNight(engine, state).state;

  // Part A: Every night actor queues an action, then MODERATE_ELIMINATE clears their specific fields!
  let modSt = n2Base;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: alpha.jid, isDirectMessage: true, payload: { targetNumber: villager.seat, secondTargetNumber: mayor.seat, bloodlust: true } }).state;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: seer.jid, isDirectMessage: true, payload: { targetNumber: wolf.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: guard.jid, isDirectMessage: true, payload: { targetNumber: mayor.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: sheriff.jid, isDirectMessage: true, payload: { targetNumber: jester.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: tracker.jid, isDirectMessage: true, payload: { targetNumber: wolf.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'NIGHT_ACTION', playerJid: sk.jid, isDirectMessage: true, payload: { targetNumber: villager.seat } }).state;

  // Eliminate Seer, Guardian, Tracker, SK, and Sheriff's target (Jester) before RESOLVE_NIGHT!
  modSt = engine.processAction(modSt, { type: 'MODERATE_ELIMINATE', playerJid: seer.jid, payload: { targetNumber: seer.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'MODERATE_ELIMINATE', playerJid: guard.jid, payload: { targetNumber: guard.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'MODERATE_ELIMINATE', playerJid: tracker.jid, payload: { targetNumber: tracker.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'MODERATE_ELIMINATE', playerJid: sk.jid, payload: { targetNumber: sk.seat } }).state;
  modSt = engine.processAction(modSt, { type: 'MODERATE_ELIMINATE', playerJid: jester.jid, payload: { targetNumber: jester.seat } }).state;

  assert.equal(modSt.nightActions.seerTargetJid, undefined);
  assert.equal(modSt.nightActions.guardianTargetJid, undefined);
  assert.equal(modSt.nightActions.trackerTargetJid, undefined);
  assert.equal(modSt.nightActions.skTargetJid, undefined);

  // Resolve Night 2 -> Sheriff's target (Jester) already died, so Sheriff MUST keep 2 bullets!
  const modResolved = engine.processAction(modSt, { type: 'RESOLVE_NIGHT', playerJid: modSt.hostJid });
  assert.equal(modResolved.state.players.find((p) => p.jid === sheriff.jid).bulletsLeft, 2);
  assert.equal(modResolved.state.telemetry.sheriffShotsFiredByJid[sheriff.jid] ?? 0, 0);

  // Also test MODERATE_ELIMINATE on Sheriff itself clears sheriffTargetJid
  let modSheriffSt = engine.processAction(n2Base, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  }).state;
  modSheriffSt = engine.processAction(modSheriffSt, {
    type: 'MODERATE_ELIMINATE',
    playerJid: sheriff.jid,
    payload: { targetNumber: sheriff.seat },
  }).state;
  assert.equal(modSheriffSt.nightActions.sheriffTargetJid, undefined);

  // Also verify Tracker does NOT report a phantom visit for a player moderated out mid-night
  let trackerSt = n2Base;
  trackerSt = engine.processAction(trackerSt, {
    type: 'NIGHT_ACTION',
    playerJid: sk.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  trackerSt = engine.processAction(trackerSt, {
    type: 'NIGHT_ACTION',
    playerJid: tracker.jid,
    isDirectMessage: true,
    payload: { targetNumber: sk.seat },
  }).state;
  trackerSt = engine.processAction(trackerSt, {
    type: 'MODERATE_ELIMINATE',
    playerJid: sk.jid,
    payload: { targetNumber: sk.seat },
  }).state;
  assert.equal(trackerSt.nightActions.skTargetJid, undefined);
  const trackerRes = engine.processAction(trackerSt, { type: 'RESOLVE_NIGHT', playerJid: trackerSt.hostJid });
  const trackerDm = (trackerRes.directMessages ?? []).find((dm) => dm.recipientJid === tracker.jid);
  assert.ok(trackerDm, 'Tracker must receive tracking DM');
  assert.match(trackerDm.text, /tidak keluar rumah semalam/i);
  assert.doesNotMatch(trackerDm.text, new RegExp(villager.name));

  // Part B: Simultaneous kill — Wolf kills Sheriff & Sheriff shoots Wolf on Night 2 -> BOTH die, sheriffHits=1!
  let simSt = n2Base;
  simSt = engine.processAction(simSt, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: sheriff.seat },
  }).state;
  simSt = engine.processAction(simSt, {
    type: 'NIGHT_ACTION',
    playerJid: alpha.jid,
    isDirectMessage: true,
    payload: { targetNumber: sheriff.seat },
  }).state;
  simSt = engine.processAction(simSt, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  }).state;
  const simEnd = engine.processAction(simSt, { type: 'RESOLVE_NIGHT', playerJid: simSt.hostJid });
  assert.equal(simEnd.state.players.find((p) => p.jid === wolf.jid).isEliminated, true);
  assert.equal(simEnd.state.players.find((p) => p.jid === sheriff.jid).isEliminated, true);
  assert.equal(simEnd.state.telemetry.sheriffHitsByJid[sheriff.jid], 1);
  assert.equal(simEnd.state.telemetry.sheriffMisfiredJids.length, 0);

  // Part C: Guardian blocks Sheriff misfire on Villager -> Villager survives, Sheriff survives, guardianSaves=1!
  let guardBlockSt = n2Base;
  guardBlockSt = engine.processAction(guardBlockSt, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  guardBlockSt = engine.processAction(guardBlockSt, {
    type: 'NIGHT_ACTION',
    playerJid: sheriff.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state;
  const guardBlockEnd = engine.processAction(guardBlockSt, {
    type: 'RESOLVE_NIGHT',
    playerJid: guardBlockSt.hostJid,
  });
  assert.equal(guardBlockEnd.state.players.find((p) => p.jid === villager.jid).isEliminated, false);
  assert.equal(guardBlockEnd.state.players.find((p) => p.jid === sheriff.jid).isEliminated, false);
  assert.equal(guardBlockEnd.state.telemetry.sheriffMisfiredJids.length, 0);
  assert.equal(guardBlockEnd.state.telemetry.guardianSavesByJid[guard.jid], 1);
});

// ============================================================================
// 13. W3 AUDIT: JESTER AFK IDLE-KILL DOES NOT WIN
// ============================================================================

test('13. Jester eliminated via 2 consecutive AFK timeouts does NOT win', () => {
  const engine = new WerewolfEngine();
  const { state: baseState } = startToNight1(engine, 6, { seed: 505 });
  let state = assignExplicitRoles(baseState, {
    1: 'werewolf',
    2: 'seer',
    3: 'guardian',
    4: 'sheriff',
    5: 'jester',
    6: 'villager',
  });
  const [wolf, seer, guard, sheriff, jester, villager] = state.players;

  // Round 1: Everyone votes SKIP except Jester (AFK #1)
  state = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid }).state;
  state = engine.processAction(state, { type: 'OPEN_VOTE', playerJid: state.hostJid }).state;
  for (const voter of [wolf, seer, guard, sheriff, villager]) {
    state = engine.processAction(state, {
      type: 'VOTE',
      playerJid: voter.jid,
      isDirectMessage: true,
      payload: { skip: true },
    }).state;
  }
  const r1 = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
  assert.equal(r1.state.status, 'vote_resolution');
  assert.equal(r1.state.players.find((p) => p.jid === jester.jid).consecutiveAfkRounds, 1);
  assert.equal(r1.state.players.find((p) => p.jid === jester.jid).isEliminated, false);

  // Round 2: Everyone votes SKIP except Jester (AFK #2) -> Jester dies by AFK & NEVER wins!
  let n2 = engine.processAction(r1.state, { type: 'START_NIGHT', playerJid: r1.state.hostJid }).state;
  n2 = engine.processAction(n2, { type: 'RESOLVE_NIGHT', playerJid: n2.hostJid }).state;
  let d2 = engine.processAction(n2, { type: 'OPEN_VOTE', playerJid: n2.hostJid }).state;
  for (const voter of [wolf, seer, guard, sheriff, villager]) {
    d2 = engine.processAction(d2, {
      type: 'VOTE',
      playerJid: voter.jid,
      isDirectMessage: true,
      payload: { skip: true },
    }).state;
  }
  const r2 = engine.processAction(d2, { type: 'RESOLVE_VOTES', playerJid: d2.hostJid });
  const deadJester = r2.state.players.find((p) => p.jid === jester.jid);
  assert.equal(deadJester.isEliminated, true);
  assert.equal(deadJester.eliminatedBy, 'afk');
  assert.equal(r2.state.status, 'vote_resolution'); // Game continues, Jester did NOT win!
  assert.notEqual(r2.state.winnerFaction, 'neutral');
});
