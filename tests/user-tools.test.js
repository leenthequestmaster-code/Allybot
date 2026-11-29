import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import pino from 'pino'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { NoteService } from '../dist/services/note-service.js'
import { createUserToolsPlugin, cleanTrackingUrl } from '../dist/framework/plugins/user-tools.js'

const logger = pino({ level: 'silent' })

function fakeWhatsapp() {
  return {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent: [],
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) },
    async start() {},
    async close() {},
  }
}

function message(index, text, overrides = {}) {
  return {
    id: `user-tools-${index}`,
    remoteJid: '120363000000000001@g.us',
    senderJid: `628120000000${index}@s.whatsapp.net`,
    text,
    timestamp: Date.now(),
    fromMe: false,
    ...overrides,
  }
}

function setupHarness({ fetchFn } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allybot-user-tools-'))
  const dbPath = path.join(tmpDir, 'notes.db')
  const whatsapp = fakeWhatsapp()
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const noteService = new NoteService(dbPath, logger)
  noteService.initialize()
  services.register(noteService)

  const config = { commandPrefix: '!', defaultCooldownMs: 0 }
  const registry = new CommandRegistry(config, logger, whatsapp, services, events, undefined, [])
  createUserToolsPlugin({ fetchFn, cooldownMs: 0 }).load?.({ logger, config, events, commands: registry, services })

  const cleanup = () => {
    noteService.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return { whatsapp, registry, noteService, cleanup }
}

test('!kurs converts shorthand amounts, uses cache, and falls back to frankfurter', async () => {
  let calls = 0
  const mockFetch = async (url) => {
    calls += 1
    if (String(url).includes('open.er-api.com/v6/latest/USD')) {
      return {
        ok: true,
        async json() {
          return { result: 'success', rates: { IDR: 16000, JPY: 150 } }
        },
      }
    }
    if (String(url).includes('open.er-api.com/v6/latest/EUR')) {
      throw new Error('primary timeout')
    }
    if (String(url).includes('api.frankfurter.app/latest?from=EUR')) {
      return {
        ok: true,
        async json() {
          return { rates: { IDR: 17000, USD: 1.08 } }
        },
      }
    }
    return { ok: false, async json() { return {} } }
  }

  const { whatsapp, registry, cleanup } = setupHarness({ fetchFn: mockFetch })
  try {
    await registry.dispatch(message(1, '!kurs 10k usd idr'))
    assert.match(whatsapp.sent[0].text, /10\.000 USD/)
    assert.match(whatsapp.sent[0].text, /160\.000\.000 IDR/)
    assert.equal(calls, 1)

    // Second call for USD hits cache (calls stays 1) and defaults target to IDR
    await registry.dispatch(message(2, '!kurs 2 usd'))
    assert.match(whatsapp.sent[1].text, /2 USD/)
    assert.match(whatsapp.sent[1].text, /32\.000 IDR/)
    assert.equal(calls, 1)

    // Fallback provider when primary fails
    await registry.dispatch(message(3, '!kurs 10 eur idr'))
    assert.match(whatsapp.sent[2].text, /170\.000 IDR/)
    assert.match(whatsapp.sent[2].text, /frankfurter\.app/)
  } finally {
    cleanup()
  }
})

test('!note supports saving via pipe and reply, listing, searching, deleting, and user isolation', async () => {
  const { whatsapp, registry, cleanup } = setupHarness()
  try {
    await registry.dispatch(message(1, '!note'))
    assert.match(whatsapp.sent[0].text, /Masih Kosong/)

    await registry.dispatch(message(1, '!note jadwal | Main catur jam 8 malam'))
    assert.match(whatsapp.sent[1].text, /berhasil disimpan/)

    await registry.dispatch(message(1, '!note link-penting', { quotedText: 'https://example.com/guide' }))
    assert.match(whatsapp.sent[2].text, /berhasil disimpan/)

    // Read note by title
    await registry.dispatch(message(1, '!note jadwal'))
    assert.match(whatsapp.sent[3].text, /Main catur jam 8 malam/)

    // Search note
    await registry.dispatch(message(1, '!note cari catur'))
    assert.match(whatsapp.sent[4].text, /jadwal/)

    // User 2 cannot see or delete User 1's note
    await registry.dispatch(message(2, '!note jadwal'))
    assert.match(whatsapp.sent[5].text, /belum ada/)
    await registry.dispatch(message(2, '!note del #1'))
    assert.match(whatsapp.sent[6].text, /tidak ditemukan/)

    // User 1 deletes their own note
    await registry.dispatch(message(1, '!note del #1'))
    assert.match(whatsapp.sent[7].text, /berhasil dihapus/)
  } finally {
    cleanup()
  }
})

test('!tz shows world clock and converts times accurately across zones', async () => {
  const { whatsapp, registry, cleanup } = setupHarness()
  try {
    await registry.dispatch(message(1, '!tz'))
    assert.match(whatsapp.sent[0].text, /Jam Dunia Saat Ini/)
    assert.match(whatsapp.sent[0].text, /WIB/)
    assert.match(whatsapp.sent[0].text, /JST\/KST/)

    await registry.dispatch(message(2, '!tz 20:00 WIB ke JST'))
    assert.match(whatsapp.sent[1].text, /20\.00/)
    assert.match(whatsapp.sent[1].text, /22\.00/)

    await registry.dispatch(message(3, '!tz 20:00 MarsTime'))
    assert.match(whatsapp.sent[2].text, /tidak dikenali/)
  } finally {
    cleanup()
  }
})

test('!clean strips tracking parameters while preserving functional query params', async () => {
  const yt = cleanTrackingUrl('https://youtu.be/dQw4w9WgXcQ?si=abc123&t=42')
  assert.equal(yt.cleaned, 'https://youtu.be/dQw4w9WgXcQ?t=42')
  assert.deepEqual(yt.removedParams, ['si'])

  const ig = cleanTrackingUrl('https://www.instagram.com/p/XYZ/?igsh=foo&utm_source=ig_web_copy_link')
  assert.equal(ig.cleaned, 'https://www.instagram.com/p/XYZ/')
  assert.deepEqual(ig.removedParams, ['igsh', 'utm_source'])

  const { whatsapp, registry, cleanup } = setupHarness()
  try {
    await registry.dispatch(message(1, '!clean', {
      quotedText: 'Cek video ini https://www.youtube.com/watch?v=abc123&utm_source=share&si=track99',
    }))
    assert.match(whatsapp.sent[0].text, /2 tracker dihapus/)
    assert.match(whatsapp.sent[0].text, /https:\/\/www\.youtube\.com\/watch\?v=abc123/)
  } finally {
    cleanup()
  }
})
