import test from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { ChatHistoryService } from '../dist/services/chat-history-service.js'
import { diagnosticsPlugin } from '../dist/framework/plugins/diagnostics.js'
import { technicalPlugin } from '../dist/framework/plugins/technical.js'
import { groupPlugin } from '../dist/framework/plugins/group.js'
import { createPermissionResolver } from '../dist/permissions.js'

const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

class FakeCore {
  isConnected = false
  userJid = 'bot@s.whatsapp.net'
  sent = []
  messages = new Set()
  clearRuntimeCaches() { return { duplicateMessages: 3, groupNames: 2, retryCounters: 1 } }
  async listParticipatingGroups() {
    return [
      { jid: '120363000000000001-1111111111@g.us', subject: 'Alpha\nRoom' },
      { jid: '120363000000000002-2222222222@g.us', subject: 'Beta Room' },
      { jid: 'not-a-group', subject: 'Should not show' },
    ]
  }
  groupParticipantListeners = new Set()
  connections = new Set()

  onMessage(listener) { this.messages.add(listener); return () => this.messages.delete(listener) }
  onGroupParticipantUpdate(listener) { this.groupParticipantListeners.add(listener); return () => this.groupParticipantListeners.delete(listener) }
  onConnectionState(listener) { this.connections.add(listener); return () => this.connections.delete(listener) }
  async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) }
  async start() {
    this.isConnected = true
    await Promise.all([...this.connections].map((listener) => listener({ status: 'connected', at: Date.now() })))
  }
  async close() {
    this.isConnected = false
    await Promise.all([...this.connections].map((listener) => listener({ status: 'idle', at: Date.now() })))
  }
  async emitMessage(message) {
    await Promise.all([...this.messages].map((listener) => listener(message)))
  }
}

test('only messages allowed by the gates reach chat history, Redis and the archive', async (t) => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  const queued = []
  const archived = []
  const history = new ChatHistoryService(logger, {
    events: app.events,
    redis: {
      isEnabled: true,
      async enqueueBounded(_key, entry) { queued.push(entry.messageId) },
      async getBoundedList() { return [] }, // Read the local buffer independently.
    },
    allybotMemory: {
      isEnabled: true,
      async recordGroupArchiveMessage(entry) { archived.push(entry.messageId) },
    },
  })
  app.registerService(history)
  app.messageGates.register('test-policy', (message) => {
    if (message.id === 'error') throw new Error('gate unavailable')
    return message.id === 'blocked' ? { allowed: false, reason: 'muted' } : { allowed: true }
  })
  await app.start()
  t.after(() => app.stop())
  const remoteJid = '123@g.us'
  for (const id of ['blocked', 'error', 'allowed']) {
    await core.emitMessage({ id, remoteJid, text: id, timestamp: Date.now(), fromMe: false })
  }
  const entries = await history.getRecentMessages(remoteJid)
  assert.deepEqual(entries.map(entry => entry.messageId), ['allowed'])
  assert.deepEqual(queued, ['allowed'])
  assert.deepEqual(archived, ['allowed'])
})

test('ApplicationFramework owns lifecycle and dispatches through WhatsAppPort', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  const lifecycle = []
  app.registerService({
    name: 'sample-service',
    initialize() { lifecycle.push('service:init') },
    shutdown() { lifecycle.push('service:shutdown') },
  })
  app.registerPlugin({
    name: 'sample-plugin',
    load(context) {
      lifecycle.push('plugin:load')
      context.commands.register({
        name: 'hello',
        handler: async (commandContext) => commandContext.reply('hello from framework'),
      })
    },
    initialize() { lifecycle.push('plugin:init') },
    ready() { lifecycle.push('plugin:ready') },
    unload() { lifecycle.push('plugin:unload') },
  })

  await app.start()
  assert.equal(app.state.phase, 'ready')
  assert.equal(core.isConnected, true)
  await core.emitMessage({ id: 'm1', remoteJid: '120363000000000001@g.us', text: '!hello', timestamp: Date.now(), fromMe: false })
  assert.deepEqual(core.sent, [{ remoteJid: '120363000000000001@g.us', text: 'hello from framework' }])
  await app.stop()
  assert.equal(app.state.phase, 'stopped')
  assert.deepEqual(lifecycle, ['service:init', 'plugin:load', 'plugin:init', 'plugin:ready', 'plugin:unload', 'service:shutdown'])
})

test('A failed command is isolated and framework remains ready for later commands', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  let frameworkErrors = 0
  app.events.on('framework.error', () => { frameworkErrors += 1 })
  app.registerPlugin({
    name: 'fault-isolation',
    load(context) {
      context.commands.register({ name: 'bad', handler: () => { throw new Error('expected failure') } })
      context.commands.register({ name: 'good', handler: async (commandContext) => commandContext.reply('still alive') })
    },
  })

  await app.start()
  await core.emitMessage({ id: 'bad', remoteJid: '120363000000000001@g.us', text: '!bad', timestamp: Date.now(), fromMe: false })
  await core.emitMessage({ id: 'good', remoteJid: '120363000000000001@g.us', text: '!good', timestamp: Date.now(), fromMe: false })
  assert.equal(app.state.phase, 'ready')
  assert.equal(frameworkErrors, 1)
  assert.deepEqual(core.sent, [
    { remoteJid: '120363000000000001@g.us', text: 'Maaf, perintah tidak dapat diproses saat ini. Silakan coba lagi.' },
    { remoteJid: '120363000000000001@g.us', text: 'still alive' },
  ])
  await app.stop()
})

test('Technical commands provide routed ping, safe profile, and owner-only cache clear', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: '6281200000001@s.whatsapp.net' },
    logger,
    core,
    {
      permissionResolver: (permission, context) => permission === 'bot.owner'
        && context.message.senderJid === '6281200000001@s.whatsapp.net',
    },
  )
  app.registerPlugin(technicalPlugin)
  await app.start()

  await core.emitMessage({ id: 'ping', remoteJid: '120363000000000001@g.us', senderJid: '6281200000001@s.whatsapp.net', text: '!ping', timestamp: Date.now() - 20, receivedAt: Date.now() - 15, fromMe: false })
  assert.match(core.sent[0].text, /Allybot aktif dan merespons/)
  assert.match(core.sent[0].text, /Kecepatan respons: \d+ milidetik/)

  await core.emitMessage({ id: 'profile', remoteJid: '120363000000000001@g.us', senderJid: '6281200000001@s.whatsapp.net', text: '!bprofile', timestamp: Date.now(), fromMe: false })
  assert.match(core.sent[1].text, /Profil Chlona/)
  assert.match(core.sent[1].text, /Versi\s+: v1\.0/)
  assert.equal(core.sent[1].text.includes('Node.js'), false)
  assert.equal(core.sent[1].text.includes('Prefix'), false)
  assert.equal(core.sent[1].text.includes('6281200000001@s.whatsapp.net'), false)
  assert.equal(core.sent[1].text.includes('databasePath'), false)

  await core.emitMessage({ id: 'owner-profile', remoteJid: '120363000000000001@g.us', senderJid: '6281200000002@s.whatsapp.net', text: '!owner', timestamp: Date.now(), fromMe: false })
  assert.match(core.sent[2].text, /Allybot Owner Profile/)
  assert.match(core.sent[2].text, /Nama: Vallen/)
  assert.match(core.sent[2].text, /Status: Owner/)
  assert.match(core.sent[2].text, /Kontak owner: tidak dipublikasikan/)
  assert.match(core.sent[2].text, /text fallback digunakan/)
  assert.equal(/(?:\+?\d[\d -]{6,}\d)/.test(core.sent[2].text), false)
  assert.equal(core.sent[2].text.includes('6281200000001@s.whatsapp.net'), false)
  assert.equal(core.sent[2].text.includes('password'), false)

  await core.emitMessage({ id: 'clearcache-denied', remoteJid: '120363000000000001@g.us', senderJid: '6281200000002@s.whatsapp.net', text: '!clearcache', timestamp: Date.now(), fromMe: false })
  assert.match(core.sent[3].text, /hanya tersedia untuk owner Allybot/)

  await core.emitMessage({ id: 'clearcache', remoteJid: '120363000000000001@g.us', senderJid: '6281200000001@s.whatsapp.net', text: '!clearcache', timestamp: Date.now(), fromMe: false })
  assert.match(core.sent[4].text, /Duplicate-message cache: 3 entry/)
  assert.match(core.sent[4].text, /Auth\/session\/database: tidak disentuh/)
  await app.stop()
})

test('JID commands are owner/developer-gated, group-scoped, bounded, and text-only', async () => {
  const core = new FakeCore()
  const ownerJid = '6281200000001@s.whatsapp.net'
  const app = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: ownerJid },
    logger,
    core,
    { permissionResolver: createPermissionResolver(core, ownerJid) },
  )
  app.registerPlugin(technicalPlugin)
  await app.start()

  await core.emitMessage({
    id: 'groupid',
    remoteJid: '120363000000000000@g.us',
    senderJid: ownerJid,
    text: '!groupid',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.match(core.sent[0].text, /JID Grup Saat Ini/)
  assert.match(core.sent[0].text, /120363000000000000@g\.us/)

  await core.emitMessage({
    id: 'jid-immediate',
    remoteJid: '120363000000000000@g.us',
    senderJid: ownerJid,
    text: '!jid',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.match(core.sent[1].text, /JID Grup Saat Ini/)

  await core.emitMessage({
    id: 'groupid-denied',
    remoteJid: '120363000000000000@g.us',
    senderJid: '6281200000002@s.whatsapp.net',
    text: '!groupid',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.match(core.sent[2].text, /Developer Mode belum aktif/)

  await core.emitMessage({
    id: 'alljid',
    remoteJid: ownerJid,
    senderJid: ownerJid,
    text: '!alljid',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.match(core.sent[3].text, /Semua JID Grup Allybot/)
  assert.match(core.sent[3].text, /120363000000000001-1111111111@g\.us/)
  assert.match(core.sent[3].text, /120363000000000002-2222222222@g\.us/)
  assert.match(core.sent[3].text, /Alpha Room/)
  assert.equal(core.sent[3].text.includes('Should not show'), false)
  assert.equal(core.sent[3].text.includes('Alpha\nRoom'), false)

  await app.stop()
})

test('Technical and Group Foundation plugins load together without command collisions', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  app.registerPlugin(technicalPlugin)
  app.registerPlugin(groupPlugin)
  await app.start()
  assert.equal(app.state.phase, 'ready')
  assert.ok(app.commands.get('groupinfo'))
  assert.ok(app.commands.get('groupid'))
  await app.stop()
})

test('Diagnostics plugin exposes only a minimal non-sensitive proof command', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  app.registerPlugin(diagnosticsPlugin)
  await app.start()
  await core.emitMessage({ id: 'diag', remoteJid: '120363000000000001@g.us', text: '!health', timestamp: Date.now(), fromMe: false })
  assert.equal(core.sent.length, 1)
  assert.match(core.sent[0].text, /Kondisi Allybot/)
  assert.match(core.sent[0].text, /Allybot aktif dan siap dipakai/)
  assert.doesNotMatch(core.sent[0].text, /rss|lag_p95|services=|connected=true/i)
  await app.stop()
})


test('Plugin ready hooks follow dependency order', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(config, logger, core)
  const readyOrder = []

  app.registerPlugin({
    name: 'dependent-plugin',
    dependencies: ['base-plugin'],
    ready() { readyOrder.push('dependent') },
  })
  app.registerPlugin({
    name: 'base-plugin',
    ready() { readyOrder.push('base') },
  })

  await app.start()
  assert.deepEqual(readyOrder, ['base', 'dependent'])
  await app.stop()
})

test('Public owner profile is available to non-owner callers in a group without identity disclosure', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: '6281200000001@s.whatsapp.net' },
    logger,
    core,
  )
  app.registerPlugin(technicalPlugin)
  await app.start()

  try {
    await core.emitMessage({
      id: 'owner-profile-group',
      remoteJid: '120363000000000000@g.us',
      senderJid: '6281200000002@s.whatsapp.net',
      text: '!owner',
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.match(core.sent[0].text, /Allybot Owner Profile/)
    assert.match(core.sent[0].text, /Control plane: protected/)
    assert.match(core.sent[0].text, /Kontak owner: tidak dipublikasikan/)
    assert.equal(/(?:\+?\d[\d -]{6,}\d)/.test(core.sent[0].text), false)
    assert.equal(core.sent[0].text.includes('6281200000001@s.whatsapp.net'), false)
  } finally {
    await app.stop()
  }
})

test('Public owner profile image failure uses text fallback without raw error logging', async () => {
  const commands = []
  const logs = []
  technicalPlugin.load({
    commands: { register(command) { commands.push(command) } },
  })
  const owner = commands.find((command) => command.name === 'owner')
  const replies = []
  await owner.handler({
    message: { remoteJid: '120363000000000001@g.us', timestamp: Date.now() },
    config: { botOwnerJid: '6283197859955@s.whatsapp.net' },
    prefix: '!',
    whatsapp: {
      getProfilePictureUrl: async () => 'https://cdn.example.test/owner.jpg',
      sendImage: async () => { throw new Error('relay failed for token=example-token') },
    },
    logger: { debug(payload, message) { logs.push({ payload, message }) } },
    reply: async (text) => replies.push(text),
  })

  assert.match(replies[0], /text fallback digunakan/)
  assert.deepEqual(logs[0].payload, { errorName: 'Error' })
  assert.equal(JSON.stringify(logs).includes('example-token'), false)
})
