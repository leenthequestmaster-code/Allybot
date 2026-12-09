/**
 * Tests untuk auto-crop stiker ke 1:1 + toggle per-user !autocrop.
 *
 * Mock-based kecuali jalur sharp asli (gambar dibuat di-test, tanpa ffmpeg
 * live kecuali lewat stub runner). Covered:
 * 1. Filter ffmpeg: crop saat ON, scale+pad saat OFF, default ON tanpa opsi.
 * 2. Jalur sharp (runner asli): cover = sudut opaque, contain = sudut
 *    transparan; target non-sticker (gif) tidak terpengaruh autocrop.
 * 3. Helper filter sound-sticker.
 * 4. renderSmemeStatic: cover vs letterbox.
 * 5. finishSpackSession: cover vs letterbox (setting pembuat pack).
 * 6. Command !autocrop via plugin harness: status default ON, set off/on,
 *    isolasi dua user, jalan di DM, argumen tak valid, dan !sticker
 *    meneruskan opsi autocrop yang benar ke transformer.
 */
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import pino from 'pino'
import sharp from 'sharp'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { createMediaPlugin } from '../dist/framework/plugins/media.js'
import { FfmpegMediaTransformer, stickerImageFilter, stickerVideoFilter } from '../dist/media.js'
import { soundStickerVideoFilter, soundStickerImageFilter } from '../dist/services/sound-sticker.js'
import { VisualCardService } from '../dist/services/visual-card-service.js'
import { startSpackSession, finishSpackSession, cancelSpackSession } from '../dist/services/spack-session.js'
import { UserStickerSettingsService } from '../dist/services/user-sticker-settings-service.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }
const USER_A = '6281200000101@s.whatsapp.net'
const USER_B = '6281200000102@s.whatsapp.net'
const GROUP = '120363000000000001@g.us'

async function widePng() {
  return sharp({
    create: { width: 512, height: 256, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
  }).png().toBuffer()
}

async function cornerAlpha(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(info.width, 512)
  assert.equal(info.height, 512)
  assert.equal(info.channels, 4)
  return data[3]
}

function stubRunner() {
  const calls = []
  const runner = async (args) => {
    calls.push([...args])
    return new Uint8Array([1, 2, 3])
  }
  return { runner, calls }
}

function vfArg(calls, index = 0) {
  const args = calls[index]
  const at = args.indexOf('-vf')
  assert.notEqual(at, -1, 'expected -vf in ffmpeg args')
  return args[at + 1]
}

test('filter helpers: crop saat ON, scale+pad saat OFF', () => {
  assert.equal(stickerImageFilter(true), 'crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  assert.match(stickerImageFilter(false), /force_original_aspect_ratio=decrease,pad=512:512/)
  assert.equal(stickerVideoFilter(true), 'fps=10,crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  assert.match(stickerVideoFilter(false), /fps=10,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512/)
  assert.equal(soundStickerVideoFilter(10, true), 'fps=10,crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  assert.match(soundStickerVideoFilter(10, false), /fps=10,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512/)
  assert.equal(soundStickerImageFilter(true), 'crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  assert.match(soundStickerImageFilter(false), /scale=512:512:force_original_aspect_ratio=decrease,pad=512:512/)
})

test('transformer video: stub runner menerima filter crop/letterbox sesuai opsi', async () => {
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  const input = new Uint8Array([9])
  await transformer.transform(input, 'video/mp4', 'video', 'sticker', { autocrop: true })
  assert.equal(vfArg(calls, 0), 'fps=10,crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  await transformer.transform(input, 'video/mp4', 'video', 'sticker', { autocrop: false })
  assert.match(vfArg(calls, 1), /force_original_aspect_ratio=decrease,pad=512:512/)
  await transformer.transform(input, 'video/mp4', 'video', 'sticker')
  assert.equal(vfArg(calls, 2), 'fps=10,crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
})

test('transformer gambar: stub runner menerima filter crop/letterbox sesuai opsi', async () => {
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  const input = new Uint8Array([9])
  await transformer.transform(input, 'image/png', 'image', 'sticker', { autocrop: true })
  assert.equal(vfArg(calls, 0), 'crop=min(iw,ih):min(iw,ih),scale=512:512,format=rgba')
  await transformer.transform(input, 'image/png', 'image', 'sticker', { autocrop: false })
  assert.match(vfArg(calls, 1), /force_original_aspect_ratio=decrease,pad=512:512/)
})

test('transformer gambar jalur sharp: cover isi penuh, contain beri padding transparan', async () => {
  const transformer = new FfmpegMediaTransformer()
  const input = await widePng()
  const cropped = await transformer.transform(new Uint8Array(input), 'image/png', 'image', 'sticker', { autocrop: true })
  assert.equal(await cornerAlpha(Buffer.from(cropped)), 255)
  const letterboxed = await transformer.transform(new Uint8Array(input), 'image/png', 'image', 'sticker', { autocrop: false })
  assert.equal(await cornerAlpha(Buffer.from(letterboxed)), 0)
})

test('transformer target gif tidak terpengaruh autocrop', async () => {
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  await transformer.transform(new Uint8Array([9]), 'video/mp4', 'video', 'gif', { autocrop: true })
  assert.match(vfArg(calls, 0), /scale=480:480/)
  assert.doesNotMatch(vfArg(calls, 0), /crop=/)
})

test('renderSmemeStatic: cover isi penuh, letterbox beri padding transparan', async () => {
  const input = await widePng()
  const cropped = await VisualCardService.renderSmemeStatic(input, 'ATAS', 'BAWAH', 50, true)
  assert.equal(await cornerAlpha(cropped), 255)
  const letterboxed = await VisualCardService.renderSmemeStatic(input, 'ATAS', 'BAWAH', 50, false)
  assert.equal(await cornerAlpha(letterboxed), 0)
})

test('finishSpackSession: cover vs letterbox mengikuti opsi pembuat pack', async () => {
  const input = await widePng()
  const remoteOn = '120363000000000011@g.us'
  startSpackSession(remoteOn, USER_A, 'PackCrop')
  for (let i = 0; i < 3; i++) {
    const { addImageToSpack } = await import('../dist/services/spack-session.js')
    await addImageToSpack(remoteOn, input, 'image')
  }
  const doneOn = await finishSpackSession(remoteOn, { autocrop: true })
  assert.ok(!('error' in doneOn))
  assert.equal(await cornerAlpha(doneOn.stickerBuffers[0]), 255)

  const remoteOff = '120363000000000012@g.us'
  startSpackSession(remoteOff, USER_A, 'PackLetter')
  for (let i = 0; i < 3; i++) {
    const { addImageToSpack } = await import('../dist/services/spack-session.js')
    await addImageToSpack(remoteOff, input, 'image')
  }
  const doneOff = await finishSpackSession(remoteOff, { autocrop: false })
  assert.ok(!('error' in doneOff))
  assert.equal(await cornerAlpha(doneOff.stickerBuffers[0]), 0)
  await cancelSpackSession(remoteOn)
  await cancelSpackSession(remoteOff)
})

// --- harness command !autocrop (satu service dipakai bersama) ---
const autocropDir = mkdtempSync(join(tmpdir(), 'allybot-autocrop-cmd-'))
const autocropService = new UserStickerSettingsService(join(autocropDir, 'test.sqlite'), logger)
after(() => rmSync(autocropDir, { recursive: true, force: true }))

function createHarness({ media = {}, transformer } = {}) {
  const sent = []
  const downloads = []
  const reactions = []
  const services = {
    has: (name) => name === 'user-sticker-settings',
    get: (name) => {
      if (name === 'user-sticker-settings') return autocropService
      throw new Error('service unavailable')
    },
    register() {},
    list: () => ['user-sticker-settings'],
    initialize: async () => {},
    shutdown: async () => {},
  }
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent,
    reactions,
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { sent.push({ type: 'text', remoteJid, text }) },
    async downloadMedia(message, source, limits) {
      downloads.push({ message, source, limits })
      return media
    },
    async sendMedia(remoteJid, payload) { sent.push({ type: 'media', remoteJid, payload }) },
    async sendReaction(remoteJid, key, emoji) { reactions.push({ remoteJid, key, emoji }) },
    async start() {},
    async close() {},
  }
  const events = new EventBus(logger)
  const commands = new CommandRegistry(config, logger, whatsapp, services, events)
  createMediaPlugin({
    transformer: transformer ?? { async transform() { return new Uint8Array([1, 2, 3]) } },
    ytDownloader: async (url, kind) => ({ data: new Uint8Array([1, 2, 3]), mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4', fileName: 'test', kind }),
  }).load?.({ logger, config, events, commands, services })
  return { commands, whatsapp, sent, downloads, reactions }
}

function message(text, senderJid, extra = {}) {
  return {
    id: `autocrop-${senderJid}-${Math.random().toString(36).slice(2, 8)}`,
    remoteJid: GROUP,
    senderJid,
    text,
    timestamp: Date.now(),
    fromMe: false,
    ...extra,
  }
}

test('!autocrop tanpa argumen menampilkan status default ON', async () => {
  const harness = createHarness()
  await harness.commands.dispatch(message('!autocrop', USER_A))
  assert.match(harness.sent[0].text, /saat ini: \*ON\*/)
})

test('!autocrop off lalu status, dan user lain tetap ON', async () => {
  const harness = createHarness()
  await harness.commands.dispatch(message('!autocrop off', USER_A))
  assert.match(harness.sent[0].text, /sekarang: \*OFF\*/)
  const check = createHarness()
  await check.commands.dispatch(message('!autocrop', USER_A))
  assert.match(check.sent[0].text, /saat ini: \*OFF\*/)
  const other = createHarness()
  await other.commands.dispatch(message('!autocrop', USER_B))
  assert.match(other.sent[0].text, /saat ini: \*ON\*/)
  const back = createHarness()
  await back.commands.dispatch(message('!autocrop on', USER_A))
  assert.match(back.sent[0].text, /sekarang: \*ON\*/)
})

test('!autocrop jalan di DM (bukan grup)', async () => {
  const off = createHarness()
  await off.commands.dispatch(message('!autocrop off', USER_A, { remoteJid: USER_A }))
  assert.match(off.sent[0].text, /sekarang: \*OFF\*/)
  const on = createHarness()
  await on.commands.dispatch(message('!autocrop on', USER_A, { remoteJid: USER_A }))
  assert.match(on.sent[0].text, /sekarang: \*ON\*/)
})

test('!autocrop argumen tak valid menampilkan format', async () => {
  const harness = createHarness()
  await harness.commands.dispatch(message('!autocrop maybe', USER_A))
  assert.match(harness.sent[0].text, /Format: !autocrop <on\|off>/)
})

test('!sticker meneruskan opsi autocrop user ke transformer', async () => {
  const seen = []
  const capturing = { async transform(...args) { seen.push(args); return new Uint8Array([1, 2, 3]) } }
  autocropService.setAutocropEnabled(USER_A, false)
  const harnessOff = createHarness({
    media: { kind: 'image', mimeType: 'image/jpeg', data: new Uint8Array([9]) },
    transformer: capturing,
  })
  await harnessOff.commands.dispatch(message('!sticker', USER_A, {
    media: { kind: 'image', mimeType: 'image/jpeg', sizeBytes: 100 },
  }))
  assert.equal(seen[0][3], 'sticker')
  assert.equal(seen[0][4].autocrop, false)

  const harnessOn = createHarness({
    media: { kind: 'image', mimeType: 'image/jpeg', data: new Uint8Array([9]) },
    transformer: capturing,
  })
  await harnessOn.commands.dispatch(message('!sticker', USER_B, {
    media: { kind: 'image', mimeType: 'image/jpeg', sizeBytes: 100 },
  }))
  assert.equal(seen[1][4].autocrop, true)
  autocropService.setAutocropEnabled(USER_A, true)
})
