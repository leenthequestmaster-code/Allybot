import {
  type BaseGameAction,
  type GameActionResult,
  type GameEngine,
  type GamePlayer,
  cloneState,
  formatPlayerTag,
  nextInt,
  nextRandom,
  resolveInitialSeed,
  shuffleWithSeed,
} from './types.js';

// ============================================================================
// 5. BLACKJACK ENGINE (SHOE 2 DEK / 104 KARTU, DEALER STAND ON ALL 17,
//    BLACKJACK BAYAR 3:2, DEALER NATURAL DI-PEEK SAAT DEAL)
// Aturan yang SENGAJA disederhanakan (keputusan desain, bukan bug):
// - Tanpa split: satu tangan per kursi, UI chat tidak mendukung tangan ganda.
// - Tanpa insurance: dealer natural langsung di-peek & diselesaikan saat deal,
//   jadi tidak ada jendela taruhan insurance sebelum giliran pemain.
// - Tanpa surrender: late surrender bukan aturan universal; pemain cukup stand.
// ============================================================================

export type StandardSuit = '♠' | '♥' | '♦' | '♣';
export type StandardRank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';

export interface PlayingCard {
  readonly rank: StandardRank;
  readonly suit: StandardSuit;
  readonly code: string;
}

export type BlackjackHandOutcome = 'pending' | 'blackjack_3_2' | 'win' | 'push' | 'lose' | 'bust';

export interface BlackjackPlayerSlot {
  readonly player: GamePlayer;
  bet: number;
  cards: PlayingCard[];
  status: 'playing' | 'stood' | 'doubled' | 'blackjack' | 'bust';
  outcome: BlackjackHandOutcome;
  netDelta: number; // +1.5x bet on natural blackjack, +1x on win, 0 on push, -1x on lose/bust
  totalPayout: number;
}

export interface BlackjackState {
  readonly gameId: string;
  readonly groupJid: string;
  readonly gameType: 'blackjack';
  status: 'lobby' | 'player_turns' | 'finished';
  seed: number;
  hostJid: string;
  baseWager: number;
  shoe: PlayingCard[];
  shoeIsCustom: boolean; // true bila shoe diinjeksikan via customConfig (tes)
  dealerCards: PlayingCard[];
  dealerHoleRevealed: boolean;
  seats: BlackjackPlayerSlot[];
  activeSeatIndex: number;
  winnerJids: string[];
}

export interface BlackjackAction extends BaseGameAction {
  readonly type: 'JOIN' | 'START' | 'HIT' | 'STAND' | 'DOUBLE';
  readonly payload?: {
    readonly playerName?: string;
    readonly bet?: number;
  };
}

const STANDARD_SUITS: readonly StandardSuit[] = ['♠', '♥', '♦', '♣'];
const STANDARD_RANKS: readonly StandardRank[] = [
  'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K',
];

export function buildStandardDeck52(): PlayingCard[] {
  const deck: PlayingCard[] = [];
  for (const suit of STANDARD_SUITS) {
    for (const rank of STANDARD_RANKS) {
      deck.push({ rank, suit, code: `${rank}${suit}` });
    }
  }
  return deck;
}

// Shoe 2 dek (104 kartu) — keputusan Vallen 16 Des 2026, turun dari 6 dek:
// dengan 6 dek kartu yang sudah keluar hampir tidak mengubah komposisi sisa,
// peluang terasa tidak bisa dikejar dan kartu identik bisa muncul 3x. Di 2 dek
// tiap kartu keluar terasa menggeser peluang tangan berikutnya. Satu dek tetap
// tidak dipakai: terlalu cepat habis di meja 7 kursi dan memaksa kocok ulang
// di tengah tangan (kartu yang sudah keluar bisa muncul lagi di tangan sama).
export const BLACKJACK_SHOE_DECKS = 2;
// Cut-card: kocok shoe baru bila sisa di bawah jumlah ini — hanya antar tangan.
// 40 dari 104 = penetrasi ~62% (standar double-deck kasino). Tangan dimulai
// dengan sisa >= 40: deal pembuka meja penuh (7 kursi + dealer) memakai 16,
// menyisakan >= 24 kartu hit untuk 8 tangan tanpa split (double = 1 kartu) —
// kocok darurat tengah tangan praktis tidak terjangkau, tanpa mengocok terlalu
// sering sampai efek 2 dek hilang.
export const BLACKJACK_SHOE_RESHUFFLE_AT = 40;

export function buildBlackjackShoe(): PlayingCard[] {
  const shoe: PlayingCard[] = [];
  for (let d = 0; d < BLACKJACK_SHOE_DECKS; d++) {
    shoe.push(...buildStandardDeck52());
  }
  return shoe;
}

// Total tangan yang bisa dibaca pemain: bedakan soft (ace masih bernilai 11)
// dari hard, karena keputusan hit/stand bergantung padanya.
export function formatBlackjackHandTotal(cards: readonly PlayingCard[]): string {
  const h = evaluateBlackjackHand(cards);
  if (h.isBust) return `${h.total} (Bust)`;
  if (h.isBlackjack) return '21 (Blackjack!)';
  return h.isSoft ? `${h.total} (Soft)` : `${h.total}`;
}

// Label hasil akhir untuk teks (dengan emoji); versi polos untuk gambar ada di
// formatBlackjackOutcomeShortLabel.
export function formatBlackjackOutcomeLabel(
  outcome: BlackjackHandOutcome,
  netDelta: number,
): string {
  const signed = netDelta > 0 ? `+${netDelta}` : netDelta < 0 ? `${netDelta}` : '±0';
  switch (outcome) {
    case 'blackjack_3_2':
      return `🃏 BLACKJACK 3:2 ${signed}`;
    case 'win':
      return `✅ MENANG ${signed}`;
    case 'push':
      return `🤝 PUSH ${signed}`;
    case 'lose':
      return `❌ KALAH ${signed}`;
    case 'bust':
      return `💥 BUST ${signed}`;
    default:
      return '⏳ MASIH MAIN';
  }
}

// Label hasil akhir tanpa emoji (font canvas tidak selalu punya glyph emoji).
export function formatBlackjackOutcomeShortLabel(
  outcome: BlackjackHandOutcome,
  netDelta: number,
): string {
  const signed = netDelta > 0 ? `+${netDelta}` : netDelta < 0 ? `${netDelta}` : '±0';
  switch (outcome) {
    case 'blackjack_3_2':
      return `BLACKJACK 3:2 ${signed}`;
    case 'win':
      return `MENANG ${signed}`;
    case 'push':
      return `PUSH ${signed}`;
    case 'lose':
      return `KALAH ${signed}`;
    case 'bust':
      return `BUST ${signed}`;
    default:
      return 'MASIH MAIN';
  }
}

export function evaluateBlackjackHand(cards: readonly PlayingCard[]): {
  total: number;
  isSoft: boolean;
  isBlackjack: boolean;
  isBust: boolean;
} {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 'A') {
      total += 11;
      aces += 1;
    } else if (['10', 'J', 'Q', 'K'].includes(c.rank)) {
      total += 10;
    } else {
      total += Number(c.rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return {
    total,
    isSoft: aces > 0,
    isBlackjack: cards.length === 2 && total === 21,
    isBust: total > 21,
  };
}

const MIN_BLACKJACK_BET = 10;
const MAX_BLACKJACK_BET = 1_000_000;

function sanitizeBlackjackBet(rawBet: unknown, fallback: number): number {
  if (typeof rawBet !== 'number' || !Number.isFinite(rawBet)) {
    return fallback;
  }
  return Math.max(MIN_BLACKJACK_BET, Math.min(MAX_BLACKJACK_BET, Math.floor(rawBet)));
}

export class BlackjackEngine implements GameEngine<BlackjackState, BlackjackAction> {
  readonly gameType = 'blackjack';
  readonly displayName = 'Blackjack 21 (Dealer AI 17 & Payout 3:2)';
  readonly category = 'card' as const;
  readonly minPlayers = 1;
  readonly maxPlayers = 7;
  readonly defaultTurnTimeoutMs = 45_000;

  createInitialState(options: {
    gameId: string;
    groupJid: string;
    host: GamePlayer;
    wagerAmount?: number;
    customConfig?: Record<string, unknown>;
  }): BlackjackState {
    const initialSeed = resolveInitialSeed(options.customConfig, options.gameId);
    const baseWager = sanitizeBlackjackBet(options.wagerAmount, 100);
    const customShoe = Array.isArray(options.customConfig?.shoe)
      ? [...(options.customConfig?.shoe as PlayingCard[])]
      : undefined;

    let shoe: PlayingCard[];
    let nextSeed = initialSeed;
    let shoeIsCustom = false;
    if (customShoe && customShoe.length >= 10) {
      shoe = customShoe;
      shoeIsCustom = true;
    } else {
      const shuffled = shuffleWithSeed(buildBlackjackShoe(), initialSeed);
      shoe = shuffled.items;
      nextSeed = shuffled.nextSeed;
    }

    const hostSeat: BlackjackPlayerSlot = {
      player: { ...options.host, score: options.host.score ?? 0 },
      bet: baseWager,
      cards: [],
      status: 'playing',
      outcome: 'pending',
      netDelta: 0,
      totalPayout: 0,
    };

    const state: BlackjackState = {
      gameId: options.gameId,
      groupJid: options.groupJid,
      gameType: 'blackjack',
      status: 'lobby',
      seed: nextSeed,
      hostJid: options.host.jid,
      baseWager,
      shoe,
      shoeIsCustom,
      dealerCards: [],
      dealerHoleRevealed: false,
      seats: [hostSeat],
      activeSeatIndex: 0,
      winnerJids: [],
    };

    if (options.customConfig?.autoStart !== false) {
      this.dealOpeningHands(state);
    }

    return state;
  }

  private drawCard(state: BlackjackState): PlayingCard {
    if (state.shoe.length === 0) {
      // Pengaman terakhir saja: shoe 2 dek dengan cut-card 40 praktis tidak
      // mungkin habis di tengah satu tangan. Bila terjadi (mis. shoe kustom
      // pendek di tes), kocok baru.
      const reshuffled = shuffleWithSeed(buildBlackjackShoe(), state.seed);
      state.shoe = reshuffled.items;
      state.seed = reshuffled.nextSeed;
    }
    return state.shoe.shift()!;
  }

  private dealOpeningHands(state: BlackjackState): void {
    state.status = 'player_turns';
    state.dealerCards = [];
    state.dealerHoleRevealed = false;

    // Shoe dikocok ulang HANYA antar tangan (cut-card): bila sisa di bawah
    // cut-card, kocok shoe 2 dek baru sebelum deal — tidak pernah di tengah
    // tangan, supaya
    // kartu yang sudah keluar tidak bisa muncul dua kali di tangan yang sama.
    if (!state.shoeIsCustom && state.shoe.length < BLACKJACK_SHOE_RESHUFFLE_AT) {
      const reshuffled = shuffleWithSeed(buildBlackjackShoe(), state.seed);
      state.shoe = reshuffled.items;
      state.seed = reshuffled.nextSeed;
    }

    for (const seat of state.seats) {
      seat.cards = [this.drawCard(state)];
    }
    state.dealerCards.push(this.drawCard(state));

    for (const seat of state.seats) {
      seat.cards.push(this.drawCard(state));
      const evalHand = evaluateBlackjackHand(seat.cards);
      if (evalHand.isBlackjack) {
        seat.status = 'blackjack';
      } else {
        seat.status = 'playing';
      }
    }
    state.dealerCards.push(this.drawCard(state));

    // Dealer peek: natural dealer (A + 10/J/Q/K) langsung mengakhiri tangan.
    // Tanpa peek, pemain sempat hit/stand/double melawan tangan yang sudah
    // pasti — dan double melawan natural kalah 2x taruhan, padahal di aturan
    // sungguhan pemain tidak pernah sempat double (AS) atau hanya kalah
    // taruhan awal (Eropa, original-bet-only).
    if (evaluateBlackjackHand(state.dealerCards).isBlackjack) {
      this.resolveDealerAndSettle(state);
      return;
    }

    // Find first seat that still needs to act
    const firstPlaying = state.seats.findIndex((s) => s.status === 'playing');
    if (firstPlaying === -1) {
      this.resolveDealerAndSettle(state);
    } else {
      state.activeSeatIndex = firstPlaying;
    }
  }

  private resolveDealerAndSettle(state: BlackjackState): void {
    state.dealerHoleRevealed = true;
    const anyLiveContender = state.seats.some(
      (s) => s.status === 'stood' || s.status === 'doubled',
    );

    // Dealer AI hits until total >= 17 if at least one non-bust contender exists
    if (anyLiveContender) {
      while (evaluateBlackjackHand(state.dealerCards).total < 17) {
        state.dealerCards.push(this.drawCard(state));
      }
    }

    const dealerEval = evaluateBlackjackHand(state.dealerCards);
    const winners: string[] = [];

    for (const seat of state.seats) {
      const pEval = evaluateBlackjackHand(seat.cards);
      if (pEval.isBust) {
        seat.outcome = 'bust';
        seat.netDelta = -seat.bet;
        seat.totalPayout = 0;
      } else if (pEval.isBlackjack) {
        if (dealerEval.isBlackjack) {
          seat.outcome = 'push';
          seat.netDelta = 0;
          seat.totalPayout = seat.bet;
        } else {
          // Authentic 3:2 Blackjack payout
          seat.outcome = 'blackjack_3_2';
          seat.netDelta = Math.round(seat.bet * 1.5);
          seat.totalPayout = seat.bet + seat.netDelta;
          winners.push(seat.player.jid);
        }
      } else if (dealerEval.isBlackjack) {
        seat.outcome = 'lose';
        seat.netDelta = -seat.bet;
        seat.totalPayout = 0;
      } else if (dealerEval.isBust || pEval.total > dealerEval.total) {
        seat.outcome = 'win';
        seat.netDelta = seat.bet;
        seat.totalPayout = seat.bet * 2;
        winners.push(seat.player.jid);
      } else if (pEval.total === dealerEval.total) {
        seat.outcome = 'push';
        seat.netDelta = 0;
        seat.totalPayout = seat.bet;
      } else {
        seat.outcome = 'lose';
        seat.netDelta = -seat.bet;
        seat.totalPayout = 0;
      }

      seat.player.score = (seat.player.score ?? 0) + seat.netDelta;
    }

    state.status = 'finished';
    state.winnerJids = winners;
  }

  private advanceTurnOrResolve(state: BlackjackState): void {
    const nextIdx = state.seats.findIndex(
      (s, idx) => idx > state.activeSeatIndex && s.status === 'playing',
    );
    if (nextIdx !== -1) {
      state.activeSeatIndex = nextIdx;
    } else {
      this.resolveDealerAndSettle(state);
    }
  }

  private formatTableSummary(state: BlackjackState): string {
    const dealerVisible = state.dealerHoleRevealed
      ? `${state.dealerCards.map((c) => c.code).join(' ')} = ${formatBlackjackHandTotal(state.dealerCards)}`
      : state.dealerCards[0]
        ? `${state.dealerCards[0].code} [🂠] — kartu atas ${evaluateBlackjackHand([state.dealerCards[0]]).total}`
        : '?? [🂠]';

    const lines: string[] = [
      `🃏 *MEJA BLACKJACK 21* — Blackjack bayar 3:2, dealer stand di 17`,
      `Bandar (Dealer): *${dealerVisible}*`,
      '',
    ];

    for (let i = 0; i < state.seats.length; i++) {
      const s = state.seats[i];
      const turnArrow = state.status === 'player_turns' && i === state.activeSeatIndex ? '👉 ' : '';
      const outcomeBadge =
        state.status === 'finished'
          ? ` — ${formatBlackjackOutcomeLabel(s.outcome, s.netDelta)}`
          : s.status === 'blackjack'
            ? ' — 🃏 BLACKJACK!'
            : s.status === 'bust'
              ? ' — 💥 BUST'
              : '';
      lines.push(
        `${turnArrow}${formatPlayerTag(s.player.jid)}: ${s.cards.map((c) => c.code).join(' ')} = *${formatBlackjackHandTotal(s.cards)}* [Taruhan: ${s.bet}]${outcomeBadge}`,
      );
    }

    if (state.status === 'player_turns') {
      const current = state.seats[state.activeSeatIndex];
      if (current) {
        const dealerUp = state.dealerCards[0]
          ? evaluateBlackjackHand([state.dealerCards[0]]).total
          : 0;
        lines.push(
          '',
          `Giliran ${formatPlayerTag(current.player.jid)} (${formatBlackjackHandTotal(current.cards)} vs dealer ${dealerUp}): ketik *hit*, *stand*, atau *double*!`,
        );
      }
    }

    return lines.join('\n');
  }

  processAction(state: BlackjackState, action: BlackjackAction): GameActionResult<BlackjackState> {
    const next = cloneState(state);

    if (action.type === 'JOIN') {
      if (next.status !== 'lobby') {
        return { success: false, error: 'Meja Blackjack sudah membagikan kartu.', state: next };
      }
      if (next.seats.some((s) => s.player.jid === action.playerJid)) {
        return { success: false, error: 'Kamu sudah duduk di meja Blackjack ini.', state: next };
      }
      if (next.seats.length >= this.maxPlayers) {
        return { success: false, error: 'Meja Blackjack sudah penuh (maks 7 kursi).', state: next };
      }
      const rawBet = action.payload?.bet;
      if (rawBet !== undefined && (typeof rawBet !== 'number' || !Number.isFinite(rawBet))) {
        return { success: false, error: 'Jumlah taruhan tidak valid.', state: next };
      }
      const bet = sanitizeBlackjackBet(rawBet, next.baseWager);
      next.seats.push({
        player: {
          jid: action.playerJid,
          name: action.payload?.playerName ?? formatPlayerTag(action.playerJid),
          score: 0,
          joinedAt: Date.now(),
        },
        bet,
        cards: [],
        status: 'playing',
        outcome: 'pending',
        netDelta: 0,
        totalPayout: 0,
      });
      return {
        success: true,
        state: next,
        mentions: [action.playerJid],
        broadcastMessage: `🃏 ${formatPlayerTag(action.playerJid)} duduk di meja Blackjack (Taruhan: ${bet}).`,
      };
    }

    if (action.type === 'START') {
      if (action.playerJid !== next.hostJid) {
        return {
          success: false,
          error: 'Hanya host meja yang dapat memulai pembagian kartu Blackjack.',
          state: next,
        };
      }
      if (next.status !== 'lobby') {
        return { success: false, error: 'Permainan Blackjack sudah dimulai.', state: next };
      }
      this.dealOpeningHands(next);
      const isOver = (next.status as string) === 'finished';
      return {
        success: true,
        state: next,
        isGameOver: isOver,
        winnerJids: next.winnerJids,
        mentions: next.seats.map((s) => s.player.jid),
        broadcastMessage: this.formatTableSummary(next),
      };
    }

    if (next.status !== 'player_turns') {
      return {
        success: false,
        error: 'Permainan Blackjack sudah selesai atau belum dimulai.',
        state: next,
        isGameOver: next.status === 'finished',
        winnerJids: next.winnerJids,
      };
    }

    const activeSeat = next.seats[next.activeSeatIndex];
    if (!activeSeat || activeSeat.player.jid !== action.playerJid) {
      return {
        success: false,
        error: `Sekarang adalah giliran ${activeSeat ? formatPlayerTag(activeSeat.player.jid) : 'pemain lain'}!`,
        state: next,
      };
    }

    if (action.type === 'HIT') {
      activeSeat.cards.push(this.drawCard(next));
      const evalHand = evaluateBlackjackHand(activeSeat.cards);
      if (evalHand.isBust) {
        activeSeat.status = 'bust';
        this.advanceTurnOrResolve(next);
      } else if (evalHand.total === 21) {
        activeSeat.status = 'stood';
        this.advanceTurnOrResolve(next);
      }
      return {
        success: true,
        state: next,
        isGameOver: (next.status as string) === 'finished',
        winnerJids: next.winnerJids,
        mentions: next.seats.map((s) => s.player.jid),
        broadcastMessage: this.formatTableSummary(next),
      };
    }

    if (action.type === 'STAND') {
      activeSeat.status = 'stood';
      this.advanceTurnOrResolve(next);
      return {
        success: true,
        state: next,
        isGameOver: (next.status as string) === 'finished',
        winnerJids: next.winnerJids,
        mentions: next.seats.map((s) => s.player.jid),
        broadcastMessage: this.formatTableSummary(next),
      };
    }

    if (action.type === 'DOUBLE') {
      if (activeSeat.cards.length !== 2) {
        return {
          success: false,
          error: 'Double Down hanya bisa dilakukan pada 2 kartu pertama!',
          state: next,
        };
      }
      activeSeat.bet *= 2;
      activeSeat.cards.push(this.drawCard(next));
      const evalHand = evaluateBlackjackHand(activeSeat.cards);
      activeSeat.status = evalHand.isBust ? 'bust' : 'doubled';
      this.advanceTurnOrResolve(next);
      return {
        success: true,
        state: next,
        isGameOver: (next.status as string) === 'finished',
        winnerJids: next.winnerJids,
        mentions: next.seats.map((s) => s.player.jid),
        broadcastMessage: this.formatTableSummary(next),
      };
    }

    return {
      success: false,
      error: `Aksi Blackjack tidak dikenal: ${String(action.type)}`,
      state: next,
    };
  }

  handleTurnTimeout(state: BlackjackState): GameActionResult<BlackjackState> {
    const next = cloneState(state);
    if (next.status !== 'player_turns') {
      return {
        success: false,
        error: 'Tidak ada giliran aktif di meja Blackjack.',
        state: next,
      };
    }
    const activeSeat = next.seats[next.activeSeatIndex];
    if (activeSeat && activeSeat.status === 'playing') {
      activeSeat.status = 'stood';
    }
    this.advanceTurnOrResolve(next);
    return {
      success: true,
      state: next,
      isGameOver: (next.status as string) === 'finished',
      winnerJids: next.winnerJids,
      mentions: next.seats.map((s) => s.player.jid),
      broadcastMessage: `⏰ Waktu giliran habis (Auto-Stand)!\n\n${this.formatTableSummary(next)}`,
    };
  }
}
