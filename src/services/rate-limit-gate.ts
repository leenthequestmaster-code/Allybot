/**
 * Rate-limit (429) helpers shared by the agent, the OpenAI-compatible
 * transport, and the chat plugin (P2.7 / P3.6).
 *
 * Observed 429 format from the routers (via Vercel AI SDK / OpenAI SDK):
 *   "[429]: Rate limit reached for gpt-6-luna in organization ... on
 *   tokens per min (TPM): Limit 180000000, Used 180000000, Requested 7134.
 *   Please try again in 3ms. ... (reset after 8s)"
 * The "(reset after Xs)" suffix is the only reliable reset signal; the
 * "try again in 3ms" hint is the SDK retry delay, not the quota reset.
 * Codex resets take ~23 minutes, JetBrains ~2-8 seconds — so a short
 * reset can be waited out, a long one must fail fast with an honest
 * message instead of burning retries.
 */

export class RateLimitError extends Error {
  readonly resetMs?: number
  constructor(message: string, resetMs?: number) {
    super(message)
    this.name = 'RateLimitError'
    this.resetMs = resetMs
  }
}

// A-H2 (Fase 3 Wave 1, rencana §9): penolakan turn baru saat limit token
// harian tercapai. Keputusan owner (Vallen 2026-12-05 ~13:38 WIB): TOLAK,
// bukan antre, bukan turun ke model murah. Gate G1 (diputuskan Chlona atas
// delegasi Vallen 2026-12-05 ~14:01 WIB): SEMUA jalur AI ikut limit ini.
// Error ini tidak pernah dikirim mentah ke user — safeFailureMessage di
// ai.ts / rekap.ts memetakannya ke DAILY_USAGE_LIMIT_MESSAGE di bawah.
export class DailyUsageLimitError extends Error {
  constructor() {
    super('DailyUsageLimit: daily AI usage limit reached')
    this.name = 'DailyUsageLimitError'
  }
}

// A-H2 §9.2 — teks penolakan final (disetujui owner di PR). Jujur, sebut
// reset 00:00 WIB, TANPA angka internal (token/model/router — "bumbu
// dapur" dilarang di output). Pesan ini dibuat lokal oleh Allybot, bukan
// oleh model — jadi tidak pernah melewati Refusal Shield / combo LLM.
export const DAILY_USAGE_LIMIT_MESSAGE =
  'Maaf, batas pemakaian harian saya sudah tercapai untuk hari ini. Silakan coba lagi besok setelah reset harian (00:00 WIB). Terima kasih atas pengertiannya.'

export type AiFailureKind = 'rate_limit' | 'timeout' | 'empty' | 'provider_down' | 'provider'

export interface ClassifiedAiError {
  readonly kind: AiFailureKind
  readonly resetMs?: number
}

const RESET_AFTER_RE = /reset after\s+(\d+(?:\.\d+)?)\s*(ms|s|m|min|minutes?)/i
const RETRY_AFTER_RE = /retry(?:\s+after)?[^0-9]*(\d+(?:\.\d+)?)\s*(ms|s|m|min|minutes?)/i
const TRY_AGAIN_MIN_RE = /try again in\s+(\d+(?:\.\d+)?)\s*(m|min|minutes?)\b/i

function unitToMs(value: number, unit: string): number {
  const u = unit.toLowerCase()
  if (u === 'ms') return value
  if (u === 'm' || u === 'min' || u.startsWith('minute')) return value * 60_000
  return value * 1_000
}

function headerResetMs(error: unknown): number | undefined {
  const headers = (error as { headers?: unknown; response?: { headers?: unknown } } | null)?.headers
    ?? (error as { response?: { headers?: unknown } } | null)?.response?.headers
  if (!headers || typeof headers !== 'object') return undefined
  const get = (key: string): string | undefined => {
    const h = headers as Record<string, unknown>
    if (typeof h[key] === 'string') return h[key] as string
    if (typeof (h as { get?: unknown }).get === 'function') {
      const v = (h as { get: (k: string) => unknown }).get(key)
      return typeof v === 'string' ? v : undefined
    }
    return undefined
  }
  const retryAfter = get('retry-after') ?? get('Retry-After')
  if (retryAfter !== undefined) {
    const secs = Number(retryAfter)
    if (Number.isFinite(secs) && secs >= 0) return secs * 1_000
  }
  return undefined
}

/** Extract the quota-reset delay (ms) from a 429 error, if present. */
export function parseRateLimitResetMs(error: unknown): number | undefined {
  const fromHeaders = headerResetMs(error)
  if (fromHeaders !== undefined) return fromHeaders
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const resetMatch = RESET_AFTER_RE.exec(message)
  if (resetMatch) return unitToMs(Number(resetMatch[1]), resetMatch[2] ?? 's')
  const minutesMatch = TRY_AGAIN_MIN_RE.exec(message)
  if (minutesMatch) return unitToMs(Number(minutesMatch[1]), minutesMatch[2] ?? 'm')
  const retryMatch = RETRY_AFTER_RE.exec(message)
  if (retryMatch) return unitToMs(Number(retryMatch[1]), retryMatch[2] ?? 's')
  return undefined
}

export function isRateLimitError(error: unknown): boolean {
  if (error instanceof RateLimitError) return true
  if (!error || typeof error !== 'object') return false
  const status = (error as { status?: unknown }).status
  if (status === 429) return true
  const name = (error as { name?: unknown }).name
  const message = error instanceof Error ? error.message : ''
  if (typeof name === 'string' && /RateLimit|APICallError|RetryError/i.test(name) && /429/.test(message)) return true
  return /\[429\]|status 429|rate limit reached/i.test(message)
}

export function classifyAiError(error: unknown): ClassifiedAiError {
  if (error instanceof RateLimitError) return { kind: 'rate_limit', resetMs: error.resetMs }
  if (isRateLimitError(error)) return { kind: 'rate_limit', resetMs: parseRateLimitResetMs(error) }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const name = error instanceof Error ? error.name : ''
  if (/EmptyProviderResponse|EmptyPrimaryModelResponse/i.test(message)) return { kind: 'empty' }
  if (/TimeoutError|AbortError|timed? ?out|ETIMEDOUT|aborted/i.test(`${name} ${message}`)) return { kind: 'timeout' }
  if (isGatewayDownError(error)) return { kind: 'provider_down' }
  return { kind: 'provider' }
}

/**
 * Kegagalan total gateway/combo (5 Des 2026): semua jalur sudah dicoba
 * dan gagal — dibedakan dari 'provider' generik supaya pesan ke user
 * bisa jujur ("semua jalur sudah dicoba") dan insiden bisa dilacak.
 * Kriteria konservatif: status HTTP 502/503/504 atau pesan gateway
 * yang dikenali. Bentuk respons xrouter saat combo gagal total masih
 * dalam diagnosis terpisah — bila ditemukan penanda lain, tambahkan
 * di sini (bukan menebak di tempat lain).
 */
export function isGatewayDownError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const rawStatus =
    (error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode
    ?? (error as { response?: { status?: unknown } } | null)?.response?.status
  if (typeof rawStatus === 'number' && (rawStatus === 502 || rawStatus === 503 || rawStatus === 504)) return true
  return /bad gateway|service unavailable|gateway timeout/i.test(message)
}

/** Bentuk error akhir untuk log (M1-a): nama + status + 200 karakter pertama pesan. Tanpa isi pesan user. */
export interface AiErrorDescription {
  readonly name: string
  readonly status?: number
  readonly messageSnippet: string
}
export function describeAiError(error: unknown): AiErrorDescription {
  const name = error instanceof Error ? error.name : typeof error === 'string' ? 'StringError' : 'UnknownError'
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const rawStatus =
    (error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode
    ?? (error as { response?: { status?: unknown } } | null)?.response?.status
  const status = typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : undefined
  return { name, ...(status !== undefined ? { status } : {}), messageSnippet: message.slice(0, 200) }
}

/** Human-friendly wait text, e.g. "8 detik", "~3 menit", "~23 menit". */
export function formatRateLimitWait(resetMs: number): string {
  if (!Number.isFinite(resetMs) || resetMs <= 0) return 'beberapa saat'
  if (resetMs < 60_000) return `${Math.max(1, Math.ceil(resetMs / 1_000))} detik`
  return `~${Math.max(1, Math.ceil(resetMs / 60_000))} menit`
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * In-process gate: while a 429 was recently observed, new turns wait
 * (bounded) instead of hammering the same exhausted quota. This is the
 * lightweight form of the "queue requests while quota is exhausted"
 * idea — a persisted job queue is intentionally NOT built here.
 */
let limitedUntilMs = 0

export function noteRateLimit(resetMs: number): void {
  if (!Number.isFinite(resetMs) || resetMs <= 0) return
  limitedUntilMs = Math.max(limitedUntilMs, Date.now() + resetMs)
}

export function rateLimitWaitMs(now: number = Date.now()): number {
  return Math.max(0, limitedUntilMs - now)
}

/** Wait for the gate to clear, up to `maxWaitMs`. Returns ms actually waited. */
export async function waitForRateLimitGate(maxWaitMs = 30_000): Promise<number> {
  const wait = Math.min(rateLimitWaitMs(), maxWaitMs)
  if (wait > 0) await sleep(wait)
  return wait
}
