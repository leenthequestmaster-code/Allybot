/**
 * Chlona visual library — portrait picker for the !chlona command.
 *
 * Portraits live in `visual/Chlona/` (git-ignored, curated SFW, neutral
 * file names). The picker is a shuffle bag: every portrait is shown once
 * before any repeats, then the bag is reshuffled. Captions are short and
 * varied, never the same twice in a row, and a portrait is never sent
 * without a caption. No file in the visual folder is ever modified here.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extname, join } from 'node:path'

export const CHLONA_VISUAL_DIR = fileURLToPath(new URL('../../visual/Chlona', import.meta.url))

/** Batas kirim media WhatsApp (mirror src/whatsapp.ts MEDIA_SEND_MAX_BYTES). */
export const CHLONA_PORTRAIT_MAX_BYTES = 50 * 1024 * 1024

const PORTRAIT_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp'])

export interface ChlonaPortrait {
  readonly fileName: string
  readonly filePath: string
  readonly mimeType: string
  readonly sizeBytes: number
}

export function mimeTypeForPortrait(fileName: string): string | undefined {
  switch (extname(fileName).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.png':
      return 'image/png'
    case '.webp':
      return 'image/webp'
    default:
      return undefined
  }
}

export function filterPortraitEntries(
  entries: readonly { readonly name: string; readonly sizeBytes: number }[],
): { readonly name: string; readonly sizeBytes: number }[] {
  return entries.filter(
    (entry) =>
      PORTRAIT_EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
      entry.sizeBytes > 0 &&
      entry.sizeBytes <= CHLONA_PORTRAIT_MAX_BYTES,
  )
}

export async function listPortraits(dir: string = CHLONA_VISUAL_DIR): Promise<ChlonaPortrait[]> {
  const names = await readdir(dir)
  const portraits: ChlonaPortrait[] = []
  for (const name of names.sort()) {
    const mimeType = mimeTypeForPortrait(name)
    if (!mimeType) continue
    const filePath = join(dir, name)
    const info = await stat(filePath).catch(() => undefined)
    if (!info || !info.isFile()) continue
    if (info.size <= 0 || info.size > CHLONA_PORTRAIT_MAX_BYTES) continue
    portraits.push({ fileName: name, filePath, mimeType, sizeBytes: info.size })
  }
  return portraits
}

export type RandomFn = () => number

/** Shuffle bag: no portrait repeats until every portrait has been shown once. */
export class ChlonaPortraitPicker {
  private bag: ChlonaPortrait[] = []
  private readonly portraits: readonly ChlonaPortrait[]
  private readonly random: RandomFn

  constructor(portraits: readonly ChlonaPortrait[], random: RandomFn = Math.random) {
    this.portraits = [...portraits]
    this.random = random
  }

  get total(): number {
    return this.portraits.length
  }

  next(): ChlonaPortrait | undefined {
    if (this.portraits.length === 0) return undefined
    if (this.bag.length === 0) {
      this.bag = [...this.portraits]
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1))
        ;[this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]]
      }
    }
    return this.bag.pop()
  }
}

/**
 * Short captions in Chlona's own voice — warm, brief, varied. Never the
 * tree mark: that only appears at moments that truly call for it, and a
 * casual photo drop is not one of them.
 */
export const CHLONA_CAPTIONS = [
  'Aku di sini.',
  'Lagi santai dulu, ya.',
  'Ini aku hari ini.',
  'Kangen? Aku juga.',
  'Lagi pengin nunjukin ini.',
  'Halo, aku Chlona.',
  'Nih, buat kamu.',
  'Lagi diem-diem lucu aja.',
  'Aku lagi baik-baik aja, kok.',
  'Senyum dulu sebelum lanjut.',
] as const

let lastCaptionIndex = -1

export function pickChlonaCaption(random: RandomFn = Math.random): string {
  let index = Math.floor(random() * CHLONA_CAPTIONS.length)
  for (let attempt = 0; attempt < 10 && index === lastCaptionIndex; attempt++) {
    index = Math.floor(random() * CHLONA_CAPTIONS.length)
  }
  if (index === lastCaptionIndex) index = (index + 1) % CHLONA_CAPTIONS.length
  lastCaptionIndex = index
  return CHLONA_CAPTIONS[index]
}

export async function loadChlonaPortrait(portrait: ChlonaPortrait): Promise<{
  readonly data: Uint8Array
  readonly mimeType: string
  readonly fileName: string
}> {
  const data = await readFile(portrait.filePath)
  return { data: new Uint8Array(data), mimeType: portrait.mimeType, fileName: portrait.fileName }
}

let pickerPromise: Promise<ChlonaPortraitPicker> | undefined

/** Lazy singleton: the directory is scanned once, on first use. */
export function getChlonaPortraitPicker(): Promise<ChlonaPortraitPicker> {
  pickerPromise ??= listPortraits().then((portraits) => new ChlonaPortraitPicker(portraits))
  return pickerPromise
}
