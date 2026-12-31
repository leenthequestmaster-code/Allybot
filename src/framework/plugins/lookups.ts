import type { CommandContext, PluginContext } from '../contracts.js'
import { frameTools, mediaCaption, toolsError } from '../../services/category-templates.js'
import { LookupMiss } from '../../services/lookup-http.js'
import { avatar, avatarStyles, definition, pokemon, pokemonSprite, series } from '../../services/public-lookups.js'
import { playTrivia } from '../../services/trivia.js'
import { getOptionalRedis } from './optional-redis.js'

function failure(error: unknown, missing: string, subject: string) {
  return toolsError(error instanceof LookupMiss ? missing : subject + ' belum bisa diambil. Coba lagi sebentar lagi ya.')
}

async function sendImage(ctx: CommandContext, encoded: string, caption: string) {
  if (!ctx.whatsapp.sendMedia) return ctx.reply('Gambar belum bisa dikirim di sini.')
  await ctx.whatsapp.sendMedia(ctx.message.remoteJid, {
    kind: 'image', mimeType: 'image/png', data: Buffer.from(encoded, 'base64'), caption,
  })
}

export function registerLookupCommands(context: PluginContext) {
  context.commands.register({
    name: 'pokemon',
    description: 'Cari tipe, kemampuan, dan statistik Pokémon',
    category: 'tools',
    cooldownMs: 3_000,
    async handler(ctx) {
      const query = ctx.args.join('-').toLowerCase()
      if (!/^(?:[1-9]\d{0,4}|[a-z][a-z0-9-]{0,49})$/.test(query)) {
        return ctx.reply(`Format: ${ctx.prefix}pokemon <nama atau nomor>. Contoh: ${ctx.prefix}pokemon pikachu`)
      }
      const redis = getOptionalRedis(ctx)
      try {
        const info = await pokemon(redis, query)
        const caption = frameTools(`Pokémon #${info.id} · ${info.name}`, [
          '• Tipe: ' + info.types.join(', '),
          '• Kemampuan: ' + info.abilities.join(', '),
          '• Statistik: ' + info.stats.join(' · '),
          'PokéAPI',
        ].join('\n'))
        if (info.sprite && ctx.whatsapp.sendMedia) {
          const image = await pokemonSprite(redis, info.sprite).catch(() => undefined)
          if (image) return sendImage(ctx, image, caption)
          return ctx.reply(caption + '\nGambarnya belum bisa diambil.')
        }
        await ctx.reply(caption)
      } catch (err) {
        await ctx.reply(failure(err, 'Pokémon itu nggak ketemu.', 'Info Pokémon'))
      }
    },
  })

  context.commands.register({
    name: 'series',
    description: 'Cari info serial TV dari TVmaze',
    category: 'tools',
    cooldownMs: 3_000,
    async handler(ctx) {
      const query = ctx.args.join(' ').trim()
      if (!query || query.length > 100) return ctx.reply(`Format: ${ctx.prefix}series <judul serial>`)
      try {
        const show = await series(getOptionalRedis(ctx), query)
        await ctx.reply(frameTools(show.name, [
          '• Status: ' + show.status,
          show.premiere && '• Tayang perdana: ' + show.premiere,
          show.genres.length && '• Genre: ' + show.genres.join(', '),
          show.summary, 'Sumber: TVmaze (CC BY-SA) · ' + show.url,
        ].filter(Boolean).join('\n')))
      } catch (err) {
        await ctx.reply(failure(err, 'Serial itu nggak ketemu di TVmaze.', 'Info serial'))
      }
    },
  })

  context.commands.register({
    name: 'arti',
    description: 'Cari definisi kata bahasa Inggris',
    category: 'tools',
    cooldownMs: 3_000,
    async handler(ctx) {
      const word = ctx.args.join(' ').toLowerCase()
      if (!/^[a-z][a-z'-]{0,49}$/.test(word)) return ctx.reply(`Format: ${ctx.prefix}arti <kata bahasa Inggris>`)
      try {
        const entry = await definition(getOptionalRedis(ctx), word)
        await ctx.reply(frameTools(word + ' (' + entry.part + ')', [
          entry.text, ['Free Dictionary API', entry.license].filter(Boolean).join(' · '),
        ].join('\n')))
      } catch (err) {
        await ctx.reply(failure(err, 'Kata itu nggak ketemu di kamus bahasa Inggris.', 'Definisinya'))
      }
    },
  })

  context.commands.register({
    name: 'avatar',
    description: 'Buat avatar DiceBear dari nama',
    category: 'tools',
    cooldownMs: 3_000,
    async handler(ctx) {
      const parts = ctx.args.join(' ').split('|').map(value => value.trim())
      const [seed, style = avatarStyles[0]] = parts
      if (!seed || seed.length > 80 || parts.length > 2 || !avatarStyles.some(item => item === style)) {
        return ctx.reply(`Format: ${ctx.prefix}avatar <nama> | <gaya>. Pilih ${avatarStyles.join(' atau ')}.`)
      }
      try {
        const image = await avatar(getOptionalRedis(ctx), seed, style)
        await sendImage(ctx, image, mediaCaption('Avatar', ['DiceBear · ' + style + ' (CC0)']))
      } catch (err) {
        await ctx.reply(failure(err, 'Gaya avatar itu nggak ketemu.', 'Avatarnya'))
      }
    },
  })

  context.commands.register({
    name: 'kuis',
    description: 'Main kuis pilihan ganda dari Open Trivia DB',
    category: 'fun',
    cooldownMs: 1_000,
    async handler(ctx) {
      const choice = ctx.args.join(' ').toUpperCase()
      if (!/^[A-D]?$/.test(choice)) return ctx.reply(`Ketik ${ctx.prefix}kuis atau jawab pakai ${ctx.prefix}kuis A sampai D.`)
      const { remoteJid, senderJid } = ctx.message
      try {
        const player = senderJid ?? (remoteJid.endsWith('@g.us') ? '' : remoteJid)
        const result = await playTrivia(getOptionalRedis(ctx), remoteJid, player, choice)
        if (result.status === 'expired') return ctx.reply(`Belum ada soal aktif. Ketik ${ctx.prefix}kuis dulu ya.`)
        if (result.status === 'answered') {
          return ctx.reply(result.correct ? 'Betul! Jawaban kamu benar.' : `Belum tepat. Jawabannya ${result.answer}.`)
        }
        await ctx.reply(frameTools('Kuis', [
          result.question,
          ...result.choices.map((text, index) => 'ABCD'[index] + '. ' + text),
          `Jawab pakai ${ctx.prefix}kuis <A/B/C/D> dalam 2 menit.`,
          'Open Trivia DB · CC BY-SA 4.0',
        ].join('\n')))
      } catch (err) {
        await ctx.reply(failure(err, 'Soal kuisnya lagi kosong.', 'Kuisnya'))
      }
    },
  })
}
