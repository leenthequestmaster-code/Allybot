import type { CommandContext, CoreMediaDescriptor, ServiceRegistryLike, WhatsAppMediaSource } from '../contracts.js'
import { FfmpegMediaTransformer, MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES, MEDIA_TRANSFORM_MAX_OUTPUT_BYTES, MediaTransformError, type MediaTransformer } from '../../media.js'
import { setStickerExif } from '../../services/sticker-exif.js'
import { downloadYoutubeJsToFile } from '../../services/youtubejs-fallback.js'
import type { UserStickerSettingsService } from '../../services/user-sticker-settings-service.js'
import { unlink } from 'node:fs/promises'
import { mediaCaption } from '../../services/category-templates.js'

const MEDIA_INPUT_MAX_BYTES = 3 * 1024 * 1024
const MEDIA_VIDEO_INPUT_MAX_BYTES = 10 * 1024 * 1024
const MEDIA_DOWNLOAD_TIMEOUT_MS = 20_000
const MEDIA_COMMAND_COOLDOWN_MS = 3_000

function maxInputBytesFor(descriptor: CoreMediaDescriptor): number {
  return descriptor.kind === 'video' ? MEDIA_VIDEO_INPUT_MAX_BYTES : MEDIA_INPUT_MAX_BYTES
}

export interface MediaPluginOptions {
  readonly transformer?: MediaTransformer
  readonly ytDownloader?: (url: string, kind: 'audio' | 'video') => Promise<{ data: Uint8Array; mimeType: string; fileName: string; kind: 'audio' | 'video' }>
}

function sourceFor(context: CommandContext): { descriptor: CoreMediaDescriptor; source: WhatsAppMediaSource } | undefined {
  if (context.message.media) return { descriptor: context.message.media, source: 'direct' }
  if (context.message.quotedMedia) return { descriptor: context.message.quotedMedia, source: 'quoted' }
  return undefined
}

function safeMediaFailure(error: unknown): string {
  if (error instanceof MediaTransformError && error.code === 'unsupported') return 'Format file ini belum didukung nih, coba file lain ya~ 📂'
  if (error instanceof MediaTransformError && error.code === 'output_limit') return 'Hasilnya terlalu besar untuk dikirim nih~ 📦'
  if (error instanceof MediaTransformError && error.code === 'timeout') return 'Prosesnya terlalu lama nih, coba file yang lebih kecil ya~ ⏳'
  return 'Gagal diproses nih, coba lagi pakai file lain ya~ 🙏'
}

export function getUserStickerSettingsService(services: ServiceRegistryLike): UserStickerSettingsService | undefined {
  try {
    if (!services.has('user-sticker-settings')) return undefined
    return services.get<UserStickerSettingsService>('user-sticker-settings')
  } catch {
    return undefined
  }
}

// Baca setting autocrop pengirim; fail-open ke default ON bila service
// tidak terdaftar, sender tidak diketahui, atau DB error.
export function resolveAutocropEnabled(services: ServiceRegistryLike, senderJid?: string): boolean {
  const settings = getUserStickerSettingsService(services)
  if (!settings) return true
  try {
    return settings.isAutocropEnabled(senderJid)
  } catch {
    return true
  }
}

async function transformAndSend(
  context: CommandContext,
  transformer: MediaTransformer,
  target: 'sticker' | 'image' | 'gif' | 'audio',
  customPack?: string,
  customAuthor?: string,
): Promise<void> {
  const selected = sourceFor(context)
  if (!selected) {
    const usage = target === 'sticker'
      ? `Kirim gambar/video/GIF dengan caption ${context.prefix}sticker, atau balas media lalu ketik ${context.prefix}sticker. Tambahkan teks untuk overlay: ${context.prefix}sticker <teks atas> | <teks bawah> (video/GIF dipotong maks 6 detik).`
      : target === 'image'
        ? `Balas sticker lalu ketik ${context.prefix}toimg.`
        : target === 'gif'
          ? `Balas video pendek atau stiker animasi lalu ketik ${context.prefix}togif.`
          : `Balas video atau audio lalu ketik ${context.prefix}toaudio.`
    await context.reply(usage)
    return
  }
  const limitBytes = maxInputBytesFor(selected.descriptor)
  if (selected.descriptor.sizeBytes !== undefined && selected.descriptor.sizeBytes > limitBytes) {
    const limitMb = Math.round(limitBytes / (1024 * 1024))
    await context.reply(`File terlalu besar nih, maksimal ${limitMb} MB ya~ 📁`)
    return
  }
  if (target === 'gif' && selected.descriptor.durationSeconds !== undefined && selected.descriptor.durationSeconds > 15) {
    await context.reply('Videonya kepanjangan nih, buat GIF maksimal 15 detik ya~ ⏱️')
    return
  }
  if (target === 'audio' && selected.descriptor.durationSeconds !== undefined && selected.descriptor.durationSeconds > 60) {
    await context.reply('Audionya kepanjangan nih, maksimal 60 detik ya~ 🎵')
    return
  }
  if (!context.whatsapp.downloadMedia || !context.whatsapp.sendMedia) {
    await context.reply('Fitur media belum tersedia saat ini nih 😅')
    return
  }

  try {
    const downloaded = await context.whatsapp.downloadMedia(context.message, selected.source, {
      maxBytes: limitBytes,
      timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
    })
    const allowed = target === 'sticker'
      ? (downloaded.kind === 'image' && downloaded.mimeType.startsWith('image/')) ||
        (downloaded.kind === 'video' && downloaded.mimeType.startsWith('video/')) ||
        (downloaded.kind === 'sticker' && downloaded.mimeType === 'image/webp')
      : target === 'image'
        ? downloaded.kind === 'sticker' && downloaded.mimeType === 'image/webp'
        : target === 'gif'
          ? (downloaded.kind === 'video' && downloaded.mimeType.startsWith('video/')) || (downloaded.kind === 'sticker' && downloaded.mimeType === 'image/webp')
          : (downloaded.kind === 'video' || downloaded.kind === 'audio') && (downloaded.mimeType.startsWith('video/') || downloaded.mimeType.startsWith('audio/'))
    // Stiker animasi tidak diam-diam jadi frame pertama di !toimg.
    if (target === 'image' && downloaded.kind === 'sticker' &&
      (Buffer.from(downloaded.data).includes('ANIM') || Buffer.from(downloaded.data).includes('ANMF'))) {
      await context.reply(`Itu stiker animasi, ${context.prefix}toimg hanya mengambil frame pertamanya. Pakai ${context.prefix}togif atau ${context.prefix}tovideo supaya gerakannya utuh ya~`)
      return
    }
    if (!allowed) {
      const message = target === 'sticker'
        ? 'Untuk sticker, kirim gambar, video pendek, atau balas stiker.'
        : target === 'image'
          ? 'Untuk gambar, balas sticker WebP.'
          : target === 'gif'
            ? 'Untuk GIF, balas video atau stiker animasi.'
            : 'Untuk audio, balas video atau audio.'
      await context.reply(message)
      return
    }

    // Auto-crop hanya berlaku untuk stiker; target lain tidak terpengaruh.
    const autocrop = target === 'sticker' ? resolveAutocropEnabled(context.services, context.message.senderJid) : true
    let data = await transformer.transform(downloaded.data, downloaded.mimeType, downloaded.kind, target, { autocrop })
    if (target === 'sticker') {
      const defaultPack = 'Allybot Stickers'
      const defaultAuthor = context.message.pushName || 'Cyrus'
      data = setStickerExif(Buffer.from(data), customPack || defaultPack, customAuthor || defaultAuthor)
    }
    const outputLimit = target === 'sticker' ? MEDIA_TRANSFORM_MAX_OUTPUT_BYTES : MEDIA_TRANSFORM_HARD_OUTPUT_MAX_BYTES
    if (data.byteLength === 0 || data.byteLength > outputLimit) {
      await context.reply('Hasil media terlalu besar atau kosong.')
      return
    }

    const isAnimatedSticker =
      target === 'sticker' &&
      (downloaded.kind === 'video' ||
        downloaded.mimeType === 'image/gif' ||
        (downloaded.kind === 'sticker' &&
          (Buffer.from(downloaded.data).includes('ANIM') || Buffer.from(downloaded.data).includes('ANMF'))))

    await context.whatsapp.sendMedia(context.message.remoteJid, {
      kind: target === 'gif' ? 'video' : target === 'audio' ? 'audio' : target,
      data,
      mimeType: target === 'sticker' ? 'image/webp' : target === 'image' ? 'image/png' : target === 'gif' ? 'video/mp4' : 'audio/ogg; codecs=opus',
      ...(target === 'gif' ? { gifPlayback: true } : {}),
      ...(target === 'image' ? { caption: mediaCaption('Gambar', ['Stiker diubah menjadi gambar.']) } : {}),
      ...(target === 'gif' ? { caption: mediaCaption('GIF', ['Video diubah menjadi GIF.']) } : {}),
      ...(isAnimatedSticker ? { isAnimated: true } : {}),
    })
    if (target === 'sticker' && (downloaded.kind === 'video' || downloaded.mimeType === 'image/gif') &&
      selected.descriptor.durationSeconds !== undefined && selected.descriptor.durationSeconds > 6) {
      await context.reply('Catatan: video/GIF-nya dipotong jadi maks 6 detik untuk stiker animasi ya~ ✂️')
    }
  } catch (error) {
    context.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', target }, 'media command failed safely')
    await context.reply(safeMediaFailure(error))
  }
}

async function defaultDownloadYouTubeMedia(
  url: string,
  kind: 'audio' | 'video',
): Promise<{ data: Uint8Array; mimeType: string; fileName: string; kind: 'audio' | 'video' }> {
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const tmpBase = tmpdir()
  const tmpId = `ytdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const tmpOut = join(tmpBase, `${tmpId}.%(ext)s`)
  const formatArgs = kind === 'audio'
    ? ['-f', 'ba/b', '-x', '--audio-format', 'm4a', '--max-filesize', '30M', '-o', tmpOut, url]
    : ['-S', 'res:480,vcodec:h264,acodec:m4a', '-f', 'bv*[vcodec^=avc]+ba[acodec^=mp4a]/b[vcodec^=avc]/bv*+ba/b', '--merge-output-format', 'mp4', '--max-filesize', '45M', '-o', tmpOut, url]

  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { readdir, readFile, unlink } = await import('node:fs/promises')
  const execFileAsync = promisify(execFile)

  // Proxy yt-dlp opsional via env YTDLP_PROXY; tanpa env, langsung tanpa
  // proxy (proxy SOCKS lama 127.0.0.1:10808 sudah tidak listening).
  // Guard typeof menjaga pemakaian di sandbox vm yang tidak menyediakan process.
  const proxy = typeof process !== 'undefined' ? process.env.YTDLP_PROXY?.trim() || undefined : undefined
  const runYtDlp = async (useProxy: string | undefined): Promise<void> => {
    const args = [
      '--no-warnings',
      '--no-playlist',
      '--js-runtimes',
      'node',
      ...(useProxy ? ['--proxy', useProxy] : []),
      ...formatArgs,
    ]
    await execFileAsync('yt-dlp', args, { timeout: 90_000 })
  }

  try {
    // Tier 1: yt-dlp. Tier 2 (YouTube.js, in-process) hanya bila yt-dlp
    // gagal total atau tidak menghasilkan file; batasannya (sebagian video
    // butuh PoToken, InnerTube bisa berubah) ada di youtubejs-fallback.ts.
    // Jalur utama yt-dlp tidak berubah.
    let ytDlpOk = false
    try {
      await runYtDlp(proxy)
      ytDlpOk = true
    } catch {
      // Gagal dengan proxy env (bila ada) — coba sekali tanpa proxy;
      // bila tetap gagal, ytDlpOk tetap false dan fallback YouTube.js jalan.
      if (proxy) {
        try {
          await runYtDlp(undefined)
          ytDlpOk = true
        } catch {
          // tetap false — lanjut ke fallback
        }
      }
    }

    let match: string | undefined
    if (ytDlpOk) {
      const files = await readdir(tmpBase)
      match = files.find((f) => f.startsWith(tmpId))
    }
    if (!match) {
      const fallbackExt = kind === 'audio' ? 'm4a' : 'mp4'
      const fallbackPath = join(tmpBase, `${tmpId}.${fallbackExt}`)
      const bytes = await downloadYoutubeJsToFile(url, kind, fallbackPath)
      if (!bytes) throw new Error('YouTube download failed (yt-dlp and YouTube.js)')
      match = `${tmpId}.${fallbackExt}`
    }
    const fullPath = join(tmpBase, match)

    if (kind === 'video') {
      let codec = 'unknown'
      try {
        const { stdout } = await execFileAsync('ffprobe', [
          '-v', 'error',
          '-select_streams', 'v:0',
          '-show_entries', 'stream=codec_name',
          '-of', 'default=noprint_wrappers=1:nokey=1',
          fullPath,
        ])
        codec = stdout.trim().toLowerCase()
      } catch {}

      const processedPath = join(tmpBase, `${tmpId}_final.mp4`)
      let transcodeSuccess = false

      if (codec === 'h264') {
        try {
          await execFileAsync('ffmpeg', [
            '-y', '-i', fullPath,
            '-c:v', 'copy',
            '-c:a', 'aac',
            '-b:a', '128k',
            '-movflags', '+faststart',
            processedPath,
          ], { timeout: 60_000 })
          transcodeSuccess = true
        } catch {}
      }

      if (!transcodeSuccess) {
        await execFileAsync('ffmpeg', [
          '-y', '-i', fullPath,
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '26',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-pix_fmt', 'yuv420p',
          '-movflags', '+faststart',
          processedPath,
        ], { timeout: 120_000 })
      }

      const buffer = await readFile(processedPath)
      await unlink(fullPath).catch(() => {})
      await unlink(processedPath).catch(() => {})

      return {
        data: new Uint8Array(buffer),
        mimeType: 'video/mp4',
        fileName: `${tmpId}.mp4`,
        kind: 'video',
      }
    }

    const buffer = await readFile(fullPath)
    await unlink(fullPath).catch(() => {})

    return {
      data: new Uint8Array(buffer),
      mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4',
      fileName: match,
      kind,
    }
  } catch (err) {
    const files = await readdir(tmpBase).catch(() => [] as string[])
    for (const f of files) {
      if (f.startsWith(tmpId)) await unlink(join(tmpBase, f)).catch(() => {})
    }
    throw err
  }
}

export {
  MEDIA_INPUT_MAX_BYTES,
  MEDIA_VIDEO_INPUT_MAX_BYTES,
  MEDIA_DOWNLOAD_TIMEOUT_MS,
  MEDIA_COMMAND_COOLDOWN_MS,
  maxInputBytesFor,
  sourceFor,
  safeMediaFailure,
  transformAndSend,
  defaultDownloadYouTubeMedia,
}
