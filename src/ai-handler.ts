import OpenAI from 'openai'
import { buildNowWibHeader, buildPersonaSystemPrompt, CHLONA_CANONICAL_SAFETY_BLOCK, CHLONA_PERSONA_DIET } from './services/ai-persona-engine.js'
import { classifyAiError, DailyUsageLimitError, formatRateLimitWait, isRateLimitError, noteRateLimit, parseRateLimitResetMs, sleep, waitForRateLimitGate } from './services/rate-limit-gate.js'
import {
  buildMultimodalPrompt,
  describeMediaWithCookies,
  MULTIMODAL_MAX_BYTES_EACH,
  MultimodalMediaError,
  type MultimodalMediaClass,
  type MultimodalRunner,
} from './services/multimodal-media-service.js'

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
  /** Pengirim untuk gate dua jalur token (pool free vs donatur). */
  readonly senderJid?: string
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
  readonly checkDailyUsageLimit?: (senderJid?: string) => void
  // G1: dipanggil dengan pemakaian token nyata tiap respons provider yang
  // berhasil, supaya jalur non-agent ikut dihitung dalam limit harian.
  readonly onUsage?: (inputTokens: number, outputTokens: number, senderJid?: string) => void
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
    return new AiHandlerError('rate_limited', 'Jatah AI lagi habis, coba lagi ' + formatRateLimitWait(classified.resetMs ?? 60_000) + ' ya~')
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
    options.checkDailyUsageLimit?.(callOptions?.senderJid)

    const extraPayload: Partial<CompletionRequest> = {
      ...(callOptions?.history && callOptions.history.length > 0 ? { history: callOptions.history } : {}),
      ...(callOptions?.systemPrompt ? { systemPrompt: callOptions.systemPrompt } : {}),
    }

    let primaryError: unknown
    try {
      const primaryRes = await transport({ model: primaryModel, userMessage: input, ...extraPayload })
      if (primaryRes.usage) options.onUsage?.(primaryRes.usage.inputTokens, primaryRes.usage.outputTokens, callOptions?.senderJid)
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
    options.checkDailyUsageLimit?.(callOptions?.senderJid)
    try {
      const fallbackRes = await fallbackTransport!({ model: fallbackModel, userMessage: input, ...extraPayload })
      if (fallbackRes.usage) options.onUsage?.(fallbackRes.usage.inputTokens, fallbackRes.usage.outputTokens, callOptions?.senderJid)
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

export interface DescribeImageOptions {
  apiKey?: string
  baseUrl?: string
  model?: string
  maxTokens?: number
  onUsage?: (inputTokens: number, outputTokens: number) => void
  // Vision Gemini direct (11 Des 2026): key + fetch bisa disuntik
  // untuk tes; default dari env GEMINI_API_KEY + fetch global.
  geminiApiKey?: string
  fetchImpl?: typeof fetch
  /**
   * Identitas pemanggil untuk cap multimodal cookies. Jalur cookies
   * HANYA dicoba bila userKey terisi (semua pemanggil produksi mengisinya):
   * tanpa userKey perilaku lama persis — tes hermetik tidak pernah
   * menyentuh sidecar/kredit walau cookies file ada di checkout.
   */
  userKey?: string
  /** Injectable untuk tes hermetik jalur multimodal. */
  multimodalRunner?: MultimodalRunner
  multimodalCookiesPath?: string
  multimodalEnv?: NodeJS.ProcessEnv
  multimodalNow?: () => Date
}

export async function describeImageWithAi(
  dataUrl: string,
  prompt?: string,
  options: DescribeImageOptions = {},
): Promise<string> {
  const userPrompt = prompt?.trim() || 'Deskripsikan isi gambar ini secara singkat, padat, dan akurat dalam bahasa Indonesia yang santai dan natural.'
  const maxTokens = options.maxTokens ?? 1_200

  // Jalur UTAMA (keputusan Vallen 11 Des 2026 malam): multimodal via
  // cookies. Gagal apa pun (disabled/no-cookies/cap/auth/limit/timeout/
  // refusal) jatuh ke Flash-Lite di bawah, sekali saja. Kill switch
  // MULTIMODAL_COOKIES_PRIMARY=0 atau tanpa cookies file = perilaku lama.
  if (options.userKey) {
    const parsed = parseImageDataUrl(dataUrl)
    if (parsed) {
      try {
        const result = await describeMediaWithCookies({
          prompt: buildMultimodalPrompt('image', prompt),
          files: [{ buffer: Buffer.from(parsed.base64, 'base64'), mimeType: parsed.mimeType }],
          mediaClass: 'image',
          userKey: options.userKey,
          runner: options.multimodalRunner,
          cookiesPath: options.multimodalCookiesPath,
          env: options.multimodalEnv,
          now: options.multimodalNow,
        })
        return boundedOutput(result.text)
      } catch {
        // Observabilitas attempt sudah dicatat service; lanjut fallback.
      }
    }
  }

  // Fallback pertama: Gemini 3.5 Flash-Lite direct. Benchmark 11 Des
  // 2026: nemotron gateway 429 di semua gambar uji, Flash-Lite direct
  // 1,6-2,1 dtk akurat (OCR persis), free tier 500/hari.
  const geminiKey = (options.geminiApiKey ?? process.env.GEMINI_API_KEY)?.trim()
  if (geminiKey && isVisionGeminiPrimaryEnabled()) {
    const startedAt = Date.now()
    try {
      const text = await describeImageViaGemini(dataUrl, userPrompt, {
        apiKey: geminiKey,
        maxTokens,
        fetchImpl: options.fetchImpl,
        onUsage: options.onUsage,
      })
      logVisionAttempt({
        engine: 'gemini-flash-lite',
        outcome: 'success',
        reason: 'fallback',
        latencyMs: Date.now() - startedAt,
        chars: text.length,
      })
      return boundedOutput(text)
    } catch (error) {
      // Gagal apa pun (429/503/timeout/respons kosong/dataUrl tak
      // didukung) jatuh ke jalur gateway lama di bawah, sekali saja.
      logVisionAttempt({
        engine: 'gemini-flash-lite',
        outcome: 'failed',
        reason: 'fallback',
        latencyMs: Date.now() - startedAt,
        error: visionErrorLabel(error),
      })
    }
  } else {
    logVisionAttempt({
      engine: 'gemini-flash-lite',
      outcome: 'skipped',
      reason: geminiKey ? 'disabled' : 'no-key',
      latencyMs: 0,
    })
  }

  // Terakhir: jalur lama persis (gateway OpenAI-compatible,
  // AI_VISION_MODEL — produksi oc/nemotron-3.5-super-vl-free).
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

  const fallbackStartedAt = Date.now()
  try {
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
      max_tokens: maxTokens,
    })

    // G1: catat pemakaian vision ke akuntansi harian yang sama (bila ada).
    if (options.onUsage && response.usage) {
      options.onUsage(response.usage.prompt_tokens ?? 0, response.usage.completion_tokens ?? 0)
    }

    const text = boundedOutput(response.choices[0]?.message?.content ?? 'Tidak ada deskripsi yang dihasilkan.')
    logVisionAttempt({
      engine: 'vision-gateway',
      outcome: 'success',
      reason: 'last-resort',
      latencyMs: Date.now() - fallbackStartedAt,
      chars: text.length,
    })
    return text
  } catch (error) {
    logVisionAttempt({
      engine: 'vision-gateway',
      outcome: 'failed',
      reason: 'last-resort',
      latencyMs: Date.now() - fallbackStartedAt,
      error: visionErrorLabel(error),
    })
    throw error
  }
}

export const VISION_GEMINI_API_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
export const VISION_REQUEST_TIMEOUT_MS = 25_000

/** Kill switch VISION_GEMINI_PRIMARY=0 (false/off/no) → jalur lama saja. */
function isVisionGeminiPrimaryEnabled(): boolean {
  const value = (process.env.VISION_GEMINI_PRIMARY ?? '').trim().toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no'
}

interface VisionAttemptLog {
  readonly engine: 'gemini-flash-lite' | 'vision-gateway'
  readonly outcome: 'success' | 'failed' | 'skipped'
  readonly reason: 'primary' | 'fallback' | 'last-resort' | 'disabled' | 'no-key'
  readonly latencyMs: number
  readonly chars?: number
  readonly error?: string
}

// Observabilitas selevel pola STT: hanya metadata, deskripsi gambar
// dan key tidak pernah masuk log.
function logVisionAttempt(entry: VisionAttemptLog): void {
  const parts = [
    `engine=${entry.engine}`,
    `outcome=${entry.outcome}`,
    `latencyMs=${entry.latencyMs}`,
    `reason=${entry.reason}`,
  ]
  if (entry.chars !== undefined) parts.push(`chars=${entry.chars}`)
  if (entry.error) parts.push(`error=${entry.error.replace(/[\r\n]+/g, ' ').slice(0, 300)}`)
  const line = `[vision] attempt ${parts.join(' ')}`
  if (entry.outcome === 'failed') console.warn(line)
  else console.info(line)
}

function visionErrorLabel(error: unknown): string {
  const status = safeErrorStatus(error)
  return status !== undefined ? `${safeErrorName(error)}:${status}` : safeErrorName(error)
}

function parseImageDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl.trim())
  if (!match) return null
  return { mimeType: match[1].trim().toLowerCase(), base64: match[2].trim() }
}

async function describeImageViaGemini(
  dataUrl: string,
  userPrompt: string,
  options: {
    apiKey: string
    maxTokens: number
    fetchImpl?: typeof fetch
    onUsage?: (inputTokens: number, outputTokens: number) => void
  },
): Promise<string> {
  const parsed = parseImageDataUrl(dataUrl)
  if (!parsed) {
    // Bukan data URL base64 (mis. URL http): Gemini inline tidak bisa,
    // biar fallback gateway yang menangani.
    throw new Error('VisionGeminiUnsupportedDataUrl')
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl(VISION_GEMINI_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': options.apiKey,
    },
    body: JSON.stringify({
      // Persona lewat systemInstruction native Gemini, setara pesan
      // system di jalur gateway; prompt user tetap bersih.
      systemInstruction: { parts: [{ text: buildPersonaSystemPrompt() }] },
      contents: [
        {
          role: 'user',
          parts: [
            { text: userPrompt },
            { inline_data: { mime_type: parsed.mimeType, data: parsed.base64 } },
          ],
        },
      ],
      generationConfig: { maxOutputTokens: options.maxTokens },
    }),
    signal: AbortSignal.timeout(VISION_REQUEST_TIMEOUT_MS),
  })

  if (!response.ok) {
    // Body error tidak dibaca/di-log: cukup status untuk observabilitas.
    throw Object.assign(new Error(`VisionGeminiHttp${response.status}`), { status: response.status })
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>
    usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown }
  }
  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim()
  if (!text) throw new Error('VisionGeminiEmptyResponse')

  // G1: akuntansi harian yang sama dari usageMetadata Gemini.
  const usage = payload.usageMetadata
  if (options.onUsage && usage) {
    options.onUsage(
      typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : 0,
      typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : 0,
    )
  }

  return text
}

export interface DescribeMediaOptions extends DescribeImageOptions {
  readonly buffer: Buffer
  readonly mimeType?: string
  readonly fileName?: string
  readonly mediaClass: MultimodalMediaClass
}

function gatewayMediaPart({ mediaClass, buffer, mimeType, fileName }: DescribeMediaOptions) {
  const mime = mimeType?.split(';')[0]?.trim().toLowerCase()
  const data = buffer.toString('base64')
  if (mediaClass === 'video') {
    return { type: 'input_video', video_url: `data:${mime || 'video/mp4'};base64,${data}` }
  }
  if (mediaClass === 'audio') {
    const subtype = mime?.split('/')[1] || fileName?.split('.').pop()?.toLowerCase() || 'mp3'
    const format = subtype === 'mpeg' ? 'mp3' : subtype === 'mp4' ? 'm4a' : subtype.replace(/^x-/, '')
    return { type: 'input_audio', input_audio: { data, format } }
  }
  const isText = mime === 'text/plain' || (!mime && fileName?.toLowerCase().endsWith('.txt'))
  const filename = fileName || (isText ? 'document.txt' : 'document.pdf')
  const file_data = `data:${mime || (isText ? 'text/plain' : 'application/pdf')};base64,${data}`
  return { type: 'file', file: { filename, file_data } }
}

async function describeMediaViaGateway(prompt: string, options: DescribeMediaOptions, apiKey: string): Promise<string> {
  const baseUrl = options.baseUrl ?? process.env.AI_BASE_URL ?? AI_BASE_URL
  const model = options.model ?? process.env.AI_VISION_MODEL ?? 'cx/gpt-6.3-astra'
  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: 'system', content: buildPersonaSystemPrompt() },
        { role: 'user', content: [{ type: 'text', text: prompt }, gatewayMediaPart(options)] },
      ],
      max_tokens: options.maxTokens ?? 1_200,
    }),
    signal: AbortSignal.timeout(VISION_REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw Object.assign(new Error(`VisionGatewayHttp${response.status}`), { status: response.status })
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  if (payload.usage) {
    options.onUsage?.(payload.usage.prompt_tokens ?? 0, payload.usage.completion_tokens ?? 0)
  }
  const text = payload.choices?.[0]?.message?.content
  if (typeof text !== 'string' || !text.trim()) throw new Error('VisionGatewayEmptyResponse')
  return boundedOutput(text)
}

/**
 * Gambar tetap lewat describeImageWithAi. Video, file audio, dan dokumen
 * mencoba gateway sebelum cookies. Voice note tetap lewat STT di plugin.
 */
export async function describeMediaWithAi(
  prompt: string | undefined,
  options: DescribeMediaOptions,
): Promise<string> {
  if (options.mediaClass === 'image') {
    const mime = options.mimeType?.split(';')[0]?.trim().toLowerCase() || 'image/jpeg'
    const dataUrl = `data:${mime};base64,${options.buffer.toString('base64')}`
    return describeImageWithAi(dataUrl, prompt, options)
  }
  if (!options.buffer?.length || options.buffer.length > MULTIMODAL_MAX_BYTES_EACH) {
    throw new MultimodalMediaError('invalid-media', 'Media file size is not supported.')
  }

  const mediaPrompt = buildMultimodalPrompt(options.mediaClass, prompt)
  const apiKey = (options.apiKey ?? process.env.AI_API_KEY)?.trim()
  if (apiKey) {
    const startedAt = Date.now()
    try {
      const text = await describeMediaViaGateway(mediaPrompt, options, apiKey)
      logVisionAttempt({
        engine: 'vision-gateway',
        outcome: 'success',
        reason: 'primary',
        latencyMs: Date.now() - startedAt,
        chars: text.length,
      })
      return text
    } catch (error) {
      logVisionAttempt({
        engine: 'vision-gateway',
        outcome: 'failed',
        reason: 'primary',
        latencyMs: Date.now() - startedAt,
        error: visionErrorLabel(error),
      })
    }
  }

  try {
    const result = await describeMediaWithCookies({
      prompt: mediaPrompt,
      files: [{ buffer: options.buffer, mimeType: options.mimeType, fileName: options.fileName }],
      mediaClass: options.mediaClass,
      userKey: options.userKey,
      runner: options.multimodalRunner,
      cookiesPath: options.multimodalCookiesPath,
      env: options.multimodalEnv,
      now: options.multimodalNow,
    })
    return boundedOutput(result.text)
  } catch (error) {
    if (error instanceof MultimodalMediaError) throw error
    throw new MultimodalMediaError('unknown', 'Multimodal media understanding failed.')
  }
}

export { MultimodalMediaError }
