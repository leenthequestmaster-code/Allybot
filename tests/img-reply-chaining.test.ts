/**
 * Regresi reply-chaining edit gambar (insiden 2026-12-11 19:25 WIB):
 * collectImageBuffers mengambil downloadMedia lepas dari instance class
 * WhatsAppConnection, jadi this undefined dan SETIAP edit direct/quoted
 * melempar TypeError sebelum generation. Fake lama tidak membaca this,
 * jadi bug lolos tes. Fake di sini class dengan method bergantung this,
 * persis produksi.
 */
import assert from 'node:assert/strict'
import { describe, test, vi, beforeEach, expect } from 'vitest'
import pino from 'pino'
import {
  collectImageBuffers,
  createAiPlugin,
  hasFreshStagedImage,
  imgFailureUserMessage,
  safeErrorFrames,
} from '../src/framework/plugins/ai.js'
import { CommandRegistry } from '../src/framework/command-registry.js'
import { EventBus } from '../src/framework/event-bus.js'
import { ServiceRegistry } from '../src/framework/service-registry.js'

const { mockGenerateImage } = vi.hoisted(() => ({ mockGenerateImage: vi.fn() }))

vi.mock('../src/services/image-generation-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/image-generation-service.js')>()
  return { ...actual, generateImageWithAi: mockGenerateImage }
})

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 3)])

class FakeWhatsAppConnection {
  sent: Array<{ remoteJid: string; text: string }> = []
  media: Array<{ remoteJid: string; payload: { caption?: string } }> = []
  reactions: unknown[] = []
  downloads: Array<{ id: string; source: string }> = []
  isConnected = true
  userJid = 'bot@s.whatsapp.net'
  private socket = { connected: true }
  onMessage() { return () => {} }
  onGroupParticipantUpdate() { return () => {} }
  onConnectionState() { return () => {} }
  async sendText(remoteJid: string, text: string) { this.sent.push({ remoteJid, text }) }
  async sendMedia(remoteJid: string, payload: { caption?: string }) { this.media.push({ remoteJid, payload }) }
  async sendMediaAlbum(remoteJid: string, payload: unknown) { this.media.push({ remoteJid, payload: payload as { caption?: string } }) }
  async sendReaction(remoteJid: string, key: unknown, emoji: string) { this.reactions.push({ remoteJid, key, emoji }) }
  async downloadMedia(message: { id: string }, source: string) {
    // Bergantung this seperti produksi (this.socket/this.storage).
    if (!this.socket.connected) throw new Error('not connected')
    this.downloads.push({ id: message.id, source })
    return { data: PNG, mimeType: 'image/png', kind: 'image' }
  }
}

function message(id: string, text: string, options: Record<string, unknown> = {}) {
  return {
    id,
    remoteJid: '1203630123@g.us',
    text,
    timestamp: Date.now(),
    fromMe: false,
    senderJid: '628111@s.whatsapp.net',
    ...options,
  }
}

function makeHarness() {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const whatsapp = new FakeWhatsAppConnection()
  const registry = new CommandRegistry(config, logger, whatsapp as never, services, events)
  services.register({ name: 'allyssea-agent', isReady: true, isDailyUsageLimitReached: () => false })
  const plugin = createAiPlugin({ whatsapp: whatsapp as never })
  plugin.load?.({ logger, config, events, commands: registry, services })
  return { whatsapp, registry, events }
}

const fakeResult = {
  buffer: PNG,
  mimeType: 'image/png',
  source: 'gemini-image-nano-banana-3' as const,
  images: [{ buffer: PNG, mimeType: 'image/png' }],
}

describe('reply-chaining edit gambar', () => {
  beforeEach(() => {
    mockGenerateImage.mockReset()
    mockGenerateImage.mockResolvedValue(fakeResult)
  })

  test('reply gambar + !img: gambar quoted diunduh dan diteruskan sebagai referensi', async () => {
    const { whatsapp, registry } = makeHarness()
    await registry.dispatch(message('cmd-1', '!img ubah warna teko menjadi biru', {
      quotedMedia: { kind: 'image', mimeType: 'image/jpeg' },
      quotedMessageId: 'img-bot-1',
    }))
    expect(whatsapp.downloads).toEqual([{ id: 'cmd-1', source: 'quoted' }])
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    const [prompt, options] = mockGenerateImage.mock.calls[0]
    assert.match(prompt, /ubah warna teko menjadi biru/)
    assert.equal(options.imageBuffers.length, 1)
    assert.ok(options.imageBuffers[0].equals(PNG))
    assert.equal(whatsapp.media.length, 1)
  })

  test('gambar direct + caption !img: referensi direct diteruskan', async () => {
    const { whatsapp, registry } = makeHarness()
    await registry.dispatch(message('cmd-2', '!img tambahkan topi', {
      media: { kind: 'image', mimeType: 'image/png' },
    }))
    expect(whatsapp.downloads).toEqual([{ id: 'cmd-2', source: 'direct' }])
    assert.equal(mockGenerateImage.mock.calls[0][1].imageBuffers.length, 1)
    assert.equal(whatsapp.media.length, 1)
  })

  test('collectImageBuffers tidak melempar TypeError this-undefined', async () => {
    const whatsapp = new FakeWhatsAppConnection()
    const buffers = await collectImageBuffers({
      whatsapp,
      message: message('cmd-3', '!img edit', { quotedMedia: { kind: 'image' }, quotedMessageId: 'q1' }),
    } as never)
    assert.equal(buffers.length, 1)
  })

  test('staged kedaluwarsa tidak memaksa jalur i2i', () => {
    assert.equal(hasFreshStagedImage('tidak-ada::aktor'), false)
  })

  test('kegagalan refusal: pesan user jujur, bukan generik', async () => {
    const failure = Object.assign(new Error('provider'), { imageErrorKind: 'refusal' })
    mockGenerateImage.mockRejectedValue(failure)
    const { whatsapp, registry } = makeHarness()
    await registry.dispatch(message('cmd-4', '!img ubah jadi biru', {
      quotedMedia: { kind: 'image', mimeType: 'image/jpeg' },
      quotedMessageId: 'img-bot-2',
    }))
    assert.match(whatsapp.sent.at(-1)!.text, /belum bisa diedit/)
  })

  test('klasifikasi pesan gagal per kelas', () => {
    const withKind = (kind: string) => Object.assign(new Error('x'), { imageErrorKind: kind })
    assert.match(imgFailureUserMessage(new Error('NO_IMAGE'), 'i2i'), /tidak bisa dibaca/)
    assert.match(imgFailureUserMessage(withKind('invalid-reference'), 'i2i'), /tidak bisa dibaca/)
    assert.match(imgFailureUserMessage(withKind('limit'), 't2i'), /Jatah/)
    assert.match(imgFailureUserMessage(withKind('auth'), 'i2i'), /Layanan gambar sedang tidak tersedia/)
    assert.match(imgFailureUserMessage(withKind('timeout'), 't2i'), /lambat atau terputus/)
    assert.match(imgFailureUserMessage(new Error('lain'), 'i2i'), /Gagal memproses gambar/)
  })

  test('safeErrorFrames: hanya fungsi + basename, tanpa path/pesan/JID', () => {
    const err = new TypeError('rahasia 628111@s.whatsapp.net /opt/Allybot/data/cookies.json')
    const frames = safeErrorFrames(err)
    assert.ok(frames.length > 0)
    for (const frame of frames) {
      assert.doesNotMatch(frame, /628111|cookies|\/opt|rahasia/)
      assert.match(frame, /^[A-Za-z0-9_$.<>[\] ]+ [A-Za-z0-9_.-]+:\d+:\d+$|^[A-Za-z0-9_.-]+:\d+:\d+$/)
    }
    assert.deepEqual(safeErrorFrames('bukan error'), [])
  })
})
