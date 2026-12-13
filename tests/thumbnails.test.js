import assert from 'node:assert/strict'
import { test } from 'node:test'
import pino from 'pino'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { utilityPlugin } from '../dist/framework/plugins/utility.js'
import { createArcadePlugin } from '../dist/framework/plugins/arcade.js'
import { MsgBuilder } from '../dist/framework/msg-builder.js'
import {
  loadCommandThumbnail,
  resetCommandThumbnailsForTests,
} from '../dist/framework/command-thumbnails.js'

const logger = pino({ level: 'silent' })
const GROUP = '120363000000000099@g.us'
let seq = 0

function socketWhatsapp() {
  const whatsapp = {
    isConnected: true,
    userJid: '628000000000@s.whatsapp.net',
    sent: [],
    relayed: [],
    socket: {
      user: { id: '628000000000@s.whatsapp.net' },
      logger: { warn() {} },
      ev: { on() {}, off() {} },
      async waUploadToServer() {
        return { mediaUrl: 'https://example.invalid/thumb', directPath: '/v/thumb' }
      },
      async relayMessage(jid, msg, options) {
        whatsapp.relayed.push({ jid, msg, options })
      },
    },
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text, options) {
      whatsapp.sent.push({ remoteJid, text, options })
    },
    async sendMedia(remoteJid, payload) {
      whatsapp.sent.push({ remoteJid, media: payload })
    },
    getDisplayName() { return undefined },
    async start() {},
    async close() {},
  }
  return whatsapp
}

function message(text) {
  seq += 1
  return {
    id: `thumb-${seq}`,
    remoteJid: GROUP,
    senderJid: `6281200000${String(seq).padStart(3, '0')}@s.whatsapp.net`,
    text,
    timestamp: Date.now(),
    fromMe: false,
  }
}

function utilityRegistry(whatsapp, donators) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  services.register({
    name: 'quota',
    isDonator: () => false,
    getTier: () => 'free',
    listDonators: () => donators,
  })
  const config = { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: '628999999999@s.whatsapp.net' }
  const registry = new CommandRegistry(config, logger, whatsapp, services, events, undefined, [])
  utilityPlugin.load?.({ logger, config, events, commands: registry, services })
  return registry
}

function arcadeRegistry(whatsapp, leaderboard) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const fakeService = {
    name: 'arcade',
    whatsapp: undefined,
    setWerewolfPacingManaged() {},
    setTimeoutBroadcastHandler() {},
    getActiveSession: () => undefined,
    getLeaderboard: () => leaderboard,
  }
  const config = { commandPrefix: '!', defaultCooldownMs: 0 }
  const registry = new CommandRegistry(config, logger, whatsapp, services, events, undefined, [])
  const plugin = createArcadePlugin(whatsapp, { service: fakeService })
  plugin.load?.({ logger, config, events, commands: registry, services })
  return registry
}

function interactiveOf(whatsapp, index = 0) {
  const relayed = whatsapp.relayed[index]
  assert.ok(relayed, 'pesan interaktif harus ter-relay')
  const interactive = relayed.msg.interactiveMessage
  assert.ok(interactive, 'payload harus interactiveMessage')
  return interactive
}

function buttonIds(interactive) {
  return (interactive.nativeFlowMessage?.buttons ?? []).map((btn) => {
    try { return JSON.parse(btn.buttonParamsJson) } catch { return {} }
  })
}

function assertHeaderImage(interactive) {
  assert.equal(interactive.header?.hasMediaAttachment, true)
  assert.ok(interactive.header?.imageMessage, 'header harus membawa imageMessage thumbnail')
}

test('aset thumbnail donasi/arcade/listdonatur termuat sebagai JPEG', async () => {
  resetCommandThumbnailsForTests()
  for (const name of ['donasi', 'arcade', 'listdonatur']) {
    const bytes = await loadCommandThumbnail(name)
    assert.ok(bytes, `thumbnail ${name} harus ada`)
    assert.ok(bytes.length > 100_000, `thumbnail ${name} terlalu kecil: ${bytes.length}`)
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
  }
})

test('!donasi membawa header thumbnail dan tombol lama tetap utuh', async () => {
  resetCommandThumbnailsForTests()
  const whatsapp = socketWhatsapp()
  const registry = utilityRegistry(whatsapp, [])
  await registry.dispatch(message('!donasi'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Donasi Allyssea/)
  const params = buttonIds(interactive)
  assert.ok(params.some((p) => p.copy_code), 'tombol salin nomor harus tetap ada')
  assert.ok(params.some((p) => p.id === '!report'), 'tombol kirim bukti harus tetap ada')
  assert.ok(params.some((p) => p.id === '!listdonatur'), 'tombol hall of fame harus tetap ada')
})

test('!listdonatur membawa header thumbnail, tombol donasi, dan mentions utuh', async () => {
  resetCommandThumbnailsForTests()
  const donators = [
    { userJid: '628111111111@s.whatsapp.net', tier: 'donator', notes: undefined, createdAt: 1730000000000 },
    { userJid: '628222222222@s.whatsapp.net', tier: 'donator', notes: undefined, createdAt: 1731000000000 },
  ]
  const whatsapp = socketWhatsapp()
  const registry = utilityRegistry(whatsapp, donators)
  await registry.dispatch(message('!listdonatur'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Hall of Fame Donatur/)
  assert.match(interactive.body.text, /@628111111111/)
  assert.deepEqual(
    [...(interactive.contextInfo?.mentionedJid ?? [])],
    donators.map((d) => d.userJid),
  )
  const params = buttonIds(interactive)
  assert.ok(params.some((p) => p.id === '!donasi'))
  assert.ok(params.some((p) => p.id === '!menu'))
})

test('!listdonatur kosong tetap bertombol dengan header thumbnail', async () => {
  resetCommandThumbnailsForTests()
  const whatsapp = socketWhatsapp()
  const registry = utilityRegistry(whatsapp, [])
  await registry.dispatch(message('!listdonatur'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Belum ada donatur/)
  assert.ok(buttonIds(interactive).some((p) => p.id === '!donasi'))
})

test('!arcadelb membawa header thumbnail, template leaderboard, dan mentions utuh', async () => {
  resetCommandThumbnailsForTests()
  const leaderboard = [
    { userJid: '628333333333@s.whatsapp.net', displayName: 'Andi', totalScore: 120, totalWins: 3, totalGames: 5 },
    { userJid: '628444444444@s.whatsapp.net', displayName: 'Budi', totalScore: 90, totalWins: 2, totalGames: 4 },
  ]
  const whatsapp = socketWhatsapp()
  const registry = arcadeRegistry(whatsapp, leaderboard)
  await registry.dispatch(message('!arcadelb'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Arcade Leaderboard/)
  assert.match(interactive.body.text, /@628333333333/)
  assert.deepEqual(
    [...(interactive.contextInfo?.mentionedJid ?? [])],
    leaderboard.map((e) => e.userJid),
  )
  const params = buttonIds(interactive)
  assert.ok(params.some((p) => p.id === '!arcadelb'))
  assert.ok(params.some((p) => p.id === '!arcade panduan'))
})

test('!arcade panduan membuka hub panduan bertombol daftar game', async () => {
  resetCommandThumbnailsForTests()
  const whatsapp = socketWhatsapp()
  const registry = arcadeRegistry(whatsapp, [])
  await registry.dispatch(message('!arcade panduan'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Panduan Arcade/)
  const params = buttonIds(interactive)
  const list = params.find((p) => Array.isArray(p.sections))
  assert.ok(list, 'hub panduan harus membawa daftar pilihan game')
  const rowIds = list.sections.flatMap((s) => s.rows.map((r) => r.id))
  assert.ok(rowIds.includes('!wordle panduan'))
  assert.ok(rowIds.includes('!werewolf panduan'))
  assert.equal(rowIds.length, 7)
  assert.ok(params.some((p) => p.id === '!arcadelb'))
})

test('panduan game (!wordle panduan) membawa header thumbnail arcade', async () => {
  resetCommandThumbnailsForTests()
  const whatsapp = socketWhatsapp()
  const registry = arcadeRegistry(whatsapp, [])
  await registry.dispatch(message('!wordle panduan'))
  const interactive = interactiveOf(whatsapp)
  assertHeaderImage(interactive)
  assert.match(interactive.body.text, /Panduan Wordle/)
  assert.ok(buttonIds(interactive).some((p) => p.id === '!arcade panduan'))
})

test('aset thumbnail hilang: pesan tetap terkirim bertombol tanpa header, mentions utuh', async () => {
  resetCommandThumbnailsForTests({ donasi: undefined, arcade: undefined, listdonatur: undefined })
  try {
    const donators = [
      { userJid: '628555555555@s.whatsapp.net', tier: 'donator', notes: undefined, createdAt: 1730000000000 },
    ]
    const waUtility = socketWhatsapp()
    const utility = utilityRegistry(waUtility, donators)
    await utility.dispatch(message('!donasi'))
    await utility.dispatch(message('!listdonatur'))
    assert.equal(waUtility.relayed.length, 2)
    for (const relayed of waUtility.relayed) {
      const interactive = relayed.msg.interactiveMessage
      assert.ok(!interactive.header?.imageMessage, 'tanpa aset tidak boleh ada header gambar')
      assert.ok((interactive.nativeFlowMessage?.buttons ?? []).length > 0)
    }
    assert.deepEqual(
      [...(waUtility.relayed[1].msg.interactiveMessage.contextInfo?.mentionedJid ?? [])],
      ['628555555555@s.whatsapp.net'],
    )

    const leaderboard = [
      { userJid: '628666666666@s.whatsapp.net', displayName: 'Citra', totalScore: 10, totalWins: 1, totalGames: 1 },
    ]
    const waArcade = socketWhatsapp()
    const arcade = arcadeRegistry(waArcade, leaderboard)
    await arcade.dispatch(message('!arcade'))
    const interactive = interactiveOf(waArcade)
    assert.ok(!interactive.header?.imageMessage)
    assert.deepEqual(
      [...(interactive.contextInfo?.mentionedJid ?? [])],
      ['628666666666@s.whatsapp.net'],
    )
  } finally {
    resetCommandThumbnailsForTests()
  }
})

test('MsgBuilder fallback teks tetap membawa mentions', async () => {
  const sent = []
  const transport = {
    isConnected: false,
    async sendText(jid, text, options) { sent.push({ jid, text, options }) },
  }
  await MsgBuilder.to(GROUP)
    .text('Halo @628777777777', { mentions: ['628777777777@s.whatsapp.net'] })
    .button({ type: 'reply', id: '!menu', text: 'Menu' })
    .send(transport)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].options?.mentions, ['628777777777@s.whatsapp.net'])
})
