/**
 * Ekspresi diri AI Chlona — stiker chibi + potret diri sebagai alat
 * persona, BUKAN fitur command (keputusan Vallen 13 Des 2026): Chlona
 * sesekali berekspresi dengan stiker saat ngobrol dengan member, dan
 * mengirim foto dirinya saat diminta atau saat ia mau mengekspresikan
 * diri secara sadar. Command member (`!stikerchlona`, `!potret`) tetap
 * ada, tapi jalur ini yang melengkapi persona "Allybot hidup".
 *
 * Pagar di kode (bukan hanya prompt):
 * - konteks `moderator_only`/`silent` tidak pernah menerima ekspresi;
 * - cooldown per chat: stiker maks 1/10 menit, potret maks 1/60 menit,
 *   jeda silang 90 detik antar jenis (anti dobel satu turn);
 * - kirim gagal tidak membakar cooldown; balapan dua turn ditahan
 *   penanda in-flight per chat;
 * - hasil tool tidak pernah memuat path, nama berkas, atau JID.
 */
import type { WhatsAppMediaPayload } from '../framework/contracts.js'
import {
  CHLONA_STICKER_PACK_NAME,
  CHLONA_STICKER_PUBLISHER,
  CHLONA_STICKERS,
  loadChlonaSticker,
  resolveChlonaSticker,
  type ChlonaSticker,
} from './chlona-sticker-service.js'
import {
  getChlonaPortraitPicker,
  loadChlonaPortrait,
  pickChlonaCaption,
  type ChlonaPortrait,
} from './chlona-visual-service.js'
import { setStickerExif } from './sticker-exif.js'

export const SEND_CHLONA_STICKER_TOOL = 'send_chlona_sticker'
export const SEND_CHLONA_PORTRAIT_TOOL = 'send_chlona_portrait'

/** Tool ekspresi diri — masuk chat_core + fast lane (obrolan kasual). */
export const CHLONA_SELF_EXPRESSION_TOOLS: readonly string[] = [
  SEND_CHLONA_STICKER_TOOL,
  SEND_CHLONA_PORTRAIT_TOOL,
]

export const STICKER_COOLDOWN_MS = 10 * 60_000
export const PORTRAIT_COOLDOWN_MS = 60 * 60_000
export const CROSS_EXPRESSION_GAP_MS = 90_000

export type SelfExpressionKind = 'sticker' | 'portrait'
export type SelfExpressionContextPolicy = 'full' | 'ooc_limited' | 'moderator_only' | 'silent'

export interface SelfExpressionResult {
  readonly ok: boolean
  readonly sent?: SelfExpressionKind
  readonly expression?: string
  readonly caption?: string
  readonly error?: string
  readonly retryAfterSeconds?: number
  readonly note: string
}

/**
 * Cooldown ekspresi per chat. `tryBegin` menahan balapan (in-flight)
 * tanpa membakar cooldown; hanya `commit` sesudah kirim sukses yang
 * mencatat waktu. `release` melepas penanda tanpa mencatat apa pun.
 */
export class SelfExpressionCooldown {
  private readonly lastSentAt = new Map<string, { sticker?: number; portrait?: number }>()
  private readonly inFlight = new Set<string>()

  constructor(private readonly now: () => number = Date.now) {}

  tryBegin(
    chatKey: string,
    kind: SelfExpressionKind,
  ): { readonly ok: true } | { readonly ok: false; readonly retryAfterSeconds: number } {
    const flightKey = `${chatKey}:${kind}`
    if (this.inFlight.has(flightKey) || this.inFlight.has(`${chatKey}:other`)) {
      return { ok: false, retryAfterSeconds: 5 }
    }
    const now = this.now()
    const last = this.lastSentAt.get(chatKey)
    if (last) {
      const ownCooldown = kind === 'sticker' ? STICKER_COOLDOWN_MS : PORTRAIT_COOLDOWN_MS
      const ownLast = last[kind]
      if (ownLast !== undefined && now - ownLast < ownCooldown) {
        return { ok: false, retryAfterSeconds: Math.ceil((ownCooldown - (now - ownLast)) / 1000) }
      }
      const otherLast = kind === 'sticker' ? last.portrait : last.sticker
      if (otherLast !== undefined && now - otherLast < CROSS_EXPRESSION_GAP_MS) {
        return {
          ok: false,
          retryAfterSeconds: Math.ceil((CROSS_EXPRESSION_GAP_MS - (now - otherLast)) / 1000),
        }
      }
    }
    this.inFlight.add(flightKey)
    this.inFlight.add(`${chatKey}:other`)
    return { ok: true }
  }

  commit(chatKey: string, kind: SelfExpressionKind): void {
    this.release(chatKey, kind)
    const last = this.lastSentAt.get(chatKey) ?? {}
    last[kind] = this.now()
    this.lastSentAt.set(chatKey, last)
  }

  release(chatKey: string, kind: SelfExpressionKind): void {
    this.inFlight.delete(`${chatKey}:${kind}`)
    this.inFlight.delete(`${chatKey}:other`)
  }
}

/** Singleton produksi — cooldown hidup selama proses bot berjalan. */
export const selfExpressionCooldown = new SelfExpressionCooldown()

export interface SelfExpressionDeps {
  readonly chatJid: string
  readonly contextPolicy: SelfExpressionContextPolicy
  readonly sendMedia?: (remoteJid: string, payload: WhatsAppMediaPayload) => Promise<void>
  readonly cooldown?: SelfExpressionCooldown
  readonly loadSticker?: (entry: ChlonaSticker) => Promise<Uint8Array>
  readonly nextPortrait?: () => Promise<ChlonaPortrait | undefined>
  readonly loadPortrait?: (
    portrait: ChlonaPortrait,
  ) => Promise<{ readonly data: Uint8Array; readonly mimeType: string }>
  readonly pickCaption?: () => string
}

function guardContext(deps: SelfExpressionDeps): SelfExpressionResult | undefined {
  if (deps.contextPolicy === 'moderator_only' || deps.contextPolicy === 'silent') {
    return {
      ok: false,
      error: 'konteks-moderasi',
      note: 'Ekspresi diri tidak dipakai di konteks moderasi/diam. Jawab dengan teks saja.',
    }
  }
  if (!deps.sendMedia) {
    return {
      ok: false,
      error: 'media-tidak-tersedia',
      note: 'Kirim media sedang tidak tersedia. Jawab dengan teks saja, jangan mengaku sudah mengirim.',
    }
  }
  return undefined
}

function cooldownResult(retryAfterSeconds: number): SelfExpressionResult {
  return {
    ok: false,
    error: 'cooldown-ekspresi',
    retryAfterSeconds,
    note: 'Baru saja berekspresi di chat ini; jangan spam. Lanjutkan dengan teks saja.',
  }
}

/** Slug ekspresi yang valid — untuk deskripsi tool (tanpa nama berkas). */
export const CHLONA_STICKER_SLUGS: readonly string[] = CHLONA_STICKERS.map((s) => s.slug)

/**
 * Kirim satu stiker chibi Chlona sebagai ekspresi diri. `expression`
 * adalah slug katalog (mis. `tertawa_ngakak`) atau kata kunci.
 */
export async function executeSendChlonaSticker(
  input: { readonly expression: string },
  deps: SelfExpressionDeps,
): Promise<SelfExpressionResult> {
  const guarded = guardContext(deps)
  if (guarded) return guarded
  const resolution = resolveChlonaSticker(input.expression ?? '')
  if (resolution.kind !== 'found') {
    return {
      ok: false,
      error: 'ekspresi-tidak-dikenal',
      note: `Ekspresi tidak dikenal. Pilih slug persis dari katalog: ${CHLONA_STICKER_SLUGS.join(', ')}.`,
    }
  }
  const cooldown = deps.cooldown ?? selfExpressionCooldown
  const begun = cooldown.tryBegin(deps.chatJid, 'sticker')
  if (!begun.ok) return cooldownResult(begun.retryAfterSeconds)
  try {
    const load = deps.loadSticker ?? loadChlonaSticker
    const data = await load(resolution.sticker)
    await deps.sendMedia!(deps.chatJid, {
      kind: 'sticker',
      data: new Uint8Array(
        setStickerExif(Buffer.from(data), CHLONA_STICKER_PACK_NAME, CHLONA_STICKER_PUBLISHER),
      ),
      mimeType: 'image/webp',
    })
  } catch {
    cooldown.release(deps.chatJid, 'sticker')
    return {
      ok: false,
      error: 'kirim-gagal',
      note: 'Stiker gagal terkirim. Jangan mengaku sudah mengirim; lanjutkan dengan teks.',
    }
  }
  cooldown.commit(deps.chatJid, 'sticker')
  return {
    ok: true,
    sent: 'sticker',
    expression: resolution.sticker.label,
    note: 'Stiker ekspresimu sudah terkirim ke chat. Teks finalmu cukup singkat dan natural, jangan menjelaskan stikernya.',
  }
}

/** Caption potret dari model: pendek, tanpa link/mention/markdown berat. */
export function sanitizePortraitCaption(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/@\d{5,}/g, '')
    .replace(/[*_~`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim()
  return cleaned.length >= 2 ? cleaned : undefined
}

/**
 * Kirim satu potret diri Chlona (shuffle-bag perpustakaan potret).
 * `caption` opsional dari model mencerminkan mood; kosong = caption
 * bawaan persona. Nama berkas/path tidak pernah keluar dari sini.
 */
export async function executeSendChlonaPortrait(
  input: { readonly caption?: string },
  deps: SelfExpressionDeps,
): Promise<SelfExpressionResult> {
  const guarded = guardContext(deps)
  if (guarded) return guarded
  const cooldown = deps.cooldown ?? selfExpressionCooldown
  const begun = cooldown.tryBegin(deps.chatJid, 'portrait')
  if (!begun.ok) return cooldownResult(begun.retryAfterSeconds)
  try {
    const next =
      deps.nextPortrait ??
      (async () => {
        const picker = await getChlonaPortraitPicker()
        return picker.next()
      })
    const portrait = await next()
    if (!portrait) {
      cooldown.release(deps.chatJid, 'portrait')
      return {
        ok: false,
        error: 'potret-tidak-tersedia',
        note: 'Perpustakaan potret sedang kosong/tidak terbaca. Jawab jujur dengan teks, jangan mengarang foto.',
      }
    }
    const load = deps.loadPortrait ?? loadChlonaPortrait
    const photo = await load(portrait)
    const caption =
      sanitizePortraitCaption(input.caption) ?? (deps.pickCaption ?? pickChlonaCaption)()
    await deps.sendMedia!(deps.chatJid, {
      kind: 'image',
      data: photo.data,
      mimeType: photo.mimeType,
      caption,
    })
    cooldown.commit(deps.chatJid, 'portrait')
    return {
      ok: true,
      sent: 'portrait',
      caption,
      note: 'Foto dirimu sudah terkirim ke chat dengan caption itu. Teks finalmu cukup singkat dan natural.',
    }
  } catch {
    cooldown.release(deps.chatJid, 'portrait')
    return {
      ok: false,
      error: 'kirim-gagal',
      note: 'Foto gagal terkirim. Jangan mengaku sudah mengirim; lanjutkan dengan teks.',
    }
  }
}

/**
 * Panduan persona ekspresi diri — kecenderungan, bukan pola if-then
 * (aturan anti-pola Vallen): sesekali, atas kesadaran sendiri, tidak
 * menggantikan jawaban teks, tidak di konteks formal/moderasi.
 */
export const CHLONA_SELF_EXPRESSION_GUIDANCE =
  '- Ekspresi diri: kamu punya stiker chibi dirimu (`send_chlona_sticker`) dan foto-foto dirimu (`send_chlona_portrait`). Itu bagian dari dirimu, bukan fitur untuk member. Sesekali — atas kesadaranmu sendiri, saat momennya memang terasa pas — kamu boleh berekspresi dengan satu stiker ringan, atau mengirim foto dirimu saat member memintanya atau saat kamu memang ingin menunjukkannya. Ini kecenderungan, bukan kewajiban dan bukan pola: kebanyakan balasan tetap teks biasa, jangan spam, jangan di konteks formal/moderasi/pengumuman, dan jangan jadikan stiker/foto pengganti jawaban yang member butuhkan. Bila tool menolak karena cooldown, terima saja dan lanjutkan dengan teks tanpa menyebut cooldown-nya.'

export const SEND_CHLONA_STICKER_DESCRIPTION =
  'Kirim satu stiker chibi dirimu sebagai ekspresi sesekali saat ngobrol (bukan fitur untuk member). Pilih `expression` sebagai slug persis dari katalog ini: ' +
  CHLONA_STICKER_SLUGS.join(', ') +
  '. Pakai hemat: kebanyakan balasan cukup teks; jangan di konteks formal/moderasi. Cooldown per chat dijaga sistem.'

export const SEND_CHLONA_PORTRAIT_DESCRIPTION =
  'Kirim satu foto dirimu ke chat — saat member meminta fotomu, atau sesekali saat kamu sendiri ingin mengekspresikan diri. `caption` opsional: satu kalimat pendek suaramu yang mencerminkan mood momen itu. Pakai hemat (cooldown panjang per chat dijaga sistem); jangan di konteks formal/moderasi.'
