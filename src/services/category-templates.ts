/**
 * Template kategori TOOLS / UTILITY / MEDIA (motif Orchestrator Agy,
 * 13 Des 2026; contoh Executor Agy diadaptasi: error dipersingkat,
 * divider utility tetap `─ ─ ─`, bullet tools tetap `▹`).
 *
 * Aturan:
 * - Footer resmi hanya untuk info/daftar resmi (opts.footer).
 * - Error singkat tanpa footer.
 * - Caption media maks 5 baris, tanpa footer; baris berisi link
 *   tidak pernah dipotong supaya URL/data tidak rusak.
 * - Body dipertahankan apa adanya selain bullet awal `- `/`• `
 *   yang diselaraskan ke bullet kategori.
 * Template 11 patokan PR #113 di output-templates.ts tidak diubah.
 */

export const CATEGORY_FOOTER = '*© Allyssea Roleplay Community*'

export type CategoryKind = 'tools' | 'utility' | 'media'

interface Motif {
  readonly header: (title: string) => string
  readonly divider: string
  readonly bullet: string
  readonly subBullet: string
}

const MOTIFS: Record<CategoryKind, Motif> = {
  tools: {
    header: (title) => `〔 ◈ *${title}* ◈ 〕`,
    divider: '─'.repeat(18),
    bullet: '▹',
    subBullet: '·',
  },
  utility: {
    header: (title) => `『 ◇ *${title}* ◇ 』`,
    divider: '─ ─ ─',
    bullet: '•',
    subBullet: '◦',
  },
  media: {
    header: (title) => `‹ ❖ *${title}* ❖ ›`,
    divider: '╍'.repeat(18),
    bullet: '◈',
    subBullet: '◇',
  },
}

function alignBullets(kind: CategoryKind, body: string): string {
  const { bullet } = MOTIFS[kind]
  return body
    .split('\n')
    .map((line) => line.replace(/^(\s*)[-•▹]\s+/, `$1${bullet} `))
    .join('\n')
}

export interface FrameOptions {
  /** Footer resmi — hanya info/daftar resmi. */
  readonly footer?: boolean
}

/** Bingkai output utama tools/utility; body utuh di bawah divider. */
export function frameCategory(
  kind: CategoryKind,
  title: string,
  body: string,
  options: FrameOptions = {},
): string {
  const motif = MOTIFS[kind]
  const lines = [motif.header(title), motif.divider, alignBullets(kind, body.trim())]
  if (options.footer) lines.push('', CATEGORY_FOOTER)
  return lines.join('\n')
}

export function frameTools(title: string, body: string, options?: FrameOptions): string {
  return frameCategory('tools', title, body, options)
}

export function frameUtility(title: string, body: string, options?: FrameOptions): string {
  return frameCategory('utility', title, body, options)
}

/** Hasil teks media (daftar/link) — body utuh, tanpa footer default. */
export function frameMedia(title: string, body: string, options?: FrameOptions): string {
  return frameCategory('media', title, body, options)
}

/** Daftar berbullet kategori; item pertama bullet utama, sisanya sub-bullet bila `sub`. */
export function listCategory(
  kind: 'tools' | 'utility',
  title: string,
  items: readonly string[],
  options: FrameOptions & { readonly sub?: boolean } = {},
): string {
  const motif = MOTIFS[kind]
  const body = items
    .map((item, index) => `${options.sub && index > 0 ? motif.subBullet : motif.bullet} ${item}`)
    .join('\n')
  return frameCategory(kind, title, body, options)
}

/**
 * Caption media/downloader: header + divider + maks 3 baris isi
 * (total maks 5 baris), tanpa footer. Baris ber-link dipertahankan
 * utuh dan diprioritaskan agar URL tidak hilang/rusak.
 */
export function mediaCaption(title: string, lines: readonly string[]): string {
  const motif = MOTIFS.media
  const cleaned = lines.map((line) => line.trim()).filter(Boolean)
  const withLink = cleaned.filter((line) => /https?:\/\//.test(line))
  const withoutLink = cleaned.filter((line) => !/https?:\/\//.test(line))
  const picked = [...withoutLink.slice(0, Math.max(0, 3 - withLink.length)), ...withLink].slice(0, 3)
  return [
    motif.header(title),
    motif.divider,
    ...picked.map((line, index) => `${index === 0 ? motif.bullet : motif.subBullet} ${line}`),
  ].join('\n')
}

/** Error singkat per kategori, tanpa footer. */
export function categoryError(kind: CategoryKind, message: string): string {
  const motif = MOTIFS[kind]
  const firstLine = message.trim().split('\n')[0] ?? message
  return [motif.header('Gagal'), motif.divider, `${motif.bullet} ${firstLine}`].join('\n')
}

export const toolsError = (message: string): string => categoryError('tools', message)
export const utilityError = (message: string): string => categoryError('utility', message)
export const mediaError = (message: string): string => categoryError('media', message)
