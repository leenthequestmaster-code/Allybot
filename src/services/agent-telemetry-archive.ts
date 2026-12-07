/**
 * Fase 2 token diet — arsip telemetri turn di luar journal (desain
 * `allybot-fase2-router-design-2026-12-07.md` §8).
 *
 * Journal berotasi (~2,5 hari) dan menghapus turn lama — review 72 jam
 * kehilangan 84 turn + seluruh 4 Des. Arsip ini append-only satu file
 * JSONL per hari WIB (`data/telemetry/agent-turns-YYYY-MM-DD.jsonl`),
 * tahan restart, tanpa auto-prune di v1 (pembersihan manual/cron
 * menyusul — tindak lanjut, bukan bagian PR ini).
 *
 * Sifat: append async best-effort. TIDAK PERNAH di-await di jalur turn;
 * tulis gagal → warn sekali ke logger, JANGAN gagalkan turn.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface AgentTurnTelemetryArchiveRecord {
  readonly at: string
  readonly requestedModel: string
  /** Model yang benar-benar melayani (bila tersedia dari hasil streamText). */
  readonly servingModel: string
  readonly steps: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly stepInputTokens?: readonly number[]
  readonly toolsCalled: readonly string[]
  readonly toolUsage: readonly {
    readonly tool: string
    readonly calls: number
    readonly ok: number
    readonly failed: number
    readonly resultChars: number
  }[]
  readonly toolResultChars: number
  readonly attempts?: number
  readonly attemptTokens?: number
  readonly contextPolicy: string
  /** Profil router turn ini (§3.3) + daftar tool aktif. */
  readonly profile: string
  readonly activeTools?: readonly string[]
  /** Nama trigger yang cocok (§4) — tambahan baru. */
  readonly triggerHits: readonly string[]
  /** Tool yang dibuka lewat `enable_extra_tools` (§5) — tambahan baru. */
  readonly extraToolsEnabled: readonly string[]
}

export interface AppendTurnTelemetryOptions {
  /** Direktori arsip. Default: `<cwd>/data/telemetry`. */
  readonly baseDir?: string
  /** Logger opsional — hanya untuk warn sekali bila tulis gagal. */
  readonly logger?: { warn: (obj: unknown, msg: string) => void }
}

/** Tanggal WIB `YYYY-MM-DD` untuk nama file harian. */
export function wibDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function agentTelemetryArchivePath(date: Date = new Date(), baseDir?: string): string {
  const dir = baseDir ?? join(process.cwd(), 'data', 'telemetry')
  return join(dir, `agent-turns-${wibDateString(date)}.jsonl`)
}

/**
 * Append satu baris JSON per turn. Best-effort: mengembalikan `true`
 * bila tertulis, `false` bila gagal (tidak pernah melempar).
 */
export async function appendTurnTelemetry(
  record: AgentTurnTelemetryArchiveRecord,
  options: AppendTurnTelemetryOptions = {},
): Promise<boolean> {
  const path = agentTelemetryArchivePath(new Date(record.at), options.baseDir)
  try {
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${JSON.stringify(record)}\n`, 'utf8')
    return true
  } catch (err) {
    try {
      options.logger?.warn(
        { err, path },
        'Agent turn telemetry archive write failed; turn continues',
      )
    } catch {
      // Logger sendiri gagal — tetap jangan gagalkan turn.
    }
    return false
  }
}
