import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import postgres, { type Sql } from 'postgres'
import type { Logger } from 'pino'
import type { Service, ServiceContext } from '../framework/contracts.js'

export interface UserMemorySlot {
  readonly slotKey: string
  readonly slotValue: string
  readonly slotCategory: 'ooc' | 'rp_character'
  readonly updatedAt: string
}

export interface VaultEntry {
  readonly slug: string
  readonly title: string
  readonly category: string
  readonly content: string
}

export interface EpisodicMemoryItem {
  readonly id: string
  readonly scopeType: string
  readonly summary: string
  readonly importance: number
  readonly createdAt: string
}

export interface ArchiveChatRow {
  readonly groupJid: string
  readonly messageId: string
  readonly senderJid: string
  readonly pushName: string
  readonly text: string
  readonly quotedMessageId?: string
  readonly timestampMs: number
}

export interface GroupMemberName {
  readonly senderJid: string
  readonly pushName: string
  /** Nama panggilan (slot `nickname`) dan nama karakter RP (`nametag`) bila ada. */
  readonly aliases: readonly string[]
  readonly lastSeenMs: number
}

export interface AllybotMemoryServiceOptions {
  readonly postgresUrl?: string
  readonly knowledgeDir?: string
  readonly logger?: Logger
  /** Batas waktu per operasi query; default MEMORY_QUERY_TIMEOUT_MS. */
  readonly queryTimeoutMs?: number
}

/**
 * Timeout per query memori: 2,5 detik. Query normal selesai dalam
 * hitungan ms (indeks lokal, PG satu host), jadi 2,5 detik hanya
 * memotong ekor stall (pool antre / PG hang) tanpa mengorbankan query
 * sah yang lambat sesaat. Saat timeout, method mengembalikan fallback
 * kosong/null/false + log warn, bukan throw yang membunuh turn AI;
 * error non-timeout tetap dilempar seperti perilaku sebelumnya.
 * Catatan: race timeout tidak membatalkan query di server; query yang
 * terlanjur jalan bisa tetap mendarat (untuk tulis upsert itu idempoten).
 */
export const MEMORY_QUERY_TIMEOUT_MS = 2_500

class MemoryQueryTimeoutError extends Error {
  constructor(operation: string, timeoutMs: number) {
    super(`Memory query ${operation} timed out after ${timeoutMs}ms`)
    this.name = 'MemoryQueryTimeoutError'
  }
}

function canonicalJid(jid: string): string {
  return jid.trim().toLowerCase().replace(/:\d+(?=@)/u, '')
}

export type GroupMemoryTier = 'public' | 'pillar' | 'ops'
export type UserSlotCategory = 'ooc' | 'rp_character'

export const PILLAR_GROUP_JIDS = new Set([
  '120363430539524880@g.us', // Gaia Room (Ruang Pillar)
  '120363405381639593@g.us', // Ruang internal Pillar / Staf (RanV, Paw Paw)
  '120363405355522626@g.us', // Ruang internal / terbatas (Renss, Paw Paw)
])

export const OPS_GROUP_JIDS = new Set([
  '120363433777737475@g.us', // Suggestion & Report Box
  '120363413579664631@g.us', // Testing Bot jir
  '120363411251133653@g.us', // Mech-Ta Room
])

export function classifyGroupTier(groupJid: string): GroupMemoryTier {
  if (PILLAR_GROUP_JIDS.has(groupJid)) return 'pillar'
  if (OPS_GROUP_JIDS.has(groupJid)) return 'ops'
  return 'public'
}

export const RP_CHARACTER_SLOT_KEYS = new Set([
  'character_hint',
  'character_bio',
  'nametag',
])

export function classifySlotCategory(slotKey: string): UserSlotCategory {
  const safe = slotKey.trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '_')
  return RP_CHARACTER_SLOT_KEYS.has(safe) ? 'rp_character' : 'ooc'
}

export const ALLOWED_AGENT_USER_SLOTS = new Set([
  'nickname',
  'city',
  'timezone',
  'preference',
  'hobby',
  'ooc_note',
  'character_hint',
  'character_bio',
  'nametag',
  'language',
])

const PROMPT_INJECTION_VALUE_REGEX =
  /(?:ignore\s+(?:all\s+)?previous|system\s+prompt|<\/?untrusted_chat_transcript>|assistant:|you\s+are\s+now|override\s+rules)/i

export function isAllowedAgentSlotKey(slotKey: string): boolean {
  const safe = slotKey.trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '_')
  return ALLOWED_AGENT_USER_SLOTS.has(safe)
}

export function isSuspiciousMemoryText(value: string): boolean {
  return PROMPT_INJECTION_VALUE_REGEX.test(value)
}

export function hashMemoryKey(value: string): string {
  return createHash('sha256').update(canonicalJid(value)).digest('hex')
}

/**
 * P2-1 — Kolom lineage LTM (fondasi Fase 2, pinjaman desain eling).
 *
 * - `source_event_ids`: ID sumber verbatim (L0) yang diringkas jadi item
 *   ini. Untuk konsolidasi grup: `<group_jid>:<message_id>` per pesan di
 *   chunk — persis kunci unik tabel arsip tier, jadi satu ID menunjuk ke
 *   tepat satu baris arsip. `NULL` = sumber tidak diketahui (gap, bukan
 *   karangan): turn DM tidak diarsip ke Postgres, dan fakta agen
 *   (`save_user_fact`) berasal dari turn live yang belum terarsip.
 * - `supersedes_id` / `valid_from` / `valid_to` / `status`: rantai
 *   supersede + masa berlaku. P2-1 hanya menulis nilai awal
 *   (`supersedes_id` NULL, `valid_from` = waktu tulis, `valid_to` NULL,
 *   `status` 'active'); supersede/CRT adalah P2-4, forget adalah P2-5.
 * - Tabel legacy `episodic_memories` sengaja TIDAK disentuh: beku sejak
 *   30 Nov 2026, tidak pernah di-route/di tulis — kolom lineage di sana
 *   hanya jadi skema mati.
 */
export const MEMORY_LINEAGE_STATUSES = ['active', 'superseded', 'contested', 'deleted'] as const
export type MemoryLineageStatus = (typeof MEMORY_LINEAGE_STATUSES)[number]

export const MEMORY_LINEAGE_TABLES = [
  'allybot_memory.user_memory_slots',
  'allybot_memory.public_episodic_memories',
  'allybot_memory.pillar_episodic_memories',
  'allybot_memory.ops_episodic_memories',
  'allybot_memory.dm_episodic_memories',
] as const

const MEMORY_LINEAGE_STATUS_VALUES = `('active', 'superseded', 'contested', 'deleted')`

function lineageStatusConstraintName(table: string): string {
  return `chk_${table.replace('allybot_memory.', '')}_lineage_status`
}

/**
 * SQL migrasi idempotent untuk kolom lineage. Aman dijalankan tiap
 * startup (semua klausa `IF NOT EXISTS` / pengecekan `pg_constraint`).
 * Wajib dijaga selaras dengan definisi CREATE TABLE di `ensureSchema()`.
 */
export function buildLineageMigrationSql(): string {
  const alters = MEMORY_LINEAGE_TABLES.map(
    (table) => `ALTER TABLE ${table}
  ADD COLUMN IF NOT EXISTS source_event_ids JSONB,
  ADD COLUMN IF NOT EXISTS supersedes_id UUID,
  ADD COLUMN IF NOT EXISTS valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS valid_to TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';`,
  ).join('\n')
  const checks = MEMORY_LINEAGE_TABLES.map((table) => {
    const name = lineageStatusConstraintName(table)
    return `  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = '${name}'
      AND conrelid = '${table}'::regclass
  ) THEN
    ALTER TABLE ${table}
      ADD CONSTRAINT ${name}
      CHECK (status IN ${MEMORY_LINEAGE_STATUS_VALUES});
  END IF;`
  }).join('\n')
  return `${alters}\nDO $$\nBEGIN\n${checks}\nEND $$;`
}

function toSourceEventIdsJson(ids: readonly string[] | null | undefined): string | null {
  if (!ids || ids.length === 0) return null
  const clean = ids.map((s) => s.trim()).filter(Boolean).slice(0, 300)
  return clean.length > 0 ? JSON.stringify(clean) : null
}

/**
 * Stopword Bahasa Indonesia + kata meta untuk normalisasi query arsip.
 * Model lite sering mengirim kalimat natural utuh sebagai `query`
 * ("apa yang dibicarakan kemarin") — kata-kata itu digabung AND oleh
 * websearch_to_tsquery sehingga hasilnya hampir selalu kosong.
 * Normalisasi ini deterministik di server: pecah jadi token, buang
 * stopword, lalu token digabung OR di SQL + ranking ts_rank_cd.
 */
const ARCHIVE_STOPWORDS_ID = new Set([
  'apa', 'yang', 'di', 'ke', 'dari', 'dan', 'itu', 'ini', 'adalah', 'ada',
  'aku', 'kamu', 'dia', 'mereka', 'kita', 'kami', 'saya', 'dengan', 'untuk',
  'pada', 'dalam', 'atau', 'juga', 'tidak', 'nggak', 'gak', 'ga', 'sih',
  'kok', 'deh', 'nih', 'dong', 'ya', 'kan', 'lagi', 'sudah', 'udah', 'belum',
  'kalau', 'kalo', 'bisa', 'mau', 'minta', 'tolong', 'cari', 'carikan',
  'lihat', 'liat', 'tentang', 'soal', 'bahas', 'dibicarakan', 'dibahas',
  'kemarin', 'hari', 'tadi', 'dulu', 'sekarang', 'siapa', 'kapan', 'dimana',
  'gimana', 'kenapa', 'berapa', 'chat', 'grup', 'group', 'arsip', 'obrolan',
  'pesan', 'bilang', 'kayak', 'seperti', 'saat', 'ketika', 'pernah', 'akan',
  'sedang', 'masih', 'aja', 'saja',
])

export function normalizeArchiveTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f]+/u)
    .filter((t) => t.length >= 2 && !ARCHIVE_STOPWORDS_ID.has(t))
}

/**
 * Tool terpadu `query_database` (paket uji skala, 2026-12-05): satu titik
 * tanya read-only ke database — spesifikasi terstruktur, BUKAN SQL mentah.
 * Tabel/kolom allowlist; semua nilai di-parameterize; JID/nomor tidak
 * pernah keluar (hanya 4 digit akhir); tanggal WIB dikonversi server-side;
 * hasil membawa amplop bukti (totalCount, from/to, partial). Tabel virtual
 * `staff` TIDAK ada di sini — ditangani agent service dari direktori JSON.
 */
export type QueryDatabaseTable =
  | 'public_group_chat_archive'
  | 'pillar_group_chat_archive'
  | 'group_chat_archive'
  | 'group_members'
  | 'user_memory_slots'

export interface QueryDatabaseWhere {
  readonly sender?: string
  readonly pushName?: string
  readonly dateFrom?: string
  readonly dateTo?: string
  readonly keyword?: string
  readonly role?: string
  readonly slotKey?: string
  readonly isMember?: boolean
}

export interface QueryDatabaseSpec {
  readonly table: QueryDatabaseTable
  readonly agg?: 'count' | 'group_by'
  readonly groupBy?: 'sender' | 'hour' | 'day'
  readonly where?: QueryDatabaseWhere
  readonly orderBy?: 'count_desc' | 'count_asc' | 'date_desc' | 'date_asc' | 'name_asc'
  readonly limit?: number
  readonly includeText?: boolean
}

export interface QueryDatabaseResult {
  readonly ok: boolean
  readonly table: string
  readonly filtersApplied: Record<string, unknown>
  readonly fromWib: string | null
  readonly toWib: string | null
  readonly totalCount: number
  readonly returnedCount: number
  readonly partial: boolean
  readonly rows?: readonly Record<string, unknown>[]
  readonly buckets?: readonly { readonly key: string; readonly count: number }[]
  readonly error?: string
}

/** Awal hari WIB (YYYY-MM-DD) sebagai epoch ms; null bila tanggal tidak valid. */
export function wibDateStartMs(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const ms = Date.UTC(y, mo - 1, d) - 7 * 3_600_000
  const check = new Date(ms + 7 * 3_600_000)
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null
  return ms
}

/** Epoch ms -> 'YYYY-MM-DD HH:mm' WIB. */
export function formatWibMs(ms: number): string {
  return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')
}

function digitsOfJid(jid: string): string {
  const bare = String(jid).split('@')[0]?.split(':')[0] ?? ''
  return bare.slice(-4)
}

const QUERY_DATABASE_TABLES: Record<QueryDatabaseTable, string> = {
  public_group_chat_archive: 'allybot_memory.public_group_chat_archive',
  pillar_group_chat_archive: 'allybot_memory.pillar_group_chat_archive',
  group_chat_archive: 'allybot_memory.group_chat_archive',
  group_members: 'allybot_memory.group_members',
  user_memory_slots: 'allybot_memory.user_memory_slots',
}

export class AllybotMemoryService implements Service {
  readonly name = 'allybot-memory'
  private sql: Sql | null = null
  private logger?: Logger
  private readonly postgresUrl?: string
  private readonly knowledgeDir: string
  private readonly queryTimeoutMs: number
  private schemaReady = false
  // Pembatas warn kegagalan arsip: 1x/menit (lihat recordGroupArchiveMessage).
  private lastArchiveFailureWarnMs = 0

  constructor(options: AllybotMemoryServiceOptions = {}) {
    this.postgresUrl = options.postgresUrl
    this.knowledgeDir = options.knowledgeDir ?? join(process.cwd(), 'knowledge')
    this.queryTimeoutMs = options.queryTimeoutMs ?? MEMORY_QUERY_TIMEOUT_MS
    this.logger = options.logger
  }

  get isEnabled(): boolean {
    return Boolean(this.postgresUrl)
  }

  private async withQueryTimeout<T>(operation: string, run: () => Promise<T>, fallback: T): Promise<T> {
    const timeoutMs = this.queryTimeoutMs
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return run()
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        run(),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new MemoryQueryTimeoutError(operation, timeoutMs)), timeoutMs)
        }),
      ])
    } catch (error) {
      if (error instanceof MemoryQueryTimeoutError) {
        this.logger?.warn({ operation, timeoutMs }, 'Memory query timed out; returning empty fallback')
        return fallback
      }
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async initialize(context?: ServiceContext): Promise<void> {
    if (context?.logger) this.logger = context.logger
    if (!this.postgresUrl) {
      this.logger?.info('AllybotMemoryService disabled (POSTGRES_URL not configured)')
      return
    }
    this.sql = postgres(this.postgresUrl, {
      // 16: menampung 8 turn AI bersamaan yang masing-masing menjalankan
      // beberapa query memori paralel (sebelumnya max 5 < 8 turn, jadi
      // turn ikut antre pool saat ramai). Pool lain di proses yang sama
      // hanya allyssea-rp-bridge (max 3); total 19 koneksi jauh di bawah
      // max_connections default PostgreSQL (100).
      max: 16,
      idle_timeout: 20,
      connect_timeout: 5,
      onnotice: () => {},
    })
    await this.ensureSchema()
    // T6: isi direktori member dari arsip yang sudah ada. Aman diulang
    // (upsert + ON CONFLICT); fail-soft bila gagal.
    try {
      const backfilled = await this.backfillGroupMembers()
      if (backfilled > 0) this.logger?.info({ backfilled }, 'Group member directory backfilled from archive')
    } catch {
      // fail-soft: direktori tetap terisi dari pesan yang masuk
    }
    await this.syncKnowledgeVault()
    this.logger?.info('AllybotMemoryService initialized (schema: allybot_memory)')
  }

  async shutdown(): Promise<void> {
    if (this.sql) {
      try {
        await this.sql.end({ timeout: 3 })
      } catch {
        // ignore close errors on shutdown
      }
      this.sql = null
    }
    this.schemaReady = false
  }

  private async ensureSchema(): Promise<void> {
    if (!this.sql || this.schemaReady) return
    await this.sql.unsafe(`
      CREATE SCHEMA IF NOT EXISTS allybot_memory;

      CREATE TABLE IF NOT EXISTS allybot_memory.user_memory_slots (
        sender_key TEXT NOT NULL,
        slot_key TEXT NOT NULL,
        slot_value TEXT NOT NULL,
        slot_category TEXT NOT NULL DEFAULT 'ooc',
        source TEXT NOT NULL DEFAULT 'conversation',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source_event_ids JSONB,
        supersedes_id UUID,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
        valid_to TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'active',
        CONSTRAINT chk_user_memory_slots_lineage_status CHECK (status IN ('active', 'superseded', 'contested', 'deleted')),
        PRIMARY KEY (sender_key, slot_key)
      );
      ALTER TABLE allybot_memory.user_memory_slots
        ADD COLUMN IF NOT EXISTS slot_category TEXT NOT NULL DEFAULT 'ooc';

      CREATE TABLE IF NOT EXISTS allybot_memory.public_episodic_memories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_type TEXT NOT NULL DEFAULT 'group',
        scope_key TEXT NOT NULL,
        sender_key TEXT,
        summary TEXT NOT NULL,
        importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(summary, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_reinforced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source_event_ids JSONB,
        supersedes_id UUID,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
        valid_to TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'active',
        CONSTRAINT chk_public_episodic_memories_lineage_status CHECK (status IN ('active', 'superseded', 'contested', 'deleted'))
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_pub_epi_fts ON allybot_memory.public_episodic_memories USING GIN (fts_vector);
      CREATE INDEX IF NOT EXISTS idx_allybot_pub_epi_scope ON allybot_memory.public_episodic_memories (scope_key, last_reinforced_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.pillar_episodic_memories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_type TEXT NOT NULL DEFAULT 'group',
        scope_key TEXT NOT NULL,
        sender_key TEXT,
        summary TEXT NOT NULL,
        importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(summary, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_reinforced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source_event_ids JSONB,
        supersedes_id UUID,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
        valid_to TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'active',
        CONSTRAINT chk_pillar_episodic_memories_lineage_status CHECK (status IN ('active', 'superseded', 'contested', 'deleted'))
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_pil_epi_fts ON allybot_memory.pillar_episodic_memories USING GIN (fts_vector);
      CREATE INDEX IF NOT EXISTS idx_allybot_pil_epi_scope ON allybot_memory.pillar_episodic_memories (scope_key, last_reinforced_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.ops_episodic_memories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_type TEXT NOT NULL DEFAULT 'group',
        scope_key TEXT NOT NULL,
        sender_key TEXT,
        summary TEXT NOT NULL,
        importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(summary, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_reinforced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source_event_ids JSONB,
        supersedes_id UUID,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
        valid_to TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'active',
        CONSTRAINT chk_ops_episodic_memories_lineage_status CHECK (status IN ('active', 'superseded', 'contested', 'deleted'))
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_ops_epi_fts ON allybot_memory.ops_episodic_memories USING GIN (fts_vector);
      CREATE INDEX IF NOT EXISTS idx_allybot_ops_epi_scope ON allybot_memory.ops_episodic_memories (scope_key, last_reinforced_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.dm_episodic_memories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_type TEXT NOT NULL DEFAULT 'dm',
        scope_key TEXT NOT NULL,
        sender_key TEXT,
        summary TEXT NOT NULL,
        importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(summary, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_reinforced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        source_event_ids JSONB,
        supersedes_id UUID,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
        valid_to TIMESTAMPTZ,
        status TEXT NOT NULL DEFAULT 'active',
        CONSTRAINT chk_dm_episodic_memories_lineage_status CHECK (status IN ('active', 'superseded', 'contested', 'deleted'))
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_dm_epi_fts ON allybot_memory.dm_episodic_memories USING GIN (fts_vector);
      CREATE INDEX IF NOT EXISTS idx_allybot_dm_epi_scope ON allybot_memory.dm_episodic_memories (scope_key, last_reinforced_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.public_group_chat_archive (
        id BIGSERIAL PRIMARY KEY,
        group_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        push_name TEXT NOT NULL,
        text TEXT NOT NULL,
        quoted_message_id TEXT,
        timestamp_ms BIGINT NOT NULL,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(push_name, '') || ' ' || coalesce(text, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (group_jid, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_pub_arch_grp_ts ON allybot_memory.public_group_chat_archive (group_jid, timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_allybot_pub_arch_fts ON allybot_memory.public_group_chat_archive USING GIN (fts_vector);

      CREATE TABLE IF NOT EXISTS allybot_memory.pillar_group_chat_archive (
        id BIGSERIAL PRIMARY KEY,
        group_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        push_name TEXT NOT NULL,
        text TEXT NOT NULL,
        quoted_message_id TEXT,
        timestamp_ms BIGINT NOT NULL,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(push_name, '') || ' ' || coalesce(text, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (group_jid, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_pil_arch_grp_ts ON allybot_memory.pillar_group_chat_archive (group_jid, timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_allybot_pil_arch_fts ON allybot_memory.pillar_group_chat_archive USING GIN (fts_vector);

      CREATE TABLE IF NOT EXISTS allybot_memory.ops_group_chat_archive (
        id BIGSERIAL PRIMARY KEY,
        group_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        push_name TEXT NOT NULL,
        text TEXT NOT NULL,
        quoted_message_id TEXT,
        timestamp_ms BIGINT NOT NULL,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(push_name, '') || ' ' || coalesce(text, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (group_jid, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_ops_arch_grp_ts ON allybot_memory.ops_group_chat_archive (group_jid, timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_allybot_ops_arch_fts ON allybot_memory.ops_group_chat_archive USING GIN (fts_vector);

      CREATE TABLE IF NOT EXISTS allybot_memory.episodic_memories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_type TEXT NOT NULL CHECK (scope_type IN ('dm', 'group', 'global')),
        scope_key TEXT NOT NULL,
        sender_key TEXT,
        summary TEXT NOT NULL,
        importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0.8,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(summary, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_reinforced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_episodic_fts ON allybot_memory.episodic_memories USING GIN (fts_vector);
      CREATE INDEX IF NOT EXISTS idx_allybot_episodic_scope ON allybot_memory.episodic_memories (scope_type, scope_key, last_reinforced_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.group_chat_archive (
        id BIGSERIAL PRIMARY KEY,
        group_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        push_name TEXT NOT NULL,
        text TEXT NOT NULL,
        quoted_message_id TEXT,
        timestamp_ms BIGINT NOT NULL,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(push_name, '') || ' ' || coalesce(text, ''))) STORED,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (group_jid, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_chat_archive_group_ts ON allybot_memory.group_chat_archive (group_jid, timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_allybot_chat_archive_fts ON allybot_memory.group_chat_archive USING GIN (fts_vector);

      CREATE TABLE IF NOT EXISTS allybot_memory.knowledge_vault (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        content TEXT NOT NULL,
        fts_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, ''))) STORED,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_vault_fts ON allybot_memory.knowledge_vault USING GIN (fts_vector);

      CREATE TABLE IF NOT EXISTS allybot_memory.wake_corpus (
        id BIGSERIAL PRIMARY KEY,
        group_jid TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        message_text TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_wake_corpus_created ON allybot_memory.wake_corpus (created_at DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.moderation_auto_reopen (
        group_jid TEXT PRIMARY KEY,
        reopen_at_ms BIGINT NOT NULL,
        locked_at_ms BIGINT NOT NULL,
        sop_id TEXT NOT NULL,
        reason TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS allybot_memory.moderation_lock_cooldown (
        group_jid TEXT PRIMARY KEY,
        last_locked_at_ms BIGINT NOT NULL
      );

      -- T6: direktori member persisten (nama panggilan per grup).
      -- Diisi dari arsip (backfill) + setiap pesan yang diarsipkan + event
      -- join/leave. Hanya dibaca untuk grup yang sama dengan pesan yang
      -- sedang diproses, jadi tier (publik/pillar/ops) tetap terpisah.
      CREATE TABLE IF NOT EXISTS allybot_memory.group_members (
        group_jid TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        push_name TEXT NOT NULL,
        last_seen_ms BIGINT NOT NULL DEFAULT 0,
        is_member BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (group_jid, sender_jid)
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_grp_mem_group ON allybot_memory.group_members (group_jid, last_seen_ms DESC);

      CREATE TABLE IF NOT EXISTS allybot_memory.consolidation_state (
        scope_key TEXT PRIMARY KEY,
        scope_type TEXT NOT NULL CHECK (scope_type IN ('dm', 'group')),
        last_consolidated_ms BIGINT NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS allybot_memory.faq_candidates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_key TEXT NOT NULL,
        question TEXT NOT NULL,
        answer_hint TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_allybot_faq_candidates_status
        ON allybot_memory.faq_candidates (status, created_at DESC);
    `)
    // P2-1: kolom lineage (fondasi Fase 2) — migrasi idempotent untuk DB
    // yang sudah ada; CREATE TABLE di atas hanya berlaku untuk DB baru.
    await this.sql.unsafe(buildLineageMigrationSql())
    try {
      await this.sql.unsafe(`
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
        CREATE INDEX IF NOT EXISTS idx_allybot_episodic_trgm
          ON allybot_memory.episodic_memories USING GIN (summary gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_allybot_vault_trgm
          ON allybot_memory.knowledge_vault USING GIN (content gin_trgm_ops);
      `)
    } catch {
      // pg_trgm optional if DB role lacks extension privilege
    }
    this.schemaReady = true
  }

  async syncKnowledgeVault(): Promise<number> {
    if (!this.sql || !existsSync(this.knowledgeDir)) return 0
    const files = readdirSync(this.knowledgeDir).filter((f) => f.endsWith('.md'))
    let synced = 0
    for (const file of files) {
      const slug = basename(file, '.md')
      const content = readFileSync(join(this.knowledgeDir, file), 'utf8').trim()
      if (!content) continue
      const titleMatch = content.match(/^#\s+(.+)$/m)
      const title = titleMatch?.[1]?.trim() || slug
      const category = slug.includes('sop') || slug.includes('rules') ? 'moderation' : 'guide'
      await this.sql`
        INSERT INTO allybot_memory.knowledge_vault (slug, title, category, content, updated_at)
        VALUES (${slug}, ${title}, ${category}, ${content}, now())
        ON CONFLICT (slug) DO UPDATE SET
          title = EXCLUDED.title,
          category = EXCLUDED.category,
          content = EXCLUDED.content,
          updated_at = now()
      `
      synced += 1
    }
    return synced
  }

  async getUserSlots(senderJid: string): Promise<readonly UserMemorySlot[]> {
    return this.withQueryTimeout('getUserSlots', () => this.getUserSlotsImpl(senderJid), [])
  }

  private async getUserSlotsImpl(senderJid: string): Promise<readonly UserMemorySlot[]> {
    if (!this.sql) return []
    const senderKey = hashMemoryKey(senderJid)
    const rows = await this.sql`
      SELECT slot_key, slot_value, slot_category, updated_at
      FROM allybot_memory.user_memory_slots
      WHERE sender_key = ${senderKey}
      ORDER BY updated_at DESC
      LIMIT 20
    `
    return rows.map((r) => ({
      slotKey: String(r.slot_key),
      slotValue: String(r.slot_value),
      slotCategory: (r.slot_category === 'rp_character' || classifySlotCategory(String(r.slot_key)) === 'rp_character')
        ? 'rp_character'
        : 'ooc',
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    }))
  }

  async setUserSlot(
    senderJid: string,
    slotKey: string,
    slotValue: string,
    source = 'agent',
    sourceEventIds?: readonly string[] | null,
  ): Promise<boolean> {
    return this.withQueryTimeout('setUserSlot', () => this.setUserSlotImpl(senderJid, slotKey, slotValue, source, sourceEventIds), false)
  }

  private async setUserSlotImpl(
    senderJid: string,
    slotKey: string,
    slotValue: string,
    source = 'agent',
    sourceEventIds?: readonly string[] | null,
  ): Promise<boolean> {
    if (!this.sql) return false
    const safeKey = slotKey.trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '_').slice(0, 40)
    const safeVal = slotValue.trim().slice(0, 300)
    if (!safeKey || !safeVal) return false
    if ((source === 'agent' || source === 'consolidation') && !ALLOWED_AGENT_USER_SLOTS.has(safeKey)) {
      return false
    }
    if (isSuspiciousMemoryText(safeVal)) {
      return false
    }
    const senderKey = hashMemoryKey(senderJid)
    const slotCategory = classifySlotCategory(safeKey)
    // P2-1: lineage awal (lihat saveEpisodicMemory). Slot hanya satu baris
    // per kunci, jadi tulis baru menimpa lineage lama di tempat — rantai
    // supersede antar-nilai slot bukan bagian P2-1 (lihat P2-4).
    const sourceEventIdsJson = toSourceEventIdsJson(sourceEventIds)
    await this.sql`
      INSERT INTO allybot_memory.user_memory_slots (sender_key, slot_key, slot_value, slot_category, source, updated_at, source_event_ids, supersedes_id, valid_from, valid_to, status)
      VALUES (${senderKey}, ${safeKey}, ${safeVal}, ${slotCategory}, ${source}, now(), ${sourceEventIdsJson}::jsonb, NULL, now(), NULL, 'active')
      ON CONFLICT (sender_key, slot_key) DO UPDATE SET
        slot_value = EXCLUDED.slot_value,
        slot_category = EXCLUDED.slot_category,
        source = EXCLUDED.source,
        source_event_ids = EXCLUDED.source_event_ids,
        supersedes_id = EXCLUDED.supersedes_id,
        valid_from = EXCLUDED.valid_from,
        valid_to = EXCLUDED.valid_to,
        status = EXCLUDED.status,
        updated_at = now()
    `
    return true
  }

  async searchKnowledgeVault(query: string, limit = 3): Promise<readonly VaultEntry[]> {
    return this.withQueryTimeout('searchKnowledgeVault', () => this.searchKnowledgeVaultImpl(query, limit), [])
  }

  private async searchKnowledgeVaultImpl(query: string, limit = 3): Promise<readonly VaultEntry[]> {
    const cleanQuery = query.trim()
    if (!this.sql) {
      // Fallback read directly from disk if PG is unavailable (e.g. unit test / offline)
      if (!existsSync(this.knowledgeDir)) return []
      const files = readdirSync(this.knowledgeDir).filter((f) => f.endsWith('.md'))
      const qLower = cleanQuery.toLowerCase()
      return files
        .map((file) => {
          const slug = basename(file, '.md')
          const content = readFileSync(join(this.knowledgeDir, file), 'utf8').trim()
          const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || slug
          return { slug, title, category: slug.includes('sop') ? 'moderation' : 'guide', content }
        })
        .filter((entry) => !qLower || entry.title.toLowerCase().includes(qLower) || entry.content.toLowerCase().includes(qLower))
        .slice(0, limit)
    }

    if (!cleanQuery) {
      const rows = await this.sql`
        SELECT slug, title, category, content
        FROM allybot_memory.knowledge_vault
        ORDER BY updated_at DESC
        LIMIT ${Math.min(limit, 5)}
      `
      return rows.map((r) => ({
        slug: String(r.slug),
        title: String(r.title),
        category: String(r.category),
        content: String(r.content),
      }))
    }

    const rows = await this.sql`
      SELECT slug, title, category, content,
             ts_rank_cd(fts_vector, websearch_to_tsquery('simple', ${cleanQuery})) AS rank
      FROM allybot_memory.knowledge_vault
      WHERE fts_vector @@ websearch_to_tsquery('simple', ${cleanQuery})
         OR content ILIKE ${'%' + cleanQuery.slice(0, 60) + '%'}
      ORDER BY rank DESC, updated_at DESC
      LIMIT ${Math.min(limit, 5)}
    `
    if (rows.length > 0) {
      return rows.map((r) => ({
        slug: String(r.slug),
        title: String(r.title),
        category: String(r.category),
        content: String(r.content),
      }))
    }

    const fallbackRows = await this.sql`
      SELECT slug, title, category, content
      FROM allybot_memory.knowledge_vault
      WHERE slug = 'allyssea-canon-guide'
      LIMIT 1
    `
    return fallbackRows.map((r) => ({
      slug: String(r.slug),
      title: String(r.title),
      category: String(r.category),
      content: String(r.content),
    }))
  }

  private episodicTableFor(scopeType: 'dm' | 'group', scopeJid: string): string {
    if (scopeType === 'dm') return 'allybot_memory.dm_episodic_memories'
    const tier = classifyGroupTier(scopeJid)
    if (tier === 'pillar') return 'allybot_memory.pillar_episodic_memories'
    if (tier === 'ops') return 'allybot_memory.ops_episodic_memories'
    return 'allybot_memory.public_episodic_memories'
  }

  private archiveTableFor(groupJid: string): string {
    const tier = classifyGroupTier(groupJid)
    if (tier === 'pillar') return 'allybot_memory.pillar_group_chat_archive'
    if (tier === 'ops') return 'allybot_memory.ops_group_chat_archive'
    return 'allybot_memory.public_group_chat_archive'
  }

  async searchEpisodic(
    scopeType: 'dm' | 'group',
    scopeJid: string,
    query: string,
    limit = 5,
    senderJid?: string,
  ): Promise<readonly EpisodicMemoryItem[]> {
    return this.withQueryTimeout('searchEpisodic', () => this.searchEpisodicImpl(scopeType, scopeJid, query, limit, senderJid), [])
  }

  private async searchEpisodicImpl(
    scopeType: 'dm' | 'group',
    scopeJid: string,
    query: string,
    limit = 5,
    senderJid?: string,
  ): Promise<readonly EpisodicMemoryItem[]> {
    if (!this.sql) return []
    const tbl = this.episodicTableFor(scopeType, scopeJid)
    const scopeKey = hashMemoryKey(scopeJid)
    const senderKey = senderJid ? hashMemoryKey(senderJid) : null
    const cleanQuery = query.trim().slice(0, 140)
    const cappedLimit = Math.min(Math.max(limit, 1), 10)
    if (!cleanQuery) {
      const rows = await this.sql`
        SELECT id, scope_type, summary, importance, created_at,
               (importance * 0.65
                + EXP(-GREATEST(0, EXTRACT(EPOCH FROM (now() - last_reinforced_at))) / 1209600.0) * 0.25
                + CASE WHEN ${senderKey}::text IS NOT NULL AND sender_key = ${senderKey} THEN 0.15 ELSE 0 END) AS score
        FROM ${this.sql(tbl)}
        WHERE scope_key = ${scopeKey}
        ORDER BY score DESC, last_reinforced_at DESC
        LIMIT ${cappedLimit}
      `
      return rows.map((r) => ({
        id: String(r.id),
        scopeType: String(r.scope_type),
        summary: String(r.summary),
        importance: Number(r.importance),
        createdAt: new Date(String(r.created_at)).toISOString(),
      }))
    }
    const rows = await this.sql`
      SELECT id, scope_type, summary, importance, created_at,
             (COALESCE(ts_rank_cd(fts_vector, websearch_to_tsquery('simple', ${cleanQuery})), 0) * 0.50
              + COALESCE(similarity(summary, ${cleanQuery}), 0) * 0.30
              + importance * 0.35
              + EXP(-GREATEST(0, EXTRACT(EPOCH FROM (now() - last_reinforced_at))) / 1209600.0) * 0.15
              + CASE WHEN ${senderKey}::text IS NOT NULL AND sender_key = ${senderKey} THEN 0.12 ELSE 0 END) AS score
      FROM ${this.sql(tbl)}
      WHERE scope_key = ${scopeKey}
        AND (
          fts_vector @@ websearch_to_tsquery('simple', ${cleanQuery})
          OR summary ILIKE ${'%' + cleanQuery.slice(0, 60) + '%'}
          OR similarity(summary, ${cleanQuery}) > 0.12
        )
      ORDER BY score DESC, last_reinforced_at DESC
      LIMIT ${cappedLimit}
    `
    if (rows.length > 0) {
      return rows.map((r) => ({
        id: String(r.id),
        scopeType: String(r.scope_type),
        summary: String(r.summary),
        importance: Number(r.importance),
        createdAt: new Date(String(r.created_at)).toISOString(),
      }))
    }
    // P2.8: tidak ada fallback "2 teratas by importance" — bila tidak ada
    // memori yang cocok dengan query, kembalikan kosong supaya model tidak
    // mendapat konteks episodik yang tidak relevan.
    return []
  }

  async saveEpisodicMemory(entry: {
    readonly scopeType: 'dm' | 'group'
    readonly scopeJid: string
    readonly senderJid?: string
    readonly summary: string
    readonly importance?: number
    readonly confidence?: number
    readonly sourceEventIds?: readonly string[] | null
  }): Promise<string | undefined> {
    return this.withQueryTimeout('saveEpisodicMemory', () => this.saveEpisodicMemoryImpl(entry), undefined)
  }

  private async saveEpisodicMemoryImpl(entry: {
    readonly scopeType: 'dm' | 'group'
    readonly scopeJid: string
    readonly senderJid?: string
    readonly summary: string
    readonly importance?: number
    readonly confidence?: number
    /**
     * P2-1: ID sumber L0 (format `<group_jid>:<message_id>`, kunci unik
     * tabel arsip). `undefined`/kosong = sumber tidak diketahui → NULL
     * (gap, bukan karangan). Dipakai konsolidasi grup; DM + fakta agen
     * tidak punya sumber arsip.
     */
    readonly sourceEventIds?: readonly string[] | null
  }): Promise<string | undefined> {
    if (!this.sql) return undefined
    if (entry.scopeType !== 'dm' && entry.scopeType !== 'group') {
      throw new Error('Episodic memory from chat must be scoped to dm or group')
    }
    const cleanSummary = entry.summary.trim().slice(0, 1200)
    if (!cleanSummary || isSuspiciousMemoryText(cleanSummary)) return undefined
    const tbl = this.episodicTableFor(entry.scopeType, entry.scopeJid)
    const scopeKey = hashMemoryKey(entry.scopeJid)
    const senderKey = entry.senderJid ? hashMemoryKey(entry.senderJid) : null
    const importance = Math.min(1, Math.max(0.1, entry.importance ?? 0.6))
    const confidence = Math.min(1, Math.max(0.1, entry.confidence ?? 0.8))
    // P2-1: lineage awal — sumber L0 bila ada, NULL bila tidak diketahui.
    // supersedes_id/valid_to NULL, valid_from = waktu tulis, status 'active'.
    const sourceEventIdsJson = toSourceEventIdsJson(entry.sourceEventIds)
    const rows = await this.sql`
      INSERT INTO ${this.sql(tbl)} (scope_type, scope_key, sender_key, summary, importance, confidence, source_event_ids, supersedes_id, valid_from, valid_to, status)
      VALUES (${entry.scopeType}, ${scopeKey}, ${senderKey}, ${cleanSummary}, ${importance}, ${confidence}, ${sourceEventIdsJson}::jsonb, NULL, now(), NULL, 'active')
      RETURNING id
    `
    return rows[0]?.id ? String(rows[0].id) : undefined
  }

  async reinforceEpisodicMemory(id: string): Promise<void> {
    return this.withQueryTimeout('reinforceEpisodicMemory', () => this.reinforceEpisodicMemoryImpl(id), undefined)
  }

  private async reinforceEpisodicMemoryImpl(id: string): Promise<void> {
    if (!this.sql || !id) return
    for (const tbl of [
      'allybot_memory.public_episodic_memories',
      'allybot_memory.pillar_episodic_memories',
      'allybot_memory.ops_episodic_memories',
      'allybot_memory.dm_episodic_memories',
    ]) {
      try {
        const res = await this.sql`
          UPDATE ${this.sql(tbl)}
          SET last_reinforced_at = now(),
              importance = LEAST(1.0, importance + 0.05)
          WHERE id = ${id}::uuid
          RETURNING id
        `
        if (res.length > 0) return
      } catch {
        // fail-soft
      }
    }
  }

  async saveFaqCandidate(scopeJid: string, question: string, answerHint: string): Promise<boolean> {
    return this.withQueryTimeout('saveFaqCandidate', () => this.saveFaqCandidateImpl(scopeJid, question, answerHint), false)
  }

  private async saveFaqCandidateImpl(scopeJid: string, question: string, answerHint: string): Promise<boolean> {
    if (!this.sql) return false
    const q = question.trim().slice(0, 300)
    const a = answerHint.trim().slice(0, 500)
    if (!q || !a || isSuspiciousMemoryText(q) || isSuspiciousMemoryText(a)) return false
    const scopeKey = hashMemoryKey(scopeJid)
    await this.sql`
      INSERT INTO allybot_memory.faq_candidates (scope_key, question, answer_hint, status)
      VALUES (${scopeKey}, ${q}, ${a}, 'pending')
    `
    return true
  }

  async getConsolidationWatermark(scopeKey: string): Promise<number> {
    return this.withQueryTimeout('getConsolidationWatermark', () => this.getConsolidationWatermarkImpl(scopeKey), 0)
  }

  private async getConsolidationWatermarkImpl(scopeKey: string): Promise<number> {
    if (!this.sql) return 0
    const rows = await this.sql`
      SELECT last_consolidated_ms
      FROM allybot_memory.consolidation_state
      WHERE scope_key = ${scopeKey}
      LIMIT 1
    `
    return rows[0] ? Number(rows[0].last_consolidated_ms) : 0
  }

  async setConsolidationWatermark(scopeKey: string, scopeType: 'dm' | 'group', lastConsolidatedMs: number): Promise<void> {
    return this.withQueryTimeout('setConsolidationWatermark', () => this.setConsolidationWatermarkImpl(scopeKey, scopeType, lastConsolidatedMs), undefined)
  }

  private async setConsolidationWatermarkImpl(scopeKey: string, scopeType: 'dm' | 'group', lastConsolidatedMs: number): Promise<void> {
    if (!this.sql) return
    await this.sql`
      INSERT INTO allybot_memory.consolidation_state (scope_key, scope_type, last_consolidated_ms, updated_at)
      VALUES (${scopeKey}, ${scopeType}, ${lastConsolidatedMs}, now())
      ON CONFLICT (scope_key) DO UPDATE SET
        last_consolidated_ms = GREATEST(allybot_memory.consolidation_state.last_consolidated_ms, EXCLUDED.last_consolidated_ms),
        updated_at = now()
    `
  }

  async listArchiveGroups(limit = 20): Promise<readonly string[]> {
    return this.withQueryTimeout('listArchiveGroups', () => this.listArchiveGroupsImpl(limit), [])
  }

  private async listArchiveGroupsImpl(limit = 20): Promise<readonly string[]> {
    if (!this.sql) return []
    const capped = Math.min(Math.max(limit, 1), 50)
    const rows = await this.sql`
      SELECT group_jid FROM (
        SELECT group_jid, MAX(timestamp_ms) AS max_ts FROM allybot_memory.public_group_chat_archive GROUP BY group_jid
        UNION ALL
        SELECT group_jid, MAX(timestamp_ms) AS max_ts FROM allybot_memory.pillar_group_chat_archive GROUP BY group_jid
        UNION ALL
        SELECT group_jid, MAX(timestamp_ms) AS max_ts FROM allybot_memory.ops_group_chat_archive GROUP BY group_jid
      ) combined
      ORDER BY max_ts DESC
      LIMIT ${capped}
    `
    return rows.map((r) => String(r.group_jid))
  }

  async getArchiveMessagesSince(groupJid: string, afterTimestampMs: number, limit = 150): Promise<readonly ArchiveChatRow[]> {
    return this.withQueryTimeout('getArchiveMessagesSince', () => this.getArchiveMessagesSinceImpl(groupJid, afterTimestampMs, limit), [])
  }

  private async getArchiveMessagesSinceImpl(groupJid: string, afterTimestampMs: number, limit = 150): Promise<readonly ArchiveChatRow[]> {
    if (!this.sql) return []
    const tbl = this.archiveTableFor(groupJid)
    const capped = Math.min(Math.max(limit, 1), 300)
    const rows = await this.sql`
      SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
      FROM ${this.sql(tbl)}
      WHERE group_jid = ${groupJid} AND timestamp_ms > ${afterTimestampMs}
      ORDER BY timestamp_ms ASC
      LIMIT ${capped}
    `
    return rows.map((r) => ({
      groupJid: String(r.group_jid),
      messageId: String(r.message_id),
      senderJid: String(r.sender_jid),
      pushName: String(r.push_name),
      text: String(r.text),
      ...(r.quoted_message_id ? { quotedMessageId: String(r.quoted_message_id) } : {}),
      timestampMs: Number(r.timestamp_ms),
    }))
  }

  async recordGroupArchiveMessage(entry: ArchiveChatRow): Promise<void> {
    return this.withQueryTimeout('recordGroupArchiveMessage', () => this.recordGroupArchiveMessageImpl(entry), undefined)
  }

  private async recordGroupArchiveMessageImpl(entry: ArchiveChatRow): Promise<void> {
    if (!this.sql) return
    const tbl = this.archiveTableFor(entry.groupJid)
    try {
      await this.sql`
        INSERT INTO ${this.sql(tbl)} (
          group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
        ) VALUES (
          ${entry.groupJid},
          ${entry.messageId},
          ${entry.senderJid},
          ${entry.pushName.slice(0, 50)},
          ${entry.text.slice(0, 2000)},
          ${entry.quotedMessageId ?? null},
          ${entry.timestampMs}
        )
        ON CONFLICT (group_jid, message_id) DO NOTHING
      `
    } catch (err) {
      // Dulu debug: kegagalan tulis arsip tidak terlihat di journal,
      // jadi ingestion yang macet baru ketahuan setelah ditanya
      // (Guide, 5 Des 2026). Naikkan ke warn — dibatasi 1x/menit
      // supaya outage panjang tidak membanjiri journal. Tanpa isi
      // pesan, hanya grup + error.
      const nowMs = Date.now()
      if (nowMs - this.lastArchiveFailureWarnMs > 60_000) {
        this.lastArchiveFailureWarnMs = nowMs
        this.logger?.warn(
          { err: err instanceof Error ? err.message : 'UnknownError', groupJid: entry.groupJid },
          'failed to archive group message to PG',
        )
      } else {
        this.logger?.debug({ err: err instanceof Error ? err.message : 'UnknownError' }, 'failed to archive group message to PG')
      }
    }
    // T6: segarkan direktori member dari pesan yang sama.
    void this.upsertGroupMember(entry.groupJid, entry.senderJid, entry.pushName, entry.timestampMs)
  }

  /**
   * T6: direktori member persisten — upsert dari pesan yang diarsipkan.
   * Nama terbaru menang (berdasarkan last_seen_ms); member yang kembali
   * setelah leave ditandai is_member=TRUE lagi.
   */
  async upsertGroupMember(
    groupJid: string,
    senderJid: string,
    pushName: string,
    timestampMs: number,
  ): Promise<void> {
    return this.withQueryTimeout('upsertGroupMember', () => this.upsertGroupMemberImpl(groupJid, senderJid, pushName, timestampMs), undefined)
  }

  private async upsertGroupMemberImpl(
    groupJid: string,
    senderJid: string,
    pushName: string,
    timestampMs: number,
  ): Promise<void> {
    if (!this.sql) return
    const cleanName = pushName.trim().slice(0, 50)
    if (!cleanName) return
    try {
      await this.sql`
        INSERT INTO allybot_memory.group_members (group_jid, sender_jid, push_name, last_seen_ms, is_member, updated_at)
        VALUES (${groupJid}, ${senderJid}, ${cleanName}, ${timestampMs}, TRUE, now())
        ON CONFLICT (group_jid, sender_jid) DO UPDATE SET
          push_name = CASE WHEN EXCLUDED.last_seen_ms >= allybot_memory.group_members.last_seen_ms THEN EXCLUDED.push_name ELSE allybot_memory.group_members.push_name END,
          last_seen_ms = GREATEST(allybot_memory.group_members.last_seen_ms, EXCLUDED.last_seen_ms),
          is_member = TRUE,
          updated_at = now()
      `
    } catch (err) {
      this.logger?.debug({ err: err instanceof Error ? err.message : 'UnknownError' }, 'failed to upsert group member')
    }
  }

  async markGroupMemberLeft(groupJid: string, senderJid: string): Promise<void> {
    return this.withQueryTimeout('markGroupMemberLeft', () => this.markGroupMemberLeftImpl(groupJid, senderJid), undefined)
  }

  private async markGroupMemberLeftImpl(groupJid: string, senderJid: string): Promise<void> {
    if (!this.sql) return
    try {
      await this.sql`
        UPDATE allybot_memory.group_members
        SET is_member = FALSE, updated_at = now()
        WHERE group_jid = ${groupJid} AND sender_jid = ${senderJid}
      `
    } catch (err) {
      this.logger?.debug({ err: err instanceof Error ? err.message : 'UnknownError' }, 'failed to mark group member left')
    }
  }

  /**
   * T6: isi direktori dari arsip yang sudah ada (ketiga tabel tier).
   * Dipanggil sekali saat startup; aman diulang karena upsert.
   */
  async backfillGroupMembers(): Promise<number> {
    if (!this.sql) return 0
    let total = 0
    for (const tbl of [
      'allybot_memory.public_group_chat_archive',
      'allybot_memory.pillar_group_chat_archive',
      'allybot_memory.ops_group_chat_archive',
    ]) {
      try {
        const rows = await this.sql`
          INSERT INTO allybot_memory.group_members (group_jid, sender_jid, push_name, last_seen_ms, is_member, updated_at)
          SELECT DISTINCT ON (group_jid, sender_jid) group_jid, sender_jid, push_name, timestamp_ms, TRUE, now()
          FROM ${this.sql(tbl)}
          ORDER BY group_jid, sender_jid, timestamp_ms DESC
          ON CONFLICT (group_jid, sender_jid) DO UPDATE SET
            push_name = CASE WHEN EXCLUDED.last_seen_ms >= allybot_memory.group_members.last_seen_ms THEN EXCLUDED.push_name ELSE allybot_memory.group_members.push_name END,
            last_seen_ms = GREATEST(allybot_memory.group_members.last_seen_ms, EXCLUDED.last_seen_ms),
            is_member = TRUE,
            updated_at = now()
          RETURNING sender_jid
        `
        total += rows.length
      } catch (err) {
        this.logger?.warn({ err: err instanceof Error ? err.message : 'UnknownError', tbl }, 'group member backfill failed for table')
      }
    }
    return total
  }

  /**
   * T1 + nama panggilan: nama-nama yang dikenal di SATU grup ini saja
   * (direktori member persisten), lengkap dengan alias nama panggilan
   * (slot `nickname`) dan nama karakter RP (`nametag`) bila ada.
   * Tidak pernah membaca direktori grup lain — tier tetap terpisah.
   */
  async getGroupMemberNames(groupJid: string): Promise<readonly GroupMemberName[]> {
    return this.withQueryTimeout('getGroupMemberNames', () => this.getGroupMemberNamesImpl(groupJid), [])
  }

  private async getGroupMemberNamesImpl(groupJid: string): Promise<readonly GroupMemberName[]> {
    if (!this.sql) return []
    const rows = await this.sql`
      SELECT sender_jid, push_name, last_seen_ms
      FROM allybot_memory.group_members
      WHERE group_jid = ${groupJid} AND is_member = TRUE
      ORDER BY last_seen_ms DESC
      LIMIT 1000
    `
    if (rows.length === 0) return []
    const keys = rows.map((r) => hashMemoryKey(String(r.sender_jid)))
    const aliasRows = await this.sql`
      SELECT sender_key, slot_key, slot_value
      FROM allybot_memory.user_memory_slots
      WHERE slot_key IN ('nickname', 'nametag') AND sender_key = ANY(${keys})
    `
    const aliasByKey = new Map<string, string[]>()
    for (const a of aliasRows) {
      const list = aliasByKey.get(String(a.sender_key)) ?? []
      const val = String(a.slot_value).trim()
      if (val && !list.includes(val)) list.push(val)
      aliasByKey.set(String(a.sender_key), list)
    }
    return rows.map((r) => ({
      senderJid: String(r.sender_jid),
      pushName: String(r.push_name),
      aliases: aliasByKey.get(hashMemoryKey(String(r.sender_jid))) ?? [],
      lastSeenMs: Number(r.last_seen_ms),
    }))
  }

  /**
   * D3 (Fase 2): direktori member SATU grup — daftar push_name + last_seen
   * dari tabel group_members, TANPA sender_jid di hasil (metode ini tidak
   * pernah mengembalikan JID, supaya output tool tidak bisa bocor JID
   * mentah). Field output dinamai `displayName` sebagai titik sambung
   * mapping nama panggilan nanti: sampai mapping ada, displayName =
   * push_name. Member yang tidak pernah bicara tetap muncul (berbeda
   * dengan arsip yang hanya berisi pengirim). Read-only.
   */
  async listDirectoryMembers(
    groupJid: string,
    limit = 50,
  ): Promise<{
    total: number
    members: readonly { displayName: string; lastSeen: string | null }[]
  }> {
    return this.withQueryTimeout('listDirectoryMembers', () => this.listDirectoryMembersImpl(groupJid, limit), { total: 0, members: [] })
  }

  private async listDirectoryMembersImpl(
    groupJid: string,
    limit = 50,
  ): Promise<{
    total: number
    members: readonly { displayName: string; lastSeen: string | null }[]
  }> {
    if (!this.sql) return { total: 0, members: [] }
    const capped = Math.min(Math.max(limit, 1), 200)
    const countRows = await this.sql`
      SELECT COUNT(*)::int AS total
      FROM allybot_memory.group_members
      WHERE group_jid = ${groupJid} AND is_member = TRUE
    `
    const total = Number(countRows[0]?.total ?? 0)
    if (total === 0) return { total: 0, members: [] }
    const rows = await this.sql`
      SELECT push_name, last_seen_ms
      FROM allybot_memory.group_members
      WHERE group_jid = ${groupJid} AND is_member = TRUE
      ORDER BY last_seen_ms DESC
      LIMIT ${capped}
    `
    return {
      total,
      members: rows.map((r) => ({
        displayName: String(r.push_name),
        lastSeen: r.last_seen_ms == null || Number(r.last_seen_ms) <= 0
          ? null
          : new Date(Number(r.last_seen_ms)).toISOString(),
      })),
    }
  }

  /**
   * D3 (integrasi direktori staff): sama seperti listDirectoryMembers,
   * TAPI menyertakan sender_jid — INTERNAL ONLY. Dipakai agent service
   * untuk memetakan JID -> nama utama staff / nickname terkonfirmasi
   * lewat StaffDirectoryService, lalu JID DIBUANG sebelum hasil tool
   * dikembalikan ke model. Metode ini TIDAK PERNAH dipanggil dari
   * jalur yang mengembalikan hasil ke model/user. Read-only.
   */
  async listDirectoryMembersWithJids(
    groupJid: string,
    limit = 50,
  ): Promise<{
    total: number
    members: readonly { senderJid: string; pushName: string; lastSeen: string | null }[]
  }> {
    return this.withQueryTimeout('listDirectoryMembersWithJids', () => this.listDirectoryMembersWithJidsImpl(groupJid, limit), { total: 0, members: [] })
  }

  private async listDirectoryMembersWithJidsImpl(
    groupJid: string,
    limit = 50,
  ): Promise<{
    total: number
    members: readonly { senderJid: string; pushName: string; lastSeen: string | null }[]
  }> {
    if (!this.sql) return { total: 0, members: [] }
    const capped = Math.min(Math.max(limit, 1), 200)
    const countRows = await this.sql`
      SELECT COUNT(*)::int AS total
      FROM allybot_memory.group_members
      WHERE group_jid = ${groupJid} AND is_member = TRUE
    `
    const total = Number(countRows[0]?.total ?? 0)
    if (total === 0) return { total: 0, members: [] }
    const rows = await this.sql`
      SELECT sender_jid, push_name, last_seen_ms
      FROM allybot_memory.group_members
      WHERE group_jid = ${groupJid} AND is_member = TRUE
      ORDER BY last_seen_ms DESC
      LIMIT ${capped}
    `
    return {
      total,
      members: rows.map((r) => ({
        senderJid: String(r.sender_jid),
        pushName: String(r.push_name),
        lastSeen: r.last_seen_ms == null || Number(r.last_seen_ms) <= 0
          ? null
          : new Date(Number(r.last_seen_ms)).toISOString(),
      })),
    }
  }

  async searchGroupArchive(
    query: string,
    _allowedGroupJids?: readonly string[],
    limit = 25,
    groupJid?: string,
  ): Promise<readonly ArchiveChatRow[]> {
    return this.withQueryTimeout('searchGroupArchive', () => this.searchGroupArchiveImpl(query, _allowedGroupJids, limit, groupJid), [])
  }

  private async searchGroupArchiveImpl(
    query: string,
    _allowedGroupJids?: readonly string[],
    limit = 25,
    groupJid?: string,
  ): Promise<readonly ArchiveChatRow[]> {
    if (!this.sql) return []
    const q = query.trim().slice(0, 120)
    if (!q) return []
    const capped = Math.min(Math.max(limit, 1), 60)
    const tokens = normalizeArchiveTokens(q)
    // tsquery OR: null bila tidak ada token tersisa (query hanya berisi
    // stopword) — to_tsquery(NULL) aman dan menghasilkan NULL sehingga
    // klausa FTS tidak cocok; ILIKE kalimat utuh tetap jadi fallback.
    const tsQuery = tokens.length > 0 ? tokens.join(' | ') : null
    const tokenPatterns = tokens.map((t) => `%${t}%`)
    // F1: bila groupJid diberikan, cari di tabel tier grup itu (publik ->
    // tabel publik; staff -> tabel pillar/ops). groupJid hanya pernah
    // berisi JID grup staff bila peminta berada di dalam grup itu sendiri
    // (dijaga tool search_cross_group_archive) — pencarian dari luar
    // tetap tidak pernah menyentuh tabel staff.
    const tbl = groupJid ? this.archiveTableFor(groupJid) : 'allybot_memory.public_group_chat_archive'

    const rows = await this.sql`
      SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms,
             ts_rank_cd(fts_vector, to_tsquery('simple', ${tsQuery})) AS rank
      FROM ${this.sql(tbl)}
      WHERE (
        fts_vector @@ to_tsquery('simple', ${tsQuery})
        OR text ILIKE ANY (${tokenPatterns})
        OR push_name ILIKE ANY (${tokenPatterns})
        OR text ILIKE ${`%${q}%`}
        OR push_name ILIKE ${`%${q}%`}
      )
      AND (${groupJid ?? null}::text IS NULL OR group_jid = ${groupJid ?? null})
      ORDER BY rank DESC, timestamp_ms DESC
      LIMIT ${capped}
    `
    // Urutan sudah relevansi-terbaik-dulu (rank), jangan dibalik lagi.
    return rows.map((r) => ({
      groupJid: String(r.group_jid),
      messageId: String(r.message_id),
      senderJid: String(r.sender_jid),
      pushName: String(r.push_name),
      text: String(r.text),
      ...(r.quoted_message_id ? { quotedMessageId: String(r.quoted_message_id) } : {}),
      timestampMs: Number(r.timestamp_ms),
    }))
  }

  async searchPublicCrossGroupEpisodic(
    _allowedGroupJids: readonly string[] | undefined,
    query: string,
    limit = 8,
    groupJid?: string,
  ): Promise<readonly EpisodicMemoryItem[]> {
    return this.withQueryTimeout('searchPublicCrossGroupEpisodic', () => this.searchPublicCrossGroupEpisodicImpl(_allowedGroupJids, query, limit, groupJid), [])
  }

  private async searchPublicCrossGroupEpisodicImpl(
    _allowedGroupJids: readonly string[] | undefined,
    query: string,
    limit = 8,
    groupJid?: string,
  ): Promise<readonly EpisodicMemoryItem[]> {
    if (!this.sql) return []
    const q = query.trim().slice(0, 120)
    const capped = Math.min(Math.max(limit, 1), 20)
    const tokens = normalizeArchiveTokens(q)
    const tsQuery = tokens.length > 0 ? tokens.join(' | ') : null
    const tokenPatterns = tokens.map((t) => `%${t}%`)
    const scopeKey = groupJid ? hashMemoryKey(groupJid) : null
    // F1: bila groupJid diberikan, baca ringkasan episodik dari tabel tier
    // grup itu (publik -> publik; staff -> pillar/ops). Sama seperti
    // searchGroupArchive: JID staff hanya sampai ke sini bila peminta
    // berada di dalam grup itu sendiri.
    const tbl = groupJid ? this.episodicTableFor('group', groupJid) : 'allybot_memory.public_episodic_memories'

    const rows = q
      ? await this.sql`
          SELECT id, scope_type, summary, importance, created_at,
                 ts_rank_cd(fts_vector, to_tsquery('simple', ${tsQuery})) AS rank
          FROM ${this.sql(tbl)}
          WHERE (
            fts_vector @@ to_tsquery('simple', ${tsQuery})
            OR summary ILIKE ANY (${tokenPatterns})
            OR summary ILIKE ${`%${q}%`}
          )
          AND (${scopeKey}::text IS NULL OR scope_key = ${scopeKey})
          ORDER BY rank DESC, last_reinforced_at DESC, importance DESC
          LIMIT ${capped}
        `
      : await this.sql`
          SELECT id, scope_type, summary, importance, created_at
          FROM ${this.sql(tbl)}
          WHERE (${scopeKey}::text IS NULL OR scope_key = ${scopeKey})
          ORDER BY last_reinforced_at DESC, importance DESC
          LIMIT ${capped}
        `
    return rows.map((r) => ({
      id: String(r.id),
      scopeType: String(r.scope_type),
      summary: String(r.summary),
      importance: Number(r.importance),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }))
  }

  async getArchiveMessages(groupJid: string, limit = 200, beforeTimestampMs?: number): Promise<readonly ArchiveChatRow[]> {
    return this.withQueryTimeout('getArchiveMessages', () => this.getArchiveMessagesImpl(groupJid, limit, beforeTimestampMs), [])
  }

  private async getArchiveMessagesImpl(groupJid: string, limit = 200, beforeTimestampMs?: number): Promise<readonly ArchiveChatRow[]> {
    if (!this.sql) return []
    const tbl = this.archiveTableFor(groupJid)
    const capped = Math.min(Math.max(limit, 1), 1500)
    const rows = beforeTimestampMs
      ? await this.sql`
          SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
          FROM ${this.sql(tbl)}
          WHERE group_jid = ${groupJid} AND timestamp_ms < ${beforeTimestampMs}
          ORDER BY timestamp_ms DESC
          LIMIT ${capped}
        `
      : await this.sql`
          SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
          FROM ${this.sql(tbl)}
          WHERE group_jid = ${groupJid}
          ORDER BY timestamp_ms DESC
          LIMIT ${capped}
        `
    return rows.reverse().map((r) => ({
      groupJid: String(r.group_jid),
      messageId: String(r.message_id),
      senderJid: String(r.sender_jid),
      pushName: String(r.push_name),
      text: String(r.text),
      ...(r.quoted_message_id ? { quotedMessageId: String(r.quoted_message_id) } : {}),
      timestampMs: Number(r.timestamp_ms),
    }))
  }

  /**
   * D1/D2 (Fase 1/2): fragmen WHERE bersama untuk arsip SATU grup.
   * Dipakai getArchiveMessagesInRange (D1) dan getArchiveAggregate (D2)
   * supaya logika filter grup + rentang tanggal + keyword + sender tidak
   * diduplikasi. startMs/endMs null = tanpa batas tanggal (seluruh arsip
   * grup itu). Semua nilai di-parameterize oleh driver postgres.js.
   */
  private archiveRangeWhere(
    sql: Sql,
    groupJid: string,
    startMs: number | null,
    endMs: number | null,
    keywordTokens?: readonly string[],
    senderJid?: string,
  ) {
    const tokens = keywordTokens ?? []
    // tsquery OR: null bila tidak ada token (tanpa keyword) — to_tsquery(NULL)
    // aman dan menghasilkan NULL sehingga klausa FTS tidak cocok; penjaga
    // `${tsQuery}::text IS NULL` membuat filter keyword lolos seluruhnya.
    const tsQuery = tokens.length > 0 ? tokens.join(' | ') : null
    const tokenPatterns = tokens.map((t) => `%${t}%`)
    const sender = senderJid ?? null
    return sql`
      group_jid = ${groupJid}
      AND (${startMs}::bigint IS NULL OR timestamp_ms >= ${startMs})
      AND (${endMs}::bigint IS NULL OR timestamp_ms < ${endMs})
      AND (${sender}::text IS NULL OR sender_jid = ${sender})
      AND (${tsQuery}::text IS NULL OR (
        fts_vector @@ to_tsquery('simple', ${tsQuery})
        OR text ILIKE ANY (${tokenPatterns})
        OR push_name ILIKE ANY (${tokenPatterns})
      ))
    `
  }




  /**
   * query_database: tanya read-only terstruktur (lihat tipe di atas).
   * `groupJid` = grup yang ditanya (grup ini atau hasil resolve groupName
   * oleh pemanggil); wajib untuk arsip + group_members. Tabel virtual
   * `staff` tidak sampai ke sini. Semua hasil membawa amplop bukti.
   * Tabel arsip di-route server-side dari tier groupJid (archiveTableFor)
   * — pilihan tabel model diabaikan untuk arsip; koreksi tercatat di
   * filtersApplied (tableRequested/tableCorrected).
   * `ownerJid` = JID peminta; WAJIB untuk tabel `user_memory_slots`
   * (T5-01): slot memori hanya dibaca untuk diri sendiri.
   */
  async queryDatabase(
    spec: QueryDatabaseSpec,
    groupJid?: string | null,
    ownerJid?: string | null,
  ): Promise<QueryDatabaseResult> {
    return this.withQueryTimeout('queryDatabase', () => this.queryDatabaseImpl(spec, groupJid, ownerJid), {
      ok: false,
      table: spec.table,
      filtersApplied: { table: spec.table },
      fromWib: null,
      toWib: null,
      totalCount: 0,
      returnedCount: 0,
      partial: false,
      error: 'database query timed out',
    })
  }

  private async queryDatabaseImpl(
    spec: QueryDatabaseSpec,
    groupJid?: string | null,
    ownerJid?: string | null,
  ): Promise<QueryDatabaseResult> {
    const where = spec.where ?? {}
    const limit = Math.min(Math.max(spec.limit ?? 50, 1), 150)
    const filtersApplied: Record<string, unknown> = { table: spec.table }
    if (spec.agg) filtersApplied.agg = spec.agg
    if (spec.groupBy) filtersApplied.groupBy = spec.groupBy
    if (where.sender) filtersApplied.sender = where.sender
    if (where.pushName) filtersApplied.pushName = where.pushName
    if (where.dateFrom) filtersApplied.dateFrom = where.dateFrom
    if (where.dateTo) filtersApplied.dateTo = where.dateTo
    if (where.keyword) filtersApplied.keyword = where.keyword
    if (where.role) filtersApplied.role = where.role
    if (where.slotKey) filtersApplied.slotKey = where.slotKey
    if (where.isMember !== undefined) filtersApplied.isMember = where.isMember
    // Tabel arsip dikenali eksplisit — 'group_chat_archive' (legacy) TIDAK
    // berakhiran '_group_chat_archive', jadi endsWith saja melewatkannya
    // dan query legacy jatuh ke cabang user_memory_slots (insiden
    // 2026-12-06: throw `column "sender_key" does not exist`).
    const isArchive = spec.table === 'group_chat_archive' || spec.table.endsWith('_group_chat_archive')
    const scopeGroupJid = groupJid ?? null
    // Tabel arsip dipilih server-side dari tier grup (archiveTableFor) —
    // pilihan tabel model TIDAK dipercaya: model pernah memilih tabel
    // legacy (beku 30 Nov 2026) / publik untuk grup staff sehingga hasil
    // 0 baris padahal arsip ada di tabel pillar (insiden 2026-12-06).
    // Koreksi dicatat di amplop supaya model + log bisa melihatnya.
    const effectiveTable = isArchive && scopeGroupJid
      ? this.archiveTableFor(scopeGroupJid).replace('allybot_memory.', '')
      : spec.table
    if (isArchive && scopeGroupJid && effectiveTable !== spec.table) {
      filtersApplied.table = effectiveTable
      filtersApplied.tableRequested = spec.table
      filtersApplied.tableCorrected = true
    }
    const fail = (error: string): QueryDatabaseResult => ({
      ok: false,
      table: effectiveTable,
      filtersApplied,
      fromWib: null,
      toWib: null,
      totalCount: 0,
      returnedCount: 0,
      partial: false,
      error,
    })
    const tbl = isArchive && scopeGroupJid ? this.archiveTableFor(scopeGroupJid) : QUERY_DATABASE_TABLES[spec.table]
    if (!tbl) return fail(`tabel tidak diizinkan: ${String(spec.table)}`)
    if (!this.sql) return fail('database tidak tersedia')
    // Tanggal WIB -> epoch, server-side (model tidak pernah menghitung epoch).
    let fromMs: number | null = null
    let toMs: number | null = null
    if (where.dateFrom) {
      fromMs = wibDateStartMs(where.dateFrom)
      if (fromMs === null) return fail(`dateFrom tidak valid (pakai YYYY-MM-DD): ${where.dateFrom}`)
    }
    if (where.dateTo) {
      const start = wibDateStartMs(where.dateTo)
      if (start === null) return fail(`dateTo tidak valid (pakai YYYY-MM-DD): ${where.dateTo}`)
      toMs = start + 24 * 3_600_000
    }
    if (fromMs !== null && toMs !== null && toMs <= fromMs) return fail('dateTo harus setelah dateFrom')
    if (isArchive && !scopeGroupJid) return fail('arsip butuh grup — isi groupName atau tanya dari dalam grup')
    if (spec.table === 'group_members' && !scopeGroupJid) return fail('group_members butuh grup — isi groupName atau tanya dari dalam grup')
    // Pola filter pengirim: nama -> push_name ILIKE; digit -> ekor sender_jid.
    const senderFrag = where.sender?.trim() || null
    const senderDigits = senderFrag && /^\d{2,}$/.test(senderFrag) ? senderFrag : null
    const senderNamePat = senderFrag ? `%${senderFrag}%` : null
    const senderDigitsPat = senderDigits ? `%${senderDigits}` : null
    const pushPat = where.pushName?.trim() ? `%${where.pushName.trim()}%` : null
    const keyword = where.keyword?.trim() || null
    const keywordPat = keyword ? `%${keyword}%` : null

    if (isArchive) {
      const whereSql = this.sql`
        group_jid = ${scopeGroupJid}
        AND (${fromMs}::bigint IS NULL OR timestamp_ms >= ${fromMs})
        AND (${toMs}::bigint IS NULL OR timestamp_ms < ${toMs})
        AND (${senderNamePat}::text IS NULL OR push_name ILIKE ${senderNamePat} OR (${senderDigitsPat}::text IS NOT NULL AND sender_jid LIKE ${senderDigitsPat}))
        AND (${pushPat}::text IS NULL OR push_name ILIKE ${pushPat})
        AND (${keyword}::text IS NULL OR (fts_vector @@ to_tsquery('simple', ${keyword}) OR text ILIKE ${keywordPat}))
      `
      if (spec.agg === 'group_by' && spec.groupBy !== 'sender' && spec.groupBy !== 'hour' && spec.groupBy !== 'day') {
        return fail('groupBy untuk arsip hanya sender/hour/day')
      }
      const countRows = await this.sql`
        SELECT COUNT(*)::int AS total,
               MIN(timestamp_ms)::bigint AS from_ms,
               MAX(timestamp_ms)::bigint AS to_ms
        FROM ${this.sql(tbl)}
        WHERE ${whereSql}
      `
      const total = Number(countRows[0]?.total ?? 0)
      const fromWib = countRows[0]?.from_ms == null ? null : formatWibMs(Number(countRows[0].from_ms))
      const toWib = countRows[0]?.to_ms == null ? null : formatWibMs(Number(countRows[0].to_ms))
      const base = { ok: true, table: effectiveTable, filtersApplied, fromWib, toWib, totalCount: total }
      if (spec.agg === 'count') return { ...base, returnedCount: 0, partial: false }
      if (spec.agg === 'group_by') {
        const limitPlusOne = limit + 1
        if (spec.groupBy === 'sender') {
          const rows = await this.sql`
            SELECT bucket_label, bucket_count FROM (
              SELECT MAX(push_name) AS bucket_label, COUNT(*)::int AS bucket_count
              FROM ${this.sql(tbl)}
              WHERE ${whereSql}
              GROUP BY sender_jid
            ) AS g
            ORDER BY bucket_count DESC, bucket_label COLLATE "C" ASC
            LIMIT ${limitPlusOne}
          `
          const partial = rows.length > limit
          const buckets = rows.slice(0, limit).map((r) => ({ key: String(r.bucket_label ?? ''), count: Number(r.bucket_count ?? 0) }))
          return { ...base, returnedCount: buckets.length, partial, buckets }
        }
        const keyExpr = spec.groupBy === 'hour'
          ? this.sql`to_char((to_timestamp(timestamp_ms::double precision / 1000) AT TIME ZONE 'Asia/Jakarta'), 'HH24')`
          : this.sql`to_char((to_timestamp(timestamp_ms::double precision / 1000) AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD')`
        const rows = await this.sql`
          SELECT bucket_key, bucket_count FROM (
            SELECT ${keyExpr} AS bucket_key, COUNT(*)::int AS bucket_count
            FROM ${this.sql(tbl)}
            WHERE ${whereSql}
            GROUP BY bucket_key
          ) AS g
          ORDER BY bucket_count DESC, bucket_key COLLATE "C" ASC
          LIMIT ${limitPlusOne}
        `
        const partial = rows.length > limit
        const buckets = rows.slice(0, limit).map((r) => ({ key: String(r.bucket_key ?? ''), count: Number(r.bucket_count ?? 0) }))
        return { ...base, returnedCount: buckets.length, partial, buckets }
      }
      const includeText = spec.includeText === true
      const rows = spec.orderBy === 'date_asc'
        ? await this.sql`
            SELECT push_name, sender_jid, timestamp_ms, text
            FROM ${this.sql(tbl)}
            WHERE ${whereSql}
            ORDER BY timestamp_ms ASC
            LIMIT ${limit}
          `
        : spec.orderBy === 'name_asc'
          ? await this.sql`
              SELECT push_name, sender_jid, timestamp_ms, text
              FROM ${this.sql(tbl)}
              WHERE ${whereSql}
              ORDER BY push_name COLLATE "C" ASC, timestamp_ms DESC
              LIMIT ${limit}
            `
          : await this.sql`
              SELECT push_name, sender_jid, timestamp_ms, text
              FROM ${this.sql(tbl)}
              WHERE ${whereSql}
              ORDER BY timestamp_ms DESC
              LIMIT ${limit}
            `
      return {
        ...base,
        returnedCount: rows.length,
        partial: total > rows.length,
        rows: rows.map((r) => ({
          timeWib: formatWibMs(Number(r.timestamp_ms)),
          senderName: String(r.push_name),
          digits: digitsOfJid(String(r.sender_jid)),
          ...(includeText ? { text: String(r.text ?? '').slice(0, 300) } : {}),
        })),
      }
    }

    if (spec.table === 'group_members') {
      const isMember = where.isMember ?? null
      const whereSql = this.sql`
        group_jid = ${scopeGroupJid}
        AND (${pushPat}::text IS NULL OR push_name ILIKE ${pushPat})
        AND (${senderNamePat}::text IS NULL OR push_name ILIKE ${senderNamePat} OR (${senderDigitsPat}::text IS NOT NULL AND sender_jid LIKE ${senderDigitsPat}))
        AND (${isMember}::boolean IS NULL OR is_member = ${isMember})
        AND (${fromMs}::bigint IS NULL OR last_seen_ms >= ${fromMs})
        AND (${toMs}::bigint IS NULL OR last_seen_ms < ${toMs})
      `
      if (spec.agg === 'group_by') return fail('groupBy tidak berlaku untuk group_members')
      const countRows = await this.sql`
        SELECT COUNT(*)::int AS total,
               MIN(last_seen_ms)::bigint AS from_ms,
               MAX(last_seen_ms)::bigint AS to_ms
        FROM ${this.sql(tbl)}
        WHERE ${whereSql}
      `
      const total = Number(countRows[0]?.total ?? 0)
      const fromWib = countRows[0]?.from_ms == null ? null : formatWibMs(Number(countRows[0].from_ms))
      const toWib = countRows[0]?.to_ms == null ? null : formatWibMs(Number(countRows[0].to_ms))
      const base = { ok: true, table: spec.table, filtersApplied, fromWib, toWib, totalCount: total }
      if (spec.agg === 'count') return { ...base, returnedCount: 0, partial: false }
      const rows = spec.orderBy === 'name_asc'
        ? await this.sql`
            SELECT push_name, sender_jid, is_member, last_seen_ms
            FROM ${this.sql(tbl)}
            WHERE ${whereSql}
            ORDER BY push_name COLLATE "C" ASC
            LIMIT ${limit}
          `
        : await this.sql`
            SELECT push_name, sender_jid, is_member, last_seen_ms
            FROM ${this.sql(tbl)}
            WHERE ${whereSql}
            ORDER BY last_seen_ms DESC NULLS LAST
            LIMIT ${limit}
          `
      return {
        ...base,
        returnedCount: rows.length,
        partial: total > rows.length,
        rows: rows.map((r) => ({
          senderName: String(r.push_name),
          digits: digitsOfJid(String(r.sender_jid)),
          isMember: Boolean(r.is_member),
          lastSeenWib: r.last_seen_ms == null ? null : formatWibMs(Number(r.last_seen_ms)),
        })),
      }
    }

    // user_memory_slots (T5-01): slot memori bersifat privat per-user —
    // query ini HANYA mengembalikan slot milik peminta (ownerJid).
    // where.sender, bila diisi, hanya boleh merujuk diri sendiri; bila
    // merujuk orang lain, ditolak jujur tanpa membocorkan isi slot.
    // Tanpa ownerJid, cabang ini selalu gagal — pemanggil service
    // langsung tanpa identitas peminta tidak bisa membaca slot siapa pun.
    if (!ownerJid) {
      return fail('user_memory_slots hanya bisa dibaca untuk diri sendiri — identitas peminta tidak tersedia')
    }
    const senderKey = hashMemoryKey(ownerJid)
    const ownerDigits = digitsOfJid(ownerJid)
    filtersApplied.senderDigits = ownerDigits
    if (where.sender) {
      // Verifikasi where.sender merujuk diri sendiri. Di luar grup (DM)
      // tidak ada direktori member untuk memverifikasi — tolak saja.
      const inGroup = scopeGroupJid?.endsWith('@g.us') ?? false
      if (!inGroup) return fail('di luar grup, where.sender tidak bisa diverifikasi — tanya slot sendiri tanpa where.sender')
      const frag = where.sender.trim()
      const digits = /^\d{2,}$/.test(frag) ? frag : null
      const namePat = `%${frag}%`
      const digitsPat = digits ? `%${digits}` : null
      const found = await this.sql`
        SELECT sender_jid
        FROM ${this.sql('allybot_memory.group_members')}
        WHERE group_jid = ${scopeGroupJid}
          AND (push_name ILIKE ${namePat} OR (${digitsPat}::text IS NOT NULL AND sender_jid LIKE ${digitsPat}))
        LIMIT 2
      `
      if (found.length === 0) {
        return {
          ok: true,
          table: spec.table,
          filtersApplied: { ...filtersApplied, senderUnresolved: where.sender },
          fromWib: null,
          toWib: null,
          totalCount: 0,
          returnedCount: 0,
          partial: false,
          rows: [],
        }
      }
      if (found.length > 1) return fail(`pengirim "${where.sender}" cocok dengan lebih dari 1 orang — sebutkan digit/nama yang lebih spesifik`)
      if (hashMemoryKey(String(found[0]!.sender_jid)) !== senderKey) {
        return fail(`slot memori hanya bisa dibaca untuk diri sendiri — "${where.sender}" bukan kamu`)
      }
    }
    const slotKey = where.slotKey?.trim() || null
    if (spec.agg === 'group_by') return fail('groupBy tidak berlaku untuk user_memory_slots')
    const slotCountRows = await this.sql`
      SELECT COUNT(*)::int AS total
      FROM ${this.sql(tbl)}
      WHERE sender_key = ${senderKey}
        AND (${slotKey}::text IS NULL OR slot_key = ${slotKey})
    `
    const slotTotal = Number(slotCountRows[0]?.total ?? 0)
    const slotBase = { ok: true, table: spec.table, filtersApplied, fromWib: null, toWib: null, totalCount: slotTotal }
    if (spec.agg === 'count') return { ...slotBase, returnedCount: 0, partial: false }
    const slotRows = await this.sql`
      SELECT slot_key, slot_value, slot_category, source
      FROM ${this.sql(tbl)}
      WHERE sender_key = ${senderKey}
        AND (${slotKey}::text IS NULL OR slot_key = ${slotKey})
      ORDER BY slot_key ASC
      LIMIT ${limit}
    `
    return {
      ...slotBase,
      returnedCount: slotRows.length,
      partial: slotTotal > slotRows.length,
      rows: slotRows.map((r) => ({
        slotKey: String(r.slot_key),
        slotValue: String(r.slot_value ?? '').slice(0, 200),
        slotCategory: String(r.slot_category ?? ''),
        source: String(r.source ?? ''),
        digits: ownerDigits,
      })),
    }
  }

  /**
   * D1 (Fase 1): pesan arsip SATU grup dalam rentang [startMs, endMs)
   * (WIB; endMs eksklusif — ujung rentang dari parseRecapDateRange).
   * COUNT(*) terpisah + SELECT; keyword opsional (token dari
   * normalizeArchiveTokens — bila query hanya stopword, perlakukan
   * sebagai tanpa keyword), sender opsional (sender_jid persis),
   * sort 'chronological' (timestamp ASC, default mode tanggal) atau
   * 'relevance' (rank DESC bila ada keyword, timestamp DESC bila tidak).
   * Read-only; semua nilai di-parameterize oleh driver postgres.js.
   * Tabel lewat archiveTableFor(groupJid) — tier-aware, sama seperti
   * searchGroupArchive / getArchiveMessages.
   */
  async getArchiveMessagesInRange(
    groupJid: string,
    startMs: number,
    endMs: number,
    limit = 50,
    keywordTokens?: readonly string[],
    senderJid?: string,
    sort: 'chronological' | 'relevance' = 'chronological',
  ): Promise<{ total: number; rows: readonly ArchiveChatRow[] }> {
    return this.withQueryTimeout('getArchiveMessagesInRange', () => this.getArchiveMessagesInRangeImpl(groupJid, startMs, endMs, limit, keywordTokens, senderJid, sort), { total: 0, rows: [] })
  }

  private async getArchiveMessagesInRangeImpl(
    groupJid: string,
    startMs: number,
    endMs: number,
    limit = 50,
    keywordTokens?: readonly string[],
    senderJid?: string,
    sort: 'chronological' | 'relevance' = 'chronological',
  ): Promise<{ total: number; rows: readonly ArchiveChatRow[] }> {
    if (!this.sql) return { total: 0, rows: [] }
    const tbl = this.archiveTableFor(groupJid)
    const capped = Math.min(Math.max(limit, 1), 150)
    const tokens = keywordTokens ?? []
    // tsQuery dipakai lagi di SELECT varian relevance (ts_rank_cd) — bukan
    // di WHERE lagi (itu sudah di dalam `where`).
    const tsQuery = tokens.length > 0 ? tokens.join(' | ') : null
    const where = this.archiveRangeWhere(this.sql, groupJid, startMs, endMs, tokens, senderJid)
    const countRows = await this.sql`
      SELECT COUNT(*)::int AS total
      FROM ${this.sql(tbl)}
      WHERE ${where}
    `
    const total = Number(countRows[0]?.total ?? 0)
    if (total === 0) return { total: 0, rows: [] }
    const hasKeyword = tokens.length > 0
    const rows = sort === 'relevance' && hasKeyword
      ? await this.sql`
          SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms,
                 ts_rank_cd(fts_vector, to_tsquery('simple', ${tsQuery})) AS rank
          FROM ${this.sql(tbl)}
          WHERE ${where}
          ORDER BY rank DESC, timestamp_ms DESC
          LIMIT ${capped}
        `
      : sort === 'relevance'
        ? await this.sql`
            SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
            FROM ${this.sql(tbl)}
            WHERE ${where}
            ORDER BY timestamp_ms DESC
            LIMIT ${capped}
          `
        : await this.sql`
            SELECT group_jid, message_id, sender_jid, push_name, text, quoted_message_id, timestamp_ms
            FROM ${this.sql(tbl)}
            WHERE ${where}
            ORDER BY timestamp_ms ASC
            LIMIT ${capped}
          `
    return {
      total,
      rows: rows.map((r) => ({
        groupJid: String(r.group_jid),
        messageId: String(r.message_id),
        senderJid: String(r.sender_jid),
        pushName: String(r.push_name),
        text: String(r.text),
        ...(r.quoted_message_id ? { quotedMessageId: String(r.quoted_message_id) } : {}),
        timestampMs: Number(r.timestamp_ms),
      })),
    }
  }

  /**
   * D2 (Fase 2): agregasi arsip SATU grup — hitungan per bucket, TANPA teks
   * pesan. Satu query GROUP BY di tabel yang sama dengan D1, dengan WHERE
   * yang sama (archiveRangeWhere: grup + rentang tanggal + keyword +
   * sender). COUNT(*) terpisah + MIN/MAX timestamp supaya `fromMs`/`toMs`
   * menunjukkan cakupan sebenarnya (penting bila tanpa tanggal: seluruh
   * arsip grup). groupBy 'sender' mengelompokkan per sender_jid dan
   * menampilkan push_name terbaru (MAX); 'hour' bucket jam WIB 00–23;
   * 'day' bucket tanggal WIB. Bucket diurutkan count DESC lalu key ASC;
   * `truncated` true bila bucket dipotong topN. Read-only; semua nilai
   * di-parameterize.
   */
  async getArchiveAggregate(
    groupJid: string,
    opts: {
      readonly startMs?: number | null
      readonly endMs?: number | null
      readonly keywordTokens?: readonly string[]
      readonly groupBy: 'sender' | 'hour' | 'day'
      readonly topN?: number
    },
  ): Promise<{
    total: number
    fromMs: number | null
    toMs: number | null
    buckets: readonly { key: string; count: number }[]
    truncated: boolean
  }> {
    return this.withQueryTimeout('getArchiveAggregate', () => this.getArchiveAggregateImpl(groupJid, opts), { total: 0, fromMs: null, toMs: null, buckets: [], truncated: false })
  }

  private async getArchiveAggregateImpl(
    groupJid: string,
    opts: {
      readonly startMs?: number | null
      readonly endMs?: number | null
      readonly keywordTokens?: readonly string[]
      readonly groupBy: 'sender' | 'hour' | 'day'
      readonly topN?: number
    },
  ): Promise<{
    total: number
    fromMs: number | null
    toMs: number | null
    buckets: readonly { key: string; count: number }[]
    truncated: boolean
  }> {
    if (!this.sql) return { total: 0, fromMs: null, toMs: null, buckets: [], truncated: false }
    const tbl = this.archiveTableFor(groupJid)
    const topN = Math.min(Math.max(opts.topN ?? 10, 1), 20)
    const where = this.archiveRangeWhere(
      this.sql,
      groupJid,
      opts.startMs ?? null,
      opts.endMs ?? null,
      opts.keywordTokens,
    )
    const countRows = await this.sql`
      SELECT COUNT(*)::int AS total,
             MIN(timestamp_ms)::bigint AS from_ms,
             MAX(timestamp_ms)::bigint AS to_ms
      FROM ${this.sql(tbl)}
      WHERE ${where}
    `
    const total = Number(countRows[0]?.total ?? 0)
    if (total === 0) return { total: 0, fromMs: null, toMs: null, buckets: [], truncated: false }
    const fromMs = countRows[0]?.from_ms == null ? null : Number(countRows[0].from_ms)
    const toMs = countRows[0]?.to_ms == null ? null : Number(countRows[0].to_ms)
    const limitPlusOne = topN + 1
    if (opts.groupBy === 'sender') {
      const rows = await this.sql`
        SELECT bucket_label, bucket_count FROM (
          SELECT MAX(push_name) AS bucket_label, COUNT(*)::int AS bucket_count
          FROM ${this.sql(tbl)}
          WHERE ${where}
          GROUP BY sender_jid
        ) AS g
        ORDER BY bucket_count DESC, bucket_label COLLATE "C" ASC
        LIMIT ${limitPlusOne}
      `
      const truncated = rows.length > topN
      return {
        total,
        fromMs,
        toMs,
        buckets: rows.slice(0, topN).map((r) => ({ key: String(r.bucket_label), count: Number(r.bucket_count) })),
        truncated,
      }
    }
    // 'hour' / 'day': kunci bucket dihitung dari timestamp_ms di zona WIB.
    const keyExpr = opts.groupBy === 'hour'
      ? this.sql`to_char((to_timestamp(timestamp_ms::double precision / 1000) AT TIME ZONE 'Asia/Jakarta'), 'HH24')`
      : this.sql`to_char((to_timestamp(timestamp_ms::double precision / 1000) AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD')`
    const rows = await this.sql`
      SELECT bucket_key, bucket_count FROM (
        SELECT ${keyExpr} AS bucket_key, COUNT(*)::int AS bucket_count
        FROM ${this.sql(tbl)}
        WHERE ${where}
        GROUP BY bucket_key
      ) AS g
      ORDER BY bucket_count DESC, bucket_key COLLATE "C" ASC
      LIMIT ${limitPlusOne}
    `
    const truncated = rows.length > topN
    return {
      total,
      fromMs,
      toMs,
      buckets: rows.slice(0, topN).map((r) => ({
        key: opts.groupBy === 'hour' ? `${String(r.bucket_key)}:00` : String(r.bucket_key),
        count: Number(r.bucket_count),
      })),
      truncated,
    }
  }

  async logWakeCorpus(groupJid: string, senderJid: string, messageText: string, decision: string, reason: string): Promise<void> {
    return this.withQueryTimeout('logWakeCorpus', () => this.logWakeCorpusImpl(groupJid, senderJid, messageText, decision, reason), undefined)
  }

  private async logWakeCorpusImpl(groupJid: string, senderJid: string, messageText: string, decision: string, reason: string): Promise<void> {
    if (!this.sql) return
    try {
      await this.sql`
        INSERT INTO allybot_memory.wake_corpus (group_jid, sender_jid, message_text, decision, reason)
        VALUES (${groupJid}, ${hashMemoryKey(senderJid)}, ${messageText.slice(0, 500)}, ${decision}, ${reason})
      `
    } catch {
      // fail-soft passive logger
    }
  }

  async saveAutoReopenLock(lock: {
    readonly groupJid: string
    readonly reopenAtMs: number
    readonly lockedAtMs: number
    readonly sopId: string
    readonly reason: string
  }): Promise<void> {
    return this.withQueryTimeout('saveAutoReopenLock', () => this.saveAutoReopenLockImpl(lock), undefined)
  }

  private async saveAutoReopenLockImpl(lock: {
    readonly groupJid: string
    readonly reopenAtMs: number
    readonly lockedAtMs: number
    readonly sopId: string
    readonly reason: string
  }): Promise<void> {
    if (!this.sql) return
    await this.sql`
      INSERT INTO allybot_memory.moderation_auto_reopen (group_jid, reopen_at_ms, locked_at_ms, sop_id, reason)
      VALUES (${lock.groupJid}, ${lock.reopenAtMs}, ${lock.lockedAtMs}, ${lock.sopId}, ${lock.reason.slice(0, 300)})
      ON CONFLICT (group_jid) DO UPDATE SET
        reopen_at_ms = EXCLUDED.reopen_at_ms,
        locked_at_ms = EXCLUDED.locked_at_ms,
        sop_id = EXCLUDED.sop_id,
        reason = EXCLUDED.reason
    `
    await this.sql`
      INSERT INTO allybot_memory.moderation_lock_cooldown (group_jid, last_locked_at_ms)
      VALUES (${lock.groupJid}, ${lock.lockedAtMs})
      ON CONFLICT (group_jid) DO UPDATE SET
        last_locked_at_ms = GREATEST(allybot_memory.moderation_lock_cooldown.last_locked_at_ms, EXCLUDED.last_locked_at_ms)
    `
  }

  async deleteAutoReopenLock(groupJid: string): Promise<void> {
    return this.withQueryTimeout('deleteAutoReopenLock', () => this.deleteAutoReopenLockImpl(groupJid), undefined)
  }

  private async deleteAutoReopenLockImpl(groupJid: string): Promise<void> {
    if (!this.sql) return
    await this.sql`
      DELETE FROM allybot_memory.moderation_auto_reopen
      WHERE group_jid = ${groupJid}
    `
  }

  async listAutoReopenLocks(): Promise<readonly {
    readonly groupJid: string
    readonly reopenAtMs: number
    readonly lockedAtMs: number
    readonly sopId: string
    readonly reason: string
  }[]> {
    return this.withQueryTimeout('listAutoReopenLocks', () => this.listAutoReopenLocksImpl(), [])
  }

  private async listAutoReopenLocksImpl(): Promise<readonly {
    readonly groupJid: string
    readonly reopenAtMs: number
    readonly lockedAtMs: number
    readonly sopId: string
    readonly reason: string
  }[]> {
    if (!this.sql) return []
    const rows = await this.sql`
      SELECT group_jid, reopen_at_ms, locked_at_ms, sop_id, reason
      FROM allybot_memory.moderation_auto_reopen
      ORDER BY reopen_at_ms ASC
    `
    return rows.map((r) => ({
      groupJid: String(r.group_jid),
      reopenAtMs: Number(r.reopen_at_ms),
      lockedAtMs: Number(r.locked_at_ms),
      sopId: String(r.sop_id),
      reason: String(r.reason),
    }))
  }

  async getLastLockCooldownMs(groupJid: string): Promise<number | undefined> {
    return this.withQueryTimeout('getLastLockCooldownMs', () => this.getLastLockCooldownMsImpl(groupJid), undefined)
  }

  private async getLastLockCooldownMsImpl(groupJid: string): Promise<number | undefined> {
    if (!this.sql) return undefined
    const rows = await this.sql`
      SELECT last_locked_at_ms
      FROM allybot_memory.moderation_lock_cooldown
      WHERE group_jid = ${groupJid}
      LIMIT 1
    `
    if (!rows[0]) return undefined
    return Number(rows[0].last_locked_at_ms)
  }
}
