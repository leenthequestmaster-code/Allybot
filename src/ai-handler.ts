import OpenAI from 'openai'
import { buildNowWibHeader, buildPersonaSystemPrompt, CHLONA_CANONICAL_SAFETY_BLOCK, CHLONA_PERSONA_DIET } from './services/ai-persona-engine.js'
import { classifyAiError, DailyUsageLimitError, formatRateLimitWait, isRateLimitError, noteRateLimit, parseRateLimitResetMs, sleep, waitForRateLimitGate } from './services/rate-limit-gate.js'

/**
 * Generic OpenAI-compatible AI provider.
 *
 * Everything is env-driven so the bot can talk to any provider that speaks
 * the Chat Completions API (OpenAI, xAI, Gemini via OpenAI-compat endpoint,
 * OpenRouter, a self-hosted gateway, ...):
 *   AI_ENABLED=true
 *   AI_BASE_URL=https://api.example.com/v1
 *   AI_API_KEY=sk-...
 *   AI_MODEL=primary-model-id
 *   AI_FALLBACK_MODEL=optional-model-id   (needs AI_FALLBACK_ENABLED=true)
 */
export const AI_BASE_URL = 'https://api.openai.com/v1'
export const PRIMARY_MODEL = 'gemini-3.5-flash-lite'
export const FALLBACK_MODEL = 'gemini-3.8-flash'
export const MAX_AI_INPUT_LENGTH = 8_000
export const MAX_AI_OUTPUT_LENGTH = 6_000
export const MAX_AI_CONTEXT_TOKENS = 800_000
export const DEFAULT_MAX_OUTPUT_TOKENS = 2_500
export const AI_REQUEST_TIMEOUT_MS = 25_000

// Fase 1 token diet: system prompt default = persona padat P1 + blok
// kanonik anti-bocor (paling akhir). Profil terstruktur
// DEFAULT_ALLY_PERSONA dipertahankan di ai-persona-engine untuk
// kompatibilitas, tetapi tidak lagi dipakai sebagai system prompt.
export const AI_SYSTEM_PROMPT = `${CHLONA_PERSONA_DIET}\n${CHLONA_CANONICAL_SAFETY_BLOCK}`

type AiAttempt = 'primary' | 'fallback'

export interface AiConversationMessage {
  readonly role: 'user' | 'assistant'
  readonly content: string
}

export interface AiCallOptions {
  readonly history?: readonly AiConversationMessage[]
  readonly systemPrompt?: string
}

export type CompletionRequest = {
  readonly model: string
  readonly userMessage: string
  readonly history?: readonly AiConversationMessage[]
  readonly systemPrompt?: string
}

type CompletionResponse = {
  readonly content?: string | null
  // G1: pemakaian token nyata dari respons provider (bila ada) — dipakai
  // pemanggil untuk mencatat ke akuntansi harian yang sama (A-H2).
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number }
}

export type AiTransport = (request: CompletionRequest) => Promise<CompletionResponse>

export interface AiLogger {
  warn(metadata: Record<string, unknown>, message: string): void
}

export interface AiHandlerOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly primaryModel?: string
  readonly fallbackModel?: string
  readonly transport?: AiTransport
  readonly logger?: AiLogger
  readonly fallbackEnabled?: boolean
  readonly systemPrompt?: string
  readonly maxInputLength?: number
  readonly preserveNewlines?: boolean
  // A-H2/G1: dipanggil sebelum tiap pemanggilan model; lempar
  // DailyUsageLimitError bila limit harian tercapai (ditolak, bukan antre).
  readonly checkDailyUsageLimit?: () => void
  // G1: dipanggil dengan pemakaian token nyata tiap respons provider yang
  // berhasil, supaya jalur non-agent ikut dihitung dalam limit harian.
  readonly onUsage?: (inputTokens: number, outputTokens: number) => void
}

export type AiErrorCode = 'missing_api_key' | 'invalid_input' | 'provider_unavailable' | 'rate_limited' | 'timeout' | 'empty_response'

export class AiHandlerError extends Error {
  constructor(readonly code: AiErrorCode, message: string) {
    super(message)
    this.name = 'AiHandlerError'
  }
}

function toHonestAiError(error: unknown, otherError?: unknown): AiHandlerError {
  const classified = classifyAiError(error)
  if (classified.kind === 'rate_limit') {
    return new AiHandlerError('rate_limited', 'Kuota AI lagi habis, coba lagi ' + formatRateLimitWait(classified.resetMs ?? 60_000) + ' ya~')
  }
  if (classified.kind === 'timeout') {
    return new AiHandlerError('timeout', 'Koneksi AI timeout nih, coba tanya lagi sebentar ya~')
  }
  if (classified.kind === 'empty') {
    return new AiHandlerError('empty_response', 'AI mengembalikan jawaban kosong, coba tanya lagi ya~')
  }
  if (classified.kind === 'provider_down') {
    return new AiHandlerError('provider_unavailable', 'AI lagi tidak bisa dijangkau sama sekali — semua jalur sudah dicoba dan gagal. Coba lagi beberapa menit ya~')
  }
  if (otherError !== undefined && classifyAiError(otherError).kind !== 'provider') {
    return toHonestAiError(otherError)
  }
  return new AiHandlerError('provider_unavailable', 'AI provider tidak tersedia.')
}

function normalizeInput(message: string, preserveNewlines = false): string {
  if (preserveNewlines) {
    return message.replace(/[^\S\r\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  }
  return message.replace(/\s+/g, ' ').trim()
}

function boundedOutput(content: string): string {
  const normalized = content.trim()
  if (normalized.length <= MAX_AI_OUTPUT_LENGTH) return normalized
  return `${normalized.slice(0, MAX_AI_OUTPUT_LENGTH - 1)}…`
}

function safeErrorName(error: unknown): string {
  return error instanceof Error && error.name ? error.name : 'UnknownError'
}

function safeErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('status' in error)) return undefined
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined
}

export function createOpenAiCompatibleTransport(options: { apiKey: string; baseUrl?: string; systemPrompt?: string }): AiTransport {
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseUrl ?? process.env.AI_BASE_URL ?? AI_BASE_URL,
    timeout: AI_REQUEST_TIMEOUT_MS,
    maxRetries: 0,
  })

  const configuredSystemPrompt = options.systemPrompt

  return async ({ model, userMessage, history, systemPrompt: callSystemPrompt }) => {
    const activeSystemPrompt = callSystemPrompt ?? configuredSystemPrompt ?? buildPersonaSystemPrompt()
    // Fase 1 diet (T3): timestamp live tidak lagi di system prompt —
    // suntik sebagai header [NOW_WIB] di pesan user terakhir (freeze
    // per panggilan: string yang sama dipakai ulang bila 429 dicoba
    // ulang di callOnce). Header TIDAK ditulis ke history DB.
    const nowWibHeader = buildNowWibHeader()
    const userMessageWithNow = `${nowWibHeader}\n${userMessage}`
    const historyLength = (history ?? []).reduce((sum, item) => sum + item.content.length, 0)
    const estimatedContextTokens = Math.ceil((userMessage.length + activeSystemPrompt.length + historyLength) / 3.5)
    if (estimatedContextTokens > MAX_AI_CONTEXT_TOKENS) {
      throw new AiHandlerError('invalid_input', `Konteks input melebihi batas maksimal ${MAX_AI_CONTEXT_TOKENS.toLocaleString()} token.`)
    }
    const maxTokens = Math.min(Number(process.env.AI_MAX_OUTPUT_TOKENS) || DEFAULT_MAX_OUTPUT_TOKENS, 16_000)
    const historyMessages = (history ?? []).map((entry) => ({
      role: entry.role,
      content: entry.content,
    }))
    await waitForRateLimitGate()
    const callOnce = () =>
      client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: activeSystemPrompt },
          ...historyMessages,
          { role: 'user', content: userMessageWithNow },
        ],
        max_tokens: maxTokens,
        stream: false,
      })
    let response: Awaited<ReturnType<typeof callOnce>>
    try {
      response = await callOnce()
    } catch (error) {
      // P2.7: 429 dengan reset singkat ditunggu sekali lalu dicoba ulang;
      // reset lama langsung dilempar supaya pemanggil bisa menjawab jujur.
      if (isRateLimitError(error)) {
        const resetMs = parseRateLimitResetMs(error)
        if (resetMs !== undefined) noteRateLimit(resetMs)
        if (resetMs !== undefined && resetMs <= 30_000) {
          await sleep(resetMs + 250)
          response = await callOnce()
        } else {
          throw error
        }
      } else {
        throw error
      }
    }
    return {
      content: response.choices[0]?.message?.content,
      ...(response.usage
        ? { usage: { inputTokens: response.usage.prompt_tokens ?? 0, outputTokens: response.usage.completion_tokens ?? 0 } }
        : {}),
    }
  }
}

export function createAiHandler(options: AiHandlerOptions = {}): (message: string, callOptions?: AiCallOptions) => Promise<string> {
  const configuredKey = options.apiKey ?? process.env.AI_API_KEY
  const apiKey = configuredKey?.trim()
  const primaryModel = options.primaryModel ?? process.env.AI_MODEL ?? PRIMARY_MODEL
  const configuredFallback = options.fallbackModel ?? process.env.AI_FALLBACK_MODEL
  const fallbackModel = configuredFallback?.trim() || primaryModel
  const transport = options.transport
    ?? (apiKey ? createOpenAiCompatibleTransport({ apiKey, baseUrl: options.baseUrl, systemPrompt: options.systemPrompt }) : undefined)
  const fallbackKey = (process.env.AI_FALLBACK_API_KEY ?? '').trim() || apiKey
  const fallbackBaseUrl = (process.env.AI_FALLBACK_BASE_URL ?? '').trim() || options.baseUrl
  const fallbackTransport = options.transport
    ?? (fallbackKey && (fallbackBaseUrl !== options.baseUrl || fallbackKey !== apiKey)
      ? createOpenAiCompatibleTransport({ apiKey: fallbackKey, baseUrl: fallbackBaseUrl, systemPrompt: options.systemPrompt })
      : transport)
  const fallbackEnabled = options.fallbackEnabled ?? false
  const maxInputLength = options.maxInputLength ?? MAX_AI_INPUT_LENGTH
  const preserveNewlines = options.preserveNewlines ?? false

  return async (message: string, callOptions?: AiCallOptions): Promise<string> => {
    const input = normalizeInput(message, preserveNewlines)
    if (!input) throw new AiHandlerError('invalid_input', 'Pesan AI kosong.')
    if (input.length > maxInputLength) {
      throw new AiHandlerError('invalid_input', `Pesan AI terlalu panjang. Batasnya ${maxInputLength} karakter.`)
    }
    if (!transport) throw new AiHandlerError('missing_api_key', 'AI provider belum dikonfigurasi.')

    // A-H2/G1: gate limit harian sebelum membakar token apa pun. Error
    // ini dilempar apa adanya (tidak dikonversi ke AiHandlerError) supaya
    // pemanggil bisa memetakan ke pesan penolakan §9.2.
    options.checkDailyUsageLimit?.()

    const extraPayload: Partial<CompletionRequest> = {
      ...(callOptions?.history && callOptions.history.length > 0 ? { history: callOptions.history } : {}),
      ...(callOptions?.systemPrompt ? { systemPrompt: callOptions.systemPrompt } : {}),
    }

    let primaryError: unknown
    try {
      const primaryRes = await transport({ model: primaryModel, userMessage: input, ...extraPayload })
      if (primaryRes.usage) options.onUsage?.(primaryRes.usage.inputTokens, primaryRes.usage.outputTokens)
      const primary = boundedOutput(primaryRes.content ?? '')
      if (primary) return primary
      primaryError = new Error('EmptyProviderResponse')
    } catch (error) {
      if (error instanceof DailyUsageLimitError) throw error
      if (error instanceof AiHandlerError && error.code === 'invalid_input') {
        throw error
      }
      primaryError = error
    }
    options.logger?.warn({ attempt: 'primary' satisfies AiAttempt, errorName: safeErrorName(primaryError), status: safeErrorStatus(primaryError) }, 'AI provider attempt failed')

    if (!fallbackEnabled) throw toHonestAiError(primaryError)

    // A-H2/G1: cek ulang sebelum fallback membakar token kedua.
    options.checkDailyUsageLimit?.()
    try {
      const fallbackRes = await fallbackTransport!({ model: fallbackModel, userMessage: input, ...extraPayload })
      if (fallbackRes.usage) options.onUsage?.(fallbackRes.usage.inputTokens, fallbackRes.usage.outputTokens)
      const fallback = boundedOutput(fallbackRes.content ?? '')
      if (fallback) return fallback
      throw new Error('EmptyProviderResponse')
    } catch (fallbackError) {
      if (fallbackError instanceof DailyUsageLimitError) throw fallbackError
      if (fallbackError instanceof AiHandlerError && fallbackError.code === 'invalid_input') {
        throw fallbackError
      }
      options.logger?.warn({ attempt: 'fallback' satisfies AiAttempt, errorName: safeErrorName(fallbackError), status: safeErrorStatus(fallbackError) }, 'AI provider fallback failed')
      throw toHonestAiError(fallbackError, primaryError)
    }
  }
}

/** Default handler instance; configured lazily from env (AI_API_KEY, AI_MODEL, ...). */
export const chatCompletion = createAiHandler()

export async function describeImageWithAi(
  dataUrl: string,
  prompt?: string,
  options: { apiKey?: string; baseUrl?: string; model?: string; maxTokens?: number; onUsage?: (inputTokens: number, outputTokens: number) => void } = {},
): Promise<string> {
  const configuredKey = options.apiKey ?? process.env.AI_API_KEY
  const apiKey = configuredKey?.trim()
  if (!apiKey) throw new AiHandlerError('missing_api_key', 'AI provider belum dikonfigurasi.')

  const baseUrl = options.baseUrl ?? process.env.AI_BASE_URL ?? AI_BASE_URL
  const model = options.model ?? process.env.AI_VISION_MODEL ?? 'gemini-3.5-flash-lite'

  const client = new OpenAI({
    apiKey,
    baseURL: baseUrl,
    timeout: 25_000,
    maxRetries: 0,
  })

  const userPrompt = prompt?.trim() || 'Deskripsikan isi gambar ini secara singkat, padat, dan akurat dalam bahasa Indonesia yang santai dan natural.'
  const response = await client.chat.completions.create({
    model,
    stream: false,
    messages: [
      {
        role: 'system',
        content: buildPersonaSystemPrompt(),
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    max_tokens: options.maxTokens ?? 1_200,
  })

  // G1: catat pemakaian vision ke akuntansi harian yang sama (bila ada).
  if (options.onUsage && response.usage) {
    options.onUsage(response.usage.prompt_tokens ?? 0, response.usage.completion_tokens ?? 0)
  }

  return boundedOutput(response.choices[0]?.message?.content ?? 'Tidak ada deskripsi yang dihasilkan.')
}
