import assert from 'node:assert/strict'
import { test } from 'node:test'
import pino from 'pino'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { readFileSync } from 'node:fs'
import {
  createMenuPlugin,
  menuPlugin,
  MENU_GREETING_COOLDOWN_MS,
  MENU_GREETING_PLAIN_TEXT,
  MENU_GREETING_SCRIPT,
  MENU_LOADING_MIN_ANIMATION_MS,
  MENU_LOADING_PROGRESS_INTERVAL_MS,
  MENU_LOADING_TEXT,
  MENU_READY_TEXT,
  menuLoadingProgressText,
} from '../dist/framework/plugins/menu.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

function fakeWhatsapp({ media = false, mediaFailure = false } = {}) {
  const transport = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent: [],
    media: [],
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) },
    async start() {},
    async close() {},
  }
  if (media) {
    transport.sendMedia = async function sendMedia(remoteJid, payload) {
      this.media.push({ remoteJid, payload })
      if (mediaFailure) throw new Error('media transport unavailable')
    }
  }
  return transport
}

function socketWhatsapp(configOverrides = {}) {
  const relayed = []
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent: [],
    relayed,
    socket: {
      user: { id: 'bot@s.whatsapp.net' },
      logger: { warn() {} },
      async relayMessage(jid, msg, options) {
        relayed.push({ jid, msg, options })
      },
    },
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) },
  }
  const { registry } = createRegistry(whatsapp, undefined, configOverrides)
  return { whatsapp, registry, relayed }
}

function message(id, remoteJid, text, options = {}) {
  return { id, remoteJid, text, timestamp: Date.now(), fromMe: false, ...options }
}

function createRegistry(whatsapp, prefixResolver, configOverrides = {}, plugin = menuPlugin) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const effectiveConfig = { ...config, ...configOverrides }
  const registry = new CommandRegistry(effectiveConfig, logger, whatsapp, services, events, undefined, [], prefixResolver)
  plugin.load?.({ logger, config: effectiveConfig, events, commands: registry, services })
  return { registry }
}

function registerCommand(registry, name, category, description = `${name} description`, options = {}) {
  registry.register({ name, category, description, handler: async () => {}, ...options })
}

test('!menu mengirim satu thumbnail dengan biodata dan ringkasan kategori menu', async () => {
  const whatsapp = fakeWhatsapp({ media: true })
  const { registry } = createRegistry(whatsapp, undefined, { botOwnerJid: '628123456789@s.whatsapp.net' })
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('menu-main', '120363012345678901@g.us', '!menu'))

  assert.equal(whatsapp.media.length, 1)
  assert.equal(whatsapp.sent.length, 0)
  assert.equal(whatsapp.media[0].payload.kind, 'image')
  assert.equal(whatsapp.media[0].payload.mimeType, 'image/jpeg')
  assert.ok(whatsapp.media[0].payload.data.length > 1000)
  assert.match(whatsapp.media[0].payload.caption, /`Allybot Menu`/)
  assert.match(whatsapp.media[0].payload.caption, /Nama : \*Allybot\*/)
  assert.match(whatsapp.media[0].payload.caption, /ALAT BANTU/)
  assert.doesNotMatch(whatsapp.media[0].payload.caption, /DEVELOPER/)
})

test('!menu fallback ke satu pesan teks jika thumbnail tidak tersedia atau gagal', async () => {
  const unavailableWhatsapp = fakeWhatsapp()
  const { registry: unavailableRegistry } = createRegistry(unavailableWhatsapp)
  registerCommand(unavailableRegistry, 'ping', 'general')
  await unavailableRegistry.dispatch(message('text-menu', '120363012345678902@g.us', '!menu'))
  assert.equal(unavailableWhatsapp.sent.length, 1)
  assert.match(unavailableWhatsapp.sent[0].text, /`Allybot Menu`/)
  assert.match(unavailableWhatsapp.sent[0].text, /ALAT BANTU/)

  const failedWhatsapp = fakeWhatsapp({ media: true, mediaFailure: true })
  const { registry: failedRegistry } = createRegistry(failedWhatsapp)
  registerCommand(failedRegistry, 'ping', 'general')
  await failedRegistry.dispatch(message('failed-menu', '120363012345678903@g.us', '!menu'))
  assert.equal(failedWhatsapp.media.length, 1)
  assert.equal(failedWhatsapp.sent.length, 1)
  assert.match(failedWhatsapp.sent[0].text, /`Allybot Menu`/)
})

test('navigasi kategori angka & nama menampilkan submenu dengan deskripsi dan info nomor tidak valid', async () => {
  const whatsapp = fakeWhatsapp()
  const { registry } = createRegistry(whatsapp)
  registerCommand(registry, 'groupinfo', 'group', 'Show group information')
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('main', '120363012345678904@g.us', '!menu'))
  assert.match(whatsapp.sent[0].text, /\[1\] 👥 GROUP/)
  assert.match(whatsapp.sent[0].text, /\[2\] 🧰 ALAT BANTU/)

  await registry.dispatch(message('first-submenu', '120363012345678904@g.us', '!menu 1'))
  assert.match(whatsapp.sent[1].text, /GROUP/)
  assert.match(whatsapp.sent[1].text, /!groupinfo/)
  assert.doesNotMatch(whatsapp.sent[1].text, /!ping/)

  await registry.dispatch(message('second-submenu', '120363012345678904@g.us', '!menu 2'))
  assert.match(whatsapp.sent[2].text, /ALAT BANTU/)
  assert.match(whatsapp.sent[2].text, /!ping/)

  await registry.dispatch(message('unknown-keyword', '120363012345678904@g.us', '!menu unknowncat'))
  assert.match(whatsapp.sent[3].text, /tidak ditemukan/)

  await registry.dispatch(message('out-of-range', '120363012345678904@g.us', '!menu 99'))
  assert.match(whatsapp.sent[4].text, /Kategori nomor \*99\* tidak ditemukan/)
})

test('kategori privileged tidak tampil untuk member dan tampil untuk owner', async () => {
  const memberWhatsapp = fakeWhatsapp()
  const { registry: memberRegistry } = createRegistry(memberWhatsapp)
  registerCommand(memberRegistry, 'developer-help', 'developer')
  registerCommand(memberRegistry, 'owner-help', 'owner')
  await memberRegistry.dispatch(message('member-menu', 'member@s.whatsapp.net', '!menu'))
  assert.doesNotMatch(memberWhatsapp.sent[0].text, /DEVELOPER/)
  assert.doesNotMatch(memberWhatsapp.sent[0].text, /OWNER/)

  const ownerWhatsapp = fakeWhatsapp()
  const { registry: ownerRegistry } = createRegistry(ownerWhatsapp, undefined, { botOwnerJid: 'owner@s.whatsapp.net' })
  registerCommand(ownerRegistry, 'developer-help', 'developer')
  registerCommand(ownerRegistry, 'owner-help', 'owner')
  await ownerRegistry.dispatch(message('owner-menu', 'owner@s.whatsapp.net', '!menu', { senderJid: 'owner@s.whatsapp.net' }))
  assert.match(ownerWhatsapp.sent[0].text, /DEVELOPER/)
  assert.match(ownerWhatsapp.sent[0].text, /OWNER/)
  await ownerRegistry.dispatch(message('owner-developer', 'owner@s.whatsapp.net', '!menu 1', { senderJid: 'owner@s.whatsapp.net' }))
  assert.match(ownerWhatsapp.sent[1].text, /DEVELOPER/)
})

test('kategori admin/moderasi hanya tampil untuk admin grup dan disembunyikan untuk member biasa', async () => {
  const groupJid = '1203630123456789@g.us'
  const memberJid = 'member@s.whatsapp.net'
  const adminJid = 'admin@s.whatsapp.net'
  const groupMetadata = {
    jid: groupJid,
    subject: 'Test Group',
    participants: [
      { jid: memberJid, role: 'member' },
      { jid: adminJid, role: 'admin' },
    ],
  }
  const whatsapp = {
    ...fakeWhatsapp(),
    async getGroupMetadata(jid) {
      if (jid === groupJid) return groupMetadata
      throw new Error('Group not found')
    },
  }
  const { registry } = createRegistry(whatsapp)
  registerCommand(registry, 'kick', 'moderation', 'Keluarkan member', { permission: 'group.admin' })
  registerCommand(registry, 'ping', 'general', 'Check latency')

  await registry.dispatch({ id: 'm-1', remoteJid: groupJid, senderJid: memberJid, text: '!menu', timestamp: Date.now(), fromMe: false })
  assert.doesNotMatch(whatsapp.sent.at(-1)?.text ?? '', /PENGURUS/)

  await registry.dispatch({ id: 'm-2', remoteJid: groupJid, senderJid: adminJid, text: '!menu', timestamp: Date.now(), fromMe: false })
  assert.match(whatsapp.sent.at(-1)?.text ?? '', /PENGURUS/)
})

test('menu mengikuti effective prefix tanpa mengandalkan nama kategori', async () => {
  const whatsapp = fakeWhatsapp()
  const { registry } = createRegistry(whatsapp, (incomingMessage, _services, fallback) => (
    incomingMessage.remoteJid.endsWith('@g.us') ? '##' : fallback
  ))
  registerCommand(registry, 'ping', 'general')

  await registry.dispatch(message('custom-menu', '120363012345678906@g.us', '##menu'))
  assert.match(whatsapp.sent[0].text, /`Allybot Menu`/)
  assert.match(whatsapp.sent[0].text, /Nama : \*Allybot\*/)

  await registry.dispatch(message('custom-submenu', '120363012345678906@g.us', '##menu 1'))
  assert.match(whatsapp.sent[1].text, /##ping/)
})

test('!menu utama menampilkan bar berjejer: Daftar Menu, Chat Owner & Grup Official Allyssea', async () => {
  const { registry, relayed } = socketWhatsapp({
    botOwnerJid: '6283197859955@s.whatsapp.net',
    officialOocInviteLink: 'https://chat.whatsapp.com/TestInvite123',
  })
  registerCommand(registry, 'ping', 'general', 'Check bot latency')
  await registry.dispatch(message('interactive-menu', '120363012345678907@g.us', '!menu'))

  assert.equal(relayed.length, 1)
  const im = relayed[0].msg.interactiveMessage
  assert.ok(im)
  assert.match(im.body?.text, /`Allybot Menu`/)
  assert.doesNotMatch(im.body?.text, /Daftar Kategori/)
  const buttons = im.nativeFlowMessage?.buttons ?? []
  assert.equal(buttons.length, 3)
  assert.deepEqual(buttons.map((b) => b.name), ['single_select', 'cta_url', 'cta_url'])
  const listParams = JSON.parse(buttons[0]?.buttonParamsJson ?? '{}')
  assert.equal(listParams.title, '📋 Daftar Menu')
  assert.equal(listParams.sections.length, 2)
  assert.equal(JSON.parse(buttons[1]?.buttonParamsJson ?? '{}').display_text, '👤 Chat Owner')
  assert.equal(JSON.parse(buttons[1]?.buttonParamsJson ?? '{}').url, 'https://wa.me/6283197859955')
  assert.equal(JSON.parse(buttons[2]?.buttonParamsJson ?? '{}').display_text, '💬 Grup Official Allyssea')
  assert.equal(JSON.parse(buttons[2]?.buttonParamsJson ?? '{}').url, 'https://chat.whatsapp.com/TestInvite123')
})

test('!menu tanpa officialOocInviteLink dan botOwnerJid tidak memasang tombol cta_url mati', async () => {
  const { registry, relayed } = socketWhatsapp({ botOwnerJid: '', officialOocInviteLink: '' })
  registerCommand(registry, 'ping', 'general', 'Check bot latency')
  await registry.dispatch(message('interactive-menu-no-url', '120363012345678908@g.us', '!menu'))

  assert.equal(relayed.length, 1)
  const buttons = relayed[0].msg.interactiveMessage?.nativeFlowMessage?.buttons ?? []
  assert.deepEqual(buttons.map((b) => b.name), ['single_select'])
})

test('!menu <category> menampilkan deskripsi singkat per command, list ganti kategori & tombol Menu Utama', async () => {
  const { registry, relayed } = socketWhatsapp()
  registerCommand(registry, 'ping', 'general', 'Check bot latency')
  await registry.dispatch(message('submenu-rich', '120363012345678905@g.us', '!menu 1'))

  assert.equal(relayed.length, 1)
  const im = relayed[0].msg.interactiveMessage
  assert.ok(im)
  assert.match(im.body?.text, /ALAT BANTU/)
  assert.match(im.body?.text, /perintah tersedia/)
  assert.match(im.body?.text, /!ping/)
  assert.match(im.body?.text, /_.*_/)
  assert.match(im.body?.text, /╔═◆ \*Menu ALAT BANTU\* ◆═╗/)
  assert.match(im.body?.text, /\*© Allyssea Roleplay Community\*/)
  assert.doesNotMatch(im.body?.text, /Versi :/)

  const buttons = im.nativeFlowMessage?.buttons ?? []
  assert.deepEqual(buttons.map((b) => b.name), ['single_select', 'quick_reply'])
  assert.equal(JSON.parse(buttons[0]?.buttonParamsJson ?? '{}').title, '📋 Ganti Kategori')
  assert.equal(JSON.parse(buttons[1]?.buttonParamsJson ?? '{}').display_text, '⬅️ Menu Utama')
  assert.equal(JSON.parse(buttons[1]?.buttonParamsJson ?? '{}').id, '!menu')
})

test('!menu <kata kunci> mencari command sesuai deskripsi dan izin user dengan tombol Menu Utama', async () => {
  const { registry, relayed } = socketWhatsapp()
  registerCommand(registry, 'image', 'general', 'Cari gambar keren dari internet')
  registerCommand(registry, 'kick', 'moderation', 'Keluarkan member', { permission: 'group.admin' })

  await registry.dispatch(message('search-menu', '120363012345678909@g.us', '!menu gambar'))

  assert.equal(relayed.length, 1)
  const im = relayed[0].msg.interactiveMessage
  assert.match(im.body?.text, /Hasil Pencarian/)
  assert.match(im.body?.text, /!image/)
  const buttons = im.nativeFlowMessage?.buttons ?? []
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0]?.name, 'quick_reply')
  assert.equal(JSON.parse(buttons[0]?.buttonParamsJson ?? '{}').id, '!menu')

  // Member biasa tidak boleh melihat command admin via keyword search
  await registry.dispatch(message('search-admin-blocked', '120363012345678909@g.us', '!menu keluarkan', { senderJid: 'member@s.whatsapp.net' }))
  const imBlocked = relayed[1].msg.interactiveMessage
  assert.match(imBlocked.body?.text, /tidak ditemukan/i)
  assert.doesNotMatch(imBlocked.body?.text, /!kick/)
})


// --- Paket menu: thumbnail CHLONA 1.0 + loading + sambutan suara ---

function loadingWhatsapp({ loadingFails = false } = {}) {
  const events = []
  let seq = 0
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent: [],
    media: [],
    events,
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) {
      events.push({ type: 'text', remoteJid, text, at: Date.now() })
      whatsapp.sent.push({ remoteJid, text })
      if (loadingFails && text === MENU_LOADING_TEXT) throw new Error('loading send failed')
      seq += 1
      return { id: `loading-${seq}`, remoteJid, fromMe: true }
    },
    async editText(remoteJid, key, text) {
      events.push({ type: 'edit', remoteJid, key, text, at: Date.now() })
    },
    async deleteMessage(remoteJid, key) {
      events.push({ type: 'delete', remoteJid, key, at: Date.now() })
    },
    async sendMedia(remoteJid, payload) {
      events.push({ type: 'media', remoteJid, payload, at: Date.now() })
      whatsapp.media.push({ remoteJid, payload })
    },
    async start() {},
    async close() {},
  }
  return whatsapp
}

// Urutan edit progress lengkap animasi natural: bertahap 20..100,
// tidak pernah melompat dari 0% langsung 100%.
const FULL_PROGRESS_EDITS = [20, 40, 60, 80, 100].map((percent) => menuLoadingProgressText(percent))
function editTexts(whatsapp) {
  return whatsapp.events.filter((e) => e.type === 'edit').map((e) => e.text)
}

function greetingSpeech() {
  return {
    audioData: new Uint8Array([1, 2, 3, 4]),
    mimeType: 'audio/ogg; codecs=opus',
    waveform: new Uint8Array(64),
    fromCache: false,
    provider: 'fish',
    fallbackUsed: false,
    durationSeconds: 9,
  }
}

test('thumbnail menu adalah JPEG 1920x1080 yang ringan', () => {
  const data = readFileSync(new URL('../assets/allybot-menu-thumbnail.jpg', import.meta.url))
  assert.deepEqual([...data.subarray(0, 3)], [0xff, 0xd8, 0xff])
  assert.ok(data.length > 100_000 && data.length < 1_000_000, `ukuran thumbnail wajar: ${data.length}`)
  // Parse dimensi dari segmen SOF JPEG.
  let offset = 2
  let dims
  while (offset < data.length - 9) {
    assert.equal(data[offset], 0xff)
    const marker = data[offset + 1]
    const length = data.readUInt16BE(offset + 2)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      dims = { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) }
      break
    }
    offset += 2 + length
  }
  assert.deepEqual(dims, { width: 1920, height: 1080 })
})

test('naskah sambutan menu persis yang disetujui, tag Fish tidak mengubah kata', () => {
  assert.equal(
    MENU_GREETING_PLAIN_TEXT,
    'Halo, selamat datang di Allybot. Aku Chlona, asistenmu di Allyssea. Semua fiturnya sudah kubukakan di menu ini — tinggal pilih kategorinya, atau panggil aku langsung kalau butuh bantuan. Selamat menjelajah, ya.',
  )
  assert.equal(MENU_GREETING_SCRIPT.replace(/\[[^\]]*\]\s*/g, ''), MENU_GREETING_PLAIN_TEXT)
})

test('menu utama: loading 0% -> bar 100% + menu thumbnail -> loading diedit siap -> VN sambutan', async () => {
  const whatsapp = loadingWhatsapp()
  let synthCalls = 0
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async (script) => {
      synthCalls += 1
      assert.equal(script, MENU_GREETING_SCRIPT)
      return greetingSpeech()
    },
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('menu-loading-main', '120363012345678910@g.us', '!menu'))

  // Render cepat tetap animasi bertahap penuh 20->100 (durasi minimum
  // natural), lalu penanda siap sesudah menu, VN terakhir.
  assert.equal(whatsapp.events[0].text, MENU_LOADING_TEXT)
  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
  assert.deepEqual(whatsapp.media.map((m) => m.payload.kind), ['image', 'audio'])
  const imageAt = whatsapp.events.findIndex((e) => e.type === 'media' && e.payload.kind === 'image')
  const readyAt = whatsapp.events.findIndex((e) => e.type === 'edit' && e.text === MENU_READY_TEXT)
  assert.ok(imageAt < readyAt, 'menu terkirim sebelum penanda siap')
  assert.equal(whatsapp.events.at(-1).payload.kind, 'audio')
  assert.equal(whatsapp.events.find((e) => e.type === 'edit').key.id, 'loading-1')
  const vn = whatsapp.media.at(-1).payload
  assert.equal(vn.ptt, true)
  assert.equal(vn.mimeType, 'audio/ogg; codecs=opus')
  assert.deepEqual([...vn.data], [1, 2, 3, 4])
  assert.equal(synthCalls, 1)
})

test('submenu: loading 0% -> bar 100% + submenu -> loading diedit siap, tanpa VN sambutan', async () => {
  const whatsapp = loadingWhatsapp()
  let synthCalls = 0
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => { synthCalls += 1; return greetingSpeech() },
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('menu-loading-sub', '120363012345678911@g.us', '!menu 1'))

  assert.equal(whatsapp.events[0].text, MENU_LOADING_TEXT)
  assert.ok(whatsapp.events.some((e) => e.type === 'text' && /ALAT BANTU/.test(e.text)), 'submenu terkirim')
  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
  assert.equal(whatsapp.media.length, 0)
  assert.equal(synthCalls, 0)
})

test('sambutan: cache audio sekali generate + cooldown 10 menit per chat', async () => {
  const whatsapp = loadingWhatsapp()
  let synthCalls = 0
  let clock = 1_000_000
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    now: () => clock,
    synthesizeGreeting: async () => { synthCalls += 1; return greetingSpeech() },
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general')
  const audioCount = () => whatsapp.media.filter((m) => m.payload.kind === 'audio').length

  await registry.dispatch(message('greet-1', '120363012345678920@g.us', '!menu'))
  assert.equal(audioCount(), 1)

  // Chat sama dalam cooldown: menu tetap keluar, VN tidak diulang.
  await registry.dispatch(message('greet-2', '120363012345678920@g.us', '!menu'))
  assert.equal(audioCount(), 1)

  // Chat lain tidak ikut cooldown chat pertama.
  await registry.dispatch(message('greet-3', '120363012345678921@g.us', '!menu'))
  assert.equal(audioCount(), 2)

  // Lewat jendela cooldown: VN boleh lagi, audio tetap dari cache.
  clock += MENU_GREETING_COOLDOWN_MS + 1
  await registry.dispatch(message('greet-4', '120363012345678920@g.us', '!menu'))
  assert.equal(audioCount(), 3)
  assert.equal(synthCalls, 1)
})

test('gagal TTS sambutan tidak menggagalkan menu', async () => {
  const whatsapp = loadingWhatsapp()
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => { throw new Error('fish down') },
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general')

  await registry.dispatch(message('greet-fail', '120363012345678912@g.us', '!menu'))

  assert.deepEqual(whatsapp.media.map((m) => m.payload.kind), ['image'])
  assert.equal(whatsapp.events.at(-1).text, MENU_READY_TEXT)
})

test('gagal kirim loading tidak menggagalkan menu dan VN', async () => {
  const whatsapp = loadingWhatsapp({ loadingFails: true })
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general')

  const startedAt = Date.now()
  await registry.dispatch(message('loading-fail', '120363012345678913@g.us', '!menu'))
  // Loading gagal terkirim: tidak ada animasi terlihat, menu tidak
  // ditahan durasi minimum animasi.
  assert.ok(Date.now() - startedAt < 500, 'menu tidak ditahan animasi tak terlihat')

  assert.deepEqual(whatsapp.media.map((m) => m.payload.kind), ['image', 'audio'])
  assert.equal(whatsapp.events.filter((e) => e.type === 'edit').length, 0)
})

// --- Progress bar loading menu ---

test('bentuk progress bar persis di tiap langkah, interval 250ms, durasi minimum 1.250ms', () => {
  assert.deepEqual(
    [0, 20, 40, 60, 80, 100].map((percent) => menuLoadingProgressText(percent)),
    [
      '⏳ Memuat menu… ▱▱▱▱▱ 0%',
      '⏳ Memuat menu… ▰▱▱▱▱ 20%',
      '⏳ Memuat menu… ▰▰▱▱▱ 40%',
      '⏳ Memuat menu… ▰▰▰▱▱ 60%',
      '⏳ Memuat menu… ▰▰▰▰▱ 80%',
      '⏳ Memuat menu… ▰▰▰▰▰ 100%',
    ],
  )
  assert.equal(MENU_LOADING_TEXT, menuLoadingProgressText(0))
  assert.equal(MENU_LOADING_PROGRESS_INTERVAL_MS, 250)
  assert.equal(MENU_LOADING_MIN_ANIMATION_MS, 1_250)
  assert.ok(MENU_LOADING_MIN_ANIMATION_MS >= 1_200 && MENU_LOADING_MIN_ANIMATION_MS <= 1_600)
})

// Render diperlambat hermetik lewat cek kategori moderation yang menunggu
// metadata grup; animasi harus bergerak konkuren selama penantian itu.
function slowRenderWhatsapp({ progressEditFails = false } = {}) {
  const whatsapp = loadingWhatsapp()
  whatsapp.getGroupMetadata = async (jid) => {
    await new Promise((resolve) => setTimeout(resolve, 90))
    return {
      jid,
      ownerJid: 'owner@s.whatsapp.net',
      participants: [{ jid: 'member@s.whatsapp.net', role: 'member' }],
    }
  }
  if (progressEditFails) {
    whatsapp.editText = async (remoteJid, key, text) => {
      whatsapp.events.push({ type: 'edit', remoteJid, key, text, at: Date.now() })
      if (text.startsWith('⏳')) throw new Error('edit rate limited')
    }
  }
  return whatsapp
}

function slowRenderRegistry(whatsapp) {
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 10,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')
  registerCommand(registry, 'kick', 'moderation', 'Keluarkan member')
  return registry
}

test('render lambat: bar naik 20->80 selama render, lompat 100% saat selesai, final siap', async () => {
  const whatsapp = slowRenderWhatsapp()
  const registry = slowRenderRegistry(whatsapp)

  const startedAt = Date.now()
  await registry.dispatch(message('menu-progress-slow', '120363012345678930@g.us', '!menu 1', {
    senderJid: 'member@s.whatsapp.net',
  }))
  const elapsedMs = Date.now() - startedAt

  assert.equal(whatsapp.events[0].text, menuLoadingProgressText(0))
  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
  // Bar mentok 80% selama render: edit 80% mendarat sebelum submenu,
  // 100% baru sesudah render (~90ms) selesai, dan menu tidak ditahan
  // jeda animasi tambahan sesudahnya.
  const edit80At = whatsapp.events.findIndex((e) => e.type === 'edit' && e.text === menuLoadingProgressText(80))
  const submenuAt = whatsapp.events.findIndex((e) => e.type === 'text' && e.text !== MENU_LOADING_TEXT)
  assert.ok(edit80At !== -1 && submenuAt !== -1 && edit80At < submenuAt, '80% tampil sebelum menu')
  const edit100 = whatsapp.events.find((e) => e.type === 'edit' && e.text === menuLoadingProgressText(100))
  assert.ok(edit100.at - startedAt >= 80, `100% menunggu render selesai: ${edit100.at - startedAt}ms`)
  assert.ok(elapsedMs >= 85 && elapsedMs < 400, `tanpa jeda tambahan sesudah render: ${elapsedMs}ms`)
  assert.ok(
    whatsapp.events.some((e) => e.type === 'text' && e.text !== MENU_LOADING_TEXT),
    'submenu tetap terkirim',
  )
})

test('render cepat: animasi tetap bertahap penuh 20->100, berhenti sesudah final', async () => {
  const whatsapp = loadingWhatsapp()
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  const startedAt = Date.now()
  await registry.dispatch(message('menu-progress-fast', '120363012345678931@g.us', '!menu 1'))
  const elapsedMs = Date.now() - startedAt
  await new Promise((resolve) => setTimeout(resolve, 40))

  // Durasi minimum skala tes: 5 langkah x 5ms = 25ms walau render instan,
  // dan tidak ada langkah liar sesudah penanda final.
  assert.ok(elapsedMs >= 20, `durasi minimum animasi ditegakkan: ${elapsedMs}ms`)
  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
})

test('gagal edit progress menghentikan animasi, menu dan penanda final tetap terkirim', async () => {
  const whatsapp = slowRenderWhatsapp({ progressEditFails: true })
  const registry = slowRenderRegistry(whatsapp)

  await registry.dispatch(message('menu-progress-edit-fail', '120363012345678932@g.us', '!menu 1', {
    senderJid: 'member@s.whatsapp.net',
  }))

  // Satu percobaan edit progress saja (20%), tidak dihajar lagi; 100% pun
  // dilewati, tetapi penanda final tetap dicoba dan berhasil.
  assert.deepEqual(editTexts(whatsapp), [menuLoadingProgressText(20), MENU_READY_TEXT])
  assert.ok(
    whatsapp.events.some((e) => e.type === 'text' && e.text !== MENU_LOADING_TEXT),
    'submenu tetap terkirim',
  )
})

test('jalur help dan pencarian juga memakai animasi progress bar penuh', async () => {
  const whatsapp = loadingWhatsapp()
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('menu-progress-help', '120363012345678933@g.us', '!menu ping'))
  await registry.dispatch(message('menu-progress-search', '120363012345678933@g.us', '!menu pin'))

  assert.deepEqual(editTexts(whatsapp), [
    ...FULL_PROGRESS_EDITS, MENU_READY_TEXT,
    ...FULL_PROGRESS_EDITS, MENU_READY_TEXT,
  ])
  const bodies = whatsapp.sent.filter((entry) => entry.text !== MENU_LOADING_TEXT)
  assert.equal(bodies.length, 2)
  assert.ok(bodies.every((entry) => /ping/i.test(entry.text)))
})

test('timing default: bar bertahap tiap ~250ms, total animasi ~1,25 detik, menu sesudahnya', async () => {
  const whatsapp = loadingWhatsapp()
  // Tanpa injeksi interval: timing produksi persis yang dirasakan user.
  const plugin = createMenuPlugin({ synthesizeGreeting: async () => greetingSpeech() })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  const startedAt = Date.now()
  await registry.dispatch(message('menu-progress-default-timing', '120363012345678934@g.us', '!menu 1'))
  const elapsedMs = Date.now() - startedAt

  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
  // Render instan tetapi total tetap durasi minimum natural 1,2-1,6 detik
  // (slack atas untuk beban CI), tidak instan dan tidak terasa lambat.
  assert.ok(elapsedMs >= 1_200, `tidak instan 0->100: ${elapsedMs}ms`)
  assert.ok(elapsedMs <= 1_750, `tidak lebih dari ~1,6 detik: ${elapsedMs}ms`)
  const loadingAt = whatsapp.events[0].at
  const progressEdits = whatsapp.events.filter(
    (e) => e.type === 'edit' && FULL_PROGRESS_EDITS.includes(e.text),
  )
  let previousAt = loadingAt
  for (const edit of progressEdits) {
    const gapMs = edit.at - previousAt
    assert.ok(gapMs >= 180 && gapMs <= 450, `jeda antar-langkah ~250ms: ${gapMs}ms`)
    previousAt = edit.at
  }
  assert.ok(progressEdits.at(-1).at - loadingAt >= 1_150, '100% di langkah terakhir animasi')
  const submenuAt = whatsapp.events.findIndex((e) => e.type === 'text' && e.text !== MENU_LOADING_TEXT)
  const readyAt = whatsapp.events.findIndex((e) => e.type === 'edit' && e.text === MENU_READY_TEXT)
  assert.ok(submenuAt !== -1 && readyAt !== -1 && submenuAt < readyAt, 'menu sebelum penanda siap')
})

test('gagal edit saat render cepat: menu tidak ditahan sisa durasi animasi', async () => {
  const whatsapp = slowRenderWhatsapp({ progressEditFails: true })
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 50,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  const startedAt = Date.now()
  await registry.dispatch(message('menu-progress-edit-fail-fast', '120363012345678935@g.us', '!menu 1'))
  const elapsedMs = Date.now() - startedAt

  // Edit 20% gagal pada ~50ms: sisa animasi (minimum 250ms) dibatalkan,
  // menu + penanda final tetap terkirim jauh sebelum 250ms.
  assert.deepEqual(editTexts(whatsapp), [menuLoadingProgressText(20), MENU_READY_TEXT])
  assert.ok(
    whatsapp.events.some((e) => e.type === 'text' && e.text !== MENU_LOADING_TEXT),
    'submenu tetap terkirim',
  )
  assert.ok(elapsedMs < 200, `menu tidak ditahan animasi gagal: ${elapsedMs}ms`)
})

test('jalur fallback kategori tidak ditemukan juga memakai animasi penuh', async () => {
  const whatsapp = loadingWhatsapp()
  const plugin = createMenuPlugin({
    loadingProgressIntervalMs: 5,
    synthesizeGreeting: async () => greetingSpeech(),
  })
  const { registry } = createRegistry(whatsapp, undefined, {}, plugin)
  registerCommand(registry, 'ping', 'general', 'Check bot latency')

  await registry.dispatch(message('menu-progress-fallback', '120363012345678936@g.us', '!menu 99'))

  assert.deepEqual(editTexts(whatsapp), [...FULL_PROGRESS_EDITS, MENU_READY_TEXT])
  assert.ok(
    whatsapp.sent.some((entry) => /tidak ditemukan/.test(entry.text)),
    'pesan fallback terkirim',
  )
})
