import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  BlackjackEngine,
  buildStandardDeck52,
  evaluateBlackjackHand,
} from '../src/services/arcade/index.js';
import { renderBlackjackSkiaPng } from '../src/services/arcade/arcade-renderer.js';
import type { BlackjackAction, PlayingCard } from '../src/services/arcade/index.js';

// Regresi Blackjack vs Blackjack sungguhan (audit 2026-12-07).
// Simbol baru (buildBlackjackShoe, formatBlackjackHandTotal, ...) di-import
// dinamis supaya tiap tes gagal sendiri-sendiri di kode lama (kontrol negatif:
// file ini harus GAGAL di main @ 51dd6e2 dan LOLOS setelah perbaikan).
// Hanya simbol yang sudah ada di kode lama yang di-import statis.

const HOST = { jid: '6281110001@s.whatsapp.net', name: 'HostAndi', joinedAt: 1_700_000_000_000 };
const P2 = { jid: '6281110002@s.whatsapp.net', name: 'Budi', joinedAt: 1_700_000_001_000 };
const GROUP_JID = '120363000888@g.us';

const c = (rank: PlayingCard['rank'], suit: PlayingCard['suit']): PlayingCard => ({
  rank,
  suit,
  code: `${rank}${suit}`,
});

/** Shoe kustom: kartu-kartu awal sesuai urutan deal, sisanya deck standar. */
const shoe = (...cards: PlayingCard[]): PlayingCard[] => [...cards, ...buildStandardDeck52()];

function openLobby(
  engine: BlackjackEngine,
  gameId: string,
  shoeCards: PlayingCard[],
  wagerAmount = 100,
) {
  return engine.createInitialState({
    gameId,
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount,
    customConfig: { autoStart: false, shoe: shoeCards },
  });
}

test('Blackjack: dealer natural di-peek saat deal — tangan langsung selesai', () => {
  const engine = new BlackjackEngine();
  // Urutan deal: P1, P2, dealer-atas, P1, P2, dealer-hole.
  // P1: A+K = blackjack. P2: 9+7 = 16. Dealer: 10+A = natural.
  let state = openLobby(
    engine,
    'bj-peek',
    shoe(c('A', '♠'), c('9', '♥'), c('10', '♣'), c('K', '♠'), c('7', '♦'), c('A', '♦')),
  );
  state = engine.processAction(state, {
    type: 'JOIN',
    playerJid: P2.jid,
    payload: { playerName: P2.name },
  }).state;
  const dealt = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(dealt.success, true);
  assert.equal(dealt.state.status, 'finished', 'dealer natural harus langsung menyelesaikan tangan');
  assert.equal(dealt.state.dealerHoleRevealed, true);
  assert.equal(dealt.state.dealerCards.length, 2);
  assert.equal(dealt.state.seats[0].outcome, 'push', 'blackjack vs dealer natural = push');
  assert.equal(dealt.state.seats[0].netDelta, 0);
  assert.equal(dealt.state.seats[0].totalPayout, 100);
  assert.equal(dealt.state.seats[1].outcome, 'lose');
  assert.equal(dealt.state.seats[1].netDelta, -100);
  assert.match(dealt.broadcastMessage ?? '', /PUSH/);
  assert.match(dealt.broadcastMessage ?? '', /KALAH/);
});

test('Blackjack: pemain tidak bisa double melawan dealer natural (tangan sudah selesai)', () => {
  const engine = new BlackjackEngine();
  let state = openLobby(
    engine,
    'bj-peek-dbl',
    shoe(c('5', '♠'), c('10', '♣'), c('6', '♥'), c('A', '♦')),
  );
  const dealt = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(dealt.state.status, 'finished', 'dealer 10+A = natural, tangan selesai saat deal');
  // Di kode lama tangan masih jalan dan DOUBLE ini LOLOS lalu kalah 2x taruhan.
  const dbl = engine.processAction(dealt.state, { type: 'DOUBLE', playerJid: HOST.jid });
  assert.equal(dbl.success, false);
  assert.equal(dealt.state.seats[0].netDelta, -100, 'kalah taruhan awal saja, bukan 2x');
  assert.equal(dealt.state.seats[0].bet, 100);
});

test('Blackjack: shoe 2 dek (104 kartu), bukan 1 dek yang dikocok ulang di tengah tangan', async () => {
  const { buildBlackjackShoe } = await import('../src/services/arcade/blackjack.js');
  const fresh = buildBlackjackShoe();
  assert.equal(fresh.length, 104);
  for (const code of new Set(fresh.map((card: PlayingCard) => card.code))) {
    assert.equal(
      fresh.filter((card: PlayingCard) => card.code === code).length,
      2,
      `setiap kartu muncul tepat 2x (2 dek): ${code}`,
    );
  }

  const engine = new BlackjackEngine();
  const state = engine.createInitialState({ gameId: 'bj-shoe2', groupJid: GROUP_JID, host: HOST });
  const inPlay = [...state.dealerCards, ...state.seats.flatMap((s) => s.cards)];
  assert.equal(state.shoe.length + inPlay.length, 104);
  assert.equal(state.shoe.length, 100, '1 pemain: 4 kartu keluar dari 104');
  const all = [...state.shoe, ...inPlay];
  for (const code of new Set(all.map((card: PlayingCard) => card.code))) {
    assert.ok(
      all.filter((card: PlayingCard) => card.code === code).length <= 2,
      `tidak ada kartu muncul >2x: ${code}`,
    );
  }
});

test('Blackjack: dealer tidak menarik kartu bila semua pemain sudah blackjack', () => {
  const engine = new BlackjackEngine();
  // P1: A+K = blackjack. Dealer: 10+6 = 16 — di kode lama dealer menarik kartu.
  const state = engine.createInitialState({
    gameId: 'bj-allbj',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 100,
    customConfig: { shoe: shoe(c('A', '♠'), c('10', '♣'), c('K', '♠'), c('6', '♦')) },
  });
  assert.equal(state.status, 'finished');
  assert.equal(state.dealerCards.length, 2, 'dealer tidak perlu bermain: semua sudah blackjack');
  assert.equal(state.seats[0].outcome, 'blackjack_3_2');
  assert.equal(state.seats[0].netDelta, 150);
});

test('Blackjack: taruhan ganjil dibayar 3:2 dibulatkan ke terdekat (101 -> +152)', () => {
  const engine = new BlackjackEngine();
  const state = engine.createInitialState({
    gameId: 'bj-odd-bet',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 101,
    customConfig: { shoe: shoe(c('A', '♠'), c('9', '♣'), c('K', '♠'), c('8', '♦')) },
  });
  assert.equal(state.status, 'finished');
  assert.equal(state.seats[0].outcome, 'blackjack_3_2');
  assert.equal(state.seats[0].netDelta, 152, '101 x 1.5 = 151.5 -> 152, bukan floor 151');
  assert.equal(state.seats[0].totalPayout, 253);
});

test('Blackjack: dealer stand di soft 17 (A+6) tanpa menarik kartu', () => {
  const engine = new BlackjackEngine();
  // P1: 9+8 = 17. Dealer: A+6 = soft 17 -> stand (S17, sesuai tulisan felt).
  let state = openLobby(
    engine,
    'bj-s17',
    shoe(c('9', '♠'), c('A', '♣'), c('8', '♥'), c('6', '♦')),
  );
  const dealt = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(dealt.state.status, 'player_turns');
  const stood = engine.processAction(dealt.state, { type: 'STAND', playerJid: HOST.jid });
  assert.equal(stood.state.status, 'finished');
  assert.equal(stood.state.dealerCards.length, 2, 'dealer stand di soft 17');
  assert.equal(evaluateBlackjackHand(stood.state.dealerCards).total, 17);
  assert.equal(stood.state.seats[0].outcome, 'push');
});

test('Blackjack: ringkasan meja menunjukkan total soft dan nilai kartu atas dealer', () => {
  const engine = new BlackjackEngine();
  // P1: A+6 = soft 17. Dealer: 9+8 = 17 (hole tertutup).
  const state = openLobby(
    engine,
    'bj-summary',
    shoe(c('A', '♠'), c('9', '♣'), c('6', '♥'), c('8', '♦')),
  );
  const dealt = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(dealt.state.status, 'player_turns');
  const msg = dealt.broadcastMessage ?? '';
  assert.match(msg, /17 \(Soft\)/, 'total soft harus tertulis, bukan sekadar 17');
  assert.match(msg, /kartu atas 9/, 'nilai kartu atas dealer harus terlihat');
  assert.match(msg, /\[🂠\]/, 'hole card tetap tertutup');
  assert.match(msg, /Giliran .*17 \(Soft\) vs dealer 9/);
  assert.doesNotMatch(msg, /\[Poin:/, 'taruhan bukan "poin"');
});

test('Blackjack: label hasil akhir manusiawi, bukan nama enum mentah', () => {
  const engine = new BlackjackEngine();
  // P1: 5+6 = 11 -> double, dapat 9 = 20. Dealer 10+6 = 16 -> hit 2 = 18. Menang 2x.
  const game = engine.createInitialState({
    gameId: 'bj-label',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 100,
    customConfig: {
      shoe: shoe(
        c('5', '♠'),
        c('10', '♣'),
        c('6', '♥'),
        c('6', '♦'),
        c('9', '♠'),
        c('2', '♣'),
      ),
    },
  });
  const dbl = engine.processAction(game, { type: 'DOUBLE', playerJid: HOST.jid });
  assert.equal(dbl.state.status, 'finished');
  const msg = dbl.broadcastMessage ?? '';
  assert.match(msg, /✅ MENANG \+200/);
  assert.doesNotMatch(msg, /BLACKJACK_3_2|\*WIN\*|\*LOSE\*|\*BUST\*/);
});

test('Blackjack: format total tangan — soft / hard / bust / blackjack', async () => {
  const { formatBlackjackHandTotal, formatBlackjackOutcomeShortLabel } = await import(
    '../src/services/arcade/blackjack.js'
  );
  assert.equal(formatBlackjackHandTotal([c('A', '♠'), c('6', '♥')]), '17 (Soft)');
  assert.equal(
    formatBlackjackHandTotal([c('A', '♠'), c('6', '♥'), c('10', '♦')]),
    '17',
  );
  assert.equal(
    formatBlackjackHandTotal([c('K', '♠'), c('9', '♥'), c('5', '♦')]),
    '24 (Bust)',
  );
  assert.equal(formatBlackjackHandTotal([c('A', '♠'), c('K', '♠')]), '21 (Blackjack!)');
  assert.equal(formatBlackjackOutcomeShortLabel('blackjack_3_2', 150), 'BLACKJACK 3:2 +150');
  assert.equal(formatBlackjackOutcomeShortLabel('win', 200), 'MENANG +200');
  assert.equal(formatBlackjackOutcomeShortLabel('push', 0), 'PUSH ±0');
  assert.equal(formatBlackjackOutcomeShortLabel('lose', -100), 'KALAH -100');
  assert.equal(formatBlackjackOutcomeShortLabel('bust', -100), 'BUST -100');
});

test('Blackjack: split / insurance / surrender memang tidak ada (keputusan desain)', () => {
  const engine = new BlackjackEngine();
  const state = engine.createInitialState({
    gameId: 'bj-nosplit',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { shoe: shoe(c('8', '♠'), c('9', '♣'), c('8', '♥'), c('8', '♦')) },
  });
  assert.equal(state.status, 'player_turns');
  for (const type of ['SPLIT', 'INSURANCE', 'SURRENDER'] as const) {
    const res = engine.processAction(state, { type: type as BlackjackAction['type'], playerJid: HOST.jid });
    assert.equal(res.success, false, `${type} harus ditolak`);
    assert.match(res.error ?? '', /tidak dikenal/);
  }
});

test('Blackjack: renderer menggambar meja 1 kursi, 7 kursi, dan meja selesai sebagai PNG', async () => {
  const engine = new BlackjackEngine();
  const one = engine.createInitialState({
    gameId: 'bj-render1',
    groupJid: GROUP_JID,
    host: HOST,
    customConfig: { shoe: shoe(c('A', '♠'), c('9', '♣'), c('6', '♥'), c('8', '♦')) },
  });
  const png1 = await renderBlackjackSkiaPng(one);
  assert.equal(png1.subarray(0, 4).toString('hex'), '89504e47', 'PNG signature');
  assert.ok(png1.length > 1000);

  // 7 kursi penuh (maks): posisi dihitung dari jumlah kursi, tidak menumpuk.
  const players = [P2];
  for (let i = 3; i <= 7; i++) {
    players.push({
      jid: `628111000${i}@s.whatsapp.net`,
      name: `Pemain${i}NamaPanjangSekali`,
      joinedAt: 1_700_000_000_000 + i,
    });
  }
  let seven = openLobby(
    engine,
    'bj-render7',
    shoe(
      c('2', '♠'),
      c('3', '♠'),
      c('4', '♠'),
      c('5', '♠'),
      c('6', '♠'),
      c('7', '♠'),
      c('8', '♠'),
      c('2', '♥'),
      c('9', '♣'),
      c('3', '♥'),
      c('4', '♥'),
      c('5', '♥'),
      c('6', '♥'),
      c('7', '♥'),
      c('8', '♥'),
      c('9', '♦'),
    ),
  );
  for (const p of players) {
    seven = engine.processAction(seven, {
      type: 'JOIN',
      playerJid: p.jid,
      payload: { playerName: p.name },
    }).state;
  }
  assert.equal(seven.seats.length, 7);
  const dealt7 = engine.processAction(seven, { type: 'START', playerJid: HOST.jid });
  assert.equal(dealt7.state.status, 'player_turns');
  assert.ok(dealt7.state.seats.every((s) => s.cards.length === 2));
  const png7 = await renderBlackjackSkiaPng(dealt7.state);
  assert.equal(png7.subarray(0, 4).toString('hex'), '89504e47');
  assert.ok(png7.length > 1000);

  // Meja selesai (double -> menang) juga ter-render.
  const done = engine.createInitialState({
    gameId: 'bj-render-done',
    groupJid: GROUP_JID,
    host: HOST,
    wagerAmount: 100,
    customConfig: {
      shoe: shoe(
        c('5', '♠'),
        c('10', '♣'),
        c('6', '♥'),
        c('6', '♦'),
        c('9', '♠'),
        c('2', '♣'),
      ),
    },
  });
  const finished = engine.processAction(done, { type: 'DOUBLE', playerJid: HOST.jid });
  assert.equal(finished.state.status, 'finished');
  const pngDone = await renderBlackjackSkiaPng(finished.state);
  assert.equal(pngDone.subarray(0, 4).toString('hex'), '89504e47');
  assert.ok(pngDone.length > 1000);
});
