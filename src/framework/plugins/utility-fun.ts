import { randomInt, createHash } from 'node:crypto'
import {
  getChlonaPortraitPicker,
  loadChlonaPortrait,
  pickChlonaCaption,
} from '../../services/chlona-visual-service.js'
import {
  CHLONA_STICKER_PACK_NAME,
  CHLONA_STICKER_PUBLISHER,
  formatChlonaStickerList,
  loadAllChlonaStickers,
  loadChlonaSticker,
  pickRandomChlonaSticker,
  resolveChlonaSticker,
  type ChlonaSticker,
} from '../../services/chlona-sticker-service.js'
import { setStickerExif } from '../../services/sticker-exif.js'
import type { CommandContext, PluginContext } from '../contracts.js'
import { frameFun, funError } from '../../services/output-templates-fun-developer-system.js'

const FUN_COOLDOWN_MS = 1_500
const MAX_QUERY_LENGTH = 80
const RPS_CHALLENGE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const MAX_RPS_CHALLENGES = 100

export const TRUTH_PROMPTS = [
  'Apa hal kecil yang paling membuatmu senang minggu ini?',
  'Apa kebiasaan yang sedang ingin kamu perbaiki bulan ini?',
  'Siapa di grup ini yang paling sering bikin suasana jadi cair?',
  'Apa keputusan sederhana yang ternyata paling membantumu belakangan ini?',
  'Apa satu keterampilan baru yang ingin kamu pelajari tahun ini?',
  'Makanan sederhana apa yang selalu berhasil memperbaiki suasana hatimu?',
  'Apa lagu yang diam-diam paling sering kamu putar ulang akhir-akhir ini?',
  'Kapan terakhir kali kamu tertawa sampai lupa waktu, dan karena apa?',
  'Jika punya satu hari libur tanpa gangguan sama sekali, kamu mau melakukan apa?',
  'Apa benda di kamarmu yang paling lama kamu simpan dan masih kamu sukai?',
  'Apa hal paling random yang pernah kamu cari di internet tengah malam?',
  'Siapa teman yang biasanya paling cepat kamu hubungi saat ada kabar seru?',
  'Apa film atau serial yang menurutmu pantas ditonton ulang berkali-kali?',
  'Hal apa yang dulu terasa sulit buatmu, tapi sekarang sudah jadi biasa?',
  'Jika bisa mengulang satu momen santai bersama teman, momen mana yang kamu pilih?',
  'Apa nasihat terbaik yang pernah kamu dengar dan masih kamu pegang sampai sekarang?',
] as const

export const DARE_PROMPTS = [
  'Kirim satu pujian yang tulus kepada salah satu anggota grup.',
  'Tulis satu kalimat penyemangat hanya dengan tepat tiga kata.',
  'Kirim tiga emoji yang paling menggambarkan harimu hari ini tanpa teks tambahan.',
  'Bagikan satu rekomendasi lagu favoritmu tanpa menjelaskan alasannya.',
  'Ucapkan terima kasih kepada seseorang di grup atas hal kecil yang pernah ia lakukan.',
  'Perkenalkan dirimu lagi dalam satu kalimat seolah kamu pembawa acara berita.',
  'Kirim kata pertama yang muncul di pikiranmu saat mendengar kata "akhir pekan".',
  'Ganti gaya bicaramu di pesan berikutnya menjadi bahasa Indonesia yang super baku.',
  'Berikan rating 1 sampai 10 untuk cuaca di tempatmu hari ini beserta satu alasannya.',
  'Tantang satu anggota grup lain untuk ikut membalas pesanmu dalam waktu satu menit.',
  'Tulis satu pantun dua baris spontan tentang grup ini.',
  'Sebutkan tiga benda terdekat di sebelah kananmu sekarang juga.',
  'Kirim satu fakta unik singkat yang kamu tahu kepada isi grup.',
  'Balas pesan terakhir sebelum kamu dengan kalimat paling ramah yang bisa kamu buat.',
  'Pilih satu warna yang menggambarkan suasana hatimu sekarang dan tulis alasannya.',
  'Tulis daftar tiga makanan favoritmu dari yang paling wajib sampai cadangan.',
] as const

const RPS_CHOICES = ['batu', 'gunting', 'kertas'] as const

export const EIGHT_BALL_ANSWERS = [
  'Bisa jadi.',
  'Kemungkinannya cukup besar.',
  'Belum tentu; coba lihat lagi situasinya.',
  'Untuk sekarang, jawabannya belum jelas.',
  'Tanda-tandanya mengarah ke iya.',
  'Sepertinya belum.',
  'Coba tanyakan lagi nanti.',
  'Jawabannya: iya.',
  'Peluangnya terbuka lebar, tinggal eksekusinya.',
  'Lebih aman siapkan rencana cadangan dulu.',
  'Fokus pada langkah kecilnya dulu, hasilnya bakal ikut.',
  'Kelihatannya masih butuh waktu sedikit lagi.',
  'Sangat mungkin terjadi kalau kamu mulai hari ini.',
  'Jangan terburu-buru; tunggu momen yang lebih pas.',
  'Anginnya lagi mendukungmu.',
  'Ragu-ragu? Tandanya perlu dicek ulang.',
] as const

interface RpsChallenge {
  readonly challengerJid: string
  readonly challengedJid: string
  challengerChoice?: string
  challengedChoice?: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly groupJid?: string
}

function usage(context: CommandContext, command: string, example: string): string {
  return `Format: ${context.prefix}${command} ${example}`
}

function boundText(value: string, max = MAX_QUERY_LENGTH): string | undefined {
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : undefined
}

function sanitizeMarkdownInline(value: string): string {
  return value.replace(/[\r\n*]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function formatRemainingTime(expiresAt: number, now = Date.now()): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const mins = Math.floor(remainingSec / 60)
  const secs = remainingSec % 60
  return `Sisa ${mins} menit ${secs} detik`
}

function parseRoll(input: string): { count: number; sides: number } | undefined {
  const match = /^(\d{1,2})d(\d{1,3})$/i.exec(input)
  if (!match) return undefined
  const count = Number(match[1])
  const sides = Number(match[2])
  if (count < 1 || count > 10 || sides < 2 || sides > 100) return undefined
  return { count, sides }
}

function randomChoice<T>(values: readonly T[]): T {
  return values[randomInt(values.length)]
}

function normalizeJid(jid: string): string {
  const trimmed = jid.trim()
  const at = trimmed.lastIndexOf('@')
  if (at <= 0) return trimmed
  const local = trimmed.slice(0, at).split(':', 1)[0]
  return `${local}@${trimmed.slice(at + 1)}`
}

function jidUserPart(jid: string): string {
  const normalized = normalizeJid(jid)
  const at = normalized.lastIndexOf('@')
  return at > 0 ? normalized.slice(0, at) : normalized
}

function isSameJid(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const normA = normalizeJid(a)
  const normB = normalizeJid(b)
  if (normA === normB) return true
  const userA = jidUserPart(normA)
  const userB = jidUserPart(normB)
  return Boolean(userA && userB && userA === userB)
}

function challengeKey(challengerJid: string, challengedJid: string): string {
  return createHash('sha256')
    .update(`${jidUserPart(challengerJid)}:${jidUserPart(challengedJid)}`)
    .digest('hex')
    .slice(0, 32)
}

export function registerUtilityFunCommands(context: PluginContext): void {
  const rpsChallenges = new Map<string, RpsChallenge>()

  const pruneChallenges = (now = Date.now()): void => {
    for (const [key, challenge] of rpsChallenges) {
      if (challenge.expiresAt < now) {
        rpsChallenges.delete(key)
      }
    }
  }

  setInterval(() => pruneChallenges(), 60_000).unref()

  const findUserChallenge = (userJid: string): RpsChallenge | undefined => {
    for (const challenge of rpsChallenges.values()) {
      if (isSameJid(challenge.challengerJid, userJid) || isSameJid(challenge.challengedJid, userJid)) {
        return challenge
      }
    }
    return undefined
  }

  const createChallenge = (challengerJid: string, challengedJid: string, groupJid?: string): RpsChallenge => {
    pruneChallenges()
    while (rpsChallenges.size >= MAX_RPS_CHALLENGES) {
      const oldestKey = rpsChallenges.keys().next().value
      if (oldestKey === undefined) break
      rpsChallenges.delete(oldestKey)
    }
    const now = Date.now()
    const challenge: RpsChallenge = {
      challengerJid: normalizeJid(challengerJid),
      challengedJid: normalizeJid(challengedJid),
      createdAt: now,
      expiresAt: now + RPS_CHALLENGE_TTL_MS,
      groupJid,
    }
    rpsChallenges.set(challengeKey(challengerJid, challengedJid), challenge)
    return challenge
  }

  const setChoice = (
    challengerJid: string,
    challengedJid: string,
    playerJid: string,
    choice: string,
  ): { ok: boolean; existingChoice?: string } => {
    const key = challengeKey(challengerJid, challengedJid)
    const challenge = rpsChallenges.get(key)
    if (!challenge) return { ok: false }
    if (isSameJid(playerJid, challenge.challengerJid)) {
      if (challenge.challengerChoice) {
        return { ok: false, existingChoice: challenge.challengerChoice }
      }
      challenge.challengerChoice = choice
      return { ok: true }
    }
    if (isSameJid(playerJid, challenge.challengedJid)) {
      if (challenge.challengedChoice) {
        return { ok: false, existingChoice: challenge.challengedChoice }
      }
      challenge.challengedChoice = choice
      return { ok: true }
    }
    return { ok: false }
  }

  const resolveChallenge = (
    challengerJid: string,
    challengedJid: string,
  ): { result: string; winner: 'challenger' | 'challenged' | 'draw'; challengerChoice: string; challengedChoice: string } | undefined => {
    const key = challengeKey(challengerJid, challengedJid)
    const challenge = rpsChallenges.get(key)
    if (!challenge || !challenge.challengerChoice || !challenge.challengedChoice) return undefined
    const player = challenge.challengerChoice
    const opponent = challenge.challengedChoice
    let result: string
    let winner: 'challenger' | 'challenged' | 'draw'
    if (player === opponent) {
      result = 'Seri!'
      winner = 'draw'
    } else if (
      (player === 'batu' && opponent === 'gunting') ||
      (player === 'gunting' && opponent === 'kertas') ||
      (player === 'kertas' && opponent === 'batu')
    ) {
      result = 'Challenger menang!'
      winner = 'challenger'
    } else {
      result = 'Challenged menang!'
      winner = 'challenged'
    }
    rpsChallenges.delete(key)
    return { result, winner, challengerChoice: player, challengedChoice: opponent }
  }

  context.commands.register({
    name: 'random',
    description: 'Pilih angka acak dalam rentang tertentu',
    category: 'fun',
    menuOrder: 10,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => {
      const prefix = commandContext.prefix
      const [minText, maxText] = commandContext.args
      const min = minText ? Number(minText) : undefined
      const max = maxText ? Number(maxText) : undefined
      if (min === undefined || max === undefined || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < -1_000_000 || max > 1_000_000 || min > max) {
        await commandContext.reply(funError(usage(commandContext, 'random', '<min> <max>') + `\nContoh: \`${prefix}random 1 100\``))
        return
      }
      await commandContext.reply(frameFun('Angka Acak', `★ 🎲 Angka acaknya: *${randomInt(min as number, (max as number) + 1)}*`))
    },
  })

  context.commands.register({
    name: 'choose',
    description: 'Memilih satu opsi secara acak',
    category: 'fun',
    menuOrder: 11,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => {
      const prefix = commandContext.prefix
      const rawOptions = commandContext.args.join(' ').split('|').map((value) => value.trim()).filter(Boolean)
      const options = rawOptions.map(sanitizeMarkdownInline).filter(Boolean)
      if (
        rawOptions.length !== options.length ||
        options.length < 2 ||
        options.length > 20 ||
        rawOptions.some((value) => value.length > 80)
      ) {
        await commandContext.reply(funError(usage(commandContext, 'choose', '<opsi 1> | <opsi 2>') + `\nContoh: \`${prefix}choose teh | kopi\``))
        return
      }
      await commandContext.reply(frameFun('Pilihan Acak', `★ 🎯 Pilihanku: *${randomChoice(options)}*`))
    },
  })

  context.commands.register({
    name: 'flip',
    description: 'Lempar koin',
    category: 'fun',
    menuOrder: 12,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => commandContext.reply(frameFun('Lempar Koin', `★ 🪙 Hasil lempar koin: *${randomChoice(['Kepala', 'Ekor'])}*`)),
  })

  context.commands.register({
    name: 'roll',
    aliases: ['dice'],
    description: 'Lempar dadu, misalnya 2d6',
    category: 'fun',
    menuOrder: 13,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => {
      const prefix = commandContext.prefix
      const dice = parseRoll(commandContext.args[0] ?? '')
      if (!dice) {
        await commandContext.reply(funError(usage(commandContext, 'roll', '<jumlah>d<sisi>') + `\nContoh: \`${prefix}roll 2d6\``))
        return
      }
      const results = Array.from({ length: dice.count }, () => randomInt(1, dice.sides + 1))
      await commandContext.reply(frameFun('Lempar Dadu', `★ 🎲 ${dice.count}d${dice.sides}: ${results.join(', ')}\n★ Total: *${results.reduce((sum, value) => sum + value, 0)}*`))
    },
  })

  context.commands.register({
    name: 'truth',
    aliases: ['jujur'],
    description: 'Dapatkan pertanyaan truth ringan',
    category: 'fun',
    hidden: true,
    menuOrder: 14,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => commandContext.reply(frameFun('Truth', `★ 🗣️ *Truth:* ${randomChoice(TRUTH_PROMPTS)}`)),
  })

  context.commands.register({
    name: 'dare',
    aliases: ['tantangan'],
    description: 'Dapatkan tantangan ringan yang aman',
    category: 'fun',
    hidden: true,
    menuOrder: 15,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => commandContext.reply(frameFun('Dare', `★ 🎯 *Dare:* ${randomChoice(DARE_PROMPTS)}`)),
  })

  context.commands.register({
    name: 'rps',
    aliases: ['suit'],
    description: 'Main batu gunting kertas PvP (Private Chat)',
    category: 'fun',
    menuOrder: 16,
    cooldownMs: FUN_COOLDOWN_MS,
    freshness: { maxAgeMs: 30_000 },
    scope: 'both',
    handler: async (commandContext) => {
      pruneChallenges()
      const prefix = commandContext.prefix
      const args = commandContext.args
      const subcommand = args[0]?.toLowerCase()
      const senderJid = commandContext.message.senderJid
      if (!senderJid) return

      const isGroup = commandContext.message.remoteJid.endsWith('@g.us')
      const isPrivate = !isGroup

      if (!subcommand || subcommand === 'help') {
        await commandContext.reply(frameFun('Suit PvP', [
          '✊ *Suit PvP (Player vs Player)*',
          '',
          'Cara main:',
          `1. Di grup: \`${prefix}rps challenge @pemain\` untuk menantang`,
          '2. Kedua pemain akan diminta pilih di *Private Chat (PM)*',
          `3. Di PM: \`${prefix}rps batu|gunting|kertas\` untuk memilih`,
          '4. Hasil akan diumumkan setelah keduanya memilih',
          '',
          'Command:',
          `• \`${prefix}rps challenge @user\` - Tantang pemain`,
          `• \`${prefix}rps accept\` - Terima tantangan (di PM)`,
          `• \`${prefix}rps <batu|gunting|kertas>\` - Pilih (di PM)`,
          `• \`${prefix}rps cancel\` - Batalkan tantangan`,
          `• \`${prefix}rps status\` - Lihat status tantangan aktif`,
        ].join('\n'), { footer: true }))
        return
      }

      if (subcommand === 'challenge') {
        if (isPrivate) {
          await commandContext.reply(funError('Command challenge hanya bisa digunakan di grup.'))
          return
        }
        const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
        if (!target) {
          await commandContext.reply(funError(`Mention atau reply pemain yang ingin ditantang. Contoh: \`${prefix}rps challenge @user\``))
          return
        }
        if (isSameJid(target, senderJid)) {
          await commandContext.reply(funError('Tidak bisa menantang diri sendiri.'))
          return
        }

        const botJid = commandContext.whatsapp?.userJid
        if (botJid && isSameJid(target, botJid)) {
          await commandContext.reply(funError('Tidak bisa menantang bot untuk Suit PvP.'))
          return
        }

        if (findUserChallenge(senderJid)) {
          await commandContext.reply(funError(`Kamu masih memiliki tantangan Suit PvP aktif. Selesaikan atau ketik \`${prefix}rps cancel\` terlebih dahulu.`))
          return
        }

        if (findUserChallenge(target)) {
          await commandContext.reply(funError('Lawan tersebut sedang memiliki tantangan Suit PvP aktif dengan pemain lain.'))
          return
        }

        createChallenge(senderJid, target, commandContext.message.remoteJid)

        // Send challenge notification to both players via PM
        const challengeMsg = [
          '✊ *Tantangan Suit PvP*',
          '',
          `🎯 *Challenger* : @${jidUserPart(senderJid)}`,
          `🎯 *Challenged* : @${jidUserPart(target)}`,
          '',
          'Kedua pemain: silakan buka Private Chat dengan Allybot dan ketik:',
          `\`${prefix}rps batu\` atau \`${prefix}rps gunting\` atau \`${prefix}rps kertas\``,
          '',
          `⏰ Tantangan berlaku ${RPS_CHALLENGE_TTL_MS / 60000} menit.`,
        ].join('\n')

        await commandContext.reply(frameFun('Tantangan Suit PvP', challengeMsg), { mentions: [senderJid, target] })

        // Also send PM to both players
        const whatsapp = commandContext.whatsapp
        if (whatsapp) {
          const failedDmJids: string[] = []
          try {
            await whatsapp.sendText(
              normalizeJid(senderJid),
              frameFun('Tantangan Suit PvP', `★ ✊ Kamu menantang @${jidUserPart(target)} untuk Suit PvP!\n\nKetik pilihanmu di sini: \`${prefix}rps batu\`, \`${prefix}rps gunting\`, atau \`${prefix}rps kertas\`\n\n⏰ Berlaku ${RPS_CHALLENGE_TTL_MS / 60000} menit.`),
              { mentions: [normalizeJid(target)] },
            )
          } catch (err) {
            failedDmJids.push(normalizeJid(senderJid))
            context.logger?.warn?.({ err }, 'Gagal mengirim DM tantangan RPS ke challenger')
          }

          try {
            await whatsapp.sendText(
              normalizeJid(target),
              frameFun('Tantangan Suit PvP', `★ ✊ @${jidUserPart(senderJid)} menantangmu untuk Suit PvP!\n\nKetik pilihanmu di sini: \`${prefix}rps batu\`, \`${prefix}rps gunting\`, atau \`${prefix}rps kertas\`\n\nAtau ketik \`${prefix}rps accept\` untuk menerima.\n\n⏰ Berlaku ${RPS_CHALLENGE_TTL_MS / 60000} menit.`),
              { mentions: [normalizeJid(senderJid)] },
            )
          } catch (err) {
            failedDmJids.push(normalizeJid(target))
            context.logger?.warn?.({ err }, 'Gagal mengirim DM tantangan RPS ke challenged')
          }

          if (failedDmJids.length > 0) {
            const tags = failedDmJids.map((j) => `@${jidUserPart(j)}`).join(', ')
            await commandContext.reply(
              funError(`⚠️ Gagal mengirim DM ke ${tags}. Pastikan sudah mengirim pesan ke Private Chat bot terlebih dahulu untuk memilih.`),
              { mentions: failedDmJids },
            )
          }
        }
        return
      }

      if (subcommand === 'accept') {
        if (isGroup) {
          await commandContext.reply(funError('Command accept hanya bisa digunakan di Private Chat.'))
          return
        }
        // Find challenge where this user is challenged
        let foundChallenge: RpsChallenge | undefined
        for (const challenge of rpsChallenges.values()) {
          if (isSameJid(challenge.challengedJid, senderJid) && !challenge.challengedChoice) {
            foundChallenge = challenge
            break
          }
        }
        if (!foundChallenge) {
          await commandContext.reply(funError('Tidak ada tantangan yang menunggu konfirmasimu.'))
          return
        }
        await commandContext.reply(frameFun('Suit PvP', `★ ✅ Tantangan diterima! Sekarang pilih: \`${prefix}rps batu\`, \`${prefix}rps gunting\`, atau \`${prefix}rps kertas\``))
        return
      }

      if (subcommand === 'cancel') {
        let cancelled = false
        for (const [key, challenge] of rpsChallenges) {
          if (isSameJid(challenge.challengerJid, senderJid) || isSameJid(challenge.challengedJid, senderJid)) {
            rpsChallenges.delete(key)
            cancelled = true
          }
        }
        await commandContext.reply(cancelled ? frameFun('Suit PvP', '★ ✅ Tantangan dibatalkan.') : funError('Tidak ada tantangan aktif untuk dibatalkan.'))
        return
      }

      if (subcommand === 'status') {
        const now = Date.now()
        const challenges = Array.from(rpsChallenges.values()).filter(
          c => isSameJid(c.challengerJid, senderJid) || isSameJid(c.challengedJid, senderJid)
        )
        if (challenges.length === 0) {
          await commandContext.reply(funError('Tidak ada tantangan aktif.'))
          return
        }
        await commandContext.reply(frameFun('Status Suit PvP', challenges.map(c =>
          `✊ @${jidUserPart(c.challengerJid)} vs @${jidUserPart(c.challengedJid)}\n` +
          `   Challenger: ${c.challengerChoice ?? 'belum pilih'}\n` +
          `   Challenged: ${c.challengedChoice ?? 'belum pilih'}\n` +
          `   Kedaluwarsa: ${formatRemainingTime(c.expiresAt, now)}`
        ).join('\n\n')), { mentions: challenges.flatMap(c => [c.challengerJid, c.challengedJid]) })
        return
      }

      // Handle choice input: batu, gunting, kertas
      if (!RPS_CHOICES.includes(subcommand as typeof RPS_CHOICES[number])) {
        await commandContext.reply(funError(usage(commandContext, 'rps', '<batu|gunting|kertas>') + `\nAtau gunakan \`${prefix}rps help\` untuk bantuan.`))
        return
      }

      if (isGroup) {
        await commandContext.reply(funError('Pilih pilihan di *Private Chat* dengan Allybot, bukan di grup.'))
        return
      }

      const foundChallenge = findUserChallenge(senderJid)
      if (!foundChallenge) {
        await commandContext.reply(funError(`Tidak ada tantangan aktif untukmu. Minta seseorang menantangmu dengan \`${prefix}rps challenge @kamu\` di grup.`))
        return
      }

      const choice = subcommand
      const choiceRes = setChoice(foundChallenge.challengerJid, foundChallenge.challengedJid, senderJid, choice)
      if (!choiceRes.ok) {
        if (choiceRes.existingChoice) {
          await commandContext.reply(
            funError(`⚠️ Kamu sudah memilih *${choiceRes.existingChoice}* dan tidak dapat mengubah pilihan. Menunggu lawan...`),
          )
        } else {
          await commandContext.reply(funError('Gagal mencatat pilihan. Coba lagi.'))
        }
        return
      }

      await commandContext.reply(frameFun('Suit PvP', `★ ✅ Pilihan *${choice}* dicatat. Menunggu lawan...`))

      // Check if both have chosen
      const resolved = resolveChallenge(foundChallenge.challengerJid, foundChallenge.challengedJid)
      if (resolved) {
        const whatsapp = commandContext.whatsapp
        const challengerTag = `@${jidUserPart(foundChallenge.challengerJid)}`
        const challengedTag = `@${jidUserPart(foundChallenge.challengedJid)}`
        const winnerLine =
          resolved.winner === 'challenger'
            ? `🏆 Pemenang: ${challengerTag}`
            : resolved.winner === 'challenged'
              ? `🏆 Pemenang: ${challengedTag}`
              : `🤝 Seri antara ${challengerTag} dan ${challengedTag}`
        const resultMentions = [foundChallenge.challengerJid, foundChallenge.challengedJid]
        const resultMsg = [
          '✊ *Suit PvP Selesai!*',
          '',
          `🎯 *Challenger* : ${resolved.challengerChoice} (${challengerTag})`,
          `🎯 *Challenged* : ${resolved.challengedChoice} (${challengedTag})`,
          '',
          `*${resolved.result}*`,
          winnerLine,
        ].join('\n')
        const framedResultMsg = frameFun('Hasil Suit PvP', resultMsg)

        // Send result to both players via PM
        if (whatsapp) {
          const failedDmJids: string[] = []
          for (const playerJid of resultMentions) {
            try {
              await whatsapp.sendText(normalizeJid(playerJid), framedResultMsg, { mentions: resultMentions })
            } catch (err) {
              failedDmJids.push(normalizeJid(playerJid))
              context.logger?.warn?.({ err }, 'Gagal mengirim DM hasil RPS ke pemain')
            }
          }

          // Also announce in group if challenge was from group
          if (foundChallenge.groupJid) {
            try {
              await whatsapp.sendText(foundChallenge.groupJid, framedResultMsg, {
                mentions: resultMentions,
              })
            } catch (err) {
              context.logger?.warn?.({ err }, 'Gagal mengumumkan hasil RPS ke grup')
            }
          }

          if (failedDmJids.length > 0) {
            const tags = failedDmJids.map((j) => `@${jidUserPart(j)}`).join(', ')
            const notifyTarget = foundChallenge.groupJid ?? commandContext.message.remoteJid
            try {
              await whatsapp.sendText(
                notifyTarget,
                funError(`⚠️ Gagal mengirim hasil Suit PvP via DM ke ${tags}.`),
                { mentions: failedDmJids },
              )
            } catch (err) {
              context.logger?.warn?.({ err }, 'Gagal mengirim notifikasi kegagalan DM hasil RPS')
            }
          }
        }
      }
    },
  })

  context.commands.register({
    name: '8ball',
    description: 'Jawab pertanyaan dengan permainan delapan bola',
    category: 'fun',
    menuOrder: 17,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => {
      const prefix = commandContext.prefix
      const rawQuestion = boundText(commandContext.args.join(' '), 120)
      const question = rawQuestion ? sanitizeMarkdownInline(rawQuestion) : undefined
      if (!question) {
        await commandContext.reply(funError(usage(commandContext, '8ball', '<pertanyaan>') + `\nContoh: \`${prefix}8ball apakah hari ini cerah?\``))
        return
      }
      await commandContext.reply(frameFun('Bola Delapan', `★ 🎱 *${question}*\n★ ${randomChoice(EIGHT_BALL_ANSWERS)}`))
    },
  })

  context.commands.register({
    name: 'potret',
    description: 'Lihat satu potret Chlona',
    category: 'fun',
    menuOrder: 18,
    cooldownMs: FUN_COOLDOWN_MS,
    handler: async (commandContext) => {
      const whatsapp = commandContext.whatsapp
      // Jangan ekstrak metodenya (this hilang) — panggil sebagai metode.
      if (!whatsapp.sendMedia) {
        await commandContext.reply(funError('Maaf, aku lagi nggak bisa kirim foto sekarang.', 'Potret'))
        return
      }
      try {
        const picker = await getChlonaPortraitPicker()
        const portrait = picker.next()
        if (!portrait) {
          await commandContext.reply(funError('Maaf, potretku lagi nggak ketemu. Coba lagi nanti, ya.', 'Potret'))
          return
        }
        const photo = await loadChlonaPortrait(portrait)
        await whatsapp.sendMedia(commandContext.message.remoteJid, {
          kind: 'image',
          data: photo.data,
          mimeType: photo.mimeType,
          caption: pickChlonaCaption(),
        })
      } catch (err) {
        commandContext.logger?.warn?.({ err }, 'Gagal mengirim potret Chlona')
        await commandContext.reply(funError('Maaf, potretku gagal kekirim. Coba lagi sebentar, ya.', 'Potret'))
      }
    },
  })

  context.commands.register({
    name: 'stikerchlona',
    aliases: ['stikerchibi'],
    description: 'Kirim stiker chibi Chlona (30 ekspresi)',
    category: 'fun',
    menuOrder: 19,
    cooldownMs: 3_000,
    handler: async (commandContext) => {
      const whatsapp = commandContext.whatsapp
      const prefix = commandContext.prefix
      const rawQuery = commandContext.args.join(' ').trim().toLowerCase()
      const query = rawQuery.length <= MAX_QUERY_LENGTH ? rawQuery : ''
      try {
        if (rawQuery.length > MAX_QUERY_LENGTH) {
          await commandContext.reply(
            funError(
              `Nama stikernya kepanjangan. Lihat katalognya di ${prefix}stikerchlona list, ya.`,
              'Stiker Chlona',
            ),
          )
          return
        }
        if (query === 'list' || query === 'daftar' || query === 'katalog') {
          await commandContext.reply(
            frameFun('Stiker Chlona', formatChlonaStickerList(prefix)),
          )
          return
        }
        if (query === 'pack' || query === 'paket') {
          if (!whatsapp.sendStickerPack) {
            await commandContext.reply(
              funError('Maaf, aku lagi nggak bisa kirim paket stiker sekarang.', 'Stiker Chlona'),
            )
            return
          }
          const buffers = await loadAllChlonaStickers()
          await whatsapp.sendStickerPack(commandContext.message.remoteJid, {
            packName: CHLONA_STICKER_PACK_NAME,
            publisher: CHLONA_STICKER_PUBLISHER,
            description: '30 ekspresi chibi Chlona',
            caption: `📦 *${CHLONA_STICKER_PACK_NAME}* (${buffers.length} stiker)\nKetuk untuk langsung simpan ke WhatsApp!`,
            stickerBuffers: buffers.map((buffer) =>
              setStickerExif(buffer, CHLONA_STICKER_PACK_NAME, CHLONA_STICKER_PUBLISHER),
            ),
          })
          return
        }

        let entry: ChlonaSticker
        if (!query) {
          entry = pickRandomChlonaSticker()
        } else {
          const resolution = resolveChlonaSticker(query)
          if (resolution.kind === 'ambiguous') {
            const options = resolution.candidates
              .map((candidate) => `${String(candidate.id).padStart(2, '0')}. ${candidate.label}`)
              .join('\n')
            await commandContext.reply(
              frameFun(
                'Stiker Chlona',
                `Ada beberapa yang cocok nih:\n${options}\n\nPilih pakai nomornya, contoh ${prefix}stikerchlona ${resolution.candidates[0]!.id}`,
              ),
            )
            return
          }
          if (resolution.kind === 'not-found') {
            await commandContext.reply(
              funError(
                `Stiker "${sanitizeMarkdownInline(query)}" nggak ketemu. Lihat katalognya di ${prefix}stikerchlona list, ya.`,
                'Stiker Chlona',
              ),
            )
            return
          }
          entry = resolution.sticker
        }

        if (!whatsapp.sendMedia) {
          await commandContext.reply(
            funError('Maaf, aku lagi nggak bisa kirim stiker sekarang.', 'Stiker Chlona'),
          )
          return
        }
        const data = await loadChlonaSticker(entry)
        await whatsapp.sendMedia(commandContext.message.remoteJid, {
          kind: 'sticker',
          data: new Uint8Array(
            setStickerExif(Buffer.from(data), CHLONA_STICKER_PACK_NAME, CHLONA_STICKER_PUBLISHER),
          ),
          mimeType: 'image/webp',
        })
      } catch (err) {
        commandContext.logger?.warn?.({ err }, 'Gagal mengirim stiker Chlona')
        await commandContext.reply(
          funError('Maaf, stikerku gagal kekirim. Coba lagi sebentar, ya.', 'Stiker Chlona'),
        )
      }
    },
  })
}
