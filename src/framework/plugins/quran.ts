import { lookupVerse } from '../../services/islamic-lookups.js'
import { LookupMiss } from '../../services/lookup-http.js'
import { getOptionalRedis } from './optional-redis.js'
import type { Plugin, PluginContext, CommandContext } from '../contracts.js'
import { getAyat } from '../../services/quran-api.js'
import { frameUtility, utilityError } from '../../services/category-templates.js'

export const quranPlugin: Plugin = {
  name: 'quran',
  version: '1.0.0',
  
  load: (context: PluginContext) => {
    context.commands.register({
      name: 'ayat',
      category: 'utility',
      description: 'Baca ayat pilihan atau acak dengan terjemahan Kemenag RI',
      cooldownMs: 3_000,
      async handler(ctx) {
        const query = ctx.args.join(' ').trim()
        const match = /^([1-9]\d{0,2}):([1-9]\d{0,2})$/.exec(query)
        if (query && (!match || Number(match[1]) > 114 || Number(match[2]) > 286)) {
          return ctx.reply(`Format: ${ctx.prefix}ayat 2:255 atau ${ctx.prefix}ayat untuk ayat acak.`)
        }
        try {
          const verse = await lookupVerse(getOptionalRedis(ctx), query)
          await ctx.reply(frameUtility('Ayat Al-Quran', [
            `• *${verse.name}* (${verse.address})`, verse.arabic, '', verse.translation,
            '', 'AlQuran Cloud · quran-uthmani · Kemenag RI (id.indonesian)',
          ].join('\n')))
        } catch (err) {
          await ctx.reply(utilityError(err instanceof LookupMiss
            ? 'Ayatnya nggak ketemu. Periksa lagi nomor surah dan ayatnya ya.'
            : 'Ayatnya belum bisa diambil sekarang. Coba lagi nanti ya.'))
        }
      },
    })

    context.commands.register({
      name: 'quran',
      description: 'Baca ayat Quran beserta terjemahannya',
      category: 'utility',
      
      handler: async (ctx: CommandContext) => {
        const query = ctx.args.join(' ').trim()
        
        if (!query) {
          await ctx.reply('Ketik surah sama ayatnya ya. Contoh: `!quran 2:255`')
          return
        }
        
        const match = query.match(/^(\d+):(\d+)$/)
        if (!match) {
          await ctx.reply('Formatnya kurang pas. Pake titik dua ya, contoh: `!quran 2:255`')
          return
        }

        const surah = parseInt(match[1]!, 10)
        const ayat = parseInt(match[2]!, 10)

        try {
          const result = await getAyat(surah, ayat)
          
          const message = frameUtility('Quran Ayat', [
            `• *Surah* : ${result.surah_name}`,
            `◦ *Ayat*  : ${result.nomor_ayat}`,
            `${result.arab}`,
            '',
            `_${result.latin}_`,
            '',
            `> "${result.arti}"`,
          ].join('\n'), { footer: true })
                          
          await ctx.reply(message)
        } catch (err: any) {
          // Detail error hanya ke log; user menerima pesan ramah tetap.
          ctx.logger.warn({ err }, 'quran lookup failed')
          const raw = err instanceof Error ? err.message : ''
          const friendly = /Surah nggak valid/.test(raw)
            ? 'Surahnya tidak valid. Al-Qur\'an hanya punya 114 surah.'
            : /Ayat nggak valid/.test(raw)
              ? 'Ayatnya tidak valid untuk surah itu. Coba periksa nomor ayatnya ya.'
              : 'Ayatnya belum bisa diambil sekarang. Coba lagi sebentar lagi ya.'
          await ctx.reply(utilityError(friendly))
        }
      },
    })
  },
}
