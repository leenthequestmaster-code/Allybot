import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WerewolfEngine,
  WEREWOLF_BANNERS,
  WEREWOLF_ELIMINATION_CAUSE_LABELS,
  WEREWOLF_PHASE_LABELS,
  WEREWOLF_ROLE_LABELS,
  allocateWerewolfRoles,
  buildWerewolfAwardInput,
  buildWerewolfPrologueSummary,
  getAliveWerewolfPlayers,
  getAliveNightActors,
  getWerewolfPlayerEffectiveRole,
  isActiveWolf,
  isWolfAura,
  normalizeWerewolfRoleAlias,
  parseWerewolfClaim,
} from '../dist/services/arcade/index.js';
import { computeWerewolfAwards } from '../dist/services/arcade/werewolf-awards.js';
import { loadStaticBannerAsset } from '../dist/framework/plugins/arcade.js';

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
// 1. 25-ROLE ALLOCATION (§18/§19/§20): CORE + ROTATION SLOTS + VILLAGER TABLE,
//    DETERMINISTIC SEED, CONSTRAINT SWEEP, SEED IN GAME LOG
// ============================================================================

test('1. Rebalance allocator: fixed core, rotation slots, exact villager table (§18), deterministic seed, constraints never violated', () => {
  const engine = new WerewolfEngine();
  assert.equal(engine.minPlayers, 5);
  assert.equal(engine.maxPlayers, 16);

  const countRoles = (roles) =>
    roles.reduce((acc, r) => {
      acc[r] = (acc[r] || 0) + 1;
      return acc;
    }, {});

  const VILLAGER_TABLE = {
    5: 2, 6: 2, 7: 3, 8: 3, 9: 4, 10: 4,
    11: 4, 12: 5, 13: 6, 14: 6, 15: 7, 16: 8,
  };
  const CORE_WOLVES = {
    5: { werewolf: 1 }, 6: { werewolf: 1 }, 7: { werewolf: 1 }, 8: { werewolf: 1 },
    9: { alpha_wolf: 1 }, 10: { alpha_wolf: 1 },
    11: { alpha_wolf: 1, werewolf: 1 }, 12: { alpha_wolf: 1, werewolf: 1 },
    13: { alpha_wolf: 1, werewolf: 1 },
    14: { alpha_wolf: 1, werewolf: 2 }, 15: { alpha_wolf: 1, werewolf: 2 },
    16: { alpha_wolf: 1, werewolf: 2 },
  };
  const NEUTRALS = new Set(['jester', 'executioner', 'serial_killer', 'survivor', 'servant', 'gambler', 'lone_wolf']);
  const ROTATION_WOLVES = new Set(['infected', 'mad_wolf', 'lone_wolf']);

  // Determinism: same seed -> identical allocation (roles + order)
  for (let n = 5; n <= 16; n++) {
    const a = allocateWerewolfRoles(n, 42);
    const b = allocateWerewolfRoles(n, 42);
    assert.deepEqual(a.roles, b.roles, `Non-deterministic allocation at N=${n}`);
    assert.equal(a.roles.length, n);
  }

  // Constraint sweep: 200 seeds x N 5..16 — no rule ever violated
  for (let n = 5; n <= 16; n++) {
    for (let seed = 1; seed <= 200; seed++) {
      const { roles } = allocateWerewolfRoles(n, seed);
      const c = countRoles(roles);
      assert.equal(roles.length, n, `N=${n} seed=${seed}`);
      // Core: exactly 1 Seer + 1 Guardian, wolves per table, Mayor fixed N>=10
      assert.equal(c.seer ?? 0, 1, `N=${n} seed=${seed}: seer`);
      assert.equal(c.guardian ?? 0, 1, `N=${n} seed=${seed}: guardian`);
      for (const [role, want] of Object.entries(CORE_WOLVES[n])) {
        assert.equal(c[role] ?? 0, want, `N=${n} seed=${seed}: ${role}`);
      }
      if (n >= 10) assert.equal(c.mayor ?? 0, 1, `N=${n} seed=${seed}: mayor fixed`);
      if (n <= 7) assert.equal(c.mayor ?? 0, 0, `N=${n} seed=${seed}: no mayor`);
      // Villager count matches §18 exactly
      assert.equal(c.villager ?? 0, VILLAGER_TABLE[n], `N=${n} seed=${seed}: villager`);
      // Rotation slots: 0 @5, 1 @6-7, 2 @8+ (core + slots + villager = N)
      const coreCount = Object.values(CORE_WOLVES[n]).reduce((a, b) => a + b, 0) + 2 + (n >= 10 ? 1 : 0);
      const slots = n - coreCount - VILLAGER_TABLE[n];
      const rotationRoles = roles.filter((r) => {
        if (['werewolf', 'alpha_wolf', 'seer', 'guardian', 'villager'].includes(r)) return false;
        if (r === 'mayor') return n < 10; // Mayor fixed N>=10, rotation at 8-9
        return true;
      });
      assert.equal(rotationRoles.length, slots, `N=${n} seed=${seed}: rotation slots`);
      // No role duplicated (except villager / werewolf core)
      for (const [role, count] of Object.entries(c)) {
        if (role !== 'villager' && role !== 'werewolf') {
          assert.equal(count, 1, `N=${n} seed=${seed}: duplicate ${role}`);
        }
      }
      // Max 1 neutral per game
      const neutralCount = roles.filter((r) => NEUTRALS.has(r)).length;
      assert.ok(neutralCount <= 1, `N=${n} seed=${seed}: ${neutralCount} neutrals`);
      // Max 1 rotation wolf per game
      const rotWolfCount = roles.filter((r) => ROTATION_WOLVES.has(r)).length;
      assert.ok(rotWolfCount <= 1, `N=${n} seed=${seed}: ${rotWolfCount} rotation wolves`);
      // Lone Wolf never shares a game with Serial Killer
      assert.ok(
        !(roles.includes('lone_wolf') && roles.includes('serial_killer')),
        `N=${n} seed=${seed}: Lone Wolf + Serial Killer`,
      );
    }
  }

  // Very Rare roles CAN appear in small games (6-7) — observed at least once
  let veryRareInSmall = false;
  for (let seed = 1; seed <= 500; seed++) {
    const { roles } = allocateWerewolfRoles(6, seed);
    if (roles.some((r) => ['judge', 'lone_wolf', 'serial_killer', 'gambler'].includes(r))) {
      veryRareInSmall = true;
      break;
    }
  }
  assert.ok(veryRareInSmall, 'Very Rare role never appeared in 500 small games');

  // W-H6: seed alokasi tetap internal di state (audit/reproduksi), TIDAK
  // tampil di kronologi yang dilihat pemain di upacara akhir.
  const { state } = startToNight1(engine, 10, { seed: 1234 });
  assert.equal(state.allocationSeed, 1234);
  assert.ok(
    state.chronology.some((line) => /^Alokasi peran: /.test(line)),
    'Allocation line missing from chronology',
  );
  assert.ok(
    state.chronology.every((line) => !/seed/i.test(line) && !line.includes('1234')),
    'Seed bocor ke kronologi pemain',
  );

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

  // Executioner target strictly excludes infected (rotation may or may not
  // allocate Executioner — collect across seeds, require at least one hit)
  let executionerGames = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const { state: s10 } = startToNight1(engine, 10, { seed });
    const exec = s10.players.find((p) => p.role === 'executioner');
    if (!exec) continue;
    executionerGames += 1;
    const target = s10.players.find((p) => p.jid === exec.executionerTargetJid);
    assert.ok(target);
    assert.notEqual(target.role, 'infected');
    assert.ok(['villager', 'seer', 'guardian', 'sheriff', 'mayor', 'tracker'].includes(target.role));
  }
  assert.ok(executionerGames >= 1, 'No Executioner allocated in 25 games at N=10');
});

// ============================================================================
// 2. TRUE SLEEPER INFECTED (PRE-N3 CARD, SEER, SHERIFF MISFIRE, PRE-N3 WIN, N3 TRANSFORM)
// ============================================================================

test('2. True Sleeper infected: Villager card pre-N3, scans clean, Sheriff misfires on pre-N3, transforms on N3', () => {
  const engine = new WerewolfEngine();
  const { distRes, state: baseState } = startToNight1(engine, 8, { seed: 9 }); // seed 9 allocates Infected at N=8

  const infectedFromStart = distRes.state.players.find((p) => p.role === 'infected');
  assert.ok(infectedFromStart);
  const infectedDm = distRes.directMessages.find((d) => d.recipientJid === infectedFromStart.jid);
  assert.ok(infectedDm);
  assert.match(infectedDm.text, /WARGA DESA/i);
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
  assert.match(seerDmN3.text, /SERIGALA/i);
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
  assert.match(cd3.error, /Amuk Darah masih harus menunggu/i);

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
  assert.match(guardMayor.error, /Wali Kota/i);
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
  assert.match(transformDm.text, /BADUT/i);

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
  assert.match(tieRes.broadcastMessage, /TIDAK ADA EKSEKUSI/i);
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
  assert.match(dawnRes.broadcastMessage, /Warga Desa/i);
  assert.doesNotMatch(dawnRes.broadcastMessage, /Terinfeksi/i);

  // STATUS dead roster must also conceal untransformed Infected as Villager
  const statusRes = engine.processAction(dawnRes.state, { type: 'STATUS', playerJid: seer.jid });
  assert.equal(statusRes.success, true);
  assert.match(statusRes.broadcastMessage, /Warga Desa/i);
  assert.doesNotMatch(statusRes.broadcastMessage, /Terinfeksi/i);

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
  assert.match(fin.broadcastMessage, /Terinfeksi \(Tidur Lelap/i);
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

// ============================================================================
// REBALANCE HELPERS (tests 14+)
// ============================================================================

function nightAct(engine, state, jid, payload) {
  const res = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: jid,
    isDirectMessage: true,
    payload,
  });
  assert.equal(res.success, true, res.error);
  return res;
}

function resolveNight(engine, state) {
  return engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });
}

function openVote(engine, state) {
  const res = engine.processAction(state, { type: 'OPEN_VOTE', playerJid: state.hostJid });
  assert.equal(res.success, true, res.error);
  assert.equal(res.state.status, 'day_vote_dm');
  return res.state;
}

function voteFor(engine, state, jid, targetNumber) {
  const res = engine.processAction(state, {
    type: 'VOTE',
    playerJid: jid,
    isDirectMessage: true,
    payload: { targetNumber },
  });
  assert.equal(res.success, true, res.error);
  return res.state;
}

function voteSkip(engine, state, jid) {
  const res = engine.processAction(state, {
    type: 'VOTE',
    playerJid: jid,
    isDirectMessage: true,
    payload: { skip: true },
  });
  assert.equal(res.success, true, res.error);
  return res.state;
}

function moderateOut(engine, state, jid, seat) {
  const res = engine.processAction(state, {
    type: 'MODERATE_ELIMINATE',
    playerJid: jid,
    payload: { targetNumber: seat },
  });
  assert.equal(res.success, true, res.error);
  return res.state;
}

// ============================================================================
// 14. HUNTER: NIGHT SHOT KILLS WOLF, TIMEOUT = NO SHOT, SHOT JESTER DOES NOT
//     WIN, AFK/MODERATION DEATH GIVES NO SHOT
// ============================================================================

test('14. Hunter post-death shot: night kill queues hunter_shot, shot kills wolf, timeout skips, shot Jester does not win, moderation gives no shot', () => {
  const engine = new WerewolfEngine();

  // Branch A: Wolf kills Hunter at night -> hunter_shot -> Hunter shoots Wolf -> villagers win
  {
    const { state: base } = startToNight1(engine, 8, { seed: 601 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'hunter', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, hunter, seer, guard] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: hunter.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    const res = nightAct(engine, state, guard.jid, { skip: true });
    assert.equal(res.state.status, 'hunter_shot');
    assert.deepEqual(res.state.pendingHunterJids, [hunter.jid]);
    const shotDm = res.directMessages.find((d) => d.recipientJid === hunter.jid);
    assert.ok(shotDm);
    assert.match(shotDm.text, /tembak/i);
    const shot = engine.processAction(res.state, {
      type: 'HUNTER_SHOT',
      playerJid: hunter.jid,
      isDirectMessage: true,
      payload: { targetNumber: wolf.seat },
    });
    assert.equal(shot.success, true, shot.error);
    assert.equal(shot.state.status, 'epilogue_win');
    assert.equal(shot.state.winnerFaction, 'villagers');
    assert.equal(shot.state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'hunter');
    assert.equal(shot.state.players.find((p) => p.jid === hunter.jid).eliminatedBy, 'werewolf');
  }

  // Branch B: Timeout (RESOLVE_HUNTER_SHOT) = no shot, game continues
  {
    const { state: base } = startToNight1(engine, 8, { seed: 602 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'hunter', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, hunter, seer, guard] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: hunter.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    state = nightAct(engine, state, guard.jid, { skip: true }).state;
    assert.equal(state.status, 'hunter_shot');
    const timeout = engine.processAction(state, {
      type: 'RESOLVE_HUNTER_SHOT',
      playerJid: state.hostJid,
    });
    assert.equal(timeout.success, true, timeout.error);
    assert.equal(timeout.state.status, 'day_investigation');
    assert.equal(timeout.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }

  // Branch C: Hunter shoots Jester -> Jester dies but does NOT win
  {
    const { state: base } = startToNight1(engine, 8, { seed: 603 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'hunter', 3: 'jester', 4: 'seer',
      5: 'guardian', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, hunter, jester, seer, guard] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: hunter.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    state = nightAct(engine, state, guard.jid, { skip: true }).state;
    assert.equal(state.status, 'hunter_shot');
    const shot = engine.processAction(state, {
      type: 'HUNTER_SHOT',
      playerJid: hunter.jid,
      isDirectMessage: true,
      payload: { targetNumber: jester.seat },
    });
    assert.equal(shot.state.status, 'day_investigation');
    assert.equal(shot.state.players.find((p) => p.jid === jester.jid).isEliminated, true);
    assert.equal(shot.state.players.find((p) => p.jid === jester.jid).eliminatedBy, 'hunter');
    assert.notEqual(shot.state.winnerFaction, 'neutral');
  }

  // Branch D: Hunter moderated out -> no hunter_shot phase at all
  {
    const { state: base } = startToNight1(engine, 8, { seed: 604 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'hunter', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, hunter] = state.players;
    state = moderateOut(engine, state, hunter.jid, hunter.seat);
    assert.equal(state.status, 'night');
    const dawn = resolveNight(engine, state);
    assert.equal(dawn.state.status, 'day_investigation');
    assert.equal(dawn.state.pendingHunterJids, undefined);
  }
});

// ============================================================================
// 15. APPRENTICE SEER: NO ACTION WHILE SEER LIVES, INHERITS CHECKS AFTER
//     SEER DIES, FINDINGS UNDER OWN JID, LABEL STAYS "MURID SEER"
// ============================================================================

test('15. Apprentice Seer inherits Seer checks the night after Seer dies; cannot act while Seer lives', () => {
  const engine = new WerewolfEngine();
  assert.match(WEREWOLF_ROLE_LABELS.apprentice_seer, /Murid Penerawang/);
  const { state: base } = startToNight1(engine, 8, { seed: 611 });
  let state = assignExplicitRoles(base, {
    1: 'werewolf', 2: 'seer', 3: 'apprentice_seer', 4: 'guardian',
    5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
  });
  const [wolf, seer, apprentice, guard] = state.players;

  // Night 1: Apprentice cannot act while Seer lives
  const blocked = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: apprentice.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(blocked.success, false);

  // Night 1: Wolf kills Seer
  state = nightAct(engine, state, wolf.jid, { targetNumber: seer.seat }).state;
  state = nightAct(engine, state, seer.jid, { targetNumber: wolf.seat }).state;
  state = nightAct(engine, state, guard.jid, { skip: true }).state;
  assert.equal(state.status, 'day_investigation');
  assert.equal(state.players.find((p) => p.jid === seer.jid).isEliminated, true);

  // Night 2: Apprentice inherits — checks Wolf -> WEREWOLF, hit under own JID
  state = advanceDayNoLynchToNextNight(engine, state).state;
  assert.equal(state.day, 2);
  state = nightAct(engine, state, wolf.jid, { skip: true }).state;
  state = nightAct(engine, state, guard.jid, { skip: true }).state;
  const check = nightAct(engine, state, apprentice.jid, { targetNumber: wolf.seat });
  assert.equal(check.state.status, 'day_investigation');
  const dm = check.directMessages.find(
    (d) => d.recipientJid === apprentice.jid && /Hasil Terawangan/i.test(d.text),
  );
  assert.ok(dm);
  assert.match(dm.text, /SERIGALA/i);
  assert.equal(check.state.telemetry.seerEnemyHitsByJid[apprentice.jid], 1);
  assert.equal(check.state.telemetry.seerEnemyHitsByJid[seer.jid], 1); // Seer's own N1 check before dying
});

// ============================================================================
// 16. JAILER: JAILED TARGET CANNOT BE KILLED, 1-NIGHT COOLDOWN, 2X SAME
//     TARGET MUST CHANGE, MAY JAIL SELF
// ============================================================================

test('16. Jailer blocks pack kill on jailed target, 1-night cooldown, 2x-same-target must change, self-jail allowed', () => {
  const engine = new WerewolfEngine();
  const { state: base } = startToNight1(engine, 9, { seed: 621 });
  let state = assignExplicitRoles(base, {
    1: 'werewolf', 2: 'jailer', 3: 'seer', 4: 'guardian',
    5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
  });
  const [wolf, jailer, seer, guard] = state.players;

  // Night 1: jail Seer; Wolf attacks Seer -> Seer survives
  state = nightAct(engine, state, jailer.jid, { targetNumber: seer.seat }).state;
  state = nightAct(engine, state, wolf.jid, { targetNumber: seer.seat }).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.status, 'day_investigation');
  assert.equal(state.players.find((p) => p.jid === seer.jid).isEliminated, false);
  const jailerAfterN1 = state.players.find((p) => p.jid === jailer.jid);
  assert.equal(jailerAfterN1.jailerLastUsedDay, 1);
  assert.equal(jailerAfterN1.jailerLastTargetJid, seer.jid);

  // Night 2: cooldown — jail rejected
  state = advanceDayNoLynchToNextNight(engine, state).state;
  const cd = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: jailer.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  });
  assert.equal(cd.success, false);
  assert.match(cd.error, /Sipir masih harus menunggu/i);
  state = resolveNight(engine, state).state;

  // Night 3: jail Seer again (2nd consecutive) — allowed
  state = advanceDayNoLynchToNextNight(engine, state).state;
  state = nightAct(engine, state, jailer.jid, { targetNumber: seer.seat }).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.players.find((p) => p.jid === jailer.jid).jailerLastUsedDay, 3);

  // Night 4: cooldown again
  state = advanceDayNoLynchToNextNight(engine, state).state;
  const cd4 = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: jailer.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  });
  assert.equal(cd4.success, false);
  state = resolveNight(engine, state).state;

  // Night 5: 3rd consecutive jailing of Seer rejected — must change target
  state = advanceDayNoLynchToNextNight(engine, state).state;
  const mustChange = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: jailer.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  });
  assert.equal(mustChange.success, false);
  assert.match(mustChange.error, /2× berturut-turut/i);
  const other = state.players.find((p) => p.seat === 5);
  state = nightAct(engine, state, jailer.jid, { targetNumber: other.seat }).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.players.find((p) => p.jid === jailer.jid).jailerLastTargetJid, other.jid);

  // Self-jail branch: Jailer jails self, Wolf attacks Jailer -> Jailer survives
  const { state: base2 } = startToNight1(engine, 9, { seed: 622 });
  let s2 = assignExplicitRoles(base2, {
    1: 'werewolf', 2: 'jailer', 3: 'seer', 4: 'guardian',
    5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
  });
  const [wolf2, jailer2] = s2.players;
  s2 = nightAct(engine, s2, jailer2.jid, { targetNumber: jailer2.seat }).state;
  s2 = nightAct(engine, s2, wolf2.jid, { targetNumber: jailer2.seat }).state;
  s2 = resolveNight(engine, s2).state;
  assert.equal(s2.players.find((p) => p.jid === jailer2.jid).isEliminated, false);
});

// ============================================================================
// 17. JUDGE: DESIGNATION HANGS TARGET REGARDLESS OF TALLY (EVEN 0 VOTES),
//     STILL VOTES NORMALLY, ONCE PER GAME, JESTER DESIGNATED = JESTER WINS
// ============================================================================

test('17. Judge designation overrides tally even with 0 votes, is once per game, and designating Jester lets Jester win', () => {
  const engine = new WerewolfEngine();
  const roles8 = {
    1: 'werewolf', 2: 'judge', 3: 'seer', 4: 'guardian',
    5: 'jester', 6: 'villager', 7: 'villager', 8: 'villager',
  };

  // Branch A: designated Villager (#6, 0 votes) hanged despite Wolf leading 2-1
  {
    const { state: base } = startToNight1(engine, 8, { seed: 631 });
    let state = assignExplicitRoles(base, roles8);
    const [wolf, judge, seer, guard, , v6, v7, v8] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    const designate = engine.processAction(state, {
      type: 'JUDGE_DESIGNATE',
      playerJid: judge.jid,
      isDirectMessage: true,
      payload: { targetNumber: v6.seat },
    });
    assert.equal(designate.success, true, designate.error);
    assert.equal(designate.state.judgeTargetJid, v6.jid);
    assert.match(designate.directMessages[0].text, /PUTUSAN HAKIM/i);
    // Second designation same game -> rejected
    const again = engine.processAction(designate.state, {
      type: 'JUDGE_DESIGNATE',
      playerJid: judge.jid,
      isDirectMessage: true,
      payload: { targetNumber: v7.seat },
    });
    assert.equal(again.success, false);
    assert.match(again.error, /sekali sepanjang game/i);
    state = designate.state;
    state = voteFor(engine, state, judge.jid, wolf.seat); // Judge still votes normally
    state = voteFor(engine, state, wolf.jid, seer.seat);
    state = voteFor(engine, state, seer.jid, wolf.seat);
    state = voteSkip(engine, state, guard.jid);
    state = voteSkip(engine, state, state.players.find((p) => p.seat === 5).jid);
    state = voteSkip(engine, state, v7.jid);
    state = voteSkip(engine, state, v8.jid);
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.match(res.broadcastMessage, /PUTUSAN HAKIM/i);
    assert.equal(res.state.players.find((p) => p.jid === v6.jid).isEliminated, true);
    assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
    assert.equal(res.state.status, 'vote_resolution');
  }

  // Branch B: Judge designates Jester -> Jester wins
  {
    const { state: base } = startToNight1(engine, 8, { seed: 632 });
    let state = assignExplicitRoles(base, roles8);
    const [, judge, , , jester] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    state = engine.processAction(state, {
      type: 'JUDGE_DESIGNATE',
      playerJid: judge.jid,
      isDirectMessage: true,
      payload: { targetNumber: jester.seat },
    }).state;
    for (const p of getAliveWerewolfPlayers(state)) {
      state = voteSkip(engine, state, p.jid);
    }
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerFaction, 'neutral');
    assert.equal(res.state.winnerRole, 'jester');
    assert.deepEqual(res.state.winnerJids, [jester.jid]);
  }
});

// ============================================================================
// 18. SURVIVOR + SERVANT CO-WIN (SERVANT WINS EVEN DEAD IF MASTER LIVES)
// ============================================================================

test('18. Survivor co-wins when alive at game end; Servant co-wins even dead if master is alive; random master fallback on timeout', () => {
  const engine = new WerewolfEngine();

  // Survivor alive at village win -> co-winner
  {
    const { state: base } = startToNight1(engine, 6, { seed: 641 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'survivor', 3: 'seer', 4: 'guardian', 5: 'villager', 6: 'villager',
    });
    const [wolf, survivor] = state.players;
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'villagers');
    assert.ok(state.winnerJids.includes(survivor.jid), 'Survivor must co-win');
  }

  // Servant picks master (Seer), dies, master lives -> Servant still co-wins
  {
    const { startRes, distRes } = startToNight1(engine, 6, { seed: 642 });
    let distState = assignExplicitRoles(distRes.state, {
      1: 'werewolf', 2: 'servant', 3: 'seer', 4: 'guardian', 5: 'villager', 6: 'villager',
    });
    // NOTE: assignExplicitRoles must run on the role_distribution state so the
    // choice survives START_NIGHT (it preserves servantMasterJid).
    const [, servant, seer] = distState.players;
    const choose = engine.processAction(distState, {
      type: 'SERVANT_CHOOSE',
      playerJid: servant.jid,
      isDirectMessage: true,
      payload: { targetNumber: seer.seat },
    });
    assert.equal(choose.success, true, choose.error);
    assert.match(choose.directMessages[0].text, /TUANMU TERPILIH/i);
    // Choosing again -> rejected; choosing self -> rejected
    const again = engine.processAction(choose.state, {
      type: 'SERVANT_CHOOSE',
      playerJid: servant.jid,
      isDirectMessage: true,
      payload: { targetNumber: 5 },
    });
    assert.equal(again.success, false);
    void startRes;
    let state = engine.processAction(choose.state, {
      type: 'START_NIGHT',
      playerJid: choose.state.hostJid,
    }).state;
    assert.equal(state.status, 'night');
    const [wolf] = state.players;
    state = moderateOut(engine, state, servant.jid, servant.seat);
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'villagers');
    assert.ok(state.winnerJids.includes(servant.jid), 'Dead Servant with living master must co-win');
  }

  // Timeout fallback: RESOLVE_SERVANT_CHOICE assigns a random living master
  {
    const { distRes } = startToNight1(engine, 6, { seed: 643 });
    const distState = assignExplicitRoles(distRes.state, {
      1: 'werewolf', 2: 'servant', 3: 'seer', 4: 'guardian', 5: 'villager', 6: 'villager',
    });
    const [, servant] = distState.players;
    const resolved = engine.processAction(distState, {
      type: 'RESOLVE_SERVANT_CHOICE',
      playerJid: distState.hostJid,
    });
    assert.equal(resolved.success, true, resolved.error);
    const masterJid = resolved.state.players.find((p) => p.jid === servant.jid).servantMasterJid;
    assert.ok(masterJid);
    assert.notEqual(masterJid, servant.jid);
    assert.ok(resolved.state.players.some((p) => p.jid === masterJid && !p.isEliminated));
  }
});

// ============================================================================
// 19. KNIGHT: REFLEX KILLS ATTACKER ON NIGHT KILLS ONLY (PACK/SK/LONE WOLF),
//     NEVER ON SHERIFF SHOT OR LYNCH
// ============================================================================

test('19. Knight reflex kills one attacker on night kills (pack/SK/Lone Wolf) but never on Sheriff shot or lynch', () => {
  const engine = new WerewolfEngine();

  // Pack kill on Knight -> 1 random living wolf dies (only wolf here) -> villagers win
  {
    const { state: base } = startToNight1(engine, 8, { seed: 651 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'knight', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, knight] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: knight.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === knight.jid).eliminatedBy, 'werewolf');
    assert.equal(state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'knight');
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'villagers');
  }

  // SK kill on Knight -> SK dies, Wolf's separate victim still dies
  {
    const { state: base } = startToNight1(engine, 9, { seed: 652 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'serial_killer', 3: 'knight', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sk, knight, , , v6] = state.players;
    state = nightAct(engine, state, sk.jid, { targetNumber: knight.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v6.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === sk.jid).eliminatedBy, 'knight');
    assert.equal(state.players.find((p) => p.jid === v6.jid).isEliminated, true);
    assert.equal(state.status, 'day_investigation');
  }

  // Sheriff shot on Knight -> Knight dies, Wolf lives (no reflex)
  {
    const { state: base } = startToNight1(engine, 9, { seed: 653 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'sheriff', 3: 'knight', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sheriff, knight] = state.players;
    state = resolveNight(engine, state).state;
    state = advanceDayNoLynchToNextNight(engine, state).state;
    assert.equal(state.day, 2);
    state = nightAct(engine, state, sheriff.jid, { targetNumber: knight.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === knight.jid).eliminatedBy, 'sheriff');
    assert.equal(state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }

  // Knight lynched by day vote -> no wolf dies
  {
    const { state: base } = startToNight1(engine, 8, { seed: 654 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'knight', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, knight, seer, guard, v5, v6, v7, v8] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    state = voteFor(engine, state, seer.jid, knight.seat);
    state = voteFor(engine, state, guard.jid, knight.seat);
    state = voteFor(engine, state, v5.jid, knight.seat);
    state = voteFor(engine, state, v6.jid, knight.seat);
    state = voteSkip(engine, state, wolf.jid);
    state = voteSkip(engine, state, v7.jid);
    state = voteSkip(engine, state, v8.jid);
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.equal(res.state.players.find((p) => p.jid === knight.jid).isEliminated, true);
    assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }
});

// ============================================================================
// 20. TRAPPER: REFLEX KILLS ATTACKER ON ATTEMPTED NIGHT ATTACK (PACK/SK),
//     CANNOT TRAP SELF, NEVER TRIGGERED BY SHERIFF SHOT
// ============================================================================

test('20. Trapper reflex kills attacker on attempted night attack, cannot trap self, Sheriff shot does not trigger it', () => {
  const engine = new WerewolfEngine();

  // Pack attack on trapped Villager -> Wolf dies, Villager survives
  {
    const { state: base } = startToNight1(engine, 8, { seed: 661 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'trapper', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, trapper, , , v5] = state.players;
    state = nightAct(engine, state, trapper.jid, { targetNumber: v5.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v5.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'trapper');
    assert.equal(state.players.find((p) => p.jid === v5.jid).isEliminated, false);
  }

  // SK attack on trapped Villager -> SK dies, Villager survives; Wolf's victim still dies
  {
    const { state: base } = startToNight1(engine, 9, { seed: 662 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'serial_killer', 3: 'trapper', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sk, trapper, , , v6, v7] = state.players;
    state = nightAct(engine, state, trapper.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, sk.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v7.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === sk.jid).eliminatedBy, 'trapper');
    assert.equal(state.players.find((p) => p.jid === v6.jid).isEliminated, false);
    assert.equal(state.players.find((p) => p.jid === v7.jid).isEliminated, true);
  }

  // Self-trap rejected
  {
    const { state: base } = startToNight1(engine, 8, { seed: 663 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'trapper', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, trapper] = state.players;
    const self = engine.processAction(state, {
      type: 'NIGHT_ACTION',
      playerJid: trapper.jid,
      isDirectMessage: true,
      payload: { targetNumber: trapper.seat },
    });
    assert.equal(self.success, false);
  }

  // Sheriff shoots trapped Villager -> Villager dies, Wolf lives (trap not triggered)
  {
    const { state: base } = startToNight1(engine, 9, { seed: 664 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'sheriff', 3: 'trapper', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sheriff, trapper, , , v6] = state.players;
    state = resolveNight(engine, state).state;
    state = advanceDayNoLynchToNextNight(engine, state).state;
    state = nightAct(engine, state, trapper.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, sheriff.jid, { targetNumber: v6.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === v6.jid).eliminatedBy, 'sheriff');
    assert.equal(state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }
});

// ============================================================================
// 21. BAIT: FIRST NIGHT ATTACK KILLS ATTACKER (BAIT SURVIVES), SECOND ATTACK
//     SAME NIGHT KILLS BAIT, SHERIFF SHOT DOES NOT TRIGGER IT
// ============================================================================

test('21. Bait first night attack kills the attacker and spares Bait; second attack same night kills Bait; Sheriff shot does not trigger it', () => {
  const engine = new WerewolfEngine();

  // Pack attacks Bait -> Wolf dies, Bait survives, flag consumed
  {
    const { state: base } = startToNight1(engine, 8, { seed: 671 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'bait', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, bait] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: bait.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'bait');
    assert.equal(state.players.find((p) => p.jid === bait.jid).isEliminated, false);
    assert.equal(state.players.find((p) => p.jid === bait.jid).baitTriggered, true);
  }

  // Pack attacks Bait first (Wolf dies), SK attacks Bait second -> Bait dies
  {
    const { state: base } = startToNight1(engine, 9, { seed: 672 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'serial_killer', 3: 'bait', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sk, bait] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: bait.seat }).state;
    state = nightAct(engine, state, sk.jid, { targetNumber: bait.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'bait');
    assert.equal(state.players.find((p) => p.jid === bait.jid).eliminatedBy, 'serial_killer');
  }

  // Sheriff shoots Bait -> Bait dies, Wolf lives (no reflex)
  {
    const { state: base } = startToNight1(engine, 9, { seed: 673 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'sheriff', 3: 'bait', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager', 9: 'villager',
    });
    const [wolf, sheriff, bait] = state.players;
    state = resolveNight(engine, state).state;
    state = advanceDayNoLynchToNextNight(engine, state).state;
    state = nightAct(engine, state, sheriff.jid, { targetNumber: bait.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === bait.jid).eliminatedBy, 'sheriff');
    assert.equal(state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }
});

// ============================================================================
// 22. MAD WOLF: REVENGE VICTIM DRAWN FROM ITS VOTERS, NO VICTIM WHEN NOBODY
//     VOTED FOR IT (JUDGE 0-VOTE CASE), VICTIM ENTERS EXECUTIONER TRANSFORM SET
// ============================================================================

test('22. Mad Wolf revenge kills one of its voters; no victim when hanged with 0 votes (Judge); victim who is Executioner target transforms Executioner', () => {
  const engine = new WerewolfEngine();

  // Branch A: Mad Wolf lynched by 6 voters -> 1 random voter dies by mad_wolf
  {
    const { state: base } = startToNight1(engine, 10, { seed: 681 });
    let state = assignExplicitRoles(base, {
      1: 'alpha_wolf', 2: 'mad_wolf', 3: 'seer', 4: 'guardian', 5: 'sheriff',
      6: 'mayor', 7: 'tracker', 8: 'jester', 9: 'villager', 10: 'villager',
    });
    const [alpha, madWolf, seer, guard, sheriff, mayor, tracker, jester, v9, v10] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    const voters = [seer, guard, sheriff, mayor, tracker, jester];
    for (const v of voters) state = voteFor(engine, state, v.jid, madWolf.seat);
    state = voteSkip(engine, state, alpha.jid);
    state = voteSkip(engine, state, v9.jid);
    state = voteSkip(engine, state, v10.jid);
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.equal(res.state.players.find((p) => p.jid === madWolf.jid).isEliminated, true);
    const revengeVictims = res.state.players.filter((p) => p.eliminatedBy === 'mad_wolf');
    assert.equal(revengeVictims.length, 1);
    assert.ok(voters.some((v) => v.jid === revengeVictims[0].jid), 'Revenge victim must be one of its voters');
    assert.equal(res.state.status, 'vote_resolution');
  }

  // Branch B: Judge designates Mad Wolf with 0 votes -> hanged, no revenge victim
  {
    const { state: base } = startToNight1(engine, 8, { seed: 682 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'mad_wolf', 3: 'judge', 4: 'seer',
      5: 'guardian', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, madWolf, judge] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    state = engine.processAction(state, {
      type: 'JUDGE_DESIGNATE',
      playerJid: judge.jid,
      isDirectMessage: true,
      payload: { targetNumber: madWolf.seat },
    }).state;
    for (const p of getAliveWerewolfPlayers(state)) {
      state = voteSkip(engine, state, p.jid);
    }
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.equal(res.state.players.find((p) => p.jid === madWolf.jid).isEliminated, true);
    assert.equal(res.state.players.filter((p) => p.eliminatedBy === 'mad_wolf').length, 0);
  }

  // Branch C: Mad Wolf revenge victim is Executioner target -> Executioner turns Jester
  // (seed 9 is chosen because the seeded revenge draw picks seat 10, the target)
  {
    const { state: base } = startToNight1(engine, 11, { seed: 9 });
    let state = assignExplicitRoles(base, {
      1: 'alpha_wolf', 2: 'mad_wolf', 3: 'executioner', 4: 'seer', 5: 'guardian',
      6: 'sheriff', 7: 'mayor', 8: 'tracker', 9: 'jester', 10: 'villager', 11: 'villager',
    });
    const [alpha, madWolf, exec, seer, guard, sheriff, mayor, tracker, jester, v10, v11] = state.players;
    state.players.find((p) => p.jid === exec.jid).executionerTargetJid = v10.jid;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    // Voters for Mad Wolf: the Executioner target (#10) + 5 others (6 votes > 4 skips)
    const voters = [v10, seer, guard, sheriff, mayor, tracker];
    for (const v of voters) state = voteFor(engine, state, v.jid, madWolf.seat);
    state = voteSkip(engine, state, alpha.jid);
    state = voteSkip(engine, state, exec.jid);
    state = voteSkip(engine, state, jester.jid);
    state = voteSkip(engine, state, v11.jid);
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    const victim = res.state.players.find((p) => p.eliminatedBy === 'mad_wolf');
    assert.ok(victim, 'Expected exactly one Mad Wolf revenge victim');
    assert.equal(victim.jid, v10.jid, 'Seeded revenge draw must pick the Executioner target');
    const turned = res.state.players.find((p) => p.jid === exec.jid);
    assert.equal(turned.role, 'jester');
    assert.equal(turned.transformedFromExecutioner, true);
    assert.ok(res.state.telemetry.executionerTurnedJesterJids.includes(exec.jid));
  }
});

// ============================================================================
// 23. FISHERMAN: DETERMINISTIC YA/TIDAK FROM EFFECTIVE ROLE/FACTION,
//     INFECTED PRE-N3 READS VILLAGER, QUOTA 1/DAY EXPIRES, DAY 2 REJECTED,
//     UNPARSEABLE QUESTION COSTS NO QUOTA
// ============================================================================

test('23. Fisherman answers Ya/Tidak from effective role/faction; Infected pre-N3 reads villager; quota 1/day, Day 2 rejected, bad question costs no quota', () => {
  const engine = new WerewolfEngine();
  const roles8 = {
    1: 'werewolf', 2: 'fisherman', 3: 'seer', 4: 'guardian',
    5: 'infected', 6: 'villager', 7: 'villager', 8: 'villager',
  };
  const ask = (state, fisherJid, targetJid, claim) =>
    engine.processAction(state, {
      type: 'FISHERMAN_ASK',
      playerJid: fisherJid,
      isDirectMessage: true,
      payload: { questionTargetJid: targetJid, questionClaim: claim },
    });

  // Branch A: "tanya 1 serigala" -> YA; second question same day -> rejected (quota spent)
  {
    const { state: base } = startToNight1(engine, 8, { seed: 691 });
    let state = assignExplicitRoles(base, roles8);
    const [wolf, fisher] = state.players;
    state = resolveNight(engine, state).state;
    assert.equal(state.day, 1);
    const ans = ask(state, fisher.jid, wolf.jid, 'serigala');
    assert.equal(ans.success, true, ans.error);
    assert.match(ans.directMessages[0].text, /✅ YA/);
    assert.equal(ans.state.players.find((p) => p.jid === fisher.jid).fishermanAskedDays.length, 1);
    const second = ask(ans.state, fisher.jid, wolf.jid, 'seer');
    assert.equal(second.success, false);
    assert.match(second.error, /sudah dipakai/i);
  }

  // Branch B: unparseable claim -> rejected WITHOUT consuming quota, then valid ask works
  {
    const { state: base } = startToNight1(engine, 8, { seed: 692 });
    let state = assignExplicitRoles(base, roles8);
    const [wolf, fisher] = state.players;
    state = resolveNight(engine, state).state;
    const bad = ask(state, fisher.jid, wolf.jid, 'xyz-tidak-ada');
    assert.equal(bad.success, false);
    assert.match(bad.error, /Kuota TIDAK terpakai/i);
    assert.equal((bad.state.players.find((p) => p.jid === fisher.jid).fishermanAskedDays ?? []).length, 0);
    const good = ask(bad.state, fisher.jid, wolf.jid, 'serigala');
    assert.equal(good.success, true, good.error);
    assert.match(good.directMessages[0].text, /✅ YA/);
  }

  // Branch C: Infected pre-N3 — "warga" -> YA, "serigala" -> TIDAK (effective role)
  {
    const { state: base } = startToNight1(engine, 8, { seed: 693 });
    let state = assignExplicitRoles(base, roles8);
    const [, fisher, , , infected] = state.players;
    state = resolveNight(engine, state).state;
    assert.equal(getWerewolfPlayerEffectiveRole(infected), 'villager');
    const asVillager = ask(state, fisher.jid, infected.jid, 'warga');
    assert.equal(asVillager.success, true, asVillager.error);
    assert.match(asVillager.directMessages[0].text, /✅ YA/);
    const asWolf = ask(state, fisher.jid, infected.jid, 'serigala');
    assert.equal(asWolf.success, true, asWolf.error);
    assert.match(asWolf.directMessages[0].text, /❌ TIDAK/);
  }

  // Branch D: Day 2 discussion -> rejected (only Day 1/3/5)
  {
    const { state: base } = startToNight1(engine, 8, { seed: 694 });
    let state = assignExplicitRoles(base, roles8);
    const [wolf, fisher] = state.players;
    state = resolveNight(engine, state).state;
    state = advanceDayNoLynchToNextNight(engine, state).state;
    assert.equal(state.day, 2);
    state = resolveNight(engine, state).state;
    assert.equal(state.day, 2);
    const day2 = ask(state, fisher.jid, wolf.jid, 'serigala');
    assert.equal(day2.success, false);
    assert.match(day2.error, /Hari 1, 3, atau 5/i);
  }
});

// ============================================================================
// 24. GAMBLER: CORRECT GUESS = INSTANT WIN (RESOLVED FIRST), WRONG GUESS =
//     DEATH WITH NIGHT KILLS CONTINUING, NO SELF-GUESS, TRUE-ROLE EVALUATION
// ============================================================================

test('24. Gambler correct guess wins instantly before night kills; wrong guess kills Gambler only; self-guess rejected; Infected guessed by true role', () => {
  const engine = new WerewolfEngine();

  // Correct guess -> instant win, night kills never happen
  {
    const { state: base } = startToNight1(engine, 8, { seed: 701 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'gambler', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, gambler, , , v5] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v5.seat }).state;
    state = nightAct(engine, state, gambler.jid, { targetNumber: wolf.seat, guessedRole: 'werewolf' }).state;
    const res = resolveNight(engine, state);
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerFaction, 'neutral');
    assert.equal(res.state.winnerRole, 'gambler');
    assert.deepEqual(res.state.winnerJids, [gambler.jid]);
    assert.equal(res.state.players.find((p) => p.jid === v5.jid).isEliminated, false);
  }

  // Wrong guess -> Gambler dies, Wolf's kill still lands, game continues
  {
    const { state: base } = startToNight1(engine, 8, { seed: 702 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'gambler', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, gambler, , , v5, v6] = state.players;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, gambler.jid, { targetNumber: v5.seat, guessedRole: 'seer' }).state;
    const res = resolveNight(engine, state);
    assert.equal(res.state.status, 'day_investigation');
    assert.equal(res.state.players.find((p) => p.jid === gambler.jid).eliminatedBy, 'gambler');
    assert.equal(res.state.players.find((p) => p.jid === v6.jid).isEliminated, true);
  }

  // Self-guess rejected at action time
  {
    const { state: base } = startToNight1(engine, 8, { seed: 703 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'gambler', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, gambler] = state.players;
    const self = engine.processAction(state, {
      type: 'NIGHT_ACTION',
      playerJid: gambler.jid,
      isDirectMessage: true,
      payload: { targetNumber: gambler.seat, guessedRole: 'gambler' },
    });
    assert.equal(self.success, false);
    assert.match(self.error, /diri sendiri/i);
  }

  // True role: Infected pre-N3 guessed as 'infected' -> correct -> instant win
  {
    const { state: base } = startToNight1(engine, 8, { seed: 704 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'gambler', 3: 'infected', 4: 'seer',
      5: 'guardian', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, gambler, infected] = state.players;
    state = nightAct(engine, state, gambler.jid, { targetNumber: infected.seat, guessedRole: 'infected' }).state;
    const res = resolveNight(engine, state);
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerRole, 'gambler');
  }

  // Alias parsing: 'pemburu' normalizes to hunter; unknown role rejected
  assert.equal(normalizeWerewolfRoleAlias('pemburu'), 'hunter');
  assert.equal(normalizeWerewolfRoleAlias('Seer'), 'seer');
  assert.equal(normalizeWerewolfRoleAlias('xyz-tidak-ada'), undefined);
  assert.deepEqual(parseWerewolfClaim('serigala'), { kind: 'faction', faction: 'werewolves' });
  assert.deepEqual(parseWerewolfClaim('murid seer'), { kind: 'role', role: 'apprentice_seer' });
  assert.equal(parseWerewolfClaim('bukan-peran'), null);
});

// ============================================================================
// 25. LONE WOLF: SEER READS WOLF, OWN KILL MAY TARGET PACK WOLF, NOT COUNTED
//     IN PARITY / initialWolfCount, SOLE-SURVIVOR WIN ONLY
// ============================================================================

test('25. Lone Wolf reads as wolf to Seer, kills pack wolves, is excluded from parity and initialWolfCount, wins only as sole survivor', () => {
  const engine = new WerewolfEngine();

  // Seer reads Lone Wolf as WEREWOLF; isWolfAura true, isActiveWolf false
  {
    const { state: base } = startToNight1(engine, 8, { seed: 711 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'lone_wolf', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, lw, seer, guard] = state.players;
    assert.equal(isWolfAura(lw), true);
    assert.equal(isActiveWolf(lw), false);
    assert.equal(state.telemetry.initialWolfCount, 1);
    state = nightAct(engine, state, seer.jid, { targetNumber: lw.seat }).state;
    state = nightAct(engine, state, wolf.jid, { skip: true }).state;
    state = nightAct(engine, state, guard.jid, { skip: true }).state;
    const res = nightAct(engine, state, lw.jid, { skip: true });
    assert.equal(res.state.status, 'day_investigation');
    const dm = res.directMessages.find(
      (d) => d.recipientJid === seer.jid && /Hasil Terawangan/i.test(d.text),
    );
    assert.ok(dm);
    assert.match(dm.text, /SERIGALA/i);
    assert.equal(res.state.telemetry.seerEnemyHitsByJid[seer.jid], 1);
  }

  // Lone Wolf kills a pack Wolf at night
  {
    const { state: base } = startToNight1(engine, 8, { seed: 712 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'lone_wolf', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, lw] = state.players;
    state = nightAct(engine, state, lw.jid, { targetNumber: wolf.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'lone_wolf');
    assert.equal(state.players.find((p) => p.jid === lw.jid).isEliminated, false);
    assert.equal(state.status, 'day_investigation');
  }

  // Pack Wolf eliminated while Lone Wolf lives -> game continues (no village win)
  {
    const { state: base } = startToNight1(engine, 5, { seed: 713 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'lone_wolf', 3: 'seer', 4: 'guardian', 5: 'villager',
    });
    const [wolf, lw] = state.players;
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    assert.notEqual(state.status, 'epilogue_win');
    state = moderateOut(engine, state, lw.jid, lw.seat);
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'villagers');
  }

  // Lone Wolf + 1 Villager: Lone Wolf kills Villager -> sole survivor wins
  {
    const { state: base } = startToNight1(engine, 5, { seed: 714 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'lone_wolf', 3: 'seer', 4: 'guardian', 5: 'villager',
    });
    const [wolf, lw, seer, guard, v5] = state.players;
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    state = moderateOut(engine, state, seer.jid, seer.seat);
    state = moderateOut(engine, state, guard.jid, guard.seat);
    assert.equal(state.status, 'night');
    state = nightAct(engine, state, lw.jid, { targetNumber: v5.seat }).state;
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'neutral');
    assert.equal(state.winnerRole, 'lone_wolf');
    assert.deepEqual(state.winnerJids, [lw.jid]);
  }
});

// ============================================================================
// 26. WIN BRANCHES PREVIOUSLY UNTESTED: VILLAGE WIN BY LYNCH, PACK PARITY
//     WIN, DRAW WITH 0 ALIVE
// ============================================================================

test('26. Win branches: village win by lynching last wolf, pack parity win, draw when 0 alive', () => {
  const engine = new WerewolfEngine();

  // Village win by lynch
  {
    const { state: base } = startToNight1(engine, 5, { seed: 721 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'seer', 3: 'guardian', 4: 'villager', 5: 'villager',
    });
    const [wolf, seer, guard, v4, v5] = state.players;
    state = resolveNight(engine, state).state;
    state = openVote(engine, state);
    state = voteFor(engine, state, seer.jid, wolf.seat);
    state = voteFor(engine, state, guard.jid, wolf.seat);
    state = voteFor(engine, state, v4.jid, wolf.seat);
    state = voteSkip(engine, state, wolf.jid);
    state = voteSkip(engine, state, v5.jid);
    const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerFaction, 'villagers');
  }

  // Pack parity win: Wolf + Guardian left after night kill
  {
    const { state: base } = startToNight1(engine, 5, { seed: 722 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'seer', 3: 'guardian', 4: 'villager', 5: 'villager',
    });
    const [wolf, seer, guard, v4, v5] = state.players;
    state = moderateOut(engine, state, seer.jid, seer.seat);
    state = moderateOut(engine, state, v5.jid, v5.seat);
    assert.notEqual(state.status, 'epilogue_win');
    state = nightAct(engine, state, wolf.jid, { targetNumber: v4.seat }).state;
    state = resolveNight(engine, state).state;
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'werewolves');
    assert.ok(state.winnerJids.includes(wolf.jid));
  }

  // Draw: Wolf and SK kill each other on the same night with nobody else alive
  {
    const { state: base } = startToNight1(engine, 6, { seed: 723 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'serial_killer', 3: 'seer', 4: 'guardian', 5: 'villager', 6: 'villager',
    });
    const [wolf, sk, seer, guard, v5, v6] = state.players;
    state = moderateOut(engine, state, seer.jid, seer.seat);
    state = moderateOut(engine, state, guard.jid, guard.seat);
    state = moderateOut(engine, state, v5.jid, v5.seat);
    state = moderateOut(engine, state, v6.jid, v6.seat);
    assert.notEqual(state.status, 'epilogue_win');
    state = nightAct(engine, state, wolf.jid, { targetNumber: sk.seat }).state;
    // SK's action is the last pending night action -> auto-resolves the night
    const draw = nightAct(engine, state, sk.jid, { targetNumber: wolf.seat });
    assert.equal(draw.state.status, 'epilogue_win');
    assert.equal(draw.state.winnerFaction, 'none');
    assert.deepEqual(draw.state.winnerJids, []);
    assert.match(draw.broadcastMessage, /seri/i);
  }
});

// ============================================================================
// 27. ART: ALL 25 ROLES HAVE BANNER ENTRIES, ROLE DMS CARRY ROLE-SPECIFIC
//     TEXT + IMAGE ASSET (NO VILLAGER DEFAULT FALLBACK), MISSING ART FILE
//     RETURNS undefined (TEXT FALLBACK) INSTEAD OF THROWING
// ============================================================================

test('27. All 25 roles have banner entries and role-specific distribution DMs; missing art file falls back to text', () => {
  const engine = new WerewolfEngine();

  // Banner completeness: every role label has a matching role-<role>.jpg entry
  // (multi-word roles use hyphens in the file name, e.g. role-alpha-wolf.jpg).
  const roleIds = Object.keys(WEREWOLF_ROLE_LABELS);
  assert.equal(roleIds.length, 25);
  for (const role of roleIds) {
    assert.equal(
      WEREWOLF_BANNERS.roles[role],
      `werewolf/role-${role.replace(/_/g, '-')}.jpg`,
      `Missing/wrong banner for ${role}`,
    );
  }

  // Role distribution DMs: each of the 13 new roles gets its own card text +
  // its own image asset (never the Villager default). Seeds are scanned
  // deterministically until the role is allocated at N=12.
  const NEW_ROLES = [
    ['hunter', 'Pemburu'],
    ['apprentice_seer', 'Murid Penerawang'],
    ['jailer', 'Sipir'],
    ['judge', 'Hakim'],
    ['survivor', 'Penyintas'],
    ['knight', 'Ksatria'],
    ['servant', 'Pelayan'],
    ['trapper', 'Penjebak'],
    ['mad_wolf', 'Serigala Gila'],
    ['bait', 'Umpan'],
    ['fisherman', 'Nelayan'],
    ['gambler', 'Penjudi'],
    ['lone_wolf', 'Serigala Tunggal'],
  ];
  for (const [role, name] of NEW_ROLES) {
    let found = null;
    for (let seed = 1; seed <= 300 && !found; seed++) {
      const { distRes, state } = startToNight1(engine, 12, { seed });
      const player = state.players.find((p) => p.role === role);
      if (player) {
        found = { distRes, player };
      }
    }
    assert.ok(found, `Role ${role} never allocated in 300 seeds at N=12`);
    const dm = found.distRes.directMessages.find((d) => d.recipientJid === found.player.jid);
    assert.ok(dm, `No distribution DM for ${role}`);
    assert.match(dm.text, new RegExp(name, 'i'), `DM for ${role} lacks its role name`);
    assert.equal(dm.imageAsset, WEREWOLF_BANNERS.roles[role]);
  }

  // Missing art file -> undefined (caller falls back to text), never throws;
  // existing art file -> Buffer. Cache is exercised by calling twice.
  const existing = loadStaticBannerAsset('werewolf/role-hunter.jpg');
  assert.ok(Buffer.isBuffer(existing), 'Existing art file must load as Buffer');
  assert.equal(loadStaticBannerAsset('werewolf/role-tidak-ada.jpg'), undefined);
  assert.equal(loadStaticBannerAsset('werewolf/role-tidak-ada.jpg'), undefined);
  assert.equal(loadStaticBannerAsset(undefined), undefined);
});

// ============================================================================
// 28. AWARDS: NEW VILLAGER ROLES ARE VILLAGER-FACTION (HUNTER CAN EARN
//     MASTER-DETECTIVE), MAD WOLF COUNTS AS PACK WOLF FOR THE LONE-WOLF AWARD
// ============================================================================

test('28. Awards classify new roles: Hunter earns villager Master Detective, Mad Wolf earns pack lone-wolf award', () => {
  const engine = new WerewolfEngine();

  // Hunter: 2 correct enemy votes across 2 days -> Master Detective (villager faction)
  {
    const { state: base } = startToNight1(engine, 8, { seed: 731 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'hunter', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, hunter, seer, guard, v5, v6, v7, v8] = state.players;
    for (let round = 0; round < 2; round++) {
      if (round === 0) {
        state = resolveNight(engine, state).state;
      } else {
        // After RESOLVE_VOTES the state is vote_resolution -> START_NIGHT
        const n2 = engine.processAction(state, { type: 'START_NIGHT', playerJid: state.hostJid });
        assert.equal(n2.success, true, n2.error);
        assert.equal(n2.state.status, 'night');
        assert.equal(n2.state.day, 2);
        state = resolveNight(engine, n2.state).state;
      }
      state = openVote(engine, state);
      state = voteFor(engine, state, hunter.jid, wolf.seat);
      if (round === 0) state = voteFor(engine, state, seer.jid, wolf.seat);
      else state = voteSkip(engine, state, seer.jid);
      state = voteSkip(engine, state, wolf.jid); // Wolf must vote too (else 2x AFK idle-kill)
      state = voteSkip(engine, state, guard.jid);
      state = voteSkip(engine, state, v5.jid);
      state = voteSkip(engine, state, v6.jid);
      state = voteSkip(engine, state, v7.jid);
      state = voteSkip(engine, state, v8.jid);
      const res = engine.processAction(state, { type: 'RESOLVE_VOTES', playerJid: state.hostJid });
      assert.equal(res.state.status, 'vote_resolution');
      state = res.state;
    }
    assert.equal(state.telemetry.correctEnemyVotesByJid[hunter.jid], 2);
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    assert.equal(state.status, 'epilogue_win');
    const awards = computeWerewolfAwards(buildWerewolfAwardInput(state));
    assert.ok(
      awards.some((a) => a.awardId === 'master-detective' && a.recipientJid === hunter.jid),
      'Expected Hunter to receive Master Detective as a villager-faction player',
    );
  }

  // Mad Wolf: sole surviving pack wolf when werewolves win -> lone-wolf award
  {
    const { state: base } = startToNight1(engine, 8, { seed: 732 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'mad_wolf', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, madWolf, seer, guard, v5, v6, v7, v8] = state.players;
    state = moderateOut(engine, state, wolf.jid, wolf.seat);
    state = moderateOut(engine, state, seer.jid, seer.seat);
    state = moderateOut(engine, state, guard.jid, guard.seat);
    state = moderateOut(engine, state, v6.jid, v6.seat);
    state = moderateOut(engine, state, v7.jid, v7.seat);
    state = moderateOut(engine, state, v8.jid, v8.seat);
    assert.equal(state.status, 'epilogue_win');
    assert.equal(state.winnerFaction, 'werewolves');
    const awards = computeWerewolfAwards(buildWerewolfAwardInput(state));
    assert.ok(
      awards.some((a) => a.awardId === 'lone-wolf' && a.recipientJid === madWolf.jid),
      'Expected Mad Wolf to receive the lone-wolf (sole surviving pack wolf) award',
    );
    void v5;
  }
});

// ============================================================================
// 29. PR-1 W-H1: JAILED ALPHA CANNOT EXECUTE BLOODLUST
// ============================================================================

test('29. PR-1 W-H1: Alpha yang dipenjara tidak mengeksekusi Bloodlust — target kedua hidup, cooldown tidak termakan', () => {
  const engine = new WerewolfEngine();
  const roles10 = {
    1: 'alpha_wolf', 2: 'werewolf', 3: 'jailer', 4: 'seer', 5: 'guardian',
    6: 'sheriff', 7: 'villager', 8: 'villager', 9: 'villager', 10: 'villager',
  };

  // Branch A: Jailer jails Alpha on Night 2 after Alpha queued Bloodlust (v7, v8).
  // Pack kill from the other wolf still lands on v7; v8 survives; no cooldown.
  {
    const { state: base } = startToNight1(engine, 10, { seed: 811 });
    let state = assignExplicitRoles(base, roles10);
    const [alpha, w2, jailer, , , , v7, v8, v9, v10] = state.players;
    state = resolveNight(engine, state).state;
    const n2 = advanceDayNoLynchToNextNight(engine, state).state;
    assert.equal(n2.day, 2);
    let st = n2;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: alpha.jid, isDirectMessage: true,
      payload: { targetNumber: v7.seat, secondTargetNumber: v8.seat, bloodlust: true },
    }).state;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: w2.jid, isDirectMessage: true,
      payload: { targetNumber: v7.seat },
    }).state;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: jailer.jid, isDirectMessage: true,
      payload: { targetNumber: alpha.seat },
    }).state;
    const end = engine.processAction(st, { type: 'RESOLVE_NIGHT', playerJid: st.hostJid });
    assert.equal(end.state.players.find((p) => p.jid === v7.jid).isEliminated, true);
    assert.equal(end.state.players.find((p) => p.jid === v8.jid).isEliminated, false);
    assert.equal(end.state.alphaBloodlustLastUsedDay, undefined);
    assert.equal(end.state.telemetry.alphaDoubleKillSuccessJids.length, 0);
    assert.equal(end.state.players.find((p) => p.jid === alpha.jid).isEliminated, false);
    assert.equal(end.state.status, 'day_investigation');
    void v9; void v10;
  }

  // Branch B (kontrol): Jailer jails someone else -> Bloodlust executes fully.
  {
    const { state: base } = startToNight1(engine, 10, { seed: 812 });
    let state = assignExplicitRoles(base, roles10);
    const [alpha, w2, jailer, , , , v7, v8, v9, v10] = state.players;
    state = resolveNight(engine, state).state;
    const n2 = advanceDayNoLynchToNextNight(engine, state).state;
    let st = n2;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: alpha.jid, isDirectMessage: true,
      payload: { targetNumber: v7.seat, secondTargetNumber: v8.seat, bloodlust: true },
    }).state;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: w2.jid, isDirectMessage: true,
      payload: { targetNumber: v7.seat },
    }).state;
    st = engine.processAction(st, {
      type: 'NIGHT_ACTION', playerJid: jailer.jid, isDirectMessage: true,
      payload: { targetNumber: v9.seat },
    }).state;
    const end = engine.processAction(st, { type: 'RESOLVE_NIGHT', playerJid: st.hostJid });
    assert.equal(end.state.players.find((p) => p.jid === v7.jid).isEliminated, true);
    assert.equal(end.state.players.find((p) => p.jid === v8.jid).isEliminated, true);
    assert.equal(end.state.alphaBloodlustLastUsedDay, 2);
    assert.ok(end.state.telemetry.alphaDoubleKillSuccessJids.includes(alpha.jid));
    void v10;
  }
});

// ============================================================================
// 30. PR-1 W-M1: NIGHT WIN CHECK A WAITS FOR HUNTER SHOT
// ============================================================================

test('30. PR-1 W-M1: Hunter yang gugur di malam penentu menembak DULU sebelum Win Check A malam', () => {
  const engine = new WerewolfEngine();
  const roles5 = { 1: 'alpha_wolf', 2: 'hunter', 3: 'villager', 4: 'villager', 5: 'villager' };

  // Branch A: [Alpha, Hunter, Villager] at night; Alpha kills Hunter -> hunter_shot
  // (not an instant werewolf win); Hunter shoots Alpha -> villagers win.
  {
    const { state: base } = startToNight1(engine, 5, { seed: 821 });
    let state = assignExplicitRoles(base, roles5);
    const [alpha, hunter, v3, v4, v5] = state.players;
    state = moderateOut(engine, state, v4.jid, v4.seat);
    state = moderateOut(engine, state, v5.jid, v5.seat);
    assert.deepEqual(getAliveWerewolfPlayers(state).map((p) => p.seat), [1, 2, 3]);
    state = nightAct(engine, state, alpha.jid, { targetNumber: hunter.seat }).state;
    const res = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });
    assert.equal(res.state.status, 'hunter_shot');
    assert.deepEqual(res.state.pendingHunterJids, [hunter.jid]);
    const shot = engine.processAction(res.state, {
      type: 'HUNTER_SHOT', playerJid: hunter.jid, isDirectMessage: true,
      payload: { targetNumber: alpha.seat },
    });
    assert.equal(shot.success, true, shot.error);
    assert.equal(shot.state.status, 'epilogue_win');
    assert.equal(shot.state.winnerFaction, 'villagers');
    assert.equal(shot.state.players.find((p) => p.jid === alpha.jid).eliminatedBy, 'hunter');
    void v3;
  }

  // Branch B (guard): no Hunter death -> Win Check A still fires immediately.
  {
    const { state: base } = startToNight1(engine, 5, { seed: 822 });
    let state = assignExplicitRoles(base, roles5);
    const [alpha, hunter, v3, v4, v5] = state.players;
    state = moderateOut(engine, state, hunter.jid, hunter.seat);
    state = moderateOut(engine, state, v5.jid, v5.seat);
    state = nightAct(engine, state, alpha.jid, { targetNumber: v3.seat }).state;
    const res = engine.processAction(state, { type: 'RESOLVE_NIGHT', playerJid: state.hostJid });
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerFaction, 'werewolves');
    void v4;
  }
});

// ============================================================================
// 31. PR-1 T1: HUNTER CHAIN
// ============================================================================

test('31. PR-1 T1: Rantai Hunter — Hunter yang ditembak ikut mendapat giliran tembak', () => {
  const engine = new WerewolfEngine();
  const { state: base } = startToNight1(engine, 8, { seed: 831 });
  let state = assignExplicitRoles(base, {
    1: 'werewolf', 2: 'hunter', 3: 'hunter', 4: 'seer', 5: 'guardian',
    6: 'villager', 7: 'villager', 8: 'villager',
  });
  const [wolf, h2, h3, seer, guard] = state.players;
  state = nightAct(engine, state, wolf.jid, { targetNumber: h2.seat }).state;
  state = nightAct(engine, state, seer.jid, { skip: true }).state;
  const res = nightAct(engine, state, guard.jid, { skip: true });
  assert.equal(res.state.status, 'hunter_shot');
  assert.deepEqual(res.state.pendingHunterJids, [h2.jid]);
  const shot1 = engine.processAction(res.state, {
    type: 'HUNTER_SHOT', playerJid: h2.jid, isDirectMessage: true,
    payload: { targetNumber: h3.seat },
  });
  assert.equal(shot1.success, true, shot1.error);
  assert.equal(shot1.state.status, 'hunter_shot');
  assert.deepEqual(shot1.state.pendingHunterJids, [h3.jid]);
  assert.equal(shot1.state.players.find((p) => p.jid === h3.jid).eliminatedBy, 'hunter');
  const shot2 = engine.processAction(shot1.state, {
    type: 'HUNTER_SHOT', playerJid: h3.jid, isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  });
  assert.equal(shot2.success, true, shot2.error);
  assert.equal(shot2.state.status, 'epilogue_win');
  assert.equal(shot2.state.winnerFaction, 'villagers');
  assert.equal(shot2.state.players.find((p) => p.jid === wolf.jid).eliminatedBy, 'hunter');
});

// ============================================================================
// 32. PR-1 T2: JAILER x TRAPPER / KNIGHT / BAIT
// ============================================================================

test('32. PR-1 T2: Target yang dipenjara tidak memicu refleks Trapper/Knight/Bait — serangan diblokir penjara', () => {
  const engine = new WerewolfEngine();

  // Branch A: Trapper traps the jailed target; wolf attacks it -> no kill, no reflex.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 841 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'jailer', 3: 'trapper', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, jailer, trapper, seer, guard, v6, v7, v8] = state.players;
    state = nightAct(engine, state, jailer.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, trapper.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: v6.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    const res = nightAct(engine, state, guard.jid, { skip: true });
    assert.equal(res.state.status, 'day_investigation');
    assert.equal(res.state.players.find((p) => p.jid === v6.jid).isEliminated, false);
    assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
    void v7; void v8;
  }

  // Branch B: Knight jailed then attacked -> survives, no reflex kill on the wolf.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 842 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'jailer', 3: 'knight', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, jailer, knight, seer, guard] = state.players;
    state = nightAct(engine, state, jailer.jid, { targetNumber: knight.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: knight.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    const res = nightAct(engine, state, guard.jid, { skip: true });
    assert.equal(res.state.status, 'day_investigation');
    assert.equal(res.state.players.find((p) => p.jid === knight.jid).isEliminated, false);
    assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }

  // Branch C: Bait jailed then attacked -> survives, baitTriggered stays unset.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 843 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'jailer', 3: 'bait', 4: 'seer', 5: 'guardian',
      6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, jailer, bait, seer, guard] = state.players;
    state = nightAct(engine, state, jailer.jid, { targetNumber: bait.seat }).state;
    state = nightAct(engine, state, wolf.jid, { targetNumber: bait.seat }).state;
    state = nightAct(engine, state, seer.jid, { skip: true }).state;
    const res = nightAct(engine, state, guard.jid, { skip: true });
    assert.equal(res.state.status, 'day_investigation');
    assert.equal(res.state.players.find((p) => p.jid === bait.jid).isEliminated, false);
    assert.equal(res.state.players.find((p) => p.jid === bait.jid).baitTriggered, undefined);
    assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  }
});

// ============================================================================
// 33. PR-1 T4: FISHERMAN TOTAL QUOTA 3/3
// ============================================================================

test('33. PR-1 T4: Fisherman total quota 3/3 — pertanyaan ketiga menutup kuota, pertanyaan keempat ditolak', () => {
  const engine = new WerewolfEngine();
  const roles8 = {
    1: 'werewolf', 2: 'fisherman', 3: 'seer', 4: 'guardian',
    5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
  };
  const ask = (state, fisherJid, targetJid, claim) =>
    engine.processAction(state, {
      type: 'FISHERMAN_ASK', playerJid: fisherJid, isDirectMessage: true,
      payload: { questionTargetJid: targetJid, questionClaim: claim },
    });

  const { state: base } = startToNight1(engine, 8, { seed: 851 });
  let state = assignExplicitRoles(base, roles8);
  const [wolf, fisher, seer, , v5] = state.players;
  state = resolveNight(engine, state).state;
  assert.equal(state.day, 1);

  // Day 1: ask #1
  const ans1 = ask(state, fisher.jid, wolf.jid, 'serigala');
  assert.equal(ans1.success, true, ans1.error);
  assert.match(ans1.directMessages[0].text, /✅ YA/);
  assert.match(ans1.directMessages[0].text, /Sisa kuotamu: 2 pertanyaan lagi/);
  state = ans1.state;

  // Day 2: rejected (not a question day)
  state = advanceDayNoLynchToNextNight(engine, state).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.day, 2);
  const d2 = ask(state, fisher.jid, wolf.jid, 'serigala');
  assert.equal(d2.success, false);
  assert.match(d2.error, /Hari 1, 3, atau 5/);

  // Day 3: ask #2
  state = advanceDayNoLynchToNextNight(engine, state).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.day, 3);
  const ans2 = ask(state, fisher.jid, seer.jid, 'seer');
  assert.equal(ans2.success, true, ans2.error);
  assert.match(ans2.directMessages[0].text, /✅ YA/);
  assert.match(ans2.directMessages[0].text, /Sisa kuotamu: 1 pertanyaan lagi/);
  state = ans2.state;

  // Day 4: rejected
  state = advanceDayNoLynchToNextNight(engine, state).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.day, 4);
  const d4 = ask(state, fisher.jid, wolf.jid, 'serigala');
  assert.equal(d4.success, false);
  assert.match(d4.error, /Hari 1, 3, atau 5/);

  // Day 5: ask #3 -> quota exhausted
  state = advanceDayNoLynchToNextNight(engine, state).state;
  state = resolveNight(engine, state).state;
  assert.equal(state.day, 5);
  const ans3 = ask(state, fisher.jid, v5.jid, 'serigala');
  assert.equal(ans3.success, true, ans3.error);
  assert.match(ans3.directMessages[0].text, /❌ TIDAK/);
  assert.match(ans3.directMessages[0].text, /Kuotamu sudah habis \(3 pertanyaan\)/);
  assert.deepEqual(ans3.state.players.find((p) => p.jid === fisher.jid).fishermanAskedDays, [1, 3, 5]);
  state = ans3.state;

  // Day 5 again: 4th question -> rejected (quota spent)
  const ans4 = ask(state, fisher.jid, wolf.jid, 'serigala');
  assert.equal(ans4.success, false);
  assert.match(ans4.error, /sudah dipakai/i);
});

// ============================================================================
// 34. PR-1 T6 + W-L3: JUDGE ON TIED VOTE
// ============================================================================

test('34. PR-1 T6 + W-L3: Judge designates on a tied vote — putusan Hakim menang, kronologi tidak mencomot topCount', () => {
  const engine = new WerewolfEngine();
  const roles8 = {
    1: 'werewolf', 2: 'judge', 3: 'seer', 4: 'guardian',
    5: 'jester', 6: 'villager', 7: 'villager', 8: 'villager',
  };
  const { state: base } = startToNight1(engine, 8, { seed: 861 });
  let state = assignExplicitRoles(base, roles8);
  const [wolf, judge, seer, guard, jester, v6, v7, v8] = state.players;
  state = resolveNight(engine, state).state;
  state = openVote(engine, state);
  const designate = engine.processAction(state, {
    type: 'JUDGE_DESIGNATE', playerJid: judge.jid, isDirectMessage: true,
    payload: { targetNumber: v7.seat },
  });
  assert.equal(designate.success, true, designate.error);
  state = designate.state;
  // Tie at the top: wolf 2 (judge, seer), seer 2 (wolf, jester), v6 1 (guard)
  state = voteFor(engine, state, judge.jid, wolf.seat);
  state = voteFor(engine, state, wolf.jid, seer.seat);
  state = voteFor(engine, state, seer.jid, wolf.seat);
  state = voteFor(engine, state, guard.jid, v6.seat);
  state = voteFor(engine, state, jester.jid, seer.seat);
  state = voteSkip(engine, state, v6.jid);
  state = voteSkip(engine, state, v7.jid);
  // Last ballot auto-closes the vote (VOTE handler calls resolveDayVotePhase
  // once no pending voters remain) — its result IS the resolution.
  const res = engine.processAction(state, {
    type: 'VOTE', playerJid: v8.jid, isDirectMessage: true, payload: { skip: true },
  });
  assert.equal(res.success, true, res.error);
  assert.match(res.broadcastMessage, /PUTUSAN HAKIM/i);
  assert.equal(res.state.players.find((p) => p.jid === v7.jid).isEliminated, true);
  assert.equal(res.state.players.find((p) => p.jid === wolf.jid).isEliminated, false);
  assert.equal(res.state.status, 'vote_resolution');
  const chrono = res.state.chronology[res.state.chronology.length - 1];
  assert.match(chrono, /dengan putusan Hakim/);
  assert.doesNotMatch(chrono, /dengan 2 suara/);
});

// ============================================================================
// 35. PR-1 W-L14: VOTES FOR A MODERATED-OUT TARGET ARE DISCARDED
// ============================================================================

test('35. PR-1 W-L14: Suara untuk target yang dieliminasi moderasi di tengah voting tidak dihitung', () => {
  const engine = new WerewolfEngine();
  const { state: base } = startToNight1(engine, 8, { seed: 871 });
  let state = assignExplicitRoles(base, {
    1: 'werewolf', 2: 'seer', 3: 'guardian', 4: 'villager',
    5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
  });
  const [wolf, seer, guard, v4, v5, v6, v7, v8] = state.players;
  state = resolveNight(engine, state).state;
  state = openVote(engine, state);
  state = voteFor(engine, state, wolf.jid, v4.seat);
  state = voteFor(engine, state, seer.jid, v4.seat);
  state = voteFor(engine, state, v4.jid, v5.seat);
  state = voteFor(engine, state, v5.jid, v4.seat);
  state = voteFor(engine, state, guard.jid, v5.seat);
  state = voteSkip(engine, state, v6.jid);
  state = voteSkip(engine, state, v7.jid);
  // v4 eliminated by moderation mid-vote, while the ballot is still open
  // (3 votes for v4 must now be discarded at tally time)
  state = moderateOut(engine, state, v4.jid, v4.seat);
  assert.equal(state.players.find((p) => p.jid === v4.jid).isEliminated, true);
  // Last ballot auto-closes the vote — its result IS the resolution.
  const res = engine.processAction(state, {
    type: 'VOTE', playerJid: v8.jid, isDirectMessage: true, payload: { skip: true },
  });
  assert.equal(res.success, true, res.error);
  assert.equal(res.state.status, 'vote_resolution');
  assert.match(res.broadcastMessage, /TIDAK ADA EKSEKUSI/i);
  assert.equal(res.state.players.find((p) => p.jid === v5.jid).isEliminated, false);
  assert.doesNotMatch(res.broadcastMessage, /mengeksekusi #4/);
});

// ============================================================================
// 36. PR-4 W-M7/W-M10/W-M11 + T9: LABEL INDONESIA SATU BAHASA, ALIAS INDONESIA
//     PERAN LAMA DITERIMA PENJUDI/NELAYAN, ALIAS INGGRIS LAMA TETAP DITERIMA
// ============================================================================

test('36. PR-4 W-M7/W-M10/W-M11+T9: label Indonesia, alias peran lama Indonesia diterima Penjudi/Nelayan, alias Inggris lama tetap jalan', () => {
  const engine = new WerewolfEngine();

  // W-M7: label peran lama + Murid Penerawang berbahasa Indonesia.
  assert.equal(WEREWOLF_ROLE_LABELS.villager, '🏡 Warga Desa');
  assert.equal(WEREWOLF_ROLE_LABELS.seer, '🔮 Penerawang');
  assert.equal(WEREWOLF_ROLE_LABELS.guardian, '🛡️ Penjaga');
  assert.equal(WEREWOLF_ROLE_LABELS.sheriff, '🔫 Sherif');
  assert.equal(WEREWOLF_ROLE_LABELS.mayor, '🎖️ Wali Kota');
  assert.equal(WEREWOLF_ROLE_LABELS.tracker, '🔍 Pelacak');
  assert.equal(WEREWOLF_ROLE_LABELS.werewolf, '🐺 Serigala Biasa');
  assert.equal(WEREWOLF_ROLE_LABELS.alpha_wolf, '👑 Serigala Alfa');
  assert.equal(WEREWOLF_ROLE_LABELS.infected, '🧬 Terinfeksi');
  assert.equal(WEREWOLF_ROLE_LABELS.jester, '🃏 Badut');
  assert.equal(WEREWOLF_ROLE_LABELS.executioner, '🪓 Algojo');
  assert.equal(WEREWOLF_ROLE_LABELS.serial_killer, '🔪 Pembunuh Berantai');
  assert.equal(WEREWOLF_ROLE_LABELS.apprentice_seer, '🔮 Murid Penerawang');

  // W-M10: alias Indonesia peran lama (termasuk multi-kata & tanda hubung).
  const ID_ALIASES = [
    ['warga desa', 'villager'], ['penerawang', 'seer'], ['penjaga', 'guardian'],
    ['sherif', 'sheriff'], ['wali kota', 'mayor'], ['pelacak', 'tracker'],
    ['serigala biasa', 'werewolf'], ['serigala alfa', 'alpha_wolf'],
    ['terinfeksi', 'infected'], ['badut', 'jester'], ['algojo', 'executioner'],
    ['pembunuh berantai', 'serial_killer'], ['murid penerawang', 'apprentice_seer'],
    ['pembunuh-berantai', 'serial_killer'],
  ];
  for (const [alias, role] of ID_ALIASES) {
    assert.equal(normalizeWerewolfRoleAlias(alias), role, `alias Indonesia ${alias}`);
    assert.deepEqual(parseWerewolfClaim(alias), { kind: 'role', role }, `klaim ${alias}`);
  }
  // Alias Inggris lama TETAP diterima (kebiasaan pemain tidak pecah).
  const EN_ALIASES = [
    ['villager', 'villager'], ['seer', 'seer'], ['guardian', 'guardian'],
    ['sheriff', 'sheriff'], ['mayor', 'mayor'], ['tracker', 'tracker'],
    ['werewolf', 'werewolf'], ['alpha wolf', 'alpha_wolf'], ['infected', 'infected'],
    ['jester', 'jester'], ['executioner', 'executioner'],
    ['serial killer', 'serial_killer'], ['murid seer', 'apprentice_seer'],
  ];
  for (const [alias, role] of EN_ALIASES) {
    assert.equal(normalizeWerewolfRoleAlias(alias), role, `alias Inggris lama ${alias}`);
  }
  // Klaim faksi tidak tertukar peran persis.
  assert.deepEqual(parseWerewolfClaim('serigala'), { kind: 'faction', faction: 'werewolves' });
  assert.deepEqual(parseWerewolfClaim('warga'), { kind: 'faction', faction: 'villagers' });

  // T9 Penjudi: tebakan nama Indonesia peran lama menang langsung.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 3601 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'gambler', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, gambler, seer] = state.players;
    const act = nightAct(engine, state, gambler.jid, {
      targetNumber: seer.seat, guessedRole: 'penerawang',
    });
    assert.match(act.directMessages[0].text, /Penerawang/);
    const res = resolveNight(engine, act.state);
    assert.equal(res.state.status, 'epilogue_win');
    assert.equal(res.state.winnerRole, 'gambler');
  }

  // T9 Nelayan: pertanyaan nama Indonesia peran lama dijawab YA + label Indonesia.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 3602 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'fisherman', 3: 'seer', 4: 'guardian',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [, fisher, , guard] = state.players;
    state = resolveNight(engine, state).state;
    assert.equal(state.status, 'day_investigation');
    const ans = engine.processAction(state, {
      type: 'FISHERMAN_ASK',
      playerJid: fisher.jid,
      isDirectMessage: true,
      payload: { questionTargetJid: guard.jid, questionClaim: 'penjaga' },
    });
    assert.equal(ans.success, true, ans.error);
    assert.match(ans.directMessages[0].text, /Penjaga/);
    assert.match(ans.directMessages[0].text, /✅ YA/);
  }

  // W-M11 hasil terawangan: bahasa Indonesia, tanpa jargon Inggris.
  {
    const { state: base } = startToNight1(engine, 8, { seed: 3603 });
    let state = assignExplicitRoles(base, {
      1: 'werewolf', 2: 'seer', 3: 'guardian', 4: 'villager',
      5: 'villager', 6: 'villager', 7: 'villager', 8: 'villager',
    });
    const [wolf, seer] = state.players;
    state = nightAct(engine, state, seer.jid, { targetNumber: wolf.seat }).state;
    const res = resolveNight(engine, state);
    const dm = res.directMessages.find((d) => d.recipientJid === seer.jid);
    assert.ok(dm, 'Penerawang harus menerima hasil terawangan');
    assert.match(dm.text, /SERIGALA \/ MENCURIGAKAN/);
    assert.doesNotMatch(dm.text, /WEREWOLF|SERIAL KILLER/);
  }

});

// ============================================================================
// W-H3/W-H6 (audit 2026-12-11): PROLOG TANPA KOMPOSISI + IDENTIFIER INTERNAL
// TIDAK BOLEH TAMPIL KE PEMAIN
// ============================================================================

test('W-H3/W-H6: prolog hanya jumlah pemain + kategori umum; seed/sebab/faksi/fase tampil sebagai label Indonesia', () => {
  const engine = new WerewolfEngine();

  // --- W-H3: seed 9 @N=8 mengalokasikan Infected (True Sleeper). Broadcast
  // pembagian peran TIDAK boleh mengumumkan komposisi persis apa pun.
  const { distRes, state: baseState } = startToNight1(engine, 8, { seed: 9 });
  assert.ok(distRes.state.players.some((p) => p.role === 'infected'));
  const distText = distRes.broadcastMessage;
  assert.match(distText, /8 pemain/);
  assert.doesNotMatch(distText, /Komposisi Desa/);
  assert.doesNotMatch(distText, /\d+×/);
  for (const label of Object.values(WEREWOLF_ROLE_LABELS)) {
    assert.ok(!distText.includes(label), `Label peran bocor di prolog: ${label}`);
  }

  // Ringkasan prolog invarian terhadap komposisi: dua komposisi berbeda
  // dengan jumlah pemain sama menghasilkan teks yang sama persis.
  const altState = assignExplicitRoles(baseState, {
    1: 'alpha_wolf', 2: 'serial_killer', 3: 'jester', 4: 'villager',
    5: 'villager', 6: 'villager', 7: 'seer', 8: 'guardian',
  });
  assert.equal(
    buildWerewolfPrologueSummary(altState),
    buildWerewolfPrologueSummary(baseState),
  );
  assert.doesNotMatch(buildWerewolfPrologueSummary(baseState), /Infected|Serial Killer|Jester/);

  // --- W-H6 butir 4: !ww status memakai label fase Indonesia untuk SEMUA fase.
  const expectedPhaseLabels = {
    lobby: 'Lobi',
    prologue: 'Prolog',
    role_distribution: 'Pembagian Peran',
    night: 'Malam',
    dawn_transition: 'Fajar',
    day_investigation: 'Diskusi Siang',
    day_vote_dm: 'Voting Siang',
    vote_resolution: 'Penghitungan Suara',
    hunter_shot: 'Tembakan Pemburu',
    epilogue_win: 'Akhir Permainan',
    award_ceremony: 'Upacara Penghargaan',
    finished: 'Selesai',
  };
  assert.deepEqual({ ...WEREWOLF_PHASE_LABELS }, expectedPhaseLabels);
  for (const [phase, label] of Object.entries(expectedPhaseLabels)) {
    const st = structuredClone(baseState);
    st.status = phase;
    const res = engine.processAction(st, { type: 'STATUS', playerJid: st.hostJid });
    assert.equal(res.success, true, res.error);
    assert.ok(
      res.broadcastMessage.includes(`Fase: *${label}*`),
      `STATUS fase ${phase}: ${res.broadcastMessage.split('\n')[0]}`,
    );
    assert.ok(
      !res.broadcastMessage.includes(phase.toUpperCase()),
      `Enum fase mentah bocor di STATUS: ${phase}`,
    );
  }

  // --- W-H6 butir 2: semua kode sebab punya frasa Indonesia tanpa snake_case.
  for (const [cause, label] of Object.entries(WEREWOLF_ELIMINATION_CAUSE_LABELS)) {
    assert.ok(label.length > 0, cause);
    assert.ok(!label.includes('_'), `${cause}: ${label}`);
    assert.notEqual(label, cause);
  }
  assert.equal(WEREWOLF_ELIMINATION_CAUSE_LABELS.serial_killer, 'dibunuh Serial Killer');
  assert.equal(WEREWOLF_ELIMINATION_CAUSE_LABELS.sheriff_misfire, 'salah tembak Sheriff');

  // Integrasi: korban malam tercatat di kronologi dengan frasa Indonesia,
  // bukan kurung kode mentah [werewolf].
  const { state: nightBase } = startToNight1(engine, 6, { seed: 42 });
  let nightState = assignExplicitRoles(nightBase, {
    1: 'werewolf', 2: 'seer', 3: 'guardian',
    4: 'villager', 5: 'villager', 6: 'villager',
  });
  const wolf = nightState.players.find((p) => p.role === 'werewolf');
  const victim = nightState.players.find((p) => p.seat === 4);
  nightState = engine.processAction(nightState, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: victim.seat },
  }).state;
  const dawn = engine.processAction(nightState, {
    type: 'RESOLVE_NIGHT',
    playerJid: nightState.hostJid,
  });
  assert.equal(dawn.success, true, dawn.error);
  const deathLine = dawn.state.chronology.find((line) => line.includes(victim.name));
  assert.ok(deathLine, dawn.state.chronology.join(' | '));
  assert.match(deathLine, /gugur — dibunuh kawanan Serigala\./);
  assert.doesNotMatch(deathLine, /\[werewolf\]/);

  // --- W-H6 butir 3: faksi pemenang di kronologi memakai FACTION_DISPLAY.
  const { state: winBase } = startToNight1(engine, 5, { seed: 42 });
  const winState = assignExplicitRoles(winBase, {
    1: 'werewolf', 2: 'seer', 3: 'guardian', 4: 'villager', 5: 'villager',
  });
  const soleWolf = winState.players.find((p) => p.role === 'werewolf');
  const winRes = engine.processAction(winState, {
    type: 'MODERATE_ELIMINATE',
    playerJid: soleWolf.jid,
    payload: { targetNumber: soleWolf.seat },
  });
  assert.equal(winRes.success, true, winRes.error);
  const winLine = winRes.state.chronology.find((line) => line.includes('Faksi pemenang'));
  assert.ok(winLine, winRes.state.chronology.join(' | '));
  assert.match(winLine, /Faksi pemenang: Warga Desa\./);
  assert.doesNotMatch(winLine, /VILLAGERS|WEREWOLVES|NEUTRAL/);
});

// ============================================================================
// GUARDIAN TIDAK BISA MELINDUNGI DIRI SENDIRI
// ============================================================================

test('Guardian: melindungi diri sendiri ditolak dan prompt malam tidak mencantumkan dirinya', () => {
  const engine = new WerewolfEngine();
  const { state: lobbyState } = setupLobby(engine, 8, { seed: 42 });
  const started = engine.processAction(lobbyState, {
    type: 'START',
    playerJid: lobbyState.hostJid,
  });
  assert.equal(started.success, true, started.error);
  const dist = engine.processAction(started.state, {
    type: 'ADVANCE_PROLOGUE',
    playerJid: lobbyState.hostJid,
  });
  assert.equal(dist.success, true, dist.error);

  const assigned = assignExplicitRoles(dist.state, {
    1: 'werewolf',
    2: 'seer',
    3: 'guardian',
    4: 'villager',
    5: 'villager',
    6: 'villager',
    7: 'villager',
    8: 'villager',
  });
  const night = engine.processAction(assigned, {
    type: 'START_NIGHT',
    playerJid: assigned.hostJid,
  });
  assert.equal(night.success, true, night.error);
  assert.equal(night.state.status, 'night');

  const guard = night.state.players.find((p) => p.role === 'guardian');
  const villager = night.state.players.find((p) => p.seat === 4);
  assert.ok(guard && villager);

  // Prompt DM malam Guardian tidak mencantumkan dirinya sebagai pilihan target.
  const prompt = (night.directMessages ?? []).find((dm) => dm.recipientJid === guard.jid);
  assert.ok(prompt, 'prompt malam Guardian harus terkirim');
  assert.doesNotMatch(prompt.text, new RegExp(`${guard.seat}\\. ${guard.name}`));
  assert.match(prompt.text, new RegExp(`${villager.seat}\\. ${villager.name}`));

  // Melindungi diri sendiri ditolak dan target tidak terpasang.
  const selfProtect = engine.processAction(night.state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: guard.seat },
  });
  assert.equal(selfProtect.success, false);
  assert.match(selfProtect.error, /tidak bisa melindungi diri sendiri/i);
  assert.equal(selfProtect.state.nightActions.guardianTargetJid, undefined);

  // Melindungi pemain lain tetap sah.
  const protectOther = engine.processAction(night.state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  });
  assert.equal(protectOther.success, true, protectOther.error);
  assert.equal(protectOther.state.nightActions.guardianTargetJid, villager.jid);
});
