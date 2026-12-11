/**
 * Pemahaman media via sesi web Gemini (cookies) — jalur UTAMA sejak
 * keputusan Vallen 2026-12-11: gambar/video/file audio (bukan voice
 * note)/dokumen yang dikirim atau di-reply user dibaca lewat sidecar
 * chat multimodal (scripts/gemini-image/gemini_multimodal_sidecar.py).
 * Flash-Lite direct turun jadi fallback khusus gambar (ai-handler.ts),
 * gateway nemotron terakhir. Voice note TIDAK lewat sini: tetap STT
 * existing persis (stt-service.ts).
 *
 * Bukti tes terisolasi 2026-12-11: gambar 7,3 dtk/-4 kredit, audio
 * 5,5 dtk/-3, video 13,1 dtk/-8, PDF 5,5 dtk/-3; init 3,5 dtk.
 * Kredit akun: jendela 5 jam/600 kredit, mingguan ±11.208 — kolam yang
 * SAMA dengan generation gambar (±24 kredit/gambar, cap existing
 * 10/user/hari + 20 global/hari di image-generation-service.ts).
 *
 * Cap multimodal per jendela 5 jam (bukan harian, selaras jendela
 * kredit): default 8/user + 24 global. Kasus terburuk 24×8=192 kredit
 * per jendela, menyisakan ≥408 kredit (≈17 gambar) untuk generation —
 * generation tidak kelaparan; kasus tipikal 24×3-4=72-96 kredit.
 * Cap tercapai → gambar jatuh ke Flash-Lite, media lain ditolak jujur.
 *
 * Cookies tidak pernah dibaca isinya di TypeScript (hanya existsSync);
 * prompt, JID, dan nama file tidak pernah di-log — userKey hanya di-hash
 * untuk cap, log attempt hanya engine/outcome/reason/refs/kind/media.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CoreMediaDescriptor } from '../framework/contracts.js'
import { resolveGeminiImageCookiesPath, sniffImageMimeType } from './gemini-image-service.js'

export type MultimodalMediaClass = 'image' | 'video' | 'audio' | 'document'

export type MultimodalErrorKind =
  | 'auth'
  | 'limit'
  | 'timeout'
  | 'refusal'
  | 'dependency'
  | 'invalid-media'
  | 'unknown'
  | 'disabled'
  | 'no-cookies'
  | 'cap'

export class MultimodalMediaError extends Error {
  readonly kind: MultimodalErrorKind

  constructor(kind: MultimodalErrorKind, message: string) {
    super(message)
    this.name = 'MultimodalMediaError'
    this.kind = kind
  }
}

export interface MultimodalFileInput {
  readonly buffer: Buffer
  readonly mimeType?: string
  readonly fileName?: string
}

export interface MultimodalSidecarPayload {
  readonly prompt: string
  readonly mediaPaths: readonly string[]
  readonly cookiesPath: string
  readonly timeoutSeconds: number
}

export interface MultimodalRunnerInput {
  readonly python: string
  readonly scriptPath: string
  readonly payload: MultimodalSidecarPayload
  readonly timeoutMs: number
  readonly env: NodeJS.ProcessEnv
}

export interface MultimodalRunnerOutput {
  readonly stdout: string
  readonly exitCode: number | null
}

/** Runner bisa disuntik untuk tes hermetik (mock child process). */
export type MultimodalRunner = (input: MultimodalRunnerInput) => Promise<MultimodalRunnerOutput>

export interface DescribeMediaWithCookiesOptions {
  readonly prompt: string
  readonly files: readonly MultimodalFileInput[]
  readonly mediaClass: MultimodalMediaClass
  /** Identitas pemanggil untuk cap; hanya di-hash, tidak di-log. */
  readonly userKey?: string
  readonly cookiesPath?: string
  readonly timeoutMs?: number
  readonly runner?: MultimodalRunner
  readonly env?: NodeJS.ProcessEnv
  readonly now?: () => Date
}

export interface DescribeMediaWithCookiesResult {
  readonly text: string
  readonly model?: string
}

export const MULTIMODAL_MAX_FILES = 4
export const MULTIMODAL_MAX_BYTES_EACH = 20 * 1024 * 1024
export const MULTIMODAL_MAX_BYTES_TOTAL = 32 * 1024 * 1024
export const MULTIMODAL_DEFAULT_TIMEOUT_MS = 120_000

// Cap per jendela kredit 5 jam; lihat justifikasi di header file.
export const MULTIMODAL_DEFAULT_CAP_PER_USER_5H = 8
export const MULTIMODAL_DEFAULT_CAP_GLOBAL_5H = 24
const CAP_WINDOW_MS = 5 * 60 * 60 * 1000

const KILL_SWITCH_OFF_VALUES = new Set(['0', 'false', 'off', 'no'])

/** Kill switch MULTIMODAL_COOKIES_PRIMARY=0/false/off/no → perilaku lama. */
export function isMultimodalCookiesPrimaryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MULTIMODAL_COOKIES_PRIMARY?.trim().toLowerCase()
  if (!raw) return true
  return !KILL_SWITCH_OFF_VALUES.has(raw)
}

export function resolveMultimodalSidecarPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MULTIMODAL_SIDECAR_PATH?.trim()
  if (override) return override
  // src/services/*.ts (vitest) dan dist/services/*.js sama-sama dua level
  // di bawah root repo, jadi ../../scripts/... benar di kedua mode.
  return fileURLToPath(new URL('../../scripts/gemini-image/gemini_multimodal_sidecar.py', import.meta.url))
}

// --- Klasifikasi media WhatsApp ---------------------------------------------
// Voice note vs file audio: keduanya audioMessage; pembedanya flag ptt
// (push-to-talk). Descriptor lama membuang flag itu — sekarang diteruskan
// whatsapp.ts. ptt===true → VN (STT existing, JANGAN multimodal);
// ptt===false → file audio; ptt tidak diketahui → perlakukan sebagai VN
// (konservatif: perilaku STT lama utuh, tidak ada VN yang bocor ke sini).
export function isVoiceNoteDescriptor(descriptor: CoreMediaDescriptor | undefined): boolean {
  return descriptor?.kind === 'audio' && descriptor.ptt !== false
}

export interface ClassifiedMedia {
  readonly mediaClass: MultimodalMediaClass
  readonly mimeType?: string
}

/**
 * Kelas media yang boleh dipahami jalur multimodal, atau undefined bila
 * bukan (stiker, VN, dokumen format tak didukung). Dokumen diklasifikasi
 * dari mime-nya: mp3 yang dikirim sebagai dokumen tetap file audio,
 * foto sebagai dokumen tetap gambar.
 */
export function classifyMediaDescriptor(
  descriptor: CoreMediaDescriptor | undefined,
): ClassifiedMedia | undefined {
  if (!descriptor) return undefined
  const mime = descriptor.mimeType?.split(';')[0]?.trim().toLowerCase() || undefined
  switch (descriptor.kind) {
    case 'image':
      return { mediaClass: 'image', mimeType: mime }
    case 'video':
      return { mediaClass: 'video', mimeType: mime }
    case 'audio':
      if (descriptor.ptt !== false) return undefined // voice note → STT
      return { mediaClass: 'audio', mimeType: mime }
    case 'document': {
      if (!mime) return undefined
      if (mime.startsWith('image/')) return { mediaClass: 'image', mimeType: mime }
      if (mime.startsWith('video/')) return { mediaClass: 'video', mimeType: mime }
      if (mime.startsWith('audio/')) return { mediaClass: 'audio', mimeType: mime }
      if (mime === 'application/pdf' || mime === 'text/plain') {
        return { mediaClass: 'document', mimeType: mime }
      }
      return undefined
    }
    default:
      return undefined
  }
}

// Ekstensi temp file WAJIB benar: library menebak mime upload dari nama
// file (mimetypes.guess_type). Peta ini = allowlist yang sama dengan
// sidecar; mime di luar peta ditolak jujur sebelum spawn apa pun.
const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/3gpp': '.3gp',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/aac': '.aac',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
}

function extensionForFile(file: MultimodalFileInput): string | undefined {
  const mime = file.mimeType?.split(';')[0]?.trim().toLowerCase()
  if (mime && EXTENSION_BY_MIME[mime]) return EXTENSION_BY_MIME[mime]
  // Gambar: sniff magic bytes lebih jujur daripada mime klaiman.
  const sniffed = sniffImageMimeType(file.buffer)
  if (sniffed && EXTENSION_BY_MIME[sniffed]) return EXTENSION_BY_MIME[sniffed]
  const ext = file.fileName ? path.extname(file.fileName).toLowerCase() : ''
  if (ext && MIME_BY_EXTENSION[ext]) return ext === '.jpeg' ? '.jpg' : ext
  return undefined
}

// --- Prompt per kelas media ---------------------------------------------------
// Suara Chlona ringkas (bukan persona penuh): jawaban media utilitas,
// bahasa Indonesia santai. Prompt user dipakai apa adanya sesudah konteks
// media; tanpa prompt dipakai tugas default per kelas.
const MEDIA_NOUN: Readonly<Record<MultimodalMediaClass, string>> = {
  image: 'gambar',
  video: 'video',
  audio: 'file audio',
  document: 'dokumen',
}

const DEFAULT_TASK: Readonly<Record<MultimodalMediaClass, string>> = {
  image: 'Deskripsikan isi gambar ini secara singkat, padat, dan akurat.',
  video: 'Jelaskan isi video ini: apa yang terlihat dan terdengar, transkrip ucapan pentingnya, lalu ringkasan singkatnya.',
  audio: 'Jelaskan isi file audio ini: transkrip ucapannya bila ada, suara/musik apa yang terdengar, dan ringkasan singkatnya.',
  document: 'Ringkas isi dokumen ini: poin-poin pentingnya, angka/tanggal/nama kunci persis seperti tertulis.',
}

export function buildMultimodalPrompt(mediaClass: MultimodalMediaClass, userPrompt?: string): string {
  const instruction = userPrompt?.trim()
  const task = instruction || DEFAULT_TASK[mediaClass]
  return (
    `Kamu Chlona, asisten yang hangat dan to-the-point. User melampirkan ${MEDIA_NOUN[mediaClass]} ini dan meminta: ${task}\n` +
    'Jawab dalam bahasa Indonesia yang santai dan natural, langsung ke isinya tanpa basa-basi pembuka. ' +
    'Hanya jawab berdasarkan isi media terlampir; bila ada bagian yang tidak jelas/terpotong, katakan jujur bagian mana yang tidak bisa dipastikan. ' +
    'Jangan menyebut nama model, tool, atau cara kerja internalmu.'
  )
}

// --- Cap jendela 5 jam ---------------------------------------------------------
const multimodalUsagePerUser = new Map<string, number>()
const multimodalUsageGlobal = new Map<string, number>()

function resolveCap(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim()
  if (!trimmed) return fallback
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0) return fallback
  return Math.floor(parsed)
}

export function resolveMultimodalCapPerUser(env: NodeJS.ProcessEnv = process.env): number {
  return resolveCap(env.MULTIMODAL_CAP_PER_USER_5H, MULTIMODAL_DEFAULT_CAP_PER_USER_5H)
}

export function resolveMultimodalCapGlobal(env: NodeJS.ProcessEnv = process.env): number {
  return resolveCap(env.MULTIMODAL_CAP_GLOBAL_5H, MULTIMODAL_DEFAULT_CAP_GLOBAL_5H)
}

function windowKey(now: Date): string {
  return String(Math.floor(now.getTime() / CAP_WINDOW_MS))
}

function userWindowKey(userKey: string | undefined, now: Date): string {
  const bucket = userKey?.trim() ? userKey.trim() : 'anonymous'
  const hash = crypto.createHash('sha256').update(bucket).digest('hex')
  return `${hash}:${windowKey(now)}`
}

/** Untuk tes: kosongkan penghitung cap. */
export function resetMultimodalCapForTests(): void {
  multimodalUsagePerUser.clear()
  multimodalUsageGlobal.clear()
}

/** Untuk tes/observabilitas: pemakaian jendela berjalan untuk userKey. */
export function peekMultimodalUsage(userKey?: string, now: Date = new Date()): number {
  return multimodalUsagePerUser.get(userWindowKey(userKey, now)) ?? 0
}

/** Untuk tes/observabilitas: pemakaian global jendela berjalan. */
export function peekMultimodalGlobalUsage(now: Date = new Date()): number {
  return multimodalUsageGlobal.get(windowKey(now)) ?? 0
}

function recordMultimodalAttempt(userKey: string | undefined, now: Date): void {
  const current = windowKey(now)
  for (const existing of multimodalUsagePerUser.keys()) {
    if (!existing.endsWith(`:${current}`)) multimodalUsagePerUser.delete(existing)
  }
  for (const existing of multimodalUsageGlobal.keys()) {
    if (existing !== current) multimodalUsageGlobal.delete(existing)
  }
  const key = userWindowKey(userKey, now)
  multimodalUsagePerUser.set(key, (multimodalUsagePerUser.get(key) ?? 0) + 1)
  multimodalUsageGlobal.set(current, (multimodalUsageGlobal.get(current) ?? 0) + 1)
}

// --- Observabilitas -------------------------------------------------------------
type MultimodalOutcome = 'success' | 'failure' | 'skipped'
type MultimodalReason = 'primary' | 'disabled' | 'no-cookies' | 'cap' | 'invalid-media'

function logMultimodalAttempt(
  outcome: MultimodalOutcome,
  reason: MultimodalReason,
  startedAt: number,
  mediaClass: MultimodalMediaClass,
  refs: number,
  kind?: string,
): void {
  const latencyMs = Math.max(0, Date.now() - startedAt)
  const line =
    `[multimodal] attempt engine=multimodal-cookies outcome=${outcome} reason=${reason} ` +
    `latencyMs=${latencyMs} refs=${refs} media=${mediaClass}` +
    (kind ? ` kind=${kind}` : '')
  if (outcome === 'failure') console.warn(line)
  else console.info(line)
}

// --- Runner default (pola gemini-image-service) ---------------------------------
const defaultRunner: MultimodalRunner = (input) =>
  new Promise<MultimodalRunnerOutput>((resolve, reject) => {
    const child = spawn(input.python, [input.scriptPath], {
      env: { ...process.env, ...input.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let settled = false
    let killTimer: NodeJS.Timeout | undefined

    const hardTimer = setTimeout(() => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000)
      killTimer.unref?.()
      if (!settled) {
        settled = true
        reject(new MultimodalMediaError('timeout', 'Multimodal sidecar timed out.'))
      }
    }, input.timeoutMs)
    hardTimer.unref?.()

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 1_000_000) stdout += chunk
    })
    // stderr sengaja dibuang (bisa memuat detail request dari library).
    child.stderr.resume()

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(hardTimer)
      if (killTimer) clearTimeout(killTimer)
      if (settled) return
      settled = true
      if (err.code === 'ENOENT') {
        reject(new MultimodalMediaError('dependency', 'Python interpreter for multimodal sidecar not found.'))
      } else {
        reject(new MultimodalMediaError('unknown', 'Multimodal sidecar failed to start.'))
      }
    })

    child.on('close', (exitCode) => {
      clearTimeout(hardTimer)
      if (killTimer) clearTimeout(killTimer)
      if (settled) return
      settled = true
      resolve({ stdout, exitCode })
    })

    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input.payload))
  })

const SIDECAR_ERROR_KINDS = new Set<string>([
  'auth',
  'limit',
  'timeout',
  'refusal',
  'dependency',
  'invalid-media',
  'unknown',
])

/**
 * Satu percobaan pemahaman media lewat cookies. Melempar
 * MultimodalMediaError terstruktur untuk SEMUA kegagalan (termasuk
 * disabled/no-cookies/cap sebelum spawn) supaya pemanggil memutuskan
 * fallback (gambar) atau pesan jujur (media lain) dari kind-nya.
 */
export async function describeMediaWithCookies(
  options: DescribeMediaWithCookiesOptions,
): Promise<DescribeMediaWithCookiesResult> {
  const env = options.env ?? process.env
  const startedAt = Date.now()
  const refs = options.files.length

  if (!isMultimodalCookiesPrimaryEnabled(env)) {
    logMultimodalAttempt('skipped', 'disabled', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('disabled', 'Multimodal cookies path is disabled.')
  }

  const cookiesPath = resolveGeminiImageCookiesPath({ cookiesPath: options.cookiesPath, env })
  // Hanya cek keberadaan file; isinya tidak dibaca di TypeScript.
  if (!fs.existsSync(cookiesPath)) {
    logMultimodalAttempt('skipped', 'no-cookies', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('no-cookies', 'Multimodal cookies file not found.')
  }

  // Validasi file sebelum cap/spawn: format tak didukung tidak boleh
  // membakar cap maupun kredit.
  if (refs === 0 || refs > MULTIMODAL_MAX_FILES) {
    logMultimodalAttempt('skipped', 'invalid-media', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('invalid-media', 'Unsupported number of media files.')
  }
  let totalBytes = 0
  const extensions: string[] = []
  for (const file of options.files) {
    if (!file.buffer || file.buffer.length === 0 || file.buffer.length > MULTIMODAL_MAX_BYTES_EACH) {
      logMultimodalAttempt('skipped', 'invalid-media', startedAt, options.mediaClass, refs)
      throw new MultimodalMediaError('invalid-media', 'Media file size is not supported.')
    }
    totalBytes += file.buffer.length
    const ext = extensionForFile(file)
    if (!ext) {
      logMultimodalAttempt('skipped', 'invalid-media', startedAt, options.mediaClass, refs)
      throw new MultimodalMediaError('invalid-media', 'Media format is not supported.')
    }
    extensions.push(ext)
  }
  if (totalBytes > MULTIMODAL_MAX_BYTES_TOTAL) {
    logMultimodalAttempt('skipped', 'invalid-media', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('invalid-media', 'Media files are too large in total.')
  }

  const now = options.now ? options.now() : new Date()
  const capPerUser = resolveMultimodalCapPerUser(env)
  const capGlobal = resolveMultimodalCapGlobal(env)
  if (capPerUser > 0 && peekMultimodalUsage(options.userKey, now) >= capPerUser) {
    logMultimodalAttempt('skipped', 'cap', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('cap', 'Multimodal per-user cap reached for this window.')
  }
  if (capGlobal > 0 && peekMultimodalGlobalUsage(now) >= capGlobal) {
    logMultimodalAttempt('skipped', 'cap', startedAt, options.mediaClass, refs)
    throw new MultimodalMediaError('cap', 'Multimodal global cap reached for this window.')
  }

  const timeoutMs = options.timeoutMs ?? MULTIMODAL_DEFAULT_TIMEOUT_MS
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allybot-multimodal-'))
  try {
    fs.chmodSync(tempDir, 0o700)
    const mediaPaths = options.files.map((file, index) => {
      const mediaPath = path.join(tempDir, `media-${index}${extensions[index]}`)
      fs.writeFileSync(mediaPath, file.buffer, { mode: 0o600 })
      return mediaPath
    })

    // Hitung hanya percobaan yang benar-benar dikirim ke sidecar.
    recordMultimodalAttempt(options.userKey, now)
    const runner = options.runner ?? defaultRunner
    let output: MultimodalRunnerOutput
    try {
      output = await runner({
        // Venv yang sama dengan sidecar image (gemini-webapi terpasang).
        python: env.GEMINI_IMAGE_PYTHON?.trim() || 'python3',
        scriptPath: resolveMultimodalSidecarPath(env),
        payload: {
          prompt: options.prompt,
          mediaPaths,
          cookiesPath,
          timeoutSeconds: Math.max(5, Math.ceil(timeoutMs / 1000) - 5),
        },
        timeoutMs,
        env,
      })
    } catch (err) {
      const kind = err instanceof MultimodalMediaError ? err.kind : 'unknown'
      logMultimodalAttempt('failure', 'primary', startedAt, options.mediaClass, refs, kind)
      throw err instanceof MultimodalMediaError
        ? err
        : new MultimodalMediaError('unknown', 'Multimodal sidecar failed.')
    }

    const lastLine = output.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .pop()
    let parsed: unknown
    try {
      parsed = lastLine ? JSON.parse(lastLine) : undefined
    } catch {
      parsed = undefined
    }
    if (!parsed || typeof parsed !== 'object') {
      logMultimodalAttempt('failure', 'primary', startedAt, options.mediaClass, refs, 'unknown')
      throw new MultimodalMediaError(
        'unknown',
        `Multimodal sidecar returned no structured result (exit ${output.exitCode ?? 'unknown'}).`,
      )
    }

    const result = parsed as { ok?: unknown; text?: unknown; model?: unknown; errorKind?: unknown; message?: unknown }
    if (result.ok !== true) {
      const kind =
        typeof result.errorKind === 'string' && SIDECAR_ERROR_KINDS.has(result.errorKind)
          ? (result.errorKind as MultimodalErrorKind)
          : 'unknown'
      const message =
        typeof result.message === 'string' && result.message.trim()
          ? result.message.trim().slice(0, 300)
          : 'Multimodal media understanding failed.'
      logMultimodalAttempt('failure', 'primary', startedAt, options.mediaClass, refs, kind)
      throw new MultimodalMediaError(kind, message)
    }

    const text = typeof result.text === 'string' ? result.text.trim() : ''
    if (!text) {
      logMultimodalAttempt('failure', 'primary', startedAt, options.mediaClass, refs, 'refusal')
      throw new MultimodalMediaError('refusal', 'Multimodal sidecar returned empty text.')
    }

    logMultimodalAttempt('success', 'primary', startedAt, options.mediaClass, refs)
    return {
      text: text.slice(0, 12_000),
      ...(typeof result.model === 'string' && result.model ? { model: result.model } : {}),
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}
