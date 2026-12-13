import type { CommandContext, Plugin, WhatsAppPort } from '../contracts.js'
import { VideoService } from '../../services/video-service.js'
import { DAILY_USAGE_LIMIT_MESSAGE } from '../../services/rate-limit-gate.js'
import { frameTools, mediaCaption } from '../../services/category-templates.js'

export interface VideoPluginOptions {
  readonly videoService?: VideoService
}


export function parseVideoArgs(args: readonly string[]): {
  readonly prompt: string
  readonly durationSeconds: number
  readonly invalidDurationError?: string
} {
  let durationSeconds = 8
  const remaining: string[] = []

  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? ''
    let rawNum: string | undefined

    const eqMatch = token.match(/^--?(?:dur|duration|d)=(\d+)$/i)
    if (eqMatch) {
      rawNum = eqMatch[1]
    } else if (/^--?(?:dur|duration|d)$/i.test(token) && i + 1 < args.length && /^\d+$/.test(args[i + 1] ?? '')) {
      rawNum = args[++i]
    } else {
      const suffixMatch = token.match(/^(\d+)(?:s|sec|dtk|detik)$/i)
      if (suffixMatch) rawNum = suffixMatch[1]
    }

    if (rawNum !== undefined) {
      const val = Number.parseInt(rawNum, 10)
      if (!Number.isFinite(val) || val < 4 || val > 10) {
        return {
          prompt: '',
          durationSeconds: 8,
          invalidDurationError: '❌ Belum berhasil\nDurasi video harus antara 4 sampai 10 detik (contoh: !vid --dur=6 pemandangan senja).',
        }
      }
      durationSeconds = val
    } else {
      remaining.push(token)
    }
  }

  return { prompt: remaining.join(' ').trim(), durationSeconds }
}

function sourceVideo(context: CommandContext): { source: 'direct' | 'quoted'; kind: string } | undefined {
  if (context.message.media?.kind === 'video') return { source: 'direct', kind: 'video' }
  if (context.message.quotedMedia?.kind === 'video') return { source: 'quoted', kind: 'video' }
  return undefined
}

function sourceImage(context: CommandContext): { source: 'direct' | 'quoted'; kind: string } | undefined {
  if (context.message.media?.kind === 'image') return { source: 'direct', kind: 'image' }
  if (context.message.quotedMedia?.kind === 'image') return { source: 'quoted', kind: 'image' }
  return undefined
}

/**
 * Pesan gagal video yang ramah: error.message mentah TIDAK diteruskan.
 * Hanya alasan yang dikenal (jatah/antrean/tunggu dari VideoService dan
 * pesan jatah ⚠️) yang dipertahankan; sisanya jadi fallback tetap.
 */
export function videoFailureUserMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  if (message === DAILY_USAGE_LIMIT_MESSAGE) return message
  if (message.startsWith('⚠️ Jatah ')) return message
  const known = message.match(
    /^(?:❌ Belum berhasil|⏳ Sedang diproses)\n((?:Jatah|Antrean|Tunggu \d+ detik)[^\n]*)$/,
  )
  if (known) return message
  return fallback
}

export function createVideoPlugin(whatsapp?: WhatsAppPort, options: VideoPluginOptions = {}): Plugin {
  return {
    name: 'video-commands',
    version: '0.3.0',
    load(context) {
      const videoService =
        options.videoService ??
        context.services.get<VideoService>('video') ??
        new VideoService()

      // G1 (P1): gate limit harian AI dari service agent — pola yang sama
      // dengan rekap.ts. Bila service agent tidak terdaftar / belum siap,
      // gate tidak aktif (fail-open) dan hanya kuota video yang berlaku.
      const getDailyUsageGate = (): { isDailyCapReached: (senderJid?: string) => boolean } | undefined => {
        if (typeof context.services?.has === 'function' && context.services.has('allyssea-agent')) {
          try {
            const agent = context.services.get('allyssea-agent') as {
              isReady?: boolean
              isDailyUsageLimitReached?: (dateWib?: string, senderJid?: string) => boolean
            }
            if (agent.isReady && typeof agent.isDailyUsageLimitReached === 'function') {
              return { isDailyCapReached: (senderJid?: string) => agent.isDailyUsageLimitReached?.(undefined, senderJid) ?? false }
            }
          } catch {
            return undefined
          }
        }
        return undefined
      }

      // ── 1. Pembuatan Video dari Teks atau Gambar (!vid / !omnivid) ───────
      context.commands.register({
        name: 'vid',
        aliases: ['video', 'omnivid', 'i2v', 'vidomni'],
        description: 'Membuat video dari teks atau gambar',
        category: 'tools',
        scope: 'both',
        menuOrder: 15,
        cooldownMs: 15_000,
        handler: async (cmdContext: CommandContext) => {
          const imgTarget = sourceImage(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp
          const parsedArgs = parseVideoArgs(cmdContext.args)
          if (parsedArgs.invalidDurationError) {
            await cmdContext.reply(parsedArgs.invalidDurationError)
            return
          }
          const rawPrompt = parsedArgs.prompt
          const durationSeconds = parsedArgs.durationSeconds

          if (imgTarget && mediaPort?.downloadMedia) {
            if (rawPrompt.length > 500) {
              await cmdContext.reply(
                '❌ Belum berhasil\nDeskripsi terlalu panjang. Maksimal 500 karakter.',
              )
              return
            }

            const promptText = rawPrompt || 'Gerakkan objek secara alami dan halus'
            const senderJid = cmdContext.message.senderJid ?? cmdContext.message.remoteJid

            // G1 (P1): !vid ikut limit harian AI — tolak sebelum kuota /
            // unduh / antrean (pesan = DAILY_USAGE_LIMIT_MESSAGE).
            if (getDailyUsageGate()?.isDailyCapReached(senderJid)) {
              await cmdContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
              return
            }

            const quota = videoService.checkQuota(senderJid)
            if (!quota.allowed) {
              await cmdContext.reply(quota.reason ?? '❌ Belum berhasil\nJatah pembuatan video hari ini sudah habis.')
              return
            }

            await cmdContext.react('⏳')
            await cmdContext.reply(
              '⏳ Sedang diproses\nGambar sedang diunggah dan diproses menjadi video.',
            )

            try {
              const downloaded = await mediaPort.downloadMedia(cmdContext.message, imgTarget.source, {
                maxBytes: 15 * 1024 * 1024,
                timeoutMs: 30_000,
              })

              const result = await videoService.enqueue(senderJid, {
                prompt: promptText,
                model: 'omni-flash',
                durationSeconds,
                imageBuffer: Buffer.from(downloaded.data),
              })

              // G1 (P1): catat pemakaian sebagai baris log (provider video
              // tidak mengembalikan token — lihat PR).
              cmdContext.logger.info({ model: 'omni-flash', durationSeconds }, '[vid] generated')

              if (mediaPort.sendMedia) {
                await mediaPort.sendMedia(cmdContext.message.remoteJid, {
                  kind: 'video',
                  data: result.buffer,
                  mimeType: result.mimeType,
                  fileName: result.fileName,
                  caption: mediaCaption('Video AI', [
                    '✅ Berhasil',
                    'Video dari gambar berhasil dibuat.',
                    `Durasi: ${result.durationSeconds} detik`,
                  ]),
                })
                await cmdContext.react('✅')
              } else {
                await cmdContext.reply('❌ Belum berhasil\nLayanan pengiriman media sedang tidak tersedia.')
              }
            } catch (error) {
              cmdContext.logger.error(
                { errorName: error instanceof Error ? error.name : 'UnknownError' },
                'Image to video animation failed',
              )
              await cmdContext.react('❌')
              // Penolakan dari enqueue (kuota habis / antrean penuh /
              // limit harian AI) sudah membawa pesan yang jelas — teruskan
              // apa adanya, jangan ditelan jadi pesan generik.
              await cmdContext.reply(
                videoFailureUserMessage(
                  error,
                  '❌ Belum berhasil\nGambarnya belum bisa diubah jadi video. Pastikan format gambar valid dan coba lagi ya.',
                ),
              )
            }
            return
          }

          if (!rawPrompt || rawPrompt.length < 5) {
            await cmdContext.reply(
              '❌ Belum berhasil\n' +
              'Format perintah:\n' +
              `${cmdContext.prefix}vid <deskripsi> (teks ke video)\n` +
              `• Kirim/balas gambar dengan ${cmdContext.prefix}vid [deskripsi gerakan] (gambar ke video)\n\n` +
              'Contoh:\n' +
              `${cmdContext.prefix}vid pemandangan pegunungan saat fajar`,
            )
            return
          }

          if (rawPrompt.length > 500) {
            await cmdContext.reply(
              '❌ Belum berhasil\nDeskripsi terlalu panjang. Maksimal 500 karakter.',
            )
            return
          }

          // G1 (P1): !vid ikut limit harian AI — tolak sebelum kuota /
          // antrean (pesan = DAILY_USAGE_LIMIT_MESSAGE).
          const senderJid = cmdContext.message.senderJid ?? cmdContext.message.remoteJid
          if (getDailyUsageGate()?.isDailyCapReached(senderJid)) {
            await cmdContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
            return
          }

          const quota = videoService.checkQuota(senderJid)
          if (!quota.allowed) {
            await cmdContext.reply(quota.reason ?? '❌ Belum berhasil\nJatah pembuatan video hari ini sudah habis.')
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(
            '⏳ Sedang diproses\nVideo sedang dibuat. Estimasi selesai dalam 1 menit.',
          )

          try {
            const result = await videoService.enqueue(senderJid, {
              prompt: rawPrompt,
              model: 'veo-lite',
              durationSeconds,
            })
            cmdContext.logger.info({ model: 'veo-lite', durationSeconds }, '[vid] generated')

            if (mediaPort?.sendMedia) {
              await mediaPort.sendMedia(cmdContext.message.remoteJid, {
                kind: 'video',
                data: result.buffer,
                mimeType: result.mimeType,
                fileName: result.fileName,
                caption: mediaCaption('Video AI', [
                  '✅ Berhasil',
                  'Video selesai dibuat.',
                  `Durasi: ${result.durationSeconds} detik`,
                ]),
              })
              await cmdContext.react('✅')
            } else {
              await cmdContext.reply('❌ Belum berhasil\nLayanan pengiriman media sedang tidak tersedia.')
            }
          } catch (error) {
            cmdContext.logger.error(
              { errorName: error instanceof Error ? error.name : 'UnknownError' },
              'Text to video generation failed',
            )
            await cmdContext.react('❌')
            // Penolakan dari enqueue (kuota habis / antrean penuh /
            // limit harian AI) sudah membawa pesan yang jelas — teruskan
            // apa adanya, jangan ditelan jadi pesan generik.
            await cmdContext.reply(
              videoFailureUserMessage(
                error,
                '❌ Belum berhasil\nVideo belum bisa dibuat saat ini. Coba lagi beberapa saat lagi ya.',
              ),
            )
          }
        },
      })

      // ── 3. Kompresi Video (!vcompress) ────────────────────────────────
      context.commands.register({
        name: 'vcompress',
        aliases: ['vshrink'],
        description: 'Mengecilkan ukuran file video',
        category: 'tools',
        scope: 'both',
        menuOrder: 17,
        cooldownMs: 5_000,
        handler: async (cmdContext: CommandContext) => {
          const videoTarget = sourceVideo(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp
          if (!videoTarget || !mediaPort?.downloadMedia || !mediaPort?.sendMedia) {
            await cmdContext.reply(
              `❌ Belum berhasil\nBalas video dengan ${cmdContext.prefix}vcompress untuk mengecilkan ukuran.`
            )
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(`⏳ Sedang diproses\nVideo sedang dikompres.`)

          try {
            const downloaded = await mediaPort.downloadMedia(cmdContext.message, videoTarget.source, {
              maxBytes: 25 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const originalBytes = downloaded.data.length
            const compressedBuffer = await videoService.compressVideo(Buffer.from(downloaded.data))
            const newBytes = compressedBuffer.length
            const pct = Math.max(1, Math.round((1 - newBytes / originalBytes) * 100))
            const origMb = (originalBytes / (1024 * 1024)).toFixed(1)
            const newMb = (newBytes / (1024 * 1024)).toFixed(1)

            await mediaPort.sendMedia(cmdContext.message.remoteJid, {
              kind: 'video',
              data: compressedBuffer,
              mimeType: 'video/mp4',
              fileName: 'compressed.mp4',
              caption: mediaCaption('Kompresi Video', [
                '✅ Berhasil',
                `Ukuran video dikompres dari ${origMb} MB menjadi ${newMb} MB (-${pct}%).`,
              ]),
            })
            await cmdContext.react('✅')
          } catch (err) {
            await cmdContext.react('❌')
            await cmdContext.reply(`❌ Belum berhasil\nKompresi video belum berhasil. Pastikan file videonya valid ya.`)
          }
        },
      })

      // ── 4. Potong Durasi Video (!vtrim) ───────────────────────────────
      context.commands.register({
        name: 'vtrim',
        aliases: ['vcut'],
        description: 'Memotong rentang durasi video',
        category: 'tools',
        scope: 'both',
        menuOrder: 18,
        cooldownMs: 5_000,
        handler: async (cmdContext: CommandContext) => {
          const videoTarget = sourceVideo(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp
          const start = cmdContext.args[0]
          const end = cmdContext.args[1]

          if (!videoTarget || !start || !mediaPort?.downloadMedia || !mediaPort?.sendMedia) {
            await cmdContext.reply(
              `❌ Belum berhasil\n` +
              `Format perintah: ${cmdContext.prefix}vtrim <mulai> [selesai]\n` +
              `Contoh: ${cmdContext.prefix}vtrim 00:02 00:08`
            )
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(`⏳ Sedang diproses\nVideo sedang dipotong.`)

          try {
            const downloaded = await mediaPort.downloadMedia(cmdContext.message, videoTarget.source, {
              maxBytes: 25 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const trimmedBuffer = await videoService.trimVideo(Buffer.from(downloaded.data), start, end)

            await mediaPort.sendMedia(cmdContext.message.remoteJid, {
              kind: 'video',
              data: trimmedBuffer,
              mimeType: 'video/mp4',
              fileName: 'trimmed.mp4',
              caption: mediaCaption('Potong Video', [
                '✅ Berhasil',
                `Video dipotong ke rentang ${start} s/d ${end ?? 'akhir'}.`,
              ]),
            })
            await cmdContext.react('✅')
          } catch (err) {
            await cmdContext.react('❌')
            await cmdContext.reply(`❌ Belum berhasil\nPemotongan video belum berhasil. Periksa format waktu yang dimasukkan ya.`)
          }
        },
      })

      // ── 5. Pengaturan Kecepatan Video (!vspeed) ───────────────────────
      context.commands.register({
        name: 'vspeed',
        aliases: ['vtempo'],
        description: 'Mengubah kecepatan pemutaran video',
        category: 'tools',
        scope: 'both',
        menuOrder: 19,
        cooldownMs: 5_000,
        handler: async (cmdContext: CommandContext) => {
          const videoTarget = sourceVideo(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp
          const speedRaw = parseFloat(cmdContext.args[0]?.replace('x', '') || '')

          if (!videoTarget || isNaN(speedRaw) || speedRaw < 0.25 || speedRaw > 4.0 || !mediaPort?.downloadMedia || !mediaPort?.sendMedia) {
            await cmdContext.reply(
              `❌ Belum berhasil\n` +
              `Format perintah: ${cmdContext.prefix}vspeed <angka>x\n` +
              `Contoh: ${cmdContext.prefix}vspeed 1.5x (antara 0.25x hingga 4.0x)`
            )
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(`⏳ Sedang diproses\nKecepatan video sedang diubah.`)

          try {
            const downloaded = await mediaPort.downloadMedia(cmdContext.message, videoTarget.source, {
              maxBytes: 25 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const speedBuffer = await videoService.speedVideo(Buffer.from(downloaded.data), speedRaw)

            await mediaPort.sendMedia(cmdContext.message.remoteJid, {
              kind: 'video',
              data: speedBuffer,
              mimeType: 'video/mp4',
              fileName: 'speed.mp4',
              caption: mediaCaption('Kecepatan Video', [
                '✅ Berhasil',
                `Kecepatan video diubah menjadi ${speedRaw}x.`,
              ]),
            })
            await cmdContext.react('✅')
          } catch (err) {
            await cmdContext.react('❌')
            await cmdContext.reply(`❌ Belum berhasil\nPengubahan kecepatan video belum berhasil. Coba lagi sebentar lagi ya.`)
          }
        },
      })

      // ── 6. Hilangkan Suara Video (!vmute) ─────────────────────────────
      context.commands.register({
        name: 'vmute',
        aliases: ['vsilence'],
        description: 'Menghilangkan audio dari video',
        category: 'tools',
        scope: 'both',
        menuOrder: 20,
        cooldownMs: 3_000,
        handler: async (cmdContext: CommandContext) => {
          const videoTarget = sourceVideo(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp

          if (!videoTarget || !mediaPort?.downloadMedia || !mediaPort?.sendMedia) {
            await cmdContext.reply(
              `❌ Belum berhasil\nBalas video dengan ${cmdContext.prefix}vmute untuk menghilangkan audio.`
            )
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(`⏳ Sedang diproses\nAudio video sedang dihilangkan.`)

          try {
            const downloaded = await mediaPort.downloadMedia(cmdContext.message, videoTarget.source, {
              maxBytes: 25 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const mutedBuffer = await videoService.muteVideo(Buffer.from(downloaded.data))

            await mediaPort.sendMedia(cmdContext.message.remoteJid, {
              kind: 'video',
              data: mutedBuffer,
              mimeType: 'video/mp4',
              fileName: 'muted.mp4',
              caption: mediaCaption('Video Senyap', [
                '✅ Berhasil',
                'Audio video berhasil dihilangkan.',
              ]),
            })
            await cmdContext.react('✅')
          } catch (err) {
            await cmdContext.react('❌')
            await cmdContext.reply(`❌ Belum berhasil\nPenghilangan audio video belum berhasil. Coba lagi sebentar lagi ya.`)
          }
        },
      })

      // ── 7. Ekstraksi Audio ke Pesan Suara (!vvn) ──────────────────────
      context.commands.register({
        name: 'vvn',
        aliases: ['videotovn'],
        description: 'Mengekstrak audio video menjadi pesan suara',
        category: 'tools',
        scope: 'both',
        menuOrder: 21,
        cooldownMs: 3_000,
        handler: async (cmdContext: CommandContext) => {
          const videoTarget = sourceVideo(cmdContext)
          const mediaPort = whatsapp ?? cmdContext.whatsapp

          if (!videoTarget || !mediaPort?.downloadMedia || !mediaPort?.sendMedia) {
            await cmdContext.reply(
              `❌ Belum berhasil\nBalas video dengan ${cmdContext.prefix}vvn untuk mengekstrak pesan suara.`
            )
            return
          }

          await cmdContext.react('⏳')
          await cmdContext.reply(`⏳ Sedang diproses\nAudio video sedang diekstrak.`)

          try {
            const downloaded = await mediaPort.downloadMedia(cmdContext.message, videoTarget.source, {
              maxBytes: 25 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const vnBuffer = await videoService.extractVoiceNote(Buffer.from(downloaded.data))

            await mediaPort.sendMedia(cmdContext.message.remoteJid, {
              kind: 'audio',
              data: vnBuffer,
              mimeType: 'audio/ogg; codecs=opus',
              fileName: 'voice-note.opus',
            })
            await cmdContext.react('✅')
          } catch (err) {
            await cmdContext.react('❌')
            await cmdContext.reply(`❌ Belum berhasil\nEkstraksi audio video belum berhasil. Coba lagi sebentar lagi ya.`)
          }
        },
      })

      // ── 8. Status Antrean Video (!vidstatus) ───────────────────────────
      context.commands.register({
        name: 'vidstatus',
        aliases: ['videostatus'],
        description: 'Cek status antrean dan sisa jatah harian video',
        category: 'tools',
        scope: 'both',
        menuOrder: 22,
        cooldownMs: 5_000,
        handler: async (cmdContext: CommandContext) => {
          const senderJid = cmdContext.message.senderJid ?? cmdContext.message.remoteJid
          const quota = videoService.checkQuota(senderJid)
          const qSize = videoService.queueSize

          await cmdContext.reply(frameTools('Status Video',
            `✅ Berhasil\n` +
            `▹ Antrean aktif: ${qSize} job\n` +
            `· Sisa jatah harian: ${quota.remaining} video`,
          ))
        },
      })

      // ── 9. Daftar Perintah Video (!vidmodels) ──────────────────────────
      context.commands.register({
        name: 'vidmodels',
        aliases: ['videomodels'],
        description: 'Daftar perintah pengolahan video',
        category: 'tools',
        scope: 'both',
        menuOrder: 23,
        cooldownMs: 5_000,
        handler: async (cmdContext: CommandContext) => {
          await cmdContext.reply(frameTools('Perintah Video',
            `✅ Berhasil\n` +
            `Daftar perintah video:\n` +
            `• ${cmdContext.prefix}vid <deskripsi> - Membuat video dari teks atau gambar\n` +
            `• ${cmdContext.prefix}vcompress - Mengecilkan ukuran video\n` +
            `• ${cmdContext.prefix}vtrim <mulai> [selesai] - Memotong durasi video\n` +
            `• ${cmdContext.prefix}vspeed <angka>x - Mengatur kecepatan video\n` +
            `• ${cmdContext.prefix}vmute - Menghilangkan audio video\n` +
            `• ${cmdContext.prefix}vvn - Mengekstrak audio video menjadi pesan suara`,
            { footer: true },
          ))
        },
      })
    },
  }
}
