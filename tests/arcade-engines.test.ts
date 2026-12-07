import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  BlackjackEngine,
  CashAndGunsEngine,
  type CashGunsState,
  KBBI_5_LETTER_WORDS,
  LUDO_FINISH_STEP,
  LmsQuizEngine,
  LudoEngine,
  UnoEngine,
  WordleEngine,
  buildStandardDeck52,
  buildUnoDeck108,
  createAllArcadeEngines,
  createArcadeEngineRegistry,
  evaluateBlackjackHand,
  evaluateWordleGuess,
} from '../src/services/arcade/index.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import { isArcadeMoveOrDm } from '../src/framework/plugins/arcade.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOST = { jid: '6281110001@s.whatsapp.net', name: 'HostAndi', joinedAt: 1_700_000_000_000 };
const P2 = { jid: '6281110002@s.whatsapp.net', name: 'Budi', joinedAt: 1_700_000_001_000 };
const P3 = { jid: '6281110003@s.whatsapp.net', name: 'Citra', joinedAt: 1_700_000_002_000 };
const GROUP_JID = '120363000888@g.us';

test('0. Unified Registry & Contract Compliance Across All 7 Active Engines', () => {
  const engines = createAllArcadeEngines();
  assert.equal(engines.length, 7);

  const expectedTypes = [
    'wordle',
    'lms_quiz',
    'blackjack',
    'uno',
    'cash_and_guns',
    'ludo',
    'werewolf',
  ];
  assert.deepEqual(
    engines.map((e) => e.gameType),
    expectedTypes,
  );

  for (const engine of engines) {
    assert.ok(['instant', 'grid', 'party', 'board', 'card'].includes(engine.category));
    assert.ok(engine.minPlayers >= 1);
    assert.ok(engine.maxPlayers >= engine.minPlayers);
    assert.ok(engine.defaultTurnTimeoutMs > 0);
    assert.equal(typeof engine.createInitialState, 'function');
    assert.equal(typeof engine.processAction, 'function');
    assert.equal(typeof engine.handleTurnTimeout, 'function');
  }

  const registry = createArcadeEngineRegistry();
  assert.equal(registry.wordle.gameType, 'wordle');
  assert.equal(registry.werewolf.gameType, 'werewolf');
});

test('1. WordleEngine: 5-Letter KBBI Dictionary, Duplicate-Letter Evaluation & 6-Attempt Lifecycle', () => {
  assert.ok(KBBI_5_LETTER_WORDS.length >= 100);
  assert.ok(KBBI_5_LETTER_WORDS.every((w) => /^[A-Z]{5}$/.test(w)));

  // Verify two-pass duplicate letter evaluation: Target = "PAPAN", Guess = "PAPAP"
  // P(0)=correct, A(1)=correct, P(2)=correct, A(3)=correct, P(4)=absent (only two P's in PAPAN!)
  const evalCells = evaluateWordleGuess('PAPAP', 'PAPAN');
  assert.deepEqual(
    evalCells.map((c) => c.status),
    ['correct', 'correct', 'correct', 'correct', 'absent'],
  );

  const engine = new WordleEngine();
  let state = engine.createInitialState({
    gameId: 'wd-1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { targetWord: 'CATUR' },
  });

  // Invalid length rejected
  const bad = engine.processAction(state, {
    type: 'GUESS',
    playerJid: HOST.jid,
    payload: { word: 'CAT' },
  });
  assert.equal(bad.success, false);

  // First guess: "CAMAT" -> C(🟩), A(🟩), M(⬛), A(⬛), T(🟨)
  const g1 = engine.processAction(state, {
    type: 'GUESS',
    playerJid: HOST.jid,
    payload: { word: 'CAMAT' },
  });
  assert.equal(g1.success, true);
  assert.equal(g1.isGameOver, false);
  assert.equal(g1.state.attempts[0].emojiRow, '🟩🟩⬛⬛🟨');
  state = g1.state;

  // Winning guess: "CATUR"
  const g2 = engine.processAction(state, {
    type: 'GUESS',
    playerJid: P2.jid,
    payload: { word: 'CATUR', playerName: 'Budi' },
  });
  assert.equal(g2.success, true);
  assert.equal(g2.isGameOver, true);
  assert.deepEqual(g2.winnerJids, [P2.jid]);
  assert.equal(g2.state.status, 'won');
});

test('1b. WordleEngine: feedback tebakan menjelaskan arti warna + sisa tebakan', () => {
  const engine = new WordleEngine();
  const state = engine.createInitialState({
    gameId: 'wd-ux',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { targetWord: 'CATUR' },
  });

  // Tebakan pertama yang tidak menang: feedback harus bisa dibaca pemain baru
  // tanpa perlu mengetik `!wordle help` dulu.
  const g1 = engine.processAction(state, {
    type: 'GUESS',
    playerJid: HOST.jid,
    payload: { word: 'CAMAT' },
  });
  assert.equal(g1.success, true);
  assert.equal(g1.isGameOver, false);
  const msg = g1.broadcastMessage ?? '';
  // Legenda warna 🟩/🟨/⬛ (dulu: hanya baris emoji tanpa penjelasan).
  assert.match(msg, /🟩.*tepat/);
  assert.match(msg, /🟨.*posisi salah/);
  assert.match(msg, /⬛.*tidak ada/);
  // Sisa tebakan tampil jelas: 1 dari 6 sudah dipakai.
  assert.match(msg, /Percobaan 1\/6/);
  assert.match(msg, /Sisa kesempatan: \*5\* percobaan/);
});

test('4. LmsQuizEngine: Secret DM Answers Enforcement, Mercy Rule & Knockout Victory', () => {
  const engine = new LmsQuizEngine();
  let state = engine.createInitialState({
    gameId: 'lms-1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 7 },
  });

  state = engine.processAction(state, {
    type: 'JOIN',
    playerJid: P2.jid,
    payload: { playerName: P2.name },
  }).state;

  state = engine.processAction(state, {
    type: 'START',
    playerJid: HOST.jid,
  }).state;
  assert.equal(state.status, 'question_open');
  const q1Correct = state.currentQuestion.correctOption;
  const q1Wrong = q1Correct === 'A' ? 'B' : 'A';

  // Non-DM answer in group chat MUST be rejected
  const groupAttempt = engine.processAction(state, {
    type: 'ANSWER',
    playerJid: HOST.jid,
    isDirectMessage: false,
    payload: { choice: q1Correct },
  });
  assert.equal(groupAttempt.success, false);
  assert.ok(groupAttempt.error?.includes('DM'));

  // Test Mercy Rule: both players answer wrong via DM -> neither is eliminated!
  state = engine.processAction(state, {
    type: 'ANSWER',
    playerJid: HOST.jid,
    isDirectMessage: true,
    payload: { choice: q1Wrong },
  }).state;
  const mercyRound = engine.processAction(state, {
    type: 'ANSWER',
    playerJid: P2.jid,
    isDirectMessage: true,
    payload: { choice: q1Wrong },
  });
  assert.equal(mercyRound.success, true);
  assert.equal(mercyRound.isGameOver, false);
  assert.equal(mercyRound.state.round, 2);
  assert.ok(mercyRound.state.players.every((p) => !p.isEliminated));
  state = mercyRound.state;

  // Round 2: HOST answers correctly via DM, P2 answers wrong via DM -> HOST wins!
  const q2Correct = state.currentQuestion.correctOption;
  const q2Wrong = q2Correct === 'A' ? 'B' : 'A';
  state = engine.processAction(state, {
    type: 'ANSWER',
    playerJid: HOST.jid,
    isDirectMessage: true,
    payload: { choice: q2Correct },
  }).state;
  const finalRound = engine.processAction(state, {
    type: 'ANSWER',
    playerJid: P2.jid,
    isDirectMessage: true,
    payload: { choice: q2Wrong },
  });
  assert.equal(finalRound.success, true);
  assert.equal(finalRound.isGameOver, true);
  assert.deepEqual(finalRound.winnerJids, [HOST.jid]);
});

test('5. BlackjackEngine: 52-Card Shoe, Natural 3:2 Payout, Double Down & Dealer AI Hits to 17', () => {
  const deck52 = buildStandardDeck52();
  assert.equal(deck52.length, 52);

  // Soft Ace evaluation check: A + 6 = 17 (soft), A + 6 + 10 = 17 (hard)
  assert.equal(
    evaluateBlackjackHand([
      { rank: 'A', suit: '♠', code: 'A♠' },
      { rank: '6', suit: '♥', code: '6♥' },
    ]).total,
    17,
  );
  assert.equal(
    evaluateBlackjackHand([
      { rank: 'A', suit: '♠', code: 'A♠' },
      { rank: '6', suit: '♥', code: '6♥' },
      { rank: '10', suit: '♦', code: '10♦' },
    ]).total,
    17,
  );

  const engine = new BlackjackEngine();

  // Case A: Natural Blackjack pays 3:2 (bet 100 -> netDelta +150, totalPayout 250)
  const bjShoe = [
    { rank: 'A', suit: '♠', code: 'A♠' }, // Player card 1
    { rank: '9', suit: '♣', code: '9♣' }, // Dealer upcard
    { rank: 'K', suit: '♠', code: 'K♠' }, // Player card 2 -> 21 Blackjack!
    { rank: '8', suit: '♦', code: '8♦' }, // Dealer hole card -> 17
    ...deck52,
  ];
  const naturalState = engine.createInitialState({
    gameId: 'bj-nat',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 100,
    customConfig: { shoe: bjShoe },
  });
  assert.equal(naturalState.status, 'finished');
  assert.equal(naturalState.seats[0].outcome, 'blackjack_3_2');
  assert.equal(naturalState.seats[0].netDelta, 150);
  assert.equal(naturalState.seats[0].totalPayout, 250);

  // Case B: Player Double Down (11 -> draws 9 = 20) vs Dealer 16 -> Dealer AI hits 2 -> 18 -> Player wins 2x bet!
  const doubleShoe = [
    { rank: '5', suit: '♠', code: '5♠' }, // Player card 1
    { rank: '10', suit: '♣', code: '10♣' }, // Dealer upcard
    { rank: '6', suit: '♥', code: '6♥' }, // Player card 2 (total 11)
    { rank: '6', suit: '♦', code: '6♦' }, // Dealer hole card (total 16)
    { rank: '9', suit: '♠', code: '9♠' }, // Player double-down draw (total 20)
    { rank: '2', suit: '♣', code: '2♣' }, // Dealer hit draw (16 + 2 = 18 >= 17, stands)
    ...deck52,
  ];
  const game2 = engine.createInitialState({
    gameId: 'bj-dbl',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 100,
    customConfig: { shoe: doubleShoe },
  });
  assert.equal(game2.status, 'player_turns');
  const dblRes = engine.processAction(game2, {
    type: 'DOUBLE',
    playerJid: HOST.jid,
  });
  assert.equal(dblRes.success, true);
  assert.equal(dblRes.isGameOver, true);
  assert.equal(dblRes.state.seats[0].bet, 200);
  assert.equal(dblRes.state.seats[0].netDelta, 200);
  assert.equal(evaluateBlackjackHand(dblRes.state.dealerCards).total, 18);
});

test('6. UnoEngine: 108-Card Official Deck, Discard Validation, Action Cards & Victory', () => {
  const unoDeck = buildUnoDeck108();
  assert.equal(unoDeck.length, 108);

  const engine = new UnoEngine();
  let state = engine.createInitialState({
    gameId: 'uno-1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 99 },
  });
  state = engine.processAction(state, {
    type: 'JOIN',
    playerJid: P2.jid,
    payload: { playerName: P2.name },
  }).state;

  const started = engine.processAction(state, {
    type: 'START',
    playerJid: HOST.jid,
  });
  assert.equal(started.success, true);
  assert.equal(started.directMessages?.length, 2);
  state = started.state;
  assert.equal(state.hands[HOST.jid].length, 7);
  assert.equal(state.hands[P2.jid].length, 7);

  // Set controlled hand for HOST to test invalid card rejection, Wild+4, and winning last card
  state.activeColor = 'red';
  state.discardPile = [{ id: 'TOP-R5', color: 'red', value: '5', label: 'R-5' }];
  state.hands[HOST.jid] = [
    { id: 'C-B9', color: 'blue', value: '9', label: 'B-9' }, // Invalid on Red 5
    { id: 'C-W4', color: 'wild', value: 'wild_draw4', label: 'WILD+4' },
    { id: 'C-G2', color: 'green', value: '2', label: 'G-2' },
  ];

  // Playing Blue 9 on Red 5 must fail
  const invalidPlay = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardId: 'C-B9' },
  });
  assert.equal(invalidPlay.success, false);

  // Playing WILD+4 and choosing 'green' skips P2 (in 2-player mode, turn comes back to HOST!) and forces P2 to draw 4 cards
  const w4Play = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardId: 'C-W4', chosenColor: 'green' },
  });
  assert.equal(w4Play.success, true);
  assert.equal(w4Play.state.activeColor, 'green');
  assert.equal(w4Play.state.hands[P2.jid].length, 11);
  assert.equal(w4Play.state.players[w4Play.state.currentTurnIndex].jid, HOST.jid);
  state = w4Play.state;

  // Remove C-B9 so G-2 is HOST's last card and win the game!
  state.hands[HOST.jid] = [{ id: 'C-G2', color: 'green', value: '2', label: 'G-2' }];
  const winPlay = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardId: 'C-G2' },
  });
  assert.equal(winPlay.success, true);
  assert.equal(winPlay.isGameOver, true);
  assert.deepEqual(winPlay.winnerJids, [HOST.jid]);
});

test('6b. UnoEngine: DM number play via cardIndex, Wild color required, turn DM & SHOW_HAND', () => {
  const engine = new UnoEngine();
  let state = engine.createInitialState({
    gameId: 'uno-2',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 99 },
  });
  state = engine.processAction(state, {
    type: 'JOIN',
    playerJid: P2.jid,
    payload: { playerName: P2.name },
  }).state;

  const started = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(started.success, true);
  assert.equal(started.directMessages?.length, 2);
  // U3: pemain giliran pertama (HOST) dapat DM "giliran kamu", P2 DM tangan biasa.
  const hostStartDm = (started.directMessages ?? []).find((dm) => dm.recipientJid === HOST.jid);
  const p2StartDm = (started.directMessages ?? []).find((dm) => dm.recipientJid === P2.jid);
  assert.match(hostStartDm?.text ?? '', /GILIRAN KAMU/);
  assert.match(hostStartDm?.text ?? '', /Kartu Atas:/);
  assert.doesNotMatch(p2StartDm?.text ?? '', /GILIRAN KAMU/);
  state = started.state;

  // Tangan terkontrol: HOST pegang R-9, WILD, G-2; warna aktif merah, atas R-5.
  state.activeColor = 'red';
  state.discardPile = [{ id: 'TOP-R5', color: 'red', value: '5', label: 'R-5' }];
  state.hands[HOST.jid] = [
    { id: 'C-R9', color: 'red', value: '9', label: 'R-9' },
    { id: 'C-W', color: 'wild', value: 'wild', label: 'WILD' },
    { id: 'C-G2', color: 'green', value: '2', label: 'G-2' },
  ];

  // U4: Wild tanpa warna ditolak (dulu diam-diam jadi merah).
  const wildNoColor = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardIndex: 1 },
  });
  assert.equal(wildNoColor.success, false);
  assert.match(wildNoColor.error ?? '', /butuh warna/);
  assert.equal(wildNoColor.state.activeColor, 'red');
  assert.equal(wildNoColor.state.hands[HOST.jid].length, 3);

  // U4: Wild + warna jalan.
  const wildRed = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardIndex: 1, chosenColor: 'red' },
  });
  assert.equal(wildRed.success, true);
  assert.equal(wildRed.state.activeColor, 'red');
  state = wildRed.state;
  // U3: giliran pindah ke P2 -> P2 dapat DM giliran.
  const p2TurnDm = (wildRed.directMessages ?? []).find((dm) => dm.recipientJid === P2.jid);
  assert.match(p2TurnDm?.text ?? '', /GILIRAN KAMU/);
  assert.match(p2TurnDm?.text ?? '', /Kartu Atas:/);

  // U1: cardIndex di luar jangkauan ditolak.
  const outOfRange = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: P2.jid,
    payload: { cardIndex: 99 },
  });
  assert.equal(outOfRange.success, false);
  assert.match(outOfRange.error ?? '', /tidak ditemukan/);

  // U3: SHOW_HAND — pemain dapat DM tangan; bukan pemain ditolak; di DM
  // broadcast kosong, di grup ada konfirmasi.
  const showHand = engine.processAction(state, {
    type: 'SHOW_HAND',
    playerJid: P2.jid,
    isDirectMessage: true,
  });
  assert.equal(showHand.success, true);
  assert.equal(showHand.directMessages?.[0]?.recipientJid, P2.jid);
  assert.match(showHand.directMessages?.[0]?.text ?? '', /KARTU UNO KAMU/);
  assert.equal(showHand.broadcastMessage, '');
  const showHandGroup = engine.processAction(state, {
    type: 'SHOW_HAND',
    playerJid: P2.jid,
  });
  assert.match(showHandGroup.broadcastMessage ?? '', /dikirim ulang ke DM/);
  const showHandStranger = engine.processAction(state, {
    type: 'SHOW_HAND',
    playerJid: '6281999999@s.whatsapp.net',
  });
  assert.equal(showHandStranger.success, false);
});

test('6c. UnoEngine: PASS_TURN & timeout send turn DM to the next player', () => {
  const engine = new UnoEngine();
  let state = engine.createInitialState({
    gameId: 'uno-3',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 7 },
  });
  state = engine.processAction(state, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;
  // HOST draw lalu pass -> P2 dapat DM giliran.
  state = engine.processAction(state, { type: 'DRAW_CARD', playerJid: HOST.jid }).state;
  const passed = engine.processAction(state, { type: 'PASS_TURN', playerJid: HOST.jid });
  assert.equal(passed.success, true);
  const p2Dm = (passed.directMessages ?? []).find((dm) => dm.recipientJid === P2.jid);
  assert.match(p2Dm?.text ?? '', /GILIRAN KAMU/);
  state = passed.state;
  // Timeout di giliran P2 -> HOST dapat DM giliran, P2 dapat DM tangan.
  const timedOut = engine.handleTurnTimeout(state);
  assert.equal(timedOut.success, true);
  const hostDm = (timedOut.directMessages ?? []).find((dm) => dm.recipientJid === HOST.jid);
  const p2HandDm = (timedOut.directMessages ?? []).find((dm) => dm.recipientJid === P2.jid);
  assert.match(hostDm?.text ?? '', /GILIRAN KAMU/);
  assert.doesNotMatch(p2HandDm?.text ?? '', /GILIRAN KAMU/);
});

test('6d. UnoEngine (U5): no unoCalled field; playing down to 1 card still announces UNO! automatically', () => {
  const engine = new UnoEngine();
  let state = engine.createInitialState({
    gameId: 'uno-4',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 11 },
  });
  state = engine.processAction(state, {
    type: 'JOIN',
    playerJid: P2.jid,
    payload: { playerName: P2.name },
  }).state;
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;
  // U5: the removed CALL_UNO bookkeeping leaves no trace on the state.
  assert.equal('unoCalled' in state, false);
  // Rig HOST's hand to 2 cards, first one matching the starter card's color.
  const top = state.discardPile[state.discardPile.length - 1];
  state.hands[HOST.jid] = [
    { id: 'X-1', color: top.color, value: '0', label: 'X-0' },
    { id: 'X-2', color: 'red', value: '9', label: 'R-9' },
  ];
  const played = engine.processAction(state, {
    type: 'PLAY_CARD',
    playerJid: HOST.jid,
    payload: { cardIndex: 0 },
  });
  assert.equal(played.success, true);
  assert.equal(played.state.hands[HOST.jid].length, 1);
  assert.match(played.broadcastMessage ?? '', /— \*UNO!\*/);
  assert.equal('unoCalled' in played.state, false);
});

test('7. CashAndGunsEngine: Secret DM Aiming, Stand/Duck Courage Phase, Click/Bang Wounds & Loot Split', () => {
  const engine = new CashAndGunsEngine();
  let state = engine.createInitialState({
    gameId: 'cg-1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 55, maxRounds: 1 },
  });
  state = engine.processAction(state, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  state = engine.processAction(state, { type: 'JOIN', playerJid: P3.jid, payload: { playerName: P3.name } }).state;

  const started = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  state = started.state;
  assert.equal(state.status, 'aiming');
  assert.equal(state.godfatherJid, HOST.jid);
  assert.match(started.broadcastMessage ?? '', /Godfather ronde ini: #1/);
  const pot = state.currentLootPot;
  assert.ok(pot >= 40_000);

  // Reject non-DM AIM
  const publicAim = engine.processAction(state, {
    type: 'AIM',
    playerJid: HOST.jid,
    isDirectMessage: false,
    payload: { targetJid: P2.jid, bullet: 'BANG' },
  });
  assert.equal(publicAim.success, false);

  // Secret DM Aims:
  // HOST aims BANG at P2
  // P2 aims CLICK at P3
  // P3 aims BANG at HOST
  state = engine.processAction(state, {
    type: 'AIM',
    playerJid: HOST.jid,
    isDirectMessage: true,
    payload: { targetJid: P2.jid, bullet: 'BANG' },
  }).state;
  state = engine.processAction(state, {
    type: 'AIM',
    playerJid: P2.jid,
    isDirectMessage: true,
    payload: { targetJid: P3.jid, bullet: 'CLICK' },
  }).state;
  const aimDone = engine.processAction(state, {
    type: 'AIM',
    playerJid: P3.jid,
    isDirectMessage: true,
    payload: { targetJid: HOST.jid, bullet: 'BANG' },
  });
  assert.equal(aimDone.success, true);
  assert.equal(aimDone.state.status, 'godfather');
  assert.equal(aimDone.state.godfatherJid, HOST.jid);
  assert.equal(aimDone.state.phaseTimeoutMs, 30_000);
  const godfatherDm = (aimDone.directMessages ?? []).find((dm) => dm.recipientJid === HOST.jid);
  assert.ok(godfatherDm, 'expected godfather DM');
  assert.match(godfatherDm.text, /HAK ISTIMEWA GODFATHER/);
  assert.match(godfatherDm.text, /arahkan 2 ke 4/);
  assert.doesNotMatch(godfatherDm.text, /CLICK|BANG/);
  // Godfather (HOST) melewatkan Hak Istimewa -> fase Nyali.
  const skipped = engine.processAction(aimDone.state, {
    type: 'GODFATHER_SKIP',
    playerJid: HOST.jid,
  });
  assert.equal(skipped.success, true);
  assert.equal(skipped.state.status, 'courage');
  state = skipped.state;

  // Courage decisions:
  // HOST stands, P2 ducks (dodges HOST's BANG!), P3 stands (shoots HOST with BANG!)
  state = engine.processAction(state, {
    type: 'COURAGE',
    playerJid: HOST.jid,
    payload: { decision: 'STAND' },
  }).state;
  state = engine.processAction(state, {
    type: 'COURAGE',
    playerJid: P2.jid,
    payload: { decision: 'DUCK' },
  }).state;
  const resolved = engine.processAction(state, {
    type: 'COURAGE',
    playerJid: P3.jid,
    payload: { decision: 'STAND' },
  });

  assert.equal(resolved.success, true);
  assert.equal(resolved.isGameOver, true); // maxRounds = 1
  const hostAfter = resolved.state.players.find((p) => p.jid === HOST.jid);
  const p2After = resolved.state.players.find((p) => p.jid === P2.jid);
  const p3After = resolved.state.players.find((p) => p.jid === P3.jid);

  assert.equal(hostAfter.wounds, 1); // Shot by P3
  assert.equal(p2After.wounds, 0); // Ducked!
  assert.equal(p2After.score, 0); // Ducked players get no loot
  // Godfather (HOST) berdiri -> potongan 10% + bagian rata; P3 hanya bagian rata.
  const cut = Math.floor(pot * 0.1);
  const share = Math.floor((pot - cut) / 2);
  assert.equal(hostAfter.score, share + cut);
  assert.equal(p3After.score, share);
  assert.match(resolved.broadcastMessage ?? '', /potongan/);
});

test('Godfather: rotasi bergiliran tiap ronde, lewati yang gugur, wrap-around', () => {
  const engine = new CashAndGunsEngine();
  const P4 = { jid: '6281110004@s.whatsapp.net', name: 'Dewi', joinedAt: 1_700_000_003_000 };
  let state = engine.createInitialState({
    gameId: 'cg-gf-rot',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 7, maxRounds: 5 },
  });
  for (const p of [P2, P3, P4]) {
    state = engine.processAction(state, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } }).state;
  }
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;
  assert.equal(state.godfatherJid, HOST.jid);

  const aimAllClick = (s: CashGunsState, targets: Record<string, string>): CashGunsState => {
    let cur = s;
    for (const shooter of cur.players.filter((p) => !p.isEliminated)) {
      const out = engine.processAction(cur, {
        type: 'AIM',
        playerJid: shooter.jid,
        isDirectMessage: true,
        payload: { targetJid: targets[shooter.jid], bullet: 'CLICK' },
      });
      assert.equal(out.success, true, out.error);
      cur = out.state;
    }
    return cur;
  };
  const courageAllStand = (s: CashGunsState): CashGunsState => {
    let cur = s;
    for (const p of cur.players.filter((pl) => !pl.isEliminated)) {
      const out = engine.processAction(cur, { type: 'COURAGE', playerJid: p.jid, payload: { decision: 'STAND' } });
      assert.equal(out.success, true, out.error);
      cur = out.state;
    }
    return cur;
  };
  const skipGodfather = (s: CashGunsState): CashGunsState => {
    if (s.status !== 'godfather') return s;
    const out = engine.processAction(s, { type: 'GODFATHER_SKIP', playerJid: s.godfatherJid });
    assert.equal(out.success, true, out.error);
    return out.state;
  };

  // Ronde 1: Godfather HOST -> Ronde 2: P2.
  state = skipGodfather(
    aimAllClick(state, { [HOST.jid]: P2.jid, [P2.jid]: P3.jid, [P3.jid]: P4.jid, [P4.jid]: HOST.jid }),
  );
  assert.equal(state.status, 'courage');
  state = courageAllStand(state);
  assert.equal(state.round, 2);
  assert.equal(state.godfatherJid, P2.jid);

  // Ronde 2: Godfather P2 -> Ronde 3: P3.
  state = skipGodfather(
    aimAllClick(state, { [HOST.jid]: P2.jid, [P2.jid]: P3.jid, [P3.jid]: P4.jid, [P4.jid]: HOST.jid }),
  );
  state = courageAllStand(state);
  assert.equal(state.round, 3);
  assert.equal(state.godfatherJid, P3.jid);

  // Ronde 3: P2 ditembak 3x BANG oleh HOST, P3, P4 -> gugur. Ronde 4: Godfather P4 (P2 dilewati).
  {
    let cur = state;
    const aims: Array<[string, string, 'CLICK' | 'BANG']> = [
      [HOST.jid, P2.jid, 'BANG'],
      [P2.jid, P3.jid, 'CLICK'],
      [P3.jid, P2.jid, 'BANG'],
      [P4.jid, P2.jid, 'BANG'],
    ];
    for (const [shooter, target, bullet] of aims) {
      const out = engine.processAction(cur, {
        type: 'AIM',
        playerJid: shooter,
        isDirectMessage: true,
        payload: { targetJid: target, bullet },
      });
      assert.equal(out.success, true, out.error);
      cur = out.state;
    }
    assert.equal(cur.status, 'godfather');
    assert.equal(cur.godfatherJid, P3.jid);
    cur = skipGodfather(cur);
    cur = courageAllStand(cur);
    assert.equal(cur.players.find((p) => p.jid === P2.jid)?.isEliminated, true);
    assert.equal(cur.round, 4);
    assert.equal(cur.godfatherJid, P4.jid);
    state = cur;
  }

  // Ronde 4: semua CLICK + STAND -> Ronde 5: Godfather wrap-around ke HOST.
  state = skipGodfather(
    aimAllClick(state, { [HOST.jid]: P3.jid, [P3.jid]: P4.jid, [P4.jid]: HOST.jid }),
  );
  state = courageAllStand(state);
  assert.equal(state.round, 5);
  assert.equal(state.godfatherJid, HOST.jid);
});

test('Godfather: redirect memindahkan bidikan (peluru tetap), validasi ketat, 1x per ronde', () => {
  const engine = new CashAndGunsEngine();
  let state = engine.createInitialState({
    gameId: 'cg-gf-redir',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 11, maxRounds: 1 },
  });
  for (const p of [P2, P3]) {
    state = engine.processAction(state, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } }).state;
  }
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;
  // HOST -> P2 (BANG), P2 -> P3 (CLICK), P3 -> HOST (CLICK).
  state = engine.processAction(state, { type: 'AIM', playerJid: HOST.jid, isDirectMessage: true, payload: { targetJid: P2.jid, bullet: 'BANG' } }).state;
  state = engine.processAction(state, { type: 'AIM', playerJid: P2.jid, isDirectMessage: true, payload: { targetJid: P3.jid, bullet: 'CLICK' } }).state;
  const aimed = engine.processAction(state, { type: 'AIM', playerJid: P3.jid, isDirectMessage: true, payload: { targetJid: HOST.jid, bullet: 'CLICK' } });
  assert.equal(aimed.state.status, 'godfather');
  state = aimed.state;

  // Bukan Godfather tidak bisa memakai Hak Istimewa.
  assert.equal(
    engine.processAction(state, { type: 'GODFATHER_REDIRECT', playerJid: P2.jid, payload: { shooterJid: P2.jid, newTargetJid: HOST.jid } }).success,
    false,
  );
  // Target sama dengan bidikan saat ini ditolak.
  assert.equal(
    engine.processAction(state, { type: 'GODFATHER_REDIRECT', playerJid: HOST.jid, payload: { shooterJid: P2.jid, newTargetJid: P3.jid } }).success,
    false,
  );
  // Bidik diri sendiri ditolak.
  assert.equal(
    engine.processAction(state, { type: 'GODFATHER_REDIRECT', playerJid: HOST.jid, payload: { shooterJid: P2.jid, newTargetJid: P2.jid } }).success,
    false,
  );
  // Target gugur ditolak.
  const withDead = structuredClone(state);
  withDead.players[2].isEliminated = true;
  assert.equal(
    engine.processAction(withDead, { type: 'GODFATHER_REDIRECT', playerJid: HOST.jid, payload: { shooterJid: P2.jid, newTargetJid: P3.jid } }).success,
    false,
  );
  // Penembak yang belum membidik ditolak.
  const noAim = structuredClone(state);
  delete noAim.pendingAims[P2.jid];
  assert.equal(
    engine.processAction(noAim, { type: 'GODFATHER_REDIRECT', playerJid: HOST.jid, payload: { shooterJid: P2.jid, newTargetJid: HOST.jid } }).success,
    false,
  );
  // Flag 1x per ronde: bila sudah dipakai, redirect berikutnya ditolak meski fase masih godfather.
  const usedUp = structuredClone(state);
  usedUp.godfatherRedirectUsed = true;
  const second = engine.processAction(usedUp, { type: 'GODFATHER_REDIRECT', playerJid: HOST.jid, payload: { shooterJid: P2.jid, newTargetJid: HOST.jid } });
  assert.equal(second.success, false);
  assert.match(second.error ?? '', /sudah dipakai/);

  // Happy path: P2 dialihkan dari P3 ke HOST; peluru CLICK tetap.
  const redirected = engine.processAction(state, {
    type: 'GODFATHER_REDIRECT',
    playerJid: HOST.jid,
    payload: { shooterJid: P2.jid, newTargetJid: HOST.jid },
  });
  assert.equal(redirected.success, true, redirected.error);
  assert.equal(redirected.state.status, 'courage');
  assert.equal(redirected.state.pendingAims[P2.jid]?.targetJid, HOST.jid);
  assert.equal(redirected.state.pendingAims[P2.jid]?.bullet, 'CLICK');
  assert.equal(redirected.state.godfatherRedirectUsed, true);
  assert.match(redirected.broadcastMessage ?? '', /Godfather memerintahkan #2 Budi mengalihkan bidikannya ke #1 HostAndi/);
  assert.doesNotMatch(redirected.broadcastMessage ?? '', /CLICK|BANG/);
});

test('Godfather: skip lanjut ke Nyali; timeout fase Godfather auto-skip', () => {
  const engine = new CashAndGunsEngine();
  const start3 = (): CashGunsState => {
    let s = engine.createInitialState({
      gameId: 'cg-gf-skip',
      groupJid: GROUP_JID,
      host: HOST,
      customConfig: { seed: 13, maxRounds: 2 },
    });
    for (const p of [P2, P3]) {
      s = engine.processAction(s, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } }).state;
    }
    s = engine.processAction(s, { type: 'START', playerJid: HOST.jid }).state;
    s = engine.processAction(s, { type: 'AIM', playerJid: HOST.jid, isDirectMessage: true, payload: { targetJid: P2.jid, bullet: 'CLICK' } }).state;
    s = engine.processAction(s, { type: 'AIM', playerJid: P2.jid, isDirectMessage: true, payload: { targetJid: P3.jid, bullet: 'CLICK' } }).state;
    const aimed = engine.processAction(s, { type: 'AIM', playerJid: P3.jid, isDirectMessage: true, payload: { targetJid: HOST.jid, bullet: 'CLICK' } });
    assert.equal(aimed.state.status, 'godfather');
    return aimed.state;
  };
  // Skip oleh bukan Godfather ditolak; skip oleh Godfather lanjut ke Nyali.
  let s = start3();
  assert.equal(engine.processAction(s, { type: 'GODFATHER_SKIP', playerJid: P2.jid }).success, false);
  const skipped = engine.processAction(s, { type: 'GODFATHER_SKIP', playerJid: HOST.jid });
  assert.equal(skipped.success, true);
  assert.equal(skipped.state.status, 'courage');
  assert.match(skipped.broadcastMessage ?? '', /melewatkan Hak Istimewa/);
  assert.equal(skipped.state.phaseTimeoutMs, undefined);
  // Timeout fase Godfather = auto-skip ke Nyali.
  s = start3();
  const timedOut = engine.handleTurnTimeout(s);
  assert.equal(timedOut.success, true);
  assert.equal(timedOut.state.status, 'courage');
  assert.match(timedOut.broadcastMessage ?? '', /Waktu Hak Istimewa habis/);
});

test('Godfather: potongan 10% bila berdiri; tanpa potongan bila tiarap; 2 pemain lewati fase', () => {
  const engine = new CashAndGunsEngine();
  const playRound = (godfatherDecision: 'STAND' | 'DUCK'): { state: CashGunsState; pot: number; broadcast: string } => {
    let s = engine.createInitialState({
      gameId: `cg-gf-cut-${godfatherDecision}`,
      groupJid: GROUP_JID,
      host: HOST,
      customConfig: { seed: 21, maxRounds: 1 },
    });
    for (const p of [P2, P3]) {
      s = engine.processAction(s, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } }).state;
    }
    s = engine.processAction(s, { type: 'START', playerJid: HOST.jid }).state;
    const pot = s.currentLootPot;
    s = engine.processAction(s, { type: 'AIM', playerJid: HOST.jid, isDirectMessage: true, payload: { targetJid: P2.jid, bullet: 'CLICK' } }).state;
    s = engine.processAction(s, { type: 'AIM', playerJid: P2.jid, isDirectMessage: true, payload: { targetJid: P3.jid, bullet: 'CLICK' } }).state;
    const aimed = engine.processAction(s, { type: 'AIM', playerJid: P3.jid, isDirectMessage: true, payload: { targetJid: HOST.jid, bullet: 'CLICK' } });
    assert.equal(aimed.state.status, 'godfather');
    s = engine.processAction(aimed.state, { type: 'GODFATHER_SKIP', playerJid: HOST.jid }).state;
    s = engine.processAction(s, { type: 'COURAGE', playerJid: HOST.jid, payload: { decision: godfatherDecision } }).state;
    s = engine.processAction(s, { type: 'COURAGE', playerJid: P2.jid, payload: { decision: 'STAND' } }).state;
    const resolved = engine.processAction(s, { type: 'COURAGE', playerJid: P3.jid, payload: { decision: 'STAND' } });
    assert.equal(resolved.isGameOver, true);
    return { state: resolved.state, pot, broadcast: resolved.broadcastMessage ?? '' };
  };

  const standing = playRound('STAND');
  const cut = Math.floor(standing.pot * 0.1);
  const share = Math.floor((standing.pot - cut) / 3);
  assert.equal(standing.state.players.find((p) => p.jid === HOST.jid)?.score, share + cut);
  assert.equal(standing.state.players.find((p) => p.jid === P2.jid)?.score, share);
  assert.equal(standing.state.players.find((p) => p.jid === P3.jid)?.score, share);
  assert.match(standing.broadcast, /potongan/);
  assert.match(standing.broadcast, /10%/);

  const ducked = playRound('DUCK');
  const shareDucked = Math.floor(ducked.pot / 2);
  assert.equal(ducked.state.players.find((p) => p.jid === HOST.jid)?.score, 0);
  assert.equal(ducked.state.players.find((p) => p.jid === P2.jid)?.score, shareDucked);
  assert.equal(ducked.state.players.find((p) => p.jid === P3.jid)?.score, shareDucked);
  assert.doesNotMatch(ducked.broadcast, /potongan/);

  // 2 pemain: fase Godfather dilewati, langsung Nyali + DM penjelasan.
  let s2 = engine.createInitialState({
    gameId: 'cg-gf-2p',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { seed: 21, maxRounds: 1 },
  });
  s2 = engine.processAction(s2, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  s2 = engine.processAction(s2, { type: 'START', playerJid: HOST.jid }).state;
  s2 = engine.processAction(s2, { type: 'AIM', playerJid: HOST.jid, isDirectMessage: true, payload: { targetJid: P2.jid, bullet: 'CLICK' } }).state;
  const done2 = engine.processAction(s2, { type: 'AIM', playerJid: P2.jid, isDirectMessage: true, payload: { targetJid: HOST.jid, bullet: 'CLICK' } });
  assert.equal(done2.state.status, 'courage');
  const gfDm = (done2.directMessages ?? []).find((dm) => dm.recipientJid === HOST.jid);
  assert.ok(gfDm);
  assert.match(gfDm.text, /Hanya 2 gangster tersisa/);
});

test('9. LudoEngine: Exit Base on 6, Capture Opponent Token & Reach Finish', () => {
  const engine = new LudoEngine();
  let state = engine.createInitialState({
    gameId: 'ludo-1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { tokensPerPlayer: 2, seed: 33 },
  });
  state = engine.processAction(state, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;

  // Rolling 4 while all tokens are in BASE (-1) cannot move -> turn passes to P2
  const noExit = engine.processAction(state, {
    type: 'ROLL',
    playerJid: HOST.jid,
    payload: { forcedDice: 4 },
  });
  assert.equal(noExit.success, true);
  assert.equal(noExit.state.tokens[HOST.jid][0].step, -1);
  assert.equal(noExit.state.currentTurnIndex, 1);
  state = noExit.state;

  // P2 rolls 6 -> exits base to step 0 (Global square 13 for GREEN) and gets bonus turn!
  const p2Exit = engine.processAction(state, {
    type: 'ROLL',
    playerJid: P2.jid,
    payload: { forcedDice: 6 },
  });
  assert.equal(p2Exit.success, true);
  assert.equal(p2Exit.state.tokens[P2.jid][0].step, 0);
  assert.equal(p2Exit.state.currentTurnIndex, 1); // Bonus turn on 6!
  state = p2Exit.state;

  // P2 rolls 2 -> advances token 0 to step 2 (Global square 15, non-safe)
  state = engine.processAction(state, {
    type: 'ROLL',
    playerJid: P2.jid,
    payload: { forcedDice: 2, tokenIndex: 0 },
  }).state;
  assert.equal(state.tokens[P2.jid][0].step, 2);
  assert.equal(state.currentTurnIndex, 0); // Back to HOST (RED)

  // Place HOST token 0 at step 11 (Global 11) and roll 4 -> lands on step 15 (Global 15) -> Captures P2 token 0!
  state.tokens[HOST.jid][0].step = 11;
  const captureRes = engine.processAction(state, {
    type: 'ROLL',
    playerJid: HOST.jid,
    payload: { forcedDice: 4, tokenIndex: 0 },
  });
  assert.equal(captureRes.success, true);
  assert.equal(captureRes.state.tokens[HOST.jid][0].step, 15);
  assert.equal(captureRes.state.tokens[P2.jid][0].step, -1); // Captured back to BASE!
  assert.equal(captureRes.state.currentTurnIndex, 0); // Bonus roll for capture!
  state = captureRes.state;

  // Put both HOST tokens near finish (56 and 54) and roll 2 -> Wins game!
  state.tokens[HOST.jid][0].step = LUDO_FINISH_STEP;
  state.tokens[HOST.jid][1].step = 54;
  const winRes = engine.processAction(state, {
    type: 'ROLL',
    playerJid: HOST.jid,
    payload: { forcedDice: 2, tokenIndex: 1 },
  });
  assert.equal(winRes.success, true);
  assert.equal(winRes.isGameOver, true);
  assert.deepEqual(winRes.winnerJids, [HOST.jid]);
});

test('11. Full-Stack Integration: ArcadeService, DM-to-Group Router, Satori PNG Renderer & Plugin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-arcade-svc-'));
  try {
    const dbPath = join(dir, 'allybot-arcade.sqlite');
    const service = new ArcadeService({ dbPath, enableAutoTimers: false });

    // 1. Start LMS Quiz in group
    const startOut = await service.startGame({
      groupJid: GROUP_JID,
      gameType: 'lms_quiz',
      hostJid: HOST.jid,
      hostName: HOST.name,
      renderPng: true,
    });
    assert.ok(startOut.handled);
    assert.ok(service.getActiveSession(GROUP_JID));
    assert.ok(startOut.boardPng);

    // P2 joins
    const joinOut = await service.dispatchAction({
      groupJid: GROUP_JID,
      action: {
        type: 'JOIN',
        playerJid: P2.jid,
        payload: { playerName: P2.name },
      },
      renderPng: true,
    });
    assert.ok(joinOut.result?.success);

    // Host starts question
    const roundOut = await service.dispatchAction({
      groupJid: GROUP_JID,
      action: {
        type: 'START',
        playerJid: HOST.jid,
      },
      renderPng: true,
    });
    assert.ok(roundOut.result?.success);

    const activeSession = service.getActiveSession(GROUP_JID);
    assert.ok(activeSession);
    assert.equal(activeSession.state.status, 'question_open');
    const correctAns = activeSession.state.currentQuestion.correctOption;
    const wrongAns = correctAns === 'A' ? 'B' : 'A';

    // Verify anti-collision guard detects secret DM answer
    assert.equal(
      isArcadeMoveOrDm(service, {
        remoteJid: HOST.jid,
        senderJid: HOST.jid,
        text: correctAns,
        isDirectMessage: true,
      }),
      true,
    );

    // 2. Players send secret answers via DM
    const hostDm = await service.dispatchDirectMessageAction({
      senderJid: HOST.jid,
      text: correctAns,
      renderPng: true,
    });
    assert.ok(hostDm.handled);

    const p2Dm = await service.dispatchDirectMessageAction({
      senderJid: P2.jid,
      text: wrongAns,
      renderPng: true,
    });
    assert.ok(p2Dm.handled);

    // Game should be finished, HOST won, and leaderboard updated in SQLite!
    assert.equal(service.getActiveSession(GROUP_JID), undefined);
    const lb = service.getLeaderboard(10);
    assert.equal(lb.length, 2);
    assert.equal(lb[0].userJid, HOST.jid);
    assert.equal(lb[0].totalWins, 1);

    service.shutdown();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('12. W2 Hardening: auth guards, Blackjack bet NaN/Infinity, LMS empty questions, Cash&Guns courage/timeout', () => {
  // 1. Blackjack: START host-only + NaN/Infinity bet guards
  const bj = new BlackjackEngine();
  const bjLobby = bj.createInitialState({
    gameId: 'BJ-W2',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: Number.NaN,
    customConfig: { autoStart: false },
  });
  assert.equal(bjLobby.baseWager, 100);
  assert.equal(
    bj.processAction(bjLobby, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name, bet: Number.POSITIVE_INFINITY } }).success,
    false,
  );
  const bjJoined = bj.processAction(bjLobby, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name, bet: 5_000_000 } });
  assert.equal(bjJoined.success, true);
  assert.equal(bjJoined.state.seats[1].bet, 1_000_000);
  const bjBadStart = bj.processAction(bjJoined.state, { type: 'START', playerJid: P2.jid });
  assert.equal(bjBadStart.success, false);

  // 2. LMS Quiz: empty custom questions fallback + START/EVALUATE host-only
  const lms = new LmsQuizEngine();
  const lmsState0 = lms.createInitialState({
    gameId: 'LMS-W2',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { questions: [] },
  });
  assert.ok(lmsState0.questionDeck.length > 0);
  const lmsJoin = lms.processAction(lmsState0, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } });
  assert.equal(lms.processAction(lmsJoin.state, { type: 'START', playerJid: P2.jid }).success, false);
  const lmsStarted = lms.processAction(lmsJoin.state, { type: 'START', playerJid: HOST.jid });
  assert.equal(lmsStarted.success, true);
  assert.equal(lms.processAction(lmsStarted.state, { type: 'EVALUATE', playerJid: P2.jid }).success, false);

  // 3. Wordle: bystander GIVE_UP rejected; host or guesser allowed
  const wordle = new WordleEngine();
  const wState = wordle.createInitialState({
    gameId: 'W-W2',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { targetWord: 'MERAH' },
  });
  assert.equal(wordle.processAction(wState, { type: 'GIVE_UP', playerJid: P2.jid }).success, false);
  const wJoinedNoGuess = wordle.processAction(wState, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } });
  assert.equal(wordle.processAction(wJoinedNoGuess.state, { type: 'GIVE_UP', playerJid: P2.jid }).success, false);
  const wGuessed = wordle.processAction(wJoinedNoGuess.state, { type: 'GUESS', playerJid: P2.jid, payload: { word: 'CRANE' } });
  assert.equal(wordle.processAction(wGuessed.state, { type: 'GIVE_UP', playerJid: P2.jid }).success, true);

  // 4. Cash & Guns: START host-only, timeout includes aimLines, COURAGE rejects invalid & duplicate, skips eliminated target
  const cng = new CashAndGunsEngine();
  const c0 = cng.createInitialState({ gameId: 'CNG-W2', groupJid: GROUP_JID, host: HOST });
  const c1 = cng.processAction(c0, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  const c2 = cng.processAction(c1, { type: 'JOIN', playerJid: P3.jid, payload: { playerName: P3.name } }).state;
  assert.equal(cng.processAction(c2, { type: 'START', playerJid: P2.jid }).success, false);
  const cStarted = cng.processAction(c2, { type: 'START', playerJid: HOST.jid });
  assert.equal(cStarted.success, true);

  const timeoutRes = cng.handleTurnTimeout(cStarted.state);
  assert.equal(timeoutRes.success, true);
  assert.equal(timeoutRes.state.status, 'godfather');
  assert.match(timeoutRes.broadcastMessage ?? '', /menodong/);
  assert.ok(
    (timeoutRes.directMessages ?? []).some(
      (dm) => dm.recipientJid === HOST.jid && /HAK ISTIMEWA GODFATHER/.test(dm.text),
    ),
    'expected godfather DM on aim timeout',
  );
  // Timeout fase Godfather = auto-skip -> fase Nyali.
  const godfatherTimeout = cng.handleTurnTimeout(timeoutRes.state);
  assert.equal(godfatherTimeout.success, true);
  assert.equal(godfatherTimeout.state.status, 'courage');
  assert.match(godfatherTimeout.broadcastMessage ?? '', /Waktu Hak Istimewa habis/);

  // Reject invalid courage string and prevent overwrite after choosing
  assert.equal(
    cng.processAction(godfatherTimeout.state, { type: 'COURAGE', playerJid: HOST.jid, payload: { decision: 'INVALID' as any } }).success,
    false,
  );
  const hostStand = cng.processAction(godfatherTimeout.state, { type: 'COURAGE', playerJid: HOST.jid, payload: { decision: 'STAND' } });
  assert.equal(hostStand.success, true);
  assert.equal(
    cng.processAction(hostStand.state, { type: 'COURAGE', playerJid: HOST.jid, payload: { decision: 'DUCK' } }).success,
    false,
  );

  // Eliminated target does not receive extra wounds during shootout resolution
  const injured = structuredClone(hostStand.state);
  injured.players[1].isEliminated = true;
  injured.players[1].wounds = 3;
  injured.pendingAims[HOST.jid] = { shooterJid: HOST.jid, targetJid: P2.jid, bullet: 'BANG' };
  injured.courageDecisions[P2.jid] = 'STAND';
  const afterP3 = cng.processAction(injured, { type: 'COURAGE', playerJid: P3.jid, payload: { decision: 'STAND' } });
  assert.equal(afterP3.success, true);
  assert.equal(afterP3.state.players[1].wounds, 3);
});

test('13. W3 Polish: KBBI 5-letter dictionary hygiene, LMS Skia renderer & dynamic DM prefixes', async () => {
  const retiredBadWords = ['APELU', 'AWANI', 'DOKOK', 'DUREN', 'ENJIN', 'LANCI', 'LORIK', 'MISKI', 'PEDUL', 'PINDA', 'PUNCA', 'REMAJ', 'RINGA', 'SAMBU', 'SAMPA', 'SANGA', 'SENJU', 'SEPUP', 'TAMUR', 'TANGI', 'TEPIK', 'TERAN', 'TERNA', 'TINDA', 'TINGI', 'TRUKO', 'UKRAN'];
  for (const bad of retiredBadWords) {
    assert.equal(KBBI_5_LETTER_WORDS.includes(bad), false, `retired word still present: ${bad}`);
  }
  assert.equal(new Set(KBBI_5_LETTER_WORDS).size, KBBI_5_LETTER_WORDS.length, 'KBBI word list has duplicates');

  const { renderArcadeGameStatePng } = await import('../src/services/arcade/arcade-renderer.js');
  const lms = new LmsQuizEngine();
  const s0 = lms.createInitialState({ gameId: 'LMS-R', groupJid: GROUP_JID, host: HOST });
  const png = await renderArcadeGameStatePng('lms_quiz', s0);
  assert.ok(png.byteLength > 1000);
});
