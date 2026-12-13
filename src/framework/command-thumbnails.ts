import { readFile } from 'node:fs/promises'
import {
  prepareWAMessageMedia,
  type proto,
  type WASocket,
} from '@whiskeysockets/baileys'
import type { WhatsAppPort } from './contracts.js'
import type { MsgBuilder } from './msg-builder.js'

/**
 * Thumbnail header untuk permukaan command bertombol (!donasi,
 * !arcade/!arcadelb + panduan game, !listdonatur). Pola sama dengan
 * thumbnail menu: aset JPEG statis di assets/ (disalin postbuild ke
 * dist/assets), dimuat sekali lalu di-cache; hasil upload media
 * (imageMessage) juga di-cache supaya tidak upload ulang tiap command.
 * Aset hilang/gagal dimuat -> undefined, pesan tetap terkirim tanpa
 * header gambar (fallback jujur, bukan gagal total).
 */
export type CommandThumbnailName = 'donasi' | 'arcade' | 'listdonatur'

const THUMBNAIL_FILES: Record<CommandThumbnailName, string> = {
  donasi: 'allybot-donasi-thumbnail.jpg',
  arcade: 'allybot-arcade-thumbnail.jpg',
  listdonatur: 'allybot-listdonatur-thumbnail.jpg',
}

const byteCache = new Map<CommandThumbnailName, Promise<Uint8Array | undefined>>()
const preparedCache = new Map<CommandThumbnailName, proto.Message.IImageMessage>()
let testOverrides: Partial<Record<CommandThumbnailName, Uint8Array | undefined>> | undefined

export async function loadCommandThumbnail(
  name: CommandThumbnailName,
): Promise<Uint8Array | undefined> {
  if (testOverrides && name in testOverrides) return testOverrides[name]
  let cached = byteCache.get(name)
  if (!cached) {
    cached = readFile(new URL(`../assets/${THUMBNAIL_FILES[name]}`, import.meta.url))
      .then((data) => new Uint8Array(data))
      .catch(() => undefined)
    byteCache.set(name, cached)
  }
  return cached
}

/**
 * Pasang header gambar thumbnail ke builder. Mengembalikan true bila
 * gambar terpasang. Bila aset tidak tersedia, builder tidak diubah dan
 * pesan tetap terkirim sebagai pesan interaktif bertombol biasa.
 */
export async function attachCommandThumbnail(
  builder: MsgBuilder,
  whatsapp: WhatsAppPort,
  name: CommandThumbnailName,
): Promise<boolean> {
  const bytes = await loadCommandThumbnail(name)
  if (!bytes || bytes.length === 0) return false

  const prepared = preparedCache.get(name)
  if (prepared) {
    builder.image(prepared)
    return true
  }

  const socket = whatsapp.socket as WASocket | undefined
  if (socket?.waUploadToServer) {
    try {
      const media = await prepareWAMessageMedia(
        { image: Buffer.from(bytes), mimetype: 'image/jpeg' },
        { upload: socket.waUploadToServer },
      )
      if (media.imageMessage) {
        preparedCache.set(name, media.imageMessage)
        builder.image(media.imageMessage)
        return true
      }
    } catch {
      // Upload gagal: jatuh ke buffer mentah; MsgBuilder mencoba upload
      // sekali lagi saat send dan mengirim tanpa media bila tetap gagal.
    }
  }

  builder.image(bytes, 'image/jpeg')
  return true
}

/** Reset cache thumbnail; override dipakai tes hermetik (aset hilang). */
export function resetCommandThumbnailsForTests(
  overrides?: Partial<Record<CommandThumbnailName, Uint8Array | undefined>>,
): void {
  byteCache.clear()
  preparedCache.clear()
  testOverrides = overrides
}
