import { spawn } from 'node:child_process'
import sharp from 'sharp'
import type { CoreMediaKind } from './framework/contracts.js'
import { analyzeVideoBufferSmartCrop, explicitCropFilter, type SmartCropWindow } from './services/smart-crop.js'

export const MEDIA_TRANSFORM_TIMEOUT_MS = 15_000
export const MEDIA_TRANSFORM_MAX_OUTPUT_BYTES = 512 * 1024
export const MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES = 2 * 1024 * 1024

export type MediaTransformKind = 'sticker' | 'image' | 'gif' | 'audio'

export class MediaTransformError extends Error {
  constructor(readonly code: 'timeout' | 'output_limit' | 'process_failed' | 'unsupported', message: string) {
    super(message)
    this.name = 'MediaTransformError'
  }
}

export interface MediaTransformOptions {
  // Default true: stiker di-crop tengah ke 1:1. `false` = perilaku lama
  // (letterbox: gambar utuh + padding transparan). Hanya dipakai saat
  // target === 'sticker'; target lain mengabaikannya.
  readonly autocrop?: boolean
}

export interface MediaTransformer {
  transform(input: Uint8Array, inputMimeType: string, inputKind: CoreMediaKind, target: MediaTransformKind, options?: MediaTransformOptions): Promise<Uint8Array>
}

export type FfmpegRunner = (args: readonly string[], input: Uint8Array, maxOutputBytes: number, timeoutMs: number) => Promise<Uint8Array>

function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(minimum, Math.min(maximum, Math.floor(value as number)))
}

export function runFfmpeg(args: readonly string[], input: Uint8Array, maxOutputBytes: number, timeoutMs: number): Promise<Uint8Array> {
  const outputLimit = boundedInteger(maxOutputBytes, MEDIA_TRANSFORM_MAX_OUTPUT_BYTES, 1, MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES)
  const timeout = boundedInteger(timeoutMs, MEDIA_TRANSFORM_TIMEOUT_MS, 1_000, MEDIA_TRANSFORM_TIMEOUT_MS)
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    let outputBytes = 0
    let stderrBytes = 0
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const cleanup = (): void => {
      if (timer) clearTimeout(timer)
      child.stdin.removeAllListeners('error')
      child.stdout.removeAllListeners()
      child.stderr.removeAllListeners()
      child.removeAllListeners('error')
      child.removeAllListeners('close')
      try { child.stdin.destroy() } catch {}
      try { child.stdout.destroy() } catch {}
      try { child.stderr.destroy() } catch {}
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      child.kill('SIGKILL')
      reject(error)
    }

    timer = setTimeout(() => fail(new MediaTransformError('timeout', 'media transform timed out')), timeout)
    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length
      if (outputBytes > outputLimit) {
        fail(new MediaTransformError('output_limit', 'media transform output exceeded the limit'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes = Math.min(4_096, stderrBytes + chunk.length)
    })
    child.once('error', () => fail(new MediaTransformError('process_failed', 'media transform process unavailable')))
    child.once('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0 || outputBytes === 0 || chunks.length === 0) {
        reject(new MediaTransformError('process_failed', `media transform failed (${stderrBytes} diagnostic bytes)`))
        return
      }
      resolve(Buffer.concat(chunks, outputBytes))
    })
    child.stdin.once('error', () => fail(new MediaTransformError('process_failed', 'media transform input failed')))
    child.stdin.end(Buffer.from(input))
  })
}

// Crop tengah ke 1:1. Koma di dalam min() HARUS di-escape (\,) karena parser
// filtergraph ffmpeg memotong rantai di koma yang tidak di-escape — tanpa
// escape, filter ini gagal: No such filter: 'ih):min(iw' (regresi PR #56).
// Semua pemanggil ffmpeg memakai argv langsung (tanpa shell), jadi satu
// backslash pada string runtime sudah cukup.
export const STICKER_CROP_FILTER = 'crop=min(iw\\,ih):min(iw\\,ih)'

export function stickerImageFilter(autocrop: boolean, window?: SmartCropWindow | null): string {
  if (autocrop && window) return `${explicitCropFilter(window)},scale=512:512,format=rgba`
  return autocrop
    ? `${STICKER_CROP_FILTER},scale=512:512,format=rgba`
    : 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0.0,format=rgba'
}

export function stickerVideoFilter(autocrop: boolean, window?: SmartCropWindow | null): string {
  if (autocrop && window) return `fps=10,${explicitCropFilter(window)},scale=512:512,format=rgba`
  return autocrop
    ? `fps=10,${STICKER_CROP_FILTER},scale=512:512,format=rgba`
    : 'fps=10,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0.0,format=rgba'
}

function imageToStickerArgs(autocrop = true, window?: SmartCropWindow | null): readonly string[] {
  return [
    '-f', 'image2pipe',
    '-i', 'pipe:0',
    '-frames:v', '1',
    '-vf', stickerImageFilter(autocrop, window),
    '-an',
    '-c:v', 'libwebp',
    '-lossless', '0',
    '-q:v', '75',
    '-compression_level', '4',
    '-f', 'webp',
    'pipe:1',
  ]
}

function stickerToImageArgs(): readonly string[] {
  return [
    '-i', 'pipe:0',
    '-frames:v', '1',
    '-update', '1',
    '-f', 'image2',
    '-vcodec', 'png',
    'pipe:1',
  ]
}

function compressImageArgs(): readonly string[] {
  return [
    '-f', 'image2pipe',
    '-i', 'pipe:0',
    '-frames:v', '1',
    '-vf', 'scale=trunc(iw*0.75/2)*2:trunc(ih*0.75/2)*2',
    '-q:v', '75',
    '-f', 'image2',
    '-vcodec', 'png',
    'pipe:1',
  ]
}

function videoToGifArgs(): readonly string[] {
  return [
    '-i', 'pipe:0',
    '-t', '15',
    '-an',
    '-vf', 'fps=12,scale=480:480:force_original_aspect_ratio=decrease,pad=480:480:(ow-iw)/2:(oh-ih)/2:color=black',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-movflags', 'frag_keyframe+empty_moov',
    '-f', 'mp4',
    'pipe:1',
  ]
}

function videoToStickerArgs(autocrop = true, window?: SmartCropWindow | null): readonly string[] {
  return [
    '-i', 'pipe:0',
    '-t', '6',
    '-vf', stickerVideoFilter(autocrop, window),
    '-an',
    '-c:v', 'libwebp',
    '-lossless', '0',
    '-compression_level', '4',
    '-q:v', '45',
    '-loop', '0',
    '-f', 'webp',
    'pipe:1',
  ]
}

function stickerToGifArgs(): readonly string[] {
  return [
    '-i', 'pipe:0',
    '-an',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-movflags', 'frag_keyframe+empty_moov',
    '-f', 'mp4',
    'pipe:1',
  ]
}

function mediaToAudioArgs(outputFormat: 'ogg' | 'mp3' = 'ogg'): readonly string[] {
  if (outputFormat === 'mp3') {
    return [
      '-i', 'pipe:0',
      '-t', '60',
      '-vn',
      '-ac', '2',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      '-f', 'mp3',
      'pipe:1',
    ]
  }
  return [
    '-i', 'pipe:0',
    '-t', '60',
    '-vn',
    '-ac', '1',
    '-c:a', 'libopus',
    '-f', 'ogg',
    'pipe:1',
  ]
}

export class FfmpegMediaTransformer implements MediaTransformer {
  constructor(
    private readonly runner: FfmpegRunner = runFfmpeg,
    private readonly maxOutputBytes = MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES,
    private readonly timeoutMs = MEDIA_TRANSFORM_TIMEOUT_MS,
  ) {}

  async transform(input: Uint8Array, inputMimeType: string, inputKind: CoreMediaKind, target: MediaTransformKind, options?: MediaTransformOptions): Promise<Uint8Array> {
    if (!input || input.byteLength === 0) {
      return Promise.reject(new MediaTransformError('process_failed', 'empty media input'))
    }
    // Default ON (keputusan Vallen): tanpa options, stiker di-crop.
    const autocrop = options?.autocrop !== false
    const outputLimit = target === 'sticker' ? MEDIA_TRANSFORM_MAX_OUTPUT_BYTES : MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES
    if (target === 'sticker' && (inputKind === 'video' || inputMimeType === 'image/gif')) {
      const window = autocrop
        ? await analyzeVideoBufferSmartCrop(Buffer.from(input)).catch(() => null)
        : null
      return this.runner(videoToStickerArgs(autocrop, window), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'sticker' && inputKind === 'image' && inputMimeType.startsWith('image/')) {
      if (this.runner === runFfmpeg) {
        try {
          const webp = await sharp(Buffer.from(input))
            .resize(512, 512, {
              fit: autocrop ? 'cover' : 'contain',
              // attention = smartcrop libvips: crop mengarah ke subjek,
              // bukan tengah buta. Gagal → catch di bawah → fallback ffmpeg.
              position: autocrop ? 'attention' : undefined,
              background: { r: 0, g: 0, b: 0, alpha: 0 },
            })
            .webp({ quality: 75, effort: 1 })
            .toBuffer()
          const limit = Math.min(this.maxOutputBytes, outputLimit)
          if (webp.byteLength > limit) {
            throw new MediaTransformError('output_limit', 'media output exceeded limit')
          }
          return new Uint8Array(webp)
        } catch (err) {
          if (err instanceof MediaTransformError) throw err
        }
      }
      return this.runner(imageToStickerArgs(autocrop), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'sticker' && inputKind === 'sticker' && inputMimeType === 'image/webp') {
      return Promise.resolve(input)
    }
    if (target === 'image' && inputKind === 'sticker' && inputMimeType === 'image/webp') {
      if (this.runner === runFfmpeg) {
        try {
          const png = await sharp(Buffer.from(input), { page: 0 })
            .png()
            .toBuffer()
          const limit = Math.min(this.maxOutputBytes, outputLimit)
          if (png.byteLength > limit) {
            throw new MediaTransformError('output_limit', 'media output exceeded limit')
          }
          return new Uint8Array(png)
        } catch (err) {
          if (err instanceof MediaTransformError) throw err
        }
      }
      return this.runner(stickerToImageArgs(), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'image' && inputKind === 'image' && inputMimeType.startsWith('image/')) {
      return this.runner(compressImageArgs(), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'gif' && (
      (inputKind === 'video' && inputMimeType.startsWith('video/')) ||
      (inputKind === 'image' && inputMimeType === 'image/gif')
    )) {
      return this.runner(videoToGifArgs(), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'gif' && inputKind === 'sticker' && inputMimeType === 'image/webp') {
      return this.runner(stickerToGifArgs(), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    if (target === 'audio' && (inputKind === 'video' || inputKind === 'audio') && (inputMimeType.startsWith('video/') || inputMimeType.startsWith('audio/'))) {
      return this.runner(mediaToAudioArgs(), input, Math.min(this.maxOutputBytes, outputLimit), this.timeoutMs)
    }
    return Promise.reject(new MediaTransformError('unsupported', 'media type is not supported by this transform'))
  }
}
