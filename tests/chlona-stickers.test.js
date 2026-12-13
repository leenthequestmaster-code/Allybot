import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { utilityPlugin } from '../dist/framework/plugins/utility.js'
import {
  CHLONA_STICKERS,
  CHLONA_STICKER_DIR,
  formatChlonaStickerList,
  loadChlonaSticker,
  pickRandomChlonaSticker,
  resolveChlonaSticker,
} from '../dist/services/chlona-sticker-service.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

class FakeCore {
  isConnected = true
  userJid = 'bot@s.whatsapp.net'
  sent = []
  packs = []
  messages = new Set()
  groupParticipantListeners = new Set()
  connections = new Set()

  onMessage(listener) { this.messages.add(listener); return () => this.messages.delete(listener) }
  onGroupParticipantUpdate(listener) { this.groupParticipantListeners.add(listener); return () => this.groupParticipantListeners.delete(listener) }
  onConnectionState(listener) { this.connections.add(listener); return () => this.connections.delete(listener) }
  async sendText(remoteJid, text, options) { this.sent.push({ remoteJid, text, options }) }
  async sendMedia(remoteJid, payload) { this.sent.push({ remoteJid, media: payload }) }
  async sendStickerPack(remoteJid, payload) { this.packs.push({ remoteJid, payload }) }
  async start() {}
  async close() {}
  async emitMessage(message) {
    await Promise.all([...this.messages].map((listener) => listener(message)))
  }
}

let senderSequence = 0
function nextSender() {
  senderSequence += 1
  return `62817${String(10000000 + senderSequence).slice(1)}@s.whatsapp.net`
}

async function createHarness() {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  app.registerPlugin(utilityPlugin)
  await app.start()
  const send = (text) => {
    const before = core.sent.length
    const beforePacks = core.packs.length
    return core.emitMessage({
      id: `stikerchlona-${senderSequence}`,
      senderJid: nextSender(),
      remoteJid: '120363200000000301@g.us',
      text,
      mentionedJids: [],
      timestamp: Date.now(),
      fromMe: false,
    }).then(() => ({
      replies: core.sent.slice(before),
      packs: core.packs.slice(beforePacks),
    }))
  }
  return { core, app, send }
}

test('katalog stiker Chlona: 30 ekspresi unik berurutan 1-30', () => {
  assert.equal(CHLONA_STICKERS.length, 30)
  assert.deepEqual(
    CHLONA_STICKERS.map((entry) => entry.id),
    Array.from({ length: 30 }, (_, index) => index + 1),
  )
  assert.equal(new Set(CHLONA_STICKERS.map((entry) => entry.slug)).size, 30)
  assert.equal(new Set(CHLONA_STICKERS.map((entry) => entry.fileName)).size, 30)
  for (const entry of CHLONA_STICKERS) {
    assert.equal(entry.fileName, `${String(entry.id).padStart(2, '0')}_${entry.slug}.webp`)
    assert.ok(entry.label.length > 0)
  }
})

test('aset stiker ada: WebP 512x512 ber-alpha, tiap berkas <100KB, total <5MB', async () => {
  let total = 0
  for (const entry of CHLONA_STICKERS) {
    const filePath = join(CHLONA_STICKER_DIR, entry.fileName)
    const info = await stat(filePath)
    total += info.size
    assert.ok(info.size > 10_000, `${entry.fileName} terlalu kecil: ${info.size}`)
    assert.ok(info.size < 100_000, `${entry.fileName} terlalu besar: ${info.size}`)
    const data = await readFile(filePath)
    assert.equal(data.subarray(0, 4).toString(), 'RIFF', entry.fileName)
    assert.equal(data.subarray(8, 12).toString(), 'WEBP', entry.fileName)
    assert.equal(data.subarray(12, 16).toString(), 'VP8X', entry.fileName)
    assert.equal(data[20] & 0x10, 0x10, `${entry.fileName} tanpa flag alpha`)
    const width = 1 + data.readUIntLE(24, 3)
    const height = 1 + data.readUIntLE(27, 3)
    assert.equal(width, 512, entry.fileName)
    assert.equal(height, 512, entry.fileName)
    const loaded = await loadChlonaSticker(entry)
    assert.equal(loaded.length, info.size)
  }
  assert.ok(total < 5 * 1024 * 1024, `total aset ${total} byte`)
})

test('resolusi stiker: nomor, slug, kata kunci, potongan, ambigu, tidak ketemu', () => {
  assert.equal(resolveChlonaSticker('8').sticker?.slug, 'tangan_hati')
  assert.equal(resolveChlonaSticker('08').sticker?.id, 8)
  assert.equal(resolveChlonaSticker('tangan_hati').sticker?.id, 8)
  assert.equal(resolveChlonaSticker('Tangan Hati').sticker?.id, 8)
  assert.equal(resolveChlonaSticker('kopi').sticker?.slug, 'minum_kopi')
  assert.equal(resolveChlonaSticker('ngakak').sticker?.id, 10)
  assert.equal(resolveChlonaSticker('kacamata hitam').sticker?.id, 21)
  assert.equal(resolveChlonaSticker('31').kind, 'not-found')
  assert.equal(resolveChlonaSticker('naga terbang').kind, 'not-found')
  const ambiguous = resolveChlonaSticker('wink')
  assert.equal(ambiguous.kind, 'ambiguous')
  assert.deepEqual(ambiguous.candidates.map((entry) => entry.id), [2, 30])
  assert.equal(pickRandomChlonaSticker(() => 0).id, 1)
  assert.equal(pickRandomChlonaSticker(() => 0.999).id, 30)
  const list = formatChlonaStickerList('!')
  assert.match(list, /01\. Bersemangat mata berbinar/)
  assert.match(list, /30\. Kirim ciuman wink/)
  assert.match(list, /!stikerchlona pack/)
})

test('command stikerchlona: nomor/nama/list/acak/alias/pack lewat mock kirim', async () => {
  const harness = await createHarness()
  try {
    assert.equal(harness.app.commands.get('stikerchlona')?.category, 'fun')
    assert.equal(harness.app.commands.get('stikerchibi')?.name, 'stikerchlona')

    const byNumber = await harness.send('!stikerchlona 8')
    assert.equal(byNumber.replies.length, 1)
    assert.equal(byNumber.replies[0].media.kind, 'sticker')
    assert.equal(byNumber.replies[0].media.mimeType, 'image/webp')
    assert.ok(byNumber.replies[0].media.data.length > 10_000)
    assert.ok(
      Buffer.from(byNumber.replies[0].media.data).includes(Buffer.from('Chlona Chibi')),
      'EXIF pack name harus tertanam',
    )

    const byName = await harness.send('!stikerchlona kopi')
    assert.equal(byName.replies[0].media.kind, 'sticker')
    assert.notDeepEqual(
      Buffer.from(byName.replies[0].media.data),
      Buffer.from(byNumber.replies[0].media.data),
    )

    const random = await harness.send('!stikerchibi')
    assert.equal(random.replies[0].media.kind, 'sticker')
    assert.equal(random.replies[0].media.mimeType, 'image/webp')

    const list = await harness.send('!stikerchlona list')
    assert.match(list.replies[0].text, /01\. Bersemangat mata berbinar/)
    assert.match(list.replies[0].text, /30\. Kirim ciuman wink/)

    const ambiguous = await harness.send('!stikerchlona wink')
    assert.match(ambiguous.replies[0].text, /Menyapa wink/)
    assert.match(ambiguous.replies[0].text, /Kirim ciuman wink/)

    const missing = await harness.send('!stikerchlona naga')
    assert.match(missing.replies[0].text, /list/)

    const pack = await harness.send('!stikerchlona pack')
    assert.equal(pack.packs.length, 1)
    assert.equal(pack.packs[0].payload.packName, 'Chlona Chibi')
    assert.equal(pack.packs[0].payload.stickerBuffers.length, 30)
    for (const buffer of pack.packs[0].payload.stickerBuffers) {
      assert.equal(buffer.subarray(0, 4).toString(), 'RIFF')
      assert.ok(buffer.length < 110_000)
    }
  } finally {
    await harness.app.stop()
  }
})
