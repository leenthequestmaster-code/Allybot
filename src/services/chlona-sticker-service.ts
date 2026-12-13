/**
 * Katalog stiker chibi Chlona — 30 ekspresi WebP 512x512 transparan
 * di `assets/chlona/stickers/` (di-commit, bukan git-ignored seperti
 * perpustakaan potret `visual/Chlona/`).
 *
 * Sumber: JPG 2048x2048 latar putih; latar dihapus flood-fill dari tepi
 * (putih di dalam outline karakter utuh), resize premultiplied 512,
 * WebP q90 — tiap berkas <100 KB, total ±2,1 MB.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CHLONA_STICKER_DIR = fileURLToPath(
  new URL('../../assets/chlona/stickers', import.meta.url),
)

export const CHLONA_STICKER_PACK_NAME = 'Chlona Chibi'
export const CHLONA_STICKER_PUBLISHER = 'Allybot'

export interface ChlonaSticker {
  readonly id: number
  readonly slug: string
  readonly label: string
  readonly fileName: string
  readonly keywords: readonly string[]
}

function sticker(
  id: number,
  slug: string,
  label: string,
  keywords: readonly string[],
): ChlonaSticker {
  return {
    id,
    slug,
    label,
    fileName: `${String(id).padStart(2, '0')}_${slug}.webp`,
    keywords,
  }
}

export const CHLONA_STICKERS: readonly ChlonaSticker[] = [
  sticker(1, 'bersemangat_mata_berbinar', 'Bersemangat mata berbinar', ['berbinar', 'excited']),
  sticker(2, 'menyapa_wink', 'Menyapa wink', ['halo', 'hai', 'menyapa']),
  sticker(3, 'cemberut_lipat_tangan', 'Cemberut lipat tangan', ['cemberut', 'ngambek']),
  sticker(4, 'digital_ghost_usil', 'Digital ghost usil', ['ghost', 'hantu', 'usil']),
  sticker(5, 'bangga_jempol', 'Bangga jempol', ['bangga', 'jempol', 'mantap']),
  sticker(6, 'menangis_dramatis', 'Menangis dramatis', ['menangis', 'nangis', 'dramatis']),
  sticker(7, 'kaget_syok', 'Kaget syok', ['kaget', 'syok', 'shock']),
  sticker(8, 'tangan_hati', 'Tangan hati', ['tangan hati', 'love']),
  sticker(9, 'mengantuk_menguap', 'Mengantuk menguap', ['mengantuk', 'ngantuk', 'menguap']),
  sticker(10, 'tertawa_ngakak', 'Tertawa ngakak', ['tertawa', 'ngakak', 'ketawa', 'wkwk']),
  sticker(11, 'bingung_berpikir', 'Bingung berpikir', ['bingung', 'berpikir', 'mikir']),
  sticker(12, 'marah_menggemaskan', 'Marah menggemaskan', ['marah', 'menggemaskan']),
  sticker(13, 'malu_menutup_wajah', 'Malu menutup wajah', ['malu']),
  sticker(14, 'nyengir_smug', 'Nyengir smug', ['nyengir', 'smug']),
  sticker(15, 'hormat_siap', 'Hormat siap', ['hormat', 'siap', 'salute']),
  sticker(16, 'peace_sign_ceria', 'Peace sign ceria', ['peace', 'ceria']),
  sticker(17, 'panik_berkeringat', 'Panik berkeringat', ['panik', 'berkeringat', 'keringat']),
  sticker(18, 'minum_kopi', 'Minum kopi', ['kopi', 'ngopi']),
  sticker(19, 'main_hp', 'Main HP', ['hp', 'ponsel', 'main hp']),
  sticker(20, 'makan_camilan', 'Makan camilan', ['makan', 'camilan', 'ngemil']),
  sticker(21, 'kacamata_hitam_keren', 'Kacamata hitam keren', ['kacamata', 'keren']),
  sticker(22, 'tertidur_pulas', 'Tertidur pulas', ['tertidur', 'tidur', 'pulas', 'bobo']),
  sticker(23, 'jatuh_cinta_mata_hati', 'Jatuh cinta mata hati', ['jatuh cinta', 'cinta']),
  sticker(24, 'mengintip_penasaran', 'Mengintip penasaran', ['mengintip', 'intip', 'penasaran']),
  sticker(25, 'menyemangati_semangat', 'Menyemangati semangat', ['menyemangati', 'semangat']),
  sticker(26, 'memohon_puppy_eyes', 'Memohon puppy eyes', ['memohon', 'mohon', 'puppy']),
  sticker(27, 'tepuk_tangan_apresiasi', 'Tepuk tangan apresiasi', ['tepuk tangan', 'apresiasi', 'clap']),
  sticker(28, 'kelelahan_roh_keluar', 'Kelelahan roh keluar', ['kelelahan', 'lelah', 'capek', 'roh']),
  sticker(29, 'mencatat_serius', 'Mencatat serius', ['mencatat', 'catat', 'serius']),
  sticker(30, 'kirim_ciuman_wink', 'Kirim ciuman wink', ['ciuman', 'cium', 'kiss', 'muah']),
]

export type ChlonaStickerResolution =
  | { readonly kind: 'found'; readonly sticker: ChlonaSticker }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly ChlonaSticker[] }
  | { readonly kind: 'not-found' }

function normalizeQuery(value: string): string {
  return value
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Cari stiker dari nomor (1-30), slug/label persis, kata kunci, atau
 * potongan nama. Potongan yang cocok ke banyak ekspresi dikembalikan
 * sebagai ambiguous supaya pemanggil bisa menawarkan pilihan, bukan
 * menebak diam-diam.
 */
export function resolveChlonaSticker(query: string): ChlonaStickerResolution {
  const normalized = normalizeQuery(query)
  if (!normalized) return { kind: 'not-found' }

  if (/^\d{1,2}$/.test(normalized)) {
    const byId = CHLONA_STICKERS.find((entry) => entry.id === Number(normalized))
    return byId ? { kind: 'found', sticker: byId } : { kind: 'not-found' }
  }

  const exact = CHLONA_STICKERS.find(
    (entry) =>
      normalizeQuery(entry.slug) === normalized ||
      normalizeQuery(entry.label) === normalized ||
      entry.keywords.some((keyword) => normalizeQuery(keyword) === normalized),
  )
  if (exact) return { kind: 'found', sticker: exact }

  const queryTokens = normalized.split(' ')
  const candidates = CHLONA_STICKERS.filter((entry) => {
    const slugTokens = new Set(normalizeQuery(entry.slug).split(' '))
    return (
      queryTokens.every((token) => slugTokens.has(token)) ||
      normalizeQuery(entry.slug).includes(normalized)
    )
  })
  if (candidates.length === 1) return { kind: 'found', sticker: candidates[0]! }
  if (candidates.length > 1) return { kind: 'ambiguous', candidates }
  return { kind: 'not-found' }
}

export function pickRandomChlonaSticker(random: () => number = Math.random): ChlonaSticker {
  const index = Math.min(
    CHLONA_STICKERS.length - 1,
    Math.max(0, Math.floor(random() * CHLONA_STICKERS.length)),
  )
  return CHLONA_STICKERS[index]!
}

export async function loadChlonaSticker(
  entry: ChlonaSticker,
  dir: string = CHLONA_STICKER_DIR,
): Promise<Uint8Array> {
  const data = await readFile(join(dir, entry.fileName))
  if (
    data.length === 0 ||
    data.subarray(0, 4).toString() !== 'RIFF' ||
    data.subarray(8, 12).toString() !== 'WEBP'
  ) {
    throw new Error(`Aset stiker Chlona tidak valid: ${entry.fileName}`)
  }
  return new Uint8Array(data)
}

export async function loadAllChlonaStickers(
  dir: string = CHLONA_STICKER_DIR,
): Promise<Buffer[]> {
  return Promise.all(
    CHLONA_STICKERS.map(async (entry) => Buffer.from(await loadChlonaSticker(entry, dir))),
  )
}

/** Baris katalog untuk `!stikerchlona list` (pembingkaian di plugin). */
export function formatChlonaStickerList(prefix = '!'): string {
  const lines = CHLONA_STICKERS.map(
    (entry) => `${String(entry.id).padStart(2, '0')}. ${entry.label}`,
  )
  return [
    ...lines,
    '',
    `Kirim: ${prefix}stikerchlona <nomor/nama> — contoh ${prefix}stikerchlona 8 atau ${prefix}stikerchlona kopi`,
    `Tanpa argumen: acak. Satu paket penuh: ${prefix}stikerchlona pack`,
  ].join('\n')
}
