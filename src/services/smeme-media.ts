import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { STICKER_CROP_FILTER } from '../media.js'
import { analyzeVideoFileSmartCrop, explicitCropFilter } from './smart-crop.js'
import { buildSoundStickerAssets, SOUND_STICKER_MAX_DURATION_SEC } from './sound-sticker.js'
import { VisualCardService } from './visual-card-service.js'

const execFileAsync = promisify(execFile)

/** Batas ukuran stiker animasi WhatsApp. */
export const SMEME_ANIMATED_MAX_BYTES = 500 * 1024
/** Video/GIF/stiker animasi dipotong maksimal segini untuk stiker meme. */
export const SMEME_ANIMATED_MAX_DURATION_SEC = 6
/** Audio/VN dipotong maksimal segini (sama dengan !saudio). */
export const SMEME_AUDIO_MAX_DURATION_SEC = SOUND_STICKER_MAX_DURATION_SEC

const ANIMATED_PRESETS = [
  { fps: 10, quality: 45 },
  { fps: 8, quality: 32 },
  { fps: 6, quality: 22 },
  { fps: 5, quality: 14 },
] as const

/** Error smeme dengan pesan yang aman ditampilkan apa adanya ke user. */
export class SmemeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SmemeError'
  }
}

function execFfmpeg(args: readonly string[], timeoutMs = 30_000): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('ffmpeg', ['-hide_banner', '-y', ...args], {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  })
}

export function isAnimatedWebp(buffer: Buffer): boolean {
  return buffer.includes('ANIM') && buffer.includes('ANMF')
}

/**
 * Render stiker animasi berteks dari video/GIF/WebP animasi: overlay PNG
 * teks ditempel di setiap frame. Preset diturunkan bertahap (fps/kualitas)
 * sampai hasil <= 500 KB. Gagal total = SmemeError jujur — TIDAK ada
 * fallback stiker polos tanpa teks (keluhan 13 Des 2026: teks hilang
 * diam-diam).
 */
export async function renderSmemeAnimatedSticker(input: {
  readonly buffer: Buffer
  readonly extension: 'mp4' | 'gif' | 'webp'
  readonly overlayPng: Buffer
  readonly autocrop?: boolean
}): Promise<Buffer> {
  const autocrop = input.autocrop !== false
  const workDir = await mkdtemp(join(tmpdir(), 'allybot-smeme-'))
  try {
    const inPath = join(workDir, `in.${input.extension}`)
    const overlayPath = join(workDir, 'overlay.png')
    const outPath = join(workDir, 'out.webp')
    await Promise.all([writeFile(inPath, input.buffer), writeFile(overlayPath, input.overlayPng)])

    // Smart crop: satu frame tengah dianalisis; gagal → center (null).
    const smartWindow = autocrop ? await analyzeVideoFileSmartCrop(inPath).catch(() => null) : null

    let lastError: unknown
    for (const preset of ANIMATED_PRESETS) {
      const baseFilter = autocrop && smartWindow
        ? `[0:v]fps=${preset.fps},${explicitCropFilter(smartWindow)},scale=512:512,format=rgba[base]`
        : autocrop
          ? `[0:v]fps=${preset.fps},${STICKER_CROP_FILTER},scale=512:512,format=rgba[base]`
          : `[0:v]fps=${preset.fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0.0,format=rgba[base]`
      try {
        await execFfmpeg([
          '-i', inPath,
          '-loop', '1',
          '-i', overlayPath,
          '-t', String(SMEME_ANIMATED_MAX_DURATION_SEC),
          '-filter_complex', `${baseFilter};[base][1:v]overlay=0:0:shortest=1[v]`,
          '-map', '[v]',
          '-an',
          '-c:v', 'libwebp_anim',
          '-lossless', '0',
          '-compression_level', '4',
          '-q:v', String(preset.quality),
          '-loop', '0',
          '-f', 'webp',
          outPath,
        ])
      } catch (error) {
        lastError = error
        continue
      }
      const candidate = await readFile(outPath).catch(() => null)
      if (!candidate || candidate.length === 0) continue
      if (!isAnimatedWebp(candidate)) {
        lastError = new Error('hasil ffmpeg bukan WebP animasi')
        continue
      }
      if (candidate.length <= SMEME_ANIMATED_MAX_BYTES) return candidate
      lastError = new SmemeError(
        `Hasil stiker animasi masih ${Math.round(candidate.length / 1024)} KB, di atas batas WhatsApp 500 KB walau kualitas sudah diturunkan. Coba video/GIF yang lebih pendek atau lebih sederhana ya~ (durasi dipotong maks ${SMEME_ANIMATED_MAX_DURATION_SEC} detik)`,
      )
    }
    if (lastError instanceof SmemeError) throw lastError
    throw new SmemeError(
      `Gagal menempel teks ke video/GIF ini, jadi stiker tidak dikirim tanpa teks. Coba file lain atau yang lebih pendek ya~ (durasi dipotong maks ${SMEME_ANIMATED_MAX_DURATION_SEC} detik)`,
    )
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

export interface SmemeAudioStickerResult {
  /** WebP 512x512 waveform berteks atas|bawah (belum EXIF). */
  readonly stickerBuffer: Buffer
  /** Opus OGG, maks 10 detik. */
  readonly audioBuffer: Buffer
  readonly durationSeconds: number
}

/**
 * Stiker bersuara berteks dari audio/VN: visual = waveform di tengah kartu
 * gelap + teks atas|bawah, audio = opus maks 10 detik lewat jalur
 * buildSoundStickerAssets yang sama dengan !saudio.
 */
export async function buildSmemeAudioSticker(input: {
  readonly audioBuffer: Buffer
  readonly topText: string
  readonly bottomText: string
  readonly sizePercent?: number
}): Promise<SmemeAudioStickerResult> {
  const workDir = await mkdtemp(join(tmpdir(), 'allybot-smeme-audio-'))
  try {
    const audioPath = join(workDir, 'in.audio')
    const waveformPath = join(workDir, 'waveform.png')
    await writeFile(audioPath, input.audioBuffer)
    try {
      await execFfmpeg([
        '-i', audioPath,
        '-t', String(SMEME_AUDIO_MAX_DURATION_SEC),
        '-filter_complex',
        '[0:a]aformat=channel_layouts=mono,showwavespic=s=512x256:colors=0xA78BFA:scale=sqrt[fg];' +
          'color=s=512x512:color=0x111827[bg];[bg][fg]overlay=0:128:format=auto[v]',
        '-map', '[v]',
        '-frames:v', '1',
        waveformPath,
      ])
    } catch {
      throw new SmemeError('Audio/VN ini tidak bisa dibaca, jadi stiker bersuara berteks tidak dibuat. Coba VN/audio lain ya~')
    }
    const waveformPng = await readFile(waveformPath).catch(() => null)
    if (!waveformPng || waveformPng.length === 0) {
      throw new SmemeError('Audio/VN ini tidak bisa dibaca, jadi stiker bersuara berteks tidak dibuat. Coba VN/audio lain ya~')
    }

    const stickerWebp = await VisualCardService.renderSmemeStatic(
      waveformPng,
      input.topText,
      input.bottomText,
      input.sizePercent ?? 50,
      false,
    )

    let built
    try {
      built = await buildSoundStickerAssets({
        visualBuffer: stickerWebp,
        visualKind: 'image',
        audioBuffer: input.audioBuffer,
        audioKind: 'audio',
        autocrop: false,
      })
    } catch {
      throw new SmemeError('Audio/VN ini tidak punya suara yang bisa diproses. Coba VN/audio lain ya~')
    }
    return {
      stickerBuffer: built.stickerBuffer,
      audioBuffer: built.audioBuffer,
      durationSeconds: built.durationSeconds,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
