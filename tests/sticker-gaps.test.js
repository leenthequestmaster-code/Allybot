import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import pino from 'pino'
import sharp from 'sharp'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { createMediaPlugin } from '../dist/framework/plugins/media.js'
import { startSpackSession, addImageToSpack, finishSpackSession } from '../dist/services/spack-session.js'
import { renderSmemeAnimatedSticker } from '../dist/services/smeme-media.js'
import { VisualCardService } from '../dist/services/visual-card-service.js'

const execFileAsync = promisify(execFile)
const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }
let seq = 0

async function png() {
  return sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 80, b: 80, alpha: 1 } } }).png().toBuffer()
}
async function videoWithAudio() {
  const dir = await mkdtemp(join(tmpdir(), 'sticker-gaps-'))
  try {
    const path = join(dir, 'in.mp4')
    await execFileAsync('ffmpeg', ['-hide_banner','-y','-f','lavfi','-i','testsrc2=duration=2:size=320x240:rate=15','-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',path])
    return await readFile(path)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

function harness(media) {
  const sent = []; const downloads = []; const sound = []
  const whatsapp = {
    isConnected: true, userJid: 'bot@s.whatsapp.net', sent,
    onMessage() { return () => {} }, onGroupParticipantUpdate() { return () => {} }, onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { sent.push({ type: 'text', remoteJid, text }) },
    async downloadMedia(message, source, limits) { downloads.push({ source, limits }); return media },
    async sendMedia(remoteJid, payload) { sent.push({ type: 'media', remoteJid, payload }) },
    async sendSoundSticker(remoteJid, payload) { sound.push({ remoteJid, payload }) },
    async sendReaction() {}, async start() {}, async close() {},
  }
  const events = new EventBus(logger)
  const commands = new CommandRegistry(config, logger, whatsapp, { get() { throw new Error('no') } }, events)
  createMediaPlugin({ transformer: { async transform() { return new Uint8Array([1,2,3]) } } }).load?.({
    logger, config, events, commands,
    services: { has() { return false }, get() { throw new Error('no') } },
  })
  return { commands, sent, downloads, sound }
}
function msg(text, extra = {}) {
  seq += 1
  return { id: `sg-${seq}`, remoteJid: `1203630000000000${seq}@g.us`, senderJid: '6281200000001@s.whatsapp.net', text, timestamp: Date.now(), fromMe: false, ...extra }
}

test('stiker <teks>: overlay atas|bawah ke gambar jadi WebP', async () => {
  const img = await png()
  const h = harness({ kind: 'image', mimeType: 'image/png', data: new Uint8Array(img) })
  await h.commands.dispatch(msg('!sticker halo | dunia', { media: { kind: 'image', mimeType: 'image/png', sizeBytes: img.length } }))
  const media = h.sent.find((s) => s.type === 'media')
  assert.ok(media, JSON.stringify(h.sent))
  assert.equal(media.payload.kind, 'sticker')
  assert.equal(Buffer.from(media.payload.data).toString('utf8', 8, 12), 'WEBP')
})

test('stiker video >6 detik: diberi tahu dipotong', async () => {
  const h = harness({ kind: 'video', mimeType: 'video/mp4', data: new Uint8Array([9]) })
  await h.commands.dispatch(msg('!sticker', { media: { kind: 'video', mimeType: 'video/mp4', sizeBytes: 100, durationSeconds: 9 } }))
  assert.ok(h.sent.some((s) => s.type === 'text' && /dipotong jadi maks 6 detik/.test(s.text)), JSON.stringify(h.sent))
})

test('toimg stiker animasi: diarahkan ke togif, bukan frame pertama', async () => {
  const animated = Buffer.concat([Buffer.from('RIFFxxxxWEBPVP8XANIMANMF'), Buffer.alloc(64)])
  const h = harness({ kind: 'sticker', mimeType: 'image/webp', data: new Uint8Array(animated) })
  await h.commands.dispatch(msg('!toimg', { quotedMedia: { kind: 'sticker', mimeType: 'image/webp', sizeBytes: animated.length } }))
  assert.ok(!h.sent.some((s) => s.type === 'media'))
  assert.ok(h.sent.some((s) => s.type === 'text' && /togif/.test(s.text)), JSON.stringify(h.sent))
})

test('alias take/steal terdaftar ke stickerwm', async () => {
  const h = harness({ kind: 'image', mimeType: 'image/png', data: new Uint8Array([1]) })
  await h.commands.dispatch(msg('!take Pack | Author'))
  assert.ok(h.sent.some((s) => s.type === 'text' && /take/.test(s.text)), JSON.stringify(h.sent))
})

test('saudio <teks> video langsung: stiker bersuara animasi berteks', async () => {
  const video = await videoWithAudio()
  const h = harness({ kind: 'video', mimeType: 'video/mp4', data: new Uint8Array(video) })
  await h.commands.dispatch(msg('!saudio halo | dunia', { media: { kind: 'video', mimeType: 'video/mp4', sizeBytes: video.length } }))
  assert.equal(h.sound.length, 1, JSON.stringify(h.sent))
  assert.equal(h.sound[0].payload.isAnimated, true)
  assert.ok(h.sound[0].payload.sticker.includes('ANIM'))
  assert.ok(h.sound[0].payload.audio.length > 0)
})

test('bratvid reply teks didukung', async () => {
  const h = harness({ kind: 'image', mimeType: 'image/png', data: new Uint8Array([1]) })
  await h.commands.dispatch(msg('!bratvid', { quotedText: 'halo dari reply' }))
  const media = h.sent.find((s) => s.type === 'media')
  assert.ok(media, JSON.stringify(h.sent))
  assert.equal(media.payload.kind, 'sticker')
  assert.equal(media.payload.isAnimated, true)
})

test('spack add video: cap unduh 10 MB', async () => {
  const video = await videoWithAudio()
  const h = harness({ kind: 'video', mimeType: 'video/mp4', data: new Uint8Array(video) })
  const m1 = msg('!spack Pack Tes'); await h.commands.dispatch(m1)
  await h.commands.dispatch({ ...msg('!spack add', { quotedMedia: { kind: 'video', mimeType: 'video/mp4', sizeBytes: video.length } }), remoteJid: m1.remoteJid, senderJid: '6281200000002@s.whatsapp.net' })
  assert.equal(h.downloads[0].limits.maxBytes, 10 * 1024 * 1024)
  await h.commands.dispatch({ ...msg('!spack cancel'), remoteJid: m1.remoteJid })
})

test('spack manifest animated mengikuti isi + animasi >500KB dikompres ulang', async () => {
  const video = await videoWithAudio()
  const overlay = await VisualCardService.renderSmemeOverlay('A', 'B', 50)
  const animated = await renderSmemeAnimatedSticker({ buffer: video, extension: 'mp4', overlayPng: overlay, autocrop: true })
  const padded = Buffer.concat([animated, Buffer.alloc(600 * 1024)])
  const img = await png()
  const jid = '120363999999999999@g.us'
  startSpackSession(jid, '6281200000001@s.whatsapp.net', 'Pack Animasi')
  await addImageToSpack(jid, padded, 'sticker')
  await addImageToSpack(jid, img, 'image')
  await addImageToSpack(jid, img, 'image')
  const result = await finishSpackSession(jid)
  assert.ok(!('error' in result), JSON.stringify(result))
  assert.equal(result.stickerAnimatedFlags[0], true)
  assert.ok(result.stickerBuffers[0].length <= 500 * 1024, `ukuran ${result.stickerBuffers[0].length}`)
  assert.ok(result.stickerAnimatedFlags.some(Boolean), 'manifest animated_sticker_pack mengikuti flags ini')
})
