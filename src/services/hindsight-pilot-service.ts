// Pilot Hindsight — mode bayangan (rencana pilot §4.1, §4.4).
//
// Wrapper kecil di atas `@vectorize-io/hindsight-client`. SATU-SATUNYA tempat
// yang boleh memanggil klien Hindsight.
//
// Prinsip:
// - Fail-soft total: setiap metode TIDAK PERNAH throw ke pemanggil. Semua
//   error ditangkap, dilog, dan diubah menjadi no-op / null.
// - Flag dibaca PER PANGGILAN dari `data/config.json` (`hindsightPilot`):
//   rollback = ubah `enabled` jadi false, tanpa restart bot.
// - Guard scope fail-closed: hanya grup test `120363413579664631@g.us` dan
//   bank `ops-testing-bot-jir` yang pernah dipakai. Scope lain -> no-op.
// - Anggaran: sebelum setiap retain, cek token input pilot hari ini dari metrik
//   Prometheus Hindsight (sumber utama §4.4 — `usage` respons retain TIDAK
//   mencakup konsolidasi otomatis pasca-retain, temuan G5 probe). Dihitung dari
//   scope retain/reflect saja (konsolidasi internal tidak dihitung, P0-3);
//   baseline dari snapshot tengah malam 00:00 WIB (bukan cek pertama).
//   Bila >= budget harian -> retain dilewati + log peringatan sekali/hari.
//   Tanpa baseline yang valid -> retain dilewati (fail-closed).
// - Recall bayangan TIDAK PERNAH masuk prompt; hasilnya hanya dicatat ke
//   `recall-compare.jsonl` untuk perbandingan offline (§4.3).
//
// TIDAK ADA secret di file ini. Tenant API key dibaca dari env
// `HINDSIGHT_TENANT_API_KEY` atau `/opt/hindsight-pilot/.env` (chmod 600,
// milik VPS) dan TIDAK PERNAH dicetak/dilog.

import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { HindsightClient } from '@vectorize-io/hindsight-client'
import type { RecallResult } from '@vectorize-io/hindsight-client'

export const HINDSIGHT_PILOT_BANK_ID = 'ops-testing-bot-jir'
export const HINDSIGHT_PILOT_SCOPE_JID = '120363413579664631@g.us'
export const HINDSIGHT_PILOT_BASE_URL = 'http://127.0.0.1:8888'
export const HINDSIGHT_PILOT_METRICS_URL = 'http://127.0.0.1:8888/metrics'
export const HINDSIGHT_PILOT_DIR = '/opt/hindsight-pilot'
export const HINDSIGHT_PILOT_RECALL_TIMEOUT_MS = 5_000
export const HINDSIGHT_PILOT_DEFAULT_DAILY_BUDGET = 500_000

const CONFIG_PATH = resolve(process.cwd(), 'data/config.json')
const TENANT_ENV_PATH = resolve(HINDSIGHT_PILOT_DIR, '.env')
const USAGE_FILE = resolve(HINDSIGHT_PILOT_DIR, 'usage.jsonl')
const BASELINE_FILE = resolve(HINDSIGHT_PILOT_DIR, 'pilot-day-baseline.json')
const RECALL_COMPARE_FILE = resolve(HINDSIGHT_PILOT_DIR, 'recall-compare.jsonl')

export interface HindsightPilotConfig {
  readonly enabled: boolean
  readonly bankId: string
  readonly scopeJid: string
  readonly dailyInputTokenBudget: number
}

export interface HindsightPilotRetainMeta {
  readonly scopeJid: string
  readonly scopeType: 'group' | 'dm'
  readonly timestamp: Date | number
  readonly scopeKey?: string
}

export interface HindsightPilotRecallCompareEntry {
  readonly scopeJid: string
  readonly query: string
  readonly ftsResults: readonly { readonly id: string; readonly summary: string }[]
  readonly ftsLatencyMs: number
  readonly hindsightResults: readonly RecallResult[] | null
  readonly hindsightLatencyMs: number
}

const DEFAULT_CONFIG: HindsightPilotConfig = {
  enabled: false,
  bankId: HINDSIGHT_PILOT_BANK_ID,
  scopeJid: HINDSIGHT_PILOT_SCOPE_JID,
  dailyInputTokenBudget: HINDSIGHT_PILOT_DEFAULT_DAILY_BUDGET,
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000

function wibDateString(now = Date.now()): string {
  return new Date(now + WIB_OFFSET_MS).toISOString().slice(0, 10)
}

function logWarn(message: string, extra?: Record<string, unknown>): void {
  // Wrapper pilot tidak membawa logger pino sendiri (dipanggil dari service
  // lain); console.warn sudah dipakai service lain untuk peringatan sejenis.
  if (extra) console.warn(`[hindsight-pilot] ${message}`, extra)
  else console.warn(`[hindsight-pilot] ${message}`)
}

/** Baca flag pilot PER PANGGILAN dari data/config.json (tanpa cache). */
export function readHindsightPilotConfig(): HindsightPilotConfig {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Record<string, unknown>
    const pilot = raw['hindsightPilot']
    if (typeof pilot !== 'object' || pilot === null) return DEFAULT_CONFIG
    const o = pilot as Record<string, unknown>
    return {
      enabled: o['enabled'] === true,
      bankId:
        typeof o['bankId'] === 'string' && o['bankId'].length > 0
          ? o['bankId']
          : DEFAULT_CONFIG.bankId,
      scopeJid:
        typeof o['scopeJid'] === 'string' && o['scopeJid'].length > 0
          ? o['scopeJid']
          : DEFAULT_CONFIG.scopeJid,
      dailyInputTokenBudget:
        typeof o['dailyInputTokenBudget'] === 'number' && o['dailyInputTokenBudget'] > 0
          ? o['dailyInputTokenBudget']
          : DEFAULT_CONFIG.dailyInputTokenBudget,
    }
  } catch {
    return DEFAULT_CONFIG
  }
}

function loadTenantApiKey(): string | null {
  const fromEnv = process.env.HINDSIGHT_TENANT_API_KEY?.trim()
  if (fromEnv) return fromEnv
  try {
    const env = readFileSync(TENANT_ENV_PATH, 'utf8')
    const key = env.match(/^HINDSIGHT_TENANT_API_KEY=(.+)$/m)?.[1]?.trim()
    return key ? key : null
  } catch {
    return null
  }
}

/** Scope input yang BUKAN belanja pilot langsung: konsolidasi otomatis
 * pasca-retain di dalam container Hindsight (tidak bisa dibatasi pilot).
 * Semua scope lain dihitung sebagai belanja pilot (default-include). */
export const HINDSIGHT_INTERNAL_INPUT_SCOPES: readonly string[] = ['consolidation', 'consolidation_dedup']

/** Pola angka Prometheus: bulat, desimal, dan notasi ilmiah (P0-3 — regex
 * lama ([\d.]+) membaca 1.039155e+06 sebagai 1,04). */
const PROM_NUMBER_PATTERN = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?'

export interface HindsightMetricsByScope {
  readonly pilotInput: number
  readonly totalInput: number
  readonly inputByScope: Readonly<Record<string, number>>
}

/** Parse teks /metrics Prometheus menjadi total + rincian per scope (pure, untuk tes). */
export function parseHindsightMetricsText(text: string): HindsightMetricsByScope {
  const re = new RegExp(
    `^hindsight_llm_tokens_input_tokens_total\\{([^}]*)\\}\\s+(${PROM_NUMBER_PATTERN})`,
  )
  const byScope: Record<string, number> = {}
  let total = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || !line.trim()) continue
    const m = line.match(re)
    if (!m) continue
    const v = Number(m[2])
    if (!Number.isFinite(v)) continue
    const scope = (m[1].match(/scope="([^"]*)"/) ?? [])[1] ?? '(unknown)'
    total += v
    byScope[scope] = (byScope[scope] ?? 0) + v
  }
  const pilot = Object.entries(byScope).reduce(
    (sum, [scope, v]) => (HINDSIGHT_INTERNAL_INPUT_SCOPES.includes(scope) ? sum : sum + v),
    0,
  )
  return { pilotInput: pilot, totalInput: total, inputByScope: byScope }
}

export type HindsightDayBaseline =
  | { readonly mode: 'pilot'; readonly pilotToday: number; readonly totalToday: number; readonly reset: boolean }
  | { readonly mode: 'total-legacy'; readonly pilotToday: null; readonly totalToday: number; readonly reset: boolean }
  | { readonly mode: 'none'; readonly pilotToday: null; readonly totalToday: null; readonly reset: false }

/**
 * Tentukan baseline hari ini dari isi pilot-day-baseline.json (pure, untuk tes).
 * - v2 {date, pilotInputBaseline, totalInputBaseline}: gate per belanja pilot.
 * - legacy {date, inputTokensBaseline}: gate per total container (interim, konservatif).
 * - Selain itu: tidak ada baseline yang bisa dipakai -> mode 'none' (fail-closed).
 * Pembaca TIDAK PERNAH menulis file baseline; hanya snapshot tengah malam
 * (snapshot-midnight-baseline.mjs, cron 00:00 WIB) yang menulisnya (P0-3).
 */
export function resolveHindsightDayBaseline(
  saved: unknown,
  today: string,
  pilotNow: number,
  totalNow: number,
): HindsightDayBaseline {
  const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0
  if (saved !== null && typeof saved === 'object') {
    const o = saved as Record<string, unknown>
    if (
      o['date'] === today &&
      isNum(o['pilotInputBaseline']) &&
      isNum(o['totalInputBaseline']) &&
      (o['pilotInputBaseline'] as number) <= (o['totalInputBaseline'] as number)
    ) {
      const reset =
        pilotNow < (o['pilotInputBaseline'] as number) || totalNow < (o['totalInputBaseline'] as number)
      return {
        mode: 'pilot',
        pilotToday: Math.max(0, Math.floor(pilotNow - (o['pilotInputBaseline'] as number))),
        totalToday: Math.max(0, Math.floor(totalNow - (o['totalInputBaseline'] as number))),
        reset,
      }
    }
    if (o['date'] === today && isNum(o['inputTokensBaseline'])) {
      const reset = totalNow < (o['inputTokensBaseline'] as number)
      return {
        mode: 'total-legacy',
        pilotToday: null,
        totalToday: Math.max(0, Math.floor(totalNow - (o['inputTokensBaseline'] as number))),
        reset,
      }
    }
  }
  return { mode: 'none', pilotToday: null, totalToday: null, reset: false }
}

/** Total + rincian per scope token input LLM Hindsight sejak container start. */
async function fetchMetricsByScope(): Promise<HindsightMetricsByScope | null> {
  try {
    const res = await fetch(HINDSIGHT_PILOT_METRICS_URL, { signal: AbortSignal.timeout(3_000) })
    if (!res.ok) return null
    const text = await res.text()
    const parsed = parseHindsightMetricsText(text)
    return Object.keys(parsed.inputByScope).length > 0 ? parsed : null
  } catch {
    return null
  }
}

export class HindsightPilotService {
  // Peringatan yang hanya boleh muncul sekali per hari (WIB), per kunci.
  private readonly warnedOnce = new Map<string, string>()

  private warnOnce(key: string, message: string, extra?: Record<string, unknown>): void {
    const today = wibDateString()
    if (this.warnedOnce.get(key) === today) return
    if (this.warnedOnce.size > 100) this.warnedOnce.clear()
    this.warnedOnce.set(key, today)
    logWarn(message, extra)
  }

  private makeClient(): HindsightClient | null {
    try {
      const apiKey = loadTenantApiKey()
      if (!apiKey) {
        this.warnOnce(
          'no-tenant-key',
          'tenant API key tidak ditemukan (env HINDSIGHT_TENANT_API_KEY / /opt/hindsight-pilot/.env); pilot nonaktif',
        )
        return null
      }
      return new HindsightClient({ baseUrl: HINDSIGHT_PILOT_BASE_URL, apiKey })
    } catch (err) {
      this.warnOnce('client-init', 'gagal membuat HindsightClient', {
        err: err instanceof Error ? err.message : 'UnknownError',
      })
      return null
    }
  }

  /**
   * Guard fail-closed: pilot hanya jalan bila flag aktif DAN bank/scope di
   * config persis nilai pilot. Config yang menyimpang -> nonaktif + peringatan.
   */
  private guard(): HindsightPilotConfig | null {
    const cfg = readHindsightPilotConfig()
    if (!cfg.enabled) return null
    if (cfg.bankId !== HINDSIGHT_PILOT_BANK_ID || cfg.scopeJid !== HINDSIGHT_PILOT_SCOPE_JID) {
      this.warnOnce('config-scope', 'konfigurasi pilot di luar scope yang diizinkan; pilot nonaktif', {
        bankId: cfg.bankId,
        scopeJid: cfg.scopeJid,
      })
      return null
    }
    return cfg
  }

  /**
   * Token input pilot hari ini (WIB), dari metrik Prometheus (§4.4, P0-3).
   * - Baseline v2 (snapshot tengah malam): belanja pilot langsung (semua scope
   *   kecuali konsolidasi internal Hindsight).
   * - Baseline legacy: total container (interim, konservatif).
   * - Tanpa baseline yang bisa dipakai: null (fail-closed; retain dilewati).
   * Pembaca TIDAK PERNAH menulis file baseline; hanya snapshot tengah malam
   * yang menulisnya. Counter reset (container restart) -> hitungan hari ini 0.
   */
  async getTodayInputTokens(): Promise<number | null> {
    try {
      const metrics = await fetchMetricsByScope()
      if (metrics === null) return null
      const today = wibDateString()
      let saved: unknown = null
      try {
        if (existsSync(BASELINE_FILE)) saved = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as unknown
      } catch {
        saved = null
      }
      const r = resolveHindsightDayBaseline(saved, today, metrics.pilotInput, metrics.totalInput)
      if (r.mode === 'none') {
        this.warnOnce(
          'baseline-missing',
          'baseline anggaran Hindsight hari ini tidak ada / tidak valid (butuh snapshot tengah malam); retain dilewati (fail-closed)',
          { today },
        )
        return null
      }
      if (r.reset) {
        this.warnOnce(
          'metrics-reset',
          'counter Prometheus Hindsight lebih kecil dari baseline (kemungkinan container restart); hitungan hari ini dimulai dari 0',
          { today },
        )
      }
      if (r.mode === 'total-legacy') {
        this.warnOnce(
          'baseline-legacy',
          'baseline anggaran masih format lama (total container); gate memakai total sampai snapshot tengah malam pertama',
          { today, totalToday: r.totalToday },
        )
        return r.totalToday
      }
      return r.pilotToday
    } catch {
      return null
    }
  }

  /**
   * Retain satu ringkasan konsolidasi ke bank pilot (§4.2).
   * Fire-and-forget dari sisi pemanggil; TIDAK PERNAH throw.
   */
  async retainFromConsolidation(summary: string, meta: HindsightPilotRetainMeta): Promise<void> {
    try {
      const cfg = this.guard()
      if (!cfg) return
      if (meta.scopeJid !== HINDSIGHT_PILOT_SCOPE_JID) {
        this.warnOnce(`scope:${meta.scopeJid}`, 'retain pilot dilewati: scope di luar grup test', {
          scopeType: meta.scopeType,
        })
        return
      }
      if (!summary.trim()) return
      const today = await this.getTodayInputTokens()
      if (today === null) {
        this.warnOnce(
          'metrics-unavailable',
          'metrik Prometheus Hindsight tidak terbaca; retain dilewati (fail-closed anggaran)',
        )
        return
      }
      if (today >= cfg.dailyInputTokenBudget) {
        this.warnOnce('budget', 'anggaran token pilot hari ini tercapai; retain dilewati', {
          todayInputTokens: today,
          dailyInputTokenBudget: cfg.dailyInputTokenBudget,
        })
        return
      }
      const client = this.makeClient()
      if (!client) return
      const res = await client.retain(cfg.bankId, summary, {
        context: 'sleep-consolidation',
        timestamp: meta.timestamp instanceof Date ? meta.timestamp : new Date(meta.timestamp),
        metadata: {
          source: 'sleep-consolidation',
          scope: meta.scopeType,
          ...(meta.scopeKey ? { scope_key: meta.scopeKey } : {}),
        },
        tags: ['pilot-shadow'],
        signal: AbortSignal.timeout(120_000),
      })
      try {
        appendFileSync(
          USAGE_FILE,
          JSON.stringify({
            ts: new Date().toISOString(),
            op: 'retain',
            source: 'sleep-consolidation',
            input_tokens: res?.usage?.input_tokens ?? null,
            output_tokens: res?.usage?.output_tokens ?? null,
            success: res?.success ?? null,
          }) + '\n',
        )
      } catch {
        // Log pemakaian gagal ditulis: bukan alasan menggagalkan retain.
      }
    } catch (err) {
      // Fail-soft total: pass konsolidasi TIDAK BOLEH gagal karena pilot.
      logWarn('retain pilot gagal (diabaikan)', { err: err instanceof Error ? err.message : 'UnknownError' })
    }
  }

  /**
   * Recall bayangan (§4.3): hasil TIDAK masuk prompt, hanya untuk
   * perbandingan offline. Timeout 5 detik; timeout/error -> null.
   * Scope lain -> null diam-diam (metode ini dipanggil tiap turn, jadi
   * peringatan di sini akan membanjiri log).
   */
  async recallShadow(query: string, scopeJid: string): Promise<readonly RecallResult[] | null> {
    try {
      const cfg = this.guard()
      if (!cfg) return null
      if (scopeJid !== HINDSIGHT_PILOT_SCOPE_JID) return null
      if (!query.trim()) return null
      const client = this.makeClient()
      if (!client) return null
      const res = await client.recall(cfg.bankId, query, {
        budget: 'mid',
        maxTokens: 4096,
        signal: AbortSignal.timeout(HINDSIGHT_PILOT_RECALL_TIMEOUT_MS),
      })
      return res?.results ?? []
    } catch {
      return null
    }
  }

  /**
   * Reflect satu pertanyaan (§4.5). Dipakai skrip reflect malam mandiri;
   * TIDAK ADA output reflect yang dikirim ke grup/turn.
   */
  async reflectNightly(
    question: string,
    scopeJid: string = HINDSIGHT_PILOT_SCOPE_JID,
  ): Promise<string | null> {
    try {
      const cfg = this.guard()
      if (!cfg) return null
      if (scopeJid !== HINDSIGHT_PILOT_SCOPE_JID) return null
      if (!question.trim()) return null
      const client = this.makeClient()
      if (!client) return null
      const res = await client.reflect(cfg.bankId, question, {
        budget: 'mid',
        signal: AbortSignal.timeout(120_000),
      })
      return res?.text?.trim() ? res.text : null
    } catch (err) {
      logWarn('reflect pilot gagal (diabaikan)', { err: err instanceof Error ? err.message : 'UnknownError' })
      return null
    }
  }

  /**
   * Satu baris perbandingan recall ke recall-compare.jsonl (§4.3).
   * No-op bila pilot nonaktif atau scope bukan grup test; TIDAK PERNAH throw.
   */
  logRecallCompare(entry: HindsightPilotRecallCompareEntry): void {
    try {
      const cfg = readHindsightPilotConfig()
      if (!cfg.enabled) return
      if (entry.scopeJid !== HINDSIGHT_PILOT_SCOPE_JID) return
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        scopeJid: entry.scopeJid,
        query: entry.query.slice(0, 500),
        fts: entry.ftsResults.map((r) => ({ id: r.id, summary: r.summary.slice(0, 300) })),
        ftsLatencyMs: entry.ftsLatencyMs,
        hindsight:
          entry.hindsightResults === null
            ? null
            : entry.hindsightResults.map((r) => ({ id: r.id, text: r.text.slice(0, 300), type: r.type ?? null })),
        hindsightLatencyMs: entry.hindsightLatencyMs,
      })
      appendFileSync(RECALL_COMPARE_FILE, line + '\n')
    } catch {
      // Log perbandingan gagal ditulis: turn tetap jalan, tidak ada yang dilempar.
    }
  }
}

export const hindsightPilot = new HindsightPilotService()
