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
import { GroupModerationService } from '../dist/services/group-moderation-service.js'
import { PlatformGuardrailService } from '../dist/services/platform-guardrail-service.js'
import { GroupConfigurationService } from '../dist/services/group-configuration-service.js'
import { ProactiveReactionService } from '../dist/services/proactive-reaction-service.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { createGroupSafetyPlugin } from '../dist/framework/plugins/group-safety.js'
import { createGroupModerationPlugin } from '../dist/framework/plugins/group-moderation.js'

const logger = pino({ level: 'silent' })
const GROUP = '120363000000000001@g.us'
const ADMIN = '6282222222222@s.whatsapp.net'

function createFakeWhatsapp() {
  const listeners = []
  const sentTexts = []
  let announce = false
  const settingUpdates = []
  return {
    sentTexts,
    settingUpdates,
    userJid: '6285181696890@s.whatsapp.net',
    onMessage(cb) { listeners.push(cb); return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text, options) { sentTexts.push({ remoteJid, text, options }) },
    async deleteMessage() {},
    async getGroupMetadata(groupJid) {
      return {
        jid: groupJid,
        subject: 'Test Group',
        ownerJid: '6281111111111@s.whatsapp.net',
        announce,
        participants: [
          { jid: '6281111111111@s.whatsapp.net', role: 'superadmin' },
          { jid: ADMIN, role: 'admin' },
          { jid: '6283333333333@s.whatsapp.net', role: 'member' },
          { jid: '6285181696890@s.whatsapp.net', role: 'admin' },
        ],
      }
    },
    async groupSettingUpdate(_groupJid, setting) {
      settingUpdates.push(setting)
      announce = setting === 'announcement'
    },
    async getGroupInviteLink() { return 'https://chat.whatsapp.com/TESTGROUP123' },
    async start() {},
    async close() {},
    async emitMessage(msg) { for (const cb of listeners) await cb(msg) },
  }
}

test('toggle moderation idempoten: on/off dua kali dijawab sudah aktif/nonaktif, timestamp tidak berubah', async () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-automod-toggle-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp()
  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath },
    logger,
    whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, '6281111111111') },
  )
  const suite = new GroupModerationSuiteService(dbPath, logger)
  const safety = new GroupSafetyService(dbPath, logger)
  const reactions = new ProactiveReactionService({ databasePath: dbPath, logger, env: {} })
  framework.registerService(suite)
  framework.registerService(new GroupConfigurationService(dbPath, logger))
  framework.registerService(new PlatformGuardrailService(dbPath, logger))
  framework.registerService(safety)
  framework.registerService(new GroupModerationService(dbPath, logger))
  framework.registerService(reactions)
  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(createGroupSafetyPlugin(whatsapp))
  framework.registerPlugin(createGroupModerationPlugin(whatsapp))
  await framework.start()

  let seq = 0
  const cmd = async (text) => {
    seq++
    await whatsapp.emitMessage({
      id: `cmd-${seq}`,
      remoteJid: GROUP,
      senderJid: ADMIN,
      text,
      timestamp: Date.now(),
      fromMe: false,
    })
    return whatsapp.sentTexts.at(-1)?.text ?? ''
  }
  const already = (text, label) => {
    assert.match(text, new RegExp(`${label} sudah (aktif|nonaktif|dalam mode)`), text)
    assert.match(text, /Status sekarang/, text)
    assert.match(text, /Perintah tidak diterapkan ulang/, text)
    assert.match(text, /【 ❖ \*/, text)
  }

  // Antitoxic: keluhan persis Vallen.
  assert.match(await cmd('!antitoxic on'), /Filter antitoxic sekarang: \*ON\*/)
  const toxicSince = suite.getAutomod(GROUP).antitoxicUpdatedAt
  assert.ok(toxicSince)
  const toxicAgain = await cmd('!antitoxic on')
  already(toxicAgain, 'Filter antitoxic')
  assert.match(toxicAgain, /Berlaku.*Sejak .* WIB/)
  assert.equal(suite.getAutomod(GROUP).antitoxicUpdatedAt, toxicSince)
  assert.match(await cmd('!antitoxic status'), /Filter antitoxic.*\*ON\*/)
  assert.match(await cmd('!antitoxic off'), /Filter antitoxic sekarang: \*OFF\*/)
  already(await cmd('!antitoxic off'), 'Filter antitoxic')

  // Antispam.
  assert.match(await cmd('!antispam on'), /Filter antispam sekarang: \*ON\*/)
  already(await cmd('!antispam on'), 'Filter antispam')
  assert.match(await cmd('!antispam off'), /Filter antispam sekarang: \*OFF\*/)
  already(await cmd('!antispam off'), 'Filter antispam')

  // Antilink on/strict/off adalah mode berbeda; pengulangan mode sama idempoten.
  assert.match(await cmd('!antilink on'), /Filter antilink sekarang: \*ON\*/)
  already(await cmd('!antilink on'), 'Filter antilink')
  assert.match(await cmd('!antilink strict'), /Filter antilink sekarang: \*STRICT\*/)
  already(await cmd('!antilink strict'), 'Filter antilink')
  assert.match(await cmd('!antilink off'), /Filter antilink sekarang: \*OFF\*/)
  already(await cmd('!antilink off'), 'Filter antilink')

  // Banstc + status alias.
  assert.match(await cmd('!banstc on'), /diubah ke: \*ON\*/)
  already(await cmd('!banstc on'), 'Banstc \\(stiker\\)')
  assert.match(await cmd('!banstc strict'), /diubah ke: \*STRICT\*/)
  already(await cmd('!banstc strict'), 'Banstc \\(stiker\\)')
  assert.match(await cmd('!banstc status'), /Banstc \(stiker\).*\*STRICT\*/)
  assert.match(await cmd('!banstc off'), /diubah ke: \*OFF\*/)
  already(await cmd('!banstc off'), 'Banstc \\(stiker\\)')

  // Antiraid default ON: on pertama pun sudah aktif.
  already(await cmd('!antiraid on'), 'Antiraid')
  assert.match(await cmd('!antiraid off'), /NONAKTIF \(OFF\)/)
  already(await cmd('!antiraid off'), 'Antiraid')
  assert.match(await cmd('!antiraid status'), /Antiraid.*NONAKTIF/)

  // Welcome/leave default ON; template kustom baru tetap disimpan saat sudah ON.
  already(await cmd('!welcome on'), 'Pesan welcome grup')
  assert.match(await cmd('!welcome on Halo member baru'), /sudah aktif.*Template kustom baru tersimpan/)
  assert.match(await cmd('!welcome status'), /Pesan welcome.*\*ON\*/)
  assert.match(await cmd('!welcome off'), /Pesan welcome grup sekarang: \*OFF\*/)
  already(await cmd('!welcome off'), 'Pesan welcome grup')
  already(await cmd('!left on'), 'Pesan leave grup')
  assert.match(await cmd('!left off'), /Pesan leave grup sekarang: \*OFF\*/)
  already(await cmd('!left off'), 'Pesan leave grup')
  assert.match(await cmd('!left status'), /Pesan leave.*\*OFF\*/)

  // Reaksi spontan.
  assert.match(await cmd('!reaksi on'), /sekarang \*ON\*/)
  already(await cmd('!reaksi on'), 'Reaksi spontan Chlona di grup ini')
  assert.match(await cmd('!reaksi status'), /Reaksi spontan Chlona.*\*ON\*/)
  assert.match(await cmd('!reaksi off'), /sekarang \*OFF\*/)
  already(await cmd('!reaksi off'), 'Reaksi spontan Chlona di grup ini')

  // Batas warn: nilai sama tidak diterapkan ulang.
  assert.match(await cmd('!setlimit 5'), /diatur menjadi \*5\*/)
  const limitAgain = await cmd('!setlimit 5')
  assert.match(limitAgain, /Batas warning sudah \*5\*/)
  assert.match(limitAgain, /tidak diterapkan ulang/)
  assert.match(await cmd('!setlimit status'), /Batas peringatan sebelum kick.*\*5\*/)

  // Safety + mode moderasi terjaga.
  assert.match(await cmd('!setsafety dry-run'), /Mode keamanan grup sekarang: \*mode uji tanpa tindakan\*/)
  const safetySince = safety.getMode(GROUP).updatedAt
  const safetyAgain = await cmd('!setsafety dry-run')
  assert.match(safetyAgain, /Mode keamanan grup sudah dalam mode \*mode uji tanpa tindakan\*/)
  assert.equal(safety.getMode(GROUP).updatedAt, safetySince)
  assert.match(await cmd('!setsafety off'), /Mode keamanan grup sekarang: \*mati\*/)
  assert.match(await cmd('!setsafety off'), /sudah dalam mode \*mati\*/)
  assert.match(await cmd('!setmodmode live'), /diubah menjadi \*aktif\*/)
  assert.match(await cmd('!setmodmode live'), /Mode moderasi grup sudah dalam mode \*aktif\*/)
  assert.match(await cmd('!setmodmode off'), /diubah menjadi \*mati\*/)
  assert.match(await cmd('!setmodmode off'), /sudah dalam mode \*mati\*/)

  // Lock/unlock tidak memanggil WhatsApp dua kali untuk keadaan yang sama.
  assert.match(await cmd('!lock'), /Grup telah dikunci/)
  assert.match(await cmd('!lock'), /Grup sudah dalam mode \*TERKUNCI\*/)
  assert.match(await cmd('!unlock'), /Kunci grup telah dibuka/)
  assert.match(await cmd('!unlock'), /Grup sudah dalam mode \*TERBUKA\*/)
  assert.deepEqual(whatsapp.settingUpdates, ['announcement', 'not_announcement'])

  // Status moderation per grup lengkap.
  const status = await cmd('!automod status')
  for (const label of ['Status Moderasi Grup', 'Antilink', 'Antispam', 'Antitoxic', 'Banstc (stiker)', 'Antiraid', 'Pesan welcome', 'Pesan leave', 'Reaksi spontan', 'Group safety', 'Batas peringatan sebelum kick']) {
    assert.match(status, new RegExp(label.replace(/[()]/g, '\\$&')), status)
  }
  assert.match(status, /© Allyssea Roleplay Community/)

  await framework.stop()
  rmSync(root, { recursive: true, force: true })
})
