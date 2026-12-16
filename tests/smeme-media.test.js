import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import pino from 'pino'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { createMediaPlugin } from '../dist/framework/plugins/media.js'
import {
  buildSmemeAudioSticker,
  isAnimatedWebp,
  renderSmemeAnimatedSticker,
  SmemeError,
  SMEME_ANIMATED_MAX_BYTES,
} from '../dist/services/smeme-media.js'
import { VisualCardService } from '../dist/services/visual-card-service.js'
import { buildSoundStickerAssets } from '../dist/services/sound-sticker.js'
import { COMMAND_HELP_MAP } from '../dist/framework/command-help-registry.js'

const execFileAsync = promisify(execFile)
const logger = pino({ level: 'silent' })

// Fixture sintetis hermetik: video bergerak + audio sine dibuat ffmpeg
// lokal di tmp, tanpa network/file eksternal.
async function syntheticVideo() {
  const dir = await mkdtemp(join(tmpdir(), 'smeme-test-'))
  try {
    const path = join(dir, 'in.mp4')
    await execFileAsync('ffmpeg', [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=15',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      path,
    ])
    return await readFile(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function syntheticAudio(durationSec = 2) {
  const dir = await mkdtemp(join(tmpdir(), 'smeme-test-'))
  try {
    const path = join(dir, 'in.ogg')
    await execFileAsync('ffmpeg', [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${durationSec}`,
      '-c:a', 'libopus', '-ar', '48000', '-ac', '1',
      path,
    ])
    return await readFile(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('smeme video: WebP animasi berteks (ANIM/ANMF) dan <=500KB', async () => {
  const [video, overlayPng] = await Promise.all([
    syntheticVideo(),
    VisualCardService.renderSmemeOverlay('ATAS', 'BAWAH', 50),
  ])
  const out = await renderSmemeAnimatedSticker({ buffer: video, extension: 'mp4', overlayPng, autocrop: true })
  assert.equal(out.toString('utf8', 0, 4), 'RIFF')
  assert.equal(out.toString('utf8', 8, 12), 'WEBP')
  assert.ok(isAnimatedWebp(out), 'harus WebP animasi (chunk ANIM+ANMF)')
  assert.ok(out.length <= SMEME_ANIMATED_MAX_BYTES, `ukuran ${out.length} > 500KB`)
})

test('smeme video rusak: SmemeError jujur, bukan fallback polos', async () => {
  const overlayPng = await VisualCardService.renderSmemeOverlay('ATAS', 'BAWAH', 50)
  await assert.rejects(
    renderSmemeAnimatedSticker({ buffer: Buffer.from('bukan video'), extension: 'mp4', overlayPng }),
    (error) => error instanceof SmemeError && /tidak dikirim tanpa teks/.test(error.message),
  )
})

async function probeDurationSec(buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'smeme-probe-'))
  try {
    const path = join(dir, 'out.ogg')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, buffer)
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path,
    ])
    return Number.parseFloat(stdout.trim())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('smeme audio pendek: stiker waveform berteks + opus mengikuti durasi sumber', async () => {
  const audio = await syntheticAudio()
  const built = await buildSmemeAudioSticker({
    audioBuffer: audio,
    topText: 'ATAS',
    bottomText: 'BAWAH',
    sizePercent: 50,
  })
  assert.equal(built.stickerBuffer.toString('utf8', 0, 4), 'RIFF')
  assert.equal(built.stickerBuffer.toString('utf8', 8, 12), 'WEBP')
  assert.equal(built.audioBuffer.toString('utf8', 0, 4), 'OggS')
  assert.equal(built.durationSeconds, 2)
  const probed = await probeDurationSec(built.audioBuffer)
  assert.ok(probed > 1.8 && probed < 2.3, `durasi opus pendek ${probed} detik, harusnya ~2`)
})

test('smeme audio 15 detik: tidak terpotong batas lama 10 detik', async () => {
  const audio = await syntheticAudio(15)
  const built = await buildSmemeAudioSticker({
    audioBuffer: audio,
    topText: 'ATAS',
    bottomText: 'BAWAH',
    sizePercent: 50,
  })
  assert.equal(built.audioBuffer.toString('utf8', 0, 4), 'OggS')
  assert.ok(built.durationSeconds > 10, `durationSeconds ${built.durationSeconds} masih ter-clamp`)
  assert.equal(built.durationSeconds, 15)
  const probed = await probeDurationSec(built.audioBuffer)
  assert.ok(probed > 14.5 && probed < 15.5, `durasi opus ${probed} detik, harusnya ~15 (tidak terpotong)`)
})

test('saudio audio 15 detik: tidak terpotong batas lama 10 detik', async () => {
  const [audio, visualPng] = await Promise.all([
    syntheticAudio(15),
    VisualCardService.renderSmemeOverlay('ATAS', 'BAWAH', 50),
  ])
  const built = await buildSoundStickerAssets({
    visualBuffer: visualPng,
    visualKind: 'image',
    audioBuffer: audio,
    audioKind: 'audio',
    autocrop: false,
  })
  assert.equal(built.audioBuffer.toString('utf8', 0, 4), 'OggS')
  assert.ok(built.durationSeconds > 10, `durationSeconds ${built.durationSeconds} masih ter-clamp`)
  assert.equal(built.durationSeconds, 15)
  const probed = await probeDurationSec(built.audioBuffer)
  assert.ok(probed > 14.5 && probed < 15.5, `durasi opus ${probed} detik, harusnya ~15 (tidak terpotong)`)
})

test('teks bantuan smeme tidak lagi menyebut batas audio 10 detik', async () => {
  assert.doesNotMatch(COMMAND_HELP_MAP.smeme.description, /audio maks 10 detik/)
  const harness = createHarness({
    media: { kind: 'audio', mimeType: 'audio/ogg', data: new Uint8Array([1]) },
  })
  await harness.commands.dispatch(message('!smeme halo | dunia'))
  const usage = harness.sent.find((entry) => entry.type === 'text')
  assert.ok(usage, 'usage smeme harus terkirim saat tanpa media')
  assert.doesNotMatch(usage.text, /audio maks/)
  assert.match(usage.text, /durasi audio mengikuti aslinya/)
})

function createHarness({ media, withSoundSticker = true }) {
  const sent = []
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { sent.push({ type: 'text', remoteJid, text }) },
    async downloadMedia() { return media },
    async sendMedia(remoteJid, payload) { sent.push({ type: 'media', remoteJid, payload }) },
    async sendReaction() {},
    async start() {},
    async close() {},
  }
  if (withSoundSticker) {
    whatsapp.sendSoundSticker = async (remoteJid, payload) => {
      sent.push({ type: 'sound-sticker', remoteJid, payload })
    }
  }
  const config = { commandPrefix: '!', defaultCooldownMs: 0 }
  const events = new EventBus(logger)
  const commands = new CommandRegistry(config, logger, whatsapp, { get() { throw new Error('no service') } }, events)
  createMediaPlugin({ transformer: { async transform() { return new Uint8Array([1]) } } }).load?.({
    logger,
    config,
    events,
    commands,
    services: { has() { return false }, get() { throw new Error('no service') } },
  })
  return { commands, sent }
}

function message(text, extra = {}) {
  return {
    id: `smeme-${Math.random()}`,
    remoteJid: '120363000000000001@g.us',
    senderJid: '6281200000001@s.whatsapp.net',
    text,
    timestamp: Date.now(),
    fromMe: false,
    ...extra,
  }
}

test('handler smeme audio+teks: kirim stiker bersuara via sendSoundSticker', async () => {
  const audio = await syntheticAudio()
  const harness = createHarness({
    media: { kind: 'audio', mimeType: 'audio/ogg; codecs=opus', data: new Uint8Array(audio) },
  })
  await harness.commands.dispatch(message('!smeme halo | dunia', {
    media: { kind: 'audio', mimeType: 'audio/ogg', sizeBytes: audio.length },
  }))
  const sound = harness.sent.find((entry) => entry.type === 'sound-sticker')
  assert.ok(sound, `tidak ada stiker bersuara terkirim: ${JSON.stringify(harness.sent.map((e) => e.type))}`)
  assert.equal(Buffer.from(sound.payload.sticker).toString('utf8', 8, 12), 'WEBP')
  assert.equal(Buffer.from(sound.payload.audio).toString('utf8', 0, 4), 'OggS')
})

test('handler smeme audio tanpa sendSoundSticker: stiker berteks + VN terpisah + pesan jujur', async () => {
  const audio = await syntheticAudio()
  const harness = createHarness({
    media: { kind: 'audio', mimeType: 'audio/ogg; codecs=opus', data: new Uint8Array(audio) },
    withSoundSticker: false,
  })
  await harness.commands.dispatch(message('!smeme halo | dunia', {
    media: { kind: 'audio', mimeType: 'audio/ogg', sizeBytes: audio.length },
  }))
  const kinds = harness.sent.filter((e) => e.type === 'media').map((e) => e.payload.kind)
  assert.deepEqual(kinds, ['sticker', 'audio'])
  assert.equal(harness.sent.find((e) => e.payload?.kind === 'audio').payload.ptt, true)
  assert.ok(harness.sent.some((e) => e.type === 'text' && /terpisah/.test(e.text)))
})

test('handler smeme audio tanpa teks: diarahkan ke !saudio, tidak mengirim apa-apa', async () => {
  const harness = createHarness({
    media: { kind: 'audio', mimeType: 'audio/ogg', data: new Uint8Array([1]) },
  })
  await harness.commands.dispatch(message('!smeme', {
    media: { kind: 'audio', mimeType: 'audio/ogg', sizeBytes: 1 },
  }))
  assert.ok(harness.sent.some((e) => e.type === 'text' && /saudio/.test(e.text)))
  assert.equal(harness.sent.filter((e) => e.type !== 'text').length, 0)
})

test('handler smeme video rusak: error jujur, tidak ada stiker polos terkirim', async () => {
  const harness = createHarness({
    media: { kind: 'video', mimeType: 'video/mp4', data: new Uint8Array(Buffer.from('bukan video')) },
  })
  await harness.commands.dispatch(message('!smeme atas | bawah', {
    media: { kind: 'video', mimeType: 'video/mp4', sizeBytes: 11 },
  }))
  assert.equal(harness.sent.filter((e) => e.type === 'media').length, 0)
  assert.ok(harness.sent.some((e) => e.type === 'text' && /belum berhasil dibuat/.test(e.text)))
})
