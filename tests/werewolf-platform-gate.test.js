import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createPermissionResolver } from '../dist/permissions.js'
import { GroupModerationSuiteService } from '../dist/services/group-moderation-suite-service.js'
import { GroupSafetyService } from '../dist/services/group-safety-service.js'
import { PlatformGuardrailService } from '../dist/services/platform-guardrail-service.js'
import { GroupConfigurationService } from '../dist/services/group-configuration-service.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { WhatsAppConnection } from '../dist/whatsapp.js'

const logger = pino({ level: 'silent' })

const GROUP_A = '120363000000000101@g.us'
const GROUP_B = '120363000000000102@g.us'
const OWNER_JID = '6289900000100@s.whatsapp.net'
const ADMIN_JID = '6289900000101@s.whatsapp.net'
const PLAYER_1 = '6289900000102@s.whatsapp.net'
const PLAYER_2 = '6289900000103@s.whatsapp.net'
const PLAYER_3 = '6289900000104@s.whatsapp.net'
const PLAYER_4 = '6289900000105@s.whatsapp.net'
const PLAYER_1_LID = '100000000000102@lid'
const BOT_JID = '6289900000199@s.whatsapp.net'

function createFakeWhatsapp() {
  const listeners = { message: [], participant: [] }
  const sentTexts = []
  const deletedMessages = []

  return {
    sentTexts,
    deletedMessages,
    userJid: BOT_JID,
    onMessage(cb) {
      listeners.message.push(cb)
      return () => {}
    },
    onGroupParticipantUpdate(cb) {
      listeners.participant.push(cb)
      return () => {}
    },
    onConnectionState() {
      return () => {}
    },
    async sendText(remoteJid, text, options) {
      sentTexts.push({ remoteJid, text, options })
    },
    async deleteMessage(remoteJid, key) {
      deletedMessages.push({ remoteJid, key })
    },
    async groupParticipantsUpdate(_groupJid, targets) {
      return targets.map((jid) => ({ participantJid: jid, status: 'ok' }))
    },
    async groupSettingUpdate() {},
    async getGroupMetadata(groupJid) {
      return {
        jid: groupJid,
        subject: 'WW Test Group',
        ownerJid: OWNER_JID,
        announce: false,
        participants: [
          { jid: OWNER_JID, role: 'superadmin' },
          { jid: ADMIN_JID, role: 'admin' },
          { jid: PLAYER_1, role: 'member' },
          { jid: PLAYER_2, role: 'member' },
          { jid: BOT_JID, role: 'admin' },
        ],
      }
    },
    async getGroupInviteLink() {
      return 'https://chat.whatsapp.com/WWTEST'
    },
    async start() {},
    async close() {},
    async emitMessage(msg) {
      for (const cb of listeners.message) await cb(msg)
    },
    async emitParticipant(event) {
      for (const cb of listeners.participant) await cb(event)
    },
  }
}

async function startHarness() {
  const root = mkdtempSync(join(tmpdir(), 'allybot-ww-platform-gate-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const wwCommandsReceived = []

  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath },
    logger,
    whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, '6289900000100') },
  )

  const suiteService = new GroupModerationSuiteService(dbPath, logger)
  framework.registerService(suiteService)
  framework.registerService(new GroupConfigurationService(dbPath, logger))
  framework.registerService(new PlatformGuardrailService(dbPath, logger))
  framework.registerService(new GroupSafetyService(dbPath, logger))

  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin({
    name: 'ww-stub',
    version: '0.1.0',
    load(context) {
      context.commands.register({
        name: 'ww',
        aliases: ['werewolf'],
        description: 'Werewolf stub command',
        category: 'fun',
        handler: async (cmdCtx) => {
          wwCommandsReceived.push({
            senderJid: cmdCtx.message.senderJid,
            text: cmdCtx.message.text,
            args: cmdCtx.args,
          })
        },
      })
    },
  })

  await framework.start()
  return { root, framework, suiteService, whatsapp, wwCommandsReceived }
}

test('muteForSystem never overwrites any active non-werewolf mute (even <2h) and still updates expired or system mutes', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-ww-svc-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const suite = new GroupModerationSuiteService(join(root, 'test.sqlite'), logger)
  t.after(() => suite.shutdown())

  // 1. Muting an unmuted player succeeds with system actor tag
  const applied = suite.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-1', 15 * 60_000)
  assert.equal(applied, true)
  const rec1 = suite.getMute(GROUP_A, PLAYER_1)
  assert.equal(rec1?.mutedBy, 'system:werewolf:game-1')

  // 2. Existing longer manual admin mute is preserved (returns false)
  const adminLongExpiresAt = suite.mute(GROUP_A, PLAYER_2, ADMIN_JID, 3 * 60 * 60_000)
  const skippedLong = suite.muteForSystem(GROUP_A, PLAYER_2, 'system:werewolf:game-1', 2 * 60 * 60_000)
  assert.equal(skippedLong, false)
  const rec2 = suite.getMute(GROUP_A, PLAYER_2)
  assert.equal(rec2?.mutedBy, ADMIN_JID)
  assert.equal(rec2?.expiresAt, adminLongExpiresAt)

  // 3. Existing shorter (<2h) active manual admin mute is ALSO preserved (returns false)
  const adminShortExpiresAt = suite.mute(GROUP_A, PLAYER_3, ADMIN_JID, 15 * 60_000)
  const skippedShort = suite.muteForSystem(GROUP_A, PLAYER_3, 'system:werewolf:game-1', 2 * 60 * 60_000)
  assert.equal(skippedShort, false)
  const rec3 = suite.getMute(GROUP_A, PLAYER_3)
  assert.equal(rec3?.mutedBy, ADMIN_JID)
  assert.equal(rec3?.expiresAt, adminShortExpiresAt)
  // Clearing werewolf mutes does NOT wipe the preserved <2h manual mute
  suite.clearSystemMutes(GROUP_A)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_3), true)
  assert.equal(suite.getMute(GROUP_A, PLAYER_3)?.mutedBy, ADMIN_JID)

  // 4. Existing EXPIRED manual admin mute CAN be replaced by system:werewolf:
  suite.mute(GROUP_A, PLAYER_4, ADMIN_JID, 1)
  await new Promise((resolve) => setTimeout(resolve, 15))
  const replacedExpired = suite.muteForSystem(GROUP_A, PLAYER_4, 'system:werewolf:game-1', 15 * 60_000)
  assert.equal(replacedExpired, true)
  assert.equal(suite.getMute(GROUP_A, PLAYER_4)?.mutedBy, 'system:werewolf:game-1')

  // 5. Existing system:werewolf: mute CAN be updated by another system:werewolf: call
  suite.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-1', 15 * 60_000)
  const updatedSystem = suite.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-2', 5 * 60_000)
  assert.equal(updatedSystem, true)
  assert.equal(suite.getMute(GROUP_A, PLAYER_1)?.mutedBy, 'system:werewolf:game-2')
})

test('unmuteIfSystem and clearSystemMutes only clear system:werewolf: mutes in the target group', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-ww-clear-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const suite = new GroupModerationSuiteService(join(root, 'test.sqlite'), logger)
  t.after(() => suite.shutdown())

  suite.recordIdentity(PLAYER_1, PLAYER_1_LID)

  suite.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-1', 15 * 60_000)
  suite.mute(GROUP_A, PLAYER_2, ADMIN_JID, 30 * 60_000)
  suite.mute(GROUP_A, PLAYER_3, 'system:automod', 30 * 60_000)
  suite.muteForSystem(GROUP_B, PLAYER_1, 'system:werewolf:game-9', 15 * 60_000)

  // unmuteIfSystem refuses manual admin and non-werewolf system mutes
  assert.equal(suite.unmuteIfSystem(GROUP_A, PLAYER_2), false)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_2), true)
  assert.equal(suite.unmuteIfSystem(GROUP_A, PLAYER_3), false)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_3), true)

  // unmuteIfSystem succeeds for system:werewolf: mute (including via LID alias)
  assert.equal(suite.unmuteIfSystem(GROUP_A, PLAYER_1_LID), true)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_1), false)

  // Re-add werewolf mute in GROUP_A and verify clearSystemMutes scope
  suite.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-2', 15 * 60_000)
  const cleared = suite.clearSystemMutes(GROUP_A)
  assert.equal(cleared, 1)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_1), false)
  // Manual admin mute & automod mute in GROUP_A stay intact
  assert.equal(suite.isMuted(GROUP_A, PLAYER_2), true)
  assert.equal(suite.isMuted(GROUP_A, PLAYER_3), true)
  // Werewolf mute in GROUP_B stays intact
  assert.equal(suite.isMuted(GROUP_B, PLAYER_1), true)
})

test('mute-gate uses rawKey for LID deletion, exempts exact prefixed !ww stop/cancel/batal, and blocks spoiler/media bypasses', async (t) => {
  const { root, framework, suiteService, whatsapp, wwCommandsReceived } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // System werewolf mute on PLAYER_1
  suiteService.muteForSystem(GROUP_A, PLAYER_1, 'system:werewolf:game-42', 15 * 60_000)

  // 1. Normal chat from werewolf-muted player is blocked and deleted using rawKey (preserving @lid)
  const lidRawKey = {
    id: 'msg-ww-chat-1',
    remoteJid: GROUP_A,
    participant: PLAYER_1_LID,
    fromMe: false,
  }
  const blockedChat = await framework.messageGates.evaluate({
    id: 'msg-ww-chat-1',
    remoteJid: GROUP_A,
    senderJid: PLAYER_1,
    rawKey: lidRawKey,
    text: 'siapa werewolfnya?',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(blockedChat.allowed, false)
  assert.equal(blockedChat.reason, 'muted')
  assert.deepEqual(
    whatsapp.deletedMessages.find((d) => d.key.id === 'msg-ww-chat-1')?.key,
    lidRawKey,
  )

  // 2. Non-stop commands, unprefixed stop, and trailing spoiler bypass attempts are blocked and deleted
  const blockedTexts = [
    '!menu',
    '!ww join',
    '!ww vote 2',
    '!ww stopper',
    'ww stop',
    'WW STOP',
    'ww stop si budi serigalanya',
    '!ww stop si budi werewolfnya',
    '!ww cancel spoiler: alice wolf',
    '/werewolf batal aku tau wolfnya',
  ]
  for (const text of blockedTexts) {
    const id = `msg-blocked-${text}`
    const res = await framework.messageGates.evaluate({
      id,
      remoteJid: GROUP_A,
      senderJid: PLAYER_1,
      rawKey: { id, remoteJid: GROUP_A, participant: PLAYER_1_LID, fromMe: false },
      text,
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.equal(res.allowed, false, `expected "${text}" to be blocked`)
    assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === id))
  }

  // 3. Media+caption, nonTextKind, and forwarded messages with "!ww stop" are blocked and deleted
  const mediaBypassCases = [
    {
      id: 'msg-bypass-media',
      text: '!ww stop',
      media: { kind: 'image', mimeType: 'image/jpeg', sizeBytes: 1234 },
    },
    {
      id: 'msg-bypass-nontext',
      text: '!ww stop',
      nonTextKind: 'poll',
    },
    {
      id: 'msg-bypass-forwarded',
      text: '!ww stop',
      isForwarded: true,
    },
  ]
  for (const payload of mediaBypassCases) {
    const res = await framework.messageGates.evaluate({
      remoteJid: GROUP_A,
      senderJid: PLAYER_1,
      rawKey: { id: payload.id, remoteJid: GROUP_A, participant: PLAYER_1_LID, fromMe: false },
      timestamp: Date.now(),
      fromMe: false,
      ...payload,
    })
    assert.equal(res.allowed, false, `expected ${payload.id} to be blocked`)
    assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === payload.id))
  }

  // 4. Exact prefixed stop/cancel/batal commands pass mute-gate and are NOT deleted
  const deletedBeforeExempt = whatsapp.deletedMessages.length
  for (const text of ['!ww stop', '!ww cancel', '!ww batal', '/werewolf stop', '.ww cancel', '?ww batal', '  !WW STOP  ']) {
    const res = await framework.messageGates.evaluate({
      id: `msg-exempt-${text}`,
      remoteJid: GROUP_A,
      senderJid: PLAYER_1,
      text,
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.equal(res.allowed, true, `expected "${text}" to be exempt for system:werewolf: mute`)
  }
  assert.equal(whatsapp.deletedMessages.length, deletedBeforeExempt)

  // End-to-end dispatch: !ww stop reaches command handler and is NOT deleted by legacy listener
  await whatsapp.emitMessage({
    id: 'msg-e2e-ww-stop',
    remoteJid: GROUP_A,
    senderJid: PLAYER_1,
    rawKey: { id: 'msg-e2e-ww-stop', remoteJid: GROUP_A, participant: PLAYER_1_LID, fromMe: false },
    text: '!ww stop',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(wwCommandsReceived.length, 1)
  assert.equal(wwCommandsReceived[0].text, '!ww stop')
  assert.equal(whatsapp.deletedMessages.some((d) => d.key.id === 'msg-e2e-ww-stop'), false)

  // 5. Manual admin mute does NOT exempt !ww stop / cancel / batal
  suiteService.mute(GROUP_A, PLAYER_2, ADMIN_JID, 15 * 60_000)
  for (const text of ['!ww stop', '!ww cancel', '!ww batal']) {
    const res = await framework.messageGates.evaluate({
      id: `msg-manual-${text}`,
      remoteJid: GROUP_A,
      senderJid: PLAYER_2,
      text,
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.equal(res.allowed, false, `expected manual mute to block "${text}"`)
    assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === `msg-manual-${text}`))
  }
})

test('WhatsApp normalization populates nonTextKind, isForwarded, and separates media vs quotedMedia', async () => {
  const connection = new WhatsAppConnection({}, {}, { debug() {}, warn() {}, error() {} })
  const received = []
  connection.onMessage((message) => received.push(message))

  const cases = [
    ['ptv-1', { ptvMessage: { mimetype: 'video/mp4', seconds: 5 } }, 'ptv'],
    ['ptv-vo', { viewOnceMessage: { message: { ptvMessage: { mimetype: 'video/mp4' } } } }, 'ptv'],
    ['poll-1', { pollCreationMessage: { name: 'Vote?', options: [] } }, 'poll'],
    ['poll-2', { pollCreationMessageV2: { name: 'Vote?', options: [] } }, 'poll'],
    ['poll-3', { pollCreationMessageV3: { name: 'Vote?', options: [] } }, 'poll'],
    ['contact-1', { contactMessage: { displayName: 'Alice', vcard: 'BEGIN:VCARD' } }, 'contact'],
    ['contact-2', { contactsArrayMessage: { contacts: [] } }, 'contact'],
    ['loc-1', { locationMessage: { degreesLatitude: -6.2, degreesLongitude: 106.8 } }, 'location'],
    ['loc-2', { liveLocationMessage: { degreesLatitude: -6.2, degreesLongitude: 106.8 } }, 'location'],
    ['event-1', { eventMessage: { name: 'Meetup' } }, 'event'],
    ['album-1', { albumMessage: { expectedImageCount: 2 } }, 'album'],
    ['order-1', { orderMessage: { itemCount: 1 } }, 'order'],
    ['inter-1', { interactiveMessage: { body: { text: 'Hi' } } }, 'interactive'],
    ['inter-2', { buttonsMessage: { contentText: 'Choose' } }, 'interactive'],
    ['inter-3', { listMessage: { title: 'Menu' } }, 'interactive'],
  ]

  await connection.emitMessages([
    ...cases.map(([id, message], idx) => ({
      key: { remoteJid: GROUP_A, id, participant: PLAYER_1, fromMe: false },
      message,
      messageTimestamp: 1_700_000_000 + idx,
    })),
    {
      key: { remoteJid: GROUP_A, id: 'fwd-bool', participant: PLAYER_1, fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'forwarded text',
          contextInfo: { isForwarded: true },
        },
      },
      messageTimestamp: 1_700_000_100,
    },
    {
      key: { remoteJid: GROUP_A, id: 'fwd-score', participant: PLAYER_1, fromMe: false },
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          fileLength: 500,
          contextInfo: { forwardingScore: 3 },
        },
      },
      messageTimestamp: 1_700_000_101,
    },
    {
      key: { remoteJid: GROUP_A, id: 'fwd-loc', participant: PLAYER_1, fromMe: false },
      message: {
        locationMessage: {
          degreesLatitude: -6.2,
          degreesLongitude: 106.8,
          contextInfo: { forwardingScore: 1 },
        },
      },
      messageTimestamp: 1_700_000_102,
    },
    {
      key: { remoteJid: GROUP_A, id: 'reply-to-media', participant: PLAYER_1, fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'keren fotonya',
          contextInfo: {
            forwardingScore: 0,
            quotedMessage: {
              imageMessage: { mimetype: 'image/jpeg', fileLength: 999 },
            },
            participant: PLAYER_2,
          },
        },
      },
      messageTimestamp: 1_700_000_103,
    },
    {
      key: { remoteJid: GROUP_A, id: 'reply-to-poll', participant: PLAYER_1, fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'aku pilih nomor 1',
          contextInfo: {
            quotedMessage: {
              pollCreationMessageV3: { name: 'Vote?', options: [] },
            },
            participant: PLAYER_2,
          },
        },
      },
      messageTimestamp: 1_700_000_104,
    },
  ])

  const byId = new Map(received.map((m) => [m.id, m]))
  for (const [id, , expectedKind] of cases) {
    assert.equal(byId.get(id)?.nonTextKind, expectedKind, `expected ${id} -> ${expectedKind}`)
  }

  assert.equal(byId.get('fwd-bool')?.isForwarded, true)
  assert.equal(byId.get('fwd-score')?.isForwarded, true)
  assert.equal(byId.get('fwd-score')?.media?.kind, 'image')
  assert.equal(byId.get('fwd-loc')?.nonTextKind, 'location')
  assert.equal(byId.get('fwd-loc')?.isForwarded, true)

  const replyToMedia = byId.get('reply-to-media')
  assert.equal(replyToMedia?.media, undefined)
  assert.equal(replyToMedia?.nonTextKind, undefined)
  assert.equal(replyToMedia?.isForwarded, undefined)
  assert.equal(replyToMedia?.quotedMedia?.kind, 'image')
  assert.equal(replyToMedia?.quotedMedia?.quoted, true)

  const replyToPoll = byId.get('reply-to-poll')
  assert.equal(replyToPoll?.media, undefined)
  assert.equal(replyToPoll?.nonTextKind, undefined)
  assert.equal(replyToPoll?.isForwarded, undefined)
})

test('WhatsAppConnection.getGroupMetadata exposes announce and groupSettingUpdate invalidates metadata cache', async () => {
  let currentAnnounce = false
  let metadataCalls = 0
  const settingUpdates = []

  const connection = new WhatsAppConnection({}, {}, { debug() {}, warn() {}, error() {} })
  connection.status = 'connected'
  connection.socket = {
    user: { id: BOT_JID },
    signalRepository: {
      lidMapping: {
        getPNForLID: async () => null,
      },
    },
    groupMetadata: async (jid) => {
      metadataCalls += 1
      return {
        id: jid,
        subject: 'WW Arena',
        owner: OWNER_JID,
        announce: currentAnnounce,
        participants: [
          { id: OWNER_JID, admin: 'superadmin' },
          { id: ADMIN_JID, admin: 'admin' },
          { id: PLAYER_1, admin: null },
        ],
      }
    },
    groupSettingUpdate: async (jid, setting) => {
      settingUpdates.push({ jid, setting })
      currentAnnounce = setting === 'announcement'
    },
  }

  // Initial lookup returns announce: false and caches it
  const meta1 = await connection.getGroupMetadata(GROUP_A)
  assert.equal(meta1.announce, false)
  assert.equal(metadataCalls, 1)

  // Cached lookup does not re-hit socket
  const metaCached = await connection.getGroupMetadata(GROUP_A)
  assert.equal(metaCached.announce, false)
  assert.equal(metadataCalls, 1)

  // groupSettingUpdate('announcement') invalidates cache -> next lookup sees announce: true
  await connection.groupSettingUpdate(GROUP_A, 'announcement')
  assert.deepEqual(settingUpdates, [{ jid: GROUP_A, setting: 'announcement' }])
  const meta2 = await connection.getGroupMetadata(GROUP_A)
  assert.equal(meta2.announce, true)
  assert.equal(metadataCalls, 2)

  // bypassCache forces fresh socket lookup even when cached
  currentAnnounce = false
  const metaBypass = await connection.getGroupMetadata(GROUP_A, { bypassCache: true })
  assert.equal(metaBypass.announce, false)
  assert.equal(metadataCalls, 3)
})
