/**
 * @module speech-director
 * "Sutradara suara" Chlona: sebelum sebuah balasan AI disintesis menjadi
 * voice note, langkah ini meminta AI menulis ulang teks balasan menjadi
 * naskah suara (speech script) bertag Fish Audio S3 — arahan `[bracket]`
 * free-form dan scoped tag berpasangan (`<soft>`, `<slow>`, ...) — supaya
 * cara bicara mengikuti identitas Chlona (hangat, tidak terburu-buru,
 * seperti teman dekat; voice note lebih lembut dan lebih lambat; bercanda
 * ringan, ujung tsundere yang lembut, hangat saat nyaman) dan momennya
 * (teasing, playful, giggle, sigh, pause).
 *
 * Fakta Fish Audio S3 (docs.fish.audio, bukan tebakan): model S3 — termasuk
 * `s3-pro-free`, model yang sama, $0 — mendukung arahan `[bracket]`
 * free-form (boleh bahasa Indonesia) dan scoped tag berpasangan
 * `<whisper>`, `<emphasis>`, `<soft>`, `<fast>`, `<slow>`, `<stress>`,
 * `<forceful>`. Tag berlaku dari titik kemunculannya sampai tag berikutnya
 * atau akhir kalimat. Temperature/top_p TIDAK mengubah audio di S3.
 *
 * Batasan jujur: tag mengarahkan *cara bicara* (emosi, tempo, jeda, tawa),
 * bukan timbre dasar suara — tidak ada kenop pitch/depth di S3. "Lebih
 * berat" dicapai lewat pengarahan: tempo lambat (`<slow>`, speed 0.9 yang
 * sudah ada) + `[soft]`/`[breathy]`/suara rendah di momen intim + suara
 * Mommy yang dipakai sebagai voice. Modul ini tidak pernah mengklaim
 * mengubah timbre dasar.
 *
 * Scope (keputusan yang dicatat): director HANYA untuk balasan AI yang
 * dikirim sebagai voice note — semua jalur VN AI (!ai, !vn, mention/
 * ambient) lewat satu helper `deliverAiVoiceReply` di `ai.ts` (satu call
 * site). `!tts` TETAP literal — teks user tidak pernah diutak-atik dan
 * tidak pernah melewati director.
 *
 * Jalur AI (G1): director TIDAK membuat jalur provider sendiri. Pemanggil
 * menyuntikkan `generate` — yaitu `handler` dari `createAiHandler` di
 * `ai.ts`, yang sudah melewati gate limit harian (`checkDailyUsageLimit`)
 * dan pencatatan pemakaian (`onUsage`) yang sama dengan turn agent.
 * Naskah bertag HANYA dikirim ke Fish, TIDAK PERNAH ditampilkan ke user
 * sebagai teks.
 *
 * Kill-switch: env `SPEECH_DIRECTOR_ENABLED` (default true). Bila false,
 * director dilewati dan teks polos dikirim ke Fish seperti sebelumnya.
 */

import type { Logger } from 'pino'

/** Batas karakter naskah (termasuk tag) — sama dengan batas `!tts` / VN. */
export const SPEECH_DIRECTOR_MAX_CHARS = 500
/** Timeout panggilan AI director (10–15 dtk sesuai spesifikasi). */
export const SPEECH_DIRECTOR_TIMEOUT_MS = 12_000
/** Jumlah tag maksimum per naskah — hemat, supaya tidak jadi karikatur. */
export const SPEECH_DIRECTOR_MAX_TAGS = 4

/** Scoped tag berpasangan yang didukung Fish S3 (docs.fish.audio). */
export const SCOPED_SPEECH_TAGS = [
  'whisper',
  'emphasis',
  'soft',
  'fast',
  'slow',
  'stress',
  'forceful',
] as const

/**
 * Kata dalam tag `[bracket]` yang menandai intensitas yandere (posesif/
 * intim) — dilarang di grup, hanya boleh di DM. Ditegakkan dua lapis:
 * prompt director + sanitizer di bawah.
 */
export const GROUP_BLOCKED_TAG_WORDS = [
  'possessive',
  'intimate',
  'jealous',
  'obsess',
  'yandere',
  'clingy',
] as const

/** Fungsi AI yang disuntikkan pemanggil (handler `createAiHandler`). */
export type SpeechDirectorGenerate = (
  message: string,
  callOptions?: { readonly systemPrompt?: string },
) => Promise<string>

export interface SpeechDirectorOptions {
  /** True bila voice note dikirim di DM (pribadi); false bila di grup. */
  readonly isDM: boolean
  readonly generate: SpeechDirectorGenerate
  /** Kill-switch per panggilan; bila undefined, baca env. */
  readonly enabled?: boolean
  readonly timeoutMs?: number
  readonly logger?: Pick<Logger, 'warn' | 'info'>
}

export function isSpeechDirectorEnabled(): boolean {
  const raw = (process.env.SPEECH_DIRECTOR_ENABLED ?? '').trim().toLowerCase()
  if (raw === '') return true
  return raw !== 'false' && raw !== '0' && raw !== 'no' && raw !== 'off'
}

/**
 * System prompt director, ditulis dari dokumen identitas Chlona
 * (bagian Nada Suara): hangat, tidak terburu-buru, seperti teman dekat;
 * voice note lebih lembut dan lebih lambat; bercanda ringan, ujung
 * tsundere yang lembut, hangat saat nyaman.
 */
export function buildDirectorSystemPrompt(isDM: boolean): string {
  const privacyRule = isDM
    ? 'This is a private DM: a warm, close, softly possessive delivery is allowed.'
    : 'This is a group chat: never possessive or intimate in delivery.'
  return [
    'You are the voice director for Chlona, a warm, gentle Indonesian AI friend who speaks like a close friend — never formal, never an announcer. Her voice notes are softer and slower than her writing; her humour is light and playful, with a soft tsundere edge, warm when comfortable.',
    'Rewrite the reply below into a Fish Audio S3 speech script. Keep the meaning and the words as close as possible; do not add new facts or sentences. Add 2–4 tags only: bracket directions like [teasing], [playful], [soft], [giggle], [chuckle], [sigh], [pause], [whispering], or paired scoped tags like <soft>…</soft> and <slow>…</slow>. Total output must be at most 500 characters INCLUDING tags.',
    'Teasing stays light and playful — never explicit or sexual.',
    privacyRule,
    'Return ONLY the script, no explanation, no quotes, no markdown.',
  ].join(' ')
}

const BRACKET_TAG_RE = /\[[^\[\]]*\]/g
const SCOPED_TAG_RE = /<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/gi
const SPEAKER_TAG_RE = /<\|[^|]*\|>/g

/** Hapus semua tag suara, sisakan kata-katanya saja. */
export function stripSpeechTags(text: string): string {
  return text
    .replace(BRACKET_TAG_RE, ' ')
    .replace(SCOPED_TAG_RE, ' ')
    .replace(SPEAKER_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface SpeechTagCounts {
  readonly bracket: number
  readonly scoped: number
  readonly total: number
}

export function countSpeechTags(text: string): SpeechTagCounts {
  const bracket = text.match(/\[[^\[\]]+\]/g)?.length ?? 0
  const scoped = text.match(/<(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/gi)?.length ?? 0
  return { bracket, scoped, total: bracket + scoped }
}

const SCOPED_TAG_PATTERN = /<(\/?)(whisper|emphasis|soft|fast|slow|stress|forceful)>/gi

/**
 * Perbaiki scoped tag yang tidak berpasangan: opener tanpa closer dan
 * closer tanpa opener dibuang (kata-katanya dipertahankan).
 */
export function fixScopedTags(text: string): string {
  const matches = [...text.matchAll(SCOPED_TAG_PATTERN)]
  if (matches.length === 0) return text
  const drop = new Set<number>()
  const stack: { name: string; index: number }[] = []
  for (const m of matches) {
    const isClose = m[1] === '/'
    const name = m[2].toLowerCase()
    const index = m.index ?? 0
    if (!isClose) {
      stack.push({ name, index })
    } else if (stack.length > 0 && stack[stack.length - 1].name === name) {
      stack.pop()
    } else {
      drop.add(index)
    }
  }
  for (const open of stack) drop.add(open.index)
  if (drop.size === 0) return text
  let out = ''
  let last = 0
  for (const m of matches) {
    const index = m.index ?? 0
    if (!drop.has(index)) continue
    out += text.slice(last, index)
    last = index + m[0].length
  }
  out += text.slice(last)
  return out
}

/** Buang ekor yang membuka tag tapi belum menutupnya (`[` / `<` menggantung). */
function dropTrailingPartialTag(head: string): string {
  const openBracket = head.lastIndexOf('[')
  const closeBracket = head.lastIndexOf(']')
  if (openBracket > closeBracket) return head.slice(0, openBracket).trimEnd()
  const openAngle = head.lastIndexOf('<')
  const closeAngle = head.lastIndexOf('>')
  if (openAngle > closeAngle) return head.slice(0, openAngle).trimEnd()
  return head
}

/**
 * Potong naskah bertag di batas kalimat terakhir sebelum `maxLength`
 * (lalu batas kata, lalu potong keras) tanpa pernah memotong di dalam tag
 * dan tanpa meninggalkan scoped tag yang tidak tertutup.
 */
export function truncateDirectedScript(script: string, maxLength = SPEECH_DIRECTOR_MAX_CHARS): string {
  const trimmed = script.trim()
  if (trimmed.length <= maxLength) return fixScopedTags(trimmed)
  const head = dropTrailingPartialTag(trimmed.slice(0, maxLength))
  for (let i = head.length - 1; i >= 0; i--) {
    const ch = head[i]
    if (
      (ch === '.' || ch === '!' || ch === '?' || ch === '…') &&
      (i === head.length - 1 || /\s/.test(head[i + 1] ?? ''))
    ) {
      return fixScopedTags(head.slice(0, i + 1))
    }
  }
  const lastSpace = head.lastIndexOf(' ')
  if (lastSpace > 0) return fixScopedTags(head.slice(0, lastSpace))
  return fixScopedTags(head)
}

/** Hapus tag `[bracket]` yang mengandung kata intensitas (grup saja). */
function stripIntensityTags(text: string): string {
  return text
    .replace(/\[[^\[\]]+\]/g, (tag) => {
      const inner = tag.slice(1, -1).toLowerCase()
      return GROUP_BLOCKED_TAG_WORDS.some((word) => inner.includes(word)) ? ' ' : tag
    })
    .replace(/\s+/g, ' ')
}

/** Buang pasangan scoped tag terakhir yang lengkap (kata di dalamnya dipertahankan). */
function removeLastScopedPair(text: string): string | null {
  const matches = [...text.matchAll(SCOPED_TAG_PATTERN)]
  const stack: { name: string; openIndex: number; openLength: number }[] = []
  let lastPair: { openIndex: number; openLength: number; closeIndex: number; closeLength: number } | null = null
  for (const m of matches) {
    const isClose = m[1] === '/'
    const name = m[2].toLowerCase()
    const index = m.index ?? 0
    if (!isClose) {
      stack.push({ name, openIndex: index, openLength: m[0].length })
    } else if (stack.length > 0 && stack[stack.length - 1].name === name) {
      const open = stack.pop()!
      lastPair = { openIndex: open.openIndex, openLength: open.openLength, closeIndex: index, closeLength: m[0].length }
    }
  }
  if (!lastPair) return null
  const withoutClose =
    text.slice(0, lastPair.closeIndex) + ' ' + text.slice(lastPair.closeIndex + lastPair.closeLength)
  const withoutOpen =
    withoutClose.slice(0, lastPair.openIndex) + ' ' + withoutClose.slice(lastPair.openIndex + lastPair.openLength)
  return withoutOpen.replace(/\s+/g, ' ').trim()
}

/** Batasi jumlah tag menjadi maksimal `SPEECH_DIRECTOR_MAX_TAGS`. */
function capSpeechTags(text: string, maxTags = SPEECH_DIRECTOR_MAX_TAGS): string {
  let out = text
  let counts = countSpeechTags(out)
  while (counts.total > maxTags) {
    const brackets = [...out.matchAll(/\[[^\[\]]+\]/g)]
    if (brackets.length > 0) {
      const last = brackets[brackets.length - 1]
      const index = last.index ?? 0
      out = (out.slice(0, index) + ' ' + out.slice(index + last[0].length)).replace(/\s+/g, ' ').trim()
      counts = countSpeechTags(out)
      continue
    }
    const removed = removeLastScopedPair(out)
    if (!removed) {
      // Tidak ada pasangan scoped lengkap: buang semua scoped tag, kata dipertahankan.
      out = out.replace(SCOPED_TAG_RE, ' ').replace(/\s+/g, ' ').trim()
      break
    }
    out = removed
    counts = countSpeechTags(out)
  }
  return out.trim()
}

function wordSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s']/gu, ' ')
      .split(/\s+/)
      .filter(Boolean),
  )
}

/**
 * Penjaga arti: kata-kata hasil pengarahan harus tetap sebagian besar
 * berasal dari teks asli (overlap kata ≥ 50%) dan panjangnya tidak
 * mengembang/menyusut terlalu jauh — kalau tidak, naskah ditolak.
 */
function meaningPreserved(plainText: string, stripped: string): boolean {
  if (!stripped) return false
  const inputWords = wordSet(plainText)
  if (inputWords.size === 0) return false
  const outputWords = wordSet(stripped)
  let shared = 0
  for (const word of inputWords) if (outputWords.has(word)) shared++
  if (shared / inputWords.size < 0.5) return false
  const ratio = stripped.length / plainText.length
  if (ratio < 0.3 || ratio > 1.5) return false
  return true
}

/**
 * Validasi + bersihkan naskah hasil director. Bila naskah kosong, tidak
 * lolos penjaga arti, atau tidak bisa dibersihkan — kembalikan teks polos.
 */
export function sanitizeDirectedScript(script: string, plainText: string, isDM: boolean): string {
  const plain = truncateDirectedScript(plainText.trim(), SPEECH_DIRECTOR_MAX_CHARS)
  let out = script.trim()
  // Lepas pagar kode / kutipan pembungkus yang kadang ditambahkan model.
  out = out.replace(/^```(?:\w+)?\s*\n?/, '').replace(/\n?```$/, '').trim()
  if (
    (out.startsWith('"') && out.endsWith('"') && out.length > 1) ||
    (out.startsWith("'") && out.endsWith("'") && out.length > 1)
  ) {
    out = out.slice(1, -1).trim()
  }
  if (!out) return plain
  if (!isDM) out = stripIntensityTags(out)
  out = fixScopedTags(out)
  out = capSpeechTags(out)
  out = truncateDirectedScript(out, SPEECH_DIRECTOR_MAX_CHARS)
  if (!meaningPreserved(plainText, stripSpeechTags(out))) return plain
  return out
}

/**
 * Arahkan teks balasan menjadi naskah suara bertag. Pada kegagalan apa
 * pun (director mati, timeout, kosong, tidak lolos validasi) kembalikan
 * teks polos — voice note tetap terkirim, hanya tanpa pengarahan.
 */
export async function directSpeechScript(text: string, options: SpeechDirectorOptions): Promise<string> {
  const plain = truncateDirectedScript(text.trim(), SPEECH_DIRECTOR_MAX_CHARS)
  const enabled = options.enabled ?? isSpeechDirectorEnabled()
  if (!enabled || !plain) return plain
  const timeoutMs = options.timeoutMs ?? SPEECH_DIRECTOR_TIMEOUT_MS
  let timer: NodeJS.Timeout | undefined
  try {
    const directed = await Promise.race([
      options.generate(`Tulis ulang teks berikut menjadi naskah suara:\n\n${plain}`, {
        systemPrompt: buildDirectorSystemPrompt(options.isDM),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Speech director timed out')), timeoutMs)
        timer.unref?.()
      }),
    ])
    if (timer) clearTimeout(timer)
    return sanitizeDirectedScript(directed, plain, options.isDM)
  } catch (err) {
    if (timer) clearTimeout(timer)
    options.logger?.warn(
      { err: err instanceof Error ? err.name : 'UnknownError' },
      'Speech director failed; using plain text for TTS',
    )
    return plain
  }
}
