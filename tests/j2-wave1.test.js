import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createPermissionResolver } from '../dist/permissions.js'
import { GroupModerationService } from '../dist/services/group-moderation-service.js'
import { GroupModerationSuiteService } from '../dist/services/group-moderation-suite-service.js'
import { GroupSafetyService } from '../dist/services/group-safety-service.js'
import { GroupConfigurationService } from '../dist/services/group-configuration-service.js'
import { PlatformGuardrailService } from '../dist/services/platform-guardrail-service.js'
import { GatekeeperService } from '../dist/services/gatekeeper-service.js'
import { createGroupModerationPlugin } from '../dist/framework/plugins/group-moderation.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { createGroupSafetyPlugin } from '../dist/framework/plugins/group-safety.js'
import { createVerifyPlugin } from '../dist/framework/plugins/verify.js'
import { createRemoteOpsPlugin } from '../dist/framework/plugins/remote-ops.js'

// Wave 1 domain J2 acceptance tests (mock WhatsApp, isolated temp SQLite).
// No production DB, no .env, no live WhatsApp.
const logger = pino({ level: 'silent' })
const OWNER = '628120000001@s.whatsapp.net'
const ADMIN = '628120000002@s.whatsapp.net'
const MEMBER = '628120000003@s.whatsapp.net'
const TARGET = '628120000004@s.whatsapp.net'
const BOT = '628120000009@s.whatsapp.net'
const GROUP = '120363000000000001@g.us'

function tempDb(prefix) {
  return join(mkdtempSync(join(tmpdir(), prefix)), 'test.sqlite')
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true })
}

function metadataFor() {
  return {
    jid: GROUP,
    subject: 'J2 Test Group',
    ownerJid: OWNER,
    participants: [
      { jid: OWNER, role: 'superadmin' },
      { jid: ADMIN, role: 'admin' },
      { jid: MEMBER, role: 'member' },
      { jid: TARGET, role: 'member' },
      { jid: BOT, role: 'admin' },
    ],
  }
}

function createFakeWhatsapp(extra = {}) {
  const sentTexts = []
  const updatedParticipants = []
  const updatedSettings = []
  const revokedInvites = []
  const msgListeners = []
  const partListeners = []
  const wa = {
    sentTexts,
    updatedParticipants,
    updatedSettings,
    revokedInvites,
    userJid: BOT,
    isConnected: true,
    onMessage(cb) { msgListeners.push(cb); return () => {} },
    onGroupParticipantUpdate(cb) { partListeners.push(cb); return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text, options) { sentTexts.push({ remoteJid, text, options }) },
    async deleteMessage() {},
    async groupParticipantsUpdate(groupJid, targets, action) {
      updatedParticipants.push({ groupJid, targets, action })
      return targets.map((jid) => ({ participantJid: jid, status: 'ok' }))
    },
    async groupSettingUpdate(groupJid, setting) { updatedSettings.push({ groupJid, setting }) },
    async groupRevokeInvite(groupJid) { revokedInvites.push(groupJid); return 'https://chat.whatsapp.com/NEWCODE' },
    async getGroupMetadata() { return metadataFor() },
    async getGroupInviteLink() { return 'https://chat.whatsapp.com/TESTCODE123' },
    async start() {},
    async close() {},
    async emitMessage(msg) { for (const cb of msgListeners) await cb(msg) },
    async emitParticipant(event) { for (const cb of partListeners) await cb(event) },
    ...extra,
  }
  return wa
}

let msgSeq = 0
function msg(remoteJid, senderJid, text, extra = {}) {
  msgSeq += 1
  return { id: `j2-msg-${msgSeq}`, remoteJid, senderJid, text, timestamp: Date.now(), fromMe: false, ...extra }
}

async function buildFramework(dbPath, whatsapp, services, plugins) {
  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: OWNER, databasePath: dbPath },
    logger,
    whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, OWNER) },
  )
  for (const service of services) framework.registerService(service)
  for (const plugin of plugins) framework.registerPlugin(plugin)
  await framework.start()
  return framework
}

// R-J2-02: !modaction is dead until a mode is set; !setmodmode live revives it.
test('R-J2-02: setmodmode enables modaction (dead before, live after)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-j2-02-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const guardrails = new PlatformGuardrailService(dbPath, logger)
  const moderation = new GroupModerationService(dbPath, logger)
  const framework = await buildFramework(dbPath, whatsapp, [guardrails, moderation], [createGroupModerationPlugin(whatsapp)])
  try {
    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!modaction remove @628120000004', { mentionedJids: [TARGET] }))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /belum diaktifkan/)
    assert.equal(whatsapp.updatedParticipants.length, 0)

    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!setmodmode live'))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /\*aktif\*/)
    assert.equal(moderation.getMode(GROUP).mode, 'live')

    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!modaction remove @628120000004', { mentionedJids: [TARGET] }))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /Aksi \*remove\* selesai/)
    assert.equal(whatsapp.updatedParticipants.length, 1)
    assert.equal(whatsapp.updatedParticipants[0].action, 'remove')
    assert.deepEqual(whatsapp.updatedParticipants[0].targets, [TARGET])
  } finally {
    await framework.stop()
    cleanup(root)
  }
})

// R-J2-03: mass join triggers a watch notice only — no mass kick, no lock, no invite reset.
// A blacklisted joiner is still kicked individually.
test('R-J2-03: anti-raid burst does not mass-kick, lock, or reset invite', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-j2-03-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const suite = new GroupModerationSuiteService(dbPath, logger)
  const configService = new GroupConfigurationService(dbPath, logger)
  const guardrails = new PlatformGuardrailService(dbPath, logger)
  const safety = new GroupSafetyService(dbPath, logger)
  const framework = await buildFramework(
    dbPath, whatsapp, [suite, configService, guardrails, safety], [createModerationSuitePlugin(whatsapp)],
  )
  try {
    const newcomers = ['628130000001@s.whatsapp.net', '628130000002@s.whatsapp.net', '628130000003@s.whatsapp.net']
    await whatsapp.emitParticipant({ action: 'add', groupJid: GROUP, participantJids: newcomers })
    assert.equal(whatsapp.updatedParticipants.filter((p) => p.action === 'remove').length, 0)
    assert.equal(whatsapp.updatedSettings.length, 0)
    assert.equal(whatsapp.revokedInvites.length, 0)
    const notice = whatsapp.sentTexts.at(-1)?.text ?? ''
    assert.match(notice, /RAID WATCH/)
    assert.match(notice, /Tidak ada yang ditendang otomatis/)
    assert.doesNotMatch(notice, /telah ditendang/)

    // Suspicious joiner (group blacklist) is still kicked — alone.
    const badJid = '628130000009@s.whatsapp.net'
    const freshJid = '628130000010@s.whatsapp.net'
    suite.ban(GROUP, badJid, ADMIN, 'raid test')
    const before = whatsapp.updatedParticipants.length
    await whatsapp.emitParticipant({ action: 'add', groupJid: GROUP, participantJids: [badJid, freshJid] })
    const removes = whatsapp.updatedParticipants.slice(before).filter((p) => p.action === 'remove')
    assert.equal(removes.length, 1)
    assert.deepEqual(removes[0].targets, [badJid])
  } finally {
    await framework.stop()
    cleanup(root)
  }
})

// R-J2-04: with production wiring (autoEnforceWarnings on), a threshold
// violation executes exactly once per violation.
test('R-J2-04: warn threshold executes exactly once per violation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-j2-04-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const suite = new GroupModerationSuiteService(dbPath, logger)
  const configService = new GroupConfigurationService(dbPath, logger)
  const guardrails = new PlatformGuardrailService(dbPath, logger)
  const safety = new GroupSafetyService(dbPath, logger)
  const framework = await buildFramework(
    dbPath, whatsapp, [suite, configService, guardrails, safety],
    [createModerationSuitePlugin(whatsapp), createGroupSafetyPlugin(whatsapp)],
  )
  try {
    safety.attachRuntime({ whatsapp, autoEnforceWarnings: true })
    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!setlimit 2'))
    assert.equal(suite.getWarnLimit(GROUP), 2)

    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!warn @628120000004 Spam link', { mentionedJids: [TARGET] }))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /peringatan ke-1\/2/)

    const before = whatsapp.updatedParticipants.length
    await whatsapp.emitMessage(msg(GROUP, ADMIN, '!warn @628120000004 Spam lagi', { mentionedJids: [TARGET] }))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /mencapai batas 2\/2 peringatan dan dikeluarkan/)
    const removes = whatsapp.updatedParticipants.slice(before).filter((p) => p.action === 'remove' && p.targets.includes(TARGET))
    assert.equal(removes.length, 1)
    assert.equal(safety.countActiveWarnings(GROUP, TARGET), 2)
  } finally {
    await framework.stop()
    cleanup(root)
  }
})

// R-J2-05: !am in a group is refused (no link to the group); in DM it reaches the handler.
test('R-J2-05: am magic link is DM-only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-j2-05-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const framework = await buildFramework(dbPath, whatsapp, [], [createVerifyPlugin(whatsapp)])
  try {
    assert.equal(framework.commands.get('amprem')?.scope, 'private')

    await whatsapp.emitMessage(msg(GROUP, OWNER, '!am auto'))
    const groupReply = whatsapp.sentTexts.at(-1)?.text ?? ''
    assert.match(groupReply, /hanya bisa dipakai di DM/)
    assert.doesNotMatch(groupReply, /https?:\/\//)

    const sentBefore = whatsapp.sentTexts.length
    await whatsapp.emitMessage(msg(OWNER, OWNER, '!am'))
    const dmReply = whatsapp.sentTexts.at(-1)?.text ?? ''
    assert.equal(whatsapp.sentTexts.length, sentBefore + 1)
    assert.match(dmReply, /Kirim email AlightMotion kamu/)
  } finally {
    await framework.stop()
    cleanup(root)
  }
})

// R-J2-06/R-J2-07: mass registration previews without confirmation and
// registers only with explicit 'confirm' (enrollall, auth bulk, addjidbulk).
test('R-J2-06/07: mass registration needs explicit owner confirmation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-j2-06-'))
  const dbPath = join(root, 'test.sqlite')
  const g1 = '120363111111111111@g.us'
  const g2 = '120363222222222222@g.us'
  const g3 = '120363333333333333@g.us'
  const g4 = '120363444444444444@g.us'
  const g5 = '120363555555555555@g.us'
  const g6 = '120363666666666666@g.us'
  const whatsapp = createFakeWhatsapp({
    async listParticipatingGroups() {
      return [
        { jid: g1, subject: 'Alpha Group' },
        { jid: g2, subject: 'Beta Group' },
        { jid: g3, subject: 'Sentry Watch' },
      ]
    },
  })
  const gatekeeper = new GatekeeperService(dbPath, logger, OWNER, { whatsapp })
  const framework = await buildFramework(dbPath, whatsapp, [gatekeeper], [createRemoteOpsPlugin()])
  try {
    // enrollall: preview registers nothing; confirm registers all but excluded.
    await whatsapp.emitMessage(msg(OWNER, OWNER, '!auth enrollall'))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /PRATINJAU/)
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /Akan didaftarkan: 2/)
    assert.equal(gatekeeper.isGroupOfficial(g1), false)
    assert.equal(gatekeeper.isGroupOfficial(g2), false)
    assert.equal(gatekeeper.isGroupOfficial(g3), false)

    await whatsapp.emitMessage(msg(OWNER, OWNER, '!auth enrollall confirm'))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /Berhasil didaftarkan: 2/)
    assert.equal(gatekeeper.isGroupOfficial(g1), true)
    assert.equal(gatekeeper.isGroupOfficial(g2), true)
    assert.equal(gatekeeper.isGroupOfficial(g3), false)

    // auth bulk: preview registers nothing; confirm registers.
    await whatsapp.emitMessage(msg(OWNER, OWNER, `!auth bulk ${g4} ${g5}`))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /PRATINJAU/)
    assert.equal(gatekeeper.isGroupOfficial(g4), false)
    await whatsapp.emitMessage(msg(OWNER, OWNER, `!auth bulk confirm ${g4} ${g5}`))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /Berhasil mendaftarkan 2 grup/)
    assert.equal(gatekeeper.isGroupOfficial(g4), true)
    assert.equal(gatekeeper.isGroupOfficial(g5), true)

    // addjidbulk: same rule.
    await whatsapp.emitMessage(msg(OWNER, OWNER, `!addjidbulk ${g6}`))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /PRATINJAU/)
    assert.equal(gatekeeper.isGroupOfficial(g6), false)
    await whatsapp.emitMessage(msg(OWNER, OWNER, `!addjidbulk confirm ${g6}`))
    assert.match(whatsapp.sentTexts.at(-1)?.text ?? '', /Berhasil mendaftarkan 1 grup/)
    assert.equal(gatekeeper.isGroupOfficial(g6), true)
  } finally {
    await framework.stop()
    cleanup(root)
  }
})
