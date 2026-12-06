import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createPermissionResolver } from '../dist/permissions.js'
import { GroupModerationSuiteService } from '../dist/services/group-moderation-suite-service.js'
import { GatekeeperService } from '../dist/services/gatekeeper-service.js'
import { GroupSafetyService } from '../dist/services/group-safety-service.js'
import { PlatformGuardrailService } from '../dist/services/platform-guardrail-service.js'
import { GroupConfigurationService } from '../dist/services/group-configuration-service.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { menuPlugin } from '../dist/framework/plugins/menu.js'

const logger = pino({ level: 'silent' })

// Synthetic identities used only by this test — not real users.
const GROUP_JID = '120363000000000099@g.us'
const ADMIN_JID = '6289900000099@s.whatsapp.net'
const OWNER_JID = '6289900000098@s.whatsapp.net'
const PHONE_JID = '6289900000001@s.whatsapp.net'
const LID_JID = '100000000000001@lid'
const OTHER_LID_JID = '100000000000002@lid'

function createFakeWhatsapp() {
  const listeners = { message: [], participant: [] }
  const sentTexts = []
  const deletedMessages = []

  return {
    sentTexts,
    deletedMessages,
    userJid: '6289900000090@s.whatsapp.net',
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
          { jid: PHONE_JID, role: 'member' },
          { jid: '6289900000090@s.whatsapp.net', role: 'admin' },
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

async function startHarness({ withGatekeeper = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-t2-02-test-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()

  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath },
    logger,
    whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, '6289900000098') },
  )

  const suiteService = new GroupModerationSuiteService(dbPath, logger)
  const gatekeeperService = withGatekeeper ? new GatekeeperService(dbPath, logger, OWNER_JID) : undefined
  const configService = new GroupConfigurationService(dbPath, logger)
  const guardrailService = new PlatformGuardrailService(dbPath, logger)
  const safetyService = new GroupSafetyService(dbPath, logger)

  framework.registerService(suiteService)
  if (gatekeeperService) framework.registerService(gatekeeperService)
  framework.registerService(configService)
  framework.registerService(guardrailService)
  framework.registerService(safetyService)

  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(menuPlugin)

  await framework.start()
  return { root, framework, suiteService, gatekeeperService, whatsapp }
}

test('T2-02: mute/ban stored under a phone JID match a sender arriving as LID when the mapping lives only in the gatekeeper', async (t) => {
  const { root, suiteService, gatekeeperService } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // The mapping exists ONLY in the gatekeeper (identity_map) — the suite's
  // user_identities table is never written. This is the production shape:
  // transport onIdentityResolved feeds the gatekeeper only.
  gatekeeperService.recordIdentity(LID_JID, PHONE_JID)

  // resolveAliases merges the gatekeeper map, both directions.
  assert.ok(suiteService.resolveAliases(LID_JID).includes(PHONE_JID))
  assert.ok(suiteService.resolveAliases(PHONE_JID).includes(LID_JID))

  // Mute via phone, checked via LID.
  suiteService.mute(GROUP_JID, PHONE_JID, ADMIN_JID, 10 * 60 * 1000)
  assert.equal(suiteService.isMuted(GROUP_JID, LID_JID), true)
  // getMute behaves like isMuted for the LID form.
  const mute = suiteService.getMute(GROUP_JID, LID_JID)
  assert.ok(mute)
  assert.equal(mute.targetJid, PHONE_JID)

  // Mute via LID, checked via phone (reverse direction).
  suiteService.unmute(GROUP_JID, PHONE_JID)
  suiteService.mute(GROUP_JID, LID_JID, ADMIN_JID, 10 * 60 * 1000)
  assert.equal(suiteService.isMuted(GROUP_JID, PHONE_JID), true)
  assert.ok(suiteService.getMute(GROUP_JID, PHONE_JID))

  // Ban via phone, checked via LID — same alias matching.
  suiteService.unmute(GROUP_JID, LID_JID)
  suiteService.ban(GROUP_JID, PHONE_JID, ADMIN_JID, 'test')
  assert.equal(suiteService.isBanned(GROUP_JID, LID_JID), true)
  assert.equal(suiteService.isBanned(GROUP_JID, PHONE_JID), true)

  // Negative control: an unrelated LID with no mapping is not muted/banned.
  assert.equal(suiteService.isMuted(GROUP_JID, OTHER_LID_JID), false)
  assert.equal(suiteService.isBanned(GROUP_JID, OTHER_LID_JID), false)
  assert.equal(suiteService.getMute(GROUP_JID, OTHER_LID_JID), undefined)
})

test('T2-02: mute gate blocks a muted member arriving as LID (mapping only in gatekeeper)', async (t) => {
  const { root, framework, suiteService, gatekeeperService, whatsapp } = await startHarness()
  t.after(() => rmSync(root, { recursive: true, force: true }))

  gatekeeperService.recordIdentity(LID_JID, PHONE_JID)
  suiteService.mute(GROUP_JID, PHONE_JID, ADMIN_JID, 10 * 60 * 1000)

  const denied = await framework.messageGates.evaluate({
    id: 'msg-lid-muted-1',
    remoteJid: GROUP_JID,
    senderJid: LID_JID,
    text: '!menu',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(denied.allowed, false)
  assert.equal(denied.reason, 'muted')
  assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === 'msg-lid-muted-1'))

  // End-to-end: !menu from the LID sender gets no reply and is deleted.
  const sentBefore = whatsapp.sentTexts.length
  await whatsapp.emitMessage({
    id: 'msg-lid-muted-2',
    remoteJid: GROUP_JID,
    senderJid: LID_JID,
    text: '!menu',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(whatsapp.sentTexts.length, sentBefore)
  assert.ok(whatsapp.deletedMessages.some((d) => d.key.id === 'msg-lid-muted-2'))
})

test('T2-02: without a gatekeeper the suite-local identity table still resolves LID aliases (fallback preserved)', async (t) => {
  const { root, suiteService } = await startHarness({ withGatekeeper: false })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  suiteService.recordIdentity(PHONE_JID, LID_JID)
  suiteService.mute(GROUP_JID, PHONE_JID, ADMIN_JID, 10 * 60 * 1000)
  assert.equal(suiteService.isMuted(GROUP_JID, LID_JID), true)
  assert.ok(suiteService.getMute(GROUP_JID, LID_JID))
})
