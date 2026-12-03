import { createHash, randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import {
  MEDIA_HKDF_KEY_MAPPING,
  MEDIA_PATH_MAP,
  encryptedStream,
  proto,
} from '@whiskeysockets/baileys'
import sharp from 'sharp'
import { buildZipArchive } from './spack-session.js'

export interface NativeStickerPackInput {
  readonly packName: string
  readonly publisher: string
  readonly description?: string
  readonly caption?: string
  readonly stickerBuffers: readonly Buffer[]
  readonly stickerAnimatedFlags?: readonly boolean[]
}

function ensureStickerPackMediaMappings(): void {
  const hkdfMap = MEDIA_HKDF_KEY_MAPPING as Record<string, string>
  const pathMap = MEDIA_PATH_MAP as Record<string, string>
  if (!hkdfMap['sticker-pack']) {
    hkdfMap['sticker-pack'] = 'Sticker Pack'
  }
  if (!hkdfMap['thumbnail-sticker-pack']) {
    hkdfMap['thumbnail-sticker-pack'] = 'Sticker Pack Thumbnail'
  }
  if (!pathMap['sticker-pack']) {
    pathMap['sticker-pack'] = '/mms/sticker-pack'
  }
  if (!pathMap['thumbnail-sticker-pack']) {
    pathMap['thumbnail-sticker-pack'] = '/mms/thumbnail-sticker-pack'
  }
}

async function consumeStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

export async function buildAndUploadNativeStickerPack(
  input: NativeStickerPackInput,
  uploadFn: (filePath: string, opts: { fileEncSha256B64: string; mediaType: string; timeoutMs?: number }) => Promise<{ directPath?: string; mediaUrl?: string }>,
): Promise<proto.Message.IStickerPackMessage> {
  ensureStickerPackMediaMappings()

  if (input.stickerBuffers.length === 0) {
    throw new Error('Minimal 1 stiker diperlukan untuk membuat sticker pack')
  }

  const trayIconBuffer = await sharp(input.stickerBuffers[0]!)
    .resize(96, 96, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer()

  const thumbnailJpegBuffer = await sharp(input.stickerBuffers[0]!)
    .resize(256, 256, {
      fit: 'contain',
      background: { r: 255, g: 255, b: 255, alpha: 0 },
    })
    .png()
    .toBuffer()

  const trayIconFileName = 'tray_icon.png'
  const stickerMetaList: proto.Message.StickerPackMessage.ISticker[] = []
  const zipEntries: Array<{ name: string; data: Buffer }> = [
    { name: trayIconFileName, data: trayIconBuffer },
  ]

  for (let i = 0; i < input.stickerBuffers.length; i++) {
    const buf = input.stickerBuffers[i]!
    const fileName = `${String(i).padStart(2, '0')}.webp`
    zipEntries.push({ name: fileName, data: buf })
    stickerMetaList.push({
      fileName,
      isAnimated: Boolean(input.stickerAnimatedFlags?.[i]),
      emojis: ['🙂'],
      accessibilityLabel: `${input.packName} #${i + 1}`,
      isLottie: false,
      mimetype: 'image/webp',
    })
  }

  const packZipBuffer = buildZipArchive(zipEntries)
  const imageDataHash = createHash('sha256').update(packZipBuffer).digest('base64')
  const packId = `allybot.${randomUUID().slice(0, 12)}`
  const nowSec = Math.floor(Date.now() / 1000)

  const [packStreamRes, thumbStreamRes] = await Promise.all([
    encryptedStream(packZipBuffer, 'sticker-pack' as never),
    encryptedStream(thumbnailJpegBuffer, 'thumbnail-sticker-pack' as never),
  ])

  try {
    const packEncPath = packStreamRes.encFilePath
    const thumbEncPath = thumbStreamRes.encFilePath

    const [packUpload, thumbUpload] = await Promise.all([
      uploadFn(packEncPath, {
        fileEncSha256B64: packStreamRes.fileEncSha256.toString('base64'),
        mediaType: 'sticker-pack',
      }),
      uploadFn(thumbEncPath, {
        fileEncSha256B64: thumbStreamRes.fileEncSha256.toString('base64'),
        mediaType: 'thumbnail-sticker-pack',
      }),
    ])

    if (!packUpload.directPath) {
      throw new Error('Upload sticker pack gagal mendapatkan directPath')
    }

    return {
      stickerPackId: packId,
      name: input.packName.slice(0, 128),
      publisher: input.publisher.slice(0, 128),
      stickers: stickerMetaList,
      fileLength: packStreamRes.fileLength,
      fileSha256: packStreamRes.fileSha256,
      fileEncSha256: packStreamRes.fileEncSha256,
      mediaKey: packStreamRes.mediaKey,
      directPath: packUpload.directPath,
      mediaKeyTimestamp: nowSec,
      caption: input.caption ?? `📦 *${input.packName}* (${input.stickerBuffers.length} stiker)`,
      packDescription: input.description ?? `Dibuat oleh ${input.publisher} via Allybot`,
      trayIconFileName,
      thumbnailDirectPath: thumbUpload.directPath ?? packUpload.directPath,
      thumbnailSha256: thumbStreamRes.fileSha256,
      thumbnailEncSha256: thumbStreamRes.fileEncSha256,
      thumbnailHeight: 256,
      thumbnailWidth: 256,
      imageDataHash,
      stickerPackSize: packZipBuffer.length,
      stickerPackOrigin: proto.Message.StickerPackMessage.StickerPackOrigin.USER_CREATED,
    }
  } finally {
    await unlink(packStreamRes.encFilePath).catch(() => {})
    await unlink(thumbStreamRes.encFilePath).catch(() => {})
    if (packStreamRes.originalFilePath) await unlink(packStreamRes.originalFilePath).catch(() => {})
    if (thumbStreamRes.originalFilePath) await unlink(thumbStreamRes.originalFilePath).catch(() => {})
  }
}
