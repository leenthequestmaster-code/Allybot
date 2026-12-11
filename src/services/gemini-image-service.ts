/**
 * Jalur generation gambar utama: permukaan web gemini.google.com/image
 * (Nano Banana 3) lewat sidecar Python milik kita
 * (scripts/gemini-image/gemini_image_sidecar.py), child process per request.
 *
 * Alasan sidecar Python, bukan port TypeScript: protokol BardChatUi +
 * TLS fingerprint curl_cffi sulit ditiru di Node, dan library gemini-webapi
 * terawat komunitas. Bukan daemon HTTP/systemd: deploy lebih sederhana,
 * kegagalan terisolasi per request, tidak ada port baru.
 *
 * Cookies tidak pernah dibaca isinya di sisi TypeScript (hanya existsSync),
 * tidak pernah di-log; prompt dan JID juga tidak pernah di-log di sini.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ImageAspectRatio } from '../framework/contracts.js'

// Satu sumber kebenaran rasio native di contracts; alias ini dipertahankan
// untuk pemanggil lama.
export type GeminiImageAspectRatio = ImageAspectRatio

export type GeminiImageErrorKind =
  | 'auth'
  | 'limit'
  | 'timeout'
  | 'refusal'
  | 'dependency'
  | 'unknown'
  | 'disabled'
  | 'no-cookies'
  | 'invalid-reference'

export class GeminiImageError extends Error {
  readonly kind: GeminiImageErrorKind

  constructor(kind: GeminiImageErrorKind, message: string) {
    super(message)
    this.name = 'GeminiImageError'
    this.kind = kind
  }
}

export interface GeminiImageSidecarPayload {
  readonly prompt: string
  readonly aspectRatio?: GeminiImageAspectRatio
  readonly transparent?: boolean
  readonly referencePaths: readonly string[]
  readonly outputPath: string
  readonly cookiesPath: string
  readonly timeoutSeconds: number
}

export interface GeminiImageRunnerInput {
  readonly python: string
  readonly scriptPath: string
  readonly payload: GeminiImageSidecarPayload
  readonly timeoutMs: number
  readonly env: NodeJS.ProcessEnv
}

export interface GeminiImageRunnerOutput {
  readonly stdout: string
  readonly exitCode: number | null
}

/** Runner bisa disuntik untuk tes hermetik (mock child process). */
export type GeminiImageRunner = (input: GeminiImageRunnerInput) => Promise<GeminiImageRunnerOutput>

export interface GeminiImageOptions {
  readonly prompt: string
  readonly negativePrompt?: string
  readonly aspectRatio?: GeminiImageAspectRatio
  readonly transparent?: boolean
  readonly imageBuffer?: Buffer
  readonly imageBuffers?: readonly Buffer[]
  readonly cookiesPath?: string
  readonly timeoutMs?: number
  readonly runner?: GeminiImageRunner
  readonly env?: NodeJS.ProcessEnv
}

export interface GeminiImageResult {
  readonly buffer: Buffer
  readonly mimeType: string
  readonly model?: string
}

export const GEMINI_IMAGE_DEFAULT_COOKIES_PATH = './data/gemini-image-cookies.json'
export const GEMINI_IMAGE_MAX_REFERENCES = 14

const KILL_SWITCH_OFF_VALUES = new Set(['0', 'false', 'off', 'no'])

/** Kill switch GEMINI_IMAGE_PRIMARY=0/false/off/no mematikan jalur ini. */
export function isGeminiImagePrimaryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.GEMINI_IMAGE_PRIMARY?.trim().toLowerCase()
  if (!raw) return true
  return !KILL_SWITCH_OFF_VALUES.has(raw)
}

export function resolveGeminiImageCookiesPath(
  options: { readonly cookiesPath?: string; readonly env?: NodeJS.ProcessEnv } = {},
): string {
  const env = options.env ?? process.env
  return options.cookiesPath ?? env.GEMINI_IMAGE_COOKIES_PATH?.trim() ?? GEMINI_IMAGE_DEFAULT_COOKIES_PATH
}

export function resolveGeminiImageSidecarPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GEMINI_IMAGE_SIDECAR_PATH?.trim()
  if (override) return override
  // src/services/*.ts (vitest) dan dist/services/*.js sama-sama dua level
  // di bawah root repo, jadi ../../scripts/... benar di kedua mode.
  return fileURLToPath(new URL('../../scripts/gemini-image/gemini_image_sidecar.py', import.meta.url))
}

export function sniffImageMimeType(buffer: Buffer): string | undefined {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) {
    return 'image/gif'
  }
  return undefined
}

/** Dimensi piksel dari header PNG/JPEG/WebP/GIF; undefined bila tak terbaca. */
export function sniffImageDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  const mime = sniffImageMimeType(buffer)
  try {
    if (mime === 'image/png' && buffer.length >= 24) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    }
    if (mime === 'image/gif' && buffer.length >= 10) {
      return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
    }
    if (mime === 'image/jpeg') {
      let offset = 2
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) return undefined
        const marker = buffer[offset + 1]
        const length = buffer.readUInt16BE(offset + 2)
        // SOF0..SOF15 kecuali DHT/JPG/DAC memuat tinggi+lebar.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) }
        }
        offset += 2 + length
      }
      return undefined
    }
    if (mime === 'image/webp' && buffer.length >= 30) {
      const chunk = buffer.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X') {
        return {
          width: 1 + buffer.readUIntLE(24, 3),
          height: 1 + buffer.readUIntLE(27, 3),
        }
      }
      if (chunk === 'VP8L' && buffer.length >= 25) {
        const bits = buffer.readUInt32LE(21)
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
      }
      if (chunk === 'VP8 ' && buffer.length >= 30) {
        return {
          width: buffer.readUInt16LE(26) & 0x3fff,
          height: buffer.readUInt16LE(28) & 0x3fff,
        }
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

const NATIVE_ASPECTS: ReadonlyArray<{ ratio: GeminiImageAspectRatio; value: number }> = [
  { ratio: '9:16', value: 9 / 16 },
  { ratio: '3:4', value: 3 / 4 },
  { ratio: '1:1', value: 1 },
  { ratio: '4:3', value: 4 / 3 },
  { ratio: '16:9', value: 16 / 9 },
]

/**
 * Aspect native terdekat dari dimensi referensi pertama. Edit gambar tanpa
 * aspect eksplisit sebelumnya mengirim inner[55]=[[65]] + aspect null;
 * pemakaian referensi terverifikasi skill selalu menyertakan aspect yang
 * cocok dengan gambar sumber, jadi turunkan dari referensinya.
 */
export function deriveAspectRatioFromReference(buffer: Buffer): GeminiImageAspectRatio | undefined {
  const dims = sniffImageDimensions(buffer)
  if (!dims || dims.width <= 0 || dims.height <= 0) return undefined
  const value = dims.width / dims.height
  let best = NATIVE_ASPECTS[0]
  for (const candidate of NATIVE_ASPECTS) {
    if (Math.abs(Math.log(value / candidate.value)) < Math.abs(Math.log(value / best.value))) {
      best = candidate
    }
  }
  return best.ratio
}

function extensionForMimeType(mimeType: string | undefined): string {
  switch (mimeType) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    default:
      return '.bin'
  }
}

/**
 * Prompt shaping khusus jalur gemini-image (tidak mengubah jalur lain):
 * - negatif diteruskan sebagai kalimat semantik, bukan "Avoid: ...";
 * - transparansi memakai wording alpha eksplisit;
 * - referensi >1 disebutkan jumlahnya + satu tugas per referensi.
 */
export function buildGeminiImagePrompt(options: {
  readonly prompt: string
  readonly negativePrompt?: string
  readonly transparent?: boolean
  readonly referenceCount?: number
}): string {
  const parts: string[] = []
  const base = options.prompt.trim()
  if (base) parts.push(base.endsWith('.') ? base : `${base}.`)

  const referenceCount = options.referenceCount ?? 0
  if (referenceCount === 1) {
    // Template edit terverifikasi: sebut gambar terlampir + jaga sisanya.
    parts.push(
      'Using the provided image, apply only the change described above. ' +
        'Keep everything else exactly the same, preserving the original style, lighting, and composition.',
    )
  }
  if (referenceCount > 1) {
    parts.push(
      `Use all ${referenceCount} reference images, with one clear task for each reference image.`,
    )
  }

  if (options.transparent) {
    parts.push(
      'The subject should be isolated on a transparent background with a true alpha channel, ' +
        'with zero white outline, zero glow, and zero drop shadow.',
    )
  }

  const negative = options.negativePrompt?.trim().replace(/\.+$/, '')
  if (negative) {
    parts.push(`The scene should be free of: ${negative}.`)
  }

  return parts.join(' ')
}

const defaultRunner: GeminiImageRunner = (input) =>
  new Promise<GeminiImageRunnerOutput>((resolve, reject) => {
    const child = spawn(input.python, [input.scriptPath], {
      // Merge supaya env parsial dari pemanggil tidak menghilangkan PATH/HOME.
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
        reject(new GeminiImageError('timeout', 'Gemini image sidecar timed out.'))
      }
    }, input.timeoutMs)
    hardTimer.unref?.()

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      // Cap stdout: sidecar hanya boleh mengeluarkan satu baris JSON.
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
        reject(new GeminiImageError('dependency', 'Python interpreter for gemini-image sidecar not found.'))
      } else {
        reject(new GeminiImageError('unknown', 'Gemini image sidecar failed to start.'))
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

const SIDECAR_ERROR_KINDS = new Set<string>(['auth', 'limit', 'timeout', 'refusal', 'dependency', 'unknown', 'invalid-reference'])

export async function generateGeminiImage(options: GeminiImageOptions): Promise<GeminiImageResult> {
  const env = options.env ?? process.env
  if (!isGeminiImagePrimaryEnabled(env)) {
    throw new GeminiImageError('disabled', 'Gemini image primary path is disabled.')
  }

  const cookiesPath = resolveGeminiImageCookiesPath({ cookiesPath: options.cookiesPath, env })
  // Hanya cek keberadaan file; isinya tidak dibaca di TypeScript.
  if (!fs.existsSync(cookiesPath)) {
    throw new GeminiImageError('no-cookies', 'Gemini image cookies file not found.')
  }

  const referenceBuffers: Buffer[] = []
  if (options.imageBuffers && options.imageBuffers.length > 0) {
    for (const buffer of options.imageBuffers) {
      if (buffer && buffer.length > 0) referenceBuffers.push(buffer)
    }
  } else if (options.imageBuffer && options.imageBuffer.length > 0) {
    referenceBuffers.push(options.imageBuffer)
  }
  const references = referenceBuffers.slice(0, GEMINI_IMAGE_MAX_REFERENCES)
  // Referensi bukan gambar (mime tak dikenal) akan ter-upload sebagai
  // application/octet-stream dan server menjawab error generik; tolak
  // eksplisit supaya fallback + pesan user bisa jujur soal kelasnya.
  for (const buffer of references) {
    if (!sniffImageMimeType(buffer)) {
      throw new GeminiImageError('invalid-reference', 'Reference image format is not supported.')
    }
  }
  const aspectRatio =
    options.aspectRatio ?? (references.length > 0 ? deriveAspectRatioFromReference(references[0]) : undefined)

  const timeoutMs = options.timeoutMs ?? 90_000
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allybot-gemini-image-'))
  try {
    fs.chmodSync(tempDir, 0o700)
    const referencePaths = references.map((buffer, index) => {
      const refPath = path.join(tempDir, `reference-${index}${extensionForMimeType(sniffImageMimeType(buffer))}`)
      fs.writeFileSync(refPath, buffer, { mode: 0o600 })
      return refPath
    })
    const outputPath = path.join(tempDir, 'output.img')

    const payload: GeminiImageSidecarPayload = {
      prompt: buildGeminiImagePrompt({
        prompt: options.prompt,
        negativePrompt: options.negativePrompt,
        transparent: options.transparent,
        referenceCount: references.length,
      }),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(options.transparent ? { transparent: true } : {}),
      referencePaths,
      outputPath,
      cookiesPath,
      // Timeout internal sidecar sedikit di bawah timeout keras TS.
      timeoutSeconds: Math.max(5, Math.ceil(timeoutMs / 1000) - 5),
    }

    const runner = options.runner ?? defaultRunner
    const { stdout, exitCode } = await runner({
      python: env.GEMINI_IMAGE_PYTHON?.trim() || 'python3',
      scriptPath: resolveGeminiImageSidecarPath(env),
      payload,
      timeoutMs,
      env,
    })

    const lastLine = stdout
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
      throw new GeminiImageError(
        'unknown',
        `Gemini image sidecar returned no structured result (exit ${exitCode ?? 'unknown'}).`,
      )
    }

    const result = parsed as { ok?: unknown; model?: unknown; errorKind?: unknown; message?: unknown }
    if (result.ok !== true) {
      const kind =
        typeof result.errorKind === 'string' && SIDECAR_ERROR_KINDS.has(result.errorKind)
          ? (result.errorKind as GeminiImageErrorKind)
          : 'unknown'
      const message =
        typeof result.message === 'string' && result.message.trim()
          ? result.message.trim().slice(0, 300)
          : 'Gemini image generation failed.'
      throw new GeminiImageError(kind, message)
    }

    if (!fs.existsSync(outputPath)) {
      throw new GeminiImageError('unknown', 'Gemini image sidecar reported success without an output file.')
    }
    const buffer = fs.readFileSync(outputPath)
    if (buffer.length === 0) {
      throw new GeminiImageError('unknown', 'Gemini image sidecar produced an empty output file.')
    }
    const mimeType = sniffImageMimeType(buffer)
    if (!mimeType) {
      throw new GeminiImageError('unknown', 'Gemini image sidecar produced an unrecognized image format.')
    }
    return {
      buffer,
      mimeType,
      ...(typeof result.model === 'string' && result.model ? { model: result.model } : {}),
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}
