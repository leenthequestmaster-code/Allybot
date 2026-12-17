import test from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { CommandDispatchDenied } from '../dist/framework/middleware.js'
import { describeDispatchFailure } from '../dist/services/allyssea-agent-service.js'
import { createFakeWhatsapp } from './helpers/fake-whatsapp.js'

// Fase 3 Wave 1 — A-M4: `CommandRegistry.dispatch` mengembalikan hasil nyata
// (bukan `ok:true` palsu) dan event per-dispatch terkorelasi via dispatchId.

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

function makeRegistry(options = {}) {
  const whatsapp = createFakeWhatsapp()
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const seen = { before: [], executed: [], failed: [], frameworkError: [] }
  events.on('command.before', (e) => seen.before.push(e))
  events.on('command.executed', (e) => seen.executed.push(e))
  events.on('command.failed', (e) => seen.failed.push(e))
  events.on('framework.error', (e) => seen.frameworkError.push(e))
  const registry = new CommandRegistry(
    options.config ?? config,
    logger,
    whatsapp,
    options.services ?? services,
    events,
    options.permissionResolver,
    options.extraMiddleware ?? [],
    options.prefixResolver,
  )
  return { whatsapp, events, services, seen, registry }
}

const msg = (overrides = {}) => ({
  id: 'm1',
  remoteJid: 'chat@s.whatsapp.net',
  senderJid: 'user@s.whatsapp.net',
  text: '!ping',
  timestamp: Date.now(),
  fromMe: false,
  ...overrides,
})

test('dispatch sukses mengembalikan ok + event before/executed terkorelasi satu dispatchId', async () => {
  const { seen, registry } = makeRegistry()
  registry.register({ name: 'ping', handler: async (ctx) => ctx.reply('pong') })

  const first = await registry.dispatch(msg())
  assert.equal(first.status, 'ok')
  assert.equal(first.command, 'ping')
  assert.equal(first.reason, undefined)
  assert.ok(typeof first.dispatchId === 'string' && first.dispatchId.length > 0)

  assert.equal(seen.before.length, 1)
  assert.equal(seen.executed.length, 1)
  assert.equal(seen.failed.length, 0)
  assert.equal(seen.before[0].dispatchId, first.dispatchId)
  assert.equal(seen.executed[0].dispatchId, first.dispatchId)
  assert.equal(seen.before[0].command, 'ping')

  // Dispatch kedua punya dispatchId berbeda (korelasi tidak tertukar).
  const second = await registry.dispatch(msg({ id: 'm2' }))
  assert.notEqual(second.dispatchId, first.dispatchId)
  assert.equal(seen.executed[1].dispatchId, second.dispatchId)
})

test('command gagal -> hasil gagal (bukan ok:true), fallback terkirim, event failed terkorelasi', async () => {
  const { whatsapp, seen, registry } = makeRegistry()
  registry.register({ name: 'boom', handler: async () => { throw new Error('kaboom') } })
  registry.register({
    name: 'partial-boom',
    handler: async (ctx) => { await ctx.reply('partial response'); throw new Error('after reply') },
  })

  const failed = await registry.dispatch(msg({ text: '!boom' }))
  assert.equal(failed.status, 'failed')
  assert.equal(failed.reason, 'handler-error')
  assert.equal(failed.command, 'boom')
  assert.deepEqual(whatsapp.sent, [
    { remoteJid: 'chat@s.whatsapp.net', text: 'Maaf, perintah tidak dapat diproses saat ini. Silakan coba lagi.' },
  ])
  assert.equal(seen.before.length, 1)
  assert.equal(seen.executed.length, 0)
  assert.equal(seen.failed.length, 1)
  assert.equal(seen.failed[0].dispatchId, failed.dispatchId)
  assert.equal(seen.frameworkError.length, 1)
  assert.equal(seen.frameworkError[0].source, 'command:boom')

  // Balasan parsial tetap satu (tidak ada fallback ganda).
  const partial = await registry.dispatch(msg({ id: 'm2', text: '!partial-boom' }))
  assert.equal(partial.status, 'failed')
  assert.deepEqual(whatsapp.sent.at(-1), { remoteJid: 'chat@s.whatsapp.net', text: 'partial response' })
  assert.equal(seen.failed[1].dispatchId, partial.dispatchId)
})

test('penolakan permission -> denied tanpa fallback ganda; error denial terkorelasi', async () => {
  const { whatsapp, seen, registry } = makeRegistry({ permissionResolver: () => false })
  registry.register({
    name: 'admin',
    permission: 'bot.owner',
    handler: async (ctx) => ctx.reply('secret'),
  })

  const result = await registry.dispatch(msg({ text: '!admin' }))
  assert.equal(result.status, 'denied')
  assert.equal(result.reason, 'permission')
  assert.equal(result.command, 'admin')
  // Tepat satu balasan penolakan — fallback generik TIDAK ikut terkirim.
  assert.deepEqual(whatsapp.sent, [
    { remoteJid: 'chat@s.whatsapp.net', text: 'Maaf, command ini hanya tersedia untuk owner Allybot.' },
  ])
  assert.equal(seen.executed.length, 0)
  assert.equal(seen.failed.length, 1)
  assert.equal(seen.failed[0].dispatchId, result.dispatchId)
  assert.ok(seen.failed[0].error instanceof CommandDispatchDenied)
  assert.equal(seen.frameworkError.length, 0)
})

test('penolakan validasi / cooldown / rate-limit -> denied dengan reason masing-masing', async () => {
  const { registry } = makeRegistry()
  registry.register({
    name: 'validated',
    validate: () => 'argumen kurang',
    handler: async (ctx) => ctx.reply('must not run'),
  })
  registry.register({
    name: 'cool',
    cooldownMs: 10_000,
    handler: async (ctx) => ctx.reply('cool ok'),
  })
  registry.register({ name: 'fast', handler: async (ctx) => ctx.reply('fast ok') })

  const invalid = await registry.dispatch(msg({ text: '!validated' }))
  assert.equal(invalid.status, 'denied')
  assert.equal(invalid.reason, 'validation')

  const firstCool = await registry.dispatch(msg({ id: 'c1', text: '!cool' }))
  assert.equal(firstCool.status, 'ok')
  const secondCool = await registry.dispatch(msg({ id: 'c2', text: '!cool' }))
  assert.equal(secondCool.status, 'denied')
  assert.equal(secondCool.reason, 'cooldown')

  // 15/menit: 15 pertama ok, ke-16 ditolak rate-limit.
  let last
  for (let i = 0; i < 16; i += 1) {
    last = await registry.dispatch(msg({ id: `r${i}`, senderJid: 'spammer@s.whatsapp.net', text: '!fast' }))
  }
  assert.equal(last.status, 'denied')
  assert.equal(last.reason, 'rate-limit')
})

test('penolakan scope/internal -> denied (dulu true palsu untuk scope)', async () => {
  const { whatsapp, registry } = makeRegistry()
  registry.register({ name: 'groupcmd', scope: 'group', handler: async () => {} })
  registry.register({ name: 'secret', scope: 'private', handler: async () => {} })
  registry.register({ name: 'inner', scope: 'internal', handler: async () => {} })

  const groupInDm = await registry.dispatch(msg({ remoteJid: '6281234567890@s.whatsapp.net', text: '!groupcmd' }))
  assert.equal(groupInDm.status, 'denied')
  assert.equal(groupInDm.reason, 'scope-group')

  const privateInGroup = await registry.dispatch(msg({ remoteJid: '120363012345678901@g.us', text: '!secret' }))
  assert.equal(privateInGroup.status, 'denied')
  assert.equal(privateInGroup.reason, 'scope-private')

  const before = whatsapp.sent.length
  const internal = await registry.dispatch(msg({ text: '!inner' }))
  assert.equal(internal.status, 'denied')
  assert.equal(internal.reason, 'scope-internal')
  assert.equal(whatsapp.sent.length, before, 'internal ditolak diam-diam tanpa balasan')
})

test('command tak dikenal -> not-found; pesan bukan command -> ignored', async () => {
  const { registry } = makeRegistry()
  registry.register({ name: 'ping', handler: async (ctx) => ctx.reply('pong') })

  const unknown = await registry.dispatch(msg({ text: '!nope' }))
  assert.equal(unknown.status, 'not-found')
  assert.equal(unknown.reason, 'unknown-command')
  assert.equal(unknown.command, undefined)

  const fromMe = await registry.dispatch(msg({ fromMe: true }))
  assert.equal(fromMe.status, 'ignored')
  assert.equal(fromMe.reason, 'from-me')

  const noPrefix = await registry.dispatch(msg({ text: 'hello' }))
  assert.equal(noPrefix.status, 'ignored')
  assert.equal(noPrefix.reason, 'no-prefix')

  const noText = await registry.dispatch(msg({ text: '' }))
  assert.equal(noText.status, 'ignored')
  assert.equal(noText.reason, 'no-text')
})

test('freshness kedaluwarsa -> ignored/stale; command segar -> ok', async () => {
  const { registry } = makeRegistry()
  registry.register({
    name: 'fresh-game',
    freshness: { maxAgeMs: 30_000 },
    handler: async (ctx) => ctx.reply('game moved'),
  })
  const now = Date.now()
  const stale = await registry.dispatch(msg({ text: '!fresh-game', timestamp: now - 45_000 }))
  assert.equal(stale.status, 'ignored')
  assert.equal(stale.reason, 'stale')
  const fresh = await registry.dispatch(msg({ id: 'm2', text: '!fresh-game', timestamp: now - 5_000 }))
  assert.equal(fresh.status, 'ok')
})

test('help eksplisit -> ok dengan reason help, handler tidak jalan', async () => {
  const { whatsapp, seen, registry } = makeRegistry()
  let executions = 0
  registry.register({
    name: 'google',
    handler: async () => { executions += 1 },
  })
  const result = await registry.dispatch(msg({ text: '!google help' }))
  assert.equal(result.status, 'ok')
  assert.equal(result.reason, 'help')
  assert.equal(executions, 0)
  assert.match(whatsapp.sent[0].text, /Bantuan Perintah: !google/)
  assert.equal(seen.executed.length, 1)
  assert.equal(seen.executed[0].dispatchId, result.dispatchId)
})

test('context policy silent / moderator_only / ooc_limited -> denied', async () => {
  const gatekeeper = (policy) => ({
    name: 'gatekeeper',
    initialize() {},
    getContextPolicy: () => policy,
    getGateMode: () => 'strict',
    getGroupKind: () => undefined,
  })
  const groupJid = '120363012345678901@g.us'

  for (const [policy, reason] of [
    ['silent', 'context-silent'],
    ['moderator_only', 'context-moderator-only'],
    ['ooc_limited', 'context-ooc-limited'],
  ]) {
    const services = new ServiceRegistry(logger)
    services.register(gatekeeper(policy))
    const { whatsapp, registry } = makeRegistry({ services })
    registry.register({ name: 'ping', handler: async (ctx) => ctx.reply('pong') })
    registry.register({ name: 'game', handler: async (ctx) => ctx.reply('game on') })
    // 'ping' ada di OOC_LIMITED_ALLOWED_COMMANDS, jadi untuk ooc_limited
    // pakai command yang tidak diizinkan ('game').
    const text = policy === 'ooc_limited' ? '!game' : '!ping'
    const result = await registry.dispatch(msg({ remoteJid: groupJid, text }))
    assert.equal(result.status, 'denied', policy)
    assert.equal(result.reason, reason, policy)
    assert.equal(whatsapp.sent.length, policy === 'ooc_limited' ? 1 : 0, policy)
  }
})

test('ooc_limited: command harian dasar diizinkan, game/downloader tetap ditolak', async () => {
  const gatekeeper = {
    name: 'gatekeeper',
    initialize() {},
    getContextPolicy: () => 'ooc_limited',
    getGateMode: () => 'strict',
    getGroupKind: () => undefined,
  }
  const services = new ServiceRegistry(logger)
  services.register(gatekeeper)
  const { whatsapp, registry } = makeRegistry({ services })
  const daily = [
    'spotify', 'vn', 'tts', 'sticker', 'saudio', 'smeme', 'potret', 'stikerchlona',
    'cuaca', 'sholat', 'doa', 'quran', 'kurs', 'time', 'date',
    'remind', 'reminder', 'remindlist', 'reminddel', 'wiki', 'translate', 'google',
  ]
  for (const name of daily) {
    registry.register({
      name,
      ...(name === 'spotify' ? { aliases: ['play', 'lagu'] } : {}),
      handler: async (ctx) => ctx.reply(name),
    })
  }
  for (const name of ['werewolf', 'arcade', 'chess', 'ytmp3', 'tik', 'dl']) {
    registry.register({ name, handler: async (ctx) => ctx.reply(name) })
  }
  const groupJid = '120363012345678901@g.us'
  let i = 0
  for (const name of daily) {
    const result = await registry.dispatch(msg({ id: `d${i}`, senderJid: `user${i++}@s.whatsapp.net`, remoteJid: groupJid, text: `!${name}` }))
    assert.equal(result.status, 'ok', name)
  }
  // Alias !play/!lagu ikut lolos karena nama terdaftarnya (spotify) diizinkan.
  for (const alias of ['play', 'lagu']) {
    const result = await registry.dispatch(msg({ id: `d${i}`, senderJid: `user${i++}@s.whatsapp.net`, remoteJid: groupJid, text: `!${alias}` }))
    assert.equal(result.status, 'ok', alias)
    assert.equal(result.command, 'spotify', alias)
  }
  for (const name of ['werewolf', 'arcade', 'chess', 'ytmp3', 'tik', 'dl']) {
    const result = await registry.dispatch(msg({ id: `d${i}`, senderJid: `user${i++}@s.whatsapp.net`, remoteJid: groupJid, text: `!${name}` }))
    assert.equal(result.status, 'denied', name)
    assert.equal(result.reason, 'context-ooc-limited', name)
  }
  // Teks penolakan menyebut command harian boleh, game/downloader ke Bot Room.
  const denial = whatsapp.sent.at(-1).text
  assert.match(denial, /command harian/)
  assert.match(denial, /Voice & Bot Room/)
})

test('describeDispatchFailure memetakan hasil nyata ke pesan tool (konsumen A-M4)', () => {
  const failed = describeDispatchFailure('pin', { status: 'failed', reason: 'handler-error', dispatchId: 'd1' })
  assert.match(failed, /pin.*gagal/i)
  const deniedPerm = describeDispatchFailure('kick', { status: 'denied', reason: 'permission', dispatchId: 'd2' })
  assert.match(deniedPerm, /kick.*izin/i)
  const deniedCool = describeDispatchFailure('cool', { status: 'denied', reason: 'cooldown', dispatchId: 'd3' })
  assert.match(deniedCool, /cool.*cooldown/i)
  const notFound = describeDispatchFailure('nope', { status: 'not-found', reason: 'unknown-command', dispatchId: 'd4' })
  assert.match(notFound, /nope.*tidak ditemukan/i)
  const ignored = describeDispatchFailure('x', { status: 'ignored', reason: 'stale', dispatchId: 'd5' })
  assert.match(ignored, /x.*tidak dapat dijalankan/i)
})
