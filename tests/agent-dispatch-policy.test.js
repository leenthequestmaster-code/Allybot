import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import {
  AGENT_DISPATCH_BLOCKED_COMMANDS,
  AGENT_DISPATCH_EXCLUDED_CATEGORIES,
  AGENT_DISPATCH_EXCLUDED_COMMANDS,
  BOT_ROOM_MEDIA_COMMANDS,
  getAgentDispatchDenialReason,
  isBotRoomMediaCommand,
  isDispatchableByAgent,
} from '../dist/framework/agent-dispatch-policy.js'
import { buildDispatchCatalog } from '../dist/services/allyssea-agent-service.js'
import { isAllowedPublicMenuCommand } from '../dist/framework/plugins/ai.js'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createSentryPlugin } from '../dist/framework/plugins/sentry.js'
import { technicalPlugin } from '../dist/framework/plugins/technical.js'
import { createAiPlugin } from '../dist/framework/plugins/ai.js'
import { developerModePlugin } from '../dist/framework/plugins/developer-mode.js'
import { codebasePlugin } from '../dist/framework/plugins/codebase.js'
import { diagnosticsPlugin } from '../dist/framework/plugins/diagnostics.js'
import { menuPlugin } from '../dist/framework/plugins/menu.js'
import { groupPlugin } from '../dist/framework/plugins/group.js'
import { createWelcomeLeavePlugin } from '../dist/framework/plugins/welcome-leave.js'
import { createGroupSafetyPlugin } from '../dist/framework/plugins/group-safety.js'
import { createGroupModerationPlugin } from '../dist/framework/plugins/group-moderation.js'
import { createModerationSuitePlugin } from '../dist/framework/plugins/moderation-suite.js'
import { createGroupSetupMissionPlugin } from '../dist/framework/plugins/group-setup-mission.js'
import { utilityPlugin } from '../dist/framework/plugins/utility.js'
import { userToolsPlugin } from '../dist/framework/plugins/user-tools.js'
import { mediaPlugin } from '../dist/framework/plugins/media.js'
import { toolsSearchPlugin } from '../dist/framework/plugins/tools-search.js'
import { createAfkPlugin } from '../dist/framework/plugins/afk.js'
import { createCommunityPlugin } from '../dist/framework/plugins/community.js'
import { rolesPlugin } from '../dist/framework/plugins/roles.js'
import { remoteOpsPlugin } from '../dist/framework/plugins/remote-ops.js'
import { createSuggestPlugin } from '../dist/framework/plugins/suggest.js'
import { createMenfessPlugin } from '../dist/framework/plugins/menfess.js'
import { createRekapPlugin } from '../dist/framework/plugins/rekap.js'
import { createChessPlugin } from '../dist/framework/plugins/chess.js'
import { createMinigamesPlugin } from '../dist/framework/plugins/minigames.js'
import { createArcadePlugin } from '../dist/framework/plugins/arcade.js'
import { reminderPlugin } from '../dist/framework/plugins/reminder.js'
import { certificatePlugin } from '../dist/framework/plugins/certificate.js'
import { exifPlugin } from '../dist/framework/plugins/exif.js'
import { downloaderPlugin } from '../dist/framework/plugins/downloader.js'
import { quranPlugin } from '../dist/framework/plugins/quran.js'
import { sholatPlugin } from '../dist/framework/plugins/sholat.js'
import { doaPlugin } from '../dist/framework/plugins/doa.js'
import { createVideoPlugin } from '../dist/framework/plugins/video.js'

// Fase 3 Wave 1 — A-H1 (+ R-A02, R-A03, R-J1-03, R-J3-01-enforcement).
// Menguji single source of truth `isDispatchableByAgent()` + penegakan
// yang sama dipakai katalog (`buildDispatchCatalog`) dan eksekusi
// (`dispatch_bot_tool.execute` memakai `getAgentDispatchDenialReason`
// setelah resolve — logika resolve-lalu-cek yang sama diuji di sini
// lewat `commands.get()` pada registry live).

// ---------- unit: predicate murni ----------

test('isDispatchableByAgent menolak hidden / permission / scope internal', () => {
  assert.equal(isDispatchableByAgent({ name: 'x', hidden: true }), false)
  assert.equal(isDispatchableByAgent({ name: 'x', permission: 'group.admin' }), false)
  assert.equal(isDispatchableByAgent({ name: 'x', scope: 'internal' }), false)
  assert.equal(getAgentDispatchDenialReason({ name: 'x', hidden: true }), 'not-public')
})

test('isDispatchableByAgent menolak semua kategori terkecuali', () => {
  for (const category of AGENT_DISPATCH_EXCLUDED_CATEGORIES) {
    assert.equal(isDispatchableByAgent({ name: 'x', category }), false, category)
    assert.equal(getAgentDispatchDenialReason({ name: 'x', category }), 'category', category)
  }
  assert.equal(isDispatchableByAgent({ name: 'x', category: 'tools' }), true)
})

test('isDispatchableByAgent menolak nama + alias di daftar blokir/manual-only', () => {
  // R-A01: cek dilakukan pada nama kanonik + alias (bukan string input).
  assert.equal(isDispatchableByAgent({ name: 'kick', aliases: ['tendang'] }), false)
  // 'tendang' sebagai nama-bare bukan anggota daftar — perlindungannya
  // adalah resolve-dulu: get('tendang') mengembalikan def 'kick' yang
  // diblokir (diuji lewat registry live di bawah). Def literal bernama
  // 'tendang' tanpa alias memang dispatchable — dan memang tidak ada.
  assert.equal(isDispatchableByAgent({ name: 'tendang' }), true)
  assert.equal(getAgentDispatchDenialReason({ name: 'kick' }), 'blocked')
  assert.equal(isDispatchableByAgent({ name: 'menfess', aliases: ['fess', 'menfes'] }), false)
  assert.equal(isDispatchableByAgent({ name: 'fess' }), false)
  assert.equal(getAgentDispatchDenialReason({ name: 'menfess' }), 'manual-only')
  assert.equal(isDispatchableByAgent({ name: 'ai' }), false)
  assert.equal(isDispatchableByAgent({ name: 'diag' }), false)
  assert.equal(isDispatchableByAgent({ name: 'pin' }), true)
  assert.equal(getAgentDispatchDenialReason({ name: 'pin' }), null)
})

test('appeal dikunci (G3) — manual-only eksplisit + kategori moderation', () => {
  assert.ok(AGENT_DISPATCH_EXCLUDED_COMMANDS.has('appeal'))
  assert.equal(isDispatchableByAgent({ name: 'appeal', category: 'moderation' }), false)
  assert.equal(isDispatchableByAgent({ name: 'appeal' }), false)
})

test('isBotRoomMediaCommand memakai nama kanonik + alias (R-J1-03)', () => {
  assert.equal(isBotRoomMediaCommand({ name: 'vid', aliases: ['video', 'omnivid', 'i2v', 'vidomni'] }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'tourl' }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'ytmp3', aliases: ['yta', 'ytaudio', 'yt2mp3'] }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'tik2mp3', aliases: ['ttmp3', 'tiktokaudio', 'tikmp3'] }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'vcompress', aliases: ['vshrink'] }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'ss', aliases: ['screenshot'] }), true)
  assert.equal(isBotRoomMediaCommand({ name: 'cuaca' }), false)
  assert.equal(isBotRoomMediaCommand({ name: 'wiki' }), false)
  assert.equal(isBotRoomMediaCommand({ name: 'qr' }), false)
  // Semua nama R-J1-03 ada di daftar media.
  for (const name of ['vid', 'tourl', 'ytmp3', 'ytmp4', 'tik', 'tik2mp3', 'vcompress', 'vtrim', 'vspeed', 'vmute', 'vvn', 'saudio', 'tovideo', 'compress', 'emojimix', 'spack', 'ss', 'scanqr']) {
    assert.ok(BOT_ROOM_MEDIA_COMMANDS.has(name), name)
  }
})

test('buildDispatchCatalog tidak memuat command yang diblokir (katalog = policy yang sama)', () => {
  const blockedOnly = [
    { name: 'menfess', aliases: ['confess', 'fess'], category: 'utility', scope: 'private' },
    { name: 'suggest', aliases: ['saran'], category: 'group', scope: 'both' },
    { name: 'report', aliases: ['lapor'], category: 'group', scope: 'both' },
    { name: 'appeal', aliases: [], category: 'moderation' },
    { name: 'blockmenfess', aliases: ['blockmf'], category: 'utility', scope: 'private' },
    { name: 'pay', aliases: [], category: 'economy' },
    { name: 'kick', aliases: ['tendang'], category: 'moderation' },
    { name: 'ai', aliases: [], category: 'tools' },
    { name: 'diag', aliases: [], category: 'tools' },
  ]
  assert.equal(buildDispatchCatalog({ list: () => blockedOnly }), '')
})

// R-J3-01-terkait-enforcement: di registry produksi user-tools TIDAK
// terdaftar (R-J3-01, dikerjakan agen J3) — `get()` mengembalikan
// undefined sehingga `execute` menolaknya sebagai "tidak tersedia".
// Policy TIDAK mengkhususkan user-tools: bila terdaftar, mereka adalah
// command publik biasa. Test ini mengunci semantik itu.
test('user-tools tidak terdaftar = tidak bisa di-dispatch; policy tidak mengkhususkan mereka', () => {
  const withoutUserTools = { get: () => undefined, list: () => [] }
  for (const name of ['kurs', 'note', 'tz', 'clean']) {
    assert.equal(withoutUserTools.get(name), undefined, name)
  }
  for (const def of [
    { name: 'kurs', aliases: ['currency', 'fx', 'rate'], category: 'tools', scope: 'both' },
    { name: 'note', aliases: ['notes', 'catatan'], category: 'tools', scope: 'both' },
    { name: 'tz', aliases: ['timezone', 'zona', 'jam'], category: 'tools', scope: 'both' },
    { name: 'clean', aliases: ['cleanurl', 'untrack'], category: 'tools', scope: 'both' },
  ]) {
    assert.equal(isDispatchableByAgent(def), true, def.name)
  }
})

// ---------- matriks live: registry nyata (255 command, skenario test-parity) ----------

// Harness disalin dari tests/plugin-readiness.test.js (HEAD 8b74fa0).
function isolateLegacyBoot() {
  const forbidden = '() => { throw new Error("Readiness must not execute external operations") }'
  const modules = new Map([
    ['music-config.js', 'export const loadConfig = () => ({ timezone_offset: 7, owners: [], premium_users: [], premium_groups: [] });'],
    ['music-limiter.js', `export const restoreLimits = () => {}; export const startRolloverInterval = () => {}; export const checkQuota = ${forbidden}; export const consumeQuota = ${forbidden};`],
    ['music-service.js', `export const initMusic = async () => {}; export const searchAndDownload = ${forbidden}; export class MusicError extends Error {}`],
    ['amprem-auto-limiter.js', `export const restoreAutoLimits = () => {}; export const checkAutoLimit = ${forbidden}; export const consumeAutoLimit = ${forbidden};`],
    ['amprem-auto-session.js', `export const restoreAutoSessions = () => {}; ${['saveAutoSession', 'getAutoSession', 'clearAutoSession', 'markAccountVerified', 'removeTempSession', 'findAccount', 'listAccounts', 'removeAccount', 'getLoginSent', 'markLoginSent', 'runGc'].map((name) => `export const ${name} = ${forbidden};`).join(' ')}`],
    ['amprem-scheduler.js', `export const restoreSchedulerState = () => {}; export const shouldRunBackup = ${forbidden}; export const shouldRunGc = ${forbidden};`],
  ])
  const replaced = new Set()
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      const name = url.split('/').at(-1)
      if (url.includes('/dist/services/') && modules.has(name)) {
        replaced.add(name)
        return { format: 'module', source: modules.get(name), shortCircuit: true }
      }
      return nextLoad(url, context)
    },
  })
  return { hooks, replaced, expected: [...modules.keys()] }
}

const logger = pino({ level: 'silent' })

const SERVICE_NAMES = [
  'afk', 'suggestion', 'group-configuration', 'developer-mode', 'platform-guardrails',
  'group-moderation', 'redis', 'group-safety', 'group-moderation-suite', 'chat-history',
  'downloader', 'quota', 'roles', 'community', 'chess', 'minigames', 'arcade', 'reminder',
  'note', 'aegis-queue', 'menfess', 'video',
]

function stubService(name) {
  const target = () => undefined
  const proxy = new Proxy(target, {
    get(_target, property) {
      if (property === 'name') return name
      if (property === 'then') return undefined
      if (property === Symbol.toPrimitive) return () => name
      return proxy
    },
    apply() { return proxy },
  })
  return proxy
}

function fakeWhatsapp() {
  const noop = () => () => undefined
  return {
    isConnected: true,
    currentStatus: 'connected',
    userJid: 'bot@s.whatsapp.net',
    onMessage: noop,
    onGroupParticipantUpdate: noop,
    onConnectionState: noop,
    async sendText() {},
    async sendNativeQuickReplies() {},
    async getGroupMetadata() {
      return { jid: 'group@g.us', subject: 'Readiness', participants: [] }
    },
    async getGroupInviteLink() { return undefined },
    async start() {},
    async close() {},
  }
}

test('matriks 255 command: allowed vs blocked sesuai policy (registry live)', async (t) => {
  const isolation = isolateLegacyBoot()
  t.after(() => isolation.hooks.deregister())
  t.mock.method(globalThis, 'setInterval', () => ({ unref() {} }))
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Readiness must not use network') })
  const { spotifyPlugin } = await import('../dist/framework/plugins/spotify.js')
  const { createVerifyPlugin } = await import('../dist/framework/plugins/verify.js')
  assert.deepEqual([...isolation.replaced].sort(), isolation.expected.sort(), 'all legacy storage/network boundaries must be replaced')

  const root = mkdtempSync(join(tmpdir(), 'allybot-dispatch-matrix-'))
  const whatsapp = fakeWhatsapp()
  const framework = new ApplicationFramework(
    {
      commandPrefix: '!',
      defaultCooldownMs: 0,
      botOwnerJid: 'owner@s.whatsapp.net',
      databasePath: join(root, 'core.sqlite'),
      codebaseExportEnabled: true,
      characterGuideSessionTtlSeconds: 1_800,
      groupContextOocCooldownMs: 30_000,
      groupContextOocWindowMs: 600_000,
      groupContextOocMaxPerWindow: 3,
    },
    logger,
    whatsapp,
  )
  for (const name of SERVICE_NAMES) framework.registerService(stubService(name))
  const failures = []
  framework.events.on('plugin.failed', ({ name, error }) => {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
  })

  // Sama seperti tests/plugin-readiness.test.js (skenario test-parity).
  framework.registerPlugin(createSentryPlugin({ isEnabled: false, captureError() {}, captureMessage() {}, close: async () => {} }))
  framework.registerPlugin(technicalPlugin)
  framework.registerPlugin(createAiPlugin({ fallbackEnabled: false }))
  framework.registerPlugin(createRekapPlugin(whatsapp, { fallbackEnabled: false }))
  framework.registerPlugin(developerModePlugin)
  framework.registerPlugin(codebasePlugin)
  framework.registerPlugin(diagnosticsPlugin)
  framework.registerPlugin(menuPlugin)
  framework.registerPlugin(groupPlugin)
  framework.registerPlugin(createCommunityPlugin(whatsapp))
  framework.registerPlugin(rolesPlugin)
  framework.registerPlugin(remoteOpsPlugin)
  framework.registerPlugin(createWelcomeLeavePlugin(whatsapp))
  framework.registerPlugin(createGroupSafetyPlugin(whatsapp))
  framework.registerPlugin(createGroupModerationPlugin(whatsapp))
  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(createGroupSetupMissionPlugin(whatsapp))
  framework.registerPlugin(utilityPlugin)
  framework.registerPlugin(userToolsPlugin)
  framework.registerPlugin(reminderPlugin)
  framework.registerPlugin(certificatePlugin)
  framework.registerPlugin(createAfkPlugin(whatsapp))
  framework.registerPlugin(createSuggestPlugin(whatsapp))
  framework.registerPlugin(createChessPlugin(whatsapp))
  framework.registerPlugin(createMinigamesPlugin(whatsapp))
  framework.registerPlugin(createArcadePlugin(whatsapp, { service: stubService('arcade') }))
  framework.registerPlugin(exifPlugin)
  framework.registerPlugin(mediaPlugin)
  framework.registerPlugin(downloaderPlugin)
  framework.registerPlugin(spotifyPlugin)
  framework.registerPlugin(createVerifyPlugin(whatsapp))
  framework.registerPlugin(toolsSearchPlugin)
  framework.registerPlugin(quranPlugin)
  framework.registerPlugin(sholatPlugin)
  framework.registerPlugin(doaPlugin)
  framework.registerPlugin(createMenfessPlugin(whatsapp))
  framework.registerPlugin(createVideoPlugin(whatsapp))

  try {
    await framework.start()
    assert.deepEqual(failures, [], 'every active plugin must load without collisions')
    const all = framework.commands.list()
    assert.equal(all.length, 255, 'registry test-parity harus 255 command')
    const byName = new Map(all.map((cmd) => [cmd.name, cmd]))

    // A-H1: 6 command sensitif + seluruh keluarga menfess/suggest/report.
    // (Command ekonomi `pay`/`transfer`/`bank` dst. tidak terdaftar di
    // registry — phantom per R-A06 — jadi diuji sebagai def literal di
    // atas, bukan lewat byName.)
    const mustBlock = [
      'menfess', 'stopmenfess', 'blockmenfess', 'offmenfess', 'onmenfess',
      'suggest', 'report', 'appeal', 'safety', 'leave',
      'replysaran', 'replyreport', 'blocksaran', 'blockreport',
      'kick', 'ban', 'mute', 'warn', 'modaction',
      'vps', 'restart', 'auth', 'broadcast', 'remoteleave', 'ai', 'vn', 'diag', 'health', 'reaksi',
      'role', 'createrole', 'deleterole', 'tag', 'tagoptout', 'automod',
    ]
    for (const name of mustBlock) {
      const cmd = byName.get(name)
      assert.ok(cmd, `command ${name} harus terdaftar di registry`)
      assert.equal(isDispatchableByAgent(cmd), false, `${name} harus diblokir agent`)
    }
    // R-A01/R-A02: alias yang dulu bocor lewat cek nama-mentah — resolve
    // via get() lalu cek nama kanonik + alias.
    const mustBlockAliases = [
      'fess', 'menfes', 'confess', 'endmenfess', 'stopmf', 'blockmf',
      'menfessoff', 'offmenfes', 'menfesoff', 'menfesson', 'onmenfes', 'menfeson',
      'saran', 'lapor', 'tendang', 'moderate', 'bc', 'hostinfo', 'sysinfo',
      'reboot', 'sban', 'botexit', 'groupleave',
    ]
    for (const alias of mustBlockAliases) {
      const cmd = framework.commands.get(alias)
      assert.ok(cmd, `alias ${alias} harus resolve ke command`)
      assert.equal(isDispatchableByAgent(cmd), false, `alias ${alias} (-> ${cmd.name}) harus diblokir agent`)
    }
    // R-A03: tidak ada command kategori moderation yang lolos.
    for (const cmd of all) {
      if ((cmd.category ?? '').trim().toLowerCase() === 'moderation') {
        assert.equal(isDispatchableByAgent(cmd), false, `${cmd.name} (moderation) harus diblokir agent`)
      }
    }
    // R-J1-03: keluarga media diperluas — dispatchable di full room tapi
    // room-gated di OOC (isBotRoomMediaCommand true).
    const mediaGated = [
      'vid', 'tourl', 'ytmp3', 'ytmp4', 'tik', 'tik2mp3', 'vcompress', 'vtrim',
      'vspeed', 'vmute', 'vvn', 'saudio', 'tovideo', 'compress', 'emojimix',
      'spack', 'ss', 'scanqr', 'reaction', 'trace',
    ]
    for (const name of mediaGated) {
      const cmd = byName.get(name)
      assert.ok(cmd, `command ${name} harus terdaftar di registry`)
      assert.equal(isDispatchableByAgent(cmd), true, `${name} boleh di-dispatch di full room`)
      assert.equal(isBotRoomMediaCommand(cmd), true, `${name} harus room-gated di OOC`)
    }
    // Sampel command publik yang harus tetap bisa di-dispatch agent.
    for (const name of ['gempa', 'buku', 'lagu', 'nasihat', 'negara', 'puzzle', 'pin', 'cuaca', 'wiki', 'qr', '8ball', 'sticker', 'img', 'quran', 'sholat', 'doa', 'exif', 'remind', 'catur', 'wordle', 'roll', 'rps', 'google', 'tts', 'ayat', 'pokemon', 'series', 'arti', 'avatar', 'kuis']) {
      const cmd = byName.get(name)
      assert.ok(cmd, `command ${name} harus terdaftar di registry`)
      assert.equal(isDispatchableByAgent(cmd), true, `${name} harus boleh di-dispatch agent`)
    }
    // Jalur !ai memakai daftar yang sama (LOCKED = shared set): keluarga
    // menfess + appeal juga tertolak di sana. !vn ikut tertolak — turn AI
    // yang sama dengan !ai, tidak boleh di-RUN_CMD/di-dispatch agent.
    for (const name of ['menfess', 'stopmenfess', 'blockmenfess', 'offmenfess', 'onmenfess', 'suggest', 'report', 'appeal', 'vn']) {
      assert.equal(isAllowedPublicMenuCommand(byName.get(name)), false, `${name} harus tertolak di jalur !ai`)
    }
    assert.equal(isAllowedPublicMenuCommand(byName.get('pin')), true)
    assert.equal(isAllowedPublicMenuCommand(byName.get('cuaca')), true)

    // Matriks penuh: hitung blocked vs allowed; snapshot agar drift
    // (command baru / perubahan policy) gagal eksplisit, bukan diam-diam.
    let blocked = 0
    let allowed = 0
    const blockedNames = []
    for (const cmd of all) {
      if (isDispatchableByAgent(cmd)) allowed += 1
      else {
        blocked += 1
        blockedNames.push(cmd.name)
      }
    }
    t.diagnostic(`dispatch matrix: ${allowed} allowed / ${blocked} blocked of ${all.length}`)
    t.diagnostic(`blocked: ${blockedNames.sort().join(', ')}`)
    assert.equal(allowed + blocked, 255)
    // Snapshot terukur dari registry live test-parity (243) + policy ini:
    // 133 blocked dan 110 allowed (termasuk enam command publik baru). (Catatan: +5 command moderasi/role
    // kustom/tag/automod semua blocked, dan !role yang sebelumnya allowed
    // kini blocked karena bisa grant/revoke role; +1 !stikerchlona fun
    // publik allowed, sama seperti !potret.)
    // Bila angka berubah, itu drift registry/policy yang harus diputuskan
    // sadar — bukan silent pass.
    assert.equal(blocked, 133)
    assert.equal(allowed, 122)
  } finally {
    await framework.stop()
    rmSync(root, { recursive: true, force: true })
  }
})
