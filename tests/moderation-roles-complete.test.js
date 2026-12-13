// Moderation gate + role kustom + tag role — hermetik, DB temp, fake WA.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createPermissionResolver } from '../dist/permissions.js'
import { GroupModerationSuiteService } from '../dist/services/group-moderation-suite-service.js'
import { RoleService } from '../dist/services/role-service.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { rolesPlugin } from '../dist/framework/plugins/roles.js'
import { evaluateMessageLinks } from '../dist/utils/link-matcher.js'
import { isToxicText } from '../dist/utils/toxic-matcher.js'
import { extractText, extractModerationText } from '../dist/whatsapp.js'

const logger = pino({ level: 'silent' })
const GROUP = '120363000000000001@g.us'
const OWNER = '6281000000001@s.whatsapp.net'
const EXTRA_OWNER = '6281000000002@s.whatsapp.net'
const MOD = '6281000000003@s.whatsapp.net'
const ADMIN = '6282222222222@s.whatsapp.net'
const MEMBER = '6283333333333@s.whatsapp.net'
const MEMBER2 = '6284444444444@s.whatsapp.net'
const BOT = '6285181696890@s.whatsapp.net'

const tick = () => new Promise((resolve) => setTimeout(resolve, 30))

function createFakeWhatsapp(participants) {
  const listeners = { message: [], participant: [] }
  const sentTexts = []
  const deletedMessages = []
  const participantUpdates = []
  return {
    sentTexts, deletedMessages, participantUpdates,
    userJid: BOT,
    isConnected: true,
    currentStatus: 'connected',
    onMessage(cb) { listeners.message.push(cb); return () => {} },
    onGroupParticipantUpdate(cb) { listeners.participant.push(cb); return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text, options) { sentTexts.push({ remoteJid, text, options }) },
    async deleteMessage(remoteJid, key) { deletedMessages.push({ remoteJid, key }) },
    async groupParticipantsUpdate(groupJid, jids, action) {
      participantUpdates.push({ groupJid, jids, action })
      return jids.map((jid) => ({ participantJid: jid, status: 'ok' }))
    },
    async getGroupMetadata(groupJid) {
      return { jid: groupJid, subject: 'Test', ownerJid: ADMIN, participants }
    },
    async getGroupInviteLink() { return 'https://chat.whatsapp.com/TESTGROUP123' },
    async start() {},
    async close() {},
    async emitMessage(msg) { for (const cb of listeners.message) await cb(msg) },
  }
}

const defaultParticipants = () => [
  { jid: ADMIN, role: 'superadmin' },
  { jid: MEMBER, role: 'member' },
  { jid: MEMBER2, role: 'member' },
  { jid: MOD, role: 'member' },
  { jid: EXTRA_OWNER, role: 'member' },
  { jid: BOT, role: 'admin' },
]

async function makeEnv(participants = defaultParticipants()) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-modroles-'))
  const dbPath = join(root, 'test.sqlite')
  const whatsapp = createFakeWhatsapp(participants)
  const framework = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, databasePath: dbPath, botOwnerJid: OWNER },
    logger, whatsapp,
    { permissionResolver: createPermissionResolver(whatsapp, OWNER) },
  )
  const suite = new GroupModerationSuiteService(dbPath, logger)
  const roles = new RoleService(dbPath, logger, { botOwnerJid: OWNER, additionalOwnerJids: [EXTRA_OWNER] })
  framework.registerService(suite)
  framework.registerService(roles)
  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(rolesPlugin)
  await framework.start()
  let seq = 0
  const emit = async (senderJid, text, extra = {}) => {
    await whatsapp.emitMessage({
      id: `m-${++seq}`, remoteJid: GROUP, senderJid, text,
      timestamp: Date.now(), fromMe: false, ...extra,
    })
    await tick()
  }
  const cleanup = async () => { await framework.stop(); rmSync(root, { recursive: true, force: true }) }
  return { root, dbPath, whatsapp, framework, suite, roles, emit, cleanup }
}

test('link matcher: obfuscated/fullwidth/spasi berisiko terdeteksi, false positive aman', () => {
  assert.equal(evaluateMessageLinks('cek hxxps://judi.example.com/x').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('cek judi[.]com').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('join chat . whatsapp . com/ABC12345').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('join ｃｈａｔ．ｗｈａｔｓａｐｐ．ｃｏｍ/ABC12345').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('wa . me/628123456789').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('discord.gg/abc123').hasForbiddenLinks, true)
  assert.equal(evaluateMessageLinks('ketemu jam 3 . 30 ya, dll . co').hasForbiddenLinks, false)
  assert.equal(evaluateMessageLinks('versi 1.2.3 sudah rilis').hasForbiddenLinks, false)
  assert.equal(evaluateMessageLinks('https://whatsapp.com/channel/abc123').hasForbiddenLinks, false)
  assert.equal(evaluateMessageLinks('https://chat.whatsapp.com/TESTGROUP123', 'https://chat.whatsapp.com/TESTGROUP123').hasForbiddenLinks, false)
})

test('toxic matcher: leetspeak/repeated/delimiter kena, frasa aman lolos', () => {
  assert.equal(isToxicText('dasar b4ng$4t'), true)
  assert.equal(isToxicText('bangsaaaat kamu'), true)
  assert.equal(isToxicText('k.o.n.t.o.l'), true)
  assert.equal(isToxicText('jancok tenan'), true)
  assert.equal(isToxicText('anjing laut itu lucu'), false)
  assert.equal(isToxicText('babi guling enak'), false)
  assert.equal(isToxicText('asumsi saya benar'), false)
  assert.equal(isToxicText('halo semua, selamat pagi'), false)
})

test('extractText unwrap ephemeral/viewOnce; moderationText poll/contact/edited', () => {
  assert.equal(extractText({ message: { ephemeralMessage: { message: { conversation: 'halo' } } } }), 'halo')
  assert.equal(extractText({ message: { viewOnceMessage: { message: { imageMessage: { caption: 'cap' } } } } }), 'cap')
  assert.equal(extractText({ message: { documentWithCaptionMessage: { message: { documentMessage: { caption: 'doc' } } } } }), 'doc')
  // Edited: text utama kosong (tidak re-trigger command), moderationText isi edit.
  const edited = { message: { protocolMessage: { editedMessage: { conversation: 'https://judi.com' } } } }
  assert.equal(extractText(edited), undefined)
  assert.match(extractModerationText(edited), /judi\.com/)
  assert.match(extractModerationText({ message: { pollCreationMessage: { name: 'pilih https://x.com', options: [{ optionName: 'a' }] } } }), /x\.com/)
  assert.match(extractModerationText({ message: { contactMessage: { displayName: 'Promo', vcard: 'URL:https://y.com' } } }), /y\.com/)
})

test('gate: antilink on admin bebas, strict admin kena, moderator+extra owner bebas, warn->kick', async () => {
  const env = await makeEnv()
  try {
    env.roles.grant(OWNER, MOD, 'moderator', {})
    env.suite.setAntilinkMode(GROUP, 'on')
    env.suite.setWarnLimit(GROUP, 2)
    await env.emit(ADMIN, 'link admin https://example.com/a')
    assert.equal(env.whatsapp.deletedMessages.length, 0, 'admin bebas saat on')
    await env.emit(MOD, 'link mod https://example.com/a')
    await env.emit(EXTRA_OWNER, 'link owner2 https://example.com/a')
    assert.equal(env.whatsapp.deletedMessages.length, 0, 'moderator + additional owner bebas')

    await env.emit(MEMBER, 'link https://example.com/1')
    assert.equal(env.whatsapp.deletedMessages.length, 1)
    assert.equal(env.suite.getAutomodWarnCount(GROUP, MEMBER), 1)
    assert.ok(env.whatsapp.sentTexts.some((s) => /Peringatan 1\/2/.test(s.text)))
    // Notice cooldown: pelanggaran kedua langsung -> kick (limit 2), tanpa notice warn ganda.
    await env.emit(MEMBER, 'link lagi https://example.com/2')
    assert.ok(env.whatsapp.participantUpdates.some((u) => u.action === 'remove' && u.jids.includes(MEMBER)), 'kick saat limit')
    assert.equal(env.suite.getAutomodWarnCount(GROUP, MEMBER), 0, 'warn reset setelah kick')

    env.suite.setAntilinkMode(GROUP, 'strict')
    const before = env.whatsapp.deletedMessages.length
    await env.emit(ADMIN, 'link admin strict https://example.com/b')
    assert.equal(env.whatsapp.deletedMessages.length, before + 1, 'admin kena saat strict')
    await env.emit(MOD, 'link mod strict https://example.com/b')
    assert.equal(env.whatsapp.deletedMessages.length, before + 1, 'moderator tetap bebas saat strict')
  } finally { await env.cleanup() }
})

test('gate: antitoxic + banstc strict + moderationText poll kena; command terlarang tidak dispatch', async () => {
  const env = await makeEnv()
  try {
    env.suite.setAutomod(GROUP, 'antitoxic', true)
    env.suite.setAutomod(GROUP, 'antilink', true)
    env.suite.setBanstc(GROUP, 'strict')
    await env.emit(MEMBER, 'dasar b4ngs4t')
    assert.equal(env.whatsapp.deletedMessages.length, 1)
    assert.ok(env.whatsapp.sentTexts.some((s) => /kata kasar/.test(s.text)), 'toxic tidak diam lagi')
    await env.emit(ADMIN, '', { media: { kind: 'sticker', mimeType: 'image/webp' } })
    assert.equal(env.whatsapp.deletedMessages.length, 2, 'banstc strict admin kena')
    await env.emit(MEMBER, undefined, { moderationText: 'poll https://judi.example.com', nonTextKind: 'poll' })
    assert.equal(env.whatsapp.deletedMessages.length, 3, 'link di poll kena via moderationText')
    // Command yang mengandung link terlarang diblokir gate sebelum dispatch:
    // tidak ada balasan format antilink dari handler.
    const sentBefore = env.whatsapp.sentTexts.length
    await env.emit(MEMBER, '!antilink https://example.com')
    assert.equal(env.whatsapp.deletedMessages.length, 4)
    assert.ok(!env.whatsapp.sentTexts.slice(sentBefore).some((s) => /Filter antilink sekarang/.test(s.text)))
  } finally { await env.cleanup() }
})

test('gate: antispam jendela geser + duplikat, admin bebas', async () => {
  const env = await makeEnv()
  try {
    env.suite.setAutomod(GROUP, 'antispam', true)
    for (let i = 0; i < 3; i++) await env.emit(MEMBER, 'promo promo promo')
    assert.ok(env.whatsapp.deletedMessages.length >= 1, 'duplikat 3x kena')
    const before = env.whatsapp.deletedMessages.length
    for (let i = 0; i < 4; i++) await env.emit(ADMIN, 'pengumuman pengumuman')
    assert.equal(env.whatsapp.deletedMessages.length, before, 'admin bebas spam')
  } finally { await env.cleanup() }
})

test('role kustom: anti-eskalasi, grant/revoke, resolve tanpa rank, delete revoke semua, audit', async () => {
  const env = await makeEnv()
  try {
    const { roles } = env
    assert.equal(roles.createCustomRole(MEMBER, { name: 'Penjaga' }).ok, false, 'member tidak bisa buat')
    roles.grant(OWNER, MOD, 'moderator', {})
    assert.equal(roles.createCustomRole(MOD, { name: 'Moderator' }).ok, false, 'reserved')
    assert.equal(roles.createCustomRole(MOD, { name: 'Super Staff', rank: 80 }).ok, false, 'rank >=80 ditolak')
    assert.equal(roles.createCustomRole(MOD, { name: 'Super Staff', rank: 60 }).ok, false, 'rank 60 ditolak')
    const created = roles.createCustomRole(MOD, { name: 'Penjaga Gerbang', emoji: '🛡️', mentionable: true, rank: 40 })
    assert.equal(created.ok, true)
    assert.equal(created.roleKey, 'penjaga-gerbang')
    assert.equal(roles.createCustomRole(MOD, { name: 'Penjaga Gerbang' }).ok, false, 'duplikat')
    assert.ok(roles.listRoleDefinitions().some((d) => d.roleKey === 'penjaga-gerbang' && d.isCustom))
    assert.ok(roles.listRoleDefinitions().some((d) => d.roleKey === 'moderator'), 'core tetap terdaftar')

    assert.equal(roles.grant(MOD, MOD, 'penjaga-gerbang', {}).ok, false, 'self grant ditolak')
    assert.equal(roles.grant(MEMBER, MEMBER2, 'penjaga-gerbang', {}).ok, false, 'member tidak bisa grant')
    assert.equal(roles.grant(MOD, MEMBER, 'penjaga-gerbang', {}).ok, true)
    const subject = roles.resolveSubject(MEMBER, { groupJid: GROUP, groupKind: 'ooc' })
    assert.ok(subject.customRoles.some((r) => r.key === 'penjaga-gerbang'))
    assert.equal(subject.oocRank, 20, 'rank kustom tidak menaikkan oocRank (allystarian)')
    assert.deepEqual(roles.listRoleMembers('penjaga-gerbang'), [MEMBER])

    assert.equal(roles.deleteCustomRole(MOD, 'moderator', {}).ok, false, 'core tidak bisa dihapus')
    assert.equal(roles.deleteCustomRole(MOD, 'penjaga-gerbang', {}).ok, true)
    assert.deepEqual(roles.listRoleMembers('penjaga-gerbang'), [], 'grant dicabut semua')
    assert.equal(roles.getRoleDefinition('penjaga-gerbang'), undefined)
    const audit = roles.auditLog(20)
    assert.ok(audit.some((a) => a.action === 'create' && a.roleKey === 'penjaga-gerbang'))
    assert.ok(audit.some((a) => a.action === 'delete' && a.roleKey === 'penjaga-gerbang'))
  } finally { await env.cleanup() }
})

test('command createrole/tag/tagoptout: intersect grup, opt-out, mentionable, cooldown', async () => {
  const env = await makeEnv()
  try {
    env.roles.grant(OWNER, MOD, 'moderator', {})
    await env.emit(MOD, '!createrole Penjaga Gerbang emoji=🛡️ mentionable=on rank=40')
    assert.ok(env.whatsapp.sentTexts.some((s) => /Peran Kustom Dibuat/.test(s.text)))
    await env.emit(MOD, `!role grant @${MEMBER.split('@')[0]} penjaga-gerbang`, { mentionedJids: [MEMBER] })
    await env.emit(MOD, `!role grant @${MEMBER2.split('@')[0]} penjaga-gerbang`, { mentionedJids: [MEMBER2] })
    // Member luar grup diberi role: tidak ikut ter-tag (intersect peserta).
    const outsider = '6285555555555@s.whatsapp.net'
    env.roles.grant(MOD, outsider, 'penjaga-gerbang', {})
    env.roles.setMentionOptOut(MEMBER2, true)

    const sentBefore = env.whatsapp.sentTexts.length
    await env.emit(MOD, '!tag penjaga-gerbang kumpul ya')
    const tagMsg = env.whatsapp.sentTexts.slice(sentBefore).find((s) => /Penjaga Gerbang/.test(s.text))
    assert.ok(tagMsg, 'tag terkirim')
    assert.ok(tagMsg.options.mentions.includes(MEMBER), 'member ber-role di-tag')
    assert.ok(!tagMsg.options.mentions.includes(MOD), 'pengirim dikeluarkan')
    assert.ok(!tagMsg.options.mentions.includes(MEMBER2), 'opt-out dihormati')
    assert.ok(!tagMsg.options.mentions.includes(outsider), 'luar grup tidak di-tag')

    // Cooldown grup+role.
    await env.emit(ADMIN, '!tag penjaga-gerbang lagi')
    assert.ok(env.whatsapp.sentTexts.some((s) => /Tag Terlalu Cepat/.test(s.text)))

    // Role tidak mentionable: member ditolak.
    env.roles.createCustomRole(MOD, { name: 'Rahasia', mentionable: false })
    env.roles.grant(MOD, MEMBER2, 'rahasia', {})
    env.roles.setMentionOptOut(MEMBER2, false)
    await env.emit(MEMBER, '!tag rahasia halo')
    assert.ok(env.whatsapp.sentTexts.some((s) => /tidak bisa di-tag member/.test(s.text)))
    // Staff boleh tag role tidak mentionable.
    const before2 = env.whatsapp.sentTexts.length
    await env.emit(EXTRA_OWNER, '!tag rahasia halo staff')
    assert.ok(env.whatsapp.sentTexts.slice(before2).some((s) => /Rahasia/.test(s.text) && s.options.mentions.includes(MEMBER2)))

    await env.emit(MEMBER, '!tagoptout status')
    assert.ok(env.whatsapp.sentTexts.some((s) => /Status Tag Peran/.test(s.text)))
    await env.emit(ADMIN, '!role list')
    assert.ok(env.whatsapp.sentTexts.some((s) => /Daftar Peran Terdaftar/.test(s.text) && /Penjaga Gerbang/.test(s.text)))
  } finally { await env.cleanup() }
})

test('suite: canonical LID/PN warn + isBanned exact', async () => {
  const env = await makeEnv()
  try {
    const { suite } = env
    suite.recordIdentity(MEMBER, '111222333@lid')
    const w1 = suite.addAutomodWarn(GROUP, '111222333@lid', 'antilink')
    const w2 = suite.addAutomodWarn(GROUP, MEMBER, 'antilink')
    assert.equal(w1.count, 1)
    assert.equal(w2.count, 2, 'LID dan PN satu ledger')
    suite.ban(GROUP, MEMBER, ADMIN, 'test')
    assert.equal(suite.isBanned(GROUP, MEMBER), true)
    assert.equal(suite.isBanned(GROUP, '62833333333330@s.whatsapp.net'), false, 'substring tidak ikut ban')
  } finally { await env.cleanup() }
})
