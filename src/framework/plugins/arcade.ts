/**
 * @file arcade.ts
 * @description Official Allybot Plugin for the 7-Minigame Arcade Suite.
 * Commands registered:
 *   - !wordle (aliases: !katla)
 *   - !tarot (aliases: !arcana)
 *   - !bom (aliases: !hotpotato)
 *   - !lms (aliases: !kuislms)
 *   - !blackjack (aliases: !bj, !21)
 *   - !uno (aliases: !kartuuno)
 *   - !cashguns (aliases: !cng)
 *   - !ulartangga (aliases: !ut, !snakes)
 *   - !ludo (aliases: !ludoking)
 *   - !monopoli (aliases: !monopoly)
 *   - !arcade (aliases: !arcadelb, !arcadestats)
 *
 * Hooks `message.received` for ambient gameplay moves and secret DM answers/aiming.
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  CommandContext,
  CoreMessage,
  Plugin,
  PluginContext,
  WhatsAppPort,
} from '../contracts.js';
import type { GatekeeperService } from '../../services/gatekeeper-service.js';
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
  SnakesAndLaddersAction,
  SpeedMonopolyAction,
  TarotAction,
  UnoAction,
  UnoColor,
  WerewolfAction,
  WordleAction,
} from '../../services/arcade/arcade-engines.js';
import { renderArcadeGameStatePng } from '../../services/arcade/arcade-renderer.js';

export interface ArcadePluginOptions {
  service?: ArcadeService;
  dbPath?: string;
  whatsapp?: WhatsAppPort;
}

let sharedService: ArcadeService | null = null;
const bannerAssetCache = new Map<string, Buffer | null>();

function loadStaticBannerAsset(relAssetPath?: string): Buffer | undefined {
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
    sharedService = options.service ?? new ArcadeService({ dbPath: options.dbPath });
  }
  return sharedService;
}

export function isArcadeMoveOrDm(
  service: ArcadeService,
  msg: { remoteJid: string; senderJid?: string; text?: string; isDirectMessage?: boolean },
): boolean {
  const text = (msg.text || '').trim();
  if (!text) return false;

  const isDm = msg.isDirectMessage ?? !msg.remoteJid.endsWith('@g.us');
  if (isDm && msg.senderJid) {
    const dmSession = service.getActiveSessionForPlayerDm(msg.senderJid);
    if (!dmSession) return false;
    if (dmSession.gameType === 'lms_quiz' && /^(?:[!./?]?(?:lms|jawab|answer)\s+)?[A-Da-d]$/.test(text)) {
      return true;
    }
    if (
      dmSession.gameType === 'cash_and_guns' &&
      /^(?:[!./?]?(?:aim|bidik|tembak))\s+/i.test(text)
    ) {
      return true;
    }
    if (
      dmSession.gameType === 'werewolf' &&
      dmSession.state?.status === 'night' &&
      /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:kill|bunuh|mangsa|seer|terawang|cek|guard|lindungi|lindung|protect)\s+)?(?:#?\d{1,2}|skip|lewat)$/i.test(text)
    ) {
      return true;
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
  if (session.gameType === 'ludo' && /^(roll|kocok|lempar)$/i.test(text)) {
    return true;
  }
  if (session.gameType === 'werewolf') {
    if (session.state?.status === 'lobby' && /^(join|ikut)$/i.test(text)) {
      return true;
    }
    if (
      (session.state?.status === 'day_vote' || session.state?.status === 'day_discussion') &&
      /^vote(?:\s+(?:#?\d{1,2}|skip|@\d+))?$/i.test(text)
    ) {
      return true;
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
  ['uno', 'CALL_UNO'],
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
]);

const TAROT_SUB_ACTIONS: ReadonlyMap<string, TarotAction['type']> = new Map([
  ['draw', 'DRAW'],
  ['tarik', 'TARIK'],
  ['read', 'READ'],
  ['baca', 'READ'],
]);

const LADDER_SUB_ACTIONS: ReadonlyMap<string, SnakesAndLaddersAction['type']> = new Map([
  ['roll', 'ROLL'],
  ['kocok', 'ROLL'],
  ['lempar', 'ROLL'],
]);

const MONOPOLY_SUB_ACTIONS: ReadonlyMap<string, SpeedMonopolyAction['type']> = new Map([
  ['roll', 'ROLL'],
  ['kocok', 'ROLL'],
  ['lempar', 'ROLL'],
  ['buy', 'BUY'],
  ['beli', 'BUY'],
  ['skip', 'SKIP_BUY'],
  ['lewat', 'SKIP_BUY'],
  ['upgrade', 'UPGRADE'],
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
      return resolveSimpleAction(WEREWOLF_SUB_ACTIONS, args, actor);
    case 'tarot':
      return resolveSimpleAction(TAROT_SUB_ACTIONS, args, actor);
    case 'ular_tangga':
      return resolveSimpleAction(LADDER_SUB_ACTIONS, args, actor);
    case 'speed_monopoly':
      return resolveSimpleAction(MONOPOLY_SUB_ACTIONS, args, actor);
    case 'hot_potato':
      return { kind: 'unknown' };
  }
}

/** Per-game customConfig applied when the plugin opens a session from a chat command. */
function buildStartConfig(
  gameType: ArcadeGameType,
  sub: string,
  args: readonly string[],
): Record<string, unknown> | undefined {
  if (gameType === 'tarot') {
    const count = sub === '3' || sub === 'three' ? 3 : 1;
    const question = args.slice(1).join(' ').trim();
    return { count, question: question || undefined };
  }
  // Blackjack opens a lobby; hands are only dealt on `!bj deal` (START).
  if (gameType === 'blackjack') {
    return { autoStart: false };
  }
  return undefined;
}

const START_SUBCOMMANDS: ReadonlySet<string> = new Set(['start', 'mulai', 'deal']);

export const ARCADE_GAME_GUIDES: Partial<Record<ArcadeGameType, (prefix: string) => string>> = {
  wordle: (p) => [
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
  ].join('\n'),

  lms_quiz: (p) => [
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
  ].join('\n'),

  blackjack: (p) => [
    '🃏 *BLACKJACK 21 (VS DEALER AI)*',
    '',
    'Dekati angka 21 tanpa lewat (Bust). Dealer hit s/d 17.',
    '',
    '*Cara Main:*',
    `1. Buka meja: \`${p}bj start\``,
    `2. Gabung meja: \`${p}bj join\``,
    `3. Mulai deal: \`${p}bj deal\``,
    '',
    '*Aksi Saat Giliranmu:*',
    `• \`${p}bj hit\` (atau ketik \`hit\`) — Ambil 1 kartu`,
    `• \`${p}bj stand\` (atau ketik \`stand\`) — Tahan kartu`,
    `• \`${p}bj double\` (atau ketik \`double\`) — Gandakan poin & ambil 1 kartu terakhir`,
  ].join('\n'),

  uno: (p) => [
    '🎴 *KARTU UNO (108 KARTU)*',
    '',
    'Buang kartu yang cocok warna atau angka dengan kartu meja.',
    'Kartu tangan dikirim rahasia via DM oleh bot.',
    '',
    '*Perintah:*',
    `• \`${p}uno start\` — Buka meja Uno`,
    `• \`${p}uno join\` — Ikut main | \`${p}uno mulai\` — Bagikan kartu`,
    `• \`${p}uno play <id> [warna]\` — Buang kartu (contoh: \`${p}uno play UNO-5\`)`,
    `• \`${p}uno draw\` — Ambil kartu dari deck`,
    `• \`${p}uno pass\` — Lewati giliran`,
  ].join('\n'),

  cash_and_guns: (p) => [
    '🔫 *CASH & GUNS (BLUFFING HEIST)*',
    '',
    'Game gertakan nodong & rebut jarahan.',
    'Pistol berisi 5 peluru kosong (CLICK) dan 3 peluru asli (BANG).',
    '',
    '*Ronde:*',
    `1. Lobi: \`${p}cng start\` | Gabung: \`${p}cng join\` | Mulai: \`${p}cng mulai\``,
    `2. *Fase Bidik (di DM)*: ketik \`aim @target click\` atau \`aim @target bang\``,
    `3. *Fase Nyali (di grup)*: pilih \`${p}cng stand\` (tahan) atau \`${p}cng duck\` (tiarap)`,
    '',
    'Kena 3 peluru BANG = gugur. Yang bertahan membagi jarahan.',
  ].join('\n'),

  ludo: (p) => [
    '🔴 *LUDO KLASIK 4 WARNA*',
    '',
    'Kelilingi 52 petak jalur utama menuju Finish (Step 56).',
    'Dadu 6 untuk keluar Base. Makan pion lawan untuk kirim balik ke Base.',
    '',
    '*Perintah:*',
    `• \`${p}ludo start\` — Buka meja | \`${p}ludo join\` — Gabung | \`${p}ludo mulai\` — Mulai`,
    `• \`${p}ludo roll\` (atau ketik \`kocok\` / \`roll\`) — Lempar dadu`,
    `• \`${p}ludo pion <1-4>\` — Gerakkan pion`,
  ].join('\n'),

  werewolf: (p) => [
    '🐺 *WEREWOLF (CLASSIC SOCIAL DEDUCTION)*',
    '',
    'Temukan Werewolf yang menyamar di antara warga desa sebelum malam menghabisi semua orang!',
    'Role klasik: *Werewolf*, *Seer*, *Guardian*, dan *Villager* (minimal 4 pemain).',
    '',
    '*Cara Main:*',
    `1. Buka lobi: \`${p}ww start\``,
    `2. Gabung lobi: \`${p}ww join\` (atau ketik \`join\`)`,
    `3. Host mulai: \`${p}ww start\` (role & aksi malam dikirim rahasia lewat DM)`,
    `4. Diskusi & voting siang: \`${p}ww vote <angka>\` (atau ketik \`vote <angka>\` / \`vote skip\`)`,
    '',
    '*Perintah Lain:*',
    `• \`${p}ww status\` — Lihat fase & daftar pemain hidup`,
    `• \`${p}ww stop\` — Batalkan sesi aktif`,
  ].join('\n'),
};

export function createArcadePlugin(
  whatsapp: WhatsAppPort,
  options: ArcadePluginOptions = {},
): Plugin {
  if (options.service) {
    sharedService = options.service;
  }

  let gatekeeperRef: GatekeeperService | undefined;
  const rawJidByNormalized = new Map<string, string>();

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

  const dispatchOutput = async (
    ctx: CommandContext | null,
    out: ArcadeDispatchOutput,
    activeWhatsapp: WhatsAppPort,
    fallbackChatJid: string,
  ): Promise<void> => {
    if (!out.handled || !out.result) return;
    const targetJid = out.groupJid ?? fallbackChatJid;
    const mentions = (out.result.mentions ?? []).filter((j) => j && !j.startsWith('bot:'));

    // 1. Deliver any private Direct Messages (e.g., Werewolf roles/night prompts, Uno hands, LMS)
    const failedDmRecipients: string[] = [];
    if (Array.isArray(out.result.directMessages)) {
      for (const dm of out.result.directMessages) {
        const dmTarget = resolveDmRecipientJid(dm.recipientJid);
        const dmBanner = loadStaticBannerAsset(dm.imageAsset);
        let delivered = false;
        if (dmBanner && activeWhatsapp.sendMedia) {
          delivered = await activeWhatsapp
            .sendMedia(dmTarget, {
              kind: 'image',
              data: new Uint8Array(dmBanner),
              mimeType: 'image/jpeg',
              caption: dm.text,
            })
            .then(() => true)
            .catch(async () => {
              if (!activeWhatsapp.sendText) return false;
              return await activeWhatsapp
                .sendText(dmTarget, dm.text)
                .then(() => true)
                .catch(() => false);
            });
        } else if (activeWhatsapp.sendText) {
          delivered = await activeWhatsapp
            .sendText(dmTarget, dm.text)
            .then(() => true)
            .catch(() => false);
        }
        if (!delivered && dm.recipientJid && !dm.recipientJid.startsWith('bot:')) {
          failedDmRecipients.push(dmTarget);
        }
      }
    }

    const notifyDmFailures = async (): Promise<void> => {
      if (failedDmRecipients.length === 0) return;
      const uniqueTargets = [...new Set(failedDmRecipients)];
      const tags = uniqueTargets.map((j) => `@${j.split('@')[0]}`).join(', ');
      const warnText = `⚠️ Gagal mengirim DM rahasia ke ${tags}. Pastikan kamu sudah pernah chat pribadi (DM) bot terlebih dahulu agar bot dapat mengirim pesan!`;
      if (ctx) {
        await ctx.reply(warnText, { mentions: uniqueTargets }).catch(() => undefined);
      } else if (activeWhatsapp.sendText && targetJid.endsWith('@g.us')) {
        await activeWhatsapp.sendText(targetJid, warnText, { mentions: uniqueTargets }).catch(() => undefined);
      }
    };

    // 2. Deliver group broadcast or error
    if (!out.result.success && out.result.error) {
      const errMsg = `❌ ${out.result.error}`;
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
      await notifyDmFailures();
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
      await notifyDmFailures();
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
      await notifyDmFailures();
      return;
    }

    if (caption) {
      if (ctx) {
        await ctx.reply(caption, mentions.length > 0 ? { mentions } : undefined);
      } else if (activeWhatsapp.sendText) {
        await activeWhatsapp.sendText(targetJid, caption, mentions.length > 0 ? { mentions } : undefined);
      }
    }
    await notifyDmFailures();
  };


  const handleGameCommand = async (
    ctx: CommandContext,
    gameType: ArcadeGameType,
    activeWhatsapp: WhatsAppPort,
  ): Promise<void> => {
    const svc = getSharedService(options);
    const chatJid = ctx.message.remoteJid;
    const senderJid = ctx.message.senderJid
      ? (gameType === 'werewolf'
          ? rememberAndResolvePlayerJid(ctx.message.senderJid)
          : normalizeWhatsAppUserJid(ctx.message.senderJid))
      : chatJid;
    const senderName = ctx.message.pushName || 'Player';
    const sub = ctx.args[0]?.toLowerCase() ?? '';

    // Check if session exists in this chat
    const session = svc.getActiveSession(chatJid);

    // 1. Leaderboard / Status
    if (sub === 'leaderboard' || sub === 'top' || sub === 'lb') {
      const top = svc.getLeaderboard(10);
      if (top.length === 0) {
        await ctx.reply('📊 Belum ada data pertandingan arcade yang tercatat.');
        return;
      }
      const lines = top.map((t, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
        return `${medal} *${t.displayName}* — Skor: ${t.totalScore} | Menang: ${t.totalWins}/${t.totalGames}`;
      });
      await ctx.reply(`🏆 *ARCADE LEADERBOARD TOP 10*\n\n${lines.join('\n')}`);
      return;
    }

    // 2. Cancel active game
    if (sub === 'cancel' || sub === 'batal' || sub === 'stop') {
      if (!session || session.gameType !== gameType) {
        await ctx.reply(`⚠️ Tidak ada game *${gameType}* yang sedang aktif di grup ini.`);
        return;
      }
      const cancelled = await svc.cancelSession(chatJid);
      if (cancelled) {
        await ctx.reply(`🛑 Sesi game *${gameType}* telah dibatalkan.`);
      }
      return;
    }

    // Werewolf group & policy guard
    if (gameType === 'werewolf') {
      if (!chatJid.endsWith('@g.us') && sub !== 'help' && sub !== 'bantuan' && sub !== 'panduan' && sub !== 'leaderboard' && sub !== 'top' && sub !== 'lb') {
        await ctx.reply('🐺 Game *Werewolf* dimainkan bersama di grup OOC / Bot Room. Jika kamu sedang dalam fase malam, cukup balas angka target langsung di DM ini.');
        return;
      }
      if (chatJid.endsWith('@g.us') && gatekeeperRef) {
        const policy = gatekeeperRef.getContextPolicy(chatJid);
        if (policy === 'silent' || policy === 'moderator_only') {
          await ctx.reply('⚠️ Game *Werewolf* hanya dapat dimainkan di grup *OOC* atau *Bot Room* (bukan di ruang RP/IC).');
          return;
        }
      }
    }

    // 3. Bare command (No args) OR Help command
    if (!sub || sub === 'help' || sub === 'bantuan' || sub === 'panduan') {
      // If there is an active session for this game, show board/status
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

      // No active game: Show curated guide!
      const guideFn = ARCADE_GAME_GUIDES[gameType];
      if (guideFn) {
        await ctx.reply(guideFn(ctx.prefix));
        return;
      }
    }

    // 4. Board / Papan inspection
    if (sub === 'board' || sub === 'papan' || sub === 'status') {
      if (!session || session.gameType !== gameType) {
        await ctx.reply(`⚠️ Tidak ada game *${gameType}* yang sedang aktif di grup ini.`);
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
      (gameType === 'tarot' && (sub === '1' || sub === '3' || sub === 'single' || sub === 'three' || sub === 'tarik' || sub === 'draw')) ||
      (gameType === 'wordle' && /^[a-z]{5}$/i.test(sub));

    if (!session) {
      if (!isStartTrigger) {
        const guideFn = ARCADE_GAME_GUIDES[gameType];
        await ctx.reply(
          `⚠️ Belum ada game *${gameType}* yang aktif di grup ini.\nKetik \`${ctx.prefix}${ctx.commandName} start\` untuk memulai, atau lihat panduan:\n\n${guideFn ? guideFn(ctx.prefix) : ''}`
        );
        return;
      }

      // Pure arcade: zero wager
      const wagerAmount = 0;

      // Per-game start config (Tarot spread count, Blackjack lobby-first)
      const customConfig = buildStartConfig(gameType, sub, ctx.args);

      await ctx.react('🎮');
      const out = await svc.startGame({
        groupJid: chatJid,
        gameType,
        hostJid: senderJid,
        hostName: senderName,
        wagerAmount,
        customConfig,
      });

      // If Wordle was started directly with a 5-letter guess word:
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
        `⚠️ Masih ada sesi *${session.gameType}* yang aktif di grup ini. Selesaikan atau batalkan dulu sesi tersebut (\`cancel\` pada perintah game-nya).`,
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

    // Werewolf vote subcommand: !ww vote [num|@mention|skip]
    if (gameType === 'werewolf' && (sub === 'vote' || sub === 'pilih' || sub === 'voting')) {
      const arg = (ctx.args[1] ?? '').trim();
      const typedMention = arg.match(/^@(\d+)$/)?.[1];
      const mentioned = ctx.message.mentionedJids?.[0] ?? (typedMention ? `${typedMention}@s.whatsapp.net` : undefined);
      const numMatch = arg.match(/^#?(\d{1,2})$/);
      const isSkip = /^(skip|lewat|abstain)$/i.test(arg);
      const out = await svc.dispatchAction({
        groupJid: chatJid,
        renderPng: false,
        action: {
          type: 'VOTE',
          playerJid: senderJid,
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

    // Game-specific actions (e.g. `!uno play <card>`, `!bj hit`, `!ludo pion 2`, `!cng stand`)
    const resolution = resolveArcadeAction(gameType, ctx.args, {
      playerJid: senderJid,
      playerName: senderName,
    });
    if (resolution.kind === 'invalid') {
      await ctx.reply(`⚠️ ${resolution.error}`);
      return;
    }
    if (resolution.kind === 'unknown') {
      const guideFn = ARCADE_GAME_GUIDES[gameType];
      await ctx.reply(
        `⚠️ Perintah \`${ctx.prefix}${ctx.commandName} ${sub}\` tidak dikenali untuk game *${gameType}*.${guideFn ? `\n\n${guideFn(ctx.prefix)}` : ''}`,
      );
      return;
    }
    const out = await svc.dispatchAction({
      groupJid: chatJid,
      action: resolution.action,
    });
    await dispatchOutput(ctx, out, activeWhatsapp, chatJid);
  };

  return {
    name: 'arcade',
    async load(context: PluginContext) {
      const activeWhatsapp = whatsapp;
      const svcForWiring = getSharedService(options);
      gatekeeperRef = context.services?.has?.('gatekeeper')
        ? (context.services.get('gatekeeper') as GatekeeperService)
        : undefined;
      if (gatekeeperRef) {
        svcForWiring.setIdentityAliasResolver((jid) => gatekeeperRef!.getIdentityAliases(jid));
      }
      svcForWiring.setTimeoutBroadcastHandler(async (groupJid, out) => {
        await dispatchOutput(null, out, activeWhatsapp, groupJid);
      });

      // 1. Wordle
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
        description: 'Ludo 4 warna (keluar base angka 6, makan pion lawan, jalur finish)',
        category: 'fun',
        menuOrder: 25,
        cooldownMs: 1500,
        handler: async (ctx: CommandContext) => {
          await handleGameCommand(ctx, 'ludo', activeWhatsapp);
        },
      });

      // 7. Werewolf
      context.commands.register({
        name: 'werewolf',
        aliases: ['ww'],
        description: 'Werewolf klasik: role rahasia via DM (Werewolf, Seer, Guardian, Villager) & sidang voting',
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
          const svc = getSharedService(options);
          const top = svc.getLeaderboard(10);
          if (top.length === 0) {
            await ctx.reply('📊 Belum ada data pertandingan arcade yang tercatat.');
            return;
          }
          const lines = top.map((t, idx) => {
            const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
            return `${medal} *${t.displayName}* — Skor: ${t.totalScore} | Menang: ${t.totalWins}/${t.totalGames}`;
          });
          await ctx.reply(`🏆 *ARCADE LEADERBOARD TOP 10*\n\n${lines.join('\n')}`);
        },
      });

      // Ambient chat & Secret DM Hook
      context.events.on('message.received', async (message: CoreMessage) => {
        if (message.fromMe || !message.text) return;
        const svc = getSharedService(options);
        const isDm = !message.remoteJid.endsWith('@g.us');
        const rawText = message.text.trim();

        // 1. Direct Message (DM) Secret Actions (Werewolf, LMS Quiz, Cash & Guns)
        if (isDm && message.senderJid) {
          rememberAndResolvePlayerJid(message.senderJid);
          const out = await svc.dispatchDirectMessageAction({
            senderJid: message.senderJid,
            text: rawText,
            mentionedJids: message.mentionedJids ? [...message.mentionedJids] : undefined,
          });
          if (out.handled) {
            await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          }
          return;
        }

        // 2. In-Group Ambient Game Actions
        const session = svc.getActiveSession(message.remoteJid);
        if (!session) return;

        // Skip standard prefixed commands
        const prefix = context.config?.commandPrefix || '!';
        if (rawText.startsWith(prefix)) return;

        if (!isArcadeMoveOrDm(svc, { remoteJid: message.remoteJid, senderJid: message.senderJid, text: rawText })) {
          return;
        }

        const senderJid = message.senderJid ? normalizeWhatsAppUserJid(message.senderJid) : message.remoteJid;
        const senderName = message.pushName || 'Player';

        // Hot Potato `.pass @target`
        if (session.gameType === 'hot_potato' && /^\.pass\b/i.test(rawText)) {
          const targetRaw = message.mentionedJids?.[0];
          if (!targetRaw) return;
          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: 'PASS',
              playerJid: senderJid,
              payload: { targetJid: targetRaw, playerName: senderName },
            },
          });
          await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
          return;
        }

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

        // Werewolf ambient lobby join & day vote
        if (session.gameType === 'werewolf') {
          const wwPlayerJid = message.senderJid
            ? rememberAndResolvePlayerJid(message.senderJid)
            : message.remoteJid;
          if (session.state?.status === 'lobby' && /^(join|ikut)$/i.test(rawText)) {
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
          const voteMatch = rawText.match(/^vote(?:\s+(?:#?(\d{1,2})|(skip)|@(\d+)))?$/i);
          if (voteMatch && (session.state?.status === 'day_vote' || session.state?.status === 'day_discussion')) {
            // `vote @628xxx`: prefer the structured mention; fall back to the typed digits.
            const mentionedRaw = message.mentionedJids?.[0] ?? (voteMatch[3] ? `${voteMatch[3]}@s.whatsapp.net` : undefined);
            const out = await svc.dispatchAction({
              groupJid: message.remoteJid,
              renderPng: false,
              action: {
                type: 'VOTE',
                playerJid: wwPlayerJid,
                payload: {
                  playerName: senderName,
                  skip: Boolean(voteMatch[2]) || undefined,
                  targetNumber: voteMatch[1] ? Number.parseInt(voteMatch[1], 10) : undefined,
                  targetJid: mentionedRaw ? rememberAndResolvePlayerJid(mentionedRaw) : undefined,
                },
              },
            });
            await dispatchOutput(null, out, activeWhatsapp, message.remoteJid);
            return;
          }
        }

        // Board games roll / buy / skip
        if (
          (session.gameType === 'ular_tangga' ||
            session.gameType === 'ludo' ||
            session.gameType === 'speed_monopoly') &&
          /^(roll|kocok|lempar|buy|beli|skip|lewat)$/i.test(rawText)
        ) {
          let actionType = 'ROLL';
          if (/^(buy|beli)$/i.test(rawText)) actionType = 'BUY';
          if (/^(skip|lewat)$/i.test(rawText)) actionType = 'SKIP_BUY';

          const out = await svc.dispatchAction({
            groupJid: message.remoteJid,
            action: {
              type: actionType,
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
