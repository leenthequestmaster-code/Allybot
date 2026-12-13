import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pino from 'pino'
import { QuotaService } from '../dist/services/quota-service.js'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { createMediaPlugin } from '../dist/framework/plugins/media.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// yt2/tik2mp3 declare cooldownMs: 5_000 per user; repeats of the same command
// from the same user must wait the cooldown out.
const COOLDOWN_WAIT_MS = 5_100

function createHarness(behavior = {}) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-media-quota-test-'))
  const dbPath = join(root, 'quota-test.sqlite')
  const ownerJid = '6289000000000@s.whatsapp.net'
  const quota = new QuotaService(dbPath, logger, {
    botOwnerJid: ownerJid,
    limits: { downloader: { free: 2, donator: 50 } },
  })
  quota.initialize()

  const sent = []
  const reactions = []
  const ytCalls = []
  const tikResolveCalls = []
  const tikFetchCalls = []
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent,
    reactions,
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { sent.push({ type: 'text', remoteJid, text }) },
    async sendMedia(remoteJid, payload) {
      if (behavior.sendMediaThrows) throw new Error('send failed (test)')
      sent.push({ type: 'media', remoteJid, payload })
    },
    async sendReaction(remoteJid, key, emoji) { reactions.push({ remoteJid, key, emoji }) },
    async start() {},
    async close() {},
  }

  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  services.register(quota)
  const commands = new CommandRegistry(config, logger, whatsapp, services, events, () => true)
  createMediaPlugin({
    ytDownloader: async (url, kind) => {
      ytCalls.push({ url, kind })
      if (behavior.ytThrows) throw new Error('download failed (test)')
      return {
        data: new Uint8Array([1, 2, 3]),
        mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4',
        fileName: 'test',
        kind,
      }
    },
    tikDeps: {
      resolveMedia: async (url) => {
        tikResolveCalls.push(url)
        if (behavior.tikResolve === 'no-music') {
          return {
            id: '123',
            title: 't',
            author: 'a',
            playUrl: 'https://example.invalid/play.mp4',
            musicUrl: undefined,
            platform: 'tiktok',
          }
        }
        if (behavior.tikResolve === 'null') return null
        return {
          id: '123',
          title: 't',
          author: 'a',
          playUrl: 'https://example.invalid/play.mp4',
          musicUrl: 'https://example.invalid/music.mp4',
          platform: 'tiktok',
        }
      },
      fetchMediaBuffer: async (url, maxBytes) => {
        tikFetchCalls.push({ url, maxBytes })
        if (behavior.tikFetch === 'null') return null
        return Buffer.from([1, 2, 3])
      },
    },
  }).load?.({ logger, config, events, commands, services })

  return {
    quota,
    commands,
    sent,
    reactions,
    ytCalls,
    tikResolveCalls,
    tikFetchCalls,
    cleanup() {
      try { quota.shutdown() } catch {}
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function message(text, senderJid) {
  return {
    id: `quota-${senderJid}`,
    remoteJid: '120363000000000001@g.us',
    senderJid,
    text,
    timestamp: Date.now(),
    fromMe: false,
  }
}

const FREE_USER = '6281200000001@s.whatsapp.net'
const YT_URL = 'https://youtu.be/dQw4w9WgXcQ'
const TIK_URL = 'https://www.tiktok.com/@someone/video/1234567890123456789'

test('R-J1-01: !yt2 consumes downloader quota and rejects once exhausted', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message(`!yt2 ${YT_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)

    await sleep(COOLDOWN_WAIT_MS)
    await h.commands.dispatch(message(`!yt2 ${YT_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)

    await sleep(COOLDOWN_WAIT_MS)
    const ytCallsBefore = h.ytCalls.length
    await h.commands.dispatch(message(`!yt2 ${YT_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /Jatah download kamu hari ini sudah habis \(2x\/hari\)/)
    assert.equal(h.ytCalls.length, ytCallsBefore, 'exhausted user must not trigger a download')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !yt2 refunds quota when the download fails (quota reusable afterwards)', async () => {
  const behavior = { ytThrows: true }
  const h = createHarness(behavior)
  try {
    await h.commands.dispatch(message(`!yt2 ${YT_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /gagal diambil/)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').remaining, 2)

    behavior.ytThrows = false
    await sleep(COOLDOWN_WAIT_MS)
    await h.commands.dispatch(message(`!yt2 ${YT_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !yt2 with an invalid URL does not touch quota', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message('!yt2 not-a-url', FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /Format: !yt2/)
    assert.equal(h.ytCalls.length, 0)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !tik2mp3 consumes downloader quota and rejects once exhausted (no resolve call)', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)

    await sleep(COOLDOWN_WAIT_MS)
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)

    await sleep(COOLDOWN_WAIT_MS)
    const resolveBefore = h.tikResolveCalls.length
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /Jatah download kamu hari ini sudah habis \(2x\/hari\)/)
    assert.equal(h.tikResolveCalls.length, resolveBefore, 'exhausted user must not trigger a resolve')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !tik2mp3 refunds quota when no audio is available', async () => {
  const behavior = { tikResolve: 'no-music' }
  const h = createHarness(behavior)
  try {
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /nggak tersedia/)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
    assert.equal(h.tikFetchCalls.length, 0)

    delete behavior.tikResolve
    await sleep(COOLDOWN_WAIT_MS)
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !tik2mp3 refunds quota when the audio fetch returns nothing', async () => {
  const behavior = { tikFetch: 'null' }
  const h = createHarness(behavior)
  try {
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /gagal diunduh/)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
  } finally {
    h.cleanup()
  }
})

test('R-J1-01: !tik2mp3 refunds quota when sending the audio fails', async () => {
  const behavior = { sendMediaThrows: true }
  const h = createHarness(behavior)
  try {
    await h.commands.dispatch(message(`!tik2mp3 ${TIK_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /gagal ngambil audio TikTok/)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
  } finally {
    h.cleanup()
  }
})

test('!tik resolves through resolveMedia (TikWM -> yt-dlp chain) and sends video with caption', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message(`!tik ${TIK_URL}`, FREE_USER))
    const last = h.sent.at(-1)
    assert.equal(last?.type, 'media')
    assert.equal(last.payload.kind, 'video')
    assert.equal(last.payload.mimeType, 'video/mp4')
    assert.match(last.payload.caption ?? '', /‹ ❖ \*TikTok\* ❖ ›\n╍{18}\n◈ t\n◇ @a\n◇ tiktok\.com\/video\/123/)
    assert.equal(h.tikResolveCalls.length, 1)
    assert.equal(h.tikResolveCalls[0], TIK_URL)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)
  } finally {
    h.cleanup()
  }
})

test('!tik answers honestly when resolveMedia finds nothing (both tiers failed)', async () => {
  const behavior = { tikResolve: 'null' }
  const h = createHarness(behavior)
  try {
    await h.commands.dispatch(message(`!tik ${TIK_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /nggak bisa diambil/)
    assert.equal(h.sent.filter((s) => s.type === 'media').length, 0)
    assert.equal(h.tikFetchCalls.length, 0)
  } finally {
    h.cleanup()
  }
})
