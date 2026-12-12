import type { Logger } from 'pino'
import type { Service, ServiceContext } from '../framework/contracts.js'
import { initSqliteDatabase, type DatabaseInstance } from '../storage-helpers.js'
import { bareJid, isSameJid } from '../permissions.js'

export type QuotaTier = 'free' | 'donator' | 'owner'

/**
 * Mode penegakan limit pemakaian (keputusan Vallen 12 Des 2026):
 * - `shadow` (default): pemakaian bucket baru DICATAT + would-reject
 *   di-log, tetapi yang menolak user hanya ceiling lama (downloader
 *   10, music 10, video 10 in-memory di VideoService, cap gambar
 *   existing). Deploy tanpa perubahan perilaku yang terlihat user.
 * - `enforce`: matriks limit baru yang menolak.
 * - `off`: kill-switch fitur baru — bucket baru tidak dicatat dan
 *   tidak menolak; bucket lama (downloader/music) berperilaku persis
 *   seperti sebelum fitur ini (ceiling lama tetap menolak).
 */
export type QuotaMode = 'enforce' | 'shadow' | 'off'

export function resolveQuotaMode(raw: string | undefined): QuotaMode {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'enforce' || value === 'off' || value === 'shadow') return value
  return 'shadow'
}

export type QuotaKey =
  | 'pin'
  | 'pixiv'
  | 'music'
  | 'ai_image'
  | 'ai_video'
  | 'hd'
  | 'downloader'
  | 'tts_vn'

/**
 * Matriks limit harian per user (hari WIB) — keputusan Vallen
 * 12 Des 2026. Tanpa limit (sengaja TIDAK ada bucket): stiker,
 * multimodal vision, OCR/img2text. Chat AI biasa memakai pool token
 * terpisah (lihat resolveTokenPool), bukan bucket hitungan ini.
 */
export const QUOTA_LIMITS: Readonly<Record<QuotaKey, { readonly free: number; readonly donator: number }>> = {
  pin: { free: 50, donator: Infinity },
  pixiv: { free: 50, donator: Infinity },
  music: { free: 5, donator: Infinity },
  ai_image: { free: 5, donator: 20 },
  ai_video: { free: 1, donator: 5 },
  hd: { free: 10, donator: Infinity },
  downloader: { free: 10, donator: Infinity },
  tts_vn: { free: 10, donator: Infinity },
}

/**
 * Ceiling lama yang tetap menolak di mode shadow/off supaya deploy
 * tidak regresi sebelum enforce diaktifkan. Bucket yang tidak ada di
 * sini dulu tidak punya cap per-user (Infinity). ai_video ceiling
 * lamanya hidup di VideoService (in-memory 10/hari) dan ai_image cap
 * lamanya di jalur gambar existing — keduanya tetap jalan di
 * shadow/off dan dilewati di enforce (anti dobel-hitung).
 */
const LEGACY_CEILINGS: Readonly<Partial<Record<QuotaKey, { readonly free: number; readonly donator: number }>>> = {
  downloader: { free: 10, donator: Infinity },
  music: { free: 10, donator: Infinity },
}

export const QUOTA_FEATURE_LABELS: Readonly<Record<string, string>> = {
  pin: 'gambar Pinterest',
  pixiv: 'gambar Pixiv',
  music: 'putar lagu',
  ai_image: 'gambar AI',
  ai_video: 'video AI',
  hd: 'HD gambar',
  downloader: 'download',
  tts_vn: 'pesan suara',
}

/** Pool token chat AI: free berbagi pool global, donatur jatah pribadi. */
export const DEFAULT_FREE_TOKEN_POOL_LIMIT = 20_000_000
export const DEFAULT_DONATOR_TOKEN_LIMIT = 10_000_000
export const FREE_TOKEN_POOL_KEY = 'free-global'

// Cermin konstanta proyeksi in-flight gate token existing
// (allyssea-agent-service): cadangan per turn berjalan + toleransi
// overshoot 5% supaya turn yang sudah lolos gate tidak dibatalkan.
export const TOKEN_POOL_IN_FLIGHT_RESERVE_PER_TURN = 40_000
export const TOKEN_POOL_OVERSHOOT_TOLERANCE_PCT = 5

export interface QuotaReservation {
  readonly ok: boolean
  /** Jumlah yang benar-benar direservasi (bisa parsial untuk batch). */
  readonly amount: number
  readonly remaining: number
  /** Limit yang sedang ditegakkan (matriks baru di enforce, ceiling lama di shadow/off). */
  readonly limit: number
  /** Limit matriks baru untuk tier ini (untuk pesan/log shadow). */
  readonly planLimit: number
  readonly used: number
  readonly tier: QuotaTier
  readonly mode: QuotaMode
  /** Di shadow: true bila matriks baru SEHARUSNYA menolak reservasi ini. */
  readonly shadowWouldReject: boolean
}

export interface TokenPoolSnapshot {
  readonly tier: QuotaTier
  /** null untuk owner (tanpa pool, unlimited). */
  readonly poolKey: string | null
  readonly limitTokens: number
  readonly mode: QuotaMode
}

export interface TokenPoolUsage {
  readonly poolKey: string
  readonly date: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly turns: number
  readonly totalTokens: number
  readonly limitTokens: number
}

export interface QuotaServiceOptions {
  readonly botOwnerJid?: string
  /** Identitas owner tambahan dari config/env (BOT_ADDITIONAL_OWNER_JIDS). */
  readonly additionalOwnerJids?: readonly string[]
  readonly timezoneOffsetHours?: number
  readonly limits?: Record<string, { free: number; donator: number }>
  readonly mode?: QuotaMode
  readonly freeTokenPoolLimitTokens?: number
  readonly donatorTokenLimitTokens?: number
  /** Injeksi jam untuk tes reset WIB. */
  readonly now?: () => Date
}

function getTodayString(tzOffsetHours = 7, now: Date = new Date()): string {
  // Tanggal WIB dari epoch UTC + offset tetap. Rumus lama memakai
  // getTimezoneOffset() sehingga hasilnya bergantung TZ server
  // (salah bila server sudah Asia/Jakarta: reset bergeser 7 jam).
  const d = new Date(now.getTime() + tzOffsetHours * 3_600_000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function canonicalUserKey(jid: string): string {
  if (!jid) return ''
  const trimmed = jid.trim().toLowerCase()
  return bareJid(trimmed)
}

function cleanDigits(value: string): string {
  const noDevice = value.split(':')[0] ?? value
  const atIndex = noDevice.indexOf('@')
  return atIndex >= 0 ? noDevice.slice(0, atIndex) : noDevice
}

/**
 * Pesan penolakan limit format output v0.1 §3.3: satu rezim bahasa
 * Indonesia santai, jujur, tanpa nama internal/model/router, tanpa
 * angka token. Free diarahkan ke !donasi; donatur cukup diberi tahu
 * resetnya (tidak di-upsell lagi).
 */
export function formatQuotaLimitMessage(
  quotaKey: string,
  reservation: Pick<QuotaReservation, 'limit' | 'planLimit' | 'tier'>,
  prefix = '!',
): string {
  const label = QUOTA_FEATURE_LABELS[quotaKey] ?? 'fitur ini'
  const limit = Number.isFinite(reservation.planLimit) ? reservation.planLimit : reservation.limit
  const head = `⚠️ Jatah ${label} kamu hari ini sudah habis (${limit}x/hari).`
  const tail = reservation.tier === 'free'
    ? `↳ Reset besok pukul 00:00 WIB. Donatur dapat jatah lebih besar — cek ${prefix}donasi ya~`
    : '↳ Reset besok pukul 00:00 WIB ya~'
  return `${head}\n${tail}`
}

export class QuotaService implements Service {
  readonly name = 'quota'

  private db: DatabaseInstance | undefined
  private readonly databasePath: string
  private readonly botOwnerJid?: string
  private readonly additionalOwnerDigits = new Set<string>()
  private readonly tzOffset: number
  private readonly limits: Record<string, { free: number; donator: number }>
  private readonly limitOverrides: Record<string, { free: number; donator: number }>
  private readonly modeOverride?: QuotaMode
  private readonly freeTokenPoolLimit: number
  private readonly donatorTokenLimit: number
  private readonly nowFn: () => Date

  constructor(
    databasePath: string,
    private readonly logger: Logger,
    options: QuotaServiceOptions = {},
  ) {
    this.databasePath = databasePath
    this.botOwnerJid = options.botOwnerJid
    for (const entry of options.additionalOwnerJids ?? []) {
      const digits = cleanDigits(entry.trim())
      if (digits) this.additionalOwnerDigits.add(digits)
    }
    this.tzOffset = options.timezoneOffsetHours ?? 7
    this.limitOverrides = options.limits ?? {}
    this.limits = { ...QUOTA_LIMITS, ...this.limitOverrides }
    this.modeOverride = options.mode
    this.freeTokenPoolLimit = options.freeTokenPoolLimitTokens ?? DEFAULT_FREE_TOKEN_POOL_LIMIT
    this.donatorTokenLimit = options.donatorTokenLimitTokens ?? DEFAULT_DONATOR_TOKEN_LIMIT
    this.nowFn = options.now ?? (() => new Date())
  }

  /** Mode aktif: override konstruktor (config) menang; tanpa itu baca env QUOTA_MODE. */
  get mode(): QuotaMode {
    return this.modeOverride ?? resolveQuotaMode(process.env.QUOTA_MODE)
  }

  initialize(_context?: ServiceContext): void {
    this.db = initSqliteDatabase(this.databasePath, { foreignKeys: true })
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_donations (
        user_jid TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'donator',
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_quotas (
        user_jid TEXT NOT NULL,
        quota_key TEXT NOT NULL,
        usage_date TEXT NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        reserved_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_jid, quota_key, usage_date)
      );

      CREATE TABLE IF NOT EXISTS daily_token_usage (
        pool_key TEXT NOT NULL,
        usage_date TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        turns INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (pool_key, usage_date)
      );

      -- Tabel yang sama dengan gatekeeper (identity_map LID<->PN);
      -- dibuat di sini juga supaya kanonisasi kuota tidak bergantung
      -- urutan initialize antar-service. DDL identik, IF NOT EXISTS.
      CREATE TABLE IF NOT EXISTS identity_map (
        lid_jid TEXT PRIMARY KEY,
        phone_jid TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `)
    this.logger.info({ quotaMode: this.mode }, 'Quota & Donation service initialized')
  }

  private requireDb(): DatabaseInstance {
    if (!this.db) {
      this.initialize()
    }
    return this.db!
  }

  private today(): string {
    return getTodayString(this.tzOffset, this.nowFn())
  }

  /**
   * Semua bentuk identitas user yang dikenal: bare JID + pasangan
   * LID/PN dari identity_map gatekeeper. Kanonisasi lama hanya
   * bareJid sehingga LID dan nomor telepon orang yang sama terhitung
   * dua user (kuota dobel, status donatur tidak ketemu).
   */
  identityAliases(jid: string): string[] {
    const bare = canonicalUserKey(jid)
    if (!bare) return []
    const out = new Set<string>([bare])
    try {
      const db = this.requireDb()
      const row = db.prepare(
        'SELECT lid_jid, phone_jid FROM identity_map WHERE lid_jid = ? OR phone_jid = ? LIMIT 1',
      ).get(bare, bare) as { lid_jid: string; phone_jid: string } | undefined
      if (row) {
        out.add(canonicalUserKey(row.lid_jid))
        out.add(canonicalUserKey(row.phone_jid))
      }
    } catch {
      // identity_map belum ada / DB sibuk: pakai bare saja (fail-soft).
    }
    return [...out]
  }

  /** Kunci kanonik tunggal: nomor telepon bila pemetaan dikenal. */
  canonicalKey(jid: string): string {
    const aliases = this.identityAliases(jid)
    const phone = aliases.find((a) => a.endsWith('@s.whatsapp.net'))
    return phone ?? aliases[0] ?? canonicalUserKey(jid)
  }

  isOwner(jid: string): boolean {
    if (!jid) return false
    if (this.botOwnerJid && isSameJid(jid, this.botOwnerJid)) return true
    const candidates = [jid, ...this.identityAliases(jid)]
    for (const candidate of candidates) {
      const digits = cleanDigits(candidate)
      if (this.additionalOwnerDigits.has(digits)) return true
      if (this.botOwnerJid && digits === cleanDigits(this.botOwnerJid)) return true
    }
    return false
  }

  isDonator(jid: string): boolean {
    if (!jid) return false
    if (this.isOwner(jid)) return true
    const db = this.requireDb()
    for (const key of this.identityAliases(jid)) {
      const row = db.prepare('SELECT tier FROM user_donations WHERE user_jid = ?').get(key) as { tier?: string } | undefined
      if (row && row.tier === 'donator') return true
    }
    return false
  }

  getTier(jid: string): QuotaTier {
    if (this.isOwner(jid)) return 'owner'
    if (this.isDonator(jid)) return 'donator'
    return 'free'
  }

  setDonator(jid: string, enabled: boolean, notes?: string): void {
    const db = this.requireDb()
    const key = this.canonicalKey(jid)
    if (enabled) {
      db.prepare(`
        INSERT INTO user_donations (user_jid, tier, notes, created_at)
        VALUES (?, 'donator', ?, ?)
        ON CONFLICT(user_jid) DO UPDATE SET
          tier = 'donator',
          notes = excluded.notes
      `).run(key, notes ?? 'Donator seumur hidup', Date.now())
    } else {
      // Hapus semua alias supaya baris lama bentuk LID tidak tertinggal.
      for (const alias of this.identityAliases(jid)) {
        db.prepare('DELETE FROM user_donations WHERE user_jid = ?').run(alias)
      }
    }
  }

  listDonators(): readonly { userJid: string; tier: string; notes?: string; createdAt: number }[] {
    const db = this.requireDb()
    const rows = db.prepare('SELECT user_jid, tier, notes, created_at FROM user_donations ORDER BY created_at DESC').all() as any[]
    return rows.map((r) => ({
      userJid: r.user_jid,
      tier: r.tier,
      notes: r.notes ?? undefined,
      createdAt: r.created_at,
    }))
  }

  /** Limit matriks baru untuk tier+bucket (owner selalu Infinity). */
  getLimit(tier: QuotaTier, quotaKey: string): number {
    if (tier === 'owner') return Infinity
    const keyLimits = this.limits[quotaKey] ?? { free: 10, donator: Infinity }
    return tier === 'donator' ? keyLimits.donator : keyLimits.free
  }

  /** Limit yang benar-benar menolak saat ini menurut mode aktif. */
  getEffectiveLimit(tier: QuotaTier, quotaKey: string): number {
    if (tier === 'owner') return Infinity
    // Override eksplisit (konfigurasi/tes) selalu ditegakkan apa
    // adanya di semua mode — itu perilaku sebelum fitur ini.
    if (quotaKey in this.limitOverrides) return this.getLimit(tier, quotaKey)
    if (this.mode === 'enforce') return this.getLimit(tier, quotaKey)
    const legacy = LEGACY_CEILINGS[quotaKey as QuotaKey]
    if (!legacy) return Infinity
    return tier === 'donator' ? legacy.donator : legacy.free
  }

  private usageTotals(aliases: readonly string[], quotaKey: string, date: string): { used: number; reserved: number } {
    const db = this.requireDb()
    let used = 0
    let reserved = 0
    for (const key of aliases) {
      const row = db.prepare(`
        SELECT used_count, reserved_count
        FROM daily_quotas
        WHERE user_jid = ? AND quota_key = ? AND usage_date = ?
      `).get(key, quotaKey, date) as { used_count: number; reserved_count: number } | undefined
      if (row) {
        used += row.used_count
        reserved += row.reserved_count
      }
    }
    return { used, reserved }
  }

  checkQuota(jid: string, quotaKey: string): {
    limit: number
    planLimit: number
    used: number
    reserved: number
    remaining: number
    tier: QuotaTier
    mode: QuotaMode
  } {
    const tier = this.getTier(jid)
    const mode = this.mode
    if (tier === 'owner') {
      return { limit: 999999, planLimit: Infinity, used: 0, reserved: 0, remaining: 999999, tier, mode }
    }
    const { used, reserved } = this.usageTotals(this.identityAliases(jid), quotaKey, this.today())
    const limit = this.getEffectiveLimit(tier, quotaKey)
    const remaining = limit === Infinity ? Infinity : Math.max(0, limit - (used + reserved))
    return { limit, planLimit: this.getLimit(tier, quotaKey), used, reserved, remaining, tier, mode }
  }

  /**
   * Reservasi atomik amount-aware. Batch (pin/pixiv) boleh dapat
   * parsial: amount yang dikembalikan = jumlah yang boleh dikirim.
   * Commit sesudah sukses terkirim, refund bila gagal upstream.
   */
  reserveQuota(jid: string, quotaKey: string, amount = 1): QuotaReservation {
    const tier = this.getTier(jid)
    const mode = this.mode
    const wanted = Math.max(1, Math.floor(amount) || 1)
    const planLimit = this.getLimit(tier, quotaKey)
    if (tier === 'owner') {
      return { ok: true, amount: wanted, remaining: 999999, limit: 999999, planLimit, used: 0, tier, mode, shadowWouldReject: false }
    }

    const effectiveLimit = this.getEffectiveLimit(tier, quotaKey)

    // Mode off + bucket baru: tidak dicatat, tidak menolak.
    if (mode === 'off' && !(quotaKey in LEGACY_CEILINGS) && !(quotaKey in this.limitOverrides)) {
      return { ok: true, amount: wanted, remaining: Infinity, limit: Infinity, planLimit, used: 0, tier, mode, shadowWouldReject: false }
    }

    const db = this.requireDb()
    const aliases = this.identityAliases(jid)
    const key = this.canonicalKey(jid)
    const today = this.today()

    const tx = db.transaction((): QuotaReservation => {
      const { used, reserved } = this.usageTotals(aliases, quotaKey, today)
      const effectiveUsed = used + reserved
      const granted = effectiveLimit === Infinity
        ? wanted
        : Math.min(wanted, Math.max(0, effectiveLimit - effectiveUsed))
      const shadowWouldReject = mode === 'shadow'
        && planLimit !== Infinity
        && effectiveUsed + wanted > planLimit

      if (granted <= 0) {
        return { ok: false, amount: 0, remaining: 0, limit: effectiveLimit, planLimit, used, tier, mode, shadowWouldReject }
      }

      db.prepare(`
        INSERT INTO daily_quotas (user_jid, quota_key, usage_date, used_count, reserved_count)
        VALUES (?, ?, ?, 0, ?)
        ON CONFLICT(user_jid, quota_key, usage_date) DO UPDATE SET
          reserved_count = reserved_count + excluded.reserved_count
      `).run(key, quotaKey, today, granted)

      return {
        ok: true,
        amount: granted,
        remaining: effectiveLimit === Infinity ? Infinity : Math.max(0, effectiveLimit - (effectiveUsed + granted)),
        limit: effectiveLimit,
        planLimit,
        used,
        tier,
        mode,
        shadowWouldReject,
      }
    })

    const reservation = tx()
    if (reservation.shadowWouldReject) {
      this.logger.info(
        { quotaKey, tier, used: reservation.used, planLimit, wanted },
        'quota shadow: reservasi ini akan ditolak di mode enforce',
      )
    }
    return reservation
  }

  commitQuota(jid: string, quotaKey: string, amount = 1): void {
    this.settleQuota(jid, quotaKey, amount, true)
  }

  refundQuota(jid: string, quotaKey: string, amount = 1): void {
    this.settleQuota(jid, quotaKey, amount, false)
  }

  private settleQuota(jid: string, quotaKey: string, amount: number, commit: boolean): void {
    if (this.isOwner(jid)) return
    if (this.mode === 'off' && !(quotaKey in LEGACY_CEILINGS) && !(quotaKey in this.limitOverrides)) return
    const wanted = Math.max(0, Math.floor(amount) || 0)
    if (wanted <= 0) return
    const db = this.requireDb()
    const aliases = this.identityAliases(jid)
    const canonical = this.canonicalKey(jid)
    const today = this.today()

    const tx = db.transaction(() => {
      // Kurangi reserved dari baris mana pun milik alias user ini
      // (reservasi bisa tercatat bentuk LID sebelum pemetaan dikenal),
      // lalu used hanya bertambah di baris kanonik.
      let remaining = wanted
      for (const key of aliases) {
        if (remaining <= 0) break
        const row = db.prepare(`
          SELECT reserved_count FROM daily_quotas
          WHERE user_jid = ? AND quota_key = ? AND usage_date = ?
        `).get(key, quotaKey, today) as { reserved_count: number } | undefined
        const take = Math.min(remaining, row?.reserved_count ?? 0)
        if (take > 0) {
          db.prepare(`
            UPDATE daily_quotas SET reserved_count = reserved_count - ?
            WHERE user_jid = ? AND quota_key = ? AND usage_date = ?
          `).run(take, key, quotaKey, today)
          remaining -= take
        }
      }
      if (commit) {
        const settled = wanted - remaining
        if (settled > 0) {
          db.prepare(`
            INSERT INTO daily_quotas (user_jid, quota_key, usage_date, used_count, reserved_count)
            VALUES (?, ?, ?, ?, 0)
            ON CONFLICT(user_jid, quota_key, usage_date) DO UPDATE SET
              used_count = used_count + excluded.used_count
          `).run(canonical, quotaKey, today, settled)
        }
      }
    })

    tx()
  }

  // --- Pool token chat AI (gate dua jalur) ---

  /**
   * Snapshot pool per request (immutable): tier dibaca SEKALI di awal
   * request; perubahan status donatur di tengah request tidak
   * memindahkan akuntansi request yang sedang berjalan.
   */
  resolveTokenPool(jid: string): TokenPoolSnapshot {
    const tier = this.getTier(jid)
    if (tier === 'owner') {
      return Object.freeze({ tier, poolKey: null, limitTokens: Infinity, mode: this.mode })
    }
    if (tier === 'donator') {
      return Object.freeze({
        tier,
        poolKey: `donator:${this.canonicalKey(jid)}`,
        limitTokens: this.donatorTokenLimit,
        mode: this.mode,
      })
    }
    return Object.freeze({
      tier,
      poolKey: FREE_TOKEN_POOL_KEY,
      limitTokens: this.freeTokenPoolLimit,
      mode: this.mode,
    })
  }

  getTokenPoolUsage(snapshot: TokenPoolSnapshot, date: string = this.today()): TokenPoolUsage {
    const poolKey = snapshot.poolKey ?? 'owner'
    if (!snapshot.poolKey) {
      return { poolKey, date, inputTokens: 0, outputTokens: 0, turns: 0, totalTokens: 0, limitTokens: Infinity }
    }
    const db = this.requireDb()
    const row = db.prepare(`
      SELECT input_tokens, output_tokens, turns FROM daily_token_usage
      WHERE pool_key = ? AND usage_date = ?
    `).get(snapshot.poolKey, date) as { input_tokens: number; output_tokens: number; turns: number } | undefined
    const inputTokens = row?.input_tokens ?? 0
    const outputTokens = row?.output_tokens ?? 0
    return {
      poolKey: snapshot.poolKey,
      date,
      inputTokens,
      outputTokens,
      turns: row?.turns ?? 0,
      totalTokens: inputTokens + outputTokens,
      limitTokens: snapshot.limitTokens,
    }
  }

  recordTokenUsage(
    snapshot: TokenPoolSnapshot,
    inputTokens: number,
    outputTokens: number,
    date: string = this.today(),
    countTurn = false,
  ): TokenPoolUsage {
    if (!snapshot.poolKey || snapshot.mode === 'off') {
      return this.getTokenPoolUsage(snapshot, date)
    }
    const db = this.requireDb()
    db.prepare(`
      INSERT INTO daily_token_usage (pool_key, usage_date, input_tokens, output_tokens, turns, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(pool_key, usage_date) DO UPDATE SET
        input_tokens = input_tokens + excluded.input_tokens,
        output_tokens = output_tokens + excluded.output_tokens,
        turns = turns + excluded.turns,
        updated_at = excluded.updated_at
    `).run(
      snapshot.poolKey,
      date,
      Math.max(0, Math.floor(inputTokens) || 0),
      Math.max(0, Math.floor(outputTokens) || 0),
      countTurn ? 1 : 0,
      Date.now(),
    )
    return this.getTokenPoolUsage(snapshot, date)
  }

  /**
   * Proyeksi pool: capped bila tercatat >= limit, atau tercatat +
   * cadangan turn in-flight pool ini >= limit + toleransi 5%.
   * Semaphore konkurensi tetap bersama; yang terpisah hanya
   * akuntansi + hitungan in-flight per pool.
   */
  checkTokenPool(
    snapshot: TokenPoolSnapshot,
    inFlightTurns = 0,
    date: string = this.today(),
  ): { capped: boolean; totalTokens: number; limitTokens: number; projectedTotalTokens: number } {
    const usage = this.getTokenPoolUsage(snapshot, date)
    if (!snapshot.poolKey || snapshot.limitTokens === Infinity || snapshot.limitTokens <= 0) {
      return { capped: false, totalTokens: usage.totalTokens, limitTokens: snapshot.limitTokens, projectedTotalTokens: usage.totalTokens }
    }
    const tolerance = Math.round((snapshot.limitTokens * TOKEN_POOL_OVERSHOOT_TOLERANCE_PCT) / 100)
    const projected = usage.totalTokens
      + Math.max(0, Math.floor(inFlightTurns)) * TOKEN_POOL_IN_FLIGHT_RESERVE_PER_TURN
    return {
      capped: usage.totalTokens >= snapshot.limitTokens || projected >= snapshot.limitTokens + tolerance,
      totalTokens: usage.totalTokens,
      limitTokens: snapshot.limitTokens,
      projectedTotalTokens: projected,
    }
  }

  shutdown(): void {
    if (this.db) {
      try {
        this.db.close()
      } catch {}
      this.db = undefined
    }
  }
}
