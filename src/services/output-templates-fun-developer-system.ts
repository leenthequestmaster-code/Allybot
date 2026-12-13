/**
 * Template output kategori FUN / DEVELOPER / SYSTEM (13 Des 2026).
 *
 * Motif Executor Agy:
 * - FUN: header ꧁⋆ *JUDUL* ⋆꧂, divider ★ x18, bullet ★.
 * - DEVELOPER: header 《» *JUDUL* «》, divider ═ x18, bullet ».
 * - SYSTEM: header ╔═◆ *JUDUL* ◆═╗, divider ◆ x18, bullet ◆.
 *
 * Aturan (mengikuti pola output-templates.ts PR #113 dan
 * category-templates.ts PR #115, yang tidak diubah di sini):
 * - Footer resmi hanya untuk info/daftar resmi (opts.footer).
 * - Error singkat tanpa footer; isi pesan error dipertahankan utuh
 *   (termasuk baris contoh format) supaya tidak ada info yang hilang.
 * - Body dipertahankan apa adanya selain bullet awal `- `/`• ` yang
 *   diselaraskan ke bullet kategori; opts.raw melewati penyelarasan
 *   itu untuk body mentah (log, isi pesan grup) yang tidak boleh
 *   berubah satu karakter pun.
 * - Kartu game/papan, DM peran/tangan rahasia, output mentah
 *   (PGN/FEN/payload say & broadcast), caption natural, dan menu
 *   utama berposter tidak dibingkai modul ini.
 * - Output dikirim lewat context.reply/sendText langsung tanpa
 *   struktur formatter, jadi mode formatter shadow/on tidak
 *   merender ulang ornamennya. Mention dan prefix dinamis
 *   disisipkan handler apa adanya di dalam body.
 */

export const FDS_FOOTER = '*© Allyssea Roleplay Community*'

export type FdsKind = 'fun' | 'developer' | 'system'

interface Motif {
  readonly header: (title: string) => string
  readonly divider: string
  readonly bullet: string
}

const MOTIFS: Record<FdsKind, Motif> = {
  fun: {
    header: (title) => `꧁⋆ *${title}* ⋆꧂`,
    divider: '★'.repeat(18),
    bullet: '★',
  },
  developer: {
    header: (title) => `《» *${title}* «》`,
    divider: '═'.repeat(18),
    bullet: '»',
  },
  system: {
    header: (title) => `╔═◆ *${title}* ◆═╗`,
    divider: '◆'.repeat(18),
    bullet: '◆',
  },
}

function alignBullets(kind: FdsKind, body: string): string {
  const { bullet } = MOTIFS[kind]
  return body
    .split('\n')
    .map((line) => line.replace(/^(\s*)[-•]\s+/, `$1${bullet} `))
    .join('\n')
}

export interface FdsFrameOptions {
  /** Footer resmi — hanya info/daftar resmi. */
  readonly footer?: boolean
  /** Body mentah: jangan selaraskan bullet, pertahankan persis. */
  readonly raw?: boolean
}

/** Bingkai output utama fun/developer/system; body utuh di bawah divider. */
export function frameFds(
  kind: FdsKind,
  title: string,
  body: string,
  options: FdsFrameOptions = {},
): string {
  const motif = MOTIFS[kind]
  const trimmed = body.trim()
  const lines = [
    motif.header(title),
    motif.divider,
    options.raw ? trimmed : alignBullets(kind, trimmed),
  ]
  if (options.footer) lines.push('', FDS_FOOTER)
  return lines.join('\n')
}

export function frameFun(title: string, body: string, options?: FdsFrameOptions): string {
  return frameFds('fun', title, body, options)
}

export function frameDeveloper(title: string, body: string, options?: FdsFrameOptions): string {
  return frameFds('developer', title, body, options)
}

export function frameSystem(title: string, body: string, options?: FdsFrameOptions): string {
  return frameFds('system', title, body, options)
}

/**
 * Error singkat per kategori, tanpa footer. Seluruh pesan dipertahankan
 * (baris contoh format tidak dibuang); hanya baris pertama yang diberi
 * bullet kategori.
 */
export function fdsError(kind: FdsKind, message: string, title = 'Gagal'): string {
  const motif = MOTIFS[kind]
  const lines = message.trim().split('\n')
  const [first, ...rest] = lines
  return [motif.header(title), motif.divider, `${motif.bullet} ${first}`, ...rest].join('\n')
}

export const funError = (message: string, title?: string): string => fdsError('fun', message, title)
export const developerError = (message: string, title?: string): string =>
  fdsError('developer', message, title)
export const systemError = (message: string, title?: string): string =>
  fdsError('system', message, title)
