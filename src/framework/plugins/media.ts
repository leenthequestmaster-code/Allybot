import type { CommandContext, Plugin } from '../contracts.js'
import { FfmpegMediaTransformer, MediaTransformError, STICKER_CROP_FILTER, type MediaTransformer } from '../../media.js'
import { analyzeVideoFileSmartCrop, explicitCropFilter } from '../../services/smart-crop.js'
import { setStickerExif } from '../../services/sticker-exif.js'
import { buildSoundStickerAssets } from '../../services/sound-sticker.js'
import { VisualCardService } from '../../services/visual-card-service.js'
import {
  MEDIA_INPUT_MAX_BYTES,
  MEDIA_DOWNLOAD_TIMEOUT_MS,
  MEDIA_COMMAND_COOLDOWN_MS,
  maxInputBytesFor,
  sourceFor,
  safeMediaFailure,
  transformAndSend,
  defaultDownloadYouTubeMedia,
  resolveAutocropEnabled,
  getUserStickerSettingsService,
} from './media-common.js'
import { registerMediaCardCommands } from './media-cards.js'
import { registerMediaDownloaderCommands, type TikTokMediaDeps, type YouTubeDownloaderFn } from './media-downloader.js'
import { registerMediaToolCommands } from './media-tools.js'
import { frameTools, mediaCaption } from '../../services/category-templates.js'

export interface MediaPluginOptions {
  readonly transformer?: MediaTransformer
  readonly ytDownloader?: YouTubeDownloaderFn
  readonly tikDeps?: TikTokMediaDeps
  readonly whatsapp?: import('../contracts.js').WhatsAppPort
}

export function createMediaPlugin(options: MediaPluginOptions = {}): Plugin {
  const transformer = options.transformer ?? new FfmpegMediaTransformer()
  const ytDownloader = options.ytDownloader ?? defaultDownloadYouTubeMedia

  return {
    name: 'media-commands',
    version: '0.1.0',
    load(context) {
      // ── Core Media Format Transformers ──────────────────────────────────
      context.commands.register({
        name: 'sticker',
        aliases: ['stiker', 's'],
        description: 'Ubah gambar menjadi sticker',
        category: 'tools',
        menuOrder: 11,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => transformAndSend(commandContext, transformer, 'sticker'),
      })

      // Toggle pribadi per-user (Vallen 2026-12-09 19:23 WIB): BUKAN
      // per-grup, siapa pun boleh ubah settingnya sendiri, berlaku di DM
      // maupun grup, tanpa perlu admin. Default ON.
      context.commands.register({
        name: 'autocrop',
        description: 'Atur auto-crop stiker ke 1:1 untuk kamu (on/off)',
        category: 'tools',
        scope: 'both',
        menuOrder: 16,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const sender = commandContext.message.senderJid ?? commandContext.message.remoteJid
          const settings = getUserStickerSettingsService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            const enabled = settings?.isAutocropEnabled(sender) ?? true
            await commandContext.reply(frameTools('Auto-Crop Stiker',
              `Format: ${commandContext.prefix}autocrop <on|off>\n\n▹ Auto-crop stiker kamu saat ini: *${enabled ? 'ON' : 'OFF'}*.\n· ON = gambar/video di-crop tengah ke 1:1 biar stiker terisi penuh.\n· OFF = kembali ke letterbox (gambar utuh + padding transparan).`,
            ))
            return
          }
          settings?.setAutocropEnabled(sender, state === 'on')
          await commandContext.reply(frameTools('Auto-Crop Stiker', `▹ ✂️ Auto-crop stiker kamu sekarang: *${state.toUpperCase()}*.`))
        },
      })

      const pendingSoundStickerVisual = new Map<string, {
        readonly buffer: Buffer
        readonly kind: 'image' | 'sticker'
        readonly expiresAt: number
      }>()

      context.commands.register({
        name: 'saudio',
        aliases: ['soundsticker', 'stikersuara'],
        description: 'Buat stiker bersuara dari video atau gabungkan foto/stiker + audio/VN',
        category: 'tools',
        menuOrder: 11,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const senderKey = `${commandContext.message.remoteJid}:${commandContext.message.senderJid ?? commandContext.message.remoteJid}`
          const arg0 = (commandContext.args[0] ?? '').toLowerCase()
          if (arg0 === 'cancel' || arg0 === 'batal') {
            pendingSoundStickerVisual.delete(senderKey)
            await commandContext.reply('Sesi stiker bersuara dibatalkan.')
            return
          }

          if (!commandContext.whatsapp.downloadMedia || !commandContext.whatsapp.sendSoundSticker) {
            await commandContext.reply('Fitur stiker bersuara belum tersedia di transport ini.')
            return
          }

          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(
              `Cara pakai *${commandContext.prefix}saudio*:\n1. Kirim/reply *video* dengan ${commandContext.prefix}saudio\n2. Atau reply *foto/stiker* dengan ${commandContext.prefix}saudio, lalu reply *VN/audio* dengan ${commandContext.prefix}saudio.`,
            )
            return
          }

          const inputLimit = maxInputBytesFor(selected.descriptor)
          if (selected.descriptor.sizeBytes !== undefined && selected.descriptor.sizeBytes > inputLimit) {
            const limitMb = Math.round(inputLimit / (1024 * 1024))
            await commandContext.reply(`File terlalu besar nih, maksimal ${limitMb} MB ya~ 📁`)
            return
          }

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: inputLimit,
              timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
            })
            const mediaBuffer = Buffer.from(downloaded.data)
            const kind = selected.descriptor.kind
            const autocrop = resolveAutocropEnabled(commandContext.services, commandContext.message.senderJid)

            const pending = pendingSoundStickerVisual.get(senderKey)
            const hasActivePending = Boolean(pending && pending.expiresAt > Date.now())

            if ((kind === 'image' || kind === 'sticker') && !hasActivePending) {
              pendingSoundStickerVisual.set(senderKey, {
                buffer: mediaBuffer,
                kind,
                expiresAt: Date.now() + 60_000,
              })
              await commandContext.reply(
                `Oke! Visual tersimpan 60 detik. Sekarang reply *VN / audio / video* dengan *${commandContext.prefix}saudio* untuk menggabungkan suaranya~`,
              )
              return
            }

            if (kind === 'audio' || (kind === 'video' && hasActivePending)) {
              if (!hasActivePending || !pending) {
                await commandContext.reply(`Kirim atau reply *foto/stiker* dulu dengan *${commandContext.prefix}saudio*, baru kirim audionya~`)
                return
              }
              pendingSoundStickerVisual.delete(senderKey)
              const built = await buildSoundStickerAssets({
                visualBuffer: pending.buffer,
                visualKind: pending.kind,
                audioBuffer: mediaBuffer,
                audioKind: kind === 'video' ? 'video' : 'audio',
                autocrop,
              })
              const finalSticker = await setStickerExif(built.stickerBuffer, 'Allyssea Sound', 'Allybot')
              await commandContext.whatsapp.sendSoundSticker(commandContext.message.remoteJid, {
                sticker: finalSticker,
                audio: built.audioBuffer,
                isAnimated: built.isAnimated,
                durationSeconds: built.durationSeconds,
              })
              return
            }

            if (kind === 'video') {
              const built = await buildSoundStickerAssets({
                visualBuffer: mediaBuffer,
                visualKind: 'video',
                autocrop,
              })
              const finalSticker = await setStickerExif(built.stickerBuffer, 'Allyssea Sound', 'Allybot')
              await commandContext.whatsapp.sendSoundSticker(commandContext.message.remoteJid, {
                sticker: finalSticker,
                audio: built.audioBuffer,
                isAnimated: built.isAnimated,
                durationSeconds: built.durationSeconds,
              })
              return
            }

            await commandContext.reply('Media harus berupa video, gambar, stiker, atau audio/VN ya~')
          } catch (error) {
            pendingSoundStickerVisual.delete(senderKey)
            const msg = error instanceof Error ? error.message : 'Gagal memproses stiker bersuara.'
            await commandContext.reply(`Gagal bikin stiker bersuara: ${msg}`)
          }
        },
      })

      context.commands.register({
        name: 'toimg',
        aliases: ['togambar'],
        description: 'Ubah sticker menjadi gambar',
        category: 'tools',
        menuOrder: 12,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => transformAndSend(commandContext, transformer, 'image'),
      })

      context.commands.register({
        name: 'togif',
        aliases: ['gif'],
        description: 'Ubah video pendek menjadi GIF',
        category: 'tools',
        menuOrder: 13,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => transformAndSend(commandContext, transformer, 'gif'),
      })

      context.commands.register({
        name: 'toaudio',
        aliases: ['audio', 'tomp3'],
        description: 'Ambil audio dari video atau audio',
        category: 'tools',
        menuOrder: 14,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => transformAndSend(commandContext, transformer, 'audio'),
      })

      context.commands.register({
        name: 'smeme',
        aliases: [],
        description: 'Buat stiker meme dari gambar + teks atas dan bawah',
        category: 'tools',
        menuOrder: 15,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Kirim gambar dengan caption ${commandContext.prefix}smeme <teks atas> | <teks bawah>, atau balas gambar lalu ketik command.`)
            return
          }
          const inputLimit = maxInputBytesFor(selected.descriptor)
          if (selected.descriptor.sizeBytes !== undefined && selected.descriptor.sizeBytes > inputLimit) {
            const limitMb = Math.round(inputLimit / (1024 * 1024))
            await commandContext.reply(`File terlalu besar nih, maksimal ${limitMb} MB ya~ 📁`)
            return
          }
          if (!commandContext.whatsapp.downloadMedia || !commandContext.whatsapp.sendMedia) {
            await commandContext.reply('Fitur media belum tersedia saat ini nih 😅')
            return
          }

          const rawText = commandContext.args.join(' ').trim()
          let text = rawText
          let sizePercent = 50

          // Check if trailing size is specified: e.g. | 70% or "70%" or 70% or | 70
          const pipeParts = text.split('|').map((s) => s.trim())
          if (pipeParts.length >= 3) {
            const last = pipeParts[pipeParts.length - 1]?.replace(/["']/g, '').trim() ?? ''
            const match = last.match(/^(\d{1,2})%?$/)
            if (match) {
              sizePercent = Math.max(10, Math.min(90, parseInt(match[1], 10)))
              pipeParts.pop()
              text = pipeParts.join(' | ')
            }
          } else {
            const endMatch =
              text.match(/(?:[\s|]+)["']?(\d{1,2})%["']?\s*$/i) || text.match(/(?:[\s|]+)["'](\d{1,2})["']\s*$/)
            if (endMatch) {
              sizePercent = Math.max(10, Math.min(90, parseInt(endMatch[1], 10)))
              text = text.slice(0, endMatch.index).trim()
            }
          }

          let topText = ''
          let bottomText = ''
          if (text.includes('|')) {
            const parts = text.split('|')
            topText = parts[0]?.trim() ?? ''
            bottomText = parts.slice(1).join('|').trim()
          } else {
            topText = text
          }

          if (!topText && !bottomText) {
            await commandContext.reply(
              `Format: ${commandContext.prefix}smeme <teks atas> | <teks bawah> [ukuran%]\nContoh: ${commandContext.prefix}smeme ketika bot | berhasil diperbaiki | 70%\n(Ukuran default 50%, rentang 10-90%)`,
            )
            return
          }

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: inputLimit,
              timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
            })
            const autocrop = resolveAutocropEnabled(commandContext.services, commandContext.message.senderJid)

            const isAnimated =
              downloaded.kind === 'video' ||
              downloaded.mimeType === 'image/gif' ||
              (downloaded.kind === 'sticker' &&
                (Buffer.from(downloaded.data).includes('ANIM') || Buffer.from(downloaded.data).includes('ANMF')))

            let dataWithExif: Buffer | null = null

            try {
              if (isAnimated) {
                const { writeFile, unlink, readFile } = await import('node:fs/promises')
                const { spawn } = await import('node:child_process')
                const { join } = await import('node:path')
                const { tmpdir } = await import('node:os')

                const tmpId = `smeme_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
                const outPath = join(tmpdir(), `${tmpId}_out.webp`)
                const overlayPath = join(tmpdir(), `${tmpId}_overlay.png`)
                const ext = downloaded.kind === 'video' ? 'mp4' : (downloaded.mimeType === 'image/gif' ? 'gif' : 'webp')
                const animInPath = join(tmpdir(), `${tmpId}_in.${ext}`)

                try {
                  const overlayPng = await VisualCardService.renderSmemeOverlay(topText, bottomText, sizePercent)
                  await Promise.all([
                    writeFile(overlayPath, overlayPng),
                    writeFile(animInPath, downloaded.data),
                  ])

                  // Smart crop: satu frame tengah dianalisis; gagal → center (null).
                  const smartWindow = autocrop
                    ? await analyzeVideoFileSmartCrop(animInPath).catch(() => null)
                    : null
                  const baseFilter = autocrop && smartWindow
                    ? `[0:v]fps=10,${explicitCropFilter(smartWindow)},scale=512:512,format=rgba[base]`
                    : autocrop
                      ? `[0:v]fps=10,${STICKER_CROP_FILTER},scale=512:512,format=rgba[base]`
                      : '[0:v]fps=10,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0.0,format=rgba[base]'

                  await new Promise<void>((resolve, reject) => {
                    const ffmpeg = spawn('ffmpeg', [
                      '-y',
                      '-i', animInPath,
                      '-loop', '1',
                      '-i', overlayPath,
                      '-t', '6',
                      '-filter_complex',
                      `${baseFilter};[base][1:v]overlay=0:0:shortest=1[v]`,
                      '-map', '[v]',
                      '-an',
                      '-c:v', 'libwebp',
                      '-lossless', '0',
                      '-compression_level', '4',
                      '-q:v', '45',
                      '-loop', '0',
                      '-f', 'webp',
                      outPath,
                    ])
                    let settled = false
                    const timer = setTimeout(() => {
                      if (!settled) {
                        settled = true
                        ffmpeg.kill('SIGKILL')
                        reject(new Error('ffmpeg timeout'))
                      }
                    }, 25_000)
                    ffmpeg.once('error', (err) => {
                      if (!settled) {
                        settled = true
                        clearTimeout(timer)
                        reject(err)
                      }
                    })
                    ffmpeg.once('close', (code) => {
                      if (!settled) {
                        settled = true
                        clearTimeout(timer)
                        if (code === 0) resolve()
                        else reject(new Error(`ffmpeg exited with code ${code}`))
                      }
                    })
                  })
                  const rawData = await readFile(outPath)
                  dataWithExif = setStickerExif(rawData, 'Meme Stickers', 'Allybot')
                } finally {
                  await unlink(animInPath).catch(() => {})
                  await unlink(overlayPath).catch(() => {})
                  await unlink(outPath).catch(() => {})
                }
              } else {
                // Static image: 100% in-memory via VisualCardService (Resvg + Sharp)
                const rawWebp = await VisualCardService.renderSmemeStatic(
                  Buffer.from(downloaded.data),
                  topText,
                  bottomText,
                  sizePercent,
                  autocrop,
                )
                dataWithExif = setStickerExif(rawWebp, 'Meme Stickers', 'Allybot')
              }
            } catch {
              const rawData = await transformer.transform(downloaded.data, downloaded.mimeType, downloaded.kind, 'sticker', { autocrop })
              dataWithExif = setStickerExif(Buffer.from(rawData), 'Meme Stickers', 'Allybot')
            }

            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'sticker',
              data: new Uint8Array(dataWithExif),
              mimeType: 'image/webp',
              ...(isAnimated ? { isAnimated: true } : {}),
            })
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'smeme command failed')
            await commandContext.reply(safeMediaFailure(error))
          }
        },
      })

      context.commands.register({
        name: 'stickerwm',
        aliases: ['swm'],
        description: 'Ubah gambar menjadi sticker dengan pack dan author custom',
        category: 'tools',
        menuOrder: 17,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const rawWm = commandContext.args.join(' ').trim()
          let packName = ''
          let authorName = ''

          if (rawWm.includes('|')) {
            const parts = rawWm.split('|')
            packName = parts[0]?.trim() || ''
            authorName = parts[1]?.trim() || ''
          } else if (rawWm) {
            packName = rawWm
            authorName = rawWm
          }

          if (packName.length > 50 || authorName.length > 50) {
            await commandContext.reply('Teks pack/author terlalu panjang. Maksimal 50 karakter.')
            return
          }

          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Format: ${commandContext.prefix}stickerwm <pack> | <author>\nAtau: ${commandContext.prefix}stickerwm <nama>\nContoh: ${commandContext.prefix}swm Stiker Keren | Cyrus`)
            return
          }
          await transformAndSend(commandContext, transformer, 'sticker', packName, authorName)
        },
      })

      context.commands.register({
        name: 'tovideo',
        aliases: ['tomp4'],
        description: 'Ubah stiker animasi menjadi video pendek MP4',
        category: 'tools',
        menuOrder: 18,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Balas stiker animasi lalu ketik ${commandContext.prefix}tovideo.`)
            return
          }
          await transformAndSend(commandContext, transformer, 'gif')
        },
      })

      context.commands.register({
        name: 'compress',
        aliases: ['kompres', 'kecilkan'],
        description: 'Perkecil ukuran gambar atau video (opsional: !compress 1-90%)',
        category: 'tools',
        menuOrder: 19,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Balas gambar atau video lalu ketik ${commandContext.prefix}compress (atau ${commandContext.prefix}compress 70 untuk kompresi 70%).`)
            return
          }
          if (!commandContext.whatsapp.downloadMedia || !commandContext.whatsapp.sendMedia) {
            await commandContext.reply('Fitur media belum bisa dipakai nih 😅')
            return
          }

          let percent = 50
          const argNum = parseInt(commandContext.args[0]?.replace('%', '') ?? '', 10)
          if (!isNaN(argNum) && argNum >= 1 && argNum <= 90) {
            percent = argNum
          }

          await commandContext.react('⏳')

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: MEDIA_INPUT_MAX_BYTES,
              timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
            })

            const isVid = downloaded.kind === 'video'
            let compressed: Uint8Array | null = null
            let savedPct = percent

            try {
              if (isVid) {
                const { writeFile, unlink, readFile } = await import('node:fs/promises')
                const { spawn } = await import('node:child_process')
                const { join } = await import('node:path')
                const { tmpdir } = await import('node:os')

                const tmpId = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
                const inPath = join(tmpdir(), `${tmpId}_in.mp4`)
                const outPath = join(tmpdir(), `${tmpId}_out.mp4`)
                const scale = Math.max(0.3, 1.0 - percent / 160.0)
                const crf = Math.min(42, 24 + Math.floor(percent * 0.18))

                try {
                  await writeFile(inPath, downloaded.data)
                  await new Promise<void>((resolve, reject) => {
                    const ff = spawn('ffmpeg', [
                      '-y',
                      '-i', inPath,
                      '-vf', `scale=trunc(iw*${scale}/2)*2:trunc(ih*${scale}/2)*2`,
                      '-c:v', 'libx264',
                      '-crf', String(crf),
                      '-preset', 'veryfast',
                      '-c:a', 'aac',
                      '-b:a', '64k',
                      '-movflags', '+faststart',
                      outPath,
                    ])
                    let settled = false
                    const timer = setTimeout(() => {
                      if (!settled) {
                        settled = true
                        ff.kill('SIGKILL')
                        reject(new Error('ffmpeg compress timeout'))
                      }
                    }, 30_000)
                    ff.once('error', (err) => {
                      if (!settled) {
                        settled = true
                        clearTimeout(timer)
                        reject(err)
                      }
                    })
                    ff.once('close', (code) => {
                      if (!settled) {
                        settled = true
                        clearTimeout(timer)
                        if (code === 0) resolve()
                        else reject(new Error(`ffmpeg compress exited with ${code}`))
                      }
                    })
                  })
                  const rawComp = await readFile(outPath)
                  compressed = new Uint8Array(rawComp)
                } finally {
                  await unlink(inPath).catch(() => {})
                  await unlink(outPath).catch(() => {})
                }
              } else {
                // Pure in-memory image compression via sharp (zero disk I/O, zero Python)
                const sharpMod = (await import('sharp')).default
                const img = sharpMod(Buffer.from(downloaded.data))
                const meta = await img.metadata()
                const origW = meta.width ?? 512
                const origH = meta.height ?? 512
                const scale = Math.max(0.2, 1.0 - percent / 140.0)
                const newW = Math.max(16, Math.floor(origW * scale))
                const newH = Math.max(16, Math.floor(origH * scale))
                const quality = Math.max(8, Math.floor(100 - percent))

                const outBuf = await sharpMod(Buffer.from(downloaded.data))
                  .resize(newW, newH, { fit: 'inside' })
                  .jpeg({ quality, mozjpeg: true })
                  .toBuffer()
                compressed = new Uint8Array(outBuf)
              }
              savedPct = Math.max(0, Math.round((1 - compressed.byteLength / downloaded.data.byteLength) * 100))
            } catch {
              compressed = await transformer.transform(downloaded.data, downloaded.mimeType, downloaded.kind, isVid ? 'gif' : 'image')
            }

            const origKb = (downloaded.data.byteLength / 1024).toFixed(1)
            const compKb = (compressed.byteLength / 1024).toFixed(1)

            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: isVid ? 'video' : 'image',
              data: compressed,
              mimeType: isVid ? 'video/mp4' : 'image/jpeg',
              caption: mediaCaption('Kompresi Media', [`📦 *Kompresi ${percent}% Berhasil!*`, `Ukuran: *${origKb} KB* ➔ *${compKb} KB* (Hemat ~${savedPct}%)`]),
            })
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'compress command failed')
            await commandContext.reply(safeMediaFailure(error))
          }
        },
      })

      // ── Specialized Media Domain Modules ─────────────────────────────────
      registerMediaCardCommands(context)
      registerMediaDownloaderCommands(context, ytDownloader, options.tikDeps)
      registerMediaToolCommands(context, transformer, options.whatsapp)
    },
  }
}

export const mediaPlugin = createMediaPlugin()
export default mediaPlugin
