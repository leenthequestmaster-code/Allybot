import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import type { CommandContext, CommandDefinition, Plugin } from '../contracts.js'
import { commandDescription } from '../command-copy.js'
import { registerUtilityFunCommands } from './utility-fun.js'
import { TypoGuard } from '../typo-guard.js'
import type { QuotaService } from '../../services/quota-service.js'
import { MsgBuilder } from '../msg-builder.js'
import { attachCommandThumbnail } from '../command-thumbnails.js'
import { frameTools, mediaCaption, toolsError } from '../../services/category-templates.js'

/**
 * Tujuan donasi e-wallet !donasi: nomor DANA/GoPay yang Vallen
 * berikan eksplisit untuk dipublikasikan di bot (13 Des 2026).
 */
export const DONATE_EWALLET_NUMBER = '083197859955'

/**
 * Slot gambar QRIS !donasi (QRIS ditunda Vallen, 13 Des 2026):
 * path dari env DONATE_QRIS_IMAGE_PATH, atau default
 * data/donate-qris.png relatif direktori kerja bot. Gambar hanya
 * dikirim bila file terpasang; bila belum, QRIS tidak diiklankan
 * di deskripsi donasi.
 */
export const DEFAULT_DONATE_QRIS_IMAGE_PATH = 'data/donate-qris.png'

export function resolveDonateQrisImagePath(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const configured = env.DONATE_QRIS_IMAGE_PATH?.trim()
  return resolve(cwd, configured || DEFAULT_DONATE_QRIS_IMAGE_PATH)
}

function readDonateQrisImage(env: NodeJS.ProcessEnv = process.env): { data: Uint8Array; mimeType: string } | undefined {
  try {
    const path = resolveDonateQrisImagePath(env)
    if (!existsSync(path)) return undefined
    const size = statSync(path).size
    if (size <= 0 || size > 5 * 1024 * 1024) return undefined
    const ext = extname(path).toLowerCase()
    const mimeType = ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/png'
    return { data: new Uint8Array(readFileSync(path)), mimeType }
  } catch {
    return undefined
  }
}

function buildDonateOwnerChatUrl(botOwnerJid?: string): string | undefined {
  if (!botOwnerJid) return undefined
  const digits = (botOwnerJid.split('@')[0]?.split(':')[0] ?? '').replace(/[^0-9]/g, '')
  if (digits.length < 8) return undefined
  return `https://wa.me/${digits}`
}

const MAX_QUERY_LENGTH = 80
const MAX_REPLY_LENGTH = 3_500
const MAX_SEARCH_RESULTS = 12
const MAX_COMMAND_LIST = 60
const UTILITY_COOLDOWN_MS = 1_000
const utilityTypoGuard = new TypoGuard({ prefixes: ['!', '/', '.', '#'] })

type UnitDefinition = {
  readonly group: 'length' | 'mass' | 'temperature' | 'time'
  readonly factor?: number
  readonly offset?: number
}

const UNITS: Record<string, UnitDefinition> = {
  mm: { group: 'length', factor: 0.001 },
  cm: { group: 'length', factor: 0.01 },
  m: { group: 'length', factor: 1 },
  km: { group: 'length', factor: 1_000 },
  mg: { group: 'mass', factor: 0.001 },
  g: { group: 'mass', factor: 1 },
  kg: { group: 'mass', factor: 1_000 },
  ms: { group: 'time', factor: 0.001 },
  s: { group: 'time', factor: 1 },
  sec: { group: 'time', factor: 1 },
  menit: { group: 'time', factor: 60 },
  mnt: { group: 'time', factor: 60 },
  jam: { group: 'time', factor: 3_600 },
  hari: { group: 'time', factor: 86_400 },
  c: { group: 'temperature', offset: 0 },
  f: { group: 'temperature', offset: 0 },
  k: { group: 'temperature', offset: 0 },
}

function usage(context: CommandContext, command: string, example: string): string {
  return `Format: ${context.prefix}${command} ${example}`
}

function boundText(value: string, max = MAX_QUERY_LENGTH): string | undefined {
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : undefined
}

function safeReply(text: string): string {
  return text.length <= MAX_REPLY_LENGTH ? text : `${text.slice(0, MAX_REPLY_LENGTH - 1)}…`
}

function formatUptime(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const remainingSeconds = totalSeconds % 60
  const parts: string[] = []
  if (days) parts.push(`${days} hari`)
  if (hours || days) parts.push(`${hours} jam`)
  if (minutes || hours || days) parts.push(`${minutes} menit`)
  parts.push(`${remainingSeconds} detik`)
  return parts.join(' ')
}

const DEFAULT_DONATOR_NOTE_PREFIX = 'Donator seumur hidup'
const MAX_DONATORS_SHOWN = 50
const MAX_DONATOR_NOTE_LENGTH = 80

function formatDonationDate(createdAt: number): string {
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeZone: 'Asia/Jakarta',
  }).format(new Date(createdAt))
}

function customDonatorNote(notes: string | undefined): string | undefined {
  if (!notes) return undefined
  const trimmed = notes.trim()
  if (!trimmed || trimmed.startsWith(DEFAULT_DONATOR_NOTE_PREFIX)) return undefined
  return trimmed.length <= MAX_DONATOR_NOTE_LENGTH
    ? trimmed
    : `${trimmed.slice(0, MAX_DONATOR_NOTE_LENGTH - 1)}…`
}

function donorMentionToken(userJid: string): string {
  return `@${userJid.replace(/[^0-9]/g, '')}`
}

/**
 * Label donatur untuk Hall of Fame: token mention SELALU ada (tanpa token,
 * array `mentions` yang dikirim bersama pesan tidak jadi tag di WhatsApp),
 * nama tampil di samping token bila diketahui.
 */
export function formatDonorLabel(userJid: string, displayName?: string): string {
  const token = donorMentionToken(userJid)
  const name = displayName?.trim()
  return name ? `${token} (${name})` : token
}

function connectionStatus(context: CommandContext): string {
  return context.whatsapp.currentStatus ?? (context.whatsapp.isConnected ? 'connected' : 'idle')
}


function visibleCommands(commands: readonly CommandDefinition[]): CommandDefinition[] {
  return [...commands]
    .filter((command) => !command.hidden && command.name !== 'menu-reply')
    .sort((left, right) => (
      (left.category ?? '').localeCompare(right.category ?? '')
      || left.name.localeCompare(right.name)
    ))
}

function commandLine(command: CommandDefinition, prefix: string): string {
  const aliases = command.aliases?.length
    ? ` (${command.aliases.map((alias) => `${prefix}${alias}`).join(', ')})`
    : ''
  const access = command.permission ? ' · admin/khusus' : ''
  return `• ${prefix}${command.name}${aliases}${access} — ${commandDescription(command)}`
}

function renderCommandList(commands: readonly CommandDefinition[], prefix: string, category?: string): string {
  const normalizedCategory = category?.trim().toLowerCase()
  const filtered = normalizedCategory
    ? commands.filter((command) => (command.category ?? 'personal').toLowerCase() === normalizedCategory)
    : commands
  const shown = filtered.slice(0, MAX_COMMAND_LIST)
  const lines = [
    '📚 *Command Allybot yang tersedia*',
    normalizedCategory ? `Kategori internal: ${normalizedCategory}` : 'Gunakan command langsung atau cari berdasarkan kata kunci.',
    '',
    ...(shown.length > 0 ? shown.map((command) => commandLine(command, prefix)) : ['Belum ada command pada kategori tersebut.']),
  ]
  if (filtered.length > shown.length) lines.push('', `Masih ada ${filtered.length - shown.length} command lain. Gunakan ${prefix}searchcmd <kata>.`)
  lines.push('', `Contoh: ${prefix}searchcmd event`)
  return safeReply(frameTools('Daftar Command', lines.join('\n'), { footer: true }))
}

function searchCommands(commands: readonly CommandDefinition[], query: string, prefix: string): string {
  const needle = query.toLowerCase()
  const visible = visibleCommands(commands)
  const matches = visible.filter((command) => {
    const haystack = [command.name, ...(command.aliases ?? []), commandDescription(command), command.category ?? '']
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  }).slice(0, MAX_SEARCH_RESULTS)
  if (matches.length === 0) {
    const candidates = visible.flatMap((command) => [command.name, ...(command.aliases ?? [])])
    const suggestions = utilityTypoGuard.suggest(query, candidates, {
      maxDistance: 2,
      minSimilarity: 0.65,
      limit: 3,
    })
    if (suggestions.length > 0) {
      const suggestedCmds = suggestions.map((s) => `*${prefix}${s.candidate}*`).join(', ')
      return toolsError(`Tidak ada command yang persis cocok dengan “${query}”. Mungkin maksud kamu: ${suggestedCmds}?`)
    }
    return toolsError(`Tidak ada command yang cocok dengan “${query}”. Coba kata yang lebih umum.`)
  }
  return safeReply(frameTools('Cari Command', [
    `🔎 *Hasil pencarian: ${query}*`,
    '',
    ...matches.map((command) => commandLine(command, prefix)),
    '',
    'Ketik command yang ingin dipakai sesuai contoh pada deskripsinya.',
  ].join('\n')))
}

function parseNumber(value: string): number | undefined {
  const normalized = value.replace(',', '.')
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) return undefined
  const number = Number(normalized)
  return Number.isFinite(number) ? number : undefined
}

function parseExpression(input: string): number | undefined {
  if (input.length === 0 || input.length > 100) return undefined
  const tokens = input.match(/\d+(?:\.\d+)?|[()+\-*/%]/g)
  if (!tokens || tokens.join('') !== input.replaceAll(/\s+/g, '')) return undefined
  let index = 0

  const peek = () => tokens[index]
  const consume = () => tokens[index++]

  function expression(): number | undefined {
    let value = term()
    while (value !== undefined && (peek() === '+' || peek() === '-')) {
      const operator = consume()
      const right = term()
      if (right === undefined) return undefined
      value = operator === '+' ? value + right : value - right
    }
    return value
  }

  function term(): number | undefined {
    let value = factor()
    while (value !== undefined && (peek() === '*' || peek() === '/' || peek() === '%')) {
      const operator = consume()
      const right = factor()
      if (right === undefined || ((operator === '/' || operator === '%') && right === 0)) return undefined
      if (operator === '*') value *= right
      else if (operator === '/') value /= right
      else value %= right
    }
    return value
  }

  function factor(): number | undefined {
    if (peek() === '+' || peek() === '-') {
      const operator = consume()
      const value = factor()
      return value === undefined ? undefined : operator === '-' ? -value : value
    }
    if (peek() === '(') {
      consume()
      const value = expression()
      if (consume() !== ')') return undefined
      return value
    }
    const token = consume()
    return token ? Number(token) : undefined
  }

  const result = expression()
  if (index !== tokens.length || result === undefined || !Number.isFinite(result) || Math.abs(result) > 1e12) return undefined
  return result
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 6 }).format(value)
}

function convertTemperature(value: number, from: string, to: string): number {
  const celsius = from === 'c' ? value : from === 'f' ? (value - 32) * 5 / 9 : value - 273.15
  return to === 'c' ? celsius : to === 'f' ? celsius * 9 / 5 + 32 : celsius + 273.15
}

function convertUnit(value: number, from: string, to: string): number | undefined {
  const source = UNITS[from]
  const target = UNITS[to]
  if (!source || !target || source.group !== target.group) return undefined
  if (source.group === 'temperature') return convertTemperature(value, from, to)
  const result = value * (source.factor ?? 1) / (target.factor ?? 1)
  return Number.isFinite(result) && Math.abs(result) <= 1e15 ? result : undefined
}

function renderAbout(): string {
  return frameTools('Tentang Allybot', [
    '🤖 *Tentang Allybot*',
    '',
    'Allybot adalah bot komunitas untuk membantu pengelolaan grup, kolaborasi, roleplay sosial, pengetahuan eksplisit, dan utility ringan.',
    'Command tetap menjadi cara utama memakai fitur. Menu dan tombol hanya membantu menemukan jalurnya.',
    '',
    'Gunakan `!menu` untuk melihat kategori dan `!commands` untuk melihat command yang aktif.',
  ].join('\n'), { footer: true })
}


function renderSupport(context: CommandContext): string {
  return frameTools('Bantuan Allybot', [
    '🆘 *Bantuan Allybot*',
    '',
    `Gunakan ${context.prefix}menu untuk melihat kategori.`,
    `Gunakan ${context.prefix}searchcmd <kata> jika lupa nama command.`,
    `Untuk memberi saran, gunakan ${context.prefix}suggest <isi> jika fitur suggestion sedang aktif.`,
    'Jika command gagal, kirim ulang dengan format yang ditampilkan dan jangan sertakan credential.',
  ].join('\n'), { footer: true })
}

export const utilityPlugin: Plugin = {
  name: 'utility',
  version: '0.1.0',
  load(context) {
    const commands = () => visibleCommands(context.commands.list())

    context.commands.register({
      name: 'commands',
      aliases: ['cmds'],
      description: 'Lihat daftar command yang aktif',
      category: 'tools',
      hidden: true,
      menuOrder: 10,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => {
        const category = commandContext.args[0]
        if (category && !/^[a-z][a-z0-9_-]{0,31}$/i.test(category)) {
          await commandContext.reply('Nama kategori tidak valid. Contoh: `!commands tools`.')
          return
        }
        await commandContext.reply(renderCommandList(commands(), commandContext.prefix, category))
      },
    })

    context.commands.register({
      name: 'searchcmd',
      description: 'Cari command berdasarkan kata kunci',
      category: 'tools',
      hidden: true,
      menuOrder: 11,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => {
        const query = boundText(commandContext.args.join(' '), 40)
        if (!query || query.length < 2) {
          await commandContext.reply(usage(commandContext, 'searchcmd', '<kata>'))
          return
        }
        await commandContext.reply(searchCommands(commands(), query, commandContext.prefix))
      },
    })

    context.commands.register({
      name: 'about',
      description: 'Lihat penjelasan singkat tentang Allybot',
      category: 'tools',
      hidden: true,
      menuOrder: 12,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => commandContext.reply(renderAbout()),
    })

    context.commands.register({
      name: 'version',
      description: 'Lihat versi Allybot',
      category: 'tools',
      hidden: true,
      menuOrder: 13,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => commandContext.reply(frameTools('Versi Allybot', `▹ Versi Allybot v1.0\n· Gunakan ${commandContext.prefix}about untuk ringkasan fitur.`)),
    })


    context.commands.register({
      name: 'support',
      description: 'Lihat langkah bantuan saat command bermasalah',
      category: 'tools',
      hidden: true,
      menuOrder: 15,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => commandContext.reply(renderSupport(commandContext)),
    })

    context.commands.register({
      name: 'time',
      description: 'Lihat waktu pada zona tertentu',
      category: 'tools',
      hidden: true,
      menuOrder: 22,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => {
        const timezone = commandContext.args.join(' ').trim() || 'Asia/Jakarta'
        if (timezone.length > 64) {
          await commandContext.reply('Nama zona waktu terlalu panjang. Contoh: `!time Asia/Jakarta`.')
          return
        }
        try {
          const formatted = new Intl.DateTimeFormat('id-ID', {
            dateStyle: 'full',
            timeStyle: 'medium',
            timeZone: timezone,
          }).format(new Date())
          await commandContext.reply(frameTools('World Time', [
            `▹ *Zona*  : ${timezone}`,
            `· *Waktu* : ${formatted}`,
          ].join('\n'), { footer: true }))
        } catch {
          await commandContext.reply('Zona waktu tidak dikenali. Contoh: `!time Asia/Jakarta`.')
        }
      },
    })

    context.commands.register({
      name: 'date',
      description: 'Lihat tanggal hari ini',
      category: 'tools',
      hidden: true,
      menuOrder: 23,
      cooldownMs: UTILITY_COOLDOWN_MS,
      handler: async (commandContext) => {
        const formatted = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' }).format(new Date())
        await commandContext.reply(frameTools('Calendar Date', `▹ *Hari ini* : ${formatted}`, { footer: true }))
      },
    })

    context.commands.register({
      name: 'donasi',
      aliases: ['donate', 'donatur'],
      description: 'Dukung operasional Allybot & unlock fitur eksklusif seumur hidup',
      category: 'tools',
      menuOrder: 5,
      cooldownMs: UTILITY_COOLDOWN_MS,
      scope: 'both',
      handler: async (commandContext) => {
        const quotaService = commandContext.services.has('quota')
          ? commandContext.services.get<QuotaService>('quota')
          : undefined
        const sender = commandContext.message.senderJid ?? commandContext.message.remoteJid
        const isDonator = quotaService?.isDonator(sender) ?? false
        const tier = quotaService?.getTier(sender) ?? 'free'

        const statusText = tier === 'owner'
          ? '👑 *Status:* Owner (Akses Penuh Tanpa Batas)'
          : isDonator
            ? '🌟 *Status:* Donator Seumur Hidup (Aktif)'
            : '⚪ *Status:* Member Regular'

        const qrisImage = readDonateQrisImage()
        const prefix = commandContext.prefix
        const caraDonasi = [
          '💳 *Cara Donasi:*',
          `1. Transfer seikhlasnya ke DANA / GoPay: *${DONATE_EWALLET_NUMBER}*`,
          ...(qrisImage
            ? ['   Atau scan QRIS pada gambar yang kukirim sesudah pesan ini.']
            : []),
          `2. Kirim bukti pembayaran: kirim foto bukti dengan caption \`${prefix}report bukti donasi\`.`,
          '3. Status Donator diaktifkan Owner sesudah bukti terverifikasi.',
          '',
          '❓ *Metode pembayaran lain / mau bertanya?* Hubungi Owner lewat tombol *Chat Owner* di bawah.',
        ]

        const builder = MsgBuilder.to(commandContext.message.remoteJid)
          .text(frameTools('Donasi Allyssea', [
            '*Donasi Allyssea*',
            statusText,
            '',
            'Dukung operasional Allybot agar tetap aktif 24/7 untuk komunitas.',
            '• *Donasi* : Seikhlasnya',
            '• *Masa Aktif* : Seumur Hidup (Lifetime)',
            '',
            '🎁 *Keuntungan Donatur:*',
            '• Pin, Pixiv, putar lagu, !hd, download, TTS & pesan suara tanpa batas harian',
            '• Gambar AI 20x/hari dan video AI 5x/hari (Regular: 5x dan 1x)',
            '• Jatah chat AI pribadi 10 juta token/hari, tidak ikut pool bersama',
            '• Akses fitur aktivator Alight Motion (`!am`)',
            '',
            ...caraDonasi,
          ].join('\n')))
          .footer('© Allyssea Roleplay Community')
          .button({
            type: 'copy',
            text: 'Salin Nomor DANA/GoPay',
            code: DONATE_EWALLET_NUMBER,
          })
          .button({
            type: 'reply',
            id: `${prefix}report`,
            text: '🧾 Kirim Bukti Pembayaran',
          })
        const ownerUrl = buildDonateOwnerChatUrl(commandContext.config.botOwnerJid)
        if (ownerUrl) {
          builder.button({
            type: 'url',
            text: '👤 Chat Owner',
            url: ownerUrl,
          })
        }
        builder.button({
          type: 'reply',
          id: `${prefix}listdonatur`,
          text: '🌟 Hall of Fame Donatur',
        })
        await attachCommandThumbnail(builder, commandContext.whatsapp, 'donasi')
        await builder.send(commandContext.whatsapp)

        if (qrisImage && commandContext.whatsapp.sendMedia) {
          try {
            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'image',
              data: qrisImage.data,
              mimeType: qrisImage.mimeType,
              caption: mediaCaption('QRIS Donasi Allyssea', ['Nominal seikhlasnya.', 'Terima kasih sudah mendukung! 🌳']),
            })
          } catch (error) {
            commandContext.logger.warn({ error }, 'donasi QRIS image send failed')
          }
        }
      },
    })

    context.commands.register({
      name: 'setdonasi',
      aliases: ['adddonatur'],
      description: 'Atur status Donator Seumur Hidup untuk pengguna',
      category: 'tools',
      hidden: true,
      permission: 'bot.owner',
      cooldownMs: 0,
      scope: 'both',
      handler: async (commandContext) => {
        const quotaService = commandContext.services.has('quota')
          ? commandContext.services.get<QuotaService>('quota')
          : undefined
        if (!quotaService) {
          await commandContext.reply('Layanan batas pemakaian belum aktif.')
          return
        }

        const targetArg = commandContext.args[0]
        const stateArg = (commandContext.args[1] ?? 'on').toLowerCase()
        const enabled = stateArg === 'on' || stateArg === '1' || stateArg === 'true'

        const mention = commandContext.message.mentionedJids?.[0]
        const rawTarget = mention ?? targetArg
        if (!rawTarget) {
          await commandContext.reply(`Format: ${commandContext.prefix}setdonasi <@user|nomor> <on|off> [catatan]`)
          return
        }

        const cleanPhone = rawTarget.replace(/[^0-9]/g, '')
        if (!cleanPhone || cleanPhone.length < 5) {
          await commandContext.reply('Nomor atau target pengguna tidak valid.')
          return
        }
        // Mention LID dipertahankan apa adanya: QuotaService
        // mengkanonikkan LID<->PN via identity_map. Mengubah digit
        // LID jadi @s.whatsapp.net menciptakan nomor palsu.
        const targetJid = rawTarget.includes('@') ? rawTarget : `${cleanPhone}@s.whatsapp.net`
        const note = commandContext.args.slice(2).join(' ') || undefined

        quotaService.setDonator(targetJid, enabled, note)
        const actionLabel = enabled ? 'diaktifkan' : 'dinonaktifkan'
        await commandContext.reply(frameTools('Set Donasi', `▹ ✅ Status Donator Seumur Hidup untuk @${cleanPhone} berhasil ${actionLabel}.`), {
          mentions: [targetJid],
        })
      },
    })

context.commands.register({
      name: 'listdonatur',
      description: 'Lihat Hall of Fame para donatur Allyssea',
      category: 'tools',
      menuOrder: 6,
      cooldownMs: UTILITY_COOLDOWN_MS,
      scope: 'both',
      handler: async (commandContext) => {
        const quotaService = commandContext.services.has('quota')
          ? commandContext.services.get<QuotaService>('quota')
          : undefined
        if (!quotaService) {
          await commandContext.reply('Layanan batas pemakaian belum aktif.')
          return
        }

        const donators = [...quotaService.listDonators()]
          .sort((left, right) => left.createdAt - right.createdAt)
        const prefix = commandContext.prefix
        if (donators.length === 0) {
          const emptyBuilder = MsgBuilder.to(commandContext.message.remoteJid)
            .text(frameTools('Hall of Fame Donatur Allyssea', [
              'Belum ada donatur tercatat.',
              'Jadilah yang pertama dengan `!donasi`.',
            ].join('\n'), { footer: true }))
            .button({ type: 'reply', id: `${prefix}donasi`, text: '💝 Donasi' })
            .button({ type: 'reply', id: `${prefix}menu`, text: '🏠 Menu Utama' })
          await attachCommandThumbnail(emptyBuilder, commandContext.whatsapp, 'listdonatur')
          await emptyBuilder.send(commandContext.whatsapp)
          return
        }

        const shown = donators.slice(0, MAX_DONATORS_SHOWN)
        const lines = shown.map((donor, index) => {
          const displayName = commandContext.whatsapp.getDisplayName?.(donor.userJid)?.trim()
          const label = formatDonorLabel(donor.userJid, displayName)
          const note = customDonatorNote(donor.notes)
          return `${index + 1}. ${label} — ${formatDonationDate(donor.createdAt)}${note ? ` — “${note}”` : ''}`
        })
        if (donators.length > shown.length) {
          lines.push(`…dan ${donators.length - shown.length} donatur lainnya.`)
        }

        const builder = MsgBuilder.to(commandContext.message.remoteJid)
          .text(safeReply(frameTools('Hall of Fame Donatur Allyssea', [
            'Terima kasih untuk para donatur yang telah mendukung perkembangan Allyssea. 🌳',
            '',
            ...lines,
            '',
            'Mau ikut mendukung? Ketik `!donasi`.',
          ].join('\n'), { footer: true })), { mentions: shown.map((donor) => donor.userJid) })
          .button({ type: 'reply', id: `${prefix}donasi`, text: '💝 Donasi' })
          .button({ type: 'reply', id: `${prefix}menu`, text: '🏠 Menu Utama' })
        await attachCommandThumbnail(builder, commandContext.whatsapp, 'listdonatur')
        await builder.send(commandContext.whatsapp)
      },
    })

    context.commands.register({
      name: 'label',
      aliases: ['memberlabel'],
      description: 'Atur label member bot di grup ini (maks 30 karakter)',
      category: 'tools',
      menuOrder: 31,
      permission: 'admin',
      scope: 'group',
      cooldownMs: 3_000,
      handler: async (commandContext) => {
        if (!commandContext.whatsapp.updateMemberLabel) {
          await commandContext.reply('Fitur member label belum tersedia di transport ini.')
          return
        }
        const labelText = commandContext.args.join(' ').trim()
        if (!labelText) {
          await commandContext.reply(`Gunakan: \`${commandContext.prefix}label <teks label maks 30 karakter>\``)
          return
        }
        await commandContext.whatsapp.updateMemberLabel(commandContext.message.remoteJid, labelText.slice(0, 30))
        await commandContext.reply(frameTools('Label Grup', `▹ 🏷️ Label grup diperbarui menjadi: *${labelText.slice(0, 30)}*`))
      },
    })

    registerUtilityFunCommands(context)
  },
}

export default utilityPlugin
