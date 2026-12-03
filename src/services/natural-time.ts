/**
 * @module natural-time
 * Indonesian Natural Language Date/Time Parser powered by chrono-node and WIB Timezone Anchor.
 *
 * Translates Indonesian colloquial phrases ("besok jam 7 pagi", "30 menit lagi", "lusa jam 2 siang")
 * into precise JavaScript Date objects anchored to Asia/Jakarta (WIB, UTC+7).
 */

import * as chrono from 'chrono-node'

export interface ParsedNaturalTime {
  readonly date: Date | null
  readonly remainingText: string
  readonly isFuture: boolean
}

/**
 * Preprocesses Indonesian time expressions into normalized forms that chrono-node understands.
 */
export function translateIndonesianTimeText(raw: string): string {
  let s = raw.toLowerCase().trim()

  // 1. Direct relative patterns: 'X menit lagi', 'X jam lagi', 'X hari lagi'
  s = s.replace(/(\d+)\s*(?:detik|dtk)\s*lagi/gi, 'in $1 seconds')
  s = s.replace(/(\d+)\s*(?:menit|mnt)\s*lagi/gi, 'in $1 minutes')
  s = s.replace(/setengah\s*jam\s*lagi/gi, 'in 30 minutes')
  s = s.replace(/(\d+)\s*(?:jam|jm)\s*lagi/gi, 'in $1 hours')
  s = s.replace(/(\d+)\s*(?:hari|hr)\s*lagi/gi, 'in $1 days')
  s = s.replace(/(\d+)\s*(?:minggu|mgg)\s*lagi/gi, 'in $1 weeks')
  s = s.replace(/(\d+)\s*(?:bulan|bln)\s*lagi/gi, 'in $1 months')
  s = s.replace(/sebentar\s*lagi/gi, 'in 10 minutes')

  // 2. Relative days
  s = s.replace(/\bhari ini\b/gi, 'today')
  s = s.replace(/\bnanti malam\b/gi, 'tonight')
  s = s.replace(/\bnanti sore\b/gi, 'this afternoon')
  s = s.replace(/\bnanti siang\b/gi, 'this afternoon')
  s = s.replace(/\bbesok\b/gi, 'tomorrow')
  s = s.replace(/\blusa\b/gi, 'in 2 days')
  s = s.replace(/\bminggu depan\b/gi, 'next week')

  // 3. Time of day keywords attached to jam/pukul
  s = s.replace(/(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?\s*pagi/gi, (_m, h, min) => {
    return `${h}:${min || '00'} am`
  })
  s = s.replace(
    /(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(?:siang|sore|malam)/gi,
    (_m, h, min) => {
      let hour = parseInt(h, 10)
      if (hour < 12) hour += 12
      return `${hour}:${min || '00'}`
    },
  )
  s = s.replace(/(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?\s*subuh/gi, (_m, h, min) => {
    return `${h}:${min || '00'} am`
  })
  s = s.replace(/(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?/gi, (_m, h, min) => {
    return `at ${h}:${min || '00'}`
  })

  // 4. Days of week
  s = s.replace(/\bsenin\b/gi, 'monday')
  s = s.replace(/\bselasa\b/gi, 'tuesday')
  s = s.replace(/\brabu\b/gi, 'wednesday')
  s = s.replace(/\bkamis\b/gi, 'thursday')
  s = s.replace(/\bjum'?at\b/gi, 'friday')
  s = s.replace(/\bsabtu\b/gi, 'saturday')
  s = s.replace(/\bminggu\b/gi, 'sunday')

  // 5. Months
  s = s.replace(/\bjanuari\b/gi, 'january')
  s = s.replace(/\bfebruari\b/gi, 'february')
  s = s.replace(/\bmaret\b/gi, 'march')
  s = s.replace(/\bapril\b/gi, 'april')
  s = s.replace(/\bmei\b/gi, 'may')
  s = s.replace(/\bjuni\b/gi, 'june')
  s = s.replace(/\bjuli\b/gi, 'july')
  s = s.replace(/\bagustus\b/gi, 'august')
  s = s.replace(/\bseptember\b/gi, 'september')
  s = s.replace(/\boktober\b/gi, 'october')
  s = s.replace(/\bnovember\b/gi, 'november')
  s = s.replace(/\bdesember\b/gi, 'december')

  return s
}

/**
 * Parses an Indonesian natural language sentence containing both time and note.
 * e.g. "besok jam 7 pagi bangunin sahur ya"
 * Returns: { date: Date, remainingText: "bangunin sahur ya", isFuture: true }
 */
export function parseNaturalTimeIndonesian(
  input: string,
  referenceDate = new Date(),
): ParsedNaturalTime {
  const translated = translateIndonesianTimeText(input)
  // Timezone anchor: 420 minutes (+07:00 WIB Asia/Jakarta)
  const results = chrono.parse(translated, { instant: referenceDate, timezone: 420 })
  if (results.length === 0 || !results[0]) {
    return { date: null, remainingText: input.trim(), isFuture: false }
  }

  const firstResult = results[0]
  const date = firstResult.start.date()

  let targetDate = date
  // If parsed time is earlier than reference today (e.g. user says "jam 7 pagi" at 9 AM),
  // bump to tomorrow 7 AM if no specific day was specified
  if (targetDate.getTime() < referenceDate.getTime() - 60_000) {
    if (!firstResult.start.isCertain('day') && !firstResult.start.isCertain('month')) {
      targetDate = new Date(targetDate.getTime() + 24 * 60 * 60 * 1000)
    }
  }

  // Extract the remaining message text
  const matchedText = firstResult.text
  let remainingText = translated.replace(matchedText, '').trim()

  // Clean Indonesian conjunctions
  remainingText = remainingText.replace(/^(?:untuk|buat|ingatkan|ingetin|pesan)\s+/i, '').trim()

  const isFuture = targetDate.getTime() > referenceDate.getTime()
  return { date: targetDate, remainingText, isFuture }
}

/**
 * Formats a Date object nicely into Indonesian WIB locale string.
 */
export function formatWibDateTime(date: Date): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date) + ' WIB'
}

/**
 * Rentang satu hari kalender (WIB) untuk keperluan rekap tanggal (D1).
 * Normalisasi tanggal relatif Indonesia ("kemarin", "tanggal 30", "30 Nov",
 * "30-11") ke batas hari WIB. Tanggal tanpa tahun/bulan berarti kemunculan
 * TERAKHIR yang sudah lewat — "tanggal 30" pada 4 Des 2026 = 30 Nov 2026,
 * bukan 30 Des yang akan datang.
 */
export interface RecapDateRange {
  readonly startMs: number // 00:00 WIB hari yang diminta
  readonly endMs: number // 00:00 WIB hari berikutnya
  readonly label: string // mis. "30 Nov 2026"
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000

const ID_MONTHS: Record<string, number> = {
  januari: 0, jan: 0, februari: 1, feb: 1, maret: 2, mar: 2, april: 3, apr: 3,
  mei: 4, juni: 5, jun: 5, juli: 6, jul: 6, agustus: 7, agu: 7, ags: 7,
  september: 8, sep: 8, oktober: 9, okt: 9, november: 10, nov: 10,
  desember: 11, des: 11,
}
const EN_MONTHS: Record<string, number> = {
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3,
  may: 4, june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7,
  september: 8, sep: 8, october: 9, oct: 9, november: 10, nov: 10,
  december: 11, dec: 11,
}

function wibDayParts(ms: number): { year: number; month: number; day: number } {
  const d = new Date(ms + WIB_OFFSET_MS)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() }
}

function wibDayStartMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month, day) - WIB_OFFSET_MS
}

function clampDay(year: number, month: number, day: number): number {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Math.min(day, last)
}

function mostRecentPastDay(day: number, ref: Date): { year: number; month: number; day: number } {
  const now = wibDayParts(ref.getTime())
  let year = now.year
  let month = now.month
  if (clampDay(year, month, day) > now.day) {
    month -= 1
    if (month < 0) {
      month = 11
      year -= 1
    }
  }
  return { year, month, day: clampDay(year, month, day) }
}

function mostRecentPastMonthDay(month: number, day: number, ref: Date): { year: number; month: number; day: number } {
  const now = wibDayParts(ref.getTime())
  let year = now.year
  if (month > now.month || (month === now.month && clampDay(year, month, day) > now.day)) year -= 1
  return { year, month, day: clampDay(year, month, day) }
}

function toRecapRange(year: number, month: number, day: number): RecapDateRange {
  const startMs = wibDayStartMs(year, month, day)
  const label = new Date(startMs).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  })
  return { startMs, endMs: startMs + 24 * 60 * 60 * 1000, label }
}

export function parseRecapDateRange(raw: string, referenceDate = new Date()): RecapDateRange | null {
  let s = raw.toLowerCase().trim()
  s = s.replace(/^(?:pada\s+)?(?:tanggal|tgl\.?)\s+/, '')
  s = s.replace(/\s+/g, ' ')
  if (!s) return null
  const now = wibDayParts(referenceDate.getTime())

  // Relatif
  if (s === 'hari ini') return toRecapRange(now.year, now.month, now.day)
  if (s === 'kemarin' || s === 'kemaren') {
    const d = new Date(Date.UTC(now.year, now.month, now.day) - 24 * 60 * 60 * 1000)
    return toRecapRange(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  if (s === 'kemarin dulu') {
    const d = new Date(Date.UTC(now.year, now.month, now.day) - 2 * 24 * 60 * 60 * 1000)
    return toRecapRange(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  if (s === 'besok') {
    const d = new Date(Date.UTC(now.year, now.month, now.day) + 24 * 60 * 60 * 1000)
    return toRecapRange(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  if (s === 'lusa') {
    const d = new Date(Date.UTC(now.year, now.month, now.day) + 2 * 24 * 60 * 60 * 1000)
    return toRecapRange(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  const daysAgo = s.match(/^(\d+)\s*hari\s+(?:lalu|yang\s+lalu)$/)
  if (daysAgo) {
    const n = parseInt(daysAgo[1]!, 10)
    const d = new Date(Date.UTC(now.year, now.month, now.day) - n * 24 * 60 * 60 * 1000)
    return toRecapRange(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }

  // ISO: 2026-11-30
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (iso) return toRecapRange(parseInt(iso[1]!, 10), parseInt(iso[2]!, 10) - 1, parseInt(iso[3]!, 10))

  // DD-MM-YYYY / DD/MM/YYYY
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/)
  if (dmy) return toRecapRange(parseInt(dmy[3]!, 10), parseInt(dmy[2]!, 10) - 1, parseInt(dmy[1]!, 10))

  // DD-MM / DD/MM (tahun: kemunculan terakhir yang sudah lewat)
  const dm = s.match(/^(\d{1,2})[-/](\d{1,2})$/)
  if (dm) {
    const day = parseInt(dm[1]!, 10)
    const month = parseInt(dm[2]!, 10) - 1
    if (month < 0 || month > 11 || day < 1 || day > 31) return null
    const r = mostRecentPastMonthDay(month, day, referenceDate)
    return toRecapRange(r.year, r.month, r.day)
  }

  // DD Month [YYYY] — "30 nov", "30 november 2026"
  const dMon = s.match(/^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/)
  if (dMon) {
    const day = parseInt(dMon[1]!, 10)
    const month = ID_MONTHS[dMon[2]!] ?? EN_MONTHS[dMon[2]!]
    if (month === undefined || day < 1 || day > 31) return null
    if (dMon[3]) return toRecapRange(parseInt(dMon[3]!, 10), month, day)
    const r = mostRecentPastMonthDay(month, day, referenceDate)
    return toRecapRange(r.year, r.month, r.day)
  }

  // Angka saja: "30" (setelah prefix tanggal dihapus) — kemunculan terakhir
  const bare = s.match(/^(\d{1,2})$/)
  if (bare) {
    const r = mostRecentPastDay(parseInt(bare[1]!, 10), referenceDate)
    return toRecapRange(r.year, r.month, r.day)
  }

  // Fallback: parser natural-time (chrono) — hanya terima bila harinya sudah
  // lewat (rekap tidak bisa meminta masa depan).
  const parsed = parseNaturalTimeIndonesian(s, referenceDate)
  if (parsed.date) {
    const p = wibDayParts(parsed.date.getTime())
    const todayStart = wibDayStartMs(now.year, now.month, now.day)
    if (wibDayStartMs(p.year, p.month, p.day) <= todayStart) {
      return toRecapRange(p.year, p.month, p.day)
    }
  }
  return null
}
