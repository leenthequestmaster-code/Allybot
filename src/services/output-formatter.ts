/**
 * Formatter output terpusat Allybot — spek format output v0.1
 * (disetujui Vallen 12 Des 2026: footer © hanya info/daftar resmi,
 * emoji judul maksimal satu, urutan migrasi group → tools → fun →
 * moderation → developer, shadow-compare sebelum ganti output).
 *
 * Prinsip fase ini:
 * - Handler menyerahkan struktur ({@link StructuredOutput}) + teks legacy
 *   persis seperti yang dikirim hari ini. Formatter yang merender.
 * - Mode default `shadow`: render baru dihitung dan selisihnya di-log
 *   (hash/panjang/kategori saja — TANPA isi pesan, TANPA JID), lalu teks
 *   legacy dikirim persis. Perilaku terkirim tidak berubah.
 * - Mode `on` hanya menerapkan render baru untuk kategori yang sudah
 *   termigrasi ({@link MIGRATED_OUTPUT_CATEGORIES}, saat ini `group`)
 *   dan hanya bila handler menyerahkan struktur. Kategori lain tetap
 *   shadow-compare + legacy, termasuk di mode `on`.
 * - Mode `off`: formatter tidak merender dan tidak me-log apa pun.
 * - Kill switch: env `OUTPUT_FORMATTER=off|shadow|on` (default shadow;
 *   nilai tak dikenal jatuh ke shadow, mode paling aman karena yang
 *   terkirim tetap legacy).
 * - Sanitizer hasil model TIDAK ikut kill switch: jalur model
 *   (!img2text/!ocr) wajib lewat {@link sanitizeModelText} di semua mode.
 *   Itu perbaikan celah anti-bocor, bukan perubahan format.
 * - Render terstruktur juga menyapu pola JID WhatsApp telanjang sebagai
 *   pertahanan berlapis: teks terstruktur tidak pernah boleh memuat JID
 *   (mention sah berbentuk `@<nomor>`, JID lengkap hanya untuk options).
 *
 * Modul ini murni: tidak membaca state selain env yang diserahkan
 * pemanggil (atau `process.env` bila tidak diserahkan).
 */

import { createHash } from 'node:crypto'
import { sanitizeAiOutput, type RedactedKind } from './output-sanitizer.js'

export type OutputFormatterMode = 'off' | 'shadow' | 'on'

export const OUTPUT_FORMATTER_ENV = 'OUTPUT_FORMATTER'

/** Urutan migrasi spek v0.1 §1.3; yang sudah termigrasi baru `group`. */
export const OUTPUT_CATEGORY_MIGRATION_ORDER = [
  'group',
  'tools',
  'fun',
  'moderation',
  'developer',
] as const

export const MIGRATED_OUTPUT_CATEGORIES: ReadonlySet<string> = new Set(['group'])

/** Footer resmi — hanya untuk template info/daftar (spek §3.1/§3.5). */
export const OUTPUT_FOOTER = '*© Allyssea Roleplay Community*'

export interface OutputField {
  readonly label: string
  readonly value: string | number
  readonly note?: string
}

export interface OutputInfo {
  readonly kind: 'info'
  readonly title: string
  /** Diabaikan pada info resmi ber-footer (spek §4); maks satu emoji. */
  readonly emoji?: string
  readonly fields?: readonly OutputField[]
  readonly body?: readonly string[]
  readonly note?: string
  /** Default true. `false` untuk info non-resmi (mis. kotak saran staff). */
  readonly footer?: boolean
}

export interface OutputSuccess {
  readonly kind: 'success'
  readonly title: string
  readonly emoji?: string
  readonly lines?: readonly string[]
  readonly fields?: readonly OutputField[]
  readonly note?: string
}

export interface OutputError {
  readonly kind: 'error'
  readonly message: string
  readonly nextStep?: string
}

export interface OutputUsage {
  readonly kind: 'usage'
  readonly command: string
  readonly title?: string
  readonly description: string
  /** Wajib: prefix dari konfigurasi grup, tidak pernah hardcode `!`. */
  readonly prefix: string
  readonly args?: string
  readonly exampleArgs?: string
  readonly notes?: readonly string[]
}

export interface OutputList {
  readonly kind: 'list'
  readonly title: string
  readonly emoji?: string
  readonly description?: string
  readonly fields?: readonly OutputField[]
  readonly items: readonly string[]
  /** Default true. `false` untuk daftar ber-medali/berlabel sendiri. */
  readonly numbered?: boolean
  readonly emptyText?: string
  readonly notes?: readonly OutputField[]
  /** Petunjuk halaman berikut; butuh `prefix` + `nextPage`. */
  readonly nextCommand?: string
  readonly nextPage?: number
  readonly prefix?: string
  readonly footer?: boolean
}

export interface OutputGame {
  readonly kind: 'game'
  readonly game: string
  readonly phase: string
  readonly emoji?: string
  readonly fields?: readonly OutputField[]
  readonly lines?: readonly string[]
  /** Aksi persis yang diketik user (standar kesederhanaan Werewolf). */
  readonly instruction?: string
}

export interface OutputAi {
  readonly kind: 'ai'
  readonly text: string
  readonly title?: string
  readonly emoji?: string
}

export interface OutputText {
  readonly kind: 'text'
  readonly text: string
}

export interface OutputComposite {
  readonly kind: 'composite'
  readonly parts: readonly StructuredOutput[]
}

export type StructuredOutput =
  | OutputInfo
  | OutputSuccess
  | OutputError
  | OutputUsage
  | OutputList
  | OutputGame
  | OutputAi
  | OutputText
  | OutputComposite

export interface OutputRenderOptions {
  /** Prefix efektif grup; dipakai template yang memuat command. */
  readonly prefix?: string
}

export interface OutputShadowLogger {
  info(fields: Record<string, unknown>, message: string): void
  warn(fields: Record<string, unknown>, message: string): void
}

export function resolveOutputFormatterMode(
  env: NodeJS.ProcessEnv = process.env,
): OutputFormatterMode {
  const raw = env[OUTPUT_FORMATTER_ENV]?.trim().toLowerCase()
  if (raw === 'off' || raw === 'shadow' || raw === 'on') return raw
  return 'shadow'
}

export function isMigratedOutputCategory(category: string | undefined): boolean {
  return MIGRATED_OUTPUT_CATEGORIES.has((category ?? '').trim().toLowerCase())
}

// ---------------------------------------------------------------------------
// Aturan WhatsApp (spek §2)
// ---------------------------------------------------------------------------

const EMOJI_AT_START =
  /^(\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?)*)/u

/** Ambil maksimal satu emoji dari nilai bebas; non-emoji dibuang. */
export function singleEmoji(value: string | undefined): string | undefined {
  if (!value) return undefined
  const match = value.trim().match(EMOJI_AT_START)
  return match?.[1]
}

function stripLeadingEmoji(value: string): { text: string; emoji?: string } {
  let text = value.trim()
  let emoji: string | undefined
  for (;;) {
    const match = text.match(EMOJI_AT_START)
    if (!match?.[1]) break
    emoji ??= match[1]
    text = text.slice(match[1].length).trimStart()
  }
  return { text, emoji }
}

function cleanTitle(title: string, emoji: string | undefined, allowEmoji: boolean): string {
  const withoutHeading = title.replace(/^[ \t]*#{1,6}[ \t]+/, '')
  const stripped = stripLeadingEmoji(withoutHeading)
  const core = stripped.text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^[*`]+/, '')
    .replace(/[*`]+$/, '')
    .replace(/:$/, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
  const chosen = allowEmoji ? (singleEmoji(emoji) ?? stripped.emoji) : undefined
  return chosen ? `${chosen} *${core}*` : `*${core}*`
}

function normalizeInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)(?:[ \t]+"[^"]*")?\)/g, (_m, alt: string, url: string) =>
      alt && alt !== url ? `${alt} (${url})` : url,
    )
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)(?:[ \t]+"[^"]*")?\)/g, (_m, label: string, url: string) =>
      label === url ? url : `${label} (${url})`,
    )
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, '*_$1_*')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/__([^_\n]+)__/g, '*$1*')
    .replace(/~~([^~\n]+)~~/g, '~$1~')
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && trimmed.includes('---') && /^[|:\- \t]+$/.test(trimmed)
}

function tableRowToLine(line: string): string {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
    .filter((cell) => cell.length > 0)
    .join(' — ')
}

function normalizeSegment(segment: string): string {
  const lines = segment.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let inTable = false
  for (const rawLine of lines) {
    if (isTableSeparator(rawLine)) {
      // Baris header tabel yang sudah ter-emit ikut dikonversi.
      const previous = out[out.length - 1]
      if (previous !== undefined && previous.includes('|')) {
        out[out.length - 1] = tableRowToLine(previous)
      }
      inTable = true
      continue
    }
    if (inTable && rawLine.includes('|') && rawLine.trim().length > 0) {
      out.push(tableRowToLine(rawLine))
      continue
    }
    inTable = false
    let line = rawLine.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*$/, '*$1*')
    line = line.replace(/^([ \t]*)[*+-][ \t]+/, '$1• ')
    line = normalizeInline(line)
    // Satu pola label : nilai — padding kolon manual dilarang (spek §2).
    line = line.replace(/^([•↳] \*[^*\n]+\*)[ \t]*:[ \t]+/, '$1 : ')
    out.push(line)
  }
  return out.join('\n')
}

/**
 * Tegakkan aturan WhatsApp spek §2 pada teks bebas: bold satu bintang
 * (`**`/`__` dikonversi), tanpa heading/tabel/link markdown, bullet `•`,
 * label : nilai satu pola. Blok kode dan code span tidak disentuh.
 * Selain konversi itu teks dipertahankan persis (termasuk spasi tepi),
 * supaya shadow-compare hanya menandai pelanggaran nyata.
 */
export function normalizeWhatsAppText(text: string): string {
  if (!text) return text
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  return parts
    .map((part, index) => (index % 2 === 1 ? part : normalizeSegment(part)))
    .join('')
}

const WHATSAPP_JID_PATTERN = /\b\d[\d:]{5,}@(?:g\.us|s\.whatsapp\.net|lid|broadcast|c\.us)\b/g

/** Sapu JID telanjang dari render terstruktur (mention `@nomor` aman). */
function redactStructuredLeaks(text: string): string {
  return text.replace(WHATSAPP_JID_PATTERN, '[redacted]')
}

function fieldLine(field: OutputField, marker: '•' | '↳'): string[] {
  const label = normalizeInline(String(field.label)).replace(/[*`]/g, '').trim()
  const value = normalizeWhatsAppText(String(field.value)).replace(/\n+/g, ' ').trim()
  const lines = [`${marker} *${label}* : ${value}`]
  if (field.note) lines.push(`↳ ${normalizeWhatsAppText(field.note).trim()}`)
  return lines
}

function bodyLines(body: readonly string[] | undefined): string[] {
  if (!body) return []
  const lines = body.flatMap((entry) => normalizeWhatsAppText(entry).split('\n'))
  while (lines.length > 0 && lines[0]?.trim() === '') lines.shift()
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop()
  return lines
}

function requirePrefix(prefix: string | undefined, template: string): string {
  if (!prefix) {
    throw new TypeError(
      `output-formatter: template ${template} membutuhkan prefix dari konfigurasi grup`,
    )
  }
  return prefix
}

// ---------------------------------------------------------------------------
// Sanitizer hasil model
// ---------------------------------------------------------------------------

export interface SanitizeModelTextResult {
  readonly text: string
  readonly redactedCount: number
  readonly redactedKinds: readonly RedactedKind[]
}

/**
 * Sanitizer wajib untuk hasil model mentah (!img2text/!ocr): redact pola
 * internal lewat `sanitizeAiOutput` yang sudah ada, tanpa mengubah format
 * lain. Berlaku di semua mode formatter, termasuk `off`.
 */
export function sanitizeModelText(text: string): SanitizeModelTextResult {
  return sanitizeAiOutput(text)
}

/**
 * Passthrough AI (spek §3.7): suara Chlona dipertahankan, formatter hanya
 * menegakkan aturan WA §2 + sanitizer anti-bocor. Tanpa footer/judul kaku.
 */
export function formatAiPassthrough(text: string): SanitizeModelTextResult {
  const sanitized = sanitizeAiOutput(text)
  return { ...sanitized, text: normalizeWhatsAppText(sanitized.text).trim() }
}

// ---------------------------------------------------------------------------
// Template (spek §3)
// ---------------------------------------------------------------------------

export function formatInfo(output: OutputInfo): string {
  const footer = output.footer !== false
  const lines = [cleanTitle(output.title, output.emoji, !footer)]
  for (const field of output.fields ?? []) lines.push(...fieldLine(field, '•'))
  lines.push(...bodyLines(output.body))
  if (output.note) lines.push(`↳ ${normalizeWhatsAppText(output.note).trim()}`)
  if (footer) lines.push(OUTPUT_FOOTER)
  return lines.join('\n')
}

export function formatSuccess(output: OutputSuccess): string {
  const lines = [cleanTitle(output.title, output.emoji, true)]
  lines.push(...bodyLines(output.lines))
  for (const field of output.fields ?? []) lines.push(...fieldLine(field, '↳'))
  if (output.note) lines.push(`↳ ${normalizeWhatsAppText(output.note).trim()}`)
  return lines.join('\n')
}

export function formatError(output: OutputError): string {
  const message = stripLeadingEmoji(normalizeWhatsAppText(output.message).trim()).text
  const lines = [`⚠️ ${message}`]
  if (output.nextStep) lines.push(`↳ ${normalizeWhatsAppText(output.nextStep).trim()}`)
  return lines.join('\n')
}

export function formatUsage(output: OutputUsage): string {
  const prefix = requirePrefix(output.prefix, 'usage')
  const lines = [
    cleanTitle(output.title ?? output.command, undefined, false),
    normalizeWhatsAppText(output.description).trim(),
    `• *Pakai* : ${prefix}${output.command}${output.args ? ` ${output.args}` : ''}`,
  ]
  if (output.exampleArgs !== undefined) {
    lines.push(
      `• *Contoh* : ${prefix}${output.command}${output.exampleArgs ? ` ${output.exampleArgs}` : ''}`,
    )
  }
  for (const note of output.notes ?? []) {
    lines.push(`• ${normalizeWhatsAppText(note).trim()}`)
  }
  return lines.join('\n')
}

export function formatList(output: OutputList, options: OutputRenderOptions = {}): string {
  const footer = output.footer !== false
  const lines = [cleanTitle(output.title, output.emoji, !footer)]
  if (output.description) lines.push(normalizeWhatsAppText(output.description).trim())
  for (const field of output.fields ?? []) lines.push(...fieldLine(field, '•'))
  if (output.items.length === 0) {
    lines.push(output.emptyText ?? 'Belum ada data.')
  } else if (output.numbered === false) {
    for (const item of output.items) lines.push(normalizeWhatsAppText(item).trim())
  } else {
    output.items.forEach((item, index) => {
      lines.push(`${index + 1}. ${normalizeWhatsAppText(item).trim()}`)
    })
  }
  for (const note of output.notes ?? []) lines.push(...fieldLine(note, '•'))
  if (output.nextCommand && output.nextPage !== undefined) {
    const prefix = requirePrefix(output.prefix ?? options.prefix, 'list')
    lines.push(
      `Ketik ${prefix}${output.nextCommand} ${output.nextPage} untuk halaman berikutnya.`,
    )
  }
  if (footer) lines.push(OUTPUT_FOOTER)
  return lines.join('\n')
}

export function formatGame(output: OutputGame): string {
  const emoji = singleEmoji(output.emoji)
  const header = `${emoji ? `${emoji} ` : ''}*${normalizeInline(output.game).replace(/[*`]/g, '').trim()}* — ${normalizeWhatsAppText(output.phase).trim()}`
  const lines = [header]
  for (const field of output.fields ?? []) lines.push(...fieldLine(field, '•'))
  lines.push(...bodyLines(output.lines))
  if (output.instruction) {
    lines.push(`↳ ${normalizeWhatsAppText(output.instruction).trim()}`)
  }
  return lines.join('\n')
}

export function renderStructuredOutput(
  output: StructuredOutput,
  options: OutputRenderOptions = {},
): string {
  switch (output.kind) {
    case 'info':
      return redactStructuredLeaks(formatInfo(output))
    case 'success':
      return redactStructuredLeaks(formatSuccess(output))
    case 'error':
      return redactStructuredLeaks(formatError(output))
    case 'usage':
      return redactStructuredLeaks(formatUsage(output))
    case 'list':
      return redactStructuredLeaks(formatList(output, options))
    case 'game':
      return redactStructuredLeaks(formatGame(output))
    case 'ai': {
      const body = formatAiPassthrough(output.text).text
      if (!output.title) return body
      return `${cleanTitle(output.title, output.emoji, true)}\n\n${body}`
    }
    case 'text':
      return redactStructuredLeaks(normalizeWhatsAppText(output.text))
    case 'composite':
      return output.parts
        .map((part) => renderStructuredOutput(part, options))
        .join('\n\n')
  }
}

// ---------------------------------------------------------------------------
// Shadow-compare + keputusan choke point
// ---------------------------------------------------------------------------

export interface OutputShadowDiff {
  readonly changed: boolean
  readonly legacyHash: string
  readonly renderedHash: string
  readonly legacyLength: number
  readonly renderedLength: number
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

export interface OutputShadowMeta {
  readonly category?: string
  readonly command?: string
  readonly source?: 'reply' | 'sendText' | 'direct'
  readonly mode?: OutputFormatterMode
  readonly kind?: StructuredOutput['kind']
}

/**
 * Bandingkan render baru dengan teks legacy dan log selisihnya.
 * Log hanya memuat hash/panjang/kategori/command/jenis template —
 * tidak pernah isi pesan dan tidak pernah JID.
 */
export function compareOutputShadow(
  legacyText: string,
  renderedText: string,
  meta: OutputShadowMeta = {},
  logger?: OutputShadowLogger,
): OutputShadowDiff {
  const diff: OutputShadowDiff = {
    changed: legacyText !== renderedText,
    legacyHash: hashText(legacyText),
    renderedHash: hashText(renderedText),
    legacyLength: legacyText.length,
    renderedLength: renderedText.length,
  }
  if (diff.changed && logger) {
    logger.info(
      {
        event: 'output_formatter_shadow_diff',
        category: (meta.category ?? 'unknown').trim().toLowerCase() || 'unknown',
        ...(meta.command ? { command: meta.command } : {}),
        source: meta.source ?? 'reply',
        mode: meta.mode ?? 'shadow',
        ...(meta.kind ? { kind: meta.kind } : {}),
        legacyHash: diff.legacyHash,
        renderedHash: diff.renderedHash,
        legacyLength: diff.legacyLength,
        renderedLength: diff.renderedLength,
      },
      'output formatter shadow diff (legacy tetap terkirim)',
    )
  }
  return diff
}

export interface OutputDecisionInput {
  readonly legacyText: string
  readonly structured?: StructuredOutput
  readonly category?: string
  readonly command?: string
  readonly prefix?: string
  readonly source?: 'reply' | 'sendText' | 'direct'
  readonly mode?: OutputFormatterMode
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: OutputShadowLogger
}

export interface OutputDecision {
  /** Teks yang harus dikirim. */
  readonly text: string
  readonly mode: OutputFormatterMode
  readonly category: string
  /** Render baru bila dihitung (mode shadow/on); tidak ada di mode off. */
  readonly renderedText?: string
  readonly changed: boolean
  /** True bila render baru yang dikirim (mode on + kategori termigrasi). */
  readonly applied: boolean
}

/**
 * Keputusan choke point. Fail-open: kegagalan render tidak pernah
 * menggagalkan pengiriman — teks legacy dikirim dan hanya nama error
 * yang di-log.
 */
export function decideOutputText(input: OutputDecisionInput): OutputDecision {
  const mode = input.mode ?? resolveOutputFormatterMode(input.env)
  const category = (input.category ?? 'unknown').trim().toLowerCase() || 'unknown'
  if (mode === 'off') {
    return { text: input.legacyText, mode, category, changed: false, applied: false }
  }

  let renderedText: string
  try {
    renderedText = input.structured
      ? renderStructuredOutput(input.structured, { prefix: input.prefix })
      : normalizeWhatsAppText(input.legacyText)
  } catch (error) {
    input.logger?.warn(
      {
        event: 'output_formatter_render_failed',
        category,
        ...(input.command ? { command: input.command } : {}),
        source: input.source ?? 'reply',
        mode,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      },
      'output formatter render gagal; teks legacy tetap terkirim',
    )
    return { text: input.legacyText, mode, category, changed: false, applied: false }
  }

  const changed = renderedText !== input.legacyText
  const applied = mode === 'on' && Boolean(input.structured) && isMigratedOutputCategory(category)

  if (applied) {
    if (changed && input.logger) {
      input.logger.info(
        {
          event: 'output_formatter_applied',
          category,
          ...(input.command ? { command: input.command } : {}),
          source: input.source ?? 'reply',
          mode,
          ...(input.structured ? { kind: input.structured.kind } : {}),
          legacyHash: hashText(input.legacyText),
          renderedHash: hashText(renderedText),
          legacyLength: input.legacyText.length,
          renderedLength: renderedText.length,
        },
      'output formatter diterapkan (kategori termigrasi)',
      )
    }
    return { text: renderedText, mode, category, renderedText, changed, applied }
  }

  compareOutputShadow(
    input.legacyText,
    renderedText,
    {
      category,
      command: input.command,
      source: input.source,
      mode,
      kind: input.structured?.kind,
    },
    input.logger,
  )
  return { text: input.legacyText, mode, category, renderedText, changed, applied }
}

// ---------------------------------------------------------------------------
// Helper pemanggil
// ---------------------------------------------------------------------------

export interface StructuredReplyContext<Options> {
  reply(text: string, options?: Options): Promise<void>
  replyStructured?(
    structured: StructuredOutput,
    legacyText: string,
    options?: Options,
  ): Promise<void>
}

/**
 * Serahkan struktur + legacy ke choke point context. Konteks lama/mock
 * tanpa `replyStructured` menerima teks legacy persis seperti sebelumnya.
 */
export async function replyStructured<Options>(
  context: StructuredReplyContext<Options>,
  structured: StructuredOutput,
  legacyText: string,
  options?: Options,
): Promise<void> {
  if (context.replyStructured) {
    await context.replyStructured(structured, legacyText, options)
    return
  }
  await context.reply(legacyText, options)
}

export interface StructuredSendInput<Options> {
  readonly category?: string
  readonly command?: string
  readonly prefix?: string
  readonly mode?: OutputFormatterMode
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: OutputShadowLogger
  readonly options?: Options
}

/**
 * Jalur kirim langsung (di luar context.reply, mis. notifikasi AFK)
 * dengan keputusan formatter yang sama. Opsi ditandai
 * `outputFormatterHandled` supaya choke point sendText tidak
 * shadow-compare dua kali.
 */
export async function sendStructuredText<Options extends { outputFormatterHandled?: boolean }>(
  port: {
    sendText(remoteJid: string, text: string, options?: Options): Promise<unknown>
  },
  remoteJid: string,
  structured: StructuredOutput,
  legacyText: string,
  input: StructuredSendInput<Options> = {},
): Promise<OutputDecision> {
  const decision = decideOutputText({
    legacyText,
    structured,
    category: input.category,
    command: input.command,
    prefix: input.prefix,
    source: 'direct',
    mode: input.mode,
    env: input.env,
    logger: input.logger,
  })
  await port.sendText(remoteJid, decision.text, {
    ...input.options,
    outputFormatterHandled: true,
  } as Options)
  return decision
}
