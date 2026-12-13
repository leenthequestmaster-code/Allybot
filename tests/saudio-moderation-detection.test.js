import assert from 'node:assert/strict'
import test from 'node:test'
import { mediaDescriptorFromContent, extractModerationText } from '../dist/whatsapp.js'

const saudio = {
  audioStickerMessage: {
    message: {
      stickerMessage: {
        mimetype: 'image/webp',
        fileLength: 12345,
        isAnimated: true,
        audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 3, ptt: true },
      },
    },
  },
}

test('saudio terdeteksi sebagai stiker oleh descriptor media', () => {
  const d = mediaDescriptorFromContent(saudio)
  assert.equal(d?.kind, 'sticker')
  assert.equal(d?.mimeType, 'image/webp')
})

test('saudio terbungkus ephemeral tetap terdeteksi', () => {
  const d = mediaDescriptorFromContent({ ephemeralMessage: { message: saudio } })
  assert.equal(d?.kind, 'sticker')
})

test('saudio quoted terdeteksi sebagai stiker quoted', () => {
  const d = mediaDescriptorFromContent(saudio, true)
  assert.equal(d?.kind, 'sticker')
  assert.equal(d?.quoted, true)
})

test('stiker biasa tidak berubah', () => {
  const d = mediaDescriptorFromContent({ stickerMessage: { mimetype: 'image/webp' } })
  assert.equal(d?.kind, 'sticker')
})

test('audio biasa tetap audio', () => {
  const d = mediaDescriptorFromContent({ audioMessage: { mimetype: 'audio/ogg', ptt: true, seconds: 5 } })
  assert.equal(d?.kind, 'audio')
  assert.equal(d?.ptt, true)
})
