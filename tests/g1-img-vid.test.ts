/**
 * G1 gate (P1) untuk !img + !vid.
 *
 * - Cap harian tercapai → perintah ditolak dengan DAILY_USAGE_LIMIT_MESSAGE
 *   dan provider TIDAK dipanggil (tanpa unduh, tanpa antrean, tanpa reservasi).
 * - Cap belum tercapai → provider dipanggil seperti biasa, hasil dikirim.
 * - Fallback provider !img (Flow → 9Router) tidak disentuh gate ini dan
 *   sudah tercakup tests/image-gen.test.js butir 6.
 */
import assert from 'node:assert/strict'
import { describe, test, vi, beforeEach, expect } from 'vitest'
import pino from 'pino'
import { DAILY_USAGE_LIMIT_MESSAGE } from '../src/services/rate-limit-gate.js'
import { VideoService, MockVideoProvider } from '../src/services/video-service.js'
import { createVideoPlugin } from '../src/framework/plugins/video.js'
import { createAiPlugin } from '../src/framework/plugins/ai.js'
import { CommandRegistry } from '../src/framework/command-registry.js'
import { EventBus } from '../src/framework/event-bus.js'
import { ServiceRegistry } from '../src/framework/service-registry.js'

const { mockGenerateImage } = vi.hoisted(() => ({
  mockGenerateImage: vi.fn(),
}))

vi.mock('../src/services/image-generation-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/image-generation-service.js')>()
  return { ...actual, generateImageWithAi: mockGenerateImage }
})

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

function fakeWhatsapp() {
  const sent: Array<{ remoteJid: string; text: string }> = []
  const media: Array<{ remoteJid: string; payload: unknown }> = []
  const reactions: unknown[] = []
  return {
    sent,
    media,
    reactions,
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage() {
      return () => {}
    },
    onGroupParticipantUpdate() {
      return () => {}
    },
    onConnectionState() {
      return () => {}
    },
    async sendText(remoteJid: string, text: string) {
      sent.push({ remoteJid, text })
    },
    async sendMedia(remoteJid: string, payload: unknown) {
      media.push({ remoteJid, payload })
    },
    async sendMediaAlbum(remoteJid: string, payload: unknown) {
      media.push({ remoteJid, payload })
    },
    async sendReaction(remoteJid: string, key: unknown, emoji: string) {
      reactions.push({ remoteJid, key, emoji })
    },
    async downloadMedia() {
      return {
        data: Buffer.from('fake-image-bytes-png'),
        mimeType: 'image/png',
        fileName: 'input.png',
        kind: 'image',
      }
    },
  }
}

function message(id: string, remoteJid: string, text: string, options: Record<string, unknown> = {}) {
  return {
    id,
    remoteJid,
    text,
    timestamp: Date.now(),
    fromMe: false,
    senderJid: (options.senderJid as string | undefined) ?? remoteJid,
    ...options,
  }
}

function makeAgentService(capReached: boolean) {
  return {
    name: 'allyssea-agent',
    isReady: true,
    isDailyUsageLimitReached: () => capReached,
  }
}

function makeAiHarness(capReached: boolean) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const whatsapp = fakeWhatsapp()
  const registry = new CommandRegistry(config, logger, whatsapp, services, events)
  const agentService = makeAgentService(capReached)
  services.register(agentService)
  const plugin = createAiPlugin({ whatsapp })
  plugin.load?.({ logger, config, events, commands: registry, services })
  return { whatsapp, registry }
}

function makeCountingProvider() {
  const provider = new MockVideoProvider()
  const counter = { calls: 0 }
  const originalGenerate = provider.generate.bind(provider)
  provider.generate = async (options) => {
    counter.calls += 1
    return originalGenerate(options)
  }
  return { provider, counter }
}

function makeVideoHarness(capReached: boolean) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const whatsapp = fakeWhatsapp()
  const registry = new CommandRegistry(config, logger, whatsapp, services, events)
  const { provider, counter } = makeCountingProvider()
  const videoService = new VideoService({
    provider,
    cooldownMs: 0,
    dailyLimit: 10,
    dailyUsageGate: { isDailyCapReached: () => capReached },
  })
  services.register(videoService)
  services.register(makeAgentService(capReached))
  const plugin = createVideoPlugin(whatsapp, { videoService })
  plugin.load?.({ logger, config, events, commands: registry, services })
  return { whatsapp, registry, videoService, counter }
}

const fakeImageResult = {
  buffer: Buffer.from('fake-png-bytes'),
  mimeType: 'image/png',
  source: 'flow-nano-banana' as const,
  images: [{ buffer: Buffer.from('fake-png-bytes'), mimeType: 'image/png' }],
}

describe('G1 gate !img', () => {
  beforeEach(() => {
    mockGenerateImage.mockReset()
    mockGenerateImage.mockResolvedValue(fakeImageResult)
  })

  test('1. teks-ke-gambar: cap tercapai → ditolak, provider tidak dipanggil', async () => {
    const { whatsapp, registry } = makeAiHarness(true)
    await registry.dispatch(message('m-1', '1203630123@g.us', '!img kucing kecil memakai topi jerami di pantai', { senderJid: '6281@s.whatsapp.net' }))
    assert.equal(whatsapp.sent.length, 1)
    assert.equal(whatsapp.sent[0].text, DAILY_USAGE_LIMIT_MESSAGE)
    expect(mockGenerateImage).not.toHaveBeenCalled()
    assert.equal(whatsapp.media.length, 0)
  })

  test('2. teks-ke-gambar: cap belum tercapai → provider dipanggil, gambar dikirim', async () => {
    const { whatsapp, registry } = makeAiHarness(false)
    await registry.dispatch(message('m-2', '1203630123@g.us', '!img kucing kecil memakai topi jerami di pantai', { senderJid: '6282@s.whatsapp.net' }))
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    assert.equal(whatsapp.media.length, 1)
    assert.equal(whatsapp.sent.some((s) => s.text === DAILY_USAGE_LIMIT_MESSAGE), false)
  })

  test('3. edit gambar: cap tercapai → ditolak sebelum unduh/generate', async () => {
    const { whatsapp, registry } = makeAiHarness(true)
    await registry.dispatch(
      message('m-3', '1203630123@g.us', '!img tambahkan topi jerami', {
        senderJid: '6283@s.whatsapp.net',
        media: { kind: 'image', mimeType: 'image/png' },
      }),
    )
    assert.equal(whatsapp.sent.length, 1)
    assert.equal(whatsapp.sent[0].text, DAILY_USAGE_LIMIT_MESSAGE)
    expect(mockGenerateImage).not.toHaveBeenCalled()
  })

  test('4. edit gambar: cap belum tercapai → provider dipanggil, gambar dikirim', async () => {
    const { whatsapp, registry } = makeAiHarness(false)
    await registry.dispatch(
      message('m-4', '1203630123@g.us', '!img tambahkan topi jerami', {
        senderJid: '6284@s.whatsapp.net',
        media: { kind: 'image', mimeType: 'image/png' },
      }),
    )
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    assert.equal(whatsapp.media.length, 1)
  })
})

describe('G1 gate !vid', () => {
  test('5. enqueue: cap tercapai → ditolak, provider tidak dipanggil, kuota utuh', async () => {
    const { provider, counter } = makeCountingProvider()
    const service = new VideoService({
      provider,
      cooldownMs: 0,
      dailyLimit: 10,
      dailyUsageGate: { isDailyCapReached: () => true },
    })
    await assert.rejects(
      service.enqueue('userA@s.whatsapp.net', { prompt: 'pemandangan pegunungan saat fajar' }),
      (err: unknown) => err instanceof Error && err.message === DAILY_USAGE_LIMIT_MESSAGE,
    )
    assert.equal(counter.calls, 0)
    assert.equal(service.checkQuota('userA@s.whatsapp.net').allowed, true)
    assert.equal(service.checkQuota('userA@s.whatsapp.net').remaining, 10)
  })

  test('6. enqueue: cap belum tercapai → job jalan, provider dipanggil', async () => {
    const { provider, counter } = makeCountingProvider()
    const service = new VideoService({
      provider,
      cooldownMs: 0,
      dailyLimit: 10,
      dailyUsageGate: { isDailyCapReached: () => false },
    })
    const result = await service.enqueue('userB@s.whatsapp.net', { prompt: 'pemandangan pegunungan saat fajar' })
    assert.equal(result.mimeType, 'video/mp4')
    assert.equal(counter.calls, 1)
  })

  test('7. dispatch teks-ke-video: cap tercapai → ditolak, provider tidak dipanggil', async () => {
    const harness = makeVideoHarness(true)
    await harness.registry.dispatch(
      message('m-7', '1203630123@g.us', '!vid pemandangan pegunungan saat fajar', { senderJid: '6287@s.whatsapp.net' }),
    )
    assert.equal(harness.whatsapp.sent.length, 1)
    assert.equal(harness.whatsapp.sent[0].text, DAILY_USAGE_LIMIT_MESSAGE)
    assert.equal(harness.counter.calls, 0)
    assert.equal(harness.whatsapp.media.length, 0)
  })

  test('8. dispatch teks-ke-video: cap belum tercapai → video dikirim', async () => {
    const harness = makeVideoHarness(false)
    await harness.registry.dispatch(
      message('m-8', '1203630123@g.us', '!vid pemandangan pegunungan saat fajar', { senderJid: '6288@s.whatsapp.net' }),
    )
    assert.equal(harness.counter.calls, 1)
    assert.equal(harness.whatsapp.media.length, 1)
    assert.equal(harness.whatsapp.sent.some((s) => s.text === DAILY_USAGE_LIMIT_MESSAGE), false)
  })

  test('9. dispatch gambar-ke-video: cap tercapai → ditolak, provider tidak dipanggil', async () => {
    const harness = makeVideoHarness(true)
    await harness.registry.dispatch(
      message('m-9', '1203630123@g.us', '!vid gerakkan perlahan', {
        senderJid: '6289@s.whatsapp.net',
        media: { kind: 'image', mimeType: 'image/png' },
      }),
    )
    assert.equal(harness.whatsapp.sent.length, 1)
    assert.equal(harness.whatsapp.sent[0].text, DAILY_USAGE_LIMIT_MESSAGE)
    assert.equal(harness.counter.calls, 0)
  })
})
