/**
 * Wiring bucket usage-limit di handler sungguhan (enforce):
 * - !img buat (t2i) dan edit (i2i) satu hitungan ai_image.
 * - !tts dan !vn satu bucket tts_vn.
 * Provider gambar + sintesis suara di-mock; tidak ada jaringan.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, describe, test, vi, expect } from 'vitest'
import pino from 'pino'
import { QuotaService } from '../src/services/quota-service.js'
import { createAiPlugin } from '../src/framework/plugins/ai.js'
import { CommandRegistry } from '../src/framework/command-registry.js'
import { EventBus } from '../src/framework/event-bus.js'
import { ServiceRegistry } from '../src/framework/service-registry.js'

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  synthesize: vi.fn(),
  directSpeech: vi.fn(),
}))

vi.mock('../src/services/image-generation-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/image-generation-service.js')>()
  return { ...actual, generateImageWithAi: mocks.generateImage }
})
vi.mock('../src/services/voice-service.js', () => ({
  synthesizeNaturalSpeech: mocks.synthesize,
}))
vi.mock('../src/services/speech-director.js', () => ({
  directSpeechScript: mocks.directSpeech,
  isSpeechDirectorEnabled: () => true,
}))

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }
const OWNER = '6281000000001@s.whatsapp.net'
const FREE = '6281000000003@s.whatsapp.net'
const GROUP = '1203630123@g.us'

let msgSeq = 0

function makeHarness() {
  const root = mkdtempSync(join(tmpdir(), 'allybot-usage-wiring-'))
  const quota = new QuotaService(join(root, 'quota.sqlite'), logger, {
    botOwnerJid: OWNER,
    mode: 'enforce',
  })
  quota.initialize()
  const sent: Array<{ remoteJid: string; text: string }> = []
  const media: Array<{ remoteJid: string; payload: unknown }> = []
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid: string, text: string) { sent.push({ remoteJid, text }) },
    async sendMedia(remoteJid: string, payload: unknown) { media.push({ remoteJid, payload }) },
    async sendMediaAlbum(remoteJid: string, payload: unknown) { media.push({ remoteJid, payload }) },
    async sendReaction() {},
    async downloadMedia() {
      return { data: Buffer.from('fake-image-bytes'), mimeType: 'image/png', fileName: 'in.png', kind: 'image' }
    },
  }
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  services.register(quota)
  const registry = new CommandRegistry(config, logger, whatsapp as never, services, events)
  createAiPlugin({
    whatsapp: whatsapp as never,
    transport: async () => ({ content: 'Jawaban AI tes' }),
    humanTypingDelayMs: 0,
  }).load?.({ logger, config, events, commands: registry, services } as never)

  const dispatch = (text: string, options: Record<string, unknown> = {}) =>
    registry.dispatch({
      id: `m-${++msgSeq}`,
      remoteJid: GROUP,
      senderJid: FREE,
      text,
      timestamp: Date.now(),
      fromMe: false,
      ...options,
    } as never)

  // Handler langsung (lewati cooldown registry) untuk command yang
  // sama berurutan.
  const invokeImg = async (argsText: string, options: Record<string, unknown> = {}) => {
    const cmd = (registry as unknown as { get(name: string): { handler(ctx: unknown): Promise<void> } }).get('img')
    const message = {
      id: `m-${++msgSeq}`,
      remoteJid: GROUP,
      senderJid: FREE,
      text: `!img ${argsText}`,
      timestamp: Date.now(),
      fromMe: false,
      ...options,
    }
    await cmd.handler({
      message,
      args: argsText.split(/\s+/).filter(Boolean),
      commandName: 'img',
      prefix: '!',
      config,
      logger,
      services,
      whatsapp,
      async reply(text: string) { sent.push({ remoteJid: GROUP, text }) },
      async react() {},
    })
  }

  const cleanup = () => {
    try { quota.shutdown() } catch {}
    rmSync(root, { recursive: true, force: true })
  }
  return { quota, sent, media, dispatch, invokeImg, cleanup }
}

function exhaust(quota: QuotaService, jid: string, key: string, count: number) {
  for (let i = 0; i < count; i++) {
    assert.equal(quota.reserveQuota(jid, key).ok, true)
    quota.commitQuota(jid, key)
  }
}

describe('bucket ai_image: buat + edit satu hitungan', () => {
  beforeEach(() => {
    mocks.generateImage.mockReset()
    mocks.generateImage.mockResolvedValue({
      buffer: Buffer.from('fake-png'),
      mimeType: 'image/png',
      source: 'flow-nano-banana',
      images: [{ buffer: Buffer.from('fake-png'), mimeType: 'image/png' }],
    })
  })

  test('t2i menghabiskan jatah, i2i berikutnya ditolak tanpa provider', async () => {
    const h = makeHarness()
    try {
      exhaust(h.quota, FREE, 'ai_image', 4)
      await h.invokeImg('kucing kecil memakai topi jerami')
      expect(mocks.generateImage).toHaveBeenCalledTimes(1)
      assert.equal(h.quota.checkQuota(FREE, 'ai_image').used, 5)

      await h.invokeImg('tambahkan topi jerami', { media: { kind: 'image', mimeType: 'image/png' } })
      expect(mocks.generateImage).toHaveBeenCalledTimes(1, 'edit ditolak sebelum provider')
      assert.match(h.sent.at(-1)?.text ?? '', /Jatah gambar AI kamu hari ini sudah habis \(5x\/hari\)/)

      await h.invokeImg('kucing lain memakai topi')
      expect(mocks.generateImage).toHaveBeenCalledTimes(1, 't2i juga ditolak, bucket sama')
    } finally {
      h.cleanup()
    }
  })

  test('provider gagal -> reservasi ai_image di-refund', async () => {
    const h = makeHarness()
    try {
      mocks.generateImage.mockRejectedValueOnce(new Error('provider down'))
      await h.invokeImg('kucing kecil memakai topi jerami')
      assert.equal(h.quota.checkQuota(FREE, 'ai_image').used, 0)
      assert.equal(h.quota.checkQuota(FREE, 'ai_image').remaining, 5)
    } finally {
      h.cleanup()
    }
  })
})

describe('bucket tts_vn: !tts + !vn satu hitungan', () => {
  beforeEach(() => {
    mocks.synthesize.mockReset()
    mocks.synthesize.mockResolvedValue({
      audioData: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/ogg; codecs=opus',
      waveform: undefined,
      durationSeconds: 1,
      provider: 'fish',
    })
    mocks.directSpeech.mockReset()
    mocks.directSpeech.mockImplementation(async (text: string) => text)
  })

  test('!tts memakai bucket yang sama dengan !vn', async () => {
    const h = makeHarness()
    try {
      exhaust(h.quota, FREE, 'tts_vn', 9)
      await h.dispatch('!tts halo selamat pagi')
      expect(mocks.synthesize).toHaveBeenCalledTimes(1)
      assert.equal(h.quota.checkQuota(FREE, 'tts_vn').used, 10)

      await h.dispatch('!vn ceritakan dongeng singkat')
      expect(mocks.synthesize).toHaveBeenCalledTimes(1, 'VN ditolak bucket habis, sintesis tidak jalan')
      assert.ok(
        h.sent.some((s) => /Jatah pesan suara kamu hari ini sudah habis \(10x\/hari\)/.test(s.text)),
        'pesan limit jujur terkirim',
      )
      assert.ok(
        h.sent.some((s) => s.text.includes('Jawaban AI tes')),
        'jawaban teks tetap terkirim sebagai fallback',
      )

      await h.dispatch('!tts halo lagi')
      expect(mocks.synthesize).toHaveBeenCalledTimes(1, '!tts juga ditolak, bucket sama')
    } finally {
      h.cleanup()
    }
  })

  test('sintesis gagal -> reservasi tts_vn di-refund', async () => {
    const h = makeHarness()
    try {
      mocks.synthesize.mockRejectedValueOnce(new Error('fish down'))
      await h.dispatch('!tts halo selamat pagi')
      assert.equal(h.quota.checkQuota(FREE, 'tts_vn').used, 0)
      assert.equal(h.quota.checkQuota(FREE, 'tts_vn').remaining, 10)
    } finally {
      h.cleanup()
    }
  })
})
