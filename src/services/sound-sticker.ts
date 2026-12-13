import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { STICKER_CROP_FILTER } from '../media.js'
import { analyzeImageBufferSmartCrop, analyzeVideoFileSmartCrop, explicitCropFilter, type SmartCropWindow } from './smart-crop.js'

const execFileAsync = promisify(execFile)

export const SOUND_STICKER_MAX_DURATION_SEC = 10
export const SOUND_STICKER_MAX_WEBP_BYTES = 500 * 1024

export interface SoundStickerBuildResult {
  readonly stickerBuffer: Buffer
  readonly audioBuffer: Buffer
  readonly isAnimated: boolean
  readonly durationSeconds: number
}

function execFfmpeg(args: readonly string[], timeoutMs = 25_000): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('ffmpeg', ['-hide_banner', '-y', ...args], {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  })
}

export function soundStickerVideoFilter(fps: number, autocrop: boolean, window?: SmartCropWindow | null): string {
  if (autocrop && window) return `fps=${fps},${explicitCropFilter(window)},scale=512:512,format=rgba`
  return autocrop
    ? `fps=${fps},${STICKER_CROP_FILTER},scale=512:512,format=rgba`
    : `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`
}

export function soundStickerImageFilter(autocrop: boolean, window?: SmartCropWindow | null): string {
  if (autocrop && window) return `${explicitCropFilter(window)},scale=512:512,format=rgba`
  return autocrop
    ? `${STICKER_CROP_FILTER},scale=512:512,format=rgba`
    : 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba'
}

export async function buildSoundStickerAssets(input: {
  readonly visualBuffer: Buffer
  readonly visualKind: 'video' | 'image' | 'sticker'
  readonly audioBuffer?: Buffer
  readonly audioKind?: 'audio' | 'video'
  // Default true: tanpa opsi, visual di-crop tengah ke 1:1.
  readonly autocrop?: boolean
}): Promise<SoundStickerBuildResult> {
  const autocrop = input.autocrop !== false
  const workDir = await mkdtemp(join(tmpdir(), 'allybot-saudio-'))
  try {
    const visualExt = input.visualKind === 'video' ? 'mp4' : input.visualKind === 'sticker' ? 'webp' : 'png'
    const visualPath = join(workDir, `visual.${visualExt}`)
    await writeFile(visualPath, input.visualBuffer)

    const audioSourceBuffer = input.audioBuffer ?? input.visualBuffer
    const audioExt = (input.audioKind ?? (input.visualKind === 'video' ? 'video' : 'audio')) === 'video' ? 'mp4' : 'ogg'
    const audioSourcePath = input.audioBuffer ? join(workDir, `audio_src.${audioExt}`) : visualPath
    if (input.audioBuffer) {
      await writeFile(audioSourcePath, audioSourceBuffer)
    }

    const outAudioPath = join(workDir, 'out.ogg')
    let audioStderr = ''
    try {
      const res = await execFfmpeg([
        '-i', audioSourcePath,
        '-t', String(SOUND_STICKER_MAX_DURATION_SEC),
        '-vn',
        '-c:a', 'libopus',
        '-b:a', '32k',
        '-ar', '48000',
        '-ac', '1',
        '-f', 'ogg',
        outAudioPath,
      ])
      audioStderr = res.stderr || ''
    } catch {
      throw new Error('Media tidak memiliki trek audio yang bisa diproses.')
    }

    const outAudioBuffer = await readFile(outAudioPath)
    if (outAudioBuffer.length === 0) {
      throw new Error('Audio hasil konversi kosong.')
    }

    const timeMatches = [...audioStderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
    const lastMatch = timeMatches[timeMatches.length - 1]
    const parsedSec = lastMatch
      ? Number(lastMatch[1]) * 3600 + Number(lastMatch[2]) * 60 + Number(lastMatch[3])
      : 5
    const durationSeconds = Math.max(1, Math.min(SOUND_STICKER_MAX_DURATION_SEC, Math.round(parsedSec || 5)))

    // Smart crop: analisis konten sekali, gagal/ragu → center (null).
    // Video: frame tengah file; gambar: buffer langsung. Stiker mentah
    // tidak lewat filter, jadi tidak perlu analisis.
    const smartWindow: SmartCropWindow | null = !autocrop || input.visualKind === 'sticker'
      ? null
      : input.visualKind === 'video'
        ? await analyzeVideoFileSmartCrop(visualPath).catch(() => null)
        : await analyzeImageBufferSmartCrop(input.visualBuffer).catch(() => null)

    const outWebpPath = join(workDir, 'out.webp')
    const isVideoVisual = input.visualKind === 'video'
    let stickerBuffer: Buffer | undefined

    if (isVideoVisual) {
      const presets = [
        { fps: 12, quality: 60 },
        { fps: 10, quality: 45 },
        { fps: 8, quality: 32 },
      ]
      for (const preset of presets) {
        await execFfmpeg([
          '-i', visualPath,
          '-t', String(Math.min(durationSeconds, 8)),
          '-an',
          '-vf', soundStickerVideoFilter(preset.fps, autocrop, smartWindow),
          '-c:v', 'libwebp_anim',
          '-loop', '0',
          '-preset', 'default',
          '-q:v', String(preset.quality),
          outWebpPath,
        ])
        const candidate = await readFile(outWebpPath)
        stickerBuffer = candidate
        if (candidate.length <= SOUND_STICKER_MAX_WEBP_BYTES) break
      }
    } else if (input.visualKind === 'sticker') {
      stickerBuffer = input.visualBuffer
    } else {
      await execFfmpeg([
        '-i', visualPath,
        '-vf', soundStickerImageFilter(autocrop, smartWindow),
        '-c:v', 'libwebp',
        '-q:v', '75',
        outWebpPath,
      ])
      stickerBuffer = await readFile(outWebpPath)
    }

    if (!stickerBuffer || stickerBuffer.length === 0) {
      throw new Error('Gagal menghasilkan stiker WebP.')
    }

    return {
      stickerBuffer,
      audioBuffer: outAudioBuffer,
      isAnimated: isVideoVisual || (input.visualKind === 'sticker' && (input.visualBuffer.includes('ANIM') || input.visualBuffer.includes('ANMF'))),
      durationSeconds,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

export function patchSoundStickerProtobuf(protoRoot: unknown): void {
  const root = protoRoot as {
    Message?: {
      __audioStickerPatched?: boolean
      encode?: (message: Record<string, unknown>, writer?: unknown) => { uint32: (tag: number) => { fork: () => unknown } }
      fromObject?: (obj: Record<string, unknown>) => Record<string, unknown>
      StickerMessage?: {
        encode?: (message: Record<string, unknown>, writer?: unknown) => { uint32: (tag: number) => { fork: () => unknown } }
        fromObject?: (obj: Record<string, unknown>) => Record<string, unknown>
      }
      AudioMessage?: {
        encode?: (message: Record<string, unknown>, writer: unknown) => { ldelim: () => void }
        fromObject?: (obj: Record<string, unknown>) => unknown
      }
      FutureProofMessage?: {
        encode?: (message: Record<string, unknown>, writer: unknown) => { ldelim: () => void }
      }
    }
  }

  const Msg = root?.Message
  if (!Msg || Msg.__audioStickerPatched) return

  if (Msg.StickerMessage && typeof Msg.StickerMessage.encode === 'function') {
    const origStickerEncode = Msg.StickerMessage.encode
    Msg.StickerMessage.encode = function patchedStickerEncode(message: Record<string, unknown>, writer?: unknown) {
      const attached = message?.audioMessage
      if (attached) delete message.audioMessage
      const w = origStickerEncode.call(this, message, writer)
      if (attached && Msg.AudioMessage?.encode) {
        message.audioMessage = attached
        Msg.AudioMessage.encode(attached as Record<string, unknown>, w.uint32(210).fork()).ldelim()
      }
      return w
    }
    const origStickerFromObject = Msg.StickerMessage.fromObject
    if (typeof origStickerFromObject === 'function') {
      Msg.StickerMessage.fromObject = function patchedStickerFromObject(obj: Record<string, unknown>) {
        const out = origStickerFromObject.call(this, obj)
        if (obj?.audioMessage) {
          out.audioMessage = Msg.AudioMessage?.fromObject
            ? Msg.AudioMessage.fromObject(obj.audioMessage as Record<string, unknown>)
            : obj.audioMessage
        }
        return out
      }
    }
  }

  if (typeof Msg.encode === 'function') {
    const origMsgEncode = Msg.encode
    Msg.encode = function patchedMsgEncode(message: Record<string, unknown>, writer?: unknown) {
      const wrapper = message?.audioStickerMessage
      if (wrapper) {
        delete message.stickerMessage
        delete message.audioStickerMessage
      }
      const w = origMsgEncode.call(this, message, writer)
      if (wrapper && Msg.FutureProofMessage?.encode) {
        message.audioStickerMessage = wrapper
        Msg.FutureProofMessage.encode(wrapper as Record<string, unknown>, w.uint32(1074).fork()).ldelim()
      }
      return w
    }
  }

  Msg.__audioStickerPatched = true
}

export function generateMessageSecret(): Buffer {
  return randomBytes(32)
}
