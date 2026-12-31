import { isSameJid } from '../../permissions.js'
import type { CoreMessage, PluginContext, Service, WhatsAppPort } from '../contracts.js'
import {
  MEDIA_INPUT_MAX_BYTES,
  MEDIA_VIDEO_INPUT_MAX_BYTES,
  maxInputBytesFor,
  MEDIA_COMMAND_COOLDOWN_MS,
  MEDIA_DOWNLOAD_TIMEOUT_MS,
  sourceFor,
  safeMediaFailure,
  resolveAutocropEnabled,
} from './media-common.js'
import { createQr, decodeQr, downloadQr, QR_MAX_BYTES } from '../../services/goqr.js'
import { LookupMiss, TIMEOUT_MS } from '../../services/lookup-http.js'
import { getOptionalRedis } from './optional-redis.js'
import { scanQrFromImage } from '../../services/qr-scanner.js'
import { findEmojiMix, fetchEmojiMixBuffer } from '../../services/emojimix.js'
import { getImageDimensions, tryAcquireUpscaleSlot, upscaleImage, UPSCALE_MAX_SIDE_PX } from '../../services/upscaler.js'
import { setStickerExif } from '../../services/sticker-exif.js'
import {
  startSpackSession,
  getSpackSession,
  addImageToSpack,
  finishSpackSession,
  cancelSpackSession,
} from '../../services/spack-session.js'
import { FfmpegMediaTransformer, type MediaTransformer } from '../../media.js'
import { formatQuotaLimitMessage, type QuotaService } from '../../services/quota-service.js'
import { frameTools, mediaCaption } from '../../services/category-templates.js'

export function registerMediaToolCommands(
  context: PluginContext,
  transformer?: MediaTransformer,
  whatsappPort?: WhatsAppPort,
): void {
  const mediaTransformer = transformer ?? new FfmpegMediaTransformer()

      context.commands.register({
        name: 'emojimix',
        aliases: ['mixemoji'],
        description: 'Gabungkan dua emoji menjadi satu stiker',
        category: 'tools',
        menuOrder: 20,
        cooldownMs: 3_000,
        handler: async (commandContext) => {
          const raw = commandContext.args.join('').trim()
          let emoji1 = ''
          let emoji2 = ''

          if (raw.includes('+')) {
            const parts = raw.split('+')
            emoji1 = parts[0]?.trim() || ''
            emoji2 = parts[1]?.trim() || ''
          } else {
            const matches = Array.from(raw.matchAll(/(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/gu)).map((m) => m[0])
            if (matches.length >= 2) {
              emoji1 = matches[0]
              emoji2 = matches[1]
            }
          }

          if (!emoji1 || !emoji2) {
            await commandContext.reply(`Format: ${commandContext.prefix}emojimix <emoji1>+<emoji2>\nContoh: ${commandContext.prefix}emojimix 😂+😎`)
            return
          }

          if (!commandContext.whatsapp.sendMedia) {
            await commandContext.reply('Fitur media belum tersedia saat ini nih 😅')
            return
          }

          try {
            const url = await findEmojiMix(emoji1, emoji2)
            if (!url) {
              await commandContext.reply(`Kombinasi ${emoji1} + ${emoji2} belum ada di Google Emoji Kitchen nih~ 🍳`)
              return
            }

            const pngBuf = await fetchEmojiMixBuffer(url)
            if (!pngBuf) {
              await commandContext.reply('Waduh, gagal mengunduh gambar kombinasi emoji nih~ 🙏')
              return
            }

            const autocrop = resolveAutocropEnabled(commandContext.services, commandContext.message.senderJid)
            const webpSticker = await mediaTransformer.transform(new Uint8Array(pngBuf), 'image/png', 'image', 'sticker', { autocrop })
            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'sticker',
              data: webpSticker,
              mimeType: 'image/webp',
            })
          } catch (error) {
            commandContext.logger.warn({ error }, 'emojimix command failed')
            await commandContext.reply('Gagal menggabungkan emoji nih, coba kombinasi emoji yang lain ya~ 🙏')
          }
        },
      })

      context.commands.register({
        name: 'spack',
        aliases: ['stickerpack', 'pack'],
        description: 'Kumpulkan gambar/stiker/video (maks 10 MB) menjadi paket stiker',
        category: 'tools',
        menuOrder: 23,
        cooldownMs: 3_000,
        handler: async (commandContext) => {
          const sub = commandContext.args[0]?.toLowerCase()
          const remoteJid = commandContext.message.remoteJid

          if (sub === 'done') {
            const active = getSpackSession(remoteJid)
            if (!active) {
              await commandContext.reply(`Nggak ada sesi pack yang aktif nih. Mulai dengan:\n${commandContext.prefix}spack <nama pack>`)
              return
            }
            await commandContext.react('⏳')
            // Konversi memakai setting PEMBUAT pack (actor sesi).
            const autocrop = resolveAutocropEnabled(commandContext.services, active.actorJid)
            const result = await finishSpackSession(remoteJid, { autocrop })
            if ('error' in result) {
              if (result.error.startsWith('too_few')) {
                const parts = result.error.split(':')
                await commandContext.reply(`Jumlah stiker kurang nih! Minimal butuh ${parts[2]} stiker, sekarang baru ada ${parts[1]}. Tambah gambar lagi ya~ 🖼️`)
              } else {
                await commandContext.reply('Gagal menyelesaikan sticker pack. Coba mulai sesi baru ya~ 🙏')
              }
              return
            }

            if (!commandContext.whatsapp.sendStickerPack && !commandContext.whatsapp.sendMedia) {
              await commandContext.reply('Fitur media tidak tersedia.')
              return
            }

            const author = commandContext.message.pushName || 'Allybot'
            const taggedStickers = result.stickerBuffers.map((buf) =>
              Buffer.from(setStickerExif(buf, result.packName, author)),
            )

            if (commandContext.whatsapp.sendStickerPack) {
              try {
                await commandContext.whatsapp.sendStickerPack(remoteJid, {
                  packName: result.packName,
                  publisher: author,
                  caption: mediaCaption('Sticker Pack', [`📦 *${result.packName}* (${result.count} stiker)`, 'Ketuk untuk langsung simpan ke WhatsApp!']),
                  stickerBuffers: taggedStickers,
                  stickerAnimatedFlags: result.stickerAnimatedFlags,
                })
                return
              } catch {
                // Fallback to .wastickers if native pack upload fails
              }
            }

            if (result.warnings.length > 0) {
              await commandContext.reply(`Catatan pack:\n${result.warnings.map((w) => `• ${w}`).join('\n')}`)
            }
            if (commandContext.whatsapp.sendMedia) {
              const safeFileName = `${result.packName.replace(/[^a-zA-Z0-9_-]/g, '_')}.wastickers`
              await commandContext.whatsapp.sendMedia(remoteJid, {
                kind: 'document',
                data: new Uint8Array(result.wastickersBuffer),
                mimeType: 'application/zip',
                fileName: safeFileName,
                caption: mediaCaption('Sticker Pack', [`📦 *${result.packName}* (${result.count} stiker)`]),
              })
            }
            return
          }

          if (sub === 'cancel' || sub === 'batal') {
            const cancelled = await cancelSpackSession(remoteJid)
            if (cancelled) {
              await commandContext.reply('Sesi pembuatan sticker pack berhasil dibatalkan. 👍')
            } else {
              await commandContext.reply('Nggak ada sesi sticker pack yang aktif.')
            }
            return
          }

          if (sub === 'status') {
            const active = getSpackSession(remoteJid)
            if (!active) {
              await commandContext.reply('Nggak ada sesi sticker pack yang aktif.')
              return
            }
            await commandContext.reply(`📦 Pack: *${active.packName}*\nTotal terkumpul: *${active.images.length}/30* stiker\n\nKirim atau balas gambar dengan *${commandContext.prefix}spack add* untuk menambah, atau *${commandContext.prefix}spack done* jika sudah selesai.`)
            return
          }

          if (sub === 'add') {
            const active = getSpackSession(remoteJid)
            if (!active) {
              await commandContext.reply(`Belum ada sesi pack nih. Buka sesi dulu dengan:\n${commandContext.prefix}spack <nama pack>`)
              return
            }
            const selected = sourceFor(commandContext)
            if (!selected || (selected.descriptor.kind !== 'image' && selected.descriptor.kind !== 'sticker' && selected.descriptor.kind !== 'video')) {
              await commandContext.reply(`Balas gambar/stiker/video atau kirim media dengan caption *${commandContext.prefix}spack add* ya~ 🖼️`)
              return
            }
            if (!commandContext.whatsapp.downloadMedia) {
              await commandContext.reply('Fitur unduh media belum tersedia.')
              return
            }
            try {
              const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
                maxBytes: maxInputBytesFor(selected.descriptor),
                timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
              })
              const addRes = await addImageToSpack(
                remoteJid,
                Buffer.from(downloaded.data),
                selected.descriptor.kind as 'image' | 'sticker' | 'video',
              )
              if ('error' in addRes) {
                if (addRes.error === 'full') {
                  await commandContext.reply('Koleksi sudah penuh (maksimal 30 stiker). Ketik *!spack done* untuk memproses!')
                } else {
                  await commandContext.reply('Gagal menambahkan gambar. Coba lagi ya~')
                }
                return
              }
              await commandContext.reply(`✅ Gambar ke-${addRes.count}/${addRes.max} berhasil disimpan! Kirim gambar/stiker berikutnya langsung aja (atau pakai *${commandContext.prefix}spack add*), lalu ketik *${commandContext.prefix}spack done* kalau sudah cukup.`)
            } catch {
              await commandContext.reply('Gagal mengunduh gambar nih, coba lagi ya~ 🙏')
            }
            return
          }

          // Otherwise, start a new session
          const packName = commandContext.args.join(' ').trim()
          if (!packName) {
            await commandContext.reply(
              `Format pembuatan Sticker Pack:\n` +
              `• *${commandContext.prefix}spack <nama pack>* : Buka sesi baru\n` +
              `• Lalu langsung kirim/forward banyak *gambar atau stiker* sekaligus (otomatis masuk tanpa perlu ketik !spack add!)\n` +
              `• *${commandContext.prefix}spack status* : Cek jumlah stiker\n` +
              `• *${commandContext.prefix}spack done* : Selesai & kirim pack\n` +
              `• *${commandContext.prefix}spack cancel* : Batalkan sesi`
            )
            return
          }

          startSpackSession(remoteJid, commandContext.message.senderJid || '', packName)
          await commandContext.reply(
            `📦 Sesi pembuatan pack *${packName}* dibuka!\n\n` +
            `Langsung kirim atau forward banyak *gambar / stiker* sekaligus ke sini (nggak perlu ketik *${commandContext.prefix}spack add* satu per satu — otomatis kutampung, kubalas react ✅ tiap yang masuk).\n` +
            `Minimal 3 stiker, maksimal 30 stiker.\n` +
            `Kalau sudah, tinggal ketik *${commandContext.prefix}spack done*!`
          )
        },
      })

      const spackWhatsapp = whatsappPort ?? (
        context.services.has('whatsapp')
          ? context.services.get<Service & WhatsAppPort>('whatsapp')
          : undefined
      )
      spackWhatsapp?.onMessage(async (msg: CoreMessage) => {
        if (msg.fromMe) return
        const text = msg.text?.trim() ?? ''
        if (/^[!/.#]/.test(text)) return
        const active = getSpackSession(msg.remoteJid)
        if (!active) return
        const sender = msg.senderJid ?? msg.remoteJid
        if (active.actorJid && !isSameJid(active.actorJid, sender)) return
        const media = msg.media
        if (!media || (media.kind !== 'image' && media.kind !== 'sticker' && media.kind !== 'video')) return
        if (!spackWhatsapp.downloadMedia) return

        try {
          const downloaded = await spackWhatsapp.downloadMedia(msg, 'direct', {
            maxBytes: media.kind === 'video' ? MEDIA_VIDEO_INPUT_MAX_BYTES : MEDIA_INPUT_MAX_BYTES,
            timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
          })
          const addRes = await addImageToSpack(
            msg.remoteJid,
            Buffer.from(downloaded.data),
            media.kind as 'image' | 'sticker' | 'video',
          )
          if ('error' in addRes) {
            if (addRes.error === 'full') {
              await spackWhatsapp.sendText(msg.remoteJid, `📦 Pack *${active.packName}* sudah penuh (30/30). Ketik *!spack done* untuk mengirim pack!`)
            }
            return
          }
          if (spackWhatsapp.sendReaction) {
            await spackWhatsapp.sendReaction(msg.remoteJid, {
              id: msg.id,
              remoteJid: msg.remoteJid,
              fromMe: false,
              participant: msg.senderJid,
            }, '✅').catch(() => {})
          }
        } catch {
          // ignore transient media download error in auto-collect
        }
      })

      context.commands.register({
        name: 'removebg',
        aliases: ['nobg'],
        description: 'Hapus latar belakang gambar',
        category: 'tools',
        menuOrder: 21,
        hidden: !process.env.REMOVEBG_API_KEY?.trim(),
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected || selected.descriptor.kind !== 'image') {
            await commandContext.reply(`Balas gambar lalu ketik ${commandContext.prefix}removebg.`)
            return
          }
          const apiKey = process.env.REMOVEBG_API_KEY?.trim()
          if (!apiKey) {
            await commandContext.reply('Fitur hapus background belum disetel nih, colek owner ya~ 🙏')
            return
          }
          if (!commandContext.whatsapp.downloadMedia || !commandContext.whatsapp.sendMedia) {
            await commandContext.reply('Fitur media belum tersedia saat ini nih 😅')
            return
          }
          await commandContext.react('⏳')
          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: MEDIA_INPUT_MAX_BYTES,
              timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
            })
            const form = new FormData()
            form.append('size', 'auto')
            form.append('image_file', new Blob([downloaded.data], { type: downloaded.mimeType }), 'image.png')
            const res = await fetch('https://api.remove.bg/v1.0/removebg', {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey },
              body: form,
              signal: AbortSignal.timeout(25_000),
            })
            if (!res.ok) {
              throw new Error(`RemoveBG HTTP ${res.status}`)
            }
            const outBuf = new Uint8Array(await res.arrayBuffer())
            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'image',
              data: outBuf,
              mimeType: 'image/png',
              caption: mediaCaption('Hapus Background', ['✨ Background berhasil dihapus!']),
            })
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'removebg command failed')
            await commandContext.reply('Gagal menghapus background gambar nih, coba gambar lain ya~ 🙏')
          }
        },
      })

      context.commands.register({
        name: 'ss',
        aliases: ['screenshot'],
        description: 'Ambil tangkapan layar sebuah website',
        category: 'tools',
        menuOrder: 22,
        cooldownMs: 5_000,
        handler: async (commandContext) => {
          let url = commandContext.args[0]?.trim()
          if (!url) {
            await commandContext.reply(`Format: ${commandContext.prefix}ss <url>\nContoh: ${commandContext.prefix}ss https://google.com`)
            return
          }
          if (!/^https?:\/\//i.test(url)) url = `https://${url}`
          if (!/^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i.test(url)) {
            await commandContext.reply('Alamat website-nya nggak valid nih, cek lagi ya~ 🔗')
            return
          }
          try {
            const ssUrl = `https://image.thum.io/get/width/1280/crop/800/${url}`
            const res = await fetch(ssUrl, { signal: AbortSignal.timeout(15_000) })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const buffer = new Uint8Array(await res.arrayBuffer())
            if (commandContext.whatsapp.sendMedia) {
              await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
                kind: 'image',
                data: buffer,
                mimeType: 'image/png',
                caption: mediaCaption('Screenshot', [url]),
              })
            } else {
              await commandContext.reply(frameTools('Screenshot', `▹ Tangkapan layar:\n${ssUrl}`))
            }
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'screenshot command failed')
            await commandContext.reply('Gagal ambil screenshot nih, pastiin website-nya bisa dibuka ya~ 🌐')
          }
        },
      })

        
      context.commands.register({
        name: 'scanqr',
        aliases: ['readqr', 'qrread', 'cekqr'],
        description: 'Pindai dan baca teks dari gambar kode QR (kirim atau balas foto QR)',
        category: 'tools',
        menuOrder: 24,
        cooldownMs: 3_000,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Kirim foto QR atau balas foto QR lalu ketik ${commandContext.prefix}scanqr.`)
            return
          }
          if (!commandContext.whatsapp.downloadMedia) {
            await commandContext.reply('Fitur ini belum tersedia di sini.')
            return
          }
          await commandContext.react('🔍')
          try {
            const media = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, { maxBytes: 15 * 1024 * 1024 })
            if (!media || media.kind !== 'image') {
              await commandContext.reply('Media harus berupa foto/gambar kode QR.')
              return
            }
            const res = await scanQrFromImage(Buffer.from(media.data))
            if (!res) {
              await commandContext.react('❌')
              await commandContext.reply('Tidak ditemukan kode QR yang terbaca pada gambar tersebut. Pastikan foto jelas dan tidak buram ya~ 🔍')
              return
            }

            await commandContext.react('✅')
            const lines = [
              '🔎 *Hasil Pindai Kode QR*',
              '',
              `• Isi Teks : \`${res.text}\``,
              res.isUrl ? `• Tautan   : ${res.text}` : null,
              `• Resolusi : ${res.width}x${res.height} px`,
            ].filter(Boolean)
            await commandContext.reply(frameTools('Hasil Pindai QR', lines.join('\n')))
          } catch (err) {
            commandContext.logger.warn({ err }, 'scanqr command failed')
            await commandContext.react('❌')
            await commandContext.reply('Gagal membaca kode QR dari gambar.')
          }
        },
      })

      context.commands.register({
        name: 'qr',
        description: 'Buat atau baca kode QR lewat goQR',
        category: 'tools',
        menuOrder: 24,
        cooldownMs: 3_000,
        handler: async (ctx) => {
          const input = ctx.args.join(' ').trim()
          const redis = getOptionalRedis(ctx)
          const scan = /^(?:read|baca)(?:\s+(.*))?$/i.exec(input)
          const url = scan?.[1] ?? ''
          const urlLike = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || /^[^\s/]+\.[^\s]+$/.test(url)
          if (scan && (!url || urlLike)) {
            const selected = sourceFor(ctx)
            try {
              let bytes: Buffer
              if (url) {
                if (url.length > 2048 || !/^https?:\/\/\S+$/i.test(url)) {
                  return ctx.reply('Pakai URL gambar HTTP atau HTTPS publik ya.')
                }
                bytes = await downloadQr(url)
              } else {
                if (!selected || selected.descriptor.kind !== 'image' || !ctx.whatsapp.downloadMedia) {
                  return ctx.reply(`Kirim atau balas foto dengan ${ctx.prefix}qr read, atau tambahkan URL gambar.`)
                }
                if (selected.source === 'quoted' && !isSameJid(ctx.message.senderJid, ctx.message.quotedSenderJid)) {
                  return ctx.reply(`Untuk foto orang lain, pakai ${ctx.prefix}scanqr agar foto dipindai lokal tanpa dikirim ke goQR.`)
                }
                if ((selected.descriptor.sizeBytes ?? 0) > QR_MAX_BYTES) {
                  return ctx.reply('Ukuran gambar harus di bawah 1 MiB ya.')
                }
                const media = await ctx.whatsapp.downloadMedia(ctx.message, selected.source, {
                  maxBytes: QR_MAX_BYTES, timeoutMs: TIMEOUT_MS,
                })
                if (media.kind !== 'image') return ctx.reply('Pakai gambar PNG, JPEG, atau GIF ya.')
                bytes = Buffer.from(media.data)
              }
              const result = await decodeQr(redis, bytes)
              await ctx.reply(result)
            } catch (err) {
              await ctx.reply(err instanceof LookupMiss
                ? 'Gambar atau kode QR yang terbaca nggak ketemu.'
                : 'Gagal membaca QR. Coba lagi dengan PNG, JPEG, atau GIF di bawah 1 MiB ya.')
            }
            return
          }
          const text = input.replace(/^--text\s+/i, '')
          if (!text) return ctx.reply(`Format: ${ctx.prefix}qr <teks> atau ${ctx.prefix}qr read [URL gambar]`)
          if (text.length > 500) return ctx.reply('Teksnya kepanjangan buat QR, maksimal 500 karakter ya.')
          if (!ctx.whatsapp.sendMedia) return ctx.reply('Gambar belum bisa dikirim di sini.')
          try {
            const image = await createQr(redis, text)
            await ctx.whatsapp.sendMedia(ctx.message.remoteJid, {
              kind: 'image', data: Buffer.from(image, 'base64'), mimeType: 'image/png',
              caption: mediaCaption('Kode QR', ['Kode QR berhasil dibuat.']),
            })
          } catch {
            await ctx.reply('Gagal bikin kode QR. Coba lagi sebentar lagi ya.')
          }
        },
      })

      context.commands.register({
        name: 'tourl',
        description: 'Unggah media ke penyimpanan publik dan dapatkan link',
        category: 'tools',
        menuOrder: 25,
        cooldownMs: MEDIA_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected) {
            await commandContext.reply(`Balas media (gambar/video/audio) lalu ketik ${commandContext.prefix}tourl.`)
            return
          }
          if (!commandContext.whatsapp.downloadMedia) {
            await commandContext.reply('Waduh, belum bisa unduh media saat ini. Coba lagi nanti ya~ ⏳')
            return
          }
          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: 10 * 1024 * 1024,
              timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
            })
            const ext = downloaded.mimeType.split('/')[1]?.split(';')[0] || 'bin'
            const formData = new FormData()
            formData.append('reqtype', 'fileupload')
            formData.append('time', '72h')
            formData.append('fileToUpload', new Blob([downloaded.data], { type: downloaded.mimeType }), `upload.${ext}`)
            let res = await fetch('https://litterbox.catbox.moe/resources/internals/api.php', {
              method: 'POST',
              body: formData,
              signal: AbortSignal.timeout(20_000),
            })
            if (!res.ok) {
              const fallbackForm = new FormData()
              fallbackForm.append('reqtype', 'fileupload')
              fallbackForm.append('fileToUpload', new Blob([downloaded.data], { type: downloaded.mimeType }), `upload.${ext}`)
              res = await fetch('https://catbox.moe/user/api.php', {
                method: 'POST',
                body: fallbackForm,
                signal: AbortSignal.timeout(20_000),
              })
            }
            if (res.ok) {
              const url = (await res.text()).trim()
              if (url.startsWith('http')) {
                await commandContext.reply(frameTools('Tautan Media', `▹ 🔗 *Tautan Media Berhasil Dibuat:*\n${url}`))
                return
              }
            }
            throw new Error(`Upload error: ${res.status}`)
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'tourl upload failed')
            await commandContext.reply('Upload gagal nih, coba file lebih kecil ya~ 📁')
          }
        },
      })

      context.commands.register({
        name: 'hd',
        aliases: ['remini', 'upscale'],
        description: 'Tingkatkan kualitas gambar menjadi HD / jernih',
        category: 'tools',
        menuOrder: 32,
        cooldownMs: 5_000,
        handler: async (commandContext) => {
          const selected = sourceFor(commandContext)
          if (!selected || (selected.descriptor.kind !== 'image' && selected.descriptor.kind !== 'sticker')) {
            await commandContext.reply(`Kirim gambar dengan caption ${commandContext.prefix}hd, atau balas gambar lalu ketik ${commandContext.prefix}hd ya~ ✨`)
            return
          }

          if (selected.descriptor.sizeBytes && selected.descriptor.sizeBytes > 10 * 1024 * 1024) {
            await commandContext.reply('Ukuran gambar terlalu besar nih, maksimal 10 MB ya~ 📁')
            return
          }

          if (!commandContext.whatsapp.downloadMedia || !commandContext.whatsapp.sendMedia) return

          // Bucket hd (free 10/hari WIB, donatur tanpa batas di
          // enforce; shadow mencatat saja) sesudah validasi input.
          const quotaService = commandContext.services?.has?.('quota')
            ? commandContext.services.get<QuotaService>('quota')
            : undefined
          const senderJid = commandContext.message.senderJid ?? commandContext.message.remoteJid
          const reservation = quotaService?.reserveQuota(senderJid, 'hd')
          if (reservation && !reservation.ok) {
            await commandContext.reply(formatQuotaLimitMessage('hd', reservation, commandContext.prefix))
            return
          }

          // Semaphore HD 1 slot global, pola G2 (cermin STT): coba-ambil
          // SEBELUM kerja berat; penuh → tolak jujur, BUKAN antrean (D4).
          const releaseUpscaleSlot = tryAcquireUpscaleSlot()
          if (!releaseUpscaleSlot) {
            quotaService?.refundQuota(senderJid, 'hd')
            commandContext.logger.warn('hd upscale busy')
            await commandContext.reply('Lagi ada yang pakai HD nih, coba lagi sebentar ya~ 🙏')
            return
          }
          await commandContext.react('⏳')

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: 10 * 1024 * 1024,
              timeoutMs: 30_000,
            })
            const inputBuffer = Buffer.from(downloaded.data)

            // Pesan "lagi diproses" untuk input besar (≥1024 px, ~30–40 dtk
            // di ONNX lokal; input kecil ~6–14 dtk cukup react ⏳).
            // Dimensi tak terbaca — biarkan upscaleImage yang menolak
            // dengan jelas.
            try {
              const dims = await getImageDimensions(inputBuffer)
              if (Math.max(dims.width, dims.height) >= UPSCALE_MAX_SIDE_PX) {
                await commandContext.reply('Lagi di-HD-in ya, gambar besar butuh waktu sekitar semenit~ ⏳')
              }
            } catch {
              // Abaikan — upscaleImage memvalidasi ulang inputnya.
            }

            const upscaled = await upscaleImage(inputBuffer)

            // D3: SEMUA hasil dikirim sebagai dokumen (WA pasti mengompres
            // gambar 4096 px yang dikirim sebagai image) — byte utuh.
            // Bila RAM guard menurunkan input 1024 px ke 512 px, caption
            // menyebutnya jujur (hasil tetap 2048 px, dari input 512 px).
            const outSide = upscaled.outputPx.split('x')[0] || '2048'
            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'document',
              data: new Uint8Array(upscaled.buffer),
              mimeType: 'image/png',
              fileName: `hd-${outSide}.png`,
              caption: mediaCaption('Gambar HD', [`Gambar HD selesai dalam ${(upscaled.latencyMs / 1000).toFixed(1).replace('.', ',')} detik.`]),
            })
            quotaService?.commitQuota(senderJid, 'hd')
          } catch (error) {
            quotaService?.refundQuota(senderJid, 'hd')
            commandContext.logger.warn({ error }, 'hd upscale failed')
            await commandContext.reply('Waduh, gambar HD-nya belum berhasil dibuat nih. Coba kirim gambar lain atau ulangi sebentar lagi ya 🙏')
          } finally {
            releaseUpscaleSlot()
          }
        },
      })
}
