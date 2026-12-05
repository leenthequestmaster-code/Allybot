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
import { menuPlugin } from '../dist/framework/plugins/menu.js'

const logger = pino({ level: 'silent' })

const GROUP_JID = '120363000000000001@g.us'
const ADMIN_JID = '6282222222222@s.whatsapp.net'
const MEMBER_JID = '6283333333333@s.whatsapp.net'
const MUTED_JID = '6284444444444@s.whatsapp.net'
const OWNER_JID = '6281111111111@s.whatsapp.net'

function createFakeWhatsapp() {
  const listeners = { message: [], participant: [] }
  const sentTexts = []
  const deletedMessages = []

  return {
    sentTexts,
    deletedMessages,
    userJid: '6285181696890@s.whatsapp.net',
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
    async groupParticipantsUpdate(groupJid, targets, action) {
      return targets.map((jid) => ({ participantJid: jid, status: 'ok' }))
    },
    async groupSettingUpdate() {},
    async getGroupMetadata(groupJid) {
      return {
        jid: groupJid,
        subject: 'Test Group',
        ownerJid: OWNER_JID,
        participants: [
          { jid: OWNER_JID, role: 'superadmin' },
          { jid: ADMIN_JID, role: 'admin' },
          { jid: MEMBER_JID, role: 'member' },
          { jid: MUTED_JID, role: 'member' },
          { jid: '6285181696890@s.whatsapp.net', role: 'admin' },
        ],
      }
    },
    async getGroupInviteLink() {
      return 'https://chat.whatsapp.com/TESTCODE123'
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

async function startHarness({ withSuiteService = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-mute-gate-test-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()

  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath },
    logger,
    whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, '6281111111111') },
  )

  const suiteService = withSuiteService
    ? new GroupModerationSuiteService(dbPath, logger)
    : undefined
  const configService = new GroupConfigurationService(dbPath, logger)
  const guardrailService = new PlatformGuardrailService(dbPath, logger)
  const safetyService = new GroupSafetyService(dbPath, logger)

  if (suiteService) framework.registerService(suiteService)
  framework.registerService(configService)
  framework.registerService(guardrailService)
  framework.registerService(safetyService)

  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(menuPlugin)

  await framework.start()
  return { root, framework, suiteService, whatsapp }
}

function groupMessage(overrides = {}) {
  return {
    id: 'msg-1',
    remoteJid: GROUP_JID,
    senderJid: MEMBER_JID,
    text: 'halo',
    timestamp: Date.now(),
    fromMe: false,
    ...overrides,
  }
}

test('Mute gate: gate is registered on plugin load', async (t) => {
  const { root, framework } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.ok(framework.messageGates.list().includes('mute-gate'))
})

test('Mute gate: evaluation matrix', async (t) => {
  const { root, framework, suiteService, whatsapp } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Muted member in a group -> denied, message deleted.
  suiteService.mute(GROUP_JID, MUTED_JID, ADMIN_JID, 10 * 60 * 1000)
  const denied = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-muted-1', senderJid: MUTED_JID, text: '!menu' }),
  )
  assert.equal(denied.allowed, false)
  assert.equal(denied.reason, 'muted')
  assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === 'msg-muted-1'))
  assert.deepEqual(
    whatsapp.deletedMessages.find((d) => d.key.id === 'msg-muted-1').key,
    { id: 'msg-muted-1', remoteJid: GROUP_JID, participant: MUTED_JID, fromMe: false },
  )

  // Non-muted member in a group -> allowed, nothing deleted.
  const deletedBefore = whatsapp.deletedMessages.length
  const allowed = await framework.messageGates.evaluate(groupMessage({ id: 'msg-ok-1' }))
  assert.equal(allowed.allowed, true)
  assert.equal(whatsapp.deletedMessages.length, deletedBefore)

  // Expired mute -> allowed (lazy expiry inside isMuted).
  suiteService.mute(GROUP_JID, MUTED_JID, ADMIN_JID, 1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  const expired = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-expired-1', senderJid: MUTED_JID }),
  )
  assert.equal(expired.allowed, true)
  assert.equal(suiteService.isMuted(GROUP_JID, MUTED_JID), false)

  // DM from a muted member -> allowed (group scope only).
  suiteService.mute(GROUP_JID, MUTED_JID, ADMIN_JID, 10 * 60 * 1000)
  const dm = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-dm-1', remoteJid: MUTED_JID, senderJid: MUTED_JID }),
  )
  assert.equal(dm.allowed, true)

  // Own message (fromMe) -> allowed.
  const own = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-own-1', senderJid: MUTED_JID, fromMe: true }),
  )
  assert.equal(own.allowed, true)

  // No sender -> allowed.
  const noSender = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-nosender-1', senderJid: undefined }),
  )
  assert.equal(noSender.allowed, true)
})

test('Mute gate: muted member !menu is blocked end-to-end, unmuted member is answered', async (t) => {
  const { root, framework, suiteService, whatsapp } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  suiteService.mute(GROUP_JID, MUTED_JID, ADMIN_JID, 10 * 60 * 1000)

  // Muted member sends !menu -> no reply, message deleted.
  await whatsapp.emitMessage({
    id: 'msg-menu-muted',
    remoteJid: GROUP_JID,
    senderJid: MUTED_JID,
    text: '!menu',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(whatsapp.sentTexts.length, 0)
  assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === 'msg-menu-muted'))

  // Non-muted member sends !menu -> answered, nothing deleted.
  await whatsapp.emitMessage({
    id: 'msg-menu-ok',
    remoteJid: GROUP_JID,
    senderJid: MEMBER_JID,
    text: '!menu',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.ok(whatsapp.sentTexts.length >= 1)
  assert.ok(whatsapp.sentTexts.some((s) => s.remoteJid === GROUP_JID))
  assert.ok(!whatsapp.deletedMessages.some((d) => d.key.id === 'msg-menu-ok'))
})

test('Mute gate: fails open when the suite service is missing', async (t) => {
  const { root, framework } = await startHarness({ withSuiteService: false })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.ok(framework.messageGates.list().includes('mute-gate'))
  const result = await framework.messageGates.evaluate(
    groupMessage({ id: 'msg-no-service-1', senderJid: MUTED_JID }),
  )
  assert.equal(result.allowed, true)
})
