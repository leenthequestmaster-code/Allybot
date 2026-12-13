import type { Plugin, PluginContext, CommandContext } from '../contracts.js'
import { statSync, readFileSync, unlinkSync, copyFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'
import { randomUUID } from 'crypto'
import { loadConfig } from '../../services/music-config.js'
import { getTier } from '../../services/music-tiers.js'
import { checkCooldown, markCall } from '../../services/music-cooldown.js'
import { checkQuota, consumeQuota, restoreLimits, startRolloverInterval } from '../../services/music-limiter.js'
import { runOnce, stats as queueStats } from '../../services/music-queue.js'
import { initMusic, searchAndDownload, MusicError } from '../../services/music-service.js'
import { withTyping } from '../typing-helper.js'
import { formatQuotaLimitMessage, type QuotaService } from '../../services/quota-service.js'
import { frameTools, mediaCaption, toolsError } from '../../services/category-templates.js'

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function resolveSpotifyTrackQuery(rawQuery: string): Promise<string> {
  const match = rawQuery.match(/spotify\.com\/track\/([a-zA-Z0-9]+)/i)
  if (!match) return rawQuery
  const trackId = match[1]
  try {
    const resp = await fetch(`https://open.spotify.com/track/${trackId}`, {
      headers: {
        'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      },
      signal: AbortSignal.timeout(5_000),
    })
    if (!resp.ok) return rawQuery
    const html = await resp.text()
    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/i)?.[1]
    const ogDesc = html.match(/<meta property="og:description" content="([^"]+)"/i)?.[1]
    if (!ogTitle) return rawQuery
    const artist = ogDesc ? ogDesc.split(' · ')[0] : ''
    return artist ? `${ogTitle} ${artist}` : ogTitle
  } catch {
    return rawQuery
  }
}

function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const sec = s % 60
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
}

function formatBytes(b: number): string {
  if (b > 1073741824) return `${(b / 1073741824).toFixed(1)} GB`
  if (b > 1048576) return `${(b / 1048576).toFixed(1)} MB`
  return `${Math.round(b / 1024)} KB`
}

function isGroupJid(jid: string): boolean {
  return jid.endsWith('@g.us')
}

async function getDirSize(dir: string): Promise<number> {
  const { readdir } = await import('fs/promises')
  let total = 0
  try {
    const entries = await readdir(dir)
    for (const name of entries) {
      try {
        total += statSync(resolve(dir, name)).size
      } catch {
        //
      }
    }
  } catch {
    //
  }
  return total
}

// ─── Plugin ───────────────────────────────────────────────────────────────────

export const spotifyPlugin: Plugin = {
  name: 'spotify',
  version: '4.0.0',

  async load(context: PluginContext) {
    const logger = context.logger

    let config = loadConfig()
    restoreLimits()
    startRolloverInterval(config)
    await initMusic(config)

    // ── !spotify / !play / !lagu ───────────────────────────────────────────
    context.commands.register({
      name: 'spotify',
      aliases: ['play', 'lagu'],
      description: 'Download lagu MP3 + lirik. Contoh: !play duka last child',
      category: 'tools',
      menuOrder: 10,

      handler: async (ctx: CommandContext) => {
        config = loadConfig()

        let query = ctx.args.join(' ').trim()
        if (!query) {
          await ctx.reply('Kirim judul lagunya. Contoh: !play duka last child')
          return
        }

        if (query.includes('spotify.com/track/')) {
          const resolved = await resolveSpotifyTrackQuery(query)
          if (resolved !== query) {
            query = resolved
          }
        }

        const remoteJid = ctx.message.remoteJid
        const senderJid = ctx.message.senderJid ?? remoteJid
        const isGroup = isGroupJid(remoteJid)
        const quotaService = ctx.services.has('quota')
          ? ctx.services.get<QuotaService>('quota')
          : undefined
        const baseTier = getTier(senderJid, isGroup ? remoteJid : undefined, config)
        const tier = (quotaService?.isDonator(senderJid) && baseTier === 'free') ? 'premium' : baseTier

        // Cooldown
        const cooldown = checkCooldown(remoteJid, isGroup, tier, config)
        if (!cooldown.ok) {
          const secs = Math.ceil(cooldown.remaining / 1000)
          await ctx.reply(`Tunggu ${secs}s lagi.`)
          return
        }

        // Quota music lebur ke bucket daily_quotas (free 5 di enforce,
        // ceiling lama 10 di shadow; donatur tanpa batas). Tier
        // premium/owner dari config music lama tetap tanpa batas dan
        // tidak masuk bucket. Tanpa QuotaService: limiter JSON lama.
        const musicPremium = baseTier !== 'free'
        const bucketReservation = quotaService && !musicPremium
          ? quotaService.reserveQuota(senderJid, 'music')
          : undefined
        if (bucketReservation && !bucketReservation.ok) {
          await ctx.reply(formatQuotaLimitMessage('music', bucketReservation, ctx.prefix))
          return
        }
        if (!bucketReservation) {
          const quotaInfo = checkQuota(senderJid, tier, config)
          if (!quotaInfo.ok) {
            await ctx.reply(`⚠️ Jatah putar lagu kamu hari ini sudah habis (${quotaInfo.used}/${quotaInfo.quota} lagu).\n↳ Reset besok pukul 00:00 WIB. Donatur dapat jatah tanpa batas — cek ${ctx.prefix}donasi ya~`)
            return
          }
        }

        await ctx.react('⏳')

        const t0 = Date.now()
        let tmpPath: string | null = null
        let statusSent = false

        try {
          const result = await withTyping(
            ctx,
            () =>
              Promise.race([
                runOnce(
                  `music:${query.toLowerCase()}`,
                  () => searchAndDownload(query, tier, config),
                  config,
                ),
                new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new MusicError('DOWNLOAD_FAILED', 'Waktu unduh lagu habis (timeout 45 detik).')), 45_000),
                ),
              ]),
            { type: 'recording' },
          )

          statusSent = true

          // Copy ke tmpdir sebelum kirim (cache file immutable)
          const tmpDir = resolve(tmpdir(), 'allybot-music')
          mkdirSync(tmpDir, { recursive: true })
          tmpPath = resolve(tmpDir, `${randomUUID()}.mp3`)
          copyFileSync(result.filePath, tmpPath)

          // Kirim audio (validasi ukuran & header agar tidak memicu CouldNotDetermineFileTypeError)
          const audioData = readFileSync(tmpPath)
          if (audioData.length < 1024 || audioData.subarray(0, 15).toString('utf8').trimStart().startsWith('<')) {
            throw new MusicError('DOWNLOAD_FAILED', 'File audio tidak valid atau korup.')
          }
          if (!ctx.whatsapp.sendMedia) {
            throw new Error('sendMedia not available on this WhatsApp adapter')
          }
          await ctx.whatsapp.sendMedia(remoteJid, {
            kind: 'audio',
            data: new Uint8Array(audioData),
            mimeType: 'audio/mpeg',
            fileName: `${result.artist} - ${result.trackName}.mp3`,
          })

          // Caption metadata
          const elapsed = Date.now() - t0
          const bucketAfter = bucketReservation ? quotaService!.checkQuota(senderJid, 'music') : undefined
          const quotaAfter = bucketAfter
            ? { used: bucketAfter.used + bucketAfter.reserved - 1, quota: bucketAfter.limit === Infinity ? 999999 : bucketAfter.limit }
            : checkQuota(senderJid, tier, config)
          const quotaDisplay = quotaAfter.quota === 999999 ? '∞' : String(quotaAfter.quota)
          const yearStr = result.year ? ` (${result.year})` : ''
          const genreStr = result.genre ? ` • ${result.genre}` : ''
          const caption = mediaCaption('Spotify', [
            `*${result.trackName}*`,
            `${result.artist} · ${result.album}${yearStr}`,
            `${formatMs(result.durationMs)}${genreStr} · ${formatMs(elapsed)} · ${quotaAfter.used + 1}/${quotaDisplay}`,
          ])

          await ctx.reply(caption)

          // Lirik dikirim sebagai pesan terpisah agar tidak terpotong
          if (result.lyrics) {
            await ctx.reply(frameTools('Lirik', result.lyrics))
          }

          if (bucketReservation) quotaService!.commitQuota(senderJid, 'music')
          else consumeQuota(senderJid, config)
          markCall(remoteJid)
          await ctx.react('✅')

        } catch (e) {
          let errMsg = 'Gagal. Coba lagi nanti.'

          if (e instanceof MusicError) {
            switch (e.code) {
              case 'NOT_FOUND':
                errMsg = `Lagu "${query}" tidak ditemukan.`
                break
              case 'ARL_EXPIRED':
                errMsg = 'Deezer session expired, tunggu admin update.'
                break
              case 'REGION_LOCKED':
                errMsg = 'Lagu ini tidak tersedia di region server.'
                break
              case 'CIRCUIT_OPEN':
                errMsg = 'Deezer sedang tidak bisa diakses. Coba lagi nanti.'
                break
              case 'DOWNLOAD_FAILED':
                errMsg = 'Gagal download audio. Coba judul lain.'
                break
            }
          }

          if (bucketReservation) quotaService!.refundQuota(senderJid, 'music')
          logger.error({ err: e, query }, 'music pipeline error')
          await ctx.react('❌')
          await ctx.reply(toolsError(errMsg))
          markCall(remoteJid)

        } finally {
          if (tmpPath) {
            try { unlinkSync(tmpPath) } catch { /* best effort */ }
          }
        }
      },
    })

    // ── !musicstats (owner only) ───────────────────────────────────────────
    context.commands.register({
      name: 'musicstats',
      description: 'Statistik music plugin (owner only)',
      category: 'tools',
      hidden: true,

      handler: async (ctx: CommandContext) => {
        config = loadConfig()
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const tier = getTier(senderJid, undefined, config)

        if (tier !== 'owner') {
          await ctx.reply('Bukan owner.')
          return
        }

        const qs = queueStats()
        const audioDir = resolve(process.cwd(), 'data/cache/audio')
        const diskBytes = await getDirSize(audioDir)

        const report =
          `*Music Stats*\n\n` +
          `Queue: ${qs.active} active, ${qs.waiting} waiting, ${qs.inflight} in-flight\n` +
          `Cache: ${formatBytes(diskBytes)} (${audioDir})`

        await ctx.reply(frameTools('Music Stats', report))
      },
    })
  },
}
