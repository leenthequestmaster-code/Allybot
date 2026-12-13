/**
 * Image generation service — dipindah murni dari src/ai-handler.ts (F1, SRP),
 * lalu urutan engine diubah 2026-12-11 (keputusan Vallen): jalur web
 * gemini.google.com/image (Nano Banana 3) jadi primary, otomasi Playwright
 * Google Flow turun jadi fallback, gateway /images/generations terakhir.
 *
 * Observabilitas: satu baris log per attempt
 *   [image] attempt engine=gemini-image|flow|gateway outcome=success|failure|skipped
 *           reason=primary|fallback|disabled|no-cookies|cap latencyMs=... refs=<n>
 *           [kind=...] [attempt=1|2] [detail="..."]
 * refs = jumlah gambar referensi yang benar-benar diteruskan ke engine;
 * tanpa ini edit yang diam-diam jadi T2I tidak terlihat dari log.
 * Prompt, JID, dan cookies tidak pernah masuk log; userKey hanya di-hash
 * untuk cap harian. Satu-satunya pengecualian detail: cuplikan teks
 * penolakan model saat kind=refusal, terpotong 160 char dan teredaksi
 * (URL/token/key=value/nomor panjang), supaya penyebab refusal bisa
 * diaudit tanpa menebak dari kind saja.
 *
 * Retry primary (2026-12-13, persetujuan Vallen): refusal/timeout dicoba
 * SEKALI lagi di primary sebelum jatuh ke Flow yang jauh lebih lambat.
 * Refusal memakai parafrase ringan (framing aman, maksud + referensi
 * utuh); timeout memakai prompt yang sama dengan sesi baru. Kind lain
 * (auth/limit/invalid-reference/unknown) tidak di-retry: deterministik
 * atau justru membakar kredit. Kill switch IMAGE_PRIMARY_RETRY=0.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { generateFlowImage, type FlowImageResult } from './flow-image-service.js'
import {
  GeminiImageError,
  generateGeminiImage,
  isGeminiImagePrimaryEnabled,
  resolveGeminiImageCookiesPath,
  type GeminiImageAspectRatio,
  type GeminiImageResult,
  type GeminiImageRunner,
} from './gemini-image-service.js'
import { AI_BASE_URL, AiHandlerError } from '../ai-handler.js'

export interface GenerateImageOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly model?: string
  readonly timeoutMs?: number
  readonly imageBuffer?: Buffer
  readonly imageBuffers?: readonly Buffer[]
  readonly negativePrompt?: string
  readonly flowEnabled?: boolean
  readonly flowCookiesPath?: string
  /** Aspect ratio native jalur gemini-image (diisi tool flow_studio via handler img). */
  readonly aspectRatio?: GeminiImageAspectRatio
  /** Transparansi alpha jalur gemini-image (stiker/cutout dari tool flow_studio). */
  readonly transparent?: boolean
  /**
   * Prompt sudah disusun agent (Inggris hiper-spesifik): lewati
   * cleanImagePrompt yang membuang tanda baca/hex/tanda kutip. Mention
   * WhatsApp tetap dibuang. Tanpa ini perilaku lama utuh.
   */
  readonly preservePrompt?: boolean
  /** Identitas pemanggil untuk cap harian; hanya di-hash, tidak di-log. */
  readonly userKey?: string
  readonly geminiImageEnabled?: boolean
  readonly geminiCookiesPath?: string
  /** Injectable untuk tes hermetik. */
  readonly geminiImageFn?: (options: Parameters<typeof generateGeminiImage>[0]) => Promise<GeminiImageResult>
  readonly geminiRunner?: GeminiImageRunner
  readonly flowImageFn?: (options: Parameters<typeof generateFlowImage>[0]) => Promise<FlowImageResult>
  readonly env?: NodeJS.ProcessEnv
  readonly now?: () => Date
}

export interface GeneratedImageResult {
  readonly buffer: Buffer
  readonly mimeType: string
  readonly source: 'gemini-image-nano-banana-3' | 'flow-nano-banana' | '9router-gemini'
  readonly images?: readonly { readonly buffer: Buffer; readonly mimeType: string }[]
}

// --- Cap harian khusus jalur gemini-image ------------------------------------
// Kredit akun 600/hari total, ±24 kredit/gambar (retest 2026-12-11), jadi
// ±25 gambar/hari untuk SEMUA user. Cap per user default 10/hari dan cap
// global default 20/hari menjaga sisa kredit akun. Nilai env 0 berarti
// TANPA cap (keputusan eksplisit operator); nilai tidak valid/negatif
// kembali ke default. Cap mana pun tercapai -> lewati ke Flow, bukan
// error user.
export const GEMINI_IMAGE_DEFAULT_DAILY_CAP_PER_USER = 10
export const GEMINI_IMAGE_DEFAULT_DAILY_CAP_GLOBAL = 20

const geminiImageDailyUsage = new Map<string, number>()
const geminiImageGlobalDailyUsage = new Map<string, number>()

function resolveDailyCap(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim()
  if (!trimmed) return fallback
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0) return fallback
  return Math.floor(parsed)
}

export function resolveGeminiImageDailyCap(env: NodeJS.ProcessEnv = process.env): number {
  // QUOTA_MODE=enforce: jatah per-user ditentukan bucket ai_image
  // (free 5 / donatur 20, penolakan jujur di handler !img) — cap
  // per-user jalur ini dilewati supaya tidak dobel-hitung / donatur
  // tidak diam-diam jatuh ke Flow di gambar ke-11. Cap GLOBAL kredit
  // akun tetap berlaku di semua mode. Shadow/off: cap lama utuh.
  if ((env.QUOTA_MODE ?? '').trim().toLowerCase() === 'enforce') return 0
  return resolveDailyCap(env.GEMINI_IMAGE_DAILY_CAP_PER_USER, GEMINI_IMAGE_DEFAULT_DAILY_CAP_PER_USER)
}

export function resolveGeminiImageDailyCapGlobal(env: NodeJS.ProcessEnv = process.env): number {
  return resolveDailyCap(env.GEMINI_IMAGE_DAILY_CAP_GLOBAL, GEMINI_IMAGE_DEFAULT_DAILY_CAP_GLOBAL)
}

function jakartaDateKey(now: Date): string {
  // en-CA menghasilkan YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

function geminiImageCapKey(userKey: string | undefined, now: Date): string {
  const bucket = userKey?.trim() ? userKey.trim() : 'anonymous'
  const hash = crypto.createHash('sha256').update(bucket).digest('hex')
  return `${hash}:${jakartaDateKey(now)}`
}

/** Untuk tes: kosongkan penghitung cap harian. */
export function resetGeminiImageDailyCapForTests(): void {
  geminiImageDailyUsage.clear()
  geminiImageGlobalDailyUsage.clear()
}

/** Untuk tes/observabilitas: pemakaian hari ini (Asia/Jakarta) untuk userKey. */
export function peekGeminiImageDailyUsage(userKey?: string, now: Date = new Date()): number {
  return geminiImageDailyUsage.get(geminiImageCapKey(userKey, now)) ?? 0
}

/** Untuk tes/observabilitas: pemakaian global hari ini (Asia/Jakarta). */
export function peekGeminiImageGlobalDailyUsage(now: Date = new Date()): number {
  return geminiImageGlobalDailyUsage.get(jakartaDateKey(now)) ?? 0
}

function recordGeminiImageAttempt(userKey: string | undefined, now: Date, countUser = true): void {
  const key = geminiImageCapKey(userKey, now)
  const today = jakartaDateKey(now)
  // Prune bucket hari lama supaya map tidak tumbuh tanpa batas.
  for (const existing of geminiImageDailyUsage.keys()) {
    if (!existing.endsWith(`:${today}`)) geminiImageDailyUsage.delete(existing)
  }
  for (const existing of geminiImageGlobalDailyUsage.keys()) {
    if (existing !== today) geminiImageGlobalDailyUsage.delete(existing)
  }
  // Cap per user dihitung SEKALI per request user: retry internal bukan
  // request baru, jadi tidak boleh menggerus jatah user dua kali.
  if (countUser) geminiImageDailyUsage.set(key, (geminiImageDailyUsage.get(key) ?? 0) + 1)
  // Cap global adalah proksi kredit provider: tiap attempt yang benar-benar
  // dikirim ke sidecar bisa mengonsumsi kredit (termasuk yang berakhir
  // refusal/timeout), jadi dihitung jujur per attempt.
  geminiImageGlobalDailyUsage.set(today, (geminiImageGlobalDailyUsage.get(today) ?? 0) + 1)
}

const RETRY_KILL_SWITCH_OFF_VALUES = new Set(['0', 'false', 'off', 'no'])

/** Kill switch IMAGE_PRIMARY_RETRY=0/false/off/no mematikan retry primary. */
export function isImagePrimaryRetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.IMAGE_PRIMARY_RETRY?.trim().toLowerCase()
  if (!raw) return true
  return !RETRY_KILL_SWITCH_OFF_VALUES.has(raw)
}

/**
 * Batas timeout attempt retry. Timeout pertama tetap 90 dtk (tidak
 * dinaikkan: tiga timeout beruntun 85-90 dtk 11 Des menunjukkan hang,
 * menaikkan timeout hanya menunda fallback Flow). Retry sesi baru
 * dibatasi 75 dtk — di atas latensi sukses primary teramati 11-13 Des
 * (median 38 dtk, maks 65 dtk) — supaya hang kedua tidak menunda Flow
 * selama attempt pertama.
 */
export const IMAGE_PRIMARY_RETRY_TIMEOUT_MS = 75_000

/**
 * Parafrase ringan untuk retry sesudah refusal: framing aman/appropriate
 * di depan, isi permintaan user dipertahankan kata per kata (URL dan
 * tanda baca berlebihan dibuang), referensi gambar diteruskan apa adanya
 * oleh pemanggil. Bukan pengubahan maksud dan bukan penghapusan kata
 * pemicu: permintaan yang memang tidak boleh dibuat akan ditolak lagi
 * oleh model, lalu jatuh ke Flow seperti sebelumnya.
 */
export function sanitizePromptForPrimaryRetry(prompt: string, referenceCount = 0): string {
  const cleaned = prompt
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/([!?])\1{2,}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '')
    .trim()
  const base = cleaned || prompt.trim()
  if (referenceCount > 0) {
    return (
      `Edit the attached image in a safe and appropriate way: ${base} ` +
      'Keep the same subject, style, and composition except for the requested change.'
    )
  }
  return `Create a safe, family-friendly image of this scene: ${base}`
}

/**
 * Cuplikan teks penolakan model untuk log: maks 160 char, satu baris,
 * URL/email/nomor panjang/key=value/token panjang teredaksi. Prompt user
 * tidak pernah masuk sini — hanya pesan error dari sidecar, yang untuk
 * refusal berisi teks model (maks 200 char dari sidecar).
 */
export function sanitizeRefusalDetailForLog(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined
  const detail = message
    .replace(/^No image returned\.\s*Model said:\s*/i, '')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b[A-Za-z0-9_-]{2,}\s*=\s*[^\s,;]+/g, '[redacted]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b\d{9,}\b/g, '[number]')
    .replace(/[A-Za-z0-9][A-Za-z0-9._~+\-/]{31,}={0,2}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!detail) return undefined
  return detail.length > 160 ? `${detail.slice(0, 159)}\u2026` : detail
}

type ImageEngine = 'gemini-image' | 'flow' | 'gateway'
type ImageAttemptOutcome = 'success' | 'failure' | 'skipped'
type ImageAttemptReason = 'primary' | 'fallback' | 'disabled' | 'no-cookies' | 'cap'

function logImageAttempt(
  engine: ImageEngine,
  outcome: ImageAttemptOutcome,
  reason: ImageAttemptReason,
  startedAt: number,
  kind?: string,
  refs = 0,
  attempt?: number,
  detail?: string,
): void {
  const latencyMs = Math.max(0, Date.now() - startedAt)
  const line =
    `[image] attempt engine=${engine} outcome=${outcome} reason=${reason} latencyMs=${latencyMs} refs=${refs}` +
    (kind ? ` kind=${kind}` : '') +
    (attempt ? ` attempt=${attempt}` : '') +
    (detail ? ` detail=${JSON.stringify(detail)}` : '')
  if (outcome === 'failure') console.warn(line)
  else console.info(line)
}

export function cleanImagePrompt(raw: string): string {
  let p = raw.trim()

  // 1. Strip WhatsApp mentions e.g. @628... or @2688484...
  p = p.replace(/@\d+(?::\d+)?(?:@s\.whatsapp\.net|@lid)?/g, ' ')

  // 2. Strip bot names & conversational particles
  const noiseRegex =
    /\b(?:chlona|allybot|ally|bot|dong|ya|tolong|coba|nih|sih|deh|kan|aja|saja|menurut\s+imajinasi\s+(?:kamu|mu)?|imajinasimu|imajinasi\s+kamu|bikinin|bikin(?:kan)?|buat(?:in|kan)?|gambarin|gambar(?:in|kan)?|lukis(?:in|kan)?|generate\s+image|foto|picture|t2i|text2img)\b/gi
  p = p.replace(noiseRegex, ' ')

  // 3. Collapse punctuation & extra whitespace
  p = p.replace(/[!?,.:;~#*_]/g, ' ').replace(/\s+/g, ' ').trim()

  // 4. Special handling for Allyssea
  if (/^allyssea$/i.test(p) || p.length === 0) {
    p = 'Allyssea fantasy kingdom landscape with magnificent castles, glowing crystal towers, lush enchanted forests, vibrant skies, highly detailed cinematic digital art'
  } else if (p.toLowerCase().includes('allyssea')) {
    p = p.replace(/\ballyssea\b/gi, 'Allyssea enchanted fantasy kingdom')
  }

  // 5. Expand single person/subject names for better photorealism
  if (/^prabowo(?:\s+subianto)?$/i.test(p)) {
    p = 'Prabowo Subianto in a dark formal suit, smiling, realistic detailed photographic portrait, professional studio lighting'
  }

  return p
}

export async function generateImageWithAi(
  prompt: string,
  options: GenerateImageOptions = {},
): Promise<GeneratedImageResult> {
  const rawPrompt = prompt.trim()
  if (!rawPrompt) throw new AiHandlerError('invalid_input', 'Prompt gambar tidak boleh kosong.')

  const env = options.env ?? process.env
  const referenceCount = (options.imageBuffers?.filter((b) => b && b.length > 0).length ?? 0) ||
    (options.imageBuffer && options.imageBuffer.length > 0 ? 1 : 0)
  // Prompt edit (ada referensi) jangan lewat cleanImagePrompt: pembersih T2I
  // itu membuang tanda baca + kata seperti gambar/foto/buat, yang merusak
  // instruksi edit ("ubah gambar ini jadi..." -> "ubah ini jadi").
  const cleanPrompt = referenceCount > 0 || options.preservePrompt
    ? rawPrompt.replace(/@\d+(?::\d+)?(?:@s\.whatsapp\.net|@lid)?/g, ' ').replace(/\s+/g, ' ').trim()
    : cleanImagePrompt(rawPrompt)
  let lastFailureKind: string | undefined
  // Jalur Flow/gateway tetap memakai gabungan "Avoid:" seperti sebelumnya;
  // jalur gemini-image menerima negativePrompt terpisah (kalimat semantik).
  const effectivePrompt = options.negativePrompt ? `${cleanPrompt}. Avoid: ${options.negativePrompt}` : cleanPrompt
  const timeoutMs = options.timeoutMs ?? 120_000

  // 1. Primary: gemini.google.com/image (Nano Banana 3) via sidecar Python.
  {
    const startedAt = Date.now()
    const geminiCookiesPath = resolveGeminiImageCookiesPath({ cookiesPath: options.geminiCookiesPath, env })
    const cap = resolveGeminiImageDailyCap(env)
    const capGlobal = resolveGeminiImageDailyCapGlobal(env)
    const now = options.now ? options.now() : new Date()

    if (options.geminiImageEnabled === false || !isGeminiImagePrimaryEnabled(env)) {
      logImageAttempt('gemini-image', 'skipped', 'disabled', startedAt, undefined, referenceCount)
    } else if (!fs.existsSync(geminiCookiesPath)) {
      // Tanpa cookies file: lewati diam-diam ke Flow (perilaku lama utuh).
      logImageAttempt('gemini-image', 'skipped', 'no-cookies', startedAt, undefined, referenceCount)
    } else if (cap > 0 && peekGeminiImageDailyUsage(options.userKey, now) >= cap) {
      logImageAttempt('gemini-image', 'skipped', 'cap', startedAt, undefined, referenceCount)
    } else if (capGlobal > 0 && peekGeminiImageGlobalDailyUsage(now) >= capGlobal) {
      logImageAttempt('gemini-image', 'skipped', 'cap', startedAt, undefined, referenceCount)
    } else {
      const geminiFn = options.geminiImageFn ?? generateGeminiImage
      const primaryTimeoutMs = Math.min(timeoutMs, 90_000)
      let attemptPrompt = cleanPrompt
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        // Retry tidak boleh menembus cap global kredit provider: attempt
        // pertama sudah dihitung, jadi bila cap tercapai sesudahnya,
        // langsung ke Flow. Cap per user tidak dicek ulang (sudah dihitung
        // sekali untuk request ini, retry bukan request baru).
        if (attempt === 2 && capGlobal > 0 && peekGeminiImageGlobalDailyUsage(now) >= capGlobal) {
          logImageAttempt('gemini-image', 'skipped', 'cap', Date.now(), undefined, referenceCount, attempt)
          break
        }
        // Hitung hanya percobaan yang benar-benar dikirim ke sidecar:
        // user sekali per request, global per attempt (kredit provider).
        recordGeminiImageAttempt(options.userKey, now, attempt === 1)
        const attemptStartedAt = Date.now()
        try {
          const geminiResult = await geminiFn({
            prompt: attemptPrompt,
            negativePrompt: options.negativePrompt,
            aspectRatio: options.aspectRatio,
            transparent: options.transparent,
            imageBuffer: options.imageBuffer,
            imageBuffers: options.imageBuffers,
            cookiesPath: geminiCookiesPath,
            timeoutMs:
              attempt === 1 ? primaryTimeoutMs : Math.min(primaryTimeoutMs, IMAGE_PRIMARY_RETRY_TIMEOUT_MS),
            runner: options.geminiRunner,
            env,
          })
          logImageAttempt('gemini-image', 'success', 'primary', attemptStartedAt, undefined, referenceCount, attempt)
          return {
            buffer: geminiResult.buffer,
            mimeType: geminiResult.mimeType,
            source: 'gemini-image-nano-banana-3',
            images: [{ buffer: geminiResult.buffer, mimeType: geminiResult.mimeType }],
          }
        } catch (geminiErr) {
          const kind = geminiErr instanceof GeminiImageError ? geminiErr.kind : 'unknown'
          lastFailureKind = kind
          const detail =
            kind === 'refusal' && geminiErr instanceof Error
              ? sanitizeRefusalDetailForLog(geminiErr.message)
              : undefined
          logImageAttempt('gemini-image', 'failure', 'primary', attemptStartedAt, kind, referenceCount, attempt, detail)
          const retryable = kind === 'refusal' || kind === 'timeout'
          if (attempt !== 1 || !retryable || !isImagePrimaryRetryEnabled(env)) break
          // Refusal: parafrase ringan, maksud + referensi utuh. Timeout:
          // prompt sama persis, yang diganti hanya sesinya.
          attemptPrompt =
            kind === 'refusal' ? sanitizePromptForPrimaryRetry(cleanPrompt, referenceCount) : cleanPrompt
        }
      }
    }
  }

  // 2. Fallback: Google Flow (Nano Banana 3, otomasi Playwright).
  if (options.flowEnabled !== false) {
    const startedAt = Date.now()
    try {
      const flowFn = options.flowImageFn ?? generateFlowImage
      const flowResult = await flowFn({
        prompt: effectivePrompt,
        imageBuffer: options.imageBuffer,
        imageBuffers: options.imageBuffers,
        cookiesPath: options.flowCookiesPath,
        timeoutMs: Math.min(timeoutMs, 90_000),
      })
      if (flowResult.images.length > 0) {
        logImageAttempt('flow', 'success', 'fallback', startedAt, undefined, referenceCount)
        return {
          buffer: flowResult.images[0].buffer,
          mimeType: flowResult.images[0].mimeType,
          source: 'flow-nano-banana',
          images: flowResult.images,
        }
      }
      lastFailureKind ??= 'unknown'
      logImageAttempt('flow', 'failure', 'fallback', startedAt, 'empty', referenceCount)
    } catch (flowErr) {
      const message = flowErr instanceof Error ? flowErr.message : 'UnknownError'
      const kind = message.split(':')[0]?.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'unknown'
      lastFailureKind ??= 'unknown'
      logImageAttempt('flow', 'failure', 'fallback', startedAt, kind.slice(0, 40), referenceCount)
    }
  } else {
    logImageAttempt('flow', 'skipped', 'disabled', Date.now(), undefined, referenceCount)
  }

  // 3. Fallback terakhir: gateway OpenAI-compatible /images/generations.
  const apiKey = (options.apiKey ?? env.AI_API_KEY)?.trim()
  const baseUrl = options.baseUrl ?? env.AI_BASE_URL ?? AI_BASE_URL
  const model = options.model ?? env.AI_IMAGE_MODEL ?? 'ag/gemini-3.1-flash-image'

  if (apiKey && baseUrl) {
    const startedAt = Date.now()
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()

      const endpoint = `${baseUrl.replace(/\/+$/, '')}/images/generations`
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt: effectivePrompt,
          n: 1,
          size: 'auto',
          quality: 'auto',
          background: 'auto',
          image_detail: 'high',
          output_format: 'png',
        }),
      })
      clearTimeout(timer)

      if (res.ok) {
        const data: any = await res.json()
        const b64 = data.data?.[0]?.b64_json
        if (typeof b64 === 'string' && b64.length > 500) {
          const buf = Buffer.from(b64, 'base64')
          logImageAttempt('gateway', 'success', 'fallback', startedAt, undefined, referenceCount)
          return {
            buffer: buf,
            mimeType: 'image/png',
            source: '9router-gemini',
            images: [{ buffer: buf, mimeType: 'image/png' }],
          }
        }
        const imgUrl = data.data?.[0]?.url
        if (typeof imgUrl === 'string' && imgUrl.startsWith('http')) {
          const dlRes = await fetch(imgUrl, { signal: AbortSignal.timeout(20_000) })
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer())
            logImageAttempt('gateway', 'success', 'fallback', startedAt, undefined, referenceCount)
            return {
              buffer: buf,
              mimeType: 'image/png',
              source: '9router-gemini',
              images: [{ buffer: buf, mimeType: 'image/png' }],
            }
          }
        }
      }
      logImageAttempt('gateway', 'failure', 'fallback', startedAt, `http-${res.status}`, referenceCount)
    } catch (err) {
      logImageAttempt('gateway', 'failure', 'fallback', startedAt, 'request-failed', referenceCount)
      const failure = new AiHandlerError('provider_unavailable', 'Layanan generate gambar sedang sibuk atau timeout. Coba ulangi sebentar lagi ya~')
      ;(failure as { imageErrorKind?: string }).imageErrorKind = lastFailureKind ?? 'unknown'
      throw failure
    }
  } else {
    logImageAttempt('gateway', 'skipped', 'disabled', Date.now(), undefined, referenceCount)
  }

  // Kelas kegagalan engine pertama (mis. refusal/invalid-reference) dibawa
  // supaya pemanggil bisa memberi pesan user yang jujur, bukan generik.
  const failure = new AiHandlerError('provider_unavailable', 'Layanan generate gambar sedang sibuk atau timeout. Coba ulangi sebentar lagi ya~')
  ;(failure as { imageErrorKind?: string }).imageErrorKind = lastFailureKind ?? 'unknown'
  throw failure
}
