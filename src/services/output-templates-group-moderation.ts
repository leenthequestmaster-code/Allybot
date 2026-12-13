/**
 * Template output kategori GROUP + MODERATION (13 Des 2026).
 *
 * Motif Orchestrator:
 * - GROUP: header 「 ✦ *JUDUL* ✦ 」, divider ┄ x18, bullet ▸/◦.
 * - MODERATION: header 【 ❖ *JUDUL* ❖ 】, divider ━ x18, bullet ▪/▫.
 * - Footer resmi hanya untuk info/daftar resmi/log moderasi formal;
 *   konfirmasi aksi singkat dan error tanpa footer (maks 3-4 baris).
 * - Daftar panjang: bingkai saja, isi daftar apa adanya.
 *
 * Seperti template patokan PR #113 (output-templates.ts, tidak diubah
 * di sini), output modul ini dikirim lewat context.reply langsung
 * tanpa struktur formatter supaya mode formatter on tidak merender
 * ulang ornamennya: tanpa struktur, decideOutputText mengirim teks
 * persis di semua mode (off/shadow/on). Mention, prefix dinamis, dan
 * teks kustom disisipkan handler apa adanya.
 */

const FOOTER = '*\u00a9 Allyssea Roleplay Community*'

export const GROUP_DIVIDER = '\u2504'.repeat(18)
export const MODERATION_DIVIDER = '\u2501'.repeat(18)

export interface FrameOptions {
  /** Footer resmi; hanya info/daftar resmi/log moderasi formal. */
  readonly footer?: boolean
}

export function renderGroupFrame(
  title: string,
  lines: readonly string[],
  options: FrameOptions = {},
): string {
  return [
    `\u300c \u2726 *${title}* \u2726 \u300d`,
    GROUP_DIVIDER,
    ...lines,
    ...(options.footer ? [FOOTER] : []),
  ].join('\n')
}

export function renderModerationFrame(
  title: string,
  lines: readonly string[],
  options: FrameOptions = {},
): string {
  return [
    `\u3010 \u2756 *${title}* \u2756 \u3011`,
    MODERATION_DIVIDER,
    ...lines,
    ...(options.footer ? [FOOTER] : []),
  ].join('\n')
}

/** Baris field utama kategori group. */
export function groupField(label: string, value: string | number): string {
  return `\u25b8 *${label}:* ${value}`
}

/** Baris rincian/catatan kategori group. */
export function groupNote(text: string): string {
  return `\u25e6 ${text}`
}

/** Baris field utama kategori moderation. */
export function moderationField(label: string, value: string | number): string {
  return `\u25aa *${label}:* ${value}`
}

/** Baris rincian/catatan kategori moderation. */
export function moderationNote(text: string): string {
  return `\u25ab ${text}`
}

/** "Sejak 13 Des 2026, 09.15 WIB" dari timestamp ms; undefined bila tidak tercatat. */
export function formatSettingSince(updatedAt: number | null | undefined): string | undefined {
  if (!updatedAt || !Number.isFinite(updatedAt) || updatedAt <= 0) return undefined
  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(updatedAt))
  return `Sejak ${formatted.replace(' pukul ', ', ')} WIB`
}

export function moderationSinceLines(updatedAt: number | null | undefined): string[] {
  const since = formatSettingSince(updatedAt)
  return since ? [moderationField('Berlaku', since)] : []
}

/**
 * Jawaban toggle idempoten: status yang diminta memang sudah berlaku,
 * command tidak diterapkan ulang. Wajib menyebut status sekarang dan,
 * bila tercatat, sejak kapan status itu berlaku.
 */
export function renderModerationAlreadySet(
  title: string,
  label: string,
  stateLabel: string,
  updatedAt: number | null | undefined,
  active: boolean,
): string {
  return renderModerationFrame(title, [
    `▪ ${label} sudah ${active ? 'aktif' : 'nonaktif'}: *${stateLabel}*.`,
    moderationField('Status sekarang', `*${stateLabel}*`),
    ...moderationSinceLines(updatedAt),
    moderationNote('Perintah tidak diterapkan ulang karena statusnya memang sudah seperti itu.'),
  ], { footer: true })
}

export function renderModerationAlreadyMode(
  title: string,
  label: string,
  modeLabel: string,
  updatedAt: number | null | undefined,
): string {
  return renderModerationFrame(title, [
    `▪ ${label} sudah dalam mode *${modeLabel}*.`,
    moderationField('Status sekarang', `*${modeLabel}*`),
    ...moderationSinceLines(updatedAt),
    moderationNote('Perintah tidak diterapkan ulang karena modenya memang sudah seperti itu.'),
  ], { footer: true })
}
