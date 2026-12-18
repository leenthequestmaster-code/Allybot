/**
 * @file arcade.ts
 * @description Official Allybot Plugin for the 7-Minigame Arcade Suite.
 * Commands registered:
 *   - !wordle (aliases: !katla)
 *   - !lms (aliases: !kuislms)
 *   - !blackjack (aliases: !bj, !21)
 *   - !uno (aliases: !kartuuno)
 *   - !cashguns (aliases: !cng)
 *   - !ludo (aliases: !ludoking)
 *   - !werewolf (aliases: !ww)
 *   - !arcade (aliases: !arcadelb, !arcadestats)
 *
 * Hooks `messageGates` (`werewolf-arena-gate`) and `message.received`
 * for ambient gameplay moves, secret DM actions, and Werewolf v2 pacing.
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  CommandContext,
  CoreGroupParticipantUpdate,
  CoreMessage,
  Plugin,
  PluginContext,
  WhatsAppGroupMetadata,
  WhatsAppPort,
} from '../contracts.js';
import type { GatekeeperService } from '../../services/gatekeeper-service.js';
import type { GroupModerationSuiteService } from '../../services/group-moderation-suite-service.js';
import { isSameJid } from '../../permissions.js';
import {
  ArcadeService,
  type ArcadeDispatchOutput,
  normalizeWhatsAppUserJid,
} from '../../services/arcade/arcade-service.js';
import type {
  ArcadeGameType,
  BaseGameAction,
  BlackjackAction,
  CashGunsAction,
  LmsQuizAction,
  LudoAction,
  UnoAction,
  UnoColor,
  WerewolfAction,
  WordleAction,
} from '../../services/arcade/arcade-engines.js';
import {
  WEREWOLF_BANNERS,
  buildServantChoiceDm,
  buildWerewolfAwardInput,
  buildWerewolfPrologueSummary,
  getAliveWerewolfPlayers,
  getPendingNightActors,
  getPendingVoters,
  type WerewolfDirectMessage,
  type WerewolfPhase,
  type WerewolfPlayer,
  type WerewolfState,
} from '../../services/arcade/index.js';
import {
  computeWerewolfAwards,
  type WerewolfAwardResult,
} from '../../services/arcade/werewolf-awards.js';
import { renderWerewolfAwardPng } from '../../services/arcade/werewolf-award-renderer.js';
import { renderArcadeGameStatePng } from '../../services/arcade/arcade-renderer.js';
import { frameFun, funError } from '../../services/output-templates-fun-developer-system.js';
import { MsgBuilder } from '../msg-builder.js';
import { attachCommandThumbnail } from '../command-thumbnails.js';

export interface WerewolfPacingTiming {
  readonly prologueBeatMs: number;
  readonly roleDmDelayMs: number;
  readonly roleDmRetryDelayMs: number;
  readonly postRolePauseMs: number;
  readonly nightDmDelayMs: number;
  readonly night1TimeoutMs: number;
  readonly nightNTimeoutMs: number;
  readonly dawnBeatMs: number;
  readonly dayDiscussionSmallMs: number;
  readonly dayDiscussionMediumMs: number;
  readonly dayDiscussionLargeMs: number;
  readonly dayDiscussionWarningBeforeMs: number;
  readonly voteDmDelayMs: number;
  readonly voteTimeoutBaseMs: number;
  readonly voteCompensationPerPlayerMs: number;
  readonly voteResolutionBeatMs: number;
  readonly epilogueBeatMs: number;
  readonly awardBeatMs: number;
  readonly hunterShotTimeoutMs: number;
  readonly servantChoiceTimeoutMs: number;
  readonly minDiscussionMs?: number;
  readonly spectatorDmCooldownMs: number;
  readonly spectatorCollectiveWindowMs: number;
  readonly spectatorCollectiveCooldownMs: number;
  readonly deadMuteDurationMs: number;
  readonly enablePhaseTimers?: boolean;
}

export const DEFAULT_WEREWOLF_PACING_TIMING: WerewolfPacingTiming = {
  prologueBeatMs: 3_000,
  roleDmDelayMs: 1_500,
  roleDmRetryDelayMs: 350,
  postRolePauseMs: 5_000,
  nightDmDelayMs: 1_000,
  night1TimeoutMs: 50_000,
  nightNTimeoutMs: 60_000,
  dawnBeatMs: 3_000,
  dayDiscussionSmallMs: 120_000,
  dayDiscussionMediumMs: 150_000,
  dayDiscussionLargeMs: 180_000,
  dayDiscussionWarningBeforeMs: 30_000,
  voteDmDelayMs: 1_200,
  voteTimeoutBaseMs: 45_000,
  voteCompensationPerPlayerMs: 1_000,
  voteResolutionBeatMs: 3_000,
  epilogueBeatMs: 3_500,
  awardBeatMs: 3_500,
  hunterShotTimeoutMs: 45_000,
  servantChoiceTimeoutMs: 45_000,
  spectatorDmCooldownMs: 180_000,
  spectatorCollectiveWindowMs: 30_000,
  spectatorCollectiveCooldownMs: 60_000,
  deadMuteDurationMs: 2 * 60 * 60 * 1000,
};

export interface ArcadePluginOptions {
  service?: ArcadeService;
  dbPath?: string;
  whatsapp?: WhatsAppPort;
  moderationSuite?: GroupModerationSuiteService;
  werewolfTiming?: Partial<WerewolfPacingTiming>;
}

let sharedService: ArcadeService | null = null;
const bannerAssetCache = new Map<string, Buffer | null>();

/**
 * Muat aset banner statis (di-cache; file hilang → undefined agar pengirim
 * jatuh ke fallback teks). Diekspor untuk tes fallback art hilang.
 */
export function loadStaticBannerAsset(relAssetPath?: string): Buffer | undefined {
  if (!relAssetPath) return undefined;
  const cached = bannerAssetCache.get(relAssetPath);
  if (cached !== undefined) return cached ?? undefined;
  const candidates = [
    path.join(process.cwd(), 'dist', 'assets', relAssetPath),
    path.join(process.cwd(), 'assets', relAssetPath),
  ];
  for (const fullPath of candidates) {
    if (fs.existsSync(fullPath)) {
      const buf = fs.readFileSync(fullPath);
      bannerAssetCache.set(relAssetPath, buf);
      return buf;
    }
  }
  bannerAssetCache.set(relAssetPath, null);
  return undefined;
}

function getSharedService(options: ArcadePluginOptions = {}): ArcadeService {
  if (!sharedService) {
    sharedService =
      options.service ??
      new ArcadeService({
        dbPath: options.dbPath,
        whatsapp: options.whatsapp,
        moderationSuite: options.moderationSuite,
      });
  }
  return sharedService;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function formatMentionTag(jid: string): string {
  const digits = jid.split('@')[0]?.split(':')[0] ?? jid;
  return `@${digits}`;
}

/**
 * Satu baris leaderboard Arcade: token mention SELALU ada (tanpa token,
 * array `mentions` yang dikirim bersama pesan tidak jadi tag di WhatsApp),
 * nama tampil di samping token.
 */
export function formatArcadeLeaderboardLine(
  entry: { userJid: string; displayName: string; totalScore: number; totalWins: number; totalGames: number },
  index: number,
): string {
  const medal = index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `${index + 1}.`;
  const poin = Math.round(entry.totalScore).toLocaleString('id-ID');
  return `${medal} ${formatMentionTag(entry.userJid)} (*${entry.displayName}*) — *${poin}* poin • ${entry.totalWins} menang/${entry.totalGames} main`;
}

/**
 * Papan peringkat Arcade utuh (!arcade / !arcadelb): motif fun
 * ꧁⋆ *Arcade Leaderboard* ⋆꧂ + divider ★×18 dari frameFun, tanpa
 * judul ganda di body, footer © + hint main lagi. Kosong tetap rapi.
 */
export function formatArcadeLeaderboard(
  entries: readonly { userJid: string; displayName: string; totalScore: number; totalWins: number; totalGames: number }[],
  prefix = '!',
): string {
  const hint = `Main lagi yuk — ketik *${prefix}wordle*, *${prefix}uno*, atau *${prefix}cashguns* buat nambah poin!`;
  const body = entries.length === 0
    ? ['Belum ada poin tercatat. Papan peringkat masih kosong — jadi yang pertama yuk!', '', hint].join('\n')
    : [...entries.map((entry, idx) => formatArcadeLeaderboardLine(entry, idx)), '', hint].join('\n');
  return frameFun('Arcade Leaderboard', body, { footer: true });
}


/** Daftar game Arcade untuk hub panduan (!arcade panduan). */
export const ARCADE_HUB_GAMES: readonly { command: string; label: string; description: string }[] = [
  { command: 'wordle', label: '🟩 Wordle', description: 'Tebak kata 5 huruf dalam 6 kesempatan' },
  { command: 'lms', label: '🧠 LMS Quiz', description: 'Kuis eliminasi, jawab rahasia di DM' },
  { command: 'blackjack', label: '🃏 Blackjack', description: 'Dekati 21 melawan dealer AI' },
  { command: 'uno', label: '🎴 Uno', description: 'Buang kartu sewarna/seangka' },
  { command: 'cashguns', label: '🔫 Cash & Guns', description: 'Gertakan nodong rebut jarahan' },
  { command: 'ludo', label: '🔴 Ludo', description: 'Balapan 4 warna menuju garis akhir' },
  { command: 'werewolf', label: '🐺 Werewolf', description: 'Deduksi sosial 5-16 pemain' },
];

/** Body hub panduan Arcade (!arcade panduan). */
export function formatArcadeHubGuide(prefix = '!'): string {
  const lines = ARCADE_HUB_GAMES.map(
    (game) => `• *${game.label}* — ${game.description}\n  Panduan: \`${prefix}${game.command} panduan\` • Mulai: \`${prefix}${game.command} start\``,
  );
  return frameFun('Panduan Arcade', [
    '🎮 *7 MINIGAMES ARCADE*',
    '',
    ...lines,
    '',
    `Papan peringkat: \`${prefix}arcadelb\``,
  ].join('\n'), { footer: true });
}

async function sendArcadeThumbnailMessage(
  ctx: CommandContext,
  body: string,
  options?: { mentions?: readonly string[]; hubList?: boolean },
): Promise<void> {
  const prefix = ctx.prefix;
  const builder = MsgBuilder.to(ctx.message.remoteJid)
    .text(body, options?.mentions ? { mentions: options.mentions } : undefined);
  if (options?.hubList) {
    builder.list({
      buttonText: '📖 Panduan per Game',
      sections: [{
        title: 'Pilih Game',
        rows: ARCADE_HUB_GAMES.map((game) => ({
          id: `${prefix}${game.command} panduan`,
          title: game.label,
          description: game.description,
        })),
      }],
    });
  }
  builder
    .button({ type: 'reply', id: `${prefix}arcadelb`, text: '🏆 Leaderboard' })
    .button({ type: 'reply', id: `${prefix}arcade panduan`, text: '📖 Panduan Arcade' });
  await attachCommandThumbnail(builder, ctx.whatsapp, 'arcade');
  await builder.send(ctx.whatsapp);
}

/** Daftar token mention pemain, satu baris (dipakai beat prologue Werewolf). */
export function formatWerewolfPlayerMentionLine(jids: readonly string[]): string {
  return jids.map((j) => formatMentionTag(j)).join(' ');
}

const WW_NIGHT_DM_RE =
  /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:kill|bunuh|mangsa|seer|terawang|cek|guard|lindungi|lindung|protect|shoot|tembak|track|lacak|sk|serang|double|bloodlust|amuk\s+darah|amukdarah)\s+)?(?:#?\d{1,2}(?:\s+#?\d{1,2})?|skip|lewat|abstain)$/i;

// Gambler: "<angka> <peran>" — contoh "3 seer" (peran bebas, divalidasi engine).
const WW_GAMBLER_DM_RE =
  /^(?:[!./?]?(?:ww|werewolf)\s+)?#?\d{1,2}\s+[a-z][a-z -]*$/i;

// Fisherman: "tanya <pemain> <peran/faksi>" — contoh "tanya 3 serigala".
const WW_FISHERMAN_DM_RE = /^tanya\s+\S+\s+\S+/i;

// Judge: "hakim <nomor>" | "judge <nomor>" saat day_vote_dm.
const WW_JUDGE_DM_RE = /^(?:hakim|judge)\s+#?\d{1,2}$/i;

// Servant: angka pemain saat role_distribution.
const WW_SERVANT_DM_RE = /^#?\d{1,2}$/;

const WW_VOTE_DM_RE =
  /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:vote|pilih|voting)\s+)?(?:#?\d{1,2}|skip|abstain|lewat)$/i;

const WW_GROUP_VOTE_BLOCK_RE =
  /^(?:[!./?]?(?:ww|werewolf)\s+(?:vote|pilih|voting)\b|vote(?:\s+(?:#?\d{1,2}|skip|abstain|@\d+))?$)/i;

// Strict stop-only exemption: requires explicit prefix + end anchor so spoilers
// (`ww stop <spoiler>`) and media captions cannot bypass the arena gate.
const WW_GATE_EXEMPT_RE = /^[!./?](?:ww|werewolf)\s+(?:stop|cancel|batal)\s*$/i;

export function isArcadeMoveOrDm(
  service: ArcadeService,
  msg: { remoteJid: string; senderJid?: string; text?: string; isDirectMessage?: boolean },
): boolean {
  const text = (msg.text || '').trim();
  if (!text) return false;

  const isDm = msg.isDirectMessage ?? !msg.remoteJid.endsWith('@g.us');
  if (isDm && msg.senderJid) {
    const dmSessions =
      service.getActiveSessionsForPlayerDm?.(msg.senderJid) ??
      [service.getActiveSessionForPlayerDm(msg.senderJid)].filter(Boolean);
    if (dmSessions.length === 0) return false;
    for (const dmSession of dmSessions) {
    if (dmSession.gameType === 'lms_quiz' && /^(?:[!./?]?(?:lms|jawab|answer)\s+)?[A-Da-d]$/.test(text)) {
      return true;
    }
    if (dmSession.gameType === 'cash_and_guns' && /\b(?:aim|bidik|tembak|click|bang)\b/i.test(text)) {
      return true;
    }
    if (
      dmSession.gameType === 'cash_and_guns' &&
      dmSession.state?.status === 'godfather' &&
      /^(?:[!./]?\s*)?(?:arahkan|alihkan|redirect|skip|lewat)\b/i.test(text)
    ) {
      return true;
    }
    if (dmSession.gameType === 'uno') {
      if (/^(?:[!./]?uno\s+)?(?:hand|kartu|lihat)$/i.test(text)) {
        return true;
      }
      if (
        dmSession.state?.status === 'playing' &&
        /^(?:#?\d{1,2}(?:\s+(?:red|yellow|green|blue|merah|kuning|hijau|biru))?|draw|pass)$/i.test(text)
      ) {
        return true;
      }
    }
    if (dmSession.gameType === 'werewolf') {
      if (dmSession.state?.status === 'night' && (WW_NIGHT_DM_RE.test(text) || WW_GAMBLER_DM_RE.test(text))) {
        return true;
      }
      if (dmSession.state?.status === 'day_vote_dm' && (WW_VOTE_DM_RE.test(text) || WW_JUDGE_DM_RE.test(text))) {
        return true;
      }
      if (dmSession.state?.status === 'day_investigation' && WW_FISHERMAN_DM_RE.test(text)) {
        return true;
      }
      if (dmSession.state?.status === 'hunter_shot' && WW_NIGHT_DM_RE.test(text)) {
        return true;
      }
      if (dmSession.state?.status === 'role_distribution' && WW_SERVANT_DM_RE.test(text)) {
        return true;
      }
      if (/^(?:[!./?]?(?:ww|werewolf)\s+)?(?:kartu|peranku)$/i.test(text)) {
        return true;
      }
    }
    }
    return false;
  }

  const session = service.getActiveSession(msg.remoteJid);
  if (!session) return false;

  if (session.gameType === 'wordle' && /^[A-Za-z]{5}$/.test(text)) {
    return true;
  }
  if (session.gameType === 'blackjack' && /^(hit|stand|double)$/i.test(text)) {
    return true;
  }
  if (session.gameType === 'uno' && /^(draw|pass|uno)$/i.test(text)) {
    return true;
  }
  if (
    session.gameType === 'cash_and_guns' &&
    (session.state as { status?: string })?.status === 'courage' &&
    /^(stand|duck)$/i.test(text)
  ) {
    return true;
  }
  if (session.gameType === 'ludo' && /^(roll|kocok|lempar)$/i.test(text)) {
    return true;
  }
  if (session.gameType === 'werewolf') {
    if (session.state?.status === 'lobby' && /^(join|ikut)$/i.test(text)) {
      return true;
    }
    if (session.state?.status === 'day_investigation') {
      if (/^(?:siap\s*vote|ready\s*vote)$/i.test(text)) {
        return true;
      }
      if (/^reveal$/i.test(text) && msg.senderJid) {
        const resolved = service.resolveSessionPlayerJid(session, msg.senderJid);
        const players = Array.isArray(session.state?.players)
          ? (session.state.players as WerewolfPlayer[])
          : [];
        const isAliveUnrevealedMayor = players.some(
          (p) => !p.isEliminated && p.role === 'mayor' && !p.isRevealedMayor && p.jid === resolved,
        );
        if (isAliveUnrevealedMayor) {
          return true;
        }
      }
    }
  }

  return false;
}

// ----------------------------------------------------------------------------
// Typed subcommand -> engine ActionType routing (replaces raw `sub.toUpperCase()`)
// ----------------------------------------------------------------------------

export interface ArcadeActor {
  readonly playerJid: string;
  readonly playerName: string;
}

export type ArcadeActionResolution =
  | { readonly kind: 'action'; readonly action: BaseGameAction }
  | { readonly kind: 'invalid'; readonly error: string }
  | { readonly kind: 'unknown' };

const UNO_SUB_ACTIONS: ReadonlyMap<string, UnoAction['type']> = new Map([
  ['play', 'PLAY_CARD'],
  ['draw', 'DRAW_CARD'],
  ['pass', 'PASS_TURN'],
  ['hand', 'SHOW_HAND'],
  ['kartu', 'SHOW_HAND'],
]);

const UNO_COLOR_ALIASES: ReadonlyMap<string, UnoColor> = new Map<string, UnoColor>([
  ['red', 'red'],
  ['merah', 'red'],
  ['yellow', 'yellow'],
  ['kuning', 'yellow'],
  ['green', 'green'],
  ['hijau', 'green'],
  ['blue', 'blue'],
  ['biru', 'blue'],
]);

const LUDO_SUB_ACTIONS: ReadonlyMap<string, LudoAction['type']> = new Map([
  ['roll', 'ROLL'],
  ['kocok', 'ROLL'],
  ['lempar', 'ROLL'],
  ['pion', 'MOVE_TOKEN'],
  ['move', 'MOVE_TOKEN'],
]);

const CASH_GUNS_SUB_DECISIONS: ReadonlyMap<string, 'STAND' | 'DUCK'> = new Map([
  ['stand', 'STAND'],
  ['bertahan', 'STAND'],
  ['duck', 'DUCK'],
  ['tiarap', 'DUCK'],
  ['menyerah', 'DUCK'],
]);

const WORDLE_GUESS_SUBS: ReadonlySet<string> = new Set(['tebak', 'guess']);
const WORDLE_GIVE_UP_SUBS: ReadonlySet<string> = new Set(['giveup', 'menyerah']);
const WORDLE_WORD_PATTERN = /^[a-z]{5}$/i;

const BLACKJACK_SUB_ACTIONS: ReadonlyMap<string, BlackjackAction['type']> = new Map([
  ['hit', 'HIT'],
  ['stand', 'STAND'],
  ['double', 'DOUBLE'],
]);

const LMS_SUB_ACTIONS: ReadonlyMap<string, LmsQuizAction['type']> = new Map([
  ['answer', 'ANSWER'],
  ['jawab', 'ANSWER'],
  ['evaluate', 'EVALUATE'],
  ['evaluasi', 'EVALUATE'],
]);

const WEREWOLF_SUB_ACTIONS: ReadonlyMap<string, WerewolfAction['type']> = new Map([
  ['open_vote', 'OPEN_VOTE'],
  ['openvote', 'OPEN_VOTE'],
  ['sidang', 'OPEN_VOTE'],
  ['reveal', 'REVEAL_MAYOR'],
  ['mayor', 'REVEAL_MAYOR'],
  ['siap', 'READY_TO_VOTE'],
  ['siapvote', 'READY_TO_VOTE'],
  ['ready', 'READY_TO_VOTE'],
  ['kartu', 'SHOW_ROLE_CARD'],
  ['peranku', 'SHOW_ROLE_CARD'],
]);

function actionOf(action: BaseGameAction): ArcadeActionResolution {
  return { kind: 'action', action };
}

function invalid(error: string): ArcadeActionResolution {
  return { kind: 'invalid', error };
}

function resolveUnoAction(args: readonly string[], actor: ArcadeActor): ArcadeActionResolution {
  const sub = (args[0] ?? '').toLowerCase();
  const type = UNO_SUB_ACTIONS.get(sub);
  if (!type) return { kind: 'unknown' };
  const base = { playerJid: actor.playerJid };
  if (type !== 'PLAY_CARD') {
    const action: UnoAction = { ...base, type, payload: { playerName: actor.playerName } };
    return actionOf(action);
  }
  const cardId = args[1];
  if (!cardId) return invalid('Format: `!uno play <id-kartu> [warna]` (contoh: `!uno play UNO-5`).');
  const rawColor = args[2]?.toLowerCase();
  const chosenColor = rawColor ? UNO_COLOR_ALIASES.get(rawColor) : undefined;
  if (rawColor && !chosenColor) {
    return invalid('Warna harus salah satu dari: red, yellow, green, blue.');
  }
  const action: UnoAction = {
    ...base,
    type,
    payload: { playerName: actor.playerName, cardId, chosenColor },
  };
  return actionOf(action);
}

function resolveLudoAction(args: readonly string[], actor: ArcadeActor): ArcadeActionResolution {
  const type = LUDO_SUB_ACTIONS.get((args[0] ?? '').toLowerCase());
  if (!type) return { kind: 'unknown' };
  if (type !== 'MOVE_TOKEN') {
    const action: LudoAction = { type, playerJid: actor.playerJid, payload: { playerName: actor.playerName } };
    return actionOf(action);
  }
  const tokenNumber = Number(args[1]);
  if (!Number.isInteger(tokenNumber) || tokenNumber < 1 || tokenNumber > 4) {
    return invalid('Pilih pion dengan angka 1-4, contoh: `!ludo pion 2`.');
  }
  const action: LudoAction = {
    type,
    playerJid: actor.playerJid,
    payload: { playerName: actor.playerName, tokenIndex: tokenNumber - 1 },
  };
  return actionOf(action);
}

function resolveCashGunsAction(args: readonly string[], actor: ArcadeActor): ArcadeActionResolution {
  const decision = CASH_GUNS_SUB_DECISIONS.get((args[0] ?? '').toLowerCase());
  if (!decision) return { kind: 'unknown' };
  const action: CashGunsAction = {
    type: 'COURAGE',
    playerJid: actor.playerJid,
    payload: { playerName: actor.playerName, decision },
  };
  return actionOf(action);
}

function resolveWordleAction(args: readonly string[], actor: ArcadeActor): ArcadeActionResolution {
  const sub = (args[0] ?? '').toLowerCase();
  if (WORDLE_GIVE_UP_SUBS.has(sub)) {
    const action: WordleAction = { type: 'GIVE_UP', playerJid: actor.playerJid, payload: { playerName: actor.playerName } };
    return actionOf(action);
  }
  let word: string | undefined;
  if (WORDLE_GUESS_SUBS.has(sub)) {
    word = args[1];
    if (!word || !WORDLE_WORD_PATTERN.test(word)) {
      return invalid('Tebakan harus tepat 5 huruf, contoh: `!wordle tebak sapi`.');
    }
  } else if (WORDLE_WORD_PATTERN.test(sub)) {
    word = sub;
  }
  if (!word) return { kind: 'unknown' };
  const action: WordleAction = {
    type: 'GUESS',
    playerJid: actor.playerJid,
    payload: { word: word.toUpperCase(), playerName: actor.playerName },
  };
  return actionOf(action);
}

function resolveSimpleAction<T extends string>(
  table: ReadonlyMap<string, T>,
  args: readonly string[],
  actor: ArcadeActor,
  withChoice = false,
): ArcadeActionResolution {
  const type = table.get((args[0] ?? '').toLowerCase());
  if (!type) return { kind: 'unknown' };
  const choice = withChoice ? args[1] : undefined;
  return actionOf({
    type,
    playerJid: actor.playerJid,
    payload: { playerName: actor.playerName, ...(choice ? { choice } : {}) },
  });
}

function resolveWerewolfAction(args: readonly string[], actor: ArcadeActor): ArcadeActionResolution {
  const sub = (args[0] ?? '').toLowerCase();
  const type = WEREWOLF_SUB_ACTIONS.get(sub);
  if (!type) return { kind: 'unknown' };
  if (type === 'READY_TO_VOTE') {
    const force = (args[1] ?? '').toLowerCase() === 'force';
    const action: WerewolfAction = {
      type,
      playerJid: actor.playerJid,
      payload: { playerName: actor.playerName, ...(force ? { force: true } : {}) },
    };
    return actionOf(action);
  }
  const action: WerewolfAction = {
    type,
    playerJid: actor.playerJid,
    payload: { playerName: actor.playerName },
  };
  return actionOf(action);
}

/**
 * Maps a `!<game> <sub> [args]` command onto an explicit engine ActionType.
 * Returns `unknown` for subcommands that no engine understands (never guesses by uppercasing).
 */
export function resolveArcadeAction(
  gameType: ArcadeGameType,
  args: readonly string[],
  actor: ArcadeActor,
): ArcadeActionResolution {
  switch (gameType) {
    case 'uno':
      return resolveUnoAction(args, actor);
    case 'ludo':
      return resolveLudoAction(args, actor);
    case 'cash_and_guns':
      return resolveCashGunsAction(args, actor);
    case 'wordle':
      return resolveWordleAction(args, actor);
    case 'blackjack':
      return resolveSimpleAction(BLACKJACK_SUB_ACTIONS, args, actor);
    case 'lms_quiz':
      return resolveSimpleAction(LMS_SUB_ACTIONS, args, actor, true);
    case 'werewolf':
      return resolveWerewolfAction(args, actor);
  }
}

/** Per-game customConfig applied when the plugin opens a session from a chat command. */
function buildStartConfig(
  gameType: ArcadeGameType,
  timing: WerewolfPacingTiming,
): Record<string, unknown> | undefined {
  // Blackjack opens a lobby; hands are only dealt on `!bj deal` (START).
  if (gameType === 'blackjack') {
    return { autoStart: false };
  }
  if (gameType === 'werewolf') {
    return {
      useDawnTransition: true,
      ...(timing.minDiscussionMs !== undefined ? { minDiscussionMs: timing.minDiscussionMs } : {}),
    };
  }
  return undefined;
}

const START_SUBCOMMANDS: ReadonlySet<string> = new Set(['start', 'mulai', 'deal']);

export const ARCADE_GAME_GUIDES: Partial<Record<ArcadeGameType, (prefix: string) => string>> = {
  wordle: (p) => frameFun('Panduan Wordle', [
    '🟩 *WORDLE INDONESIA (KBBI)*',
    '',
    'Tebak kata rahasia 5 huruf baku dalam 6 kesempatan.',
    '',
    '• 🟩 *Hijau* : Huruf & posisi tepat',
    '• 🟨 *Kuning*: Huruf ada, posisi salah',
    '• ⬛ *Abu*   : Huruf tidak ada',
    '',
    '*Perintah:*',
    `• \`${p}wordle start\` — Mulai kata baru`,
    `• \`${p}wordle <kata>\` — Tebak kata (atau ketik langsung 5 huruf)`,
    `• \`${p}wordle board\` — Lihat papan tebakan`,
    `• \`${p}wordle cancel\` — Batalkan sesi`,
  ].join('\n'), { footer: true }),

  lms_quiz: (p) => frameFun('Panduan LMS Quiz', [
    '🧠 *LAST MAN STANDING (LMS QUIZ)*',
    '',
    'Kuis eliminasi massal. Soal di grup, jawab RAHASIA di DM bot.',
    '',
    '*Cara Main:*',
    `1. Buka kuis: \`${p}lms start\``,
    `2. Gabung: \`${p}lms join\``,
    `3. Mulai: \`${p}lms mulai\``,
    `4. Jawab di DM bot: ketik \`A\`, \`B\`, \`C\`, atau \`D\` di chat pribadi bot`,
    '',
    'Jawaban salah atau telat = langsung gugur.',
  ].join('\n'), { footer: true }),

  blackjack: (p) => frameFun('Panduan Blackjack', [
    '🃏 *BLACKJACK 21 (VS DEALER AI)*',
    '',
    'Dekati 21 tanpa lewat (bust). Blackjack bayar 3:2, dealer stand di 17.',
    '',
    '*Cara Main:*',
    `1. Buka meja: \`${p}bj start\``,
    `2. Gabung meja: \`${p}bj join\``,
    `3. Mulai deal: \`${p}bj deal\``,
    '',
    '*Aksi Saat Giliranmu:*',
    `• \`${p}bj hit\` (atau ketik \`hit\`) — Ambil 1 kartu`,
    `• \`${p}bj stand\` (atau ketik \`stand\`) — Tahan kartu`,
    `• \`${p}bj double\` (atau ketik \`double\`) — Gandakan taruhan & ambil 1 kartu terakhir`,
    '',
    'Aturan meja: shoe 2 dek, dealer peek natural, tanpa split / insurance / surrender.',
  ].join('\n'), { footer: true }),

  uno: (p) => frameFun('Panduan Uno', [
    '🎴 *KARTU UNO (108 KARTU)*',
    '',
    'Buang kartu yang cocok warna atau angka dengan kartu meja.',
    'Kartu tangan dikirim rahasia via DM oleh bot.',
    '',
    '*Cara Main:*',
    `• Buka meja: \`${p}uno start\` | Gabung: \`${p}uno join\` | Mulai: \`${p}uno mulai\``,
    `• *Buang kartu (di DM):* balas angka dari daftar tanganmu — contoh \`3\` (Wild: \`3 merah\`)`,
    `• *Di grup:* ketik \`draw\` (ambil kartu) atau \`pass\` (lewati giliran); tetap bisa \`${p}uno play R-5\``,
    `• \`${p}uno kartu\` — Minta ulang DM tangan kapan saja`,
    '',
    'Wild wajib pilih warna: `merah / kuning / hijau / biru`. Giliran 45 detik.',
  ].join('\n'), { footer: true }),

  cash_and_guns: (p) => frameFun('Panduan Cash & Guns', [
    '🔫 *CASH & GUNS (BLUFFING HEIST)*',
    '',
    'Game gertakan nodong & rebut jarahan.',
    'Pistol berisi 5 peluru kosong (CLICK) dan 3 peluru asli (BANG).',
    '',
    '*Ronde:*',
    `1. Lobi: \`${p}cng start\` | Gabung: \`${p}cng join\` | Mulai: \`${p}cng mulai\``,
    `2. *Fase Bidik (di DM)*: balas nomor target + peluru — contoh \`2 click\` atau \`2 bang\` (daftar target bernomor dikirim tiap ronde)`,
    `3. *Hak Istimewa Godfather (di DM)*: Godfather ronde ini (bergiliran, Ronde 1 = host) boleh memerintahkan 1 penembak ganti target — balas \`arahkan <nomor penembak> ke <nomor target baru>\` atau \`skip\` (30 detik, 1x per ronde). Godfather yang berdiri dapat potongan 10% jarahan di muka.`,
    `4. *Fase Nyali (di grup)*: ketik \`stand\` (tahan) atau \`duck\` (tiarap) saja — tanpa \`cng\``,
    '',
    'Kena 3 peluru BANG = gugur. Yang bertahan membagi jarahan.',
  ].join('\n'), { footer: true }),

  ludo: (p) => frameFun('Panduan Ludo', [
    '🔴 *LUDO KLASIK 4 WARNA*',
    '',
    'Kelilingi 52 petak jalur utama menuju garis akhir (langkah 56).',
    'Dadu 6 untuk keluar Base. Makan pion lawan untuk kirim balik ke Base.',
    '',
    '*Perintah:*',
    `• \`${p}ludo start\` — Buka meja | \`${p}ludo join\` — Gabung | \`${p}ludo mulai\` — Mulai`,
    `• \`${p}ludo roll\` (atau ketik \`kocok\` / \`roll\`) — Lempar dadu`,
    `• \`${p}ludo pion <1-4>\` — Gerakkan pion`,
  ].join('\n'), { footer: true }),

  werewolf: (p) => frameFun('Panduan Werewolf', [
    '🐺 *WEREWOLF V2 — 25 PERAN & 3 FAKSI*',
    '',
    'Permainan deduksi sosial untuk *5–16 pemain* (bot wajib admin grup).',
    '• *Warga Desa:* Warga Desa, Penerawang, Penjaga, Sherif, Wali Kota, Pelacak, Pemburu, Murid Penerawang, Sipir, Hakim, Ksatria, Penjebak, Umpan, Nelayan',
    '• *Serigala:* Serigala Biasa, Serigala Alfa (Amuk Darah: bunuh ganda), Terinfeksi (tidur lelap, berubah Malam 3), Serigala Gila',
    '• *Netral:* Badut, Algojo, Pembunuh Berantai, Penyintas, Pelayan, Penjudi, Serigala Tunggal',
    '',
    '*Alur Permainan:*',
    `1. Buka lobi: \`${p}ww start\` | Gabung: \`${p}ww join\` (atau ketik \`join\`)`,
    `2. Mulai: \`${p}ww start\` (kartu peran & aksi malam dikirim rahasia lewat *DM*)`,
    '3. Investigasi siang di grup (`siap vote` untuk percepat, `!ww reveal` / `reveal` untuk Wali Kota)',
    '4. Voting rahasia lewat *DM* (anonim & terkunci) → Upacara Penghargaan di akhir!',
    '',
    '*Aturan Arena:*',
    '• Penonton & pemain gugur dilarang chat selama permainan.',
    '• Media, stiker, pesan non-teks & forward dilarang bagi pemain (2× peringatan = eliminasi).',
    '',
    '*Perintah Lain:*',
    `• \`${p}ww status\` — Lihat fase & daftar pemain hidup`,
    `• \`${p}ww stop\` — Hentikan sesi aktif (host / admin grup / owner)`,
  ].join('\n'), { footer: true }),
};

interface ArenaGroupTracker {
  gameId?: string;
  processedDeadJids: Set<string>;
  mediaWarnCounts: Map<string, number>;
  spectatorDmCooldowns: Map<string, number>;
  spectatorViolations: Array<{ senderKey: string; at: number }>;
  lastCollectiveReminderAt: number;
  cachedOrdinaryAdmins: Set<string>;
  minDiscussionTimerScheduledForDay: number | null;
}

function createArenaGroupTracker(gameId?: string): ArenaGroupTracker {
  return {
    gameId,
    processedDeadJids: new Set(),
    mediaWarnCounts: new Map(),
    spectatorDmCooldowns: new Map(),
    spectatorViolations: [],
    lastCollectiveReminderAt: 0,
    cachedOrdinaryAdmins: new Set(),
    minDiscussionTimerScheduledForDay: null,
  };
}

export function createArcadePlugin(
  whatsapp: WhatsAppPort,
  options: ArcadePluginOptions = {},
): Plugin {
  if (options.service) {
    sharedService = options.service;
  }

  const timing: WerewolfPacingTiming = {
    ...DEFAULT_WEREWOLF_PACING_TIMING,
    ...(options.werewolfTiming ?? {}),
  };

  let gatekeeperRef: GatekeeperService | undefined;
  let loggerRef: PluginContext['logger'] | undefined;
  let moderationSuiteRef: GroupModerationSuiteService | undefined = options.moderationSuite;
  const rawJidByNormalized = new Map<string, string>();
  const arenaTrackers = new Map<string, ArenaGroupTracker>();

  const getArenaTracker = (groupJid: string, gameId?: string): ArenaGroupTracker => {
    let tracker = arenaTrackers.get(groupJid);
    if (!tracker) {
      tracker = createArenaGroupTracker(gameId);
      arenaTrackers.set(groupJid, tracker);
    } else if (gameId && !tracker.gameId) {
      tracker.gameId = gameId;
    }
    return tracker;
  };

  const resetArenaTracker = (groupJid: string, expectedGameId?: string): void => {
    if (expectedGameId) {
      const existing = arenaTrackers.get(groupJid);
      if (existing && existing.gameId && existing.gameId !== expectedGameId) {
        return;
      }
    }
    arenaTrackers.delete(groupJid);
  };

  const getModerationSuite = (svc: ArcadeService): GroupModerationSuiteService | undefined => {
    return moderationSuiteRef ?? svc.getModerationSuite();
  };

  const collectAliases = (rawJid?: string): string[] => {
    if (!rawJid) return [];
    const out = new Set<string>();
    const add = (val?: string) => {
      const clean = (val || '').trim();
      if (!clean) return;
      out.add(clean);
      const norm = normalizeWhatsAppUserJid(clean);
      if (norm) out.add(norm);
    };
    add(rawJid);
    if (gatekeeperRef) {
      for (const alias of gatekeeperRef.getIdentityAliases(rawJid)) {
        add(alias);
      }
    }
    return [...out];
  };

  const sameUserViaAliases = (jidA?: string, jidB?: string): boolean => {
    if (!jidA || !jidB) return false;
    if (isSameJid(jidA, jidB)) return true;
    const aliasesA = collectAliases(jidA);
    const aliasesB = collectAliases(jidB);
    return aliasesA.some((a) => aliasesB.some((b) => isSameJid(a, b)));
  };

  const rememberAndResolvePlayerJid = (rawJid?: string): string => {
    if (!rawJid) return '';
    const norm = normalizeWhatsAppUserJid(rawJid);
    if (gatekeeperRef) {
      const aliases = gatekeeperRef.getIdentityAliases(rawJid);
      const phoneAlias = aliases.find((a) => a.endsWith('@s.whatsapp.net'));
      if (phoneAlias) {
        rawJidByNormalized.set(normalizeWhatsAppUserJid(phoneAlias), phoneAlias);
        return normalizeWhatsAppUserJid(phoneAlias);
      }
    }
    if (rawJid.endsWith('@lid')) {
      rawJidByNormalized.set(norm, rawJid);
    } else {
      rawJidByNormalized.set(norm, norm);
    }
    return norm;
  };

  const resolveDmRecipientJid = (jid: string): string => {
    if (gatekeeperRef) {
      const aliases = gatekeeperRef.getIdentityAliases(jid);
      const phoneAlias = aliases.find((a) => a.endsWith('@s.whatsapp.net'));
      if (phoneAlias) return phoneAlias;
    }
    return rawJidByNormalized.get(normalizeWhatsAppUserJid(jid)) ?? jid;
  };

  const isBotGroupAdmin = (
    metadata: WhatsAppGroupMetadata,
    activeWhatsapp: WhatsAppPort,
  ): boolean => {
    const botCandidates = [
      ...collectAliases(activeWhatsapp.userJid),
      ...collectAliases(activeWhatsapp.userLid),
    ];
    if (botCandidates.length === 0) return false;
    if (metadata.ownerJid && botCandidates.some((b) => isSameJid(metadata.ownerJid!, b))) {
      return true;
    }
    return metadata.participants.some(
      (p) =>
        (p.role === 'admin' || p.role === 'superadmin') &&
        botCandidates.some((b) => sameUserViaAliases(p.jid, b)),
    );
  };

  const verifyWerewolfPreFlightAdmin = async (
    chatJid: string,
    activeWhatsapp: WhatsAppPort,
  ): Promise<{ ok: true; metadata: WhatsAppGroupMetadata } | { ok: false; error: string }> => {
    if (!chatJid.endsWith('@g.us')) {
      return {
        ok: false,
        error: '🐺 Game *Werewolf* hanya dapat dimainkan di dalam grup WhatsApp.',
      };
    }
    if (typeof activeWhatsapp.getGroupMetadata !== 'function') {
      return {
        ok: false,
        error:
          '⚠️ Gagal memeriksa izin admin grup. Pastikan bot terhubung sebagai *Admin Grup* untuk memulai Werewolf.',
      };
    }
    let metadata: WhatsAppGroupMetadata;
    try {
      metadata = await activeWhatsapp.getGroupMetadata(chatJid);
    } catch {
      return {
        ok: false,
        error:
          '⚠️ Info grup sedang tidak dapat diambil. Pastikan bot adalah *Admin Grup* dan coba lagi sebentar.',
      };
    }
    if (!isBotGroupAdmin(metadata, activeWhatsapp)) {
      return {
        ok: false,
        error:
          '⚠️ Bot wajib menjadi *Admin Grup* untuk memulai Werewolf v2 (diperlukan untuk mengunci grup saat malam/voting, menjaga arena, dan mengelola pemain gugur). Jadikan bot admin dulu lalu coba lagi!',
      };
    }
    return { ok: true, metadata };
  };

  const getBotIdentityList = (activeWhatsapp: WhatsAppPort): string[] => [
    ...collectAliases(activeWhatsapp.userJid),
    ...collectAliases(activeWhatsapp.userLid),
  ];

  const getOrdinaryAdminJids = (
    metadata: WhatsAppGroupMetadata,
    activeWhatsapp: WhatsAppPort,
  ): string[] => {
    const botIds = getBotIdentityList(activeWhatsapp);
    return metadata.participants
      .filter(
        (p) =>
          p.role === 'admin' &&
          !botIds.some((b) => sameUserViaAliases(p.jid, b)),
      )
      .map((p) => p.jid);
  };

  const getAllAdminJids = (metadata: WhatsAppGroupMetadata): string[] => {
    const admins = metadata.participants
      .filter((p) => p.role === 'admin' || p.role === 'superadmin')
      .map((p) => p.jid);
    if (metadata.ownerJid) admins.push(metadata.ownerJid);
    return Array.from(new Set(admins));
  };

  /**
   * Promote-ulang darurat (race pembatalan). Mengembalikan JID yang GAGAL
   * terkonfirmasi dipromote (status bukan ok/200, hasil kosong, atau
   * exception) agar pemanggil tetap mencatatnya di recovery — bukan
   * menganggapnya beres.
   */
  const promoteBackImmediately = async (
    groupJid: string,
    jids: readonly string[],
    activeWhatsapp: WhatsAppPort,
  ): Promise<string[]> => {
    if (jids.length === 0) return [];
    if (!activeWhatsapp.groupParticipantsUpdate) return [...jids];
    try {
      const results = await activeWhatsapp.groupParticipantsUpdate(groupJid, jids, 'promote');
      if (Array.isArray(results) && results.length > 0) {
        const okSet = new Set(
          results
            .filter((r) => r.status === 'ok' || r.status === '200')
            .map((r) => r.participantJid),
        );
        return jids.filter(
          (jid) => ![...okSet].some((ok) => sameUserViaAliases(ok, jid)),
        );
      }
      return [...jids];
    } catch {
      const failed: string[] = [];
      for (const jid of jids) {
        try {
          const results = await activeWhatsapp.groupParticipantsUpdate(groupJid, [jid], 'promote');
          if (
            !Array.isArray(results) ||
            results.length === 0 ||
            (results[0]?.status !== 'ok' && results[0]?.status !== '200')
          ) {
            failed.push(jid);
          }
        } catch {
          failed.push(jid);
        }
      }
      return failed;
    }
  };

  const demoteOrdinaryAdmins = async (
    groupJid: string,
    targetJids: readonly string[],
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
    expectedGameId: string,
    expectedGeneration?: number,
  ): Promise<string[]> => {
    const isStillActiveMatch = (): boolean => {
      const cur = svc.getActiveSession(groupJid);
      if (!cur || cur.gameId !== expectedGameId) return false;
      if (expectedGeneration !== undefined && !svc.isSessionGenerationCurrent(groupJid, expectedGeneration)) {
        return false;
      }
      return true;
    };

    if (!isStillActiveMatch()) return [];

    const existingDemoted = svc.getWerewolfRecovery(groupJid)?.demotedAdminJids ?? [];
    const toDemote = Array.from(new Set(targetJids)).filter(
      (jid) => jid && !existingDemoted.some((d) => sameUserViaAliases(d, jid)),
    );
    if (toDemote.length === 0 || !activeWhatsapp.groupParticipantsUpdate) return [];

    // A5: persist NIAT demote sebelum aksi WhatsApp. Crash/restart di
    // tengah demote tidak boleh menghilangkan daftar admin yang harus
    // dipromote ulang. Bila niat tidak bisa dicatat untuk game ini,
    // jangan demote sama sekali.
    const intent = svc.addWerewolfDemotedAdmins(groupJid, toDemote, expectedGameId);
    if (!intent) return [];

    let succeeded: string[] = [];
    try {
      const results = await activeWhatsapp.groupParticipantsUpdate(groupJid, toDemote, 'demote');
      if (Array.isArray(results) && results.length > 0) {
        succeeded = results
          .filter((r) => r.status === 'ok' || r.status === '200')
          .map((r) => r.participantJid);
      }
      // Hasil kosong = tidak terkonfirmasi, bukan sukses.
    } catch {
      for (const jid of toDemote) {
        if (!isStillActiveMatch()) break;
        try {
          const results = await activeWhatsapp.groupParticipantsUpdate(groupJid, [jid], 'demote');
          if (
            Array.isArray(results) &&
            results.length > 0 &&
            (results[0]?.status === 'ok' || results[0]?.status === '200')
          ) {
            succeeded.push(jid);
          }
        } catch {
          // Graceful skip if WhatsApp rejects demotion for a participant.
        }
      }
    }

    // Rekonsiliasi niat: yang demote-nya ditolak tidak pernah kehilangan
    // admin, jadi harus keluar dari daftar promote-ulang (restore yang
    // mempromosikannya justru memberi admin ke member biasa).
    const failedDemote = toDemote.filter(
      (jid) => !succeeded.some((ok) => sameUserViaAliases(ok, jid)),
    );
    if (failedDemote.length > 0) {
      svc.removeWerewolfDemotedAdmins(groupJid, failedDemote, expectedGameId);
    }

    if (succeeded.length === 0) return [];

    // #6: sesi dibatalkan/diganti saat demote in-flight: promote ulang
    // sekarang juga. Yang gagal terkonfirmasi tetap dicatat di recovery
    // (wasClosedBefore true agar restore berikutnya tidak membuka grup
    // yang bukan urusan game ini) untuk retry promote; yang berhasil
    // dibuang dari record agar tidak ada promote basi.
    if (!isStillActiveMatch()) {
      const failedPromote = await promoteBackImmediately(groupJid, succeeded, activeWhatsapp);
      const currentSession = svc.getActiveSession(groupJid);
      const currentRecord = svc.getWerewolfRecovery(groupJid);
      if (
        failedPromote.length > 0 &&
        (!currentSession || currentSession.gameId === expectedGameId) &&
        (!currentRecord || currentRecord.gameId === expectedGameId)
      ) {
        svc.saveWerewolfRecovery({
          groupJid,
          gameId: expectedGameId,
          wasClosedBefore: true,
          originalAdminJids: failedPromote,
          demotedAdminJids: failedPromote,
          lastPhase: 'cancelled',
        });
      } else if (failedPromote.length === 0) {
        svc.removeWerewolfDemotedAdmins(groupJid, succeeded, expectedGameId);
      }
      return [];
    }

    return succeeded;
  };

  const lockGroup = async (groupJid: string, activeWhatsapp: WhatsAppPort): Promise<void> => {
    if (!activeWhatsapp.groupSettingUpdate) return;
    try {
      await activeWhatsapp.groupSettingUpdate(groupJid, 'announcement');
    } catch {
      // Fail-soft if bot lost admin mid-match.
    }
  };

  const unlockGroup = async (groupJid: string, activeWhatsapp: WhatsAppPort): Promise<void> => {
    if (!activeWhatsapp.groupSettingUpdate) return;
    try {
      await activeWhatsapp.groupSettingUpdate(groupJid, 'not_announcement');
    } catch {
      // Fail-soft if bot lost admin mid-match.
    }
  };

  const sendBeat = async (
    groupJid: string,
    text: string,
    activeWhatsapp: WhatsAppPort,
    opts?: {
      bannerAsset?: string;
      imageBuffer?: Buffer;
      mentions?: readonly string[];
      delayMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<boolean> => {
    const signal = opts?.signal;
    if (signal?.aborted) return false;

    try {
      await activeWhatsapp.sendPresenceUpdate?.(groupJid, 'composing');
    } catch {
      // Presence is best-effort.
    }

    const delayMs = opts?.delayMs ?? 0;
    if (delayMs > 0) {
      const ok = await abortableSleep(delayMs, signal);
      if (!ok) return false;
    }
    if (signal?.aborted) return false;

    const cleanMentions = (opts?.mentions ?? []).filter((j) => j && !j.startsWith('bot:'));
    const mentionsOpt = cleanMentions.length > 0 ? cleanMentions : undefined;

    if (opts?.imageBuffer && activeWhatsapp.sendMedia) {
      try {
        await activeWhatsapp.sendMedia(groupJid, {
          kind: 'image',
          data: new Uint8Array(opts.imageBuffer),
          mimeType: 'image/png',
          caption: text,
          mentions: mentionsOpt,
        });
        return true;
      } catch {
        // Fall back to text if media send fails.
      }
    }

    const staticBanner = loadStaticBannerAsset(opts?.bannerAsset);
    if (staticBanner && activeWhatsapp.sendMedia) {
      try {
        await activeWhatsapp.sendMedia(groupJid, {
          kind: 'image',
          data: new Uint8Array(staticBanner),
          mimeType: 'image/jpeg',
          caption: text,
          mentions: mentionsOpt,
        });
        return true;
      } catch {
        // Fall back to text if media send fails.
      }
    }

    if (activeWhatsapp.sendText && text) {
      try {
        await activeWhatsapp.sendText(groupJid, text, mentionsOpt ? { mentions: mentionsOpt } : undefined);
      } catch {
        // Swallow transport errors so pacing never throws unhandled.
      }
    }
    return true;
  };

  const sendSingleDmWithSilentRetry = async (
    dm: WerewolfDirectMessage,
    activeWhatsapp: WhatsAppPort,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (signal?.aborted) return false;
    const dmTarget = resolveDmRecipientJid(dm.recipientJid);
    const dmBanner = loadStaticBannerAsset(dm.imageAsset);

    const attempt = async (): Promise<void> => {
      if (dmBanner && activeWhatsapp.sendMedia) {
        try {
          await activeWhatsapp.sendMedia(
            dmTarget,
            {
              kind: 'image',
              data: new Uint8Array(dmBanner),
              mimeType: 'image/jpeg',
              caption: dm.text,
            },
            { priority: 'low' },
          );
          return;
        } catch {
          if (activeWhatsapp.sendText) {
            await activeWhatsapp.sendText(dmTarget, dm.text, { priority: 'low' });
            return;
          }
          throw new Error('DM media and text fallback failed');
        }
      }
      if (activeWhatsapp.sendText) {
        await activeWhatsapp.sendText(dmTarget, dm.text, { priority: 'low' });
      }
    };

    try {
      await attempt();
      return true;
    } catch {
      // Retry diam-diam 1x; kegagalan final ditangani pemanggil (W-M4:
      // dicatat + diumumkan sekali per pemain per game, tanpa isi DM).
      const ok = await abortableSleep(timing.roleDmRetryDelayMs, signal);
      if (!ok) return false;
      try {
        await attempt();
        return true;
      } catch {
        return false;
      }
    }
  };

  // W-M4: pengumuman DM gagal dibatasi sekali per pemain per game agar
  // grup tidak di-spam tiap fase, tapi kegagalan tidak lagi hilang diam-diam.
  const dmFailureAnnounced = new Map<string, { gameId: string; recipients: Set<string> }>();

  const notifyWerewolfDmFailure = async (
    dm: WerewolfDirectMessage,
    activeWhatsapp: WhatsAppPort,
    groupJid?: string,
  ): Promise<void> => {
    const svc = getSharedService(options);
    const session = groupJid ? svc.getActiveSession(groupJid) : undefined;
    const state =
      session?.gameType === 'werewolf' ? (session.state as WerewolfState) : undefined;
    const player = state?.players.find((pl) => sameUserViaAliases(pl.jid, dm.recipientJid));
    // Log tanpa JID mentah / isi DM / peran — cukup penanda kursi pemain.
    loggerRef?.warn(
      { event: 'werewolf_dm_delivery_failed', seat: player?.seat },
      'DM Werewolf gagal terkirim setelah retry',
    );
    if (!groupJid || !session || session.gameType !== 'werewolf') return;
    let tracker = dmFailureAnnounced.get(groupJid);
    if (!tracker || tracker.gameId !== session.gameId) {
      tracker = { gameId: session.gameId, recipients: new Set<string>() };
      dmFailureAnnounced.set(groupJid, tracker);
    }
    const recipientKey = player?.jid ?? dm.recipientJid;
    if (tracker.recipients.has(recipientKey)) return;
    tracker.recipients.add(recipientKey);
    const who = player ? `*#${player.seat} ${player.name}*` : 'seorang pemain';
    await sendBeat(
      groupJid,
      [
        '📩 *DM TIDAK TERKIRIM*',
        `DM rahasia untuk ${who} gagal terkirim setelah dicoba ulang. Isi DM tidak diumumkan di sini.`,
        'Pemain tersebut: periksa pengaturan privasi / blokir bot, lalu kirim `ww kartu` lewat DM ke bot untuk meminta ulang kartu peranmu.',
      ].join('\n'),
      activeWhatsapp,
      { mentions: player ? [player.jid] : undefined, delayMs: 0 },
    );
  };

  const sendSequentialDms = async (
    dms: readonly WerewolfDirectMessage[] | undefined,
    activeWhatsapp: WhatsAppPort,
    delayMs: number,
    signal?: AbortSignal,
    notifyGroupJid?: string,
  ): Promise<boolean> => {
    if (!dms || dms.length === 0) return !signal?.aborted;
    const failed: WerewolfDirectMessage[] = [];
    for (let i = 0; i < dms.length; i += 1) {
      if (signal?.aborted) return false;
      const ok = await sendSingleDmWithSilentRetry(dms[i], activeWhatsapp, signal);
      if (!ok && !signal?.aborted) failed.push(dms[i]);
      if (i < dms.length - 1 && delayMs > 0) {
        const slept = await abortableSleep(delayMs, signal);
        if (!slept) return false;
      }
    }
    if (signal?.aborted) return false;
    // Kegagalan DM tidak menghentikan fase: catat + beri tahu grup sekali
    // per pemain per game (W-M4), permainan tetap lanjut ke timer fase.
    for (const dm of failed) {
      await notifyWerewolfDmFailure(dm, activeWhatsapp, notifyGroupJid);
    }
    return !signal?.aborted;
  };

  const syncDeadWerewolfPlayers = async (
    groupJid: string,
    state: WerewolfState,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
    expectedGeneration?: number,
  ): Promise<WerewolfPlayer[]> => {
    const activeSession = svc.getActiveSession(groupJid);
    if (!activeSession || activeSession.gameId !== state.gameId) return [];
    if (
      expectedGeneration !== undefined &&
      !svc.isSessionGenerationCurrent(groupJid, expectedGeneration)
    ) {
      return [];
    }

    const tracker = getArenaTracker(groupJid, state.gameId);
    const newlyDead = state.players.filter(
      (p) => p.isEliminated && !tracker.processedDeadJids.has(p.jid),
    );
    if (newlyDead.length === 0) return [];

    const suite = getModerationSuite(svc);
    let currentOrdinaryAdmins: string[] = Array.from(tracker.cachedOrdinaryAdmins);
    if (typeof activeWhatsapp.getGroupMetadata === 'function') {
      try {
        const metadata = await activeWhatsapp.getGroupMetadata(groupJid);
        currentOrdinaryAdmins = getOrdinaryAdminJids(metadata, activeWhatsapp);
        tracker.cachedOrdinaryAdmins = new Set(currentOrdinaryAdmins);
      } catch {
        // Fall back to cached ordinary admins from match start.
      }
    }

    if (
      svc.getActiveSession(groupJid)?.gameId !== state.gameId ||
      (expectedGeneration !== undefined &&
        !svc.isSessionGenerationCurrent(groupJid, expectedGeneration))
    ) {
      return [];
    }

    const toDemote: string[] = [];
    for (const dead of newlyDead) {
      tracker.processedDeadJids.add(dead.jid);
      if (suite) {
        try {
          suite.muteForSystem(groupJid, dead.jid, 'system:werewolf:dead', timing.deadMuteDurationMs);
        } catch {
          // Fail-soft on mute write.
        }
      }
      const matchedAdminJid = currentOrdinaryAdmins.find((adminJid) =>
        sameUserViaAliases(adminJid, dead.jid),
      );
      if (matchedAdminJid) {
        toDemote.push(matchedAdminJid);
      }
    }

    if (toDemote.length > 0) {
      await demoteOrdinaryAdmins(
        groupJid,
        toDemote,
        activeWhatsapp,
        svc,
        state.gameId,
        expectedGeneration,
      );
    }

    return newlyDead;
  };

  const shouldSchedulePhaseTimers = (svc: ArcadeService): boolean => {
    return timing.enablePhaseTimers ?? svc.isAutoTimersEnabled();
  };

  const findWerewolfPlayerByAliases = (
    state: WerewolfState,
    rawSenderJid: string,
  ): WerewolfPlayer | undefined => {
    return state.players.find((p) => sameUserViaAliases(p.jid, rawSenderJid));
  };

  const formatAwardCaption = (award: WerewolfAwardResult, index: number, total: number): string => {
    const tierBadge =
      award.tier === 'mythic'
        ? '★ MYTHIC AWARD'
        : award.tier === 'gold'
          ? '✦ GOLD AWARD'
          : award.tier === 'silver'
            ? '◆ SILVER AWARD'
            : '● BRONZE AWARD';
    return [
      `🏅 *WEREWOLF AWARD (${index + 1}/${total}) — ${tierBadge}*`,
      `*${award.title}*`,
      `Penerima: ${formatMentionTag(award.recipientJid)} (${award.recipientName}) • *${award.roleLabel}*`,
      `_${award.description}_`,
      `📊 ${award.statLine}`,
    ].join('\n');
  };

  // --------------------------------------------------------------------------
  // WEREWOLF V2 SEQUENTIAL PACING RUNNERS
  // --------------------------------------------------------------------------

  const runEpilogueAndAwardSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    epilogueOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
    opts?: { skipInitialBroadcast?: boolean },
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    const epilogueState = epilogueOut.result?.state as WerewolfState | undefined;
    if (!epilogueState) return;

    await lockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 1. Epilogue win beat (3.5s, CLOSED)
    if (!opts?.skipInitialBroadcast && epilogueOut.result?.broadcastMessage) {
      const sent = await sendBeat(groupJid, epilogueOut.result.broadcastMessage, activeWhatsapp, {
        bannerAsset: epilogueOut.result.bannerAsset,
        mentions: epilogueOut.result.mentions,
        delayMs: timing.epilogueBeatMs,
        signal,
      });
      if (!sent || !svc.isSessionGenerationCurrent(groupJid, generation)) return;
    } else {
      const ok = await abortableSleep(timing.epilogueBeatMs, signal);
      if (!ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;
    }

    // 2. Transition epilogue_win -> award_ceremony
    const startAwardsOut = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type: 'START_AWARDS', playerJid: epilogueState.hostJid },
    });
    if (!startAwardsOut.result?.success || !svc.isSessionGenerationCurrent(groupJid, generation)) {
      return;
    }

    const awardState = startAwardsOut.result.state as WerewolfState;
    const awards = computeWerewolfAwards(buildWerewolfAwardInput(awardState));

    if (awards.length > 0) {
      const introSent = await sendBeat(
        groupJid,
        `🏅 *UPACARA PENGHARGAAN WEREWOLF*\nMempersembahkan *${awards.length} penghargaan* untuk aksi paling berkesan malam ini...`,
        activeWhatsapp,
        { delayMs: Math.min(timing.awardBeatMs, 2_000), signal },
      );
      if (!introSent || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

      for (let i = 0; i < awards.length; i += 1) {
        if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
        const award = awards[i];
        let pngBuffer: Buffer | undefined;
        try {
          pngBuffer = await renderWerewolfAwardPng(award, { whatsapp: activeWhatsapp });
        } catch {
          pngBuffer = undefined;
        }
        if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

        const caption = formatAwardCaption(award, i, awards.length);
        const sent = await sendBeat(groupJid, caption, activeWhatsapp, {
          imageBuffer: pngBuffer,
          mentions: [award.recipientJid],
          delayMs: timing.awardBeatMs,
          signal,
        });
        if (!sent || !svc.isSessionGenerationCurrent(groupJid, generation)) return;
      }
    }

    // 3. Transition award_ceremony -> finished (full role reveal & chronology)
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const expectedGameId = awardState.gameId;
    const finishOut = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type: 'FINISH_CEREMONY', playerJid: awardState.hostJid },
    });

    // #6: Abort immediately if session was cancelled right before FINISH_CEREMONY
    if (!finishOut.handled || !finishOut.result?.success) return;

    if (finishOut.result.broadcastMessage) {
      // Session is now finished & removed from svc.sessions, so send final reveal unless a new game already started
      const newerSession = svc.getActiveSession(groupJid);
      if (!newerSession || newerSession.gameId === expectedGameId) {
        await sendBeat(groupJid, finishOut.result.broadcastMessage, activeWhatsapp, {
          bannerAsset: finishOut.result.bannerAsset,
          mentions: finishOut.result.mentions,
          delayMs: Math.min(timing.epilogueBeatMs, 2_000),
        });
      }
    }

    // 4. Final cleanup guarded by expectedGameId so a newly opened session is never corrupted
    resetArenaTracker(groupJid, expectedGameId);
    await svc.restoreWerewolfGroup(groupJid, activeWhatsapp, { expectedGameId });
  };

  const runNightSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    nightOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = nightOut.result?.state as WerewolfState | undefined;
    if (!state || state.status !== 'night') return;

    await lockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    const nightDurationMs = state.day <= 1 ? timing.night1TimeoutMs : timing.nightNTimeoutMs;
    const nightSec = Math.max(1, Math.round(nightDurationMs / 1000));
    const aliveCount = getAliveWerewolfPlayers(state).length;
    const nightCaption = [
      `🌙 *MALAM KE-${state.day} TIBA* (${aliveCount} warga hidup)`,
      'Kabut pekat menyelimuti desa. Pintu-pintu dikunci rapat saat para pemburu malam mulai bergerak...',
      `📩 Peran aktif malam — kirim aksimu lewat *DM pribadi* (*${nightSec} detik* dimulai setelah semua DM terkirim)!`,
    ].join('\n');

    const sentBanner = await sendBeat(groupJid, nightCaption, activeWhatsapp, {
      bannerAsset: WEREWOLF_BANNERS.night,
      delayMs: Math.min(timing.dawnBeatMs, 1_500),
      signal,
    });
    if (!sentBanner || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Send night DM prompts sequentially (1.0s/player)
    const dmsOk = await sendSequentialDms(
      nightOut.result?.directMessages,
      activeWhatsapp,
      timing.nightDmDelayMs,
      signal,
        groupJid,
    );
    if (!dmsOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Start night timer AFTER prompts finish (50s N1 / 60s N2+)
    if (shouldSchedulePhaseTimers(svc)) {
      svc.registerSessionSubTimer(groupJid, nightDurationMs, async () => {
        const cur = svc.getActiveSession(groupJid);
        if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'night') return;
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_NIGHT', playerJid: cur.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'night', resolved, activeWhatsapp, groupJid);
      });
    }
  };

  const runHunterShotSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    hunterOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = hunterOut.result?.state as WerewolfState | undefined;
    if (!state || state.status !== 'hunter_shot') return;

    // 1. Umumkan kematian + tembakan (fajar/tally sudah termasuk di broadcast)
    if (hunterOut.result?.broadcastMessage) {
      const sent = await sendBeat(groupJid, hunterOut.result.broadcastMessage, activeWhatsapp, {
        bannerAsset: hunterOut.result.bannerAsset ?? WEREWOLF_BANNERS.kill,
        mentions: hunterOut.result.mentions,
        delayMs: Math.min(timing.dawnBeatMs, 1_500),
        signal,
      });
      if (!sent || !svc.isSessionGenerationCurrent(groupJid, generation)) return;
    }

    // 2. Kirim DM info malam + prompt tembakan Pemburu
    const dmsOk = await sendSequentialDms(
      hunterOut.result?.directMessages,
      activeWhatsapp,
      0,
      signal,
        groupJid,
    );
    if (!dmsOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // 3. Timer: timeout = tidak ada tembakan → RESOLVE_HUNTER_SHOT
    if (shouldSchedulePhaseTimers(svc)) {
      svc.registerSessionSubTimer(groupJid, timing.hunterShotTimeoutMs, async () => {
        const cur = svc.getActiveSession(groupJid);
        if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'hunter_shot') return;
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_HUNTER_SHOT', playerJid: cur.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'hunter_shot', resolved, activeWhatsapp, groupJid);
      });
    }
  };

  const runDayInvestigationSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    dayOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
    deliverDirectMessages = true,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = dayOut.result?.state as WerewolfState | undefined;
    if (!state || state.status !== 'day_investigation') return;

    await unlockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // W-H2: kirim DM pengingat Fisherman (dibangun engine di
    // enterDayInvestigationPhase) SEBELUM broadcast — di jalur
    // useDawnTransition:true DM ini tidak terkirim di tempat lain.
    // Pemanggil dari jalur false (sudah terkirim sebagai bagian DM fajar di
    // langkah 1 runDawnTransitionSequence) memanggil dengan
    // deliverDirectMessages=false agar tidak terkirim dua kali.
    if (deliverDirectMessages) {
      const dmsOk = await sendSequentialDms(dayOut.result?.directMessages, activeWhatsapp, 0, signal, groupJid);
      if (!dmsOk || !svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    }

    const aliveCount = getAliveWerewolfPlayers(state).length;
    const discussionMs =
      aliveCount <= 6
        ? timing.dayDiscussionSmallMs
        : aliveCount <= 10
          ? timing.dayDiscussionMediumMs
          : timing.dayDiscussionLargeMs;
    const discussionSec = Math.max(1, Math.round(discussionMs / 1000));

    const broadcastText = (dayOut.result?.broadcastMessage || '').replace(
      /INVESTIGASI SIANG \(\d+ detik\)/,
      `INVESTIGASI SIANG (${discussionSec} detik)`,
    );

    const sent = await sendBeat(groupJid, broadcastText, activeWhatsapp, {
      bannerAsset: dayOut.result?.bannerAsset,
      mentions: dayOut.result?.mentions,
      delayMs: Math.min(timing.dawnBeatMs, 1_500),
      signal,
    });
    if (!sent || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    if (shouldSchedulePhaseTimers(svc)) {
      if (discussionMs > timing.dayDiscussionWarningBeforeMs && timing.dayDiscussionWarningBeforeMs > 0) {
        const warnAfterMs = discussionMs - timing.dayDiscussionWarningBeforeMs;
        const warnSec = Math.max(1, Math.round(timing.dayDiscussionWarningBeforeMs / 1000));
        svc.registerSessionSubTimer(groupJid, warnAfterMs, async () => {
          const cur = svc.getActiveSession(groupJid);
          if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'day_investigation') return;
          await sendBeat(
            groupJid,
            `⏳ *${warnSec} detik tersisa!* Segera selesaikan investigasi sebelum kotak suara rahasia (DM) dibuka.`,
            activeWhatsapp,
            { delayMs: 0, signal: cur.abortController.signal },
          );
        });
      }

      svc.registerSessionSubTimer(groupJid, discussionMs, async () => {
        const cur = svc.getActiveSession(groupJid);
        if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'day_investigation') return;
        const openOut = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'OPEN_VOTE', playerJid: cur.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'day_investigation', openOut, activeWhatsapp, groupJid);
      });
    }
  };

  const runDawnTransitionSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    nightResolvedOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = nightResolvedOut.result?.state as WerewolfState | undefined;
    if (!state) return;

    // 1. Deliver night info DMs (confirm + Seer aura + Tracker + Executioner->Jester)
    await sendSequentialDms(
      nightResolvedOut.result?.directMessages,
      activeWhatsapp,
      Math.min(timing.nightDmDelayMs, 500),
      signal,
        groupJid,
    );
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 2. Mute & auto-demote newly eliminated players
    await syncDeadWerewolfPlayers(groupJid, state, activeWhatsapp, svc, generation);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 3. Beat 1: Dawn suspense
    const beat1Ok = await sendBeat(
      groupJid,
      `🌅 *Fajar Hari ke-${state.day} menyingsing...* Kabut malam perlahan memudar dari jalanan desa.`,
      activeWhatsapp,
      { delayMs: timing.dawnBeatMs, signal },
    );
    if (!beat1Ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // 4. Win Check A already triggered -> epilogue_win!
    if (state.status === 'epilogue_win') {
      await runEpilogueAndAwardSequence(
        groupJid,
        generation,
        signal,
        nightResolvedOut,
        activeWhatsapp,
        svc,
      );
      return;
    }

    // 5. Beat 2: Death reveal / quiet morning
    const beat2Ok = await sendBeat(
      groupJid,
      nightResolvedOut.result?.broadcastMessage || `☀️ *Fajar Hari ke-${state.day} tiba.*`,
      activeWhatsapp,
      {
        bannerAsset: nightResolvedOut.result?.bannerAsset,
        mentions: nightResolvedOut.result?.mentions,
        delayMs: timing.dawnBeatMs,
        signal,
      },
    );
    if (!beat2Ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // 6. If in dawn_transition, advance to day_investigation
    if (state.status === 'dawn_transition') {
      const dayOut = await svc.dispatchAction({
        groupJid,
        renderPng: false,
        action: { type: 'ADVANCE_DAWN', playerJid: state.hostJid },
      });
      if (dayOut.result?.success && svc.isSessionGenerationCurrent(groupJid, generation)) {
        await runDayInvestigationSequence(groupJid, generation, signal, dayOut, activeWhatsapp, svc);
      }
      return;
    }

    // Fallback if engine went straight to day_investigation (useDawnTransition=false).
    // DMs already delivered as part of the dawn DMs (step 1 above), so skip
    // re-sending here (W-H2: deliverDirectMessages=false).
    if (state.status === 'day_investigation') {
      await runDayInvestigationSequence(groupJid, generation, signal, nightResolvedOut, activeWhatsapp, svc, false);
    }
  };

  const runDayVoteDmSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    voteOpenOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = voteOpenOut.result?.state as WerewolfState | undefined;
    if (!state || state.status !== 'day_vote_dm') return;

    await lockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    const aliveCount = getAliveWerewolfPlayers(state).length;
    const voteTimerMs =
      timing.voteTimeoutBaseMs + Math.min(15_000, aliveCount * timing.voteCompensationPerPlayerMs);
    const voteSec = Math.max(1, Math.round(timing.voteTimeoutBaseMs / 1000));

    const announceText = (voteOpenOut.result?.broadcastMessage || '').replace(
      /\(\*\d+ detik\*\)/,
      `(*${voteSec} detik* + kompensasi DM)`,
    );

    const sentAnnounce = await sendBeat(groupJid, announceText, activeWhatsapp, {
      bannerAsset: WEREWOLF_BANNERS.vote,
      delayMs: Math.min(timing.voteResolutionBeatMs, 1_500),
      signal,
    });
    if (!sentAnnounce || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Send secret DM ballots sequentially (1.0-1.5s/player)
    const ballotsOk = await sendSequentialDms(
      voteOpenOut.result?.directMessages,
      activeWhatsapp,
      timing.voteDmDelayMs,
      signal,
        groupJid,
    );
    if (!ballotsOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Schedule 45s + compensation timer
    if (shouldSchedulePhaseTimers(svc)) {
      svc.registerSessionSubTimer(groupJid, voteTimerMs, async () => {
        const cur = svc.getActiveSession(groupJid);
        if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'day_vote_dm') return;
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_VOTES', playerJid: cur.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'day_vote_dm', resolved, activeWhatsapp, groupJid);
      });
    }
  };

  const runVoteResolutionSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    voteResolvedOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = voteResolvedOut.result?.state as WerewolfState | undefined;
    if (!state) return;

    await lockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 1. Deliver final voter confirm DM + any AFK Executioner->Jester transform DMs
    await sendSequentialDms(
      voteResolvedOut.result?.directMessages,
      activeWhatsapp,
      Math.min(timing.voteDmDelayMs, 500),
      signal,
        groupJid,
    );
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 2. Mute & auto-demote newly eliminated players (lynched + AFK)
    await syncDeadWerewolfPlayers(groupJid, state, activeWhatsapp, svc, generation);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    // 3. Beat 1: Closing ballot box
    const beat1Ok = await sendBeat(
      groupJid,
      `⚖️ *Kotak suara rahasia Hari ke-${state.day} ditutup!* Panitia desa mulai menghitung total suara secara anonim...`,
      activeWhatsapp,
      { delayMs: timing.voteResolutionBeatMs, signal },
    );
    if (!beat1Ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // 4. Win Check B triggered -> epilogue_win!
    if (state.status === 'epilogue_win') {
      await runEpilogueAndAwardSequence(
        groupJid,
        generation,
        signal,
        voteResolvedOut,
        activeWhatsapp,
        svc,
      );
      return;
    }

    // 5. Beat 2: Strictly anonymous tally & verdict
    const beat2Ok = await sendBeat(
      groupJid,
      voteResolvedOut.result?.broadcastMessage || '⚖️ Sidang selesai.',
      activeWhatsapp,
      {
        bannerAsset: voteResolvedOut.result?.bannerAsset ?? WEREWOLF_BANNERS.vote,
        mentions: voteResolvedOut.result?.mentions,
        delayMs: timing.voteResolutionBeatMs,
        signal,
      },
    );
    if (!beat2Ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // 6. Beat 3: Dusk transition -> START_NIGHT
    const beat3Ok = await sendBeat(
      groupJid,
      `🌑 *Sidang Hari ke-${state.day} usai.* Matahari kembali terbenam — desa bersiap menghadapi Malam ke-${state.day + 1}...`,
      activeWhatsapp,
      { delayMs: timing.voteResolutionBeatMs, signal },
    );
    if (!beat3Ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    const nightOut = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type: 'START_NIGHT', playerJid: state.hostJid },
    });
    if (nightOut.result?.success && svc.isSessionGenerationCurrent(groupJid, generation)) {
      await runNightSequence(groupJid, generation, signal, nightOut, activeWhatsapp, svc);
    }
  };

  const runPrologueAndRoleDistributionSequence = async (
    groupJid: string,
    generation: number,
    signal: AbortSignal,
    startOut: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    svc: ArcadeService,
  ): Promise<void> => {
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
    const state = startOut.result?.state as WerewolfState | undefined;
    if (!state || state.status !== 'prologue') return;

    // Lock group during prologue & role distribution
    await lockGroup(groupJid, activeWhatsapp);
    if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;

    const playerMentions = state.players.map((p) => p.jid);
    const prologueBeats: Array<{ text: string; bannerAsset?: string; mentions?: string[] }> = [
      {
        text: '🕯️ *Senja perlahan turun di desa...* Langit memerah dan angin dingin mulai menyapu lorong-lorong sunyi.',
      },
      {
        text: `Sebanyak *${state.players.length} warga* berkumpul di balai desa. Obor dinyalakan, namun tidak semua tatapan terasa jujur...`,
      },
      {
        text: 'Di balik senyum tetangga, taring serigala dan ambisi gelap diam-diam menunggu malam pertama tiba.',
      },
      {
        text: [
          `📜 ${buildWerewolfPrologueSummary(state)}`,
          '⚠️ *Aturan Arena:* Penonton & pemain gugur dilarang chat; pemain hidup dilarang mengirim media, stiker, atau pesan forward.',
        ].join('\n'),
      },
      {
        text: `🐺 *WEREWOLF V2 DIMULAI!*\nSemua warga harap tenang — kartu peran rahasia segera dibagikan lewat *DM pribadi*...\n👥 Warga: ${formatWerewolfPlayerMentionLine(playerMentions)}`,
        bannerAsset: WEREWOLF_BANNERS.start,
        mentions: playerMentions,
      },
    ];

    for (const beat of prologueBeats) {
      const ok = await sendBeat(groupJid, beat.text, activeWhatsapp, {
        bannerAsset: beat.bannerAsset,
        mentions: beat.mentions,
        delayMs: timing.prologueBeatMs,
        signal,
      });
      if (!ok || !svc.isSessionGenerationCurrent(groupJid, generation)) return;
    }

    // Transition prologue -> role_distribution
    const roleOut = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type: 'ADVANCE_PROLOGUE', playerJid: state.hostJid },
    });
    if (!roleOut.result?.success || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Send role card DMs sequentially (1.2-1.8s/player, silent 1x retry, NEVER spam group on fail)
    const dmsOk = await sendSequentialDms(
      roleOut.result.directMessages,
      activeWhatsapp,
      timing.roleDmDelayMs,
      signal,
        groupJid,
    );
    if (!dmsOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    // Servant memilih master via DM (45 dtk; timeout → master diundi acak).
    // Pemilihan terjadi di sini — sebelum Malam ke-1 — agar master sudah
    // pasti ada saat kondisi menang dievaluasi.
    const roleState = roleOut.result.state as WerewolfState | undefined;
    const servant = roleState?.players.find((p) => !p.isEliminated && p.role === 'servant');
    if (servant && roleState) {
      const servantDm = buildServantChoiceDm(roleState, servant);
      const servantDmOk = await sendSingleDmWithSilentRetry(servantDm, activeWhatsapp, signal);
      if (!servantDmOk && !signal.aborted) {
        await notifyWerewolfDmFailure(servantDm, activeWhatsapp, groupJid);
      }
      if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
      const choiceDeadline = Date.now() + timing.servantChoiceTimeoutMs;
      while (Date.now() < choiceDeadline) {
        if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
        const curState = svc.getActiveSession(groupJid)?.state as WerewolfState | undefined;
        const curServant = curState?.players.find((p) => p.jid === servant.jid);
        if (curServant?.servantMasterJid || curServant?.isEliminated) break;
        if (curState?.status !== 'role_distribution') break;
        const slept = await abortableSleep(500, signal);
        if (!slept) return;
      }
      if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
      const finalState = svc.getActiveSession(groupJid)?.state as WerewolfState | undefined;
      const finalServant = finalState?.players.find((p) => p.jid === servant.jid);
      if (finalServant && !finalServant.servantMasterJid && finalState?.status === 'role_distribution') {
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_SERVANT_CHOICE', playerJid: finalState.hostJid },
        });
        await sendSequentialDms(resolved.result?.directMessages, activeWhatsapp, 0, signal, groupJid);
        if (!svc.isSessionGenerationCurrent(groupJid, generation) || signal.aborted) return;
      }
    }

    // Send 1 group message + 5s pause -> START_NIGHT
    const roleNoticeOk = await sendBeat(
      groupJid,
      [
        '📩 *PEMBAGIAN PERAN SELESAI*',
        `Kartu peran rahasia telah dikirim via *DM pribadi* kepada seluruh *${state.players.length} pemain*.`,
        'Baca peranmu diam-diam! Malam ke-1 akan dimulai sesaat lagi...',
      ].join('\n'),
      activeWhatsapp,
      { delayMs: Math.min(timing.prologueBeatMs, 1_500), signal },
    );
    if (!roleNoticeOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    const pauseOk = await abortableSleep(timing.postRolePauseMs, signal);
    if (!pauseOk || !svc.isSessionGenerationCurrent(groupJid, generation)) return;

    const nightOut = await svc.dispatchAction({
      groupJid,
      renderPng: false,
      action: { type: 'START_NIGHT', playerJid: state.hostJid },
    });
    if (nightOut.result?.success && svc.isSessionGenerationCurrent(groupJid, generation)) {
      await runNightSequence(groupJid, generation, signal, nightOut, activeWhatsapp, svc);
    }
  };

  // Central Werewolf v2 state-transition coordinator
  const handleWerewolfActionResult = async (
    ctx: CommandContext | null,
    groupJid: string,
    prevStatus: WerewolfPhase | undefined,
    out: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    fallbackChatJid: string,
  ): Promise<void> => {
    const svc = getSharedService(options);
    if (!out.handled || !out.result) return;

    // Errors -> reply directly to caller (group or DM)
    if (!out.result.success && out.result.error) {
      const errMsg = funError(`❌ ${out.result.error}`, 'Arcade');
      if (ctx) {
        await ctx.reply(errMsg);
      } else if (activeWhatsapp.sendText) {
        await activeWhatsapp.sendText(fallbackChatJid, errMsg).catch(() => undefined);
      }
      return;
    }

    const wwState = out.result.state as WerewolfState | undefined;
    const newStatus = wwState?.status;

    // W-M4: kirim ulang kartu peran (`ww kartu`) bukan transisi fase —
    // kirim DM-nya saja, jangan jalankan ulang sekuens fase berjalan.
    if (
      out.result.broadcastMessage === '' &&
      out.result.directMessages?.some((dm) => dm.text.startsWith('*PERANMU:'))
    ) {
      await sendSequentialDms(out.result.directMessages, activeWhatsapp, 0, undefined, groupJid);
      return;
    }

    // 1. Lobby -> Prologue: kick off sequential pacing runner asynchronously
    if (prevStatus === 'lobby' && newStatus === 'prologue') {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runPrologueAndRoleDistributionSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 2. Night -> Night (individual actor DM confirmation)
    if (prevStatus === 'night' && newStatus === 'night') {
      await sendSequentialDms(out.result.directMessages, activeWhatsapp, 0, undefined, groupJid);
      return;
    }

    // 3. Night -> Dawn / Day / Epilogue Win (all night actors done or night timer expired)
    if (
      prevStatus === 'night' &&
      (newStatus === 'dawn_transition' || newStatus === 'day_investigation' || newStatus === 'epilogue_win')
    ) {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runDawnTransitionSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 3a. Night / Day Vote DM -> Hunter Shot (Pemburu gugur dalam game)
    if (
      (prevStatus === 'night' || prevStatus === 'day_vote_dm') &&
      newStatus === 'hunter_shot'
    ) {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runHunterShotSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 3b. Hunter Shot -> Hunter Shot (Pemburu berikutnya dalam antrean)
    if (prevStatus === 'hunter_shot' && newStatus === 'hunter_shot') {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runHunterShotSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 3c. Hunter Shot -> Dawn / Day (konteks malam, antrean habis)
    if (
      prevStatus === 'hunter_shot' &&
      (newStatus === 'dawn_transition' || newStatus === 'day_investigation')
    ) {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runDawnTransitionSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 3d. Hunter Shot -> Vote Resolution (konteks sidang, antrean habis)
    if (prevStatus === 'hunter_shot' && newStatus === 'vote_resolution') {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runVoteResolutionSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 4. Day Investigation -> Day Vote DM (via READY_TO_VOTE majority or OPEN_VOTE or timer)
    if (prevStatus === 'day_investigation' && newStatus === 'day_vote_dm') {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runDayVoteDmSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 5. Day Investigation -> Day Investigation (REVEAL_MAYOR or READY_TO_VOTE progress)
    if (prevStatus === 'day_investigation' && newStatus === 'day_investigation' && wwState) {
      await dispatchOutput(ctx, out, activeWhatsapp, fallbackChatJid);
      // If majority is ready but minDiscussionMs hasn't elapsed yet, auto-open vote once minDiscussionMs elapses (deduped per day)
      const alive = getAliveWerewolfPlayers(wwState);
      const readyCount = wwState.readyToVoteJids.filter((jid) =>
        alive.some((a) => a.jid === jid),
      ).length;
      const needed = Math.floor(alive.length / 2) + 1;
      const elapsed = Date.now() - wwState.phaseStartedAt;
      const tracker = getArenaTracker(groupJid, wwState.gameId);
      if (
        readyCount >= needed &&
        elapsed < wwState.minDiscussionMs &&
        shouldSchedulePhaseTimers(svc) &&
        tracker.minDiscussionTimerScheduledForDay !== wwState.day
      ) {
        tracker.minDiscussionTimerScheduledForDay = wwState.day;
        const waitMs = Math.max(50, wwState.minDiscussionMs - elapsed);
        svc.registerSessionSubTimer(groupJid, waitMs, async () => {
          const cur = svc.getActiveSession(groupJid);
          if (!cur || cur.gameType !== 'werewolf' || cur.state?.status !== 'day_investigation') return;
          const openOut = await svc.dispatchAction({
            groupJid,
            renderPng: false,
            action: { type: 'OPEN_VOTE', playerJid: cur.hostJid },
          });
          await handleWerewolfActionResult(null, groupJid, 'day_investigation', openOut, activeWhatsapp, groupJid);
        });
      }
      return;
    }

    // 6. Day Vote DM -> Day Vote DM (individual secret ballot confirmation + anonymous 3-vote counter)
    if (prevStatus === 'day_vote_dm' && newStatus === 'day_vote_dm' && wwState) {
      const curSession = svc.getActiveSession(groupJid);
      const curSignal = curSession?.abortController.signal;
      await sendSequentialDms(out.result.directMessages, activeWhatsapp, 0, curSignal, groupJid);
      if (!curSession || curSignal?.aborted) return;
      const votedCount = Object.keys(wwState.dayVotes).length;
      const aliveCount = getAliveWerewolfPlayers(wwState).length;
      if (votedCount > 0 && votedCount % 3 === 0 && votedCount < aliveCount) {
        await sendBeat(
          groupJid,
          `🗳️ *Progres Sidang Rahasia:* *${votedCount}/${aliveCount}* surat suara telah masuk...`,
          activeWhatsapp,
          { delayMs: 0, signal: curSignal },
        );
      }
      return;
    }

    // 7. Day Vote DM -> Vote Resolution or Epilogue Win (all voters voted or timer expired)
    if (prevStatus === 'day_vote_dm' && (newStatus === 'vote_resolution' || newStatus === 'epilogue_win')) {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (bumped) {
        void runVoteResolutionSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
      }
      return;
    }

    // 8. Any other transition into epilogue_win (e.g. MODERATE_ELIMINATE):
    // Bump generation IMMEDIATELY before awaiting DMs or dead-player sync (#10c).
    if (newStatus === 'epilogue_win' && prevStatus !== 'epilogue_win') {
      const bumped = svc.bumpSessionGeneration(groupJid);
      if (!bumped) return;
      await sendSequentialDms(out.result.directMessages, activeWhatsapp, 0, bumped.signal, groupJid);
      if (!svc.isSessionGenerationCurrent(groupJid, bumped.generation) || bumped.signal.aborted) {
        return;
      }
      if (wwState) {
        await syncDeadWerewolfPlayers(groupJid, wwState, activeWhatsapp, svc, bumped.generation);
      }
      if (!svc.isSessionGenerationCurrent(groupJid, bumped.generation) || bumped.signal.aborted) {
        return;
      }
      void runEpilogueAndAwardSequence(
        groupJid,
        bumped.generation,
        bumped.signal,
        out,
        activeWhatsapp,
        svc,
      ).catch(() => undefined);
      return;
    }

    // Default fallback (e.g., JOIN, STATUS, lobby timeout)
    await dispatchOutput(ctx, out, activeWhatsapp, fallbackChatJid);
  };


  /**
   * W-H5: peserta keluar/dikeluarkan dari grup saat Werewolf berjalan.
   * Event datang dari framework (`group.participants.changed`, action
   * 'remove' mencakup keluar sendiri maupun dikeluarkan admin — Baileys
   * tidak membedakannya, jadi pengumuman memakai kata netral "keluar").
   */
  const handleWerewolfParticipantsRemoved = async (
    groupJid: string,
    participantJids: readonly string[],
    activeWhatsapp: WhatsAppPort,
  ): Promise<void> => {
    const svc = getSharedService(options);
    for (const participantJid of participantJids) {
      const session = svc.getActiveSession(groupJid);
      if (!session || session.gameType !== 'werewolf') return;
      const wwState = session.state as WerewolfState;
      const matched = findWerewolfPlayerByAliases(wwState, participantJid);
      if (!matched) continue;
      const prevStatus = wwState.status;
      const expectedGameId = session.gameId;

      const out = await svc.dispatchAction({
        groupJid,
        renderPng: false,
        action: {
          type: 'PLAYER_LEFT',
          playerJid: matched.jid,
          payload: { targetJid: matched.jid },
        },
      });
      if (!out.result?.success) continue;
      const newState = out.result.state as WerewolfState;
      loggerRef?.info(
        { event: 'werewolf_player_left', seat: matched.seat, phase: prevStatus },
        'Pemain Werewolf keluar grup dan ditangani',
      );

      if (newState.status === 'epilogue_win' && prevStatus !== 'epilogue_win') {
        const bumped = svc.bumpSessionGeneration(groupJid);
        if (!bumped) return;
        await sendSequentialDms(
          out.result.directMessages,
          activeWhatsapp,
          0,
          bumped.signal,
          groupJid,
        );
        if (!svc.isSessionGenerationCurrent(groupJid, bumped.generation) || bumped.signal.aborted) {
          return;
        }
        await syncDeadWerewolfPlayers(groupJid, newState, activeWhatsapp, svc, bumped.generation);
        if (!svc.isSessionGenerationCurrent(groupJid, bumped.generation) || bumped.signal.aborted) {
          return;
        }
        void runEpilogueAndAwardSequence(
          groupJid,
          bumped.generation,
          bumped.signal,
          out,
          activeWhatsapp,
          svc,
        ).catch(() => undefined);
        return;
      }

      const curSession = svc.getActiveSession(groupJid);
      const curSignal = curSession?.abortController.signal;
      await sendSequentialDms(out.result.directMessages, activeWhatsapp, 0, curSignal, groupJid);

      if (out.result.isGameOver) {
        // Lobi dibatalkan (host keluar) atau permainan dibatalkan jujur:
        // umumkan, lalu pulihkan grup seperti pembatalan biasa.
        if (out.result.broadcastMessage) {
          await sendBeat(groupJid, out.result.broadcastMessage, activeWhatsapp, {
            mentions: out.result.mentions,
            delayMs: 0,
          });
        }
        resetArenaTracker(groupJid, expectedGameId);
        // Lobi belum mengunci/mute grup; restore hanya untuk game berjalan.
        if (prevStatus !== 'lobby') {
          await svc.restoreWerewolfGroup(groupJid, activeWhatsapp, { expectedGameId });
        }
        return;
      }

      if (!curSession || curSignal?.aborted) return;
      await syncDeadWerewolfPlayers(groupJid, newState, activeWhatsapp, svc);
      if (out.result.broadcastMessage) {
        await sendBeat(groupJid, out.result.broadcastMessage, activeWhatsapp, {
          mentions: out.result.mentions,
          delayMs: 0,
          signal: curSignal,
        });
      }

      // Eliminasi ini bisa membuka fase yang sedang menunggu pemain itu.
      if (prevStatus === 'night' && newState.status === 'night' && getPendingNightActors(newState).length === 0) {
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_NIGHT', playerJid: newState.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'night', resolved, activeWhatsapp, groupJid);
      } else if (
        prevStatus === 'day_vote_dm' &&
        newState.status === 'day_vote_dm' &&
        getPendingVoters(newState).length === 0
      ) {
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_VOTES', playerJid: newState.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'day_vote_dm', resolved, activeWhatsapp, groupJid);
      } else if (
        prevStatus === 'hunter_shot' &&
        newState.status === 'hunter_shot' &&
        (newState.pendingHunterJids?.length ?? 0) === 0
      ) {
        const resolved = await svc.dispatchAction({
          groupJid,
          renderPng: false,
          action: { type: 'RESOLVE_HUNTER_SHOT', playerJid: newState.hostJid },
        });
        await handleWerewolfActionResult(null, groupJid, 'hunter_shot', resolved, activeWhatsapp, groupJid);
      }
    }
  };

  const canCancelArcadeSession = async (
    ctx: CommandContext,
    session: NonNullable<ReturnType<ArcadeService['getActiveSession']>>,
    resolvedSenderJid: string,
    activeWhatsapp: WhatsAppPort,
  ): Promise<boolean> => {
    const svc = getSharedService(options);
    const rawSender = ctx.message.senderJid ?? '';
    const candidates = Array.from(
      new Set(
        [
          ...collectAliases(rawSender),
          ...collectAliases(resolvedSenderJid),
        ].filter(Boolean),
      ),
    );

    if (candidates.length === 0) return false;

    // 1. Host game check (even if dead!)
    if (
      candidates.some(
        (c) =>
          isSameJid(c, session.hostJid) ||
          svc.resolveSessionPlayerJid(session, c) === session.hostJid,
      )
    ) {
      return true;
    }

    // 2. Bot owner check
    const ownerJids = [ctx.config?.botOwnerJid].filter((j): j is string => Boolean(j));
    if (
      candidates.some(
        (c) =>
          gatekeeperRef?.isOwner?.(c) === true ||
          ownerJids.some((ownerJid) => isSameJid(c, ownerJid)),
      )
    ) {
      return true;
    }

    // 3. Original group admins preserved in Werewolf recovery (even while temporarily demoted!)
    const chatJid = ctx.message.remoteJid;
    if (session.gameType === 'werewolf') {
      const recovery = svc.getWerewolfRecovery(chatJid);
      if (
        recovery?.originalAdminJids.some((origAdmin) =>
          candidates.some((c) => sameUserViaAliases(origAdmin, c)),
        )
      ) {
        return true;
      }
    }

    // 4. Current group admin / superadmin check
    if (chatJid.endsWith('@g.us') && typeof activeWhatsapp.getGroupMetadata === 'function') {
      try {
        const metadata = await activeWhatsapp.getGroupMetadata(chatJid);
        if (metadata.ownerJid && candidates.some((c) => isSameJid(metadata.ownerJid!, c))) {
          return true;
        }
        const matched = metadata.participants?.find((p) =>
          candidates.some((c) => sameUserViaAliases(p.jid, c)),
        );
        if (matched && (matched.role === 'admin' || matched.role === 'superadmin')) {
          return true;
        }
      } catch {
        return false;
      }
    }

    return false;
  };

  const dispatchOutput = async (
    ctx: CommandContext | null,
    out: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    fallbackChatJid: string,
  ): Promise<void> => {
    if (!out.handled || !out.result) return;
    const targetJid = out.groupJid ?? fallbackChatJid;
    const mentions = (out.result.mentions ?? []).filter((j) => j && !j.startsWith('bot:'));

    // 1. Deliver any private Direct Messages (e.g., Uno hands, LMS, Cash & Guns)
    if (Array.isArray(out.result.directMessages)) {
      for (const dm of out.result.directMessages) {
        const dmOk = await sendSingleDmWithSilentRetry(dm, activeWhatsapp);
        if (!dmOk && out.gameType === 'werewolf') {
          await notifyWerewolfDmFailure(dm, activeWhatsapp, out.groupJid);
        }
      }
    }

    // 2. Deliver group broadcast or error
    if (!out.result.success && out.result.error) {
      const errMsg = funError(`❌ ${out.result.error}`, 'Arcade');
      const errTarget = fallbackChatJid;
      if (ctx) {
        await ctx.reply(errMsg);
      } else if (activeWhatsapp.sendText) {
        await activeWhatsapp.sendText(errTarget, errMsg);
      }
      return;
    }

    // Explicit empty broadcastMessage (e.g. secret DM confirmation) -> do not post to group
    if (out.result.broadcastMessage === '') {
      return;
    }

    const caption = out.result.broadcastMessage || '🎮 Giliran diperbarui!';
    const staticBanner = loadStaticBannerAsset(out.result.bannerAsset);

    if (staticBanner && activeWhatsapp.sendMedia) {
      await activeWhatsapp.sendMedia(targetJid, {
        kind: 'image',
        data: new Uint8Array(staticBanner),
        mimeType: 'image/jpeg',
        caption,
        mentions: mentions.length > 0 ? mentions : undefined,
      });
      return;
    }

    if (out.boardPng && activeWhatsapp.sendMedia) {
      await activeWhatsapp.sendMedia(targetJid, {
        kind: 'image',
        data: new Uint8Array(out.boardPng),
        mimeType: 'image/png',
        caption,
        mentions: mentions.length > 0 ? mentions : undefined,
      });
      return;
    }

    if (caption) {
      if (ctx) {
        await ctx.reply(caption, mentions.length > 0 ? { mentions } : undefined);
      } else if (activeWhatsapp.sendText) {
        await activeWhatsapp.sendText(
          targetJid,
          caption,
          mentions.length > 0 ? { mentions } : undefined,
        );
      }
    }
  };

  const handleGameCommand = async (
    ctx: CommandContext,
    gameType: ArcadeGameType,
    activeWhatsapp: WhatsAppPort,
  ): Promise<void> => {
    const svc = getSharedService(options);
    const chatJid = ctx.message.remoteJid;
    const senderJid = ctx.message.senderJid
      ? gameType === 'werewolf'
        ? rememberAndResolvePlayerJid(ctx.message.senderJid)
        : normalizeWhatsAppUserJid(ctx.message.senderJid)
      : chatJid;
    const senderName = ctx.message.pushName || 'Player';
    const sub = ctx.args[0]?.toLowerCase() ?? '';

    const session = svc.getActiveSession(chatJid);

    // 1. Leaderboard / Status
    if (sub === 'leaderboard' || sub === 'top' || sub === 'lb') {
      const top = svc.getLeaderboard(10);
      if (top.length === 0) {
        await ctx.reply(funError('📊 Belum ada data pertandingan arcade yang tercatat.', 'Arcade Leaderboard'));
        return;
      }
      const lines = top.map((t, idx) => formatArcadeLeaderboardLine(t, idx));
      await sendArcadeThumbnailMessage(
        ctx,
        frameFun('Arcade Leaderboard', `🏆 *ARCADE LEADERBOARD TOP 10*\n\n${lines.join('\n')}`, { footer: true }),
        { mentions: top.map((t) => t.userJid) },
      );
      return;
    }

    // 2. Cancel active game (host, group admin, original demoted admin, or bot owner only)
    if (sub === 'cancel' || sub === 'batal' || sub === 'stop') {
      if (!session || session.gameType !== gameType) {
        await ctx.reply(funError(`⚠️ Tidak ada game *${gameType}* yang sedang aktif di grup ini.`, 'Arcade'));
        return;
      }
      const allowed = await canCancelArcadeSession(ctx, session, senderJid, activeWhatsapp);
      if (!allowed) {
        await ctx.reply(
          funError(`🚫 Hanya *host game* atau *admin grup* yang dapat menghentikan sesi *${gameType}* yang sedang berlangsung.`, 'Arcade'),
        );
        return;
      }
      if (gameType === 'werewolf') {
        resetArenaTracker(chatJid, session.gameId);
      }
      const cancelled = await svc.cancelSession(chatJid, activeWhatsapp);
      if (cancelled) {
        await ctx.reply(frameFun('Arcade', `★ 🛑 Sesi game *${gameType}* telah dibatalkan.`));
      }
      return;
    }

    // Werewolf group & policy guard
    if (gameType === 'werewolf') {
      if (
        !chatJid.endsWith('@g.us') &&
        sub !== 'help' &&
        sub !== 'bantuan' &&
        sub !== 'panduan' &&
        sub !== 'leaderboard' &&
        sub !== 'top' &&
        sub !== 'lb'
      ) {
        await ctx.reply(
          funError('🐺 Game *Werewolf* dimainkan bersama di grup OOC / Bot Room. Jika kamu sedang dalam fase malam atau voting rahasia, cukup balas angka target langsung di DM ini.', 'Werewolf'),
        );
        return;
      }
      if (chatJid.endsWith('@g.us') && gatekeeperRef) {
        const policy = gatekeeperRef.getContextPolicy(chatJid);
        if (policy === 'silent' || policy === 'moderator_only') {
          await ctx.reply(
            funError('⚠️ Game *Werewolf* hanya dapat dimainkan di grup *OOC* atau *Bot Room* (bukan di ruang RP/IC).', 'Werewolf'),
          );
          return;
        }
      }
    }

    // 3. Bare command (No args) OR Help command
    if (!sub || sub === 'help' || sub === 'bantuan' || sub === 'panduan') {
      if (session && session.gameType === gameType) {
        await ctx.react('🎮');
        if (gameType === 'werewolf') {
          const out = await svc.dispatchAction({
            groupJid: chatJid,
            renderPng: false,
            action: { type: 'STATUS', playerJid: senderJid },
          });
          await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
          return;
        }
        const boardPng = await renderArcadeGameStatePng(session.gameType, session.state);
        await dispatchOutput(
          ctx,
          {
            handled: true,
            groupJid: chatJid,
            gameType: session.gameType,
            boardPng,
            result: {
              success: true,
              state: session.state,
              broadcastMessage: `👉 Sesi *${session.gameType}* sedang aktif di grup ini.`,
            },
          },
          activeWhatsapp,
          chatJid,
        );
        return;
      }

      const guideFn = ARCADE_GAME_GUIDES[gameType];
      if (guideFn) {
        await sendArcadeThumbnailMessage(ctx, guideFn(ctx.prefix));
        return;
      }
    }

    // 4. Board / Papan inspection
    if (sub === 'board' || sub === 'papan' || sub === 'status') {
      if (!session || session.gameType !== gameType) {
        await ctx.reply(funError(`⚠️ Tidak ada game *${gameType}* yang sedang aktif di grup ini.`, 'Arcade'));
        return;
      }
      await ctx.react('🎮');
      if (gameType === 'werewolf') {
        const out = await svc.dispatchAction({
          groupJid: chatJid,
          renderPng: false,
          action: { type: 'STATUS', playerJid: senderJid },
        });
        await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
        return;
      }
      const boardPng = await renderArcadeGameStatePng(session.gameType, session.state);
      await dispatchOutput(
        ctx,
        {
          handled: true,
          groupJid: chatJid,
          gameType: session.gameType,
          boardPng,
          result: {
            success: true,
            state: session.state,
            broadcastMessage: `👉 Papan status *${session.gameType}* terkini.`,
          },
        },
        activeWhatsapp,
        chatJid,
      );
      return;
    }

    // 5. Start new game (explicit triggers)
    const isStartTrigger =
      sub === 'start' ||
      sub === 'mulai' ||
      sub === 'open' ||
      sub === 'buka' ||
      sub === 'deal' ||
      sub === 'main' ||
      sub === 'create' ||
      (gameType === 'wordle' && /^[a-z]{5}$/i.test(sub));

    if (!session) {
      if (!isStartTrigger) {
        const guideFn = ARCADE_GAME_GUIDES[gameType];
        await sendArcadeThumbnailMessage(
          ctx,
          `${funError(`⚠️ Belum ada game *${gameType}* yang aktif di grup ini.\nKetik \`${ctx.prefix}${ctx.commandName} start\` untuk memulai, atau lihat panduan:`, 'Arcade')}${guideFn ? `\n\n${guideFn(ctx.prefix)}` : ''}`,
        );
        return;
      }

      // Pre-flight admin check for Werewolf lobby creation too (when WA exposes metadata)
      if (gameType === 'werewolf') {
        const preflight = await verifyWerewolfPreFlightAdmin(chatJid, activeWhatsapp);
        if (!preflight.ok) {
          await ctx.reply(funError(preflight.error, 'Werewolf'));
          return;
        }
        resetArenaTracker(chatJid);
      }

      const wagerAmount = 0;
      const customConfig = buildStartConfig(gameType, timing);

      await ctx.react('🎮');
      const out = await svc.startGame({
        groupJid: chatJid,
        gameType,
        hostJid: senderJid,
        hostName: senderName,
        wagerAmount,
        customConfig,
      });

      if (gameType === 'wordle' && /^[a-z]{5}$/i.test(sub) && out.handled && svc.getActiveSession(chatJid)) {
        await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
        const guessOut = await svc.dispatchAction({
          groupJid: chatJid,
          action: {
            type: 'GUESS',
            playerJid: senderJid,
            payload: { word: sub.toUpperCase(), playerName: senderName },
          },
        });
        await dispatchOutput(ctx, guessOut, activeWhatsapp, chatJid);
        return;
      }

      await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
      return;
    }

    // 6. Game active: Join or Action
    if (session.gameType !== gameType) {
      await ctx.reply(
        funError(`⚠️ Masih ada sesi *${session.gameType}* yang aktif di grup ini. Selesaikan atau batalkan dulu sesi tersebut (\`cancel\` pada perintah game-nya).`, 'Arcade'),
      );
      return;
    }
    if (sub === 'join' || sub === 'ikut') {
      const out = await svc.dispatchAction({
        groupJid: chatJid,
        action: {
          type: 'JOIN',
          playerJid: senderJid,
          payload: { playerName: senderName },
        },
      });
      await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
      return;
    }

    if (START_SUBCOMMANDS.has(sub)) {
      if (gameType === 'werewolf') {
        const wwState = session.state as WerewolfState;
        const preflight = await verifyWerewolfPreFlightAdmin(chatJid, activeWhatsapp);
        if (!preflight.ok) {
          await ctx.reply(funError(preflight.error, 'Werewolf'));
          return;
        }

        // Verify 5..16 player count explicitly
        if (wwState.status === 'lobby') {
          const count = wwState.players.length;
          if (count < 5 || count > 16) {
            await ctx.reply(
              funError(`❌ Werewolf v2 membutuhkan *5–16 pemain* untuk memulai (saat ini: ${count} pemain).`, 'Werewolf'),
            );
            return;
          }
        }

        const prevStatus = wwState.status;
        const out = await svc.dispatchAction({
          groupJid: chatJid,
          renderPng: false,
          action: {
            type: 'START',
            playerJid: senderJid,
          },
        });

        if (!out.result?.success) {
          await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
          return;
        }

        // Persist SQLite crash recovery snapshot & auto-demote ordinary spectator admins
        const startedState = out.result.state as WerewolfState;
        const metadata = preflight.metadata;
        const wasClosedBefore = Boolean((metadata as { announce?: boolean }).announce);
        const originalAdminJids = getAllAdminJids(metadata);
        const ordinaryAdmins = getOrdinaryAdminJids(metadata, activeWhatsapp);

        const tracker = getArenaTracker(chatJid, session.gameId);
        tracker.cachedOrdinaryAdmins = new Set(ordinaryAdmins);

        svc.saveWerewolfRecovery({
          groupJid: chatJid,
          gameId: session.gameId,
          wasClosedBefore,
          originalAdminJids,
          demotedAdminJids: [],
          // W-H4: fase awal tercatat; dispatch berikutnya memperbaruinya
          // tiap transisi agar restart bisa diumumkan jujur.
          lastPhase: startedState.status,
        });

        const spectatorOrdinaryAdmins = ordinaryAdmins.filter(
          (adminJid) => !startedState.players.some((p) => sameUserViaAliases(p.jid, adminJid)),
        );
        if (spectatorOrdinaryAdmins.length > 0) {
          await demoteOrdinaryAdmins(
            chatJid,
            spectatorOrdinaryAdmins,
            activeWhatsapp,
            svc,
            session.gameId,
          );
          // #6: If !ww stop cancelled the session while demote was in-flight, do NOT launch prologue
          if (svc.getActiveSession(chatJid)?.gameId !== session.gameId) {
            return;
          }
        }

        await handleWerewolfActionResult(ctx, chatJid, prevStatus, out, activeWhatsapp, chatJid);
        return;
      }

      const out = await svc.dispatchAction({
        groupJid: chatJid,
        action: {
          type: 'START',
          playerJid: senderJid,
        },
      });
      await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
      return;
    }

    // Werewolf vote subcommand in group -> block during investigation / enforce DM-only voting
    if (gameType === 'werewolf' && (sub === 'vote' || sub === 'pilih' || sub === 'voting')) {
      const wwState = session.state as WerewolfState;
      if (wwState.status === 'day_investigation') {
        await ctx.reply(
          funError('⏳ Sidang voting belum dibuka! Selesaikan investigasi/diskusi dulu atau ketik `siap vote` — voting rahasia lewat *DM* akan dibuka setelah diskusi selesai.', 'Werewolf'),
        );
        return;
      }
      const arg = (ctx.args[1] ?? '').trim();
      const typedMention = arg.match(/^@(\d+)$/)?.[1];
      const mentioned =
        ctx.message.mentionedJids?.[0] ?? (typedMention ? `${typedMention}@s.whatsapp.net` : undefined);
      const numMatch = arg.match(/^#?(\d{1,2})$/);
      const isSkip = /^(skip|lewat|abstain)$/i.test(arg);
      const out = await svc.dispatchAction({
        groupJid: chatJid,
        renderPng: false,
        action: {
          type: 'VOTE',
          playerJid: senderJid,
          isDirectMessage: !chatJid.endsWith('@g.us'),
          payload: {
            playerName: senderName,
            skip: isSkip || undefined,
            targetNumber: numMatch ? Number.parseInt(numMatch[1], 10) : undefined,
            targetJid: mentioned ? rememberAndResolvePlayerJid(mentioned) : undefined,
            choice: arg || undefined,
          },
        },
      });
      await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
      return;
    }

    // Game-specific actions
    const resolution = resolveArcadeAction(gameType, ctx.args, {
      playerJid: senderJid,
      playerName: senderName,
    });
    if (resolution.kind === 'invalid') {
      await ctx.reply(funError(`⚠️ ${resolution.error}`, 'Arcade'));
      return;
    }
    if (resolution.kind === 'unknown') {
      const guideFn = ARCADE_GAME_GUIDES[gameType];
      await ctx.reply(
        `${funError(`⚠️ Perintah \`${ctx.prefix}${ctx.commandName} ${sub}\` tidak dikenali untuk game *${gameType}*.`, 'Arcade')}${guideFn ? `\n\n${guideFn(ctx.prefix)}` : ''}`,
      );
      return;
    }

    const prevStatus =
      gameType === 'werewolf' ? ((session.state as WerewolfState)?.status as WerewolfPhase) : undefined;
    // #4: Only the host may force OPEN_VOTE via `!ww sidang` / `!ww openvote`;
    // non-host players are redirected safely to READY_TO_VOTE (requires >50% + minDiscussionMs).
    let actionToDispatch = resolution.action;
    if (gameType === 'werewolf' && resolution.action.type === 'OPEN_VOTE') {
      const resolvedCaller = svc.resolveSessionPlayerJid(session, senderJid);
      if (resolvedCaller !== session.hostJid && !sameUserViaAliases(senderJid, session.hostJid)) {
        actionToDispatch = {
          type: 'READY_TO_VOTE',
          playerJid: senderJid,
          payload: { playerName: senderName },
        };
      }
    }
    const out = await svc.dispatchAction({
      groupJid: chatJid,
      action: actionToDispatch,
    });
    if (gameType === 'werewolf') {
      await handleWerewolfActionResult(ctx, chatJid, prevStatus, out, activeWhatsapp, chatJid);
      return;
    }
    await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
  };

  return {
    name: 'arcade',
    async load(context: PluginContext) {
      loggerRef = context.logger;
      const activeWhatsapp = whatsapp;
      const svcForWiring = getSharedService(options);
      svcForWiring.setWerewolfPacingManaged(true);
      if (!svcForWiring.whatsapp) {
        svcForWiring.whatsapp = activeWhatsapp;
      }

      gatekeeperRef = context.services?.has?.('gatekeeper')
        ? (context.services.get('gatekeeper') as GatekeeperService)
        : undefined;
      if (gatekeeperRef) {
        svcForWiring.setIdentityAliasResolver((jid) => gatekeeperRef!.getIdentityAliases(jid));
      }

      if (!moderationSuiteRef && context.services?.has?.('group-moderation-suite')) {
        try {
          moderationSuiteRef = context.services.get<GroupModerationSuiteService>(
            'group-moderation-suite',
          );
        } catch {
          // Optional in standalone harnesses.
        }
      }
      if (moderationSuiteRef) {
        svcForWiring.setModerationSuite(moderationSuiteRef);
      }

      svcForWiring.setTimeoutBroadcastHandler(async (groupJid, out) => {
        if (out.gameType === 'werewolf') {
          // W-M3: teruskan fase sebelum timeout agar transisi penyelamatan
          // watchdog menjalankan sequence runner fase berikutnya (unlock,
          // DM, sub-timer), bukan hanya broadcast.
          await handleWerewolfActionResult(
            null,
            groupJid,
            out.previousStatus as WerewolfPhase | undefined,
            out,
            activeWhatsapp,
            groupJid,
          );
          // Game berakhir lewat timeout/watchdog (mis. award_ceremony
          // macet): sequence epilogue tidak berjalan, jadi restore grup
          // (unlock + re-promote) dilakukan di sini. Lobi timeout tidak
          // punya recovery record dan tidak disentuh.
          if (
            out.result?.isGameOver &&
            out.previousStatus !== 'lobby' &&
            svcForWiring.getWerewolfRecovery(groupJid)
          ) {
            resetArenaTracker(groupJid, out.gameId);
            await svcForWiring.restoreWerewolfGroup(groupJid, activeWhatsapp, {
              expectedGameId: out.gameId,
            });
          }
          return;
        }
        await dispatchOutput(null, out, activeWhatsapp, groupJid);
      });

      // 0. Register `werewolf-arena-gate` for active Werewolf v2 matches
      context.messageGates?.register?.('werewolf-arena-gate', async (message: CoreMessage) => {
        const group = message.remoteJid;
        if (!group.endsWith('@g.us') || message.fromMe || !message.senderJid) {
          return { allowed: true };
        }

        const svc = getSharedService(options);
        const session = svc.getActiveSession(group);
        if (!session || session.gameType !== 'werewolf') {
          return { allowed: true };
        }

        const wwState = session.state as WerewolfState | undefined;
        if (!wwState || wwState.status === 'lobby' || wwState.status === 'finished') {
          return { allowed: true };
        }

        const trimmedText = (message.text ?? '').trim();
        const hasBannedContent = Boolean(
          message.media || message.nonTextKind || message.isForwarded,
        );

        // #3: Strict emergency stop exemption: requires explicit prefix + end anchor,
        // NEVER exempts media/nonTextKind/isForwarded, and does NOT exempt `status`.
        if (!hasBannedContent && trimmedText && WW_GATE_EXEMPT_RE.test(trimmedText)) {
          return { allowed: true };
        }

        const deleteKey = message.rawKey ?? {
          id: message.id,
          remoteJid: group,
          participant: message.senderJid,
          fromMe: false,
        };
        const safeDelete = async (): Promise<void> => {
          if (!activeWhatsapp.deleteMessage) return;
          try {
            await activeWhatsapp.deleteMessage(group, deleteKey);
          } catch {
            // Fail-soft if delete fails.
          }
        };

        const matchedPlayer = findWerewolfPlayerByAliases(wwState, message.senderJid);
        const isAlivePlayer = Boolean(matchedPlayer && !matchedPlayer.isEliminated);
        const tracker = getArenaTracker(group, session.gameId);
        const now = Date.now();

        // A. Spectators (non-participants or already eliminated players).
        // TIDAK di-DM: peringatan per penonton = DM massal ke seisi grup
        // yang mengganggu non-pemain dan terbaca spam WhatsApp (insiden
        // 13 Des 2026, nomor dibatasi). Pesan dihapus diam-diam dan
        // pengingatnya cukup kolektif di grup di bawah ini. DM Werewolf
        // hanya untuk pemain (kartu peran/aksi/vote).
        if (!isAlivePlayer) {
          await safeDelete();

          const senderCanonical = rememberAndResolvePlayerJid(message.senderJid) || message.senderJid;

          // Collective group reminder: max 1 per 60s if >=3 distinct spectators violate within 30s
          tracker.spectatorViolations = tracker.spectatorViolations.filter(
            (v) => now - v.at <= timing.spectatorCollectiveWindowMs,
          );
          tracker.spectatorViolations.push({ senderKey: senderCanonical, at: now });
          const distinctSpectators = new Set(tracker.spectatorViolations.map((v) => v.senderKey));
          if (
            distinctSpectators.size >= 3 &&
            now - tracker.lastCollectiveReminderAt >= timing.spectatorCollectiveCooldownMs
          ) {
            tracker.lastCollectiveReminderAt = now;
            tracker.spectatorViolations = [];
            await sendBeat(
              group,
              '🔇 *Pengingat Arena Werewolf:* Permainan sedang berlangsung! Penonton & warga yang gugur mohon tidak mengirim pesan di grup agar arena tetap kondusif.',
              activeWhatsapp,
              { delayMs: 0, signal: session.abortController.signal },
            );
          }

          return { allowed: false, reason: 'werewolf-spectator' };
        }

        // B. Active alive players: ban direct media, nonTextKind, or forwarded messages.
        // MUST NOT trigger on `quotedMedia` alone!
        if (hasBannedContent && matchedPlayer) {
          await safeDelete();

          const warnCount = (tracker.mediaWarnCounts.get(matchedPlayer.jid) ?? 0) + 1;
          tracker.mediaWarnCounts.set(matchedPlayer.jid, warnCount);

          if (warnCount === 1) {
            await sendBeat(
              group,
              `⚠️ *Peringatan Arena (1/2)* — ${formatMentionTag(matchedPlayer.jid)} (${matchedPlayer.name}): Media, stiker, pesan non-teks, dan pesan terusan (*forward*) dilarang selama Werewolf berlangsung! Pelanggaran ke-2 akan langsung mengeliminasimu.`,
              activeWhatsapp,
              { mentions: [matchedPlayer.jid], delayMs: 0, signal: session.abortController.signal },
            );
            return { allowed: false, reason: 'werewolf-media-warn-1' };
          }

          // Warn 2 -> MODERATE_ELIMINATE + mute dead player + auto-demote + immediate Win Check!
          const prevStatus = wwState.status;
          const modOut = await svc.dispatchAction({
            groupJid: group,
            renderPng: false,
            action: {
              type: 'MODERATE_ELIMINATE',
              playerJid: matchedPlayer.jid,
              payload: {
                targetJid: matchedPlayer.jid,
                reason: 'pelanggaran aturan media/forward (2× peringatan)',
              },
            },
          });

          if (modOut.result?.success) {
            const modState = modOut.result.state as WerewolfState;

            if (modState.status === 'epilogue_win') {
              // #10c: Bump generation IMMEDIATELY before awaiting DMs / dead-player sync
              const bumped = svc.bumpSessionGeneration(group);
              if (bumped) {
                await sendSequentialDms(
                  modOut.result.directMessages,
                  activeWhatsapp,
                  0,
                  bumped.signal,
                  group,
                );
                if (
                  svc.isSessionGenerationCurrent(group, bumped.generation) &&
                  !bumped.signal.aborted
                ) {
                  await syncDeadWerewolfPlayers(
                    group,
                    modState,
                    activeWhatsapp,
                    svc,
                    bumped.generation,
                  );
                }
                if (
                  svc.isSessionGenerationCurrent(group, bumped.generation) &&
                  !bumped.signal.aborted
                ) {
                  void runEpilogueAndAwardSequence(
                    group,
                    bumped.generation,
                    bumped.signal,
                    modOut,
                    activeWhatsapp,
                    svc,
                  ).catch(() => undefined);
                }
              }
            } else {
              await sendSequentialDms(
                modOut.result.directMessages,
                activeWhatsapp,
                0,
                session.abortController.signal,
                group,
              );
              await syncDeadWerewolfPlayers(group, modState, activeWhatsapp, svc);
              if (modOut.result.broadcastMessage) {
                await sendBeat(group, modOut.result.broadcastMessage, activeWhatsapp, {
                  mentions: modOut.result.mentions,
                  delayMs: 0,
                  signal: session.abortController.signal,
                });
              }
              // Check if eliminating this player unblocked a waiting night or voting phase
              if (prevStatus === 'night' && getPendingNightActors(modState).length === 0) {
                const resolved = await svc.dispatchAction({
                  groupJid: group,
                  renderPng: false,
                  action: { type: 'RESOLVE_NIGHT', playerJid: modState.hostJid },
                });
                await handleWerewolfActionResult(null, group, 'night', resolved, activeWhatsapp, group);
              } else if (prevStatus === 'day_vote_dm' && getPendingVoters(modState).length === 0) {
                const resolved = await svc.dispatchAction({
                  groupJid: group,
                  renderPng: false,
                  action: { type: 'RESOLVE_VOTES', playerJid: modState.hostJid },
                });
                await handleWerewolfActionResult(null, group, 'day_vote_dm', resolved, activeWhatsapp, group);
              }
            }
          }

          return { allowed: false, reason: 'werewolf-media-eliminated' };
        }

        // C. Block vote commands during `day_investigation` with a short notice
        if (wwState.status === 'day_investigation' && trimmedText && WW_GROUP_VOTE_BLOCK_RE.test(trimmedText)) {
          await sendBeat(
            group,
            '⏳ Sidang voting belum dibuka! Selesaikan investigasi/diskusi dulu atau ketik `siap vote` — surat suara rahasia akan dikirim lewat *DM* setelah diskusi berakhir.',
            activeWhatsapp,
            { delayMs: 0, signal: session.abortController.signal },
          );
          return { allowed: false, reason: 'werewolf-vote-blocked-during-investigation' };
        }

        // D. (#11) Delete leaked public vote commands during `day_vote_dm` (e.g. from superadmin immune to announcement lock)
        if (wwState.status === 'day_vote_dm' && trimmedText && WW_GROUP_VOTE_BLOCK_RE.test(trimmedText)) {
          await safeDelete();
          const dmTarget = resolveDmRecipientJid(message.senderJid);
          if (activeWhatsapp.sendText) {
            await activeWhatsapp
              .sendText(
                dmTarget,
                '🔒 Voting bersifat *RAHASIA*! Pesan vote publikmu di grup sudah dihapus otomatis — kirim pilihanmu langsung lewat *DM* ke bot ini.',
              )
              .catch(() => undefined);
          }
          return { allowed: false, reason: 'werewolf-vote-blocked-during-vote-dm' };
        }

        return { allowed: true };
      });

      // 1. Wordle
      context.commands.register({
        name: 'wordle',
        aliases: ['katla'],
        description: 'Tebak kata 5 huruf KBBI dalam 6 kesempatan (hijau/kuning/abu)',
        category: 'fun',
        menuOrder: 20,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'wordle', activeWhatsapp);
        },
      });

      // 2. LMS Quiz
      context.commands.register({
        name: 'lms',
        aliases: ['kuislms', 'lastman'],
        description: 'Kuis eliminasi massal: jawab rahasia via DM, yang salah gugur',
        category: 'fun',
        menuOrder: 21,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'lms_quiz', activeWhatsapp);
        },
      });

      // 3. Blackjack
      context.commands.register({
        name: 'blackjack',
        aliases: ['bj', '21'],
        description: 'Mainkan Blackjack 21 kasino vs Dealer AI (hit, stand, double)',
        category: 'fun',
        menuOrder: 22,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'blackjack', activeWhatsapp);
        },
      });

      // 4. Uno
      context.commands.register({
        name: 'uno',
        aliases: ['kartuuno'],
        description: 'Mainkan Uno 108 kartu resmi (Draw 2, Skip, Reverse, Wild)',
        category: 'fun',
        menuOrder: 23,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'uno', activeWhatsapp);
        },
      });

      // 5. Cash & Guns
      context.commands.register({
        name: 'cashguns',
        aliases: ['cng'],
        description: 'Cash & Guns: bidik rahasia via DM, gertak bertahan/menyerah, bagi jarahan',
        category: 'fun',
        menuOrder: 24,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'cash_and_guns', activeWhatsapp);
        },
      });

      // 6. Ludo
      context.commands.register({
        name: 'ludo',
        aliases: ['ludoking'],
        description: 'Ludo 4 warna (keluar kandang dengan angka 6, makan pion lawan, menuju garis akhir)',
        category: 'fun',
        menuOrder: 25,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'ludo', activeWhatsapp);
        },
      });

      // 7. Werewolf v2
      context.commands.register({
        name: 'werewolf',
        aliases: ['ww'],
        description: 'Werewolf v2: 25 peran, 3 faksi, investigasi siang, voting rahasia DM & Upacara Penghargaan',
        category: 'fun',
        menuOrder: 26,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'werewolf', activeWhatsapp);
        },
      });

      context.commands.register({
        name: 'arcade',
        aliases: ['arcadelb', 'arcadestats'],
        description: 'Lihat leaderboard skor dan statistik 7 Minigames Arcade',
        category: 'fun',
        menuOrder: 30,
        cooldownMs: 2000,
        handler: async (ctx: CommandContext) => {
          const sub = (ctx.args[0] ?? '').toLowerCase();
          if (sub === 'panduan' || sub === 'help' || sub === 'bantuan') {
            await sendArcadeThumbnailMessage(ctx, formatArcadeHubGuide(ctx.prefix), { hubList: true });
            return;
          }
          const svc = getSharedService(options);
          const top = svc.getLeaderboard(10);
          await sendArcadeThumbnailMessage(ctx, formatArcadeLeaderboard(top, ctx.prefix), {
            mentions: top.map((t) => t.userJid),
          });
        },
      });

      // W-H5: pemain keluar/dikeluarkan grup saat Werewolf berjalan.
      context.events.on(
        'group.participants.changed',
        async (event: CoreGroupParticipantUpdate) => {
          if (event.action !== 'remove') return;
          await handleWerewolfParticipantsRemoved(
            event.groupJid,
            event.participantJids,
            activeWhatsapp,
          );
        },
      );

      // Ambient chat & Secret DM Hook
      context.events.on('message.received', async (message: CoreMessage) => {
        if (message.fromMe || !message.text) return;
        const svc = getSharedService(options);
        const isDm = !message.remoteJid.endsWith('@g.us');
        const rawText = message.text.trim();

        // 1. Direct Message (DM) Secret Actions (Werewolf night & DM vote, LMS Quiz, Cash & Guns)
        if (isDm && message.senderJid) {
          rememberAndResolvePlayerJid(message.senderJid);
          const dmSession = svc.getActiveSessionForPlayerDm(message.senderJid);
          const prevStatus =
            dmSession?.gameType === 'werewolf'
              ? ((dmSession.state as WerewolfState)?.status as WerewolfPhase)
              : undefined;

          const out = await svc.dispatchDirectMessageAction({
            senderJid: message.senderJid,
            text: rawText,
            mentionedJids: message.mentionedJids ? [...message.mentionedJids] : undefined,
          });
          if (out.dmFailureReason) {
            // Audit kegagalan DM Werewolf (aksi tidak tercatat) tanpa JID
            // mentah / isi DM — cukup reason code + fase saat itu.
            loggerRef?.warn(
              {
                event: 'werewolf_dm_action_unrecorded',
                reason: out.dmFailureReason,
                phase: prevStatus,
              },
              'Aksi DM Werewolf tidak tercatat',
            );
          }
          if (out.handled) {
            if (out.gameType === 'werewolf' && out.groupJid) {
              await handleWerewolfActionResult(
                null,
                out.groupJid,
                prevStatus,
                out,
                activeWhatsapp,
                message.remoteJid,
              );
            } else {
              await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
            }
          }
          return;
        }

        // 2. In-Group Ambient Game Actions
        const session = svc.getActiveSession(message.remoteJid);
        if (!session) return;

        // Cash & Guns courage: `stand` / `duck` polos di grup (boleh diawali
        // `!`), hanya saat sesi CNG aktif di fase nyali — disamakan dengan
        // pola kata-polos Blackjack (scoped per gameType + status). Pesan
        // berprefix dilewati di bawah, jadi `!stand`/`!duck` harus ditangani
        // di sini, sebelum prefix-skip. (`!stand`/`!duck` tidak memicu saran
        // typo: tidak ada perintah terdaftar yang mirip — diverifikasi.)
        const courageMatch = rawText.match(/^[!./?]?(stand|duck)$/i);
        if (
          session.gameType === 'cash_and_guns' &&
          (session.state as { status?: string })?.status === 'courage' &&
          courageMatch
        ) {
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: 'COURAGE',
              playerJid: message.senderJid
                ? normalizeWhatsAppUserJid(message.senderJid)
                : message.remoteJid,
              payload: {
                playerName: message.pushName || 'Player',
                decision: courageMatch[1].toUpperCase() as 'STAND' | 'DUCK',
              },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          return;
        }

        // Skip standard prefixed commands
        const prefix = context.config?.commandPrefix || '!';
        if (rawText.startsWith(prefix)) return;

        if (
          !isArcadeMoveOrDm(svc, {
            remoteJid: message.remoteJid,
            senderJid: message.senderJid,
            text: rawText,
          })
        ) {
          return;
        }

        const senderJid = message.senderJid
          ? normalizeWhatsAppUserJid(message.senderJid)
          : message.remoteJid;
        const senderName = message.pushName || 'Player';

        // Wordle 5-letter guess
        if (session.gameType === 'wordle' && /^[A-Za-z]{5}$/.test(rawText)) {
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: 'GUESS',
              playerJid: senderJid,
              payload: { word: rawText, playerName: senderName },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          return;
        }

        // Blackjack hit / stand / double
        if (session.gameType === 'blackjack' && /^(hit|stand|double)$/i.test(rawText)) {
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: rawText.toUpperCase() as any,
              playerJid: senderJid,
              payload: { playerName: senderName },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          return;
        }

        // Uno draw / pass polos di grup — hanya saat giliranmu berjalan
        // (validasi giliran oleh engine; bukan giliran -> balasan error).
        if (session.gameType === 'uno' && /^(draw|pass)$/i.test(rawText)) {
          const unoSub = rawText.toLowerCase();
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: (unoSub === 'draw' ? 'DRAW_CARD' : 'PASS_TURN') as any,
              playerJid: senderJid,
              payload: { playerName: senderName },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          return;
        }

        // Werewolf v2 ambient lobby join & day investigation `siap vote`
        if (session.gameType === 'werewolf') {
          const wwPlayerJid = message.senderJid
            ? rememberAndResolvePlayerJid(message.senderJid)
            : message.remoteJid;
          const wwState = session.state as WerewolfState;

          if (wwState.status === 'lobby' && /^(join|ikut)$/i.test(rawText)) {
            const out = await svc.dispatchAction({
              groupJid: message.remoteJid,
              renderPng: false,
              action: {
                type: 'JOIN',
                playerJid: wwPlayerJid,
                payload: { playerName: senderName },
              },
            });
            await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
            return;
          }

          if (wwState.status === 'day_investigation' && /^(?:siap\s*vote|ready\s*vote)$/i.test(rawText)) {
            const out = await svc.dispatchAction({
              groupJid: message.remoteJid,
              renderPng: false,
              action: {
                type: 'READY_TO_VOTE',
                playerJid: wwPlayerJid,
                payload: { playerName: senderName },
              },
            });
            await handleWerewolfActionResult(
              null,
              message.remoteJid,
              'day_investigation',
              out,
              activeWhatsapp,
              message.remoteJid,
            );
            return;
          }

          if (wwState.status === 'day_investigation' && /^reveal$/i.test(rawText)) {
            const out = await svc.dispatchAction({
              groupJid: message.remoteJid,
              renderPng: false,
              action: {
                type: 'REVEAL_MAYOR',
                playerJid: wwPlayerJid,
                payload: { playerName: senderName },
              },
            });
            await handleWerewolfActionResult(
              null,
              message.remoteJid,
              'day_investigation',
              out,
              activeWhatsapp,
              message.remoteJid,
            );
            return;
          }
        }

        // Ludo ambient roll
        if (session.gameType === 'ludo' && /^(roll|kocok|lempar)$/i.test(rawText)) {
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: 'ROLL',
              playerJid: senderJid,
              payload: { playerName: senderName },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
        }
      });
    },
  };
}
