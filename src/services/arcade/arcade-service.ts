// ============================================================================
// ALLYBOT 7-MINIGAME ARCADE SERVICE (SESSION MANAGER, DM ROUTER, TIMERS & DB)
// Coordinates Pure TypeScript GameEngines with SQLite 3, Timers & PNG Rendering
// ============================================================================

import path from 'node:path';
import { initSqliteDatabase, type DatabaseInstance } from '../../storage-helpers.js';
import {
  type ArcadeGameType,
  type BaseGameAction,
  type CashGunsState,
  type GameActionResult,
  type GameEngine,
  type GamePlayer,
  WEREWOLF_BANNERS,
  buildWerewolfLobbyBroadcast,
  cashGunsPlayerByNumber,
  cashGunsPlayerNumber,
  createArcadeEngineRegistry,
  formatCashGunsAimList,
  formatCashGunsTargetList,
  getPendingNightActors,
  getPendingVoters,
  normalizeWerewolfRoleAlias,
  parseWerewolfClaim,
  type WerewolfState,
} from './arcade-engines.js';
import type { Logger } from 'pino';
import { renderArcadeGameStatePng } from './arcade-renderer.js';
import type { Service, ServiceContext, WhatsAppPort } from '../../framework/contracts.js';
import type { GroupModerationSuiteService } from '../group-moderation-suite-service.js';

export interface ActiveArcadeSession {
  readonly gameId: string;
  readonly groupJid: string;
  readonly gameType: ArcadeGameType;
  hostJid: string;
  state: any;
  createdAt: number;
  updatedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  generation: number;
  abortController: AbortController;
  extraTimers: Set<ReturnType<typeof setTimeout>>;
  /**
   * W-M3: watchdog fase Werewolf non-lobi (safety net). Terpisah dari
   * `timer` generik dan `extraTimers` runner pacing: tidak direset aksi
   * sesama fase, dan di-arm ulang oleh bumpSessionGeneration.
   */
  watchdogTimer: ReturnType<typeof setTimeout> | null;
  watchdogKey: string | null;
}

/**
 * W-M3: margin watchdog di atas `phaseTimeoutMs` engine. Harus lebih besar
 * dari selisih terlama antara pacing runner dan phaseTimeoutMs agar timing
 * normal tidak pernah dipotong watchdog:
 * - day_investigation: diskusi runner s.d. 180 dtk vs phaseTimeout 120 dtk.
 * - role_distribution: DM kartu 16 pemain + tunggu Servant 45 dtk + jeda
 *   ~75 dtk vs phaseTimeout 10 dtk.
 * - day_vote_dm: DM surat suara + kompensasi s.d. ~80 dtk vs 45 dtk.
 * - night: DM prompt + timer 60 dtk vs 60 dtk.
 * 180 dtk menutup semua selisih itu plus latensi/retry kirim WhatsApp;
 * watchdog hanya menyelamatkan fase yang benar-benar macet.
 */
export const WEREWOLF_WATCHDOG_MARGIN_MS = 180_000;

/**
 * W-H4: pengumuman jujur saat boot menemukan game Werewolf yang terputus
 * restart/crash. State game hanya di memori, jadi ronde tidak bisa
 * dilanjutkan — katakan apa adanya, tanpa enum fase internal.
 */
export const WEREWOLF_RESTART_NOTICE_MESSAGE =
  '⚠️ *Game Werewolf dibatalkan* — bot sempat restart/terputus saat permainan ' +
  'berjalan, jadi ronde sebelumnya tidak bisa dilanjutkan. Mohon maaf atas ' +
  'ketidaknyamanannya; silakan mulai ronde baru dengan `!ww start`.';

export interface WerewolfGroupRecoveryRecord {
  readonly groupJid: string;
  readonly gameId: string;
  readonly wasClosedBefore: boolean;
  readonly originalAdminJids: string[];
  readonly demotedAdminJids: string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  /**
   * W-H4: fase terakhir yang tercatat sebelum restart ('finished' /
   * 'cancelled' berarti game sudah berakhir, sisa record hanya menunggu
   * restore grup — jangan umumkan pembatalan). Null pada record lama
   * sebelum kolom ini ada: record hanya dibuat saat START, jadi dianggap
   * game sedang berjalan.
   */
  readonly lastPhase?: string | null;
  /** W-H4: pengumuman pembatalan restart sudah terkirim (anti-spam retry). */
  readonly restartNoticeSent?: boolean;
}

export interface ArcadeDispatchOutput {
  readonly handled: boolean;
  readonly groupJid?: string;
  readonly gameType?: ArcadeGameType;
  readonly result?: GameActionResult<any>;
  readonly boardPng?: Buffer;
  /** Diisi triggerTurnTimeout: game yang timeout (untuk cleanup terarah). */
  readonly gameId?: string;
  /** Diisi triggerTurnTimeout: status fase sebelum timeout. */
  readonly previousStatus?: string;
  /**
   * Diisi dispatchDirectMessageAction bila aksi DM Werewolf tidak tercatat
   * (sesi tidak ditemukan untuk pengirim, atau fase aksi DM sedang tidak
   * berjalan). Plugin mencatatnya ke journal dengan reason code ini agar
   * kegagalan DM bisa diaudit — sebelumnya jalur ini diam total.
   */
  readonly dmFailureReason?: 'ww_dm_no_session' | 'ww_dm_phase_closed';
}

export interface ArcadeLeaderboardEntry {
  readonly userJid: string;
  readonly displayName: string;
  readonly totalGames: number;
  readonly totalWins: number;
  readonly totalScore: number;
  readonly updatedAt: number;
}

/** Cap poin Arcade dari satu pertandingan Cash & Guns. */
export const CASH_GUNS_ARCADE_POINTS_CAP = 120;

/**
 * Konversi loot Cash & Guns (dolar mentah, mis. $85.000) ke poin Arcade
 * yang wajar setara game lain: loot/1000 dibulatkan, cap 120, min 0.
 * Loot mentah tidak pernah masuk total_score.
 */
export function cashGunsLootToArcadePoints(loot: number): number {
  if (!Number.isFinite(loot) || loot <= 0) return 0;
  return Math.min(CASH_GUNS_ARCADE_POINTS_CAP, Math.round(loot / 1000));
}

export function normalizeWhatsAppUserJid(rawJid: string): string {
  const trimmed = (rawJid || '').trim();
  if (!trimmed) return '';
  if (trimmed.endsWith('@g.us')) return trimmed;
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) {
    const userPart = trimmed.split(':')[0] ?? trimmed;
    return `${userPart}@s.whatsapp.net`;
  }
  const rawUser = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1) || 's.whatsapp.net';
  const userPart = rawUser.split(':')[0] ?? rawUser;
  return `${userPart}@${domain}`;
}

/**
 * Pola aksi DM Werewolf yang JELAS-JELAS aksi game (kata kunci + nomor
 * target, atau konteks `ww`/`werewolf` eksplisit). Dipakai untuk membalas
 * jujur — bukan diam — bila aksi tidak bisa dicatat. Angka polos TANPA kata
 * kunci sengaja tidak termasuk: itu bisa obrolan biasa ke AI dan tidak boleh
 * dibajak, terutama bila pengirim tidak dikenal sebagai pemain game aktif.
 */
export const WW_DM_EXPLICIT_ACTION_RE =
  /^(?:[!./?]?(?:ww|werewolf)\s+\S.*|(?:vote|pilih|voting|kill|bunuh|mangsa|terawang|seer|guard|lindungi|lindung|protect|shoot|tembak|track|lacak|serang|hakim|judge|double|bloodlust|amuk\s+darah|amukdarah)\s+#?\d{1,2}(?:\s+#?\d{1,2})?|peranku)$/i;

/**
 * Pola aksi DM Werewolf untuk pengirim yang SUDAH dikenal sebagai pemain
 * sesi Werewolf aktif: angka polos pun hampir pasti percobaan aksi, jadi
 * bila fasenya sedang tidak berjalan pemain berhak tahu aksinya tidak
 * tercatat — bukan diam.
 */
export const WW_DM_PLAYER_ACTION_RE =
  /^(?:[!./?]?(?:ww|werewolf)\s+\S.*|(?:vote|pilih|voting|kill|bunuh|mangsa|terawang|seer|cek|guard|lindungi|lindung|protect|shoot|tembak|track|lacak|sk|serang|hakim|judge|double|bloodlust|amuk\s+darah|amukdarah)\s+#?\d{1,2}(?:\s+#?\d{1,2})?|#?\d{1,2}(?:\s+#?\d{1,2})?|#?\d{1,2}\s+[a-z][a-z -]*|tanya\s+\S+|skip|lewat|abstain|kartu|peranku)$/i;

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

function uniqueStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = (raw || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Terminal (tidak bisa dipulihkan dengan retry) vs sementara.
 *
 * Hanya 404/410 yang terminal: target sudah keluar grup / grup sudah
 * tidak ada. 401/403 bersifat SEMENTARA — bot saat ini bukan admin
 * (atau sesinya belum terotorisasi) tapi bisa jadi admin lagi nanti;
 * baris recovery HARUS dipertahankan agar retry di lain waktu masih
 * bisa memulihkan grup (R1, review playbook 2026-12-07).
 */
function isPermanentWhatsAppModerationError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as { statusCode?: number; output?: { statusCode?: number }; message?: string };
  const code = anyErr.statusCode ?? anyErr.output?.statusCode;
  if (code === 404 || code === 410) return true;
  if (code === 401 || code === 403) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(404|410|item-not-found|not-a-participant|gone)\b/i.test(msg);
}

/** DM Cash & Guns: apakah teks ini upaya membidik (bukan obrolan biasa)? */
function isCashGunsAimAttempt(text: string): boolean {
  return (
    /\b(?:aim|bidik|tembak|click|bang)\b/i.test(text) ||
    /^(?:[!./?]?\s*)?(?:cng|cashguns)\b/i.test(text)
  );
}

/** Alias warna Uno untuk input DM ("3 merah" -> chosenColor 'red'). */
const UNO_DM_COLOR_ALIASES: ReadonlyMap<string, 'red' | 'yellow' | 'green' | 'blue'> = new Map([
  ['red', 'red'],
  ['merah', 'red'],
  ['yellow', 'yellow'],
  ['kuning', 'yellow'],
  ['green', 'green'],
  ['hijau', 'green'],
  ['blue', 'blue'],
  ['biru', 'blue'],
]);

type CashGunsAimParse =
  | { readonly kind: 'action'; readonly targetJid: string; readonly bullet: 'CLICK' | 'BANG' }
  | { readonly kind: 'hint'; readonly error: string };

function cashGunsAimHint(state: unknown, shooterJid: string, detail?: string): string {
  const players: GamePlayer[] = Array.isArray((state as { players?: unknown })?.players)
    ? ((state as { players: GamePlayer[] }).players ?? [])
    : [];
  const firstOpponentIdx = players.findIndex((pl) => pl.jid !== shooterJid && !pl.isEliminated);
  const example = firstOpponentIdx >= 0 ? `${firstOpponentIdx + 1}` : '2';
  const status = (state as { status?: string })?.status;
  const phaseNote =
    status && status !== 'aiming' ? `Sekarang bukan fase membidik (fase: ${status}). ` : '';
  return (
    `${phaseNote}🔫 Balas nomor target + peluru — contoh: \`${example} click\` atau \`${example} bang\`` +
    `${detail ? ` — ${detail}` : ''}\n🎯 Target:\n${formatCashGunsTargetList(players, shooterJid) || '—'}`
  );
}

type CashGunsGodfatherParse =
  | { readonly kind: 'skip' }
  | { readonly kind: 'redirect'; readonly shooterJid: string; readonly newTargetJid: string }
  | { readonly kind: 'hint'; readonly error: string };

function cashGunsGodfatherHint(state: unknown, detail?: string): string {
  const players: GamePlayer[] = Array.isArray((state as { players?: unknown })?.players)
    ? ((state as { players: GamePlayer[] }).players ?? [])
    : [];
  const godfatherJid = (state as { godfatherJid?: string })?.godfatherJid;
  const godfather = players.find((pl) => pl.jid === godfatherJid);
  const who = godfather
    ? `#${cashGunsPlayerNumber(players, godfather.jid)} ${godfather.name}`
    : 'Godfather ronde ini';
  const lines = [
    `👑 *HAK ISTIMEWA GODFATHER* — ${who} boleh memerintahkan SATU penembak mengalihkan bidikannya.`,
  ];
  if (detail) lines.push(detail);
  lines.push('');
  if (players.length > 0) lines.push(formatCashGunsAimList(state as CashGunsState), '');
  lines.push(
    'Balas `arahkan <nomor penembak> ke <nomor target baru>` (contoh: `arahkan 2 ke 4`) atau `skip`.',
  );
  return lines.join('\n');
}

/**
 * Pesan awal Wordle: cara main + arti warna + format tebakan + sisa tebakan.
 *
 * Panduan yang sama juga ada di ARCADE_GAME_GUIDES.wordle (arcade.ts) tapi
 * hanya tampil saat pemain mengetik `!wordle` / `help` — pemain baru yang
 * langsung `!wordle start` tidak pernah melihatnya. Karena itu pesan awal
 * sesi membawa sendiri instruksi singkatnya (tetap 5 huruf, 6 tebakan).
 */
function buildWordleStartBroadcast(displayName: string, maxAttempts: number): string {
  return [
    `🎮 *${displayName}* berhasil disiapkan!`,
    '',
    `Tebak kata rahasia 5 huruf dalam ${maxAttempts} kesempatan.`,
    '',
    '🟩 Hijau: huruf & posisi tepat',
    '🟨 Kuning: huruf ada di kata, posisi salah',
    '⬛ Abu: huruf tidak ada di kata',
    '',
    'Cara menebak: ketik langsung kata 5 huruf, atau `!wordle <kata>` — contoh: `!wordle rumah`.',
    `Sisa tebakan: *${maxAttempts}/${maxAttempts}*.`,
  ].join('\n');
}


export class ArcadeService implements Service {
  public readonly name = 'arcade';
  private readonly engines = createArcadeEngineRegistry();
  private readonly sessions = new Map<string, ActiveArcadeSession>();
  // W-M2: satu pemain bisa terindeks ke beberapa sesi (mis. sesi lama yang
  // belum bersih); nilai Set agar entri sesi lain tidak tertimpa diam-diam.
  private readonly playerGroupIndex = new Map<string, Set<string>>();
  private readonly memoryStats = new Map<string, ArcadeLeaderboardEntry>();
  private readonly werewolfRecoveryMemory = new Map<string, WerewolfGroupRecoveryRecord>();
  // A5: record memori yang persist DB-nya gagal (lebih baru dari baris DB)
  // dan tombstone delete yang gagal — baris DB lama tidak boleh menimpa
  // memori atau menghidupkan record yang sudah selesai dipulihkan.
  private readonly werewolfRecoveryDirty = new Set<string>();
  private readonly werewolfRecoveryDeleted = new Set<string>();
  private readonly inFlightWerewolfRecoveries = new Set<string>();
  private logger?: Logger;
  private db: DatabaseInstance | null = null;
  private readonly dbPath: string;
  private readonly enableAutoTimers: boolean;
  private readonly werewolfWatchdogMarginMs: number;
  private readonly inFlightRestartNotices = new Set<string>();
  private werewolfPacingManaged = false;
  public whatsapp?: WhatsAppPort;
  private moderationSuite?: GroupModerationSuiteService;
  private unbindRecoveryConnectionListener?: () => void;
  private onTimeoutBroadcast?: (
    groupJid: string,
    output: ArcadeDispatchOutput,
  ) => Promise<void>;
  private identityAliasResolver?: (jid: string) => string[];

  constructor(options?: {
    dbPath?: string;
    enableAutoTimers?: boolean;
    whatsapp?: WhatsAppPort;
    moderationSuite?: GroupModerationSuiteService;
    onTimeoutBroadcast?: (groupJid: string, output: ArcadeDispatchOutput) => Promise<void>;
    /** Override margin watchdog W-M3 (tes); default WEREWOLF_WATCHDOG_MARGIN_MS. */
    werewolfWatchdogMarginMs?: number;
    logger?: Logger;
  }) {
    this.dbPath = options?.dbPath ?? path.join(process.cwd(), 'data', 'allybot-arcade.sqlite');
    this.enableAutoTimers = options?.enableAutoTimers ?? false;
    this.werewolfWatchdogMarginMs =
      typeof options?.werewolfWatchdogMarginMs === 'number' &&
      options.werewolfWatchdogMarginMs >= 0
        ? options.werewolfWatchdogMarginMs
        : WEREWOLF_WATCHDOG_MARGIN_MS;
    this.whatsapp = options?.whatsapp;
    this.moderationSuite = options?.moderationSuite;
    this.onTimeoutBroadcast = options?.onTimeoutBroadcast;
    this.logger = options?.logger;
  }

  public async initialize(context?: ServiceContext): Promise<void> {
    if (!this.logger && context?.logger) this.logger = context.logger;
    this.ensureDb();
    if (!this.moderationSuite && context?.services?.has?.('group-moderation-suite')) {
      try {
        this.moderationSuite = context.services.get<GroupModerationSuiteService>(
          'group-moderation-suite',
        );
      } catch {
        // Optional service; stay fail-soft if unavailable.
      }
    }
    await this.recoverCrashedWerewolfGroups();
  }

  public setModerationSuite(suite?: GroupModerationSuiteService): void {
    this.moderationSuite = suite;
  }

  public getModerationSuite(): GroupModerationSuiteService | undefined {
    return this.moderationSuite;
  }

  public setWerewolfPacingManaged(managed: boolean): void {
    this.werewolfPacingManaged = managed;
    if (managed) {
      // W-M3: sesi non-lobi yang sudah berjalan saat pacing diaktifkan
      // tetap harus punya watchdog, bukan menunggu aksi berikutnya.
      for (const session of this.sessions.values()) {
        if (session.gameType === 'werewolf' && session.state?.status !== 'lobby') {
          this.armWerewolfWatchdog(session);
        }
      }
    }
  }

  public isWerewolfPacingManaged(): boolean {
    return this.werewolfPacingManaged;
  }

  public isAutoTimersEnabled(): boolean {
    return this.enableAutoTimers;
  }

  private ensureDb(): DatabaseInstance | null {
    if (this.db) return this.db;
    try {
      const db = initSqliteDatabase(this.dbPath);
      db.exec(`
        CREATE TABLE IF NOT EXISTS arcade_player_stats (
          user_jid TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          total_games INTEGER NOT NULL DEFAULT 0,
          total_wins INTEGER NOT NULL DEFAULT 0,
          total_score INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS arcade_match_history (
          game_id TEXT PRIMARY KEY,
          group_jid TEXT NOT NULL,
          game_type TEXT NOT NULL,
          winner_jids TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS werewolf_group_recovery (
          group_jid TEXT PRIMARY KEY,
          game_id TEXT NOT NULL,
          was_closed_before INTEGER NOT NULL DEFAULT 0,
          original_admin_jids TEXT NOT NULL DEFAULT '[]',
          demoted_admin_jids TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_phase TEXT,
          restart_notice_sent INTEGER NOT NULL DEFAULT 0
        );
      `);
      // W-H4: migrasi tabel lama (CREATE IF NOT EXISTS tidak menambah kolom).
      // Guarded per kolom agar idempoten; hanya berjalan saat boot proses
      // ini membuka DB, bukan dijalankan manual ke DB produksi.
      try {
        const columns = db
          .prepare('PRAGMA table_info(werewolf_group_recovery)')
          .all() as Array<{ name: string }>;
        const columnNames = new Set(columns.map((c) => c.name));
        if (!columnNames.has('last_phase')) {
          db.exec('ALTER TABLE werewolf_group_recovery ADD COLUMN last_phase TEXT');
        }
        if (!columnNames.has('restart_notice_sent')) {
          db.exec(
            'ALTER TABLE werewolf_group_recovery ADD COLUMN restart_notice_sent INTEGER NOT NULL DEFAULT 0',
          );
        }
      } catch {
        // Fail-soft: jalur recovery tetap jalan dengan kolom lama; query
        // berkolom baru jatuh ke salinan memori bila migrasi gagal.
      }
      this.db = db;
      return db;
    } catch {
      return null;
    }
  }

  // ==========================================================================
  // WEREWOLF SQLITE CRASH RECOVERY & ADMIN RESTORATION
  // ==========================================================================

  /**
   * A5: satu jalur persist recovery (upsert seluruh record). Kegagalan
   * tulis TIDAK ditelan diam-diam: record ditandai dirty agar salinan
   * memori yang lebih baru tidak ditimpa baris DB lama pada pembacaan
   * berikutnya, dan persist dicoba lagi saat record dibaca/dimutasi.
   */
  private persistWerewolfRecovery(record: WerewolfGroupRecoveryRecord): boolean {
    const db = this.ensureDb();
    if (!db) {
      this.werewolfRecoveryDirty.add(record.groupJid);
      return false;
    }
    try {
      db.prepare(
        `INSERT INTO werewolf_group_recovery (
           group_jid, game_id, was_closed_before, original_admin_jids, demoted_admin_jids, created_at, updated_at, last_phase, restart_notice_sent
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(group_jid) DO UPDATE SET
           game_id = excluded.game_id,
           was_closed_before = excluded.was_closed_before,
           original_admin_jids = excluded.original_admin_jids,
           demoted_admin_jids = excluded.demoted_admin_jids,
           updated_at = excluded.updated_at,
           last_phase = excluded.last_phase,
           restart_notice_sent = excluded.restart_notice_sent`,
      ).run(
        record.groupJid,
        record.gameId,
        record.wasClosedBefore ? 1 : 0,
        JSON.stringify(record.originalAdminJids),
        JSON.stringify(record.demotedAdminJids),
        record.createdAt,
        record.updatedAt,
        record.lastPhase ?? null,
        record.restartNoticeSent ? 1 : 0,
      );
      this.werewolfRecoveryDirty.delete(record.groupJid);
      return true;
    } catch (err) {
      this.werewolfRecoveryDirty.add(record.groupJid);
      this.logger?.error(
        { errorName: err instanceof Error ? err.name : 'UnknownError' },
        'werewolf recovery persist failed; in-memory copy kept',
      );
      return false;
    }
  }

  private mapWerewolfRecoveryRow(row: {
    group_jid: string;
    game_id: string;
    was_closed_before: number;
    original_admin_jids: string;
    demoted_admin_jids: string;
    created_at: number;
    updated_at: number;
    last_phase: string | null;
    restart_notice_sent: number;
  }): WerewolfGroupRecoveryRecord {
    return {
      groupJid: row.group_jid,
      gameId: row.game_id,
      wasClosedBefore: Boolean(row.was_closed_before),
      originalAdminJids: parseJsonStringArray(row.original_admin_jids),
      demotedAdminJids: parseJsonStringArray(row.demoted_admin_jids),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      lastPhase: row.last_phase ?? null,
      restartNoticeSent: Boolean(row.restart_notice_sent),
    };
  }

  /** updatedAt monoton agar mutasi semilisekon tetap terurut sesudah baris lama. */
  private nextRecoveryUpdatedAt(prev: WerewolfGroupRecoveryRecord): number {
    return Math.max(Date.now(), prev.updatedAt + 1);
  }

  public saveWerewolfRecovery(input: {
    groupJid: string;
    gameId: string;
    wasClosedBefore: boolean;
    originalAdminJids: readonly string[];
    demotedAdminJids: readonly string[];
    lastPhase?: string | null;
    restartNoticeSent?: boolean;
  }): WerewolfGroupRecoveryRecord {
    const now = Date.now();
    const record: WerewolfGroupRecoveryRecord = {
      groupJid: input.groupJid,
      gameId: input.gameId,
      wasClosedBefore: input.wasClosedBefore,
      originalAdminJids: uniqueStrings(input.originalAdminJids),
      demotedAdminJids: uniqueStrings(input.demotedAdminJids),
      createdAt: now,
      updatedAt: now,
      lastPhase: input.lastPhase ?? null,
      restartNoticeSent: input.restartNoticeSent ?? false,
    };

    this.werewolfRecoveryDeleted.delete(record.groupJid);
    this.werewolfRecoveryMemory.set(record.groupJid, record);
    this.persistWerewolfRecovery(record);
    return record;
  }

  public getWerewolfRecovery(groupJid: string): WerewolfGroupRecoveryRecord | undefined {
    // Tombstone: delete DB sebelumnya gagal; baris lama tidak boleh hidup lagi.
    if (this.werewolfRecoveryDeleted.has(groupJid)) {
      this.deleteWerewolfRecovery(groupJid);
      return undefined;
    }
    const memory = this.werewolfRecoveryMemory.get(groupJid);
    const db = this.ensureDb();
    if (db) {
      try {
        const row = db
          .prepare(
            `SELECT group_jid, game_id, was_closed_before, original_admin_jids, demoted_admin_jids, created_at, updated_at, last_phase, restart_notice_sent
             FROM werewolf_group_recovery
             WHERE group_jid = ?`,
          )
          .get(groupJid) as Parameters<ArcadeService['mapWerewolfRecoveryRow']>[0] | undefined;
        if (row) {
          const rec = this.mapWerewolfRecoveryRow(row);
          // A5: memori yang belum tersimpan (dirty) atau lebih baru menang
          // atas baris DB lama; pembacaan sekaligus menyembuhkan DB.
          if (
            memory &&
            (this.werewolfRecoveryDirty.has(groupJid) || memory.updatedAt > rec.updatedAt)
          ) {
            this.persistWerewolfRecovery(memory);
            return memory;
          }
          this.werewolfRecoveryMemory.set(groupJid, rec);
          return rec;
        }
      } catch {
        // Jatuh ke salinan memori di bawah.
      }
    }
    if (memory && this.werewolfRecoveryDirty.has(groupJid)) {
      this.persistWerewolfRecovery(memory);
    }
    return memory;
  }

  public addWerewolfDemotedAdmins(
    groupJid: string,
    newlyDemotedJids: readonly string[],
    expectedGameId?: string,
  ): WerewolfGroupRecoveryRecord | undefined {
    const cleaned = uniqueStrings(newlyDemotedJids);
    if (cleaned.length === 0) return this.getWerewolfRecovery(groupJid);

    const activeSession = this.sessions.get(groupJid);
    if (expectedGameId && (!activeSession || activeSession.gameId !== expectedGameId)) {
      return undefined;
    }

    const existing = this.getWerewolfRecovery(groupJid);
    if (expectedGameId && existing && existing.gameId !== expectedGameId) {
      return undefined;
    }

    if (!existing) {
      if (!activeSession) {
        return undefined;
      }
      return this.saveWerewolfRecovery({
        groupJid,
        gameId: activeSession.gameId,
        wasClosedBefore: false,
        originalAdminJids: cleaned,
        demotedAdminJids: cleaned,
        lastPhase:
          typeof activeSession.state?.status === 'string' ? activeSession.state.status : null,
      });
    }

    const mergedDemoted = uniqueStrings([...existing.demotedAdminJids, ...cleaned]);
    const mergedOriginal = uniqueStrings([...existing.originalAdminJids, ...cleaned]);
    const updated: WerewolfGroupRecoveryRecord = {
      ...existing,
      originalAdminJids: mergedOriginal,
      demotedAdminJids: mergedDemoted,
      updatedAt: this.nextRecoveryUpdatedAt(existing),
    };

    this.werewolfRecoveryMemory.set(groupJid, updated);
    this.persistWerewolfRecovery(updated);
    return updated;
  }

  /**
   * A5 rekonsiliasi: buang JID dari daftar promote-ulang (demote ternyata
   * ditolak WhatsApp, atau promote-ulang darurat sudah berhasil) tanpa
   * menghapus record — wasClosedBefore tetap dibutuhkan restore.
   * originalAdminJids tidak diubah (catatan historis admin awal).
   */
  public removeWerewolfDemotedAdmins(
    groupJid: string,
    jids: readonly string[],
    expectedGameId?: string,
  ): WerewolfGroupRecoveryRecord | undefined {
    const existing = this.getWerewolfRecovery(groupJid);
    if (!existing) return undefined;
    if (expectedGameId && existing.gameId !== expectedGameId) return undefined;
    const removeSet = new Set(
      jids.flatMap((j) => [j, normalizeWhatsAppUserJid(j)]).filter(Boolean),
    );
    const remaining = existing.demotedAdminJids.filter(
      (j) => !removeSet.has(j) && !removeSet.has(normalizeWhatsAppUserJid(j)),
    );
    if (remaining.length === existing.demotedAdminJids.length) return existing;
    const updated: WerewolfGroupRecoveryRecord = {
      ...existing,
      demotedAdminJids: remaining,
      updatedAt: this.nextRecoveryUpdatedAt(existing),
    };
    this.werewolfRecoveryMemory.set(groupJid, updated);
    this.persistWerewolfRecovery(updated);
    return updated;
  }

  public listWerewolfRecoveries(): WerewolfGroupRecoveryRecord[] {
    const byGroup = new Map<string, WerewolfGroupRecoveryRecord>();
    const db = this.ensureDb();
    if (db) {
      try {
        const rows = db
          .prepare(
            `SELECT group_jid, game_id, was_closed_before, original_admin_jids, demoted_admin_jids, created_at, updated_at, last_phase, restart_notice_sent
             FROM werewolf_group_recovery`,
          )
          .all() as Array<Parameters<ArcadeService['mapWerewolfRecoveryRow']>[0]>;
        for (const row of rows) {
          const rec = this.mapWerewolfRecoveryRow(row);
          byGroup.set(rec.groupJid, rec);
        }
      } catch {
        // Jatuh ke gabungan memori di bawah.
      }
    }
    // A5: memori dirty/lebih baru menang atas baris DB; record yang hanya
    // ada di memori (persist gagal) tetap ikut; tombstone dikecualikan.
    for (const [groupJid, memory] of this.werewolfRecoveryMemory) {
      const row = byGroup.get(groupJid);
      if (
        !row ||
        this.werewolfRecoveryDirty.has(groupJid) ||
        memory.updatedAt > row.updatedAt
      ) {
        byGroup.set(groupJid, memory);
      }
    }
    for (const groupJid of this.werewolfRecoveryDeleted) {
      byGroup.delete(groupJid);
    }
    return Array.from(byGroup.values());
  }

  public deleteWerewolfRecovery(groupJid: string): void {
    this.werewolfRecoveryMemory.delete(groupJid);
    this.werewolfRecoveryDirty.delete(groupJid);
    const db = this.ensureDb();
    if (!db) {
      this.werewolfRecoveryDeleted.add(groupJid);
      return;
    }
    try {
      db.prepare('DELETE FROM werewolf_group_recovery WHERE group_jid = ?').run(groupJid);
      this.werewolfRecoveryDeleted.delete(groupJid);
    } catch (err) {
      // Baris lama tidak boleh hidup lagi pada pembacaan berikutnya.
      this.werewolfRecoveryDeleted.add(groupJid);
      this.logger?.error(
        { errorName: err instanceof Error ? err.name : 'UnknownError' },
        'werewolf recovery delete failed; tombstone kept',
      );
    }
  }

  /**
   * W-H4: catat fase terakhir ke recovery record (hanya saat fase berubah,
   * dipanggil dispatchAction/triggerTurnTimeout/cancelSession). Record
   * hanya ada sesudah START; tanpa record yang cocok ini no-op dan tidak
   * membuka DB baru hanya untuk update fase.
   */
  private updateWerewolfRecoveryPhase(
    groupJid: string,
    gameId: string,
    lastPhase: string,
  ): void {
    const mem = this.werewolfRecoveryMemory.get(groupJid);
    // Tanpa record di memori dan DB belum terbuka: no-op, jangan membuka
    // DB baru hanya untuk update fase (perilaku lama).
    const existing =
      mem?.gameId === gameId ? mem : this.db ? this.getWerewolfRecovery(groupJid) : undefined;
    if (!existing || existing.gameId !== gameId || existing.lastPhase === lastPhase) return;
    const updated: WerewolfGroupRecoveryRecord = {
      ...existing,
      lastPhase,
      updatedAt: this.nextRecoveryUpdatedAt(existing),
    };
    this.werewolfRecoveryMemory.set(groupJid, updated);
    this.persistWerewolfRecovery(updated);
  }

  private markWerewolfRestartNoticeSent(record: WerewolfGroupRecoveryRecord): void {
    if (this.werewolfRecoveryDeleted.has(record.groupJid)) return;
    const mem = this.werewolfRecoveryMemory.get(record.groupJid);
    const base = mem && mem.gameId === record.gameId ? mem : record;
    const updated: WerewolfGroupRecoveryRecord = {
      ...base,
      restartNoticeSent: true,
      updatedAt: this.nextRecoveryUpdatedAt(base),
    };
    this.werewolfRecoveryMemory.set(record.groupJid, updated);
    // Bila penanda gagal disimpan tapi restore sukses, record terhapus
    // sehingga tidak ada pengumuman ulang; bila restore gagal, salinan
    // memori dirty tetap menang atas baris lama pada pembacaan berikutnya.
    this.persistWerewolfRecovery(updated);
  }

  /**
   * W-H4: umumkan pembatalan game yang terputus restart, tepat satu kali
   * per record (penanda restart_notice_sent), sebelum restore grup.
   * Game yang sudah 'finished'/'cancelled' tidak diumumkan — sisa record
   * hanya menunggu unlock/re-promote. Record lama tanpa last_phase
   * dianggap game berjalan karena record hanya dibuat saat START.
   * Kegagalan kirim tidak menghalangi restore; record yang masih tersisa
   * (restore gagal) akan mencoba lagi pada recover berikutnya.
   */
  private async announceWerewolfRestartCancellation(
    record: WerewolfGroupRecoveryRecord,
    wa: WhatsAppPort,
  ): Promise<void> {
    if (record.restartNoticeSent) return;
    if (record.lastPhase === 'finished' || record.lastPhase === 'cancelled') return;
    if (typeof wa.sendText !== 'function') return;
    if (this.sessions.has(record.groupJid)) return;
    if (this.inFlightRestartNotices.has(record.groupJid)) return;
    this.inFlightRestartNotices.add(record.groupJid);
    try {
      await wa.sendText(record.groupJid, WEREWOLF_RESTART_NOTICE_MESSAGE);
      this.markWerewolfRestartNoticeSent(record);
    } catch {
      // Jangan halangi restore grup karena pengumuman gagal terkirim.
    } finally {
      this.inFlightRestartNotices.delete(record.groupJid);
    }
  }

  private updateWerewolfRecoveryPartial(
    record: WerewolfGroupRecoveryRecord,
    updates: { wasClosedBefore: boolean; demotedAdminJids: string[] },
  ): void {
    const next: WerewolfGroupRecoveryRecord = {
      ...record,
      wasClosedBefore: updates.wasClosedBefore,
      demotedAdminJids: uniqueStrings(updates.demotedAdminJids),
      updatedAt: this.nextRecoveryUpdatedAt(record),
    };
    this.werewolfRecoveryMemory.set(record.groupJid, next);
    this.persistWerewolfRecovery(next);
  }

  public async restoreWerewolfGroup(
    groupJid: string,
    whatsappOverride?: WhatsAppPort,
    opts?: { expectedGameId?: string; isCrashRecovery?: boolean },
  ): Promise<boolean> {
    if (this.inFlightWerewolfRecoveries.has(groupJid)) {
      return false;
    }

    const active = this.sessions.get(groupJid);
    if (opts?.expectedGameId && active && active.gameId !== opts.expectedGameId) {
      return false;
    }

    const record = this.getWerewolfRecovery(groupJid);
    if (opts?.expectedGameId && record && record.gameId !== opts.expectedGameId) {
      return false;
    }

    const wa = whatsappOverride ?? this.whatsapp;
    if (opts?.isCrashRecovery && (!wa || !wa.isConnected)) {
      return false;
    }

    this.inFlightWerewolfRecoveries.add(groupJid);
    try {
      // 1. Always clear Werewolf dead-player system mutes
      try {
        this.moderationSuite?.clearSystemMutes(groupJid);
      } catch {
        // Fail-soft: never abort restoration on mute cleanup error.
      }

      // 2. Unlock group unless it was already closed (announcement) before the game.
      // A4: snapshot recovery hanya dibuat saat START. Tanpa record (mis.
      // cancel lobi) game ini belum pernah mengubah grup, jadi pengaturan
      // grup TIDAK boleh disentuh — membuka grup announcement yang memang
      // terkunci dari sananya adalah perubahan tanpa izin.
      let unlockResolved = true;
      const needsUnlock = Boolean(record) && !record!.wasClosedBefore;
      if (needsUnlock) {
        if (wa?.groupSettingUpdate) {
          if (opts?.isCrashRecovery && !wa.isConnected) {
            unlockResolved = false;
          } else {
            try {
              await wa.groupSettingUpdate(groupJid, 'not_announcement');
            } catch (err) {
              unlockResolved = isPermanentWhatsAppModerationError(err);
            }
          }
        } else if (opts?.isCrashRecovery) {
          unlockResolved = false;
        }
      }

      // 3. Re-promote temporarily demoted ordinary admins
      let remainingDemoted: string[] = record ? [...record.demotedAdminJids] : [];
      if (remainingDemoted.length > 0) {
        if (wa?.groupParticipantsUpdate) {
          if (opts?.isCrashRecovery && !wa.isConnected) {
            // Leave remainingDemoted intact for retry once connected
          } else {
            try {
              const results = await wa.groupParticipantsUpdate(
                groupJid,
                remainingDemoted,
                'promote',
              );
              if (Array.isArray(results) && results.length > 0) {
                // 403 = bot saat ini bukan admin (sementara): peserta
                // TETAP di remainingDemoted untuk retry. Hanya 404
                // (target keluar grup) yang terminal dan boleh dihapus.
                const resolvedSet = new Set(
                  results
                    .filter((r) => r.status === 'ok' || r.status === '200' || r.status === '404')
                    .map((r) => r.participantJid),
                );
                remainingDemoted = remainingDemoted.filter((j) => !resolvedSet.has(j));
              }
              // Hasil kosong = tidak terkonfirmasi: remainingDemoted tetap
              // utuh untuk retry, bukan dianggap sudah dipromote.
            } catch (batchErr) {
              if (isPermanentWhatsAppModerationError(batchErr)) {
                remainingDemoted = [];
              } else if (remainingDemoted.length > 1) {
                const stillPending: string[] = [];
                for (const adminJid of remainingDemoted) {
                  try {
                    const res = await wa.groupParticipantsUpdate(groupJid, [adminJid], 'promote');
                    if (
                      !Array.isArray(res) ||
                      res.length === 0 ||
                      (res[0]?.status !== 'ok' &&
                        res[0]?.status !== '200' &&
                        res[0]?.status !== '404')
                    ) {
                      stillPending.push(adminJid);
                    }
                  } catch (singleErr) {
                    if (!isPermanentWhatsAppModerationError(singleErr)) {
                      stillPending.push(adminJid);
                    }
                  }
                }
                remainingDemoted = stillPending;
              }
            }
          }
        } else if (!opts?.isCrashRecovery) {
          remainingDemoted = [];
        }
      }

      // Guard against a brand-new session having started while WA calls were in flight
      const latestRecord = this.getWerewolfRecovery(groupJid);
      if (opts?.expectedGameId && latestRecord && latestRecord.gameId !== opts.expectedGameId) {
        return false;
      }

      if (unlockResolved && remainingDemoted.length === 0) {
        this.deleteWerewolfRecovery(groupJid);
        return true;
      }

      if (record) {
        this.updateWerewolfRecoveryPartial(record, {
          wasClosedBefore: unlockResolved ? true : record.wasClosedBefore,
          demotedAdminJids: remainingDemoted,
        });
      }
      return false;
    } finally {
      this.inFlightWerewolfRecoveries.delete(groupJid);
    }
  }

  public async recoverCrashedWerewolfGroups(whatsappOverride?: WhatsAppPort): Promise<number> {
    const records = this.listWerewolfRecoveries().filter((r) => !this.sessions.has(r.groupJid));
    if (records.length === 0) return 0;

    const wa = whatsappOverride ?? this.whatsapp;

    // System mutes live in SQLite and can always be cleared even before WhatsApp connects.
    for (const rec of records) {
      try {
        this.moderationSuite?.clearSystemMutes(rec.groupJid);
      } catch {
        // Ignore.
      }
    }

    // Strictly require a connected WhatsApp transport before touching/deleting recovery rows.
    if (!wa) {
      return 0;
    }

    if (!wa.isConnected) {
      if (!this.unbindRecoveryConnectionListener) {
        this.unbindRecoveryConnectionListener = wa.onConnectionState(async (event) => {
          if (event.status !== 'connected') return;
          const unbind = this.unbindRecoveryConnectionListener;
          this.unbindRecoveryConnectionListener = undefined;
          unbind?.();
          await this.recoverCrashedWerewolfGroups(wa).catch(() => undefined);
        });
      }
      return 0;
    }

    let recovered = 0;
    for (const rec of records) {
      if (this.sessions.has(rec.groupJid) || this.inFlightWerewolfRecoveries.has(rec.groupJid)) {
        continue;
      }
      // W-H4: beri tahu grup game sebelumnya dibatalkan karena restart
      // sebelum restore menghapus record (sekali per record).
      await this.announceWerewolfRestartCancellation(rec, wa);
      if (this.sessions.has(rec.groupJid) || this.inFlightWerewolfRecoveries.has(rec.groupJid)) {
        continue;
      }
      const ok = await this.restoreWerewolfGroup(rec.groupJid, wa, {
        expectedGameId: rec.gameId,
        isCrashRecovery: true,
      });
      if (ok) recovered += 1;
    }

    return recovered;
  }

  // ==========================================================================
  // SESSION GENERATION, TIMERS & IDENTITY RESOLUTION
  // ==========================================================================

  public setTimeoutBroadcastHandler(
    handler: (groupJid: string, output: ArcadeDispatchOutput) => Promise<void>,
  ): void {
    this.onTimeoutBroadcast = handler;
  }

  public setIdentityAliasResolver(resolver: (jid: string) => string[]): void {
    this.identityAliasResolver = resolver;
  }

  private collectIdentityKeys(rawJid: string): string[] {
    const keys = new Set<string>();
    const push = (j: string) => {
      const trimmed = (j || '').trim();
      if (!trimmed) return;
      keys.add(trimmed);
      const norm = normalizeWhatsAppUserJid(trimmed);
      if (norm) keys.add(norm);
    };
    push(rawJid);
    if (this.identityAliasResolver) {
      for (const alias of this.identityAliasResolver(rawJid)) {
        push(alias);
      }
    }
    return [...keys];
  }

  public resolveSessionPlayerJid(session: ActiveArcadeSession, rawSenderJid: string): string {
    const candidates = new Set(this.collectIdentityKeys(rawSenderJid));
    const s = session.state;
    const jids: string[] = [];
    if (Array.isArray(s?.players)) {
      for (const p of s.players) {
        if (p?.jid) jids.push(p.jid);
      }
    } else if (s?.players && typeof s.players === 'object') {
      for (const k of Object.keys(s.players)) {
        jids.push(k);
      }
    }
    if (Array.isArray(s?.seats)) {
      for (const seat of s.seats) {
        if (seat?.player?.jid) jids.push(seat.player.jid);
      }
    }
    if (typeof s?.hostJid === 'string') {
      jids.push(s.hostJid);
    }

    for (const storedJid of jids) {
      if (candidates.has(storedJid) || candidates.has(normalizeWhatsAppUserJid(storedJid))) {
        return storedJid;
      }
      if (this.identityAliasResolver) {
        for (const alias of this.identityAliasResolver(storedJid)) {
          if (candidates.has(alias) || candidates.has(normalizeWhatsAppUserJid(alias))) {
            return storedJid;
          }
        }
      }
    }
    return normalizeWhatsAppUserJid(rawSenderJid);
  }

  public getEngine<K extends ArcadeGameType>(gameType: K): GameEngine<any, BaseGameAction> {
    return this.engines[gameType];
  }

  public getActiveSession(groupJid: string): ActiveArcadeSession | undefined {
    return this.sessions.get(groupJid);
  }

  public getActiveSessionsForPlayerDm(playerJid: string): ActiveArcadeSession[] {
    const out: ActiveArcadeSession[] = [];
    const seen = new Set<string>();
    for (const key of this.collectIdentityKeys(playerJid)) {
      for (const groupJid of this.playerGroupIndex.get(key) ?? []) {
        if (seen.has(groupJid)) continue;
        seen.add(groupJid);
        const session = this.sessions.get(groupJid);
        if (session) out.push(session);
      }
    }
    return out;
  }

  public getActiveSessionForPlayerDm(playerJid: string): ActiveArcadeSession | undefined {
    return this.getActiveSessionsForPlayerDm(playerJid)[0];
  }

  /**
   * W-M2: sesi Werewolf LAIN tempat pemain ini masih aktif (hidup, atau
   * Pemburu gugur yang masih menunggu tembakan). Pemain gugur biasa dan
   * fase epilog/penghargaan tidak dihitung — ia boleh gabung game baru.
   */
  private findOtherActiveWerewolfSession(
    playerJid: string,
    excludeGroupJid: string,
  ): ActiveArcadeSession | undefined {
    for (const session of this.sessions.values()) {
      if (session.gameType !== 'werewolf' || session.groupJid === excludeGroupJid) continue;
      const state = session.state as WerewolfState | undefined;
      if (!state || state.status === 'epilogue_win' || state.status === 'award_ceremony' || state.status === 'finished') {
        continue;
      }
      const resolved = this.resolveSessionPlayerJid(session, playerJid);
      const player = state.players?.find((pl) => pl.jid === resolved);
      if (!player) continue;
      if (!player.isEliminated) return session;
      if (state.pendingHunterJids?.includes(player.jid)) return session;
    }
    return undefined;
  }

  /**
   * Predikat diam-AI untuk reply ke pesan bot selama sesi Arcade aktif.
   *
   * Reply ke bubble game TIDAK BOLEH membangunkan AI: balasan itu adalah
   * lalu lintas game (atau obrolan di sekitar game), dan jawaban AI di
   * tengah permainan membajak sesi. Router Arcade sendiri TIDAK disentuh
   * — input game tetap mengalir lewat sana; hanya sisi AI yang diam.
   *
   * - Grup: diam bila ada sesi aktif di grup itu.
   * - DM: diam bila pengirim adalah pemain di sebuah sesi aktif (mis.
   *   kartu peran / DM malam atau vote Werewolf).
   * - Tanpa sesi: false — reply ke bot berperilaku seperti biasa.
   */
  public shouldSilenceAiReply(params: { chatJid: string; senderJid?: string }): boolean {
    if (this.sessions.has(params.chatJid)) return true;
    if (params.senderJid && !params.chatJid.endsWith('@g.us')) {
      return Boolean(this.getActiveSessionForPlayerDm(params.senderJid));
    }
    return false;
  }

  public bumpSessionGeneration(
    groupJid: string,
  ): { generation: number; signal: AbortSignal } | null {
    const session = this.sessions.get(groupJid);
    if (!session) return null;
    this.clearSessionTimer(session);
    session.abortController.abort();
    session.abortController = new AbortController();
    session.generation += 1;
    // W-M3: bump membatalkan sub-timer runner; watchdog fase harus tetap
    // hidup sesudahnya (di-arm ulang untuk fase saat ini).
    if (
      session.gameType === 'werewolf' &&
      this.werewolfPacingManaged &&
      session.state?.status !== 'lobby' &&
      session.state?.status !== 'finished'
    ) {
      this.armWerewolfWatchdog(session);
    }
    return { generation: session.generation, signal: session.abortController.signal };
  }

  public isSessionGenerationCurrent(groupJid: string, generation: number): boolean {
    const session = this.sessions.get(groupJid);
    return Boolean(session && session.generation === generation && !session.abortController.signal.aborted);
  }

  public registerSessionSubTimer(
    groupJid: string,
    delayMs: number,
    callback: () => Promise<void> | void,
  ): ReturnType<typeof setTimeout> | null {
    const session = this.sessions.get(groupJid);
    if (!session) return null;
    const expectedGeneration = session.generation;
    const handle = setTimeout(async () => {
      session.extraTimers.delete(handle);
      if (!this.isSessionGenerationCurrent(groupJid, expectedGeneration)) return;
      try {
        await callback();
      } catch {
        // Never allow unhandled timer rejections.
      }
    }, Math.max(0, delayMs));
    session.extraTimers.add(handle);
    return handle;
  }

  private indexSessionPlayers(session: ActiveArcadeSession): void {
    const s = session.state;
    const jids = new Set<string>();
    if (s?.host?.jid) jids.add(normalizeWhatsAppUserJid(s.host.jid));
    if (typeof s?.hostJid === 'string') jids.add(normalizeWhatsAppUserJid(s.hostJid));
    if (Array.isArray(s?.players)) {
      for (const p of s.players) {
        if (p?.jid) jids.add(normalizeWhatsAppUserJid(p.jid));
      }
    } else if (s?.players && typeof s.players === 'object') {
      for (const k of Object.keys(s.players)) {
        jids.add(normalizeWhatsAppUserJid(k));
      }
    }
    if (Array.isArray(s?.seats)) {
      for (const seat of s.seats) {
        if (seat?.player?.jid) jids.add(normalizeWhatsAppUserJid(seat.player.jid));
      }
    }
    // Bangun ulang entri sesi ini: pemain yang sudah keluar dari roster
    // (mis. PLAYER_LEFT di lobi) tidak boleh tetap terindeks ke sesi ini,
    // dan entri sesi LAIN milik pemain yang sama tidak boleh tertimpa.
    this.clearSessionPlayerIndex(session.groupJid);
    for (const jid of jids) {
      for (const key of this.collectIdentityKeys(jid)) {
        let groups = this.playerGroupIndex.get(key);
        if (!groups) {
          groups = new Set<string>();
          this.playerGroupIndex.set(key, groups);
        }
        groups.add(session.groupJid);
      }
    }
  }

  private clearSessionPlayerIndex(groupJid: string): void {
    for (const [key, groups] of this.playerGroupIndex.entries()) {
      groups.delete(groupJid);
      if (groups.size === 0) this.playerGroupIndex.delete(key);
    }
  }

  public clearSessionTimer(session: ActiveArcadeSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    for (const subTimer of session.extraTimers) {
      clearTimeout(subTimer);
    }
    session.extraTimers.clear();
    this.clearWerewolfWatchdog(session);
  }

  private clearWerewolfWatchdog(session: ActiveArcadeSession): void {
    if (session.watchdogTimer) {
      clearTimeout(session.watchdogTimer);
      session.watchdogTimer = null;
    }
    session.watchdogKey = null;
  }

  /**
   * W-M3: watchdog fase Werewolf non-lobi. Runner pacing memiliki timer
   * normalnya; watchdog hanya menembak `handleTurnTimeout` (lewat
   * triggerTurnTimeout) bila fase yang sama masih macet sesudah
   * phaseTimeoutMs + margin — misalnya enableAutoTimers mati, sub-timer
   * runner tidak pernah terdaftar, atau sequence runner return lebih awal.
   * Kunci per (game, fase, hari, phaseStartedAt): aksi sesama fase tidak
   * menggeser deadline, dan watchdog lama tidak menembak fase baru.
   * Sengaja TIDAK digerbangi enableAutoTimers — justru itulah skenario
   * macet yang dijaga. Timer di-unref agar tidak menahan proses tetap hidup.
   */
  /**
   * A1: batas callback timer. Rejection dari timer game (SQLite/renderer
   * gagal) tidak boleh menjadi unhandledRejection yang mematikan seluruh
   * bot lewat handler lifecycle; catat nama error + tipe game saja
   * (tanpa JID) dan biarkan sesi lain tetap jalan.
   */
  private logTimerError(err: unknown, gameType: ArcadeGameType): void {
    this.logger?.error(
      { errorName: err instanceof Error ? err.name : 'UnknownError', gameType },
      'arcade timer callback failed',
    );
  }

  private armWerewolfWatchdog(session: ActiveArcadeSession, force = false): void {
    if (session.gameType !== 'werewolf' || !this.werewolfPacingManaged) return;
    const status = session.state?.status;
    if (!status || status === 'lobby' || status === 'finished') {
      this.clearWerewolfWatchdog(session);
      return;
    }
    const day = typeof session.state?.day === 'number' ? session.state.day : 0;
    const phaseStartedAt =
      typeof session.state?.phaseStartedAt === 'number' ? session.state.phaseStartedAt : 0;
    const key = `${session.gameId}:${status}:${day}:${phaseStartedAt}`;
    if (!force && session.watchdogTimer && session.watchdogKey === key) return;
    this.clearWerewolfWatchdog(session);
    const engine = this.engines[session.gameType];
    const phaseTimeoutMs =
      typeof session.state?.phaseTimeoutMs === 'number' && session.state.phaseTimeoutMs > 0
        ? session.state.phaseTimeoutMs
        : engine.defaultTurnTimeoutMs;
    const delayMs = phaseTimeoutMs + this.werewolfWatchdogMarginMs;
    session.watchdogKey = key;
    const handle = setTimeout(async () => {
      if (session.watchdogTimer === handle) {
        session.watchdogTimer = null;
        session.watchdogKey = null;
      }
      // Fase sudah bergerak / sesi sudah diganti: watchdog ini basi.
      if (this.sessions.get(session.groupJid) !== session) return;
      if (
        session.state?.status !== status ||
        (typeof session.state?.day === 'number' ? session.state.day : 0) !== day ||
        (typeof session.state?.phaseStartedAt === 'number'
          ? session.state.phaseStartedAt
          : 0) !== phaseStartedAt
      ) {
        return;
      }
      // Batalkan sequence runner yang macet sebelum menyelamatkan fase,
      // agar beat basi tidak terkirim sesudah fase maju. bump meng-arm
      // watchdog baru; triggerTurnTimeout di bawah membersihkannya lagi
      // dan meng-arm watchdog fase berikutnya bila berhasil maju.
      this.bumpSessionGeneration(session.groupJid);
      try {
        const out = await this.triggerTurnTimeout(session.groupJid);
        if (out.handled && out.result?.success && this.onTimeoutBroadcast) {
          await this.onTimeoutBroadcast(session.groupJid, out).catch(() => undefined);
        }
      } catch (err) {
        // A1: kegagalan satu fase tidak menjatuhkan proses; re-arm di
        // bawah tetap memberi kesempatan percobaan berikutnya.
        this.logTimerError(err, session.gameType);
      }
      // Timeout gagal memajukan fase yang sama: arm ulang untuk percobaan
      // berikutnya, tanpa menyiarkan error berulang ke grup.
      if (
        this.sessions.get(session.groupJid) === session &&
        session.state?.status === status &&
        (typeof session.state?.phaseStartedAt === 'number'
          ? session.state.phaseStartedAt
          : 0) === phaseStartedAt &&
        status !== 'finished'
      ) {
        this.armWerewolfWatchdog(session, true);
      }
    }, delayMs);
    (handle as { unref?: () => void }).unref?.();
    session.watchdogTimer = handle;
  }

  private scheduleSessionTimerIfNeeded(session: ActiveArcadeSession): void {
    // CRITICAL (#1): When Werewolf v2 pacing orchestrator is active, it owns all non-lobby
    // phase timers (`session.extraTimers`). Check this guard BEFORE `clearSessionTimer` so
    // player actions (`NIGHT_ACTION`, `VOTE`, `READY_TO_VOTE`, `STATUS`, `REVEAL_MAYOR`)
    // never wipe active phase deadline sub-timers!
    // W-M3: timer generik tetap mati di fase non-lobi (timing normal milik
    // runner), tapi watchdog fase di-arm sebagai safety net.
    if (
      session.gameType === 'werewolf' &&
      this.werewolfPacingManaged &&
      session.state?.status !== 'lobby'
    ) {
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }
      this.armWerewolfWatchdog(session);
      return;
    }

    this.clearSessionTimer(session);
    if (!this.enableAutoTimers) return;

    const engine = this.engines[session.gameType];
    const timeoutMs =
      typeof session.state?.phaseTimeoutMs === 'number' && session.state.phaseTimeoutMs > 0
        ? session.state.phaseTimeoutMs
        : engine.defaultTurnTimeoutMs;

    const expectedGeneration = session.generation;
    session.timer = setTimeout(async () => {
      if (!this.isSessionGenerationCurrent(session.groupJid, expectedGeneration)) return;
      try {
        const out = await this.triggerTurnTimeout(session.groupJid);
        if (out.handled && this.onTimeoutBroadcast) {
          await this.onTimeoutBroadcast(session.groupJid, out).catch(() => undefined);
        }
      } catch (err) {
        // A1: lihat logTimerError — satu game gagal, bot tetap hidup.
        this.logTimerError(err, session.gameType);
      }
    }, timeoutMs);
  }

  private async recordFinishedMatch(session: ActiveArcadeSession, winnerJids: string[]): Promise<void> {
    const db = this.ensureDb();
    const now = Date.now();
    const s = session.state;

    const participantList: GamePlayer[] = [];
    if (Array.isArray(s?.players)) {
      participantList.push(...s.players);
    } else if (s?.players && typeof s.players === 'object') {
      participantList.push(...(Object.values(s.players) as GamePlayer[]));
    } else if (Array.isArray(s?.seats)) {
      participantList.push(...s.seats.map((st: any) => st.player).filter(Boolean));
    }

    const winnersSet = new Set(winnerJids.map(normalizeWhatsAppUserJid));

    for (const p of participantList) {
      const uJid = normalizeWhatsAppUserJid(p.jid);
      if (!uJid) continue;
      const isWinner = winnersSet.has(uJid);
      // Cash & Guns: p.score adalah loot dolar mentah ($40rb–$120rb/ronde),
      // JANGAN masuk total_score apa adanya (inflasi jutaan poin). Konversi
      // ke poin wajar setara game lain: loot/1000 dibulatkan, cap 120.
      const deltaScore = session.gameType === 'cash_and_guns'
        ? cashGunsLootToArcadePoints(p.score ?? 0)
        : Math.max(0, p.score ?? (isWinner ? 100 : 10));

      if (db) {
        const existing = db
          .prepare('SELECT user_jid, display_name, total_games, total_wins, total_score FROM arcade_player_stats WHERE user_jid = ?')
          .get(uJid) as any;

        if (!existing) {
          db.prepare(
            `INSERT INTO arcade_player_stats (user_jid, display_name, total_games, total_wins, total_score, updated_at)
             VALUES (?, ?, 1, ?, ?, ?)`
          ).run(uJid, p.name || 'Pemain', isWinner ? 1 : 0, deltaScore, now);
        } else {
          db.prepare(
            `UPDATE arcade_player_stats
             SET display_name = ?,
                 total_games = total_games + 1,
                 total_wins = total_wins + ?,
                 total_score = total_score + ?,
                 updated_at = ?
             WHERE user_jid = ?`
          ).run(p.name || existing.display_name, isWinner ? 1 : 0, deltaScore, now, uJid);
        }
      } else {
        const prev = this.memoryStats.get(uJid);
        this.memoryStats.set(uJid, {
          userJid: uJid,
          displayName: p.name || prev?.displayName || 'Pemain',
          totalGames: (prev?.totalGames ?? 0) + 1,
          totalWins: (prev?.totalWins ?? 0) + (isWinner ? 1 : 0),
          totalScore: (prev?.totalScore ?? 0) + deltaScore,
          updatedAt: now,
        });
      }
    }

    if (db) {
      db.prepare(
        `INSERT OR REPLACE INTO arcade_match_history (game_id, group_jid, game_type, winner_jids, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(session.gameId, session.groupJid, session.gameType, JSON.stringify(winnerJids), now);
    }
  }

  public async startGame(params: {
    groupJid: string;
    gameType: ArcadeGameType;
    hostJid: string;
    hostName: string;
    wagerAmount?: number;
    customConfig?: Record<string, unknown>;
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const existing = this.sessions.get(params.groupJid);
    if (existing) {
      return {
        handled: true,
        groupJid: params.groupJid,
        gameType: existing.gameType,
        result: {
          success: false,
          error: `Masih ada sesi *${this.engines[existing.gameType].displayName}* yang aktif di grup ini!`,
          state: existing.state,
        },
      };
    }

    const hostJid = normalizeWhatsAppUserJid(params.hostJid);
    if (
      params.gameType === 'werewolf' &&
      this.findOtherActiveWerewolfSession(hostJid, params.groupJid)
    ) {
      return {
        handled: true,
        groupJid: params.groupJid,
        gameType: params.gameType,
        result: {
          success: false,
          error:
            'Kamu masih bermain Werewolf di grup lain. Selesaikan atau keluar dari game itu dulu sebelum membuka Werewolf baru, agar aksi DM-mu tidak salah rute.',
          state: undefined,
          skipBoardRender: true,
        },
      };
    }
    const engine = this.engines[params.gameType];
    const gameId = `${params.gameType.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;

    const initialState = engine.createInitialState({
      gameId,
      groupJid: params.groupJid,
      host: {
        jid: hostJid,
        name: params.hostName,
        score: 0,
        wounds: 0,
        isEliminated: false,
        joinedAt: Date.now(),
      },
      wagerAmount: params.wagerAmount,
      customConfig: params.customConfig,
    });

    const session: ActiveArcadeSession = {
      gameId,
      groupJid: params.groupJid,
      gameType: params.gameType,
      hostJid,
      state: initialState,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      timer: null,
      generation: 1,
      abortController: new AbortController(),
      extraTimers: new Set(),
      watchdogTimer: null,
      watchdogKey: null,
    };

    const isImmediateComplete = initialState.status === 'finished';

    if (!isImmediateComplete) {
      this.sessions.set(params.groupJid, session);
      this.indexSessionPlayers(session);
      this.scheduleSessionTimerIfNeeded(session);
    } else {
      await this.recordFinishedMatch(session, (initialState as any).winnerJids ?? [hostJid]);
    }

    const skipRender = params.gameType === 'werewolf';
    const boardPng =
      !skipRender && params.renderPng !== false
        ? await renderArcadeGameStatePng(params.gameType, initialState, this.whatsapp)
        : undefined;

    return {
      handled: true,
      groupJid: params.groupJid,
      gameType: params.gameType,
      boardPng,
      result: {
        success: true,
        state: initialState,
        isGameOver: isImmediateComplete,
        winnerJids: (initialState as any).winnerJids ?? (isImmediateComplete ? [hostJid] : []),
        mentions: [hostJid],
        bannerAsset: params.gameType === 'werewolf' ? WEREWOLF_BANNERS.start : undefined,
        skipBoardRender: skipRender || undefined,
        broadcastMessage:
          params.gameType === 'werewolf'
            ? buildWerewolfLobbyBroadcast(initialState as any)
            : params.gameType === 'wordle'
              ? buildWordleStartBroadcast(
                  engine.displayName,
                  (initialState as { maxAttempts?: number }).maxAttempts ?? 6,
                )
            : `🎮 *${engine.displayName}* berhasil disiapkan!`,
      },
    };
  }

  public async dispatchAction(params: {
    groupJid: string;
    action: BaseGameAction;
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const session = this.sessions.get(params.groupJid);
    if (!session) {
      return { handled: false };
    }

    // W-M2: satu pemain hanya boleh aktif di satu game Werewolf. JOIN ke
    // lobi kedua dan START dengan pemain yang masih aktif di grup lain
    // ditolak dengan penjelasan — bukan dibiarkan lalu DM-nya salah rute.
    if (session.gameType === 'werewolf' && params.action.type === 'JOIN') {
      if (this.findOtherActiveWerewolfSession(params.action.playerJid, params.groupJid)) {
        return {
          handled: true,
          groupJid: params.groupJid,
          gameType: session.gameType,
          result: {
            success: false,
            error:
              'Kamu masih bermain Werewolf di grup lain. Selesaikan atau keluar dari game itu dulu sebelum gabung Werewolf di sini, agar aksi DM-mu tidak salah rute.',
            state: session.state,
            skipBoardRender: true,
          },
        };
      }
    }
    if (session.gameType === 'werewolf' && params.action.type === 'START') {
      const wwState = session.state as WerewolfState;
      const conflicted = (wwState.players ?? []).filter((pl) =>
        this.findOtherActiveWerewolfSession(pl.jid, params.groupJid),
      );
      if (conflicted.length > 0) {
        return {
          handled: true,
          groupJid: params.groupJid,
          gameType: session.gameType,
          result: {
            success: false,
            error: `Permainan belum bisa dimulai: ${conflicted
              .map((pl) => `*#${pl.seat} ${pl.name}*`)
              .join(', ')} masih bermain Werewolf di grup lain. Selesaikan game itu dulu agar aksi DM tidak salah rute.`,
            state: session.state,
            skipBoardRender: true,
          },
        };
      }
    }

    const engine = this.engines[session.gameType];
    const resolvedPlayerJid = this.resolveSessionPlayerJid(session, params.action.playerJid);
    const normalizedAction: BaseGameAction = {
      ...params.action,
      playerJid: resolvedPlayerJid,
    };
    const previousStatus =
      session.gameType === 'werewolf' ? (session.state?.status as string | undefined) : undefined;

    const res = engine.processAction(session.state, normalizedAction as any);
    session.state = res.state;
    session.updatedAt = Date.now();
    // W-H5: host bisa berpindah di engine (host keluar grup) — sesi mengikuti.
    if (
      session.gameType === 'werewolf' &&
      typeof (res.state as WerewolfState | undefined)?.hostJid === 'string'
    ) {
      session.hostJid = (res.state as WerewolfState).hostJid;
    }
    this.indexSessionPlayers(session);
    // W-H4: catat fase terakhir agar restart di tengah game bisa
    // diumumkan jujur (dan game selesai tidak diumumkan sebagai batal).
    if (
      session.gameType === 'werewolf' &&
      typeof res.state?.status === 'string' &&
      res.state.status !== previousStatus
    ) {
      this.updateWerewolfRecoveryPhase(params.groupJid, session.gameId, res.state.status);
    }

    if (res.isGameOver) {
      this.clearSessionTimer(session);
      session.abortController.abort();
      session.generation += 1;
      this.sessions.delete(params.groupJid);
      this.clearSessionPlayerIndex(params.groupJid);
      await this.recordFinishedMatch(session, res.winnerJids ?? []);
    } else if (res.success) {
      this.scheduleSessionTimerIfNeeded(session);
    }

    const skipRender = session.gameType === 'werewolf' || res.skipBoardRender === true;
    const boardPng =
      !skipRender && res.success && params.renderPng !== false
        ? await renderArcadeGameStatePng(session.gameType, session.state, this.whatsapp)
        : undefined;

    return {
      handled: true,
      groupJid: params.groupJid,
      gameType: session.gameType,
      result: res,
      boardPng,
    };
  }

  private parseCashGunsAim(
    session: ActiveArcadeSession,
    shooterJid: string,
    text: string,
    mentionedJids?: readonly string[],
  ): CashGunsAimParse {
    const state = session.state;
    const players: GamePlayer[] = Array.isArray(state?.players) ? state.players : [];
    const hint = (detail?: string): CashGunsAimParse => ({
      kind: 'hint',
      error: cashGunsAimHint(state, shooterJid, detail),
    });

    let rest = text.trim();
    rest = rest.replace(/^[!./?]\s*/, '');
    rest = rest.replace(/^(?:cng|cashguns|cash\s*&\s*guns)\b\s*/i, '');
    rest = rest.replace(/^(?:aim|bidik|tembak)\b\s*/i, '');
    const tokens = rest.split(/\s+/).filter(Boolean);
    const bulletIdx = tokens.findIndex((t) => /^(click|bang)$/i.test(t.replace(/[^a-zA-Z]/g, '')));
    if (bulletIdx === -1) return hint('tulis peluru CLICK atau BANG.');
    const bullet = tokens[bulletIdx].replace(/[^a-zA-Z]/g, '').toUpperCase() as 'CLICK' | 'BANG';
    const targetTokens = tokens.filter((_, i) => i !== bulletIdx);
    const targetText = targetTokens.join(' ').replace(/^@+/, '').trim();

    // 1. Mention terstruktur (paling bisa dipercaya — datang dari WhatsApp).
    if (mentionedJids?.[0]) {
      return { kind: 'action', targetJid: this.resolveSessionPlayerJid(session, mentionedJids[0]), bullet };
    }
    if (!targetText) return hint('tulis nomor target (contoh: `2 click`).');

    const bare = targetText.replace(/^@+/, '').replace(/[.,!?:;]+$/g, '').trim();

    // 2. Nomor urut target ala Werewolf (#1..#N, urut gabung, 1-based, stabil):
    //    "3 click" / "#3 bang" / "aim 3 click". Angka 1-2 digit tidak mungkin
    //    nomor HP, jadi tidak bentrok dengan pencocokan nomor HP di bawah.
    const seatMatch = bare.match(/^#?(\d{1,2})$/);
    if (seatMatch) {
      const seat = Number.parseInt(seatMatch[1], 10);
      if (seat < 1 || seat > players.length) {
        return hint(`nomor ${seat} di luar jangkauan (1–${players.length}).`);
      }
      const seated = players[seat - 1];
      if (seated.isEliminated) {
        return hint(`#${seat} ${seated.name} sudah gugur.`);
      }
      if (seated.jid === shooterJid) {
        return hint('tidak bisa membidik diri sendiri.');
      }
      return { kind: 'action', targetJid: seated.jid, bullet };
    }

    // 3. Nomor HP: cocokkan lewat alias LID/PN seperti sebelumnya.
    if (/^\d+$/.test(bare)) {
      const matchedPlayer = players.find((pl) => {
        const keys = this.collectIdentityKeys(pl.jid);
        return keys.some((k) => k.split('@')[0] === bare);
      });
      const targetJid = matchedPlayer
        ? matchedPlayer.jid
        : this.resolveSessionPlayerJid(session, `${bare}@s.whatsapp.net`);
      return { kind: 'action', targetJid, bullet };
    }

    // 4. Nama pemain: persis (case-insensitive), lalu awalan unik, lalu substring unik.
    const needle = bare.toLowerCase();
    const byName = (pred: (name: string) => boolean): GamePlayer[] =>
      players.filter((pl) => pred((pl.name ?? '').toLowerCase()));
    let matches = byName((name) => name === needle);
    if (matches.length === 0) matches = byName((name) => name.startsWith(needle));
    if (matches.length === 0) matches = byName((name) => name.includes(needle));
    if (matches.length === 1) {
      return { kind: 'action', targetJid: matches[0].jid, bullet };
    }
    if (matches.length > 1) {
      return hint(`target "${bare}" ambigu: ${matches.map((pl) => pl.name).join(', ')}.`);
    }
    return hint(`target "${bare}" tidak ditemukan.`);
  }

  private parseCashGunsGodfather(
    session: ActiveArcadeSession,
    senderJid: string,
    text: string,
  ): CashGunsGodfatherParse {
    const state = session.state as unknown as CashGunsState | undefined;
    const players: GamePlayer[] = Array.isArray(state?.players) ? state.players : [];
    const hint = (detail?: string): CashGunsGodfatherParse => ({
      kind: 'hint',
      error: cashGunsGodfatherHint(state, detail),
    });
    const godfatherJid = state?.godfatherJid;
    if (!godfatherJid || senderJid !== godfatherJid) {
      const godfather = players.find((p) => p.jid === godfatherJid);
      const who = godfather
        ? `#${cashGunsPlayerNumber(players, godfather.jid)} ${godfather.name}`
        : 'Godfather ronde ini';
      return hint(`Hanya 👑 ${who} yang bisa memakai Hak Istimewa.`);
    }
    const rest = text.trim().replace(/^[!./?]\s*/, '');
    if (/^(?:skip|lewat|abstain)$/i.test(rest)) return { kind: 'skip' };
    const m = rest.match(/^(?:arahkan|alihkan|redirect)\s+#?(\d{1,2})\s+(?:ke\s+)?#?(\d{1,2})$/i);
    if (!m) return hint('Format: `arahkan <nomor penembak> ke <nomor target baru>` atau `skip`.');
    const shooter = cashGunsPlayerByNumber(players, Number(m[1]));
    const newTarget = cashGunsPlayerByNumber(players, Number(m[2]));
    if (!shooter) return hint(`Nomor penembak #${m[1]} tidak ada.`);
    if (!newTarget) return hint(`Nomor target #${m[2]} tidak ada.`);
    return { kind: 'redirect', shooterJid: shooter.jid, newTargetJid: newTarget.jid };
  }

  private parseFishermanQuestion(
    session: ActiveArcadeSession,
    senderJid: string,
    text: string,
  ): { kind: 'action'; targetJid: string; claim: string } | { kind: 'hint'; error: string } {
    const state = session.state;
    const players: GamePlayer[] = Array.isArray(state?.players) ? state.players : [];
    const hint = (
      detail?: string,
    ): { kind: 'hint'; error: string } => ({
      kind: 'hint',
      error: [
        'Format pertanyaan Nelayan: `tanya <pemain> <peran/faksi>` — contoh: `tanya 3 serigala` (faksi), `tanya Budi penjaga` (peran persis). Nama Inggris lama juga diterima.',
        detail,
        'Kuota TIDAK terpakai.',
      ]
        .filter(Boolean)
        .join(' '),
    });
    void senderJid;
    const rest = text.trim().replace(/^tanya\s+/i, '');
    const tokens = rest.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return hint();
    let targetText: string;
    let claimText: string;
    if (/^#?\d{1,2}$/.test(tokens[0])) {
      targetText = tokens[0];
      claimText = tokens.slice(1).join(' ');
    } else {
      // Klaim = sufiks terpanjang (s.d. 3 kata) yang bisa diparse
      // ("murid seer", "serigala gila"); sisanya nama target.
      let found: { target: string; claim: string } | undefined;
      for (let len = Math.min(3, tokens.length - 1); len >= 1; len--) {
        const candidate = tokens.slice(tokens.length - len).join(' ');
        if (parseWerewolfClaim(candidate)) {
          found = { target: tokens.slice(0, tokens.length - len).join(' '), claim: candidate };
          break;
        }
      }
      if (!found) return hint('klaim peran/faksi tidak dikenal.');
      targetText = found.target;
      claimText = found.claim;
    }
    if (!parseWerewolfClaim(claimText)) return hint('klaim peran/faksi tidak dikenal.');
    const seatMatch = targetText.match(/^#?(\d{1,2})$/);
    if (seatMatch) {
      const seat = Number.parseInt(seatMatch[1], 10);
      const seated = players[seat - 1];
      if (!seated) return hint(`nomor ${seat} di luar jangkauan (1–${players.length}).`);
      if (seated.isEliminated) return hint(`#${seat} ${seated.name} sudah gugur.`);
      return { kind: 'action', targetJid: seated.jid, claim: claimText };
    }
    const needle = targetText.toLowerCase();
    const byName = (pred: (name: string) => boolean): GamePlayer[] =>
      players.filter((pl) => pred((pl.name ?? '').toLowerCase()));
    let matches = byName((name) => name === needle);
    if (matches.length === 0) matches = byName((name) => name.startsWith(needle));
    if (matches.length === 0) matches = byName((name) => name.includes(needle));
    if (matches.length === 1) {
      if (matches[0].isEliminated) return hint(`${matches[0].name} sudah gugur.`);
      return { kind: 'action', targetJid: matches[0].jid, claim: claimText };
    }
    if (matches.length > 1) {
      return hint(`target "${targetText}" ambigu: ${matches.map((pl) => pl.name).join(', ')}.`);
    }
    return hint(`target "${targetText}" tidak ditemukan.`);
  }


  /**
   * W-M2: apakah sesi Werewolf ini sedang MENUNGGU aksi DM dari pemain ini
   * untuk teks seperti ini? Dipakai hanya untuk memilih di antara beberapa
   * sesi Werewolf yang terlanjur bersamaan (seharusnya dicegah guard
   * JOIN/START) — bila lebih dari satu menunggu, aksi tidak ditebak.
   */
  private isWerewolfDmExpected(
    session: ActiveArcadeSession,
    senderJid: string,
    clean: string,
  ): boolean {
    const state = session.state as WerewolfState | undefined;
    if (!state?.players) return false;
    const resolved = this.resolveSessionPlayerJid(session, senderJid);
    const player = state.players.find((pl) => pl.jid === resolved);
    if (!player) return false;
    const bareNumberOrSkip =
      /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:kill|bunuh|mangsa|seer|terawang|cek|guard|lindungi|lindung|protect|shoot|tembak|track|lacak|sk|serang|double|bloodlust|vote|pilih|voting)\s+)?(?:#?\d{1,2}(?:\s+#?\d{1,2})?|skip|lewat|abstain)$/i.test(
        clean,
      ) || /^(?:[!./?]?(?:ww|werewolf)\s+)?#?\d{1,2}\s+[a-z][a-z -]*$/i.test(clean);
    switch (state.status) {
      case 'night':
        return (
          bareNumberOrSkip &&
          getPendingNightActors(state).some((pl) => pl.jid === player.jid)
        );
      case 'day_vote_dm':
        return (
          (bareNumberOrSkip || /^(?:hakim|judge)\s+#?\d{1,2}$/i.test(clean)) &&
          getPendingVoters(state).some((pl) => pl.jid === player.jid)
        );
      case 'hunter_shot':
        return bareNumberOrSkip && state.pendingHunterJids?.[0] === player.jid;
      case 'role_distribution':
        return (
          /^#?\d{1,2}$/.test(clean) &&
          !player.isEliminated &&
          player.role === 'servant' &&
          !player.servantMasterJid
        );
      case 'day_investigation':
        return /^tanya\s+\S+/i.test(clean) && !player.isEliminated && player.role === 'fisherman';
      default:
        return false;
    }
  }

  public async dispatchDirectMessageAction(params: {
    senderJid: string;
    text: string;
    mentionedJids?: string[];
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const clean = params.text.trim();
    const sessions = this.getActiveSessionsForPlayerDm(params.senderJid);
    if (sessions.length === 0) {
      // Jangan diam: teks yang jelas-jelas aksi Werewolf tapi pengirim tidak
      // dikenal sebagai pemain game aktif (mis. pasangan identitas LID/nomor
      // belum tercatat) dibalas jujur agar pemain tahu suaranya tidak masuk.
      // Angka polos tanpa kata kunci tetap tidak ditangani — bisa obrolan
      // biasa ke AI.
      if (WW_DM_EXPLICIT_ACTION_RE.test(clean)) {
        return {
          handled: true,
          gameType: 'werewolf',
          dmFailureReason: 'ww_dm_no_session',
          result: {
            success: false,
            error:
              'Aksimu tidak tercatat — aku tidak menemukan game Werewolf aktif untukmu. ' +
              'Kalau kamu sedang ikut game, pastikan kamu sudah join di grup dan kirim aksi ' +
              'dari nomor yang sama dengan yang dipakai join, lalu kirim ulang aksimu.',
            state: undefined,
            skipBoardRender: true,
          },
        };
      }
      return { handled: false };
    }
    const werewolfSessions = sessions.filter((s) => s.gameType === 'werewolf');
    const isRoleCardRequest =
      /^(?:[!./?]?(?:ww|werewolf)\s+)?(?:kartu|peranku)$/i.test(clean);
    const hasWerewolfPrefix = /^[!./?]?(?:ww|werewolf)\b/i.test(clean);

    let session = sessions[0];
    if (werewolfSessions.length > 1) {
      // W-M2 pertahanan berlapis: guard JOIN/START mencegah keadaan ini,
      // tapi bila tetap terjadi (sesi lama / jalur lain), jangan menebak.
      const expecting = werewolfSessions.filter((s) =>
        this.isWerewolfDmExpected(s, params.senderJid, clean),
      );
      if (isRoleCardRequest || expecting.length > 1) {
        return {
          handled: true,
          groupJid: werewolfSessions[0].groupJid,
          gameType: 'werewolf',
          result: {
            success: false,
            error:
              'Kamu sedang ikut 2 game Werewolf sekaligus, jadi aksi DM ini ambigu dan TIDAK diterapkan ke game mana pun. Selesaikan salah satu game dulu, lalu kirim ulang aksimu.',
            state: werewolfSessions[0].state,
            skipBoardRender: true,
          },
        };
      }
      if (expecting.length === 1) {
        session = expecting[0];
      } else if (sessions.every((s) => s.gameType === 'werewolf')) {
        return { handled: false };
      }
    } else if (
      werewolfSessions.length === 1 &&
      (hasWerewolfPrefix || /peranku$/i.test(clean))
    ) {
      session = werewolfSessions[0];
    }

    const resolvedPlayerJid = this.resolveSessionPlayerJid(session, params.senderJid);

    // W-M4: minta ulang kartu peran Werewolf lewat DM (`ww kartu`).
    if (session.gameType === 'werewolf' && isRoleCardRequest) {
      return await this.dispatchAction({
        groupJid: session.groupJid,
        renderPng: false,
        action: {
          type: 'SHOW_ROLE_CARD',
          playerJid: resolvedPlayerJid,
          isDirectMessage: true,
        },
      });
    }

    // 1. LMS Quiz secret DM answer: "A" | "B" | "C" | "D" or "!lms A" / ".lms A"
    if (session.gameType === 'lms_quiz' && session.state.status === 'question_open') {
      const m = clean.match(/^(?:[!./?]?(?:lms|jawab|answer)\s+)?([A-Da-d])$/);
      if (m) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'ANSWER',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { choice: m[1].toUpperCase() },
          },
        });
      }
    }

    // 2a. Cash & Guns godfather privilege (DM, status 'godfather'):
    //     "arahkan <nomor penembak> ke <nomor target baru>" | "skip" / "lewat"
    if (session.gameType === 'cash_and_guns' && session.state.status === 'godfather') {
      const parsed = this.parseCashGunsGodfather(session, resolvedPlayerJid, clean);
      if (parsed.kind === 'hint') {
        return {
          handled: true,
          groupJid: session.groupJid,
          gameType: session.gameType,
          result: { success: false, error: parsed.error, state: session.state },
        };
      }
      if (parsed.kind === 'skip') {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'GODFATHER_SKIP',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
          },
        });
      }
      return await this.dispatchAction({
        groupJid: session.groupJid,
        renderPng: params.renderPng,
        action: {
          type: 'GODFATHER_REDIRECT',
          playerJid: resolvedPlayerJid,
          isDirectMessage: true,
          payload: { shooterJid: parsed.shooterJid, newTargetJid: parsed.newTargetJid },
        },
      });
    }

    // 2. Cash & Guns secret DM aim: "aim @<nama/nomor> click|bang"
    //    Target boleh nama pemain (yang diketahui manusia) atau nomor HP,
    //    dan boleh datang dari mentionedJids terstruktur — bukan cuma @digit
    //    di teks. Upaya membidik yang tidak bisa diparse dibalas petunjuk
    //    format, bukan ditelan diam-diam tanpa kabar.
    // 2. Cash & Guns secret DM aim: "<nomor> click|bang" ala Werewolf
    //    ("3 click", "#3 bang", "aim 3 click"); format lama "aim @<nama>
    //    click|bang" tetap diterima sebagai fallback (lihat parseCashGunsAim).
    //    Upaya membidik yang tidak bisa diparse dibalas petunjuk format +
    //    daftar target bernomor, bukan ditelan diam-diam tanpa kabar.
    if (session.gameType === 'cash_and_guns' && isCashGunsAimAttempt(clean)) {
      const parsed = this.parseCashGunsAim(session, resolvedPlayerJid, clean, params.mentionedJids);
      if (parsed.kind === 'hint') {
        return {
          handled: true,
          groupJid: session.groupJid,
          gameType: session.gameType,
          result: { success: false, error: parsed.error, state: session.state },
        };
      }
      return await this.dispatchAction({
        groupJid: session.groupJid,
        renderPng: params.renderPng,
        action: {
          type: 'AIM',
          playerJid: resolvedPlayerJid,
          isDirectMessage: true,
          payload: { targetJid: parsed.targetJid, bullet: parsed.bullet },
        },
      });
    }

    // 3. Werewolf v2 secret DM night action:
    //    - skip / lewat / abstain
    //    - Alpha Wolf Bloodlust double-kill: "double 3 5" | "bloodlust 3 5" | "3 5" | "#3 #5"
    //    - Sheriff: "shoot 3" | "tembak 3" | "3"
    //    - Tracker: "track 3" | "lacak 3" | "3"
    //    - Wolf/Seer/Guardian/SK: "3" | "#3" | "kill 3" | "terawang 3" | "lindungi 3"
    if (session.gameType === 'werewolf' && session.state.status === 'night') {
      if (/^(?:[!./?]?(?:ww|werewolf)\s+)?(?:skip|lewat|abstain)$/i.test(clean)) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { skip: true },
          },
        });
      }
      const doubleMatch = clean.match(
        /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:double|bloodlust|amuk\s+darah|amukdarah|kill|bunuh|mangsa)\s+)?#?(\d{1,2})\s+#?(\d{1,2})$/i,
      );
      if (doubleMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: {
              targetNumber: Number.parseInt(doubleMatch[1], 10),
              secondTargetNumber: Number.parseInt(doubleMatch[2], 10),
              bloodlust: true,
            },
          },
        });
      }
      // Gambler: "<angka> <peran>" — contoh "3 seer". Peran tak dikenal
      // dibalas petunjuk (bukan ditelan diam-diam); engine memvalidasi
      // ulang peran + larangan tebak diri sendiri. Peran boleh multi-kata
      // ("murid seer") atau bertanda hubung — normalisasi ada di engine.
      const gamblerMatch = clean.match(
        /^(?:[!./?]?(?:ww|werewolf)\s+)?#?(\d{1,2})\s+([A-Za-z][A-Za-z -]*)$/i,
      );
      if (gamblerMatch) {
        const guessedRole = normalizeWerewolfRoleAlias(gamblerMatch[2].trim());
        if (!guessedRole) {
          return {
            handled: true,
            groupJid: session.groupJid,
            gameType: session.gameType,
            result: {
              success: false,
              error:
                'Format tebakan Penjudi: `<angka> <peran>` — contoh: `3 penerawang` (nama Inggris lama juga diterima). Peran yang kamu tulis tidak dikenal.',
              state: session.state,
            },
          };
        }
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: {
              targetNumber: Number.parseInt(gamblerMatch[1], 10),
              guessedRole,
            },
          },
        });
      }
      const singleMatch = clean.match(
        /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:kill|bunuh|mangsa|seer|terawang|cek|guard|lindungi|lindung|protect|shoot|tembak|track|lacak|sk|serang)\s+)?#?(\d{1,2})$/i,
      );
      if (singleMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(singleMatch[1], 10) },
          },
        });
      }
    }

    // 3b. Werewolf Fisherman question (DM, day_investigation):
    //     "tanya <pemain> <peran/faksi>" — contoh "tanya 3 serigala".
    //     Pertanyaan yang tidak bisa diparse dibalas petunjuk (kuota TIDAK
    //     terpakai); engine memvalidasi hari/kuota/peran penanya.
    if (session.gameType === 'werewolf' && session.state.status === 'day_investigation') {
      if (/^tanya\s+\S+/i.test(clean)) {
        const parsed = this.parseFishermanQuestion(session, resolvedPlayerJid, clean);
        if (parsed.kind === 'hint') {
          return {
            handled: true,
            groupJid: session.groupJid,
            gameType: session.gameType,
            result: { success: false, error: parsed.error, state: session.state },
          };
        }
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'FISHERMAN_ASK',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { questionTargetJid: parsed.targetJid, questionClaim: parsed.claim },
          },
        });
      }
    }

    // 4. Werewolf v2 secret DM day voting: "3" | "#3" | "vote 3" | "pilih 3" | "skip"
    if (session.gameType === 'werewolf' && session.state.status === 'day_vote_dm') {
      // Judge: "hakim <nomor>" | "judge <nomor>" — penunjukan sekali/game.
      const judgeMatch = clean.match(/^(?:hakim|judge)\s+#?(\d{1,2})$/i);
      if (judgeMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'JUDGE_DESIGNATE',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(judgeMatch[1], 10) },
          },
        });
      }
      if (
        /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:vote|pilih|voting)\s+)?(?:skip|abstain|lewat)$/i.test(
          clean,
        )
      ) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'VOTE',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { skip: true },
          },
        });
      }
      const voteMatch = clean.match(
        /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:vote|pilih|voting)\s+)?#?(\d{1,2})$/i,
      );
      if (voteMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'VOTE',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(voteMatch[1], 10) },
          },
        });
      }
    }

    // 5. Uno secret DM (U1/U3): balas angka dari daftar tangan di DM
    //    ("3" | "#3" | "3 merah"), `draw` / `pass`, dan `!uno kartu` untuk
    //    minta ulang DM tangan. Hanya saat status 'playing'; angka di luar
    //    giliran / di luar jangkauan ditolak engine dengan balasan ke DM.
    if (session.gameType === 'uno' && session.state.status === 'playing') {
      if (/^(?:[!./]?uno\s+)?(?:hand|kartu|lihat)$/i.test(clean)) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'SHOW_HAND',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
          },
        });
      }
      const drawPass = clean.match(/^(draw|pass)$/i);
      if (drawPass) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: drawPass[1].toLowerCase() === 'draw' ? 'DRAW_CARD' : 'PASS_TURN',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
          },
        });
      }
      const numMatch = clean.match(
        /^#?(\d{1,2})(?:\s+(red|yellow|green|blue|merah|kuning|hijau|biru))?$/i,
      );
      if (numMatch) {
        const cardIndex = Number.parseInt(numMatch[1], 10) - 1;
        const chosenColor = numMatch[2]
          ? UNO_DM_COLOR_ALIASES.get(numMatch[2].toLowerCase())
          : undefined;
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'PLAY_CARD',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { cardIndex, chosenColor },
          },
        });
      }
    }

    // 4b. Werewolf Hunter post-death shot (DM, status 'hunter_shot'):
    //     "3" | "#3" | "skip" — Pemburu yang gugur menembak satu pemain.
    if (session.gameType === 'werewolf' && session.state.status === 'hunter_shot') {
      if (/^(?:[!./?]?(?:ww|werewolf)\s+)?(?:skip|lewat|abstain)$/i.test(clean)) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'HUNTER_SHOT',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { skip: true },
          },
        });
      }
      const shotMatch = clean.match(/^(?:[!./?]?(?:ww|werewolf)\s+)?#?(\d{1,2})$/i);
      if (shotMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'HUNTER_SHOT',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(shotMatch[1], 10) },
          },
        });
      }
    }

    // 4c. Werewolf Servant master choice (DM, status 'role_distribution'):
    //     "3" | "#3" — Pelayan memilih siapa yang ia layani.
    if (session.gameType === 'werewolf' && session.state.status === 'role_distribution') {
      const masterMatch = clean.match(/^(?:[!./?]?(?:ww|werewolf)\s+)?#?(\d{1,2})$/i);
      if (masterMatch) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'SERVANT_CHOOSE',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(masterMatch[1], 10) },
          },
        });
      }
    }

    // Jangan diam: pemain sesi Werewolf aktif mengirim pola aksi tapi fase
    // aksi DM sedang tidak berjalan (sudah lewat / belum dibuka, mis.
    // membalas prompt fase sebelumnya). Beri tahu aksinya tidak tercatat.
    // Teks obrolan biasa tetap tidak ditangani.
    if (session.gameType === 'werewolf' && WW_DM_PLAYER_ACTION_RE.test(clean)) {
      return {
        handled: true,
        groupJid: session.groupJid,
        gameType: 'werewolf',
        dmFailureReason: 'ww_dm_phase_closed',
        result: {
          success: false,
          error:
            'Aksimu tidak tercatat — fase aksi lewat DM sedang tidak berjalan ' +
            '(mungkin sudah selesai atau belum dibuka). Tunggu pengumuman fase ' +
            'berikutnya di grup, lalu kirim aksimu saat diminta ya.',
          state: session.state,
          skipBoardRender: true,
        },
      };
    }

    return { handled: false };
  }

  public async triggerTurnTimeout(
    groupJid: string,
    renderPng = true,
  ): Promise<ArcadeDispatchOutput> {
    const session = this.sessions.get(groupJid);
    if (!session) return { handled: false };

    const previousStatus =
      typeof session.state?.status === 'string' ? (session.state.status as string) : undefined;
    this.clearSessionTimer(session);
    const engine = this.engines[session.gameType];
    const res = engine.handleTurnTimeout(session.state);
    session.state = res.state;
    session.updatedAt = Date.now();
    if (
      session.gameType === 'werewolf' &&
      typeof res.state?.status === 'string' &&
      res.state.status !== previousStatus
    ) {
      this.updateWerewolfRecoveryPhase(groupJid, session.gameId, res.state.status);
    }

    if (res.isGameOver) {
      session.abortController.abort();
      session.generation += 1;
      this.sessions.delete(groupJid);
      this.clearSessionPlayerIndex(groupJid);
      await this.recordFinishedMatch(session, res.winnerJids ?? []);
    } else if (res.success) {
      this.scheduleSessionTimerIfNeeded(session);
    }

    const skipRender = session.gameType === 'werewolf' || res.skipBoardRender === true;
    // A1: state sudah maju/selesai di atas; kegagalan render tidak boleh
    // membatalkan penyelesaian itu atau melempar ke callback timer.
    let boardPng: Buffer | undefined;
    if (!skipRender && res.success && renderPng) {
      try {
        boardPng = await renderArcadeGameStatePng(session.gameType, session.state, this.whatsapp);
      } catch (err) {
        this.logTimerError(err, session.gameType);
        boardPng = undefined;
      }
    }

    return {
      handled: true,
      groupJid,
      gameType: session.gameType,
      result: res,
      boardPng,
      gameId: session.gameId,
      previousStatus,
    };
  }

  public async cancelSession(groupJid: string, whatsappOverride?: WhatsAppPort): Promise<boolean> {
    const session = this.sessions.get(groupJid);
    if (!session) return false;

    const wasWerewolf = session.gameType === 'werewolf';
    if (wasWerewolf) {
      // W-H4: pembatalan manual sudah diumumkan ke grup oleh caller;
      // sisa record (restore gagal) tidak boleh diumumkan ulang sebagai
      // pembatalan restart pada boot berikutnya.
      this.updateWerewolfRecoveryPhase(groupJid, session.gameId, 'cancelled');
    }
    this.clearSessionTimer(session);
    session.abortController.abort();
    session.generation += 1;
    this.sessions.delete(groupJid);
    this.clearSessionPlayerIndex(groupJid);

    if (wasWerewolf) {
      await this.restoreWerewolfGroup(groupJid, whatsappOverride, {
        expectedGameId: session.gameId,
      });
    }

    return true;
  }

  public getLeaderboard(limit = 10): ArcadeLeaderboardEntry[] {
    const db = this.ensureDb();
    if (db) {
      const rows = db
        .prepare(
          `SELECT user_jid, display_name, total_games, total_wins, total_score, updated_at
           FROM arcade_player_stats
           ORDER BY total_score DESC, total_wins DESC
           LIMIT ?`,
        )
        .all(limit) as any[];

      return rows.map((r) => ({
        userJid: r.user_jid,
        displayName: r.display_name,
        totalGames: Number(r.total_games),
        totalWins: Number(r.total_wins),
        totalScore: Number(r.total_score),
        updatedAt: Number(r.updated_at),
      }));
    }

    return Array.from(this.memoryStats.values())
      .sort((a, b) => b.totalScore - a.totalScore || b.totalWins - a.totalWins)
      .slice(0, limit);
  }

  public shutdown(): void {
    const unbind = this.unbindRecoveryConnectionListener;
    this.unbindRecoveryConnectionListener = undefined;
    unbind?.();

    for (const session of this.sessions.values()) {
      this.clearSessionTimer(session);
      session.abortController.abort();
      session.generation += 1;
    }
    this.sessions.clear();
    this.playerGroupIndex.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}
