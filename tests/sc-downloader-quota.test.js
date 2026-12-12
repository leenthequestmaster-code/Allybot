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
import { downloaderPlugin } from '../dist/framework/plugins/downloader.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

const SC_URL = 'https://soundcloud.com/some-artist/some-track'
const SC_RESULT = {
  type: 'audio',
  title: 'some track',
  author: 'some-artist',
  thumbnail: null,
  media: [
    {
      url: 'https://cdn.example/track.mp3',
      mime: 'audio/mpeg',
      ext: 'mp3',
      size: 3,
      buffer: new Uint8Array([1, 2, 3]),
    },
  ],
  meta: {},
}

function createHarness(behavior = {}) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-sc-quota-test-'))
  const dbPath = join(root, 'quota-test.sqlite')
  const ownerJid = '6289000000000@s.whatsapp.net'
  const quota = new QuotaService(dbPath, logger, {
    botOwnerJid: ownerJid,
    limits: { downloader: { free: 2, donator: 50 } },
  })
  quota.initialize()

  const sent = []
  const reactions = []
  const scResolveCalls = []
  const scSearchCalls = []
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
  // Fake DownloaderService: hanya resolveWith + searchSoundCloud yang
  // dipakai handler !sc; resolve/download nyata tidak pernah jalan di test.
  services.register({
    name: 'downloader',
    async resolveWith(adapterName, url) {
      scResolveCalls.push({ adapterName, url })
      if (behavior.resolveThrows) throw new Error('resolve failed (test)')
      return SC_RESULT
    },
    async searchSoundCloud(query) {
      scSearchCalls.push(query)
      return [{ title: 'some track', channel: 'some-artist', duration: '3:12', url: SC_URL }]
    },
  })
  const commands = new CommandRegistry(config, logger, whatsapp, services, events, () => true)
  downloaderPlugin.load({ logger, config, events, commands, services })

  return {
    quota,
    commands,
    sent,
    reactions,
    scResolveCalls,
    scSearchCalls,
    cleanup() {
      try { quota.shutdown() } catch {}
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function message(text, senderJid) {
  return {
    id: `sc-quota-${senderJid}`,
    remoteJid: '120363000000000001@g.us',
    senderJid,
    text,
    timestamp: Date.now(),
    fromMe: false,
  }
}

const FREE_USER = '6281200000001@s.whatsapp.net'

test('T4-01: !sc <SoundCloud URL> consumes 1 downloader quota like !dl', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message(`!sc ${SC_URL}`, FREE_USER))
    assert.equal(h.scResolveCalls.length, 1)
    assert.equal(h.scResolveCalls[0].adapterName, 'soundcloud')
    assert.equal(h.scResolveCalls[0].url, SC_URL)
    assert.equal(h.sent.at(-1)?.type, 'media')
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 1)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').remaining, 1)
  } finally {
    h.cleanup()
  }
})

test('T4-01: !sc rejected at quota 0/2 — no resolve, no download, quota untouched', async () => {
  const h = createHarness()
  try {
    // Habiskan kuota lewat API kuota langsung (tanpa dispatch, tanpa cooldown).
    for (let i = 0; i < 2; i++) {
      assert.equal(h.quota.reserveQuota(FREE_USER, 'downloader').ok, true)
      h.quota.commitQuota(FREE_USER, 'downloader')
    }
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)

    await h.commands.dispatch(message(`!sc ${SC_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /Jatah download kamu hari ini sudah habis \(2x\/hari\)/)
    assert.equal(h.scResolveCalls.length, 0, 'exhausted user must not trigger a resolve')
    assert.equal(h.sent.filter((m) => m.type === 'media').length, 0)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 2)
  } finally {
    h.cleanup()
  }
})

test('T4-01: !sc refunds quota when the SoundCloud resolve fails', async () => {
  const h = createHarness({ resolveThrows: true })
  try {
    await h.commands.dispatch(message(`!sc ${SC_URL}`, FREE_USER))
    assert.match(h.sent.at(-1)?.text ?? '', /Gagal ambil media/)
    assert.equal(h.scResolveCalls.length, 1)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').remaining, 2)
  } finally {
    h.cleanup()
  }
})

test('T4-01: !sc search (no URL) does not touch downloader quota', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message('!sc lofi hip hop', FREE_USER))
    assert.equal(h.scSearchCalls.length, 1)
    assert.equal(h.scResolveCalls.length, 0)
    assert.match(h.sent.at(-1)?.text ?? '', /Hasil Pencarian SoundCloud/)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').remaining, 2)
  } finally {
    h.cleanup()
  }
})

test('T4-01: !sc with a non-SoundCloud URL falls through to search without quota', async () => {
  const h = createHarness()
  try {
    await h.commands.dispatch(message('!sc https://example.com/some-track', FREE_USER))
    assert.equal(h.scResolveCalls.length, 0)
    assert.equal(h.scSearchCalls.length, 1)
    assert.equal(h.quota.checkQuota(FREE_USER, 'downloader').used, 0)
  } finally {
    h.cleanup()
  }
})
