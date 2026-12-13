/**
 * @module plugins/user-tools
 * User-friendly daily utility commands for Allybot:
 * - !kurs  : Real-time currency converter with in-memory cache
 * - !note  : Personal SQLite bookmarks/notes (supports reply-to-save)
 * - !tz    : Timezone converter (WIB/WITA/WIT/SGT/JST/UTC/EST/etc.)
 * - !clean : URL tracking-parameter cleaner
 */

import type { CommandContext, Plugin, PluginContext } from '../contracts.js'
import type { NoteService } from '../../services/note-service.js'
import { frameTools, toolsError } from '../../services/category-templates.js'

const KURS_CACHE_TTL_MS = 60 * 60 * 1_000
const KURS_FETCH_TIMEOUT_MS = 8_000

interface KursCacheEntry {
  rates: Record<string, number>
  fetchedAt: number
  source: string
}

export interface UserToolsPluginOptions {
  fetchFn?: typeof fetch
  cooldownMs?: number
}

const TIMEZONE_ALIASES: Record<string, { zone: string; label: string }> = {
  wib: { zone: 'Asia/Jakarta', label: 'WIB' },
  jkt: { zone: 'Asia/Jakarta', label: 'WIB' },
  jakarta: { zone: 'Asia/Jakarta', label: 'WIB' },
  wita: { zone: 'Asia/Makassar', label: 'WITA' },
  makassar: { zone: 'Asia/Makassar', label: 'WITA' },
  bali: { zone: 'Asia/Makassar', label: 'WITA' },
  wit: { zone: 'Asia/Jayapura', label: 'WIT' },
  jayapura: { zone: 'Asia/Jayapura', label: 'WIT' },
  papua: { zone: 'Asia/Jayapura', label: 'WIT' },
  sgt: { zone: 'Asia/Singapore', label: 'SGT' },
  sg: { zone: 'Asia/Singapore', label: 'SGT' },
  singapore: { zone: 'Asia/Singapore', label: 'SGT' },
  myt: { zone: 'Asia/Kuala_Lumpur', label: 'MYT' },
  my: { zone: 'Asia/Kuala_Lumpur', label: 'MYT' },
  kl: { zone: 'Asia/Kuala_Lumpur', label: 'MYT' },
  jst: { zone: 'Asia/Tokyo', label: 'JST' },
  jp: { zone: 'Asia/Tokyo', label: 'JST' },
  tokyo: { zone: 'Asia/Tokyo', label: 'JST' },
  kst: { zone: 'Asia/Seoul', label: 'KST' },
  kr: { zone: 'Asia/Seoul', label: 'KST' },
  seoul: { zone: 'Asia/Seoul', label: 'KST' },
  utc: { zone: 'UTC', label: 'UTC' },
  gmt: { zone: 'UTC', label: 'UTC' },
  est: { zone: 'America/New_York', label: 'EST/EDT' },
  edt: { zone: 'America/New_York', label: 'EST/EDT' },
  ny: { zone: 'America/New_York', label: 'NY' },
  pst: { zone: 'America/Los_Angeles', label: 'PST/PDT' },
  pdt: { zone: 'America/Los_Angeles', label: 'PST/PDT' },
  la: { zone: 'America/Los_Angeles', label: 'LA' },
  bst: { zone: 'Europe/London', label: 'London' },
  london: { zone: 'Europe/London', label: 'London' },
  uk: { zone: 'Europe/London', label: 'London' },
  cet: { zone: 'Europe/Berlin', label: 'CET/CEST' },
  cest: { zone: 'Europe/Berlin', label: 'CET/CEST' },
  berlin: { zone: 'Europe/Berlin', label: 'Berlin' },
  paris: { zone: 'Europe/Paris', label: 'Paris' },
  gst: { zone: 'Asia/Dubai', label: 'Dubai' },
  dubai: { zone: 'Asia/Dubai', label: 'Dubai' },
  ast: { zone: 'Asia/Riyadh', label: 'Riyadh' },
  riyadh: { zone: 'Asia/Riyadh', label: 'Riyadh' },
  makkah: { zone: 'Asia/Riyadh', label: 'Makkah' },
  mecca: { zone: 'Asia/Riyadh', label: 'Makkah' },
}

const DEFAULT_TZ_LIST: ReadonlyArray<{ zone: string; label: string }> = [
  { zone: 'Asia/Jakarta', label: 'WIB' },
  { zone: 'Asia/Makassar', label: 'WITA' },
  { zone: 'Asia/Jayapura', label: 'WIT' },
  { zone: 'Asia/Singapore', label: 'SGT/MYT' },
  { zone: 'Asia/Tokyo', label: 'JST/KST' },
  { zone: 'UTC', label: 'UTC' },
]

const TRACKING_EXACT_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'mc_cid',
  'mc_eid',
  'igsh',
  'igshid',
  'ig_rid',
  'si',
  'pp',
  'feature',
  '_t',
  '_r',
  'is_from_webapp',
  'sender_device',
  'sender_web_id',
  'nd',
  'dl_branch',
  'sp_atk',
  'xptdk',
  'extparam',
  'aff_sid',
  'ref',
  'ref_',
  'mkt_tok',
  '_hsenc',
  '_hsmi',
  'oly_enc_id',
  'oly_anon_id',
  'vero_id',
  'rb_clickid',
  'wickedid',
  'spm',
  'scm',
])

const TWITTER_ONLY_TRACKERS = new Set(['s', 't'])

function parseShorthandAmount(raw: string): number | undefined {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '')
  const match = /^(-?\d+(?:[.,]\d+)?)(rb|ribu|k|jt|juta|m|b)?$/.exec(cleaned)
  if (!match) return undefined

  const numStr = match[1].replace(',', '.')
  const base = Number(numStr)
  if (!Number.isFinite(base) || base <= 0) return undefined

  const suffix = match[2]
  const multiplier =
    suffix === 'rb' || suffix === 'ribu' || suffix === 'k'
      ? 1_000
      : suffix === 'jt' || suffix === 'juta' || suffix === 'm'
        ? 1_000_000
        : suffix === 'b'
          ? 1_000_000_000
          : 1

  const result = base * multiplier
  return Number.isFinite(result) && result <= 1e15 ? result : undefined
}

function formatCurrencyAmount(value: number, currency: string): string {
  const maxFraction = currency === 'IDR' || currency === 'JPY' || currency === 'KRW' ? 2 : 4
  return new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits: value >= 100 ? 2 : maxFraction,
  }).format(value)
}

function resolveTimezone(token: string): { zone: string; label: string } | undefined {
  const cleaned = token.trim()
  if (!cleaned) return undefined
  const alias = TIMEZONE_ALIASES[cleaned.toLowerCase()]
  if (alias) return alias
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: cleaned }).format(new Date())
    return { zone: cleaned, label: cleaned }
  } catch {
    return undefined
  }
}

function getZoneParts(date: Date, timeZone: string): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0')
  const hour = pick('hour')
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: hour === 24 ? 0 : hour,
    minute: pick('minute'),
  }
}

function buildDateInTimezone(hour: number, minute: number, timeZone: string, referenceNow: Date): Date {
  const todayInZone = getZoneParts(referenceNow, timeZone)
  const targetWallUtcMs = Date.UTC(todayInZone.year, todayInZone.month - 1, todayInZone.day, hour, minute, 0, 0)

  let candidate = new Date(targetWallUtcMs)
  for (let i = 0; i < 2; i += 1) {
    const rendered = getZoneParts(candidate, timeZone)
    const renderedUtcMs = Date.UTC(rendered.year, rendered.month - 1, rendered.day, rendered.hour, rendered.minute, 0, 0)
    const diffMs = targetWallUtcMs - renderedUtcMs
    candidate = new Date(candidate.getTime() + diffMs)
  }
  return candidate
}

function parseClockTime(raw: string): { hour: number; minute: number } | undefined {
  const match = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(raw.trim())
  if (!match) return undefined

  let hour = Number(match[1])
  const minute = match[2] ? Number(match[2]) : 0
  const meridiem = match[3]?.toLowerCase()

  if (minute < 0 || minute > 59) return undefined

  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  } else if (hour < 0 || hour > 23) {
    return undefined
  }

  return { hour, minute }
}

function formatTimeInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function cleanTrackingUrl(rawUrl: string): {
  original: string
  cleaned: string
  removedParams: string[]
} | null {
  const trimmed = rawUrl.trim().replace(/[),.!?]+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  const host = parsed.hostname.toLowerCase()
  const isTwitter = host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')
  const removedParams: string[] = []

  const keys = [...parsed.searchParams.keys()]
  for (const key of keys) {
    const lower = key.toLowerCase()
    const isTracker =
      lower.startsWith('utm_') ||
      TRACKING_EXACT_PARAMS.has(lower) ||
      (isTwitter && TWITTER_ONLY_TRACKERS.has(lower))

    if (isTracker) {
      removedParams.push(key)
      parsed.searchParams.delete(key)
    }
  }

  return {
    original: trimmed,
    cleaned: parsed.toString(),
    removedParams,
  }
}

export function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) ?? []
  return [...new Set(matches.map((u) => u.replace(/[),.!?]+$/, '')))]
}

export function createUserToolsPlugin(options: UserToolsPluginOptions = {}): Plugin {
  const fetchFn = options.fetchFn ?? fetch
  const kursCache = new Map<string, KursCacheEntry>()

  async function getExchangeRates(base: string): Promise<KursCacheEntry> {
    const now = Date.now()
    const cached = kursCache.get(base)
    if (cached && now - cached.fetchedAt < KURS_CACHE_TTL_MS) {
      return cached
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), KURS_FETCH_TIMEOUT_MS)

    try {
      const res = await fetchFn(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`, {
        signal: controller.signal,
      })
      if (res.ok) {
        const data = (await res.json()) as { result?: string; rates?: Record<string, number> }
        if (data.result === 'success' && data.rates && typeof data.rates === 'object') {
          const entry: KursCacheEntry = { rates: data.rates, fetchedAt: now, source: 'open.er-api.com' }
          kursCache.set(base, entry)
          return entry
        }
      }
    } catch {
      // Fall through to secondary provider
    } finally {
      clearTimeout(timer)
    }

    const fallbackController = new AbortController()
    const fallbackTimer = setTimeout(() => fallbackController.abort(), KURS_FETCH_TIMEOUT_MS)
    try {
      const fallbackRes = await fetchFn(
        `https://api.frankfurter.app/latest?from=${encodeURIComponent(base)}`,
        { signal: fallbackController.signal },
      )
      if (!fallbackRes.ok) {
        throw new Error(`Kode mata uang "${base}" tidak ditemukan atau layanan kurs sedang sibuk.`)
      }
      const fallbackData = (await fallbackRes.json()) as { rates?: Record<string, number> }
      if (!fallbackData.rates || typeof fallbackData.rates !== 'object') {
        throw new Error(`Data kurs untuk "${base}" tidak tersedia.`)
      }
      const rates = { ...fallbackData.rates, [base]: 1 }
      const entry: KursCacheEntry = { rates, fetchedAt: now, source: 'frankfurter.app' }
      kursCache.set(base, entry)
      return entry
    } finally {
      clearTimeout(fallbackTimer)
    }
  }

  return {
    name: 'user-tools',
    version: '0.1.0',

    load(context: PluginContext) {
      // 1. !kurs — Currency Converter
      context.commands.register({
        name: 'kurs',
        aliases: ['currency', 'fx', 'rate'],
        description: 'Konversi kurs mata uang real-time (contoh: !kurs 100 usd idr)',
        category: 'tools',
        menuOrder: 20,
        cooldownMs: options.cooldownMs ?? 2_000,
        scope: 'both',
        handler: async (ctx: CommandContext) => {
          const args = ctx.args.map((a) => a.trim()).filter(Boolean)
          if (args.length === 0) {
            await ctx.reply(frameTools('Konverter Kurs', [
              '💱 *Konverter Kurs Mata Uang (!kurs)*',
              '',
              'Contoh penggunaan:',
              `• \`${ctx.prefix}kurs 100 usd idr\``,
              `• \`${ctx.prefix}kurs 50rb jpy idr\``,
              `• \`${ctx.prefix}kurs 15 usd\` _(otomatis ke IDR)_`,
              `• \`${ctx.prefix}kurs usd idr\` _(cek rate 1 USD)_`,
            ].join('\n')))
            return
          }

          let amount = 1
          let idx = 0
          const parsedNum = parseShorthandAmount(args[0])
          if (parsedNum !== undefined) {
            amount = parsedNum
            idx = 1
          }

          const fromRaw = args[idx]?.toUpperCase()
          if (!fromRaw || !/^[A-Z]{3}$/.test(fromRaw)) {
            await ctx.reply(`Kode mata uang asal tidak valid. Contoh: \`${ctx.prefix}kurs 100 usd idr\`.`)
            return
          }

          const toToken = args[idx + 1]?.toLowerCase() === 'ke' || args[idx + 1]?.toLowerCase() === 'to'
            ? args[idx + 2]
            : args[idx + 1]
          const toRaw = (toToken ?? (fromRaw === 'IDR' ? 'USD' : 'IDR')).toUpperCase()

          if (!/^[A-Z]{3}$/.test(toRaw)) {
            await ctx.reply(`Kode mata uang tujuan tidak valid. Contoh: \`${ctx.prefix}kurs 100 usd idr\`.`)
            return
          }

          try {
            const entry = await getExchangeRates(fromRaw)
            const rate = entry.rates[toRaw]
            if (typeof rate !== 'number' || !Number.isFinite(rate)) {
              await ctx.reply(`Mata uang tujuan *${toRaw}* tidak ditemukan.`)
              return
            }

            const converted = amount * rate
            await ctx.reply(frameTools('Konversi Kurs', [
              '💱 *Konversi Kurs*',
              '',
              `• *${formatCurrencyAmount(amount, fromRaw)} ${fromRaw}* = *${formatCurrencyAmount(converted, toRaw)} ${toRaw}*`,
              `• Rate: 1 ${fromRaw} = ${formatCurrencyAmount(rate, toRaw)} ${toRaw}`,
              `_Sumber: ${entry.source}_`,
            ].join('\n')))
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Gagal mengambil data kurs.'
            await ctx.reply(toolsError(msg))
          }
        },
      })

      // 2. !note — Personal Bookmarks & Notes
      context.commands.register({
        name: 'note',
        aliases: ['notes', 'catatan', 'bookmark', 'bm'],
        description: 'Simpan & buka catatan pribadi (reply pesan: !note <judul>)',
        category: 'tools',
        menuOrder: 21,
        cooldownMs: options.cooldownMs ?? 1_500,
        scope: 'both',
        handler: async (ctx: CommandContext) => {
          const noteService = ctx.services.has('note')
            ? ctx.services.get<NoteService>('note')
            : undefined
          if (!noteService) {
            await ctx.reply('Layanan catatan pribadi sementara tidak tersedia.')
            return
          }

          const userJid = ctx.message.senderJid ?? ctx.message.remoteJid
          const rawInput = ctx.args.join(' ').trim()
          const quoted = ctx.message.quotedText?.trim()

          // List notes when no arguments
          if (!rawInput) {
            const notes = noteService.listNotes(userJid)
            if (notes.length === 0) {
              await ctx.reply(frameTools('Catatan Pribadi', [
                '📝 *Catatan Pribadi Kamu Masih Kosong*',
                '',
                'Cara menyimpan:',
                `• Reply pesan/link lalu ketik \`${ctx.prefix}note <judul>\``,
                `• Atau ketik \`${ctx.prefix}note <judul> | <isi>\``,
                '',
                `Perintah lain: \`${ctx.prefix}note <judul>\` | \`${ctx.prefix}note cari <kata>\` | \`${ctx.prefix}note del <id>\``,
              ].join('\n')))
              return
            }

            const lines = notes.map((n) => {
              const preview = n.content.replace(/\s+/g, ' ').slice(0, 42)
              const ellipsis = n.content.length > 42 ? '…' : ''
              return `• \`#${n.id}\` *${n.title}* — ${preview}${ellipsis}`
            })
            await ctx.reply(frameTools('Catatan Pribadi', [
              `📝 *Catatan Pribadi (${notes.length})*`,
              '',
              ...lines,
              '',
              `Buka: \`${ctx.prefix}note <judul/id>\` · Hapus: \`${ctx.prefix}note del <id>\``,
            ].join('\n')))
            return
          }

          const firstWord = ctx.args[0]?.toLowerCase()
          const rest = ctx.args.slice(1).join(' ').trim()

          // Delete note
          if (firstWord === 'del' || firstWord === 'hapus' || firstWord === 'rm') {
            if (!rest) {
              await ctx.reply(`Format: \`${ctx.prefix}note del <id|judul>\``)
              return
            }
            const deleted = noteService.deleteNote(userJid, rest)
            if (!deleted) {
              await ctx.reply(`Catatan "${rest}" tidak ditemukan di daftar milikmu.`)
              return
            }
            await ctx.reply(frameTools('Catatan Pribadi', `▹ 🗑️ Catatan *${deleted.title}* (\`#${deleted.id}\`) berhasil dihapus.`))
            return
          }

          // Search notes
          if (firstWord === 'search' || firstWord === 'cari') {
            if (!rest) {
              await ctx.reply(`Format: \`${ctx.prefix}note cari <kata kunci>\``)
              return
            }
            const found = noteService.searchNotes(userJid, rest)
            if (found.length === 0) {
              await ctx.reply(`Tidak ada catatan yang cocok dengan "${rest}".`)
              return
            }
            await ctx.reply(frameTools('Catatan Pribadi', [
              `🔎 *Hasil Pencarian Catatan: ${rest}*`,
              '',
              ...found.map((n) => `• \`#${n.id}\` *${n.title}* — ${n.content.replace(/\s+/g, ' ').slice(0, 45)}`),
            ].join('\n')))
            return
          }

          // Save note via "|": !note judul | isi (or !note add judul | isi)
          const cleanForPipe = (firstWord === 'add' || firstWord === 'simpan') && rest ? rest : rawInput
          const pipeIndex = cleanForPipe.indexOf('|')
          if (pipeIndex !== -1) {
            const title = cleanForPipe.slice(0, pipeIndex).trim()
            const content = cleanForPipe.slice(pipeIndex + 1).trim()
            const result = noteService.saveNote(userJid, title, content)
            if ('error' in result) {
              await ctx.reply(`⚠️ ${result.error}`)
              return
            }
            const verb = result.updated ? 'diperbarui' : 'disimpan'
            await ctx.reply(frameTools('Catatan Pribadi', `▹ ✅ Catatan *${result.note.title}* (\`#${result.note.id}\`) berhasil ${verb}.`))
            return
          }

          // Save note via reply: reply message + !note <judul>
          if (quoted) {
            const result = noteService.saveNote(userJid, rawInput, quoted)
            if ('error' in result) {
              await ctx.reply(`⚠️ ${result.error}`)
              return
            }
            const verb = result.updated ? 'diperbarui' : 'disimpan'
            await ctx.reply(frameTools('Catatan Pribadi', `▹ ✅ Pesan berhasil ${verb} ke catatan *${result.note.title}* (\`#${result.note.id}\`).`))
            return
          }

          // Otherwise: read note by id or title
          const note = noteService.getNote(userJid, rawInput)
          if (!note) {
            await ctx.reply(toolsError(`Catatan *"${rawInput}"* belum ada. Untuk menyimpan, balas pesan dengan \`${ctx.prefix}note ${rawInput}\`.`))
            return
          }

          await ctx.reply(frameTools('Catatan Pribadi', [
            `📌 *${note.title}* (\`#${note.id}\`)`,
            '',
            note.content,
          ].join('\n')))
        },
      })

      // 3. !tz — Timezone Converter
      context.commands.register({
        name: 'tz',
        aliases: ['timezone', 'zona', 'jam'],
        description: 'Konversi jam antar zona waktu (contoh: !tz 20:00 WIB)',
        category: 'tools',
        menuOrder: 22,
        cooldownMs: options.cooldownMs ?? 1_000,
        scope: 'both',
        handler: async (ctx: CommandContext) => {
          const now = new Date()
          const args = ctx.args.map((a) => a.trim()).filter(Boolean)

          if (args.length === 0) {
            const lines = DEFAULT_TZ_LIST.map((item) => `• *${item.label.padEnd(7, ' ')}* : ${formatTimeInZone(now, item.zone)}`)
            await ctx.reply(frameTools('Jam Dunia', [
              '🕒 *Jam Dunia Saat Ini*',
              '',
              ...lines,
              '',
              `Konversi jam: \`${ctx.prefix}tz 20:00 WIB\` atau \`${ctx.prefix}tz 8pm EST ke WIB\``,
            ].join('\n')))
            return
          }

          // Optional single-zone lookup: !tz JST
          if (args.length === 1) {
            const singleZone = resolveTimezone(args[0])
            if (singleZone) {
              await ctx.reply(frameTools('Zona Waktu', `▹ 🕒 *${singleZone.label}* (${singleZone.zone}):\n· ${formatTimeInZone(now, singleZone.zone)}`))
              return
            }
          }

          // Parse time + optional am/pm + source zone + optional target zone
          let timeStr = args[0]
          let argCursor = 1
          if (args[1] && /^(am|pm)$/i.test(args[1])) {
            timeStr = `${timeStr} ${args[1]}`
            argCursor = 2
          }

          const clock = parseClockTime(timeStr)
          if (!clock) {
            await ctx.reply(`Format jam tidak dikenali. Contoh: \`${ctx.prefix}tz 20:00 WIB\` atau \`${ctx.prefix}tz 8pm EST\`.`)
            return
          }

          const sourceToken = args[argCursor] ?? 'WIB'
          const sourceTz = resolveTimezone(sourceToken)
          if (!sourceTz) {
            await ctx.reply(`Zona waktu *"${sourceToken}"* tidak dikenali. Contoh: WIB, WITA, WIT, SGT, JST, UTC, EST, PST, London.`)
            return
          }

          const targetTokenRaw = args[argCursor + 1]?.toLowerCase() === 'ke' || args[argCursor + 1]?.toLowerCase() === 'to'
            ? args[argCursor + 2]
            : args[argCursor + 1]

          const instant = buildDateInTimezone(clock.hour, clock.minute, sourceTz.zone, now)

          if (targetTokenRaw) {
            const targetTz = resolveTimezone(targetTokenRaw)
            if (!targetTz) {
              await ctx.reply(`Zona waktu tujuan *"${targetTokenRaw}"* tidak dikenali.`)
              return
            }
            await ctx.reply(frameTools('Konversi Zona Waktu', [
              '🕒 *Konversi Zona Waktu*',
              '',
              `• Asal (*${sourceTz.label}*) : ${formatTimeInZone(instant, sourceTz.zone)}`,
              `• Tujuan (*${targetTz.label}*) : *${formatTimeInZone(instant, targetTz.zone)}*`,
            ].join('\n')))
            return
          }

          const targets = DEFAULT_TZ_LIST.some((t) => t.zone === sourceTz.zone)
            ? DEFAULT_TZ_LIST
            : [{ zone: sourceTz.zone, label: sourceTz.label }, ...DEFAULT_TZ_LIST]

          const lines = targets.map((t) => {
            const prefix = t.zone === sourceTz.zone ? '▶' : '•'
            return `${prefix} *${t.label}* : ${formatTimeInZone(instant, t.zone)}`
          })

          await ctx.reply(frameTools('Konversi Zona Waktu', [
            `🕒 *Konversi dari ${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} ${sourceTz.label}*`,
            '',
            ...lines,
          ].join('\n')))
        },
      })

      // 4. !clean — Tracking Link Cleaner
      context.commands.register({
        name: 'clean',
        aliases: ['cleanurl', 'untrack', 'bersihlink'],
        description: 'Bersihkan parameter pelacak (utm, fbclid, igsh, si) dari URL',
        category: 'tools',
        menuOrder: 23,
        cooldownMs: options.cooldownMs ?? 1_000,
        scope: 'both',
        handler: async (ctx: CommandContext) => {
          const inputText = [ctx.args.join(' ').trim(), ctx.message.quotedText?.trim() ?? '']
            .filter(Boolean)
            .join(' ')

          const urls = extractUrlsFromText(inputText)
          if (urls.length === 0) {
            await ctx.reply(`Kirim atau balas pesan yang berisi link dengan \`${ctx.prefix}clean <url>\`.`)
            return
          }

          const results = urls
            .slice(0, 5)
            .map((url) => cleanTrackingUrl(url))
            .filter((item): item is NonNullable<typeof item> => item !== null)

          if (results.length === 0) {
            await ctx.reply('Tidak ada URL http/https yang valid untuk dibersihkan.')
            return
          }

          if (results.length === 1) {
            const item = results[0]
            if (item.removedParams.length === 0) {
              await ctx.reply(frameTools('Bersihkan Link', `▹ ✨ Link sudah bersih (tidak ada parameter tracker):\n${item.cleaned}`))
              return
            }
            await ctx.reply(frameTools('Bersihkan Link', [
              `🧹 *Link Dibersihkan* (${item.removedParams.length} tracker dihapus: \`${item.removedParams.join(', ')}\`)`,
              '',
              item.cleaned,
            ].join('\n')))
            return
          }

          const lines = results.map((item, idx) => {
            const info = item.removedParams.length > 0
              ? `(${item.removedParams.length} tracker dihapus)`
              : '(sudah bersih)'
            return `${idx + 1}. ${info}\n${item.cleaned}`
          })
          await ctx.reply(frameTools('Bersihkan Link', ['🧹 *Hasil Pembersihan Link*', '', ...lines].join('\n\n')))
        },
      })
    },
  }
}

export const userToolsPlugin = createUserToolsPlugin()
export default userToolsPlugin
