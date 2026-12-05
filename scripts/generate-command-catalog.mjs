// scripts/generate-command-catalog.mjs
//
// R-C01 [High] — generator katalog command Allybot dari `commands.list()` (runtime).
//
// Sumber kebenaran = registry runtime, BUKAN grep: grep melewatkan loop
// (`resolvecase`/`dismisscase` di group-safety.ts) dan salah hitung kategori /
// permission / hidden dinamis (`removebg` hidden-nya bergantung env).
// Harness load plugin disalin dari tests/plugin-readiness.test.js (stub service
// + fake WhatsApp + pengganti modul legacy music/amprem; tanpa service init,
// tanpa socket WA, tanpa DB produksi, tanpa network).
//
// Pemakaian:
//   node scripts/generate-command-catalog.mjs [full|default|roleplay|test-parity]
//       [--out <path>] [--check]
//   Default: skenario `full`, output `command-catalog.md` di root repo.
//   --check: render di memori dan bandingkan dengan file; exit 1 bila berbeda
//   (dipakai test pengunci tests/catalog-regeneration.test.js).
//
// Keputusan desain (R-C01, didokumentasikan juga di PR):
//   (a) Command hidden TETAP dicantumkan, ditandai `[hidden]` — katalog adalah
//       inventaris command terdaftar, bukan `!menu` (`!menu` hanya menampilkan
//       visible set; lihat menu.ts:650).
//   (b) Command kondisional yang mati pada skenario lain TETAP dicantumkan
//       dengan kolom Kondisi (flag/profil yang menghidupkannya), agar katalog
//       tidak kembali berbohong saat flag berubah.
//   (c) `user-tools` (`kurs, note, tz, clean`) TIDAK ada di katalog ini karena
//       plugin-nya tidak diregistrasi di `src/index.ts` (R-J3-01, diperbaiki
//       agen J3 secara paralel). Setelah registrasi J3 mendarat, jalankan ulang
//       generator — katalog bertambah 4 command.
//   (d) Contoh pemakaian hanya diambil dari `COMMAND_HELP_MAP` untuk command
//       yang punya entri; command tanpa entri ditandai `—`, contoh TIDAK
//       dikarang. Entri phantom di help map (6 kunci, R-C04 Wave 3) tidak
//       pernah muncul di sini karena lookup hanya memakai nama registry.
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const requireRepo = createRequire(join(REPO_ROOT, 'package.json'))

// 45 command phantom di katalog lama (Fase 1 §3.2, Wave 0 §4.1) — diverifikasi
// hilang dari registry runtime pada skenario `full` maupun `test-parity`.
// Dicantumkan di katalog hasil generate sebagai jejak audit, dan dipakai test
// pengunci untuk menegaskan tidak ada satu pun yang muncul kembali.
export const PHANTOM_REMOVED = {
  economy: ['vela', 'bank', 'tax', 'taxbayar'],
  governance: ['continuity', 'handoff', 'invite', 'join', 'joinrequests', 'retcon'],
  group: ['ooc', 'setgroup', 'whitelistooc'],
  owner: ['bankpolicy', 'bankreward', 'banksweep'],
  tools: [
    'bookmark', 'bookmarks', 'calc', 'convert', 'features', 'find', 'forget',
    'knowledge', 'knowledgeexport', 'lirik', 'privacy', 'quote', 'setknowledge',
    'source', 'status', 'text2img', 'uptime',
  ],
  'your-character': [
    'cancel', 'character', 'consent', 'daftar', 'deletecharacter', 'guider',
    'pause', 'retry', 'savecharacter', 'scene', 'setscene', 'timerp',
  ],
}
export const PHANTOM_REMOVED_ALL = Object.values(PHANTOM_REMOVED).flat().sort()

// Command user-tools: terdefinisi di src/framework/plugins/user-tools.ts tapi
// tidak diregistrasi di src/index.ts (R-J3-01). Generator TIDAK mengarang
// katalog untuk mereka; bagian ini hanya dipakai untuk catatan di header.
export const USER_TOOLS_COMMANDS = ['kurs', 'note', 'tz', 'clean']

// Skenario mengikuti kondisi registrasi persis src/index.ts:235-274.
// `full` = permukaan terluas yang bisa dihidupkan produksi (semua flag ON,
// profil general) — skenario default katalog yang di-commit.
export const SCENARIOS = {
  full: {
    ai: true, general: true, userTools: false, profile: 'general',
    flags: {
      AI_ENABLED: 'true', CODEBASE_EXPORT_ENABLED: 'true', DIAGNOSTICS_ENABLED: 'true',
      SUGGEST_ENABLED: 'true', MENFESS_ENABLED: 'true',
    },
  },
  default: {
    ai: false, general: true, userTools: false, profile: 'general',
    flags: {
      AI_ENABLED: 'false', CODEBASE_EXPORT_ENABLED: 'false', DIAGNOSTICS_ENABLED: 'false',
      SUGGEST_ENABLED: 'true', MENFESS_ENABLED: 'true',
    },
  },
  roleplay: {
    ai: false, general: false, userTools: false, profile: 'roleplay',
    flags: {
      AI_ENABLED: 'false', CODEBASE_EXPORT_ENABLED: 'false', DIAGNOSTICS_ENABLED: 'false',
      SUGGEST_ENABLED: 'true', MENFESS_ENABLED: 'true',
    },
  },
  'test-parity': {
    ai: true, general: true, userTools: true, profile: 'general',
    flags: {
      AI_ENABLED: 'true', CODEBASE_EXPORT_ENABLED: 'true', DIAGNOSTICS_ENABLED: 'true',
      SUGGEST_ENABLED: 'true', MENFESS_ENABLED: 'true',
    },
  },
}

// ---- isolasi boot legacy (disalin dari tests/plugin-readiness.test.js) ----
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

const SERVICE_NAMES = ['afk', 'suggestion', 'group-configuration', 'developer-mode', 'platform-guardrails', 'group-moderation', 'redis', 'group-safety', 'group-moderation-suite', 'chat-history', 'downloader', 'quota', 'community', 'chess', 'minigames', 'arcade', 'reminder', 'note', 'aegis-queue', 'menfess', 'video']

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
    sent: [],
    onMessage: noop,
    onGroupParticipantUpdate: noop,
    onConnectionState: noop,
    async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) },
    async getGroupMetadata() { return { jid: 'group@g.us', subject: 'CatalogGen', participants: [] } },
    async getGroupInviteLink() { return undefined },
    async start() {},
    async close() {},
  }
}

let bootIsolated = false
let savedSetInterval = null
let savedFetch = null
let rejectionHandler = null
let exceptionHandler = null

function installIsolation() {
  if (bootIsolated) return
  bootIsolated = true
  isolateLegacyBoot()
  savedSetInterval = globalThis.setInterval
  globalThis.setInterval = () => ({ unref() {} })
  savedFetch = globalThis.fetch
  // JANGAN melempar dari fetch: satori (visual-card engine) memicu fetch
  // latar (font preload) yang tidak di-catch pemanggilnya — rejection yang
  // dilempar akan menjadi unhandledRejection dan menggagalkan file test di
  // bawah node:test meski ada listener. Promise yang tidak pernah selesai
  // tetap tidak memakai network sama sekali, dan tidak ada jalur load yang
  // menunggu fetch ini (terbukti dry-run Wave 0: satu-satunya fetch adalah
  // preload font satori).
  globalThis.fetch = () => new Promise(() => {})
  // Satori (visual-card engine) memicu fetch latar saat load font; catat saja.
  rejectionHandler = (e) => console.log('[warn] unhandledRejection:', e?.message ?? String(e))
  exceptionHandler = (e) => console.log('[warn] uncaughtException:', e?.message ?? String(e))
  process.on('unhandledRejection', rejectionHandler)
  process.on('uncaughtException', exceptionHandler)
}

function uninstallIsolation() {
  if (savedSetInterval) globalThis.setInterval = savedSetInterval
  if (savedFetch) globalThis.fetch = savedFetch
  if (rejectionHandler) process.off('unhandledRejection', rejectionHandler)
  if (exceptionHandler) process.off('uncaughtException', exceptionHandler)
}

// Daftar plugin mengikuti urutan src/index.ts:235-274. `condition` = kondisi
// index.ts yang menghidupkan plugin; 'Selalu' = diregistrasi tanpa kondisi.
async function pluginSteps(whatsapp, scenario, mods) {
  const ai = scenario.ai
  const general = scenario.general
  const steps = []
  const add = (name, plugin, condition = 'Selalu') => { if (plugin) steps.push({ name, plugin, condition }) }
  add('sentry', mods.createSentryPlugin({ isEnabled: false, captureError() {}, captureMessage() {}, close: async () => {} }))
  add('technical', mods.technicalPlugin)
  add('ai', ai ? mods.createAiPlugin({ whatsapp, fallbackEnabled: false }) : null, 'AI_ENABLED=true')
  add('rekap', ai ? mods.createRekapPlugin(whatsapp, { fallbackEnabled: false }) : null, 'AI_ENABLED=true')
  add('developer-mode', mods.developerModePlugin)
  add('codebase', ai ? mods.codebasePlugin : null, 'CODEBASE_EXPORT_ENABLED=true')
  add('diagnostics', ai ? mods.diagnosticsPlugin : null, 'DIAGNOSTICS_ENABLED=true')
  add('menu', mods.menuPlugin)
  add('group', mods.groupPlugin)
  add('community', mods.createCommunityPlugin(whatsapp))
  add('remote-ops', mods.remoteOpsPlugin)
  add('welcome-leave', mods.createWelcomeLeavePlugin(whatsapp))
  add('group-safety', mods.createGroupSafetyPlugin(whatsapp))
  add('group-moderation', mods.createGroupModerationPlugin(whatsapp))
  add('moderation-suite', mods.createModerationSuitePlugin(whatsapp))
  add('group-setup-mission', mods.createGroupSetupMissionPlugin(whatsapp))
  add('utility', mods.utilityPlugin)
  add('reminder', mods.reminderPlugin)
  add('certificate', mods.certificatePlugin)
  add('afk', mods.createAfkPlugin(whatsapp))
  add('suggest', mods.createSuggestPlugin(whatsapp), 'SUGGEST_ENABLED=true')
  if (scenario.userTools) add('user-tools', mods.userToolsPlugin, 'Belum diregistrasi di src/index.ts (R-J3-01)')
  add('chess', general ? mods.createChessPlugin(whatsapp) : null, 'BOT_PROFILE=general')
  add('minigames', general ? mods.createMinigamesPlugin(whatsapp) : null, 'BOT_PROFILE=general')
  add('arcade', general ? mods.createArcadePlugin(whatsapp, { service: stubService('arcade') }) : null, 'BOT_PROFILE=general')
  add('exif', general ? mods.exifPlugin : null, 'BOT_PROFILE=general')
  add('media', general ? (scenario.userTools ? mods.mediaPlugin : mods.createMediaPlugin({ whatsapp })) : null, 'BOT_PROFILE=general')
  add('downloader', general ? mods.downloaderPlugin : null, 'BOT_PROFILE=general')
  add('spotify', general ? mods.spotifyPlugin : null, 'BOT_PROFILE=general')
  add('verify', general ? mods.createVerifyPlugin(whatsapp) : null, 'BOT_PROFILE=general')
  add('tools-search', general ? mods.toolsSearchPlugin : null, 'BOT_PROFILE=general')
  add('quran', general ? mods.quranPlugin : null, 'BOT_PROFILE=general')
  add('sholat', general ? mods.sholatPlugin : null, 'BOT_PROFILE=general')
  add('doa', general ? mods.doaPlugin : null, 'BOT_PROFILE=general')
  add('menfess', general ? mods.createMenfessPlugin(whatsapp) : null, 'MENFESS_ENABLED=true, BOT_PROFILE=general')
  add('video', general ? mods.createVideoPlugin(whatsapp) : null, 'BOT_PROFILE=general')
  return steps
}

async function importPluginModules() {
  const dist = (p) => `${REPO_ROOT}/dist/${p}`
  const [
    { ApplicationFramework },
    { createSentryPlugin },
    { technicalPlugin },
    { createAiPlugin },
    { developerModePlugin },
    { codebasePlugin },
    { diagnosticsPlugin },
    { menuPlugin },
    { groupPlugin },
    { createWelcomeLeavePlugin },
    { createGroupSafetyPlugin },
    { createGroupModerationPlugin },
    { createModerationSuitePlugin },
    { createGroupSetupMissionPlugin },
    { utilityPlugin },
    { userToolsPlugin },
    { mediaPlugin, createMediaPlugin },
    { toolsSearchPlugin },
    { createAfkPlugin },
    { createCommunityPlugin },
    { remoteOpsPlugin },
    { createSuggestPlugin },
    { createMenfessPlugin },
    { createRekapPlugin },
    { createChessPlugin },
    { createMinigamesPlugin },
    { createArcadePlugin },
    { reminderPlugin },
    { certificatePlugin },
    { exifPlugin },
    { downloaderPlugin },
    { quranPlugin },
    { sholatPlugin },
    { doaPlugin },
    { createVideoPlugin },
    { spotifyPlugin },
    { createVerifyPlugin },
    { COMMAND_HELP_MAP },
  ] = await Promise.all([
    import(dist('framework/application.js')),
    import(dist('framework/plugins/sentry.js')),
    import(dist('framework/plugins/technical.js')),
    import(dist('framework/plugins/ai.js')),
    import(dist('framework/plugins/developer-mode.js')),
    import(dist('framework/plugins/codebase.js')),
    import(dist('framework/plugins/diagnostics.js')),
    import(dist('framework/plugins/menu.js')),
    import(dist('framework/plugins/group.js')),
    import(dist('framework/plugins/welcome-leave.js')),
    import(dist('framework/plugins/group-safety.js')),
    import(dist('framework/plugins/group-moderation.js')),
    import(dist('framework/plugins/moderation-suite.js')),
    import(dist('framework/plugins/group-setup-mission.js')),
    import(dist('framework/plugins/utility.js')),
    import(dist('framework/plugins/user-tools.js')),
    import(dist('framework/plugins/media.js')),
    import(dist('framework/plugins/tools-search.js')),
    import(dist('framework/plugins/afk.js')),
    import(dist('framework/plugins/community.js')),
    import(dist('framework/plugins/remote-ops.js')),
    import(dist('framework/plugins/suggest.js')),
    import(dist('framework/plugins/menfess.js')),
    import(dist('framework/plugins/rekap.js')),
    import(dist('framework/plugins/chess.js')),
    import(dist('framework/plugins/minigames.js')),
    import(dist('framework/plugins/arcade.js')),
    import(dist('framework/plugins/reminder.js')),
    import(dist('framework/plugins/certificate.js')),
    import(dist('framework/plugins/exif.js')),
    import(dist('framework/plugins/downloader.js')),
    import(dist('framework/plugins/quran.js')),
    import(dist('framework/plugins/sholat.js')),
    import(dist('framework/plugins/doa.js')),
    import(dist('framework/plugins/video.js')),
    import(dist('framework/plugins/spotify.js')),
    import(dist('framework/plugins/verify.js')),
    import(dist('framework/command-help-registry.js')),
  ])
  return {
    ApplicationFramework, createSentryPlugin, technicalPlugin, createAiPlugin,
    developerModePlugin, codebasePlugin, diagnosticsPlugin, menuPlugin, groupPlugin,
    createWelcomeLeavePlugin, createGroupSafetyPlugin, createGroupModerationPlugin,
    createModerationSuitePlugin, createGroupSetupMissionPlugin, utilityPlugin,
    userToolsPlugin, mediaPlugin, createMediaPlugin, toolsSearchPlugin,
    createAfkPlugin, createCommunityPlugin, remoteOpsPlugin, createSuggestPlugin,
    createMenfessPlugin, createRekapPlugin, createChessPlugin, createMinigamesPlugin,
    createArcadePlugin, reminderPlugin, certificatePlugin, exifPlugin,
    downloaderPlugin, quranPlugin, sholatPlugin, doaPlugin, createVideoPlugin,
    spotifyPlugin, createVerifyPlugin, COMMAND_HELP_MAP,
  }
}

/**
 * Load seluruh plugin pada satu skenario dan kembalikan registry runtime.
 * Atribusi per-plugin dilakukan kumulatif (framework segar per prefix
 * langkah, diff `list()` antar langkah) agar plugin yang bergantung pada
 * plugin lain tetap terhitung — bukan per-plugin standalone.
 */
export async function loadRegistry(scenarioName = 'full') {
  const scenario = SCENARIOS[scenarioName]
  if (!scenario) throw new Error(`Skenario katalog tidak dikenal: ${scenarioName} (pilih: ${Object.keys(SCENARIOS).join(', ')})`)
  installIsolation()
  const pino = requireRepo('pino')
  const logger = pino({ level: 'silent' })
  const mods = await importPluginModules()
  const whatsapp = fakeWhatsapp()
  const steps = await pluginSteps(whatsapp, scenario, mods)

  const makeFramework = () => {
    const root = mkdtempSync(join(tmpdir(), 'allybot-catalog-gen-'))
    const fw = new mods.ApplicationFramework({
      commandPrefix: '!',
      defaultCooldownMs: 0,
      botOwnerJid: 'owner@s.whatsapp.net',
      databasePath: join(root, 'core.sqlite'),
      codebaseExportEnabled: true,
      characterGuideSessionTtlSeconds: 1800,
      groupContextOocCooldownMs: 30000,
      groupContextOocWindowMs: 600000,
      groupContextOocMaxPerWindow: 3,
    }, logger, whatsapp)
    for (const name of SERVICE_NAMES) fw.registerService(stubService(name))
    return { fw, root }
  }

  const failures = []
  const attribution = new Map() // command name -> { plugin, condition }
  let prevNames = new Set()
  let framework = null
  let root = null
  for (let i = 0; i < steps.length; i++) {
    const { fw, root: r } = makeFramework()
    fw.events.on('plugin.failed', ({ name, error }) => failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`))
    for (let j = 0; j <= i; j++) {
      try { fw.registerPlugin(steps[j].plugin) } catch (e) { failures.push(`register ${steps[j].name}: ${e.message}`) }
    }
    await fw.plugins.loadAndInitialize()
    await fw.plugins.ready()
    const states = fw.plugins.list()
    for (const s of states.filter((e) => e.state !== 'ready')) failures.push(`not-ready ${s.name}:${s.state}`)
    const names = new Set(fw.commands.list().map((c) => c.name))
    for (const name of names) {
      if (!prevNames.has(name)) attribution.set(name, { plugin: steps[i].name, condition: steps[i].condition })
    }
    prevNames = names
    whatsapp.sent.length = 0
    if (i < steps.length - 1) {
      await fw.plugins.unload().catch(() => {})
      rmSync(r, { recursive: true, force: true })
    } else {
      framework = fw
      root = r
    }
  }

  const commands = framework.commands.list().map((c) => ({
    name: c.name,
    aliases: [...(c.aliases ?? [])].sort(),
    category: c.category ?? '(tanpa kategori)',
    description: c.description ?? '',
    hidden: !!c.hidden,
    permission: c.permission ?? null,
    scope: c.scope ?? null,
    cooldownMs: c.cooldownMs ?? null,
    menuOrder: c.menuOrder ?? null,
    plugin: attribution.get(c.name)?.plugin ?? '(tidak diketahui)',
    condition: attribution.get(c.name)?.condition ?? 'Selalu',
    helpUsage: mods.COMMAND_HELP_MAP[c.name]?.usage ?? null,
  })).sort((a, b) => a.name.localeCompare(b.name))

  const helpPhantomKeys = Object.keys(mods.COMMAND_HELP_MAP)
    .filter((k) => !commands.some((c) => c.name === k)).sort()
  const meta = {
    scenario: scenarioName,
    profile: scenario.profile,
    flags: scenario.flags,
    total: commands.length,
    hidden: commands.filter((c) => c.hidden).length,
    visible: commands.filter((c) => !c.hidden).length,
    menuVisible: commands.filter((c) => !c.hidden && c.name !== 'menu').length,
    withHelp: commands.filter((c) => c.helpUsage).length,
    withoutHelp: commands.filter((c) => !c.helpUsage).length,
    helpPhantomKeys,
    removebgApiKeySet: Boolean(process.env.REMOVEBG_API_KEY?.trim()),
    pluginFailures: failures,
    missingUserTools: USER_TOOLS_COMMANDS.filter((n) => !commands.some((c) => c.name === n)),
  }
  const dispose = async () => {
    if (framework) await framework.plugins.unload().catch(() => {})
    if (root) rmSync(root, { recursive: true, force: true })
    // Isolasi (fetch/setInterval override + penangan rejection) SENGAJA tidak
    // dicabut: satori (visual-card engine) memicu fetch latar saat load font
    // yang bisa selesai SETELAH dispose; mencabut handler membuat rejection
    // itu tidak tertangani dan menggagalkan proses pemanggil (test runner).
  }
  return { commands, meta, framework, whatsapp, dispose }
}

export function accessLabel(permission) {
  if (!permission) return 'Member'
  if (permission === 'group.admin') return 'Admin grup'
  if (permission === 'bot.owner') return 'Owner'
  if (permission === 'admin') return 'Admin'
  if (permission.startsWith('developer.mode')) return 'Developer'
  return permission
}

function esc(cell) {
  return String(cell ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()
}

function byCategory(commands) {
  const groups = new Map()
  for (const c of commands) {
    if (!groups.has(c.category)) groups.set(c.category, [])
    groups.get(c.category).push(c)
  }
  for (const list of groups.values()) {
    list.sort((a, b) => (a.menuOrder ?? Number.MAX_SAFE_INTEGER) - (b.menuOrder ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name))
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

export function renderCatalog({ commands, meta }) {
  const lines = []
  lines.push('# Katalog Command Allybot — Hasil Generate dari Registry')
  lines.push('')
  lines.push('> Dokumen ini **dihasilkan otomatis** dari `commands.list()` (runtime) oleh')
  lines.push('> `scripts/generate-command-catalog.mjs`. Jangan edit manual — jalankan')
  lines.push('> `node scripts/generate-command-catalog.mjs` untuk regenerasi, lalu commit')
  lines.push('> hasilnya. Setiap entri di sini punya implementasi yang terdaftar di')
  lines.push('> `src/framework/plugins/*` pada skenario di bawah. Test pengunci:')
  lines.push('> `tests/catalog-regeneration.test.js` (katalog == `!menu` visible set == registry).')
  lines.push('')
  lines.push('## Skenario')
  lines.push('')
  lines.push(`Skenario: **${meta.scenario}** — permukaan ${meta.scenario === 'full' ? 'terluas yang bisa dihidupkan produksi (semua flag kondisional ON)' : meta.scenario === 'default' ? 'flag default produksi' : meta.scenario === 'roleplay' ? 'profil roleplay (blok general mati)' : 'permukaan persis tests/plugin-readiness.test.js'}. Jumlah command live bergantung pada flag/env produksi, jadi skenario selalu dicantumkan di sini.`)
  lines.push('')
  lines.push('| Flag / Profil | Nilai saat generate |')
  lines.push('|---|---|')
  lines.push(`| \`BOT_PROFILE\` | \`${meta.profile}\` |`)
  for (const [flag, value] of Object.entries(meta.flags)) lines.push(`| \`${flag}\` | \`${value}\` |`)
  lines.push(`| \`REMOVEBG_API_KEY\` terset | \`${meta.removebgApiKeySet ? 'ya (maka !removebg terlihat)' : 'tidak (maka !removebg hidden)'}\` |`)
  lines.push('')
  lines.push(`Total: **${meta.total} command** (${meta.menuVisible} terlihat di \`!menu\`, ${meta.hidden} hidden).`)
  lines.push('')
  lines.push('## Cara baca')
  lines.push('')
  lines.push('- Prefix default `!`, dapat berubah per grup via `!setprefix`.')
  lines.push('- Penanda `[hidden]` = command tersembunyi dari menu utama tapi tetap bisa dipakai.')
  lines.push('- Kolom **Akses** diturunkan dari `permission` registry: Member = tanpa permission, Admin grup = `group.admin`, Owner = `bot.owner`, Developer = `developer.mode.*`.')
  lines.push('- Kolom **Kondisi** = kondisi `src/index.ts` yang menghidupkan plugin pemilik command. `Selalu` = diregistrasi tanpa kondisi.')
  lines.push(`- Kolom **Contoh** diambil dari \`COMMAND_HELP_MAP\` bila ada; ${meta.withoutHelp} dari ${meta.total} command belum punya entri bantuan di sana dan ditandai '—' — contoh TIDAK dikarang.`)
  lines.push('')
  lines.push('## Catatan penting')
  lines.push('')
  if (meta.missingUserTools.length > 0) {
    lines.push(`- **User-tools belum terdaftar (R-J3-01).** Command \`${meta.missingUserTools.map((n) => `!${n}`).join('`, `')}\` terdefinisi di \`src/framework/plugins/user-tools.ts\` tetapi plugin-nya tidak diregistrasi di \`src/index.ts\`, jadi tidak ada di katalog ini. Agen J3 sedang memperbaiki registrasi itu secara paralel; setelah mendarat, jalankan ulang generator — katalog bertambah ${meta.missingUserTools.length} command.`)
  }
  lines.push('- **Tidak ada command ekonomi / karakter / governance / knowledge / owner.** Katalog lama mengklaim 45 command semacam itu (seluruh seksi economy, governance, owner, your-character dan sebagian tools/group); semuanya tidak terdaftar di registry dan sudah dihapus — daftarnya di bawah sebagai jejak audit. Flag `ECONOMY_ENABLED`, `CHARACTER_GUIDE_ENABLED`, `GROUP_CONTEXT_ENABLED`, dan `WEB_COMPANION_ENABLED` hanya didefinisikan di `config.ts` dan tidak pernah dibaca di luar itu, jadi tidak menghidupkan fitur apa pun.')
  lines.push('')
  lines.push('### Command yang dihapus dari katalog lama (45 phantom)')
  lines.push('')
  lines.push('Nama-nama ini diklaim katalog lama (terakhir diubah 2026-10-10) tetapi tidak terdaftar sebagai nama primer di registry — 2 hanya ada sebagai alias command lain (`invite` → alias `!link`, `text2img` → alias `!img`), 43 tidak ada sama sekali.')
  lines.push('')
  for (const [section, names] of Object.entries(PHANTOM_REMOVED)) {
    lines.push(`- **${section}** (${names.length}): ${names.map((n) => `\`!${n}\``).join(', ')}`)
  }
  lines.push('')
  for (const [category, list] of byCategory(commands)) {
    lines.push(`## ${category} (${list.length})`)
    lines.push('')
    lines.push('| Command | Akses | Kondisi | Fungsi | Contoh |')
    lines.push('|---|---|---|---|---|')
    for (const c of list) {
      const aliases = c.aliases.length > 0 ? ` (${c.aliases.join(', ')})` : ''
      const hidden = c.hidden ? ' [hidden]' : ''
      lines.push(`| \`!${c.name}\`${aliases}${hidden} | ${accessLabel(c.permission)} | ${esc(c.condition)} | ${esc(c.description) || '—'} | ${c.helpUsage ? esc(c.helpUsage) : '—'} |`)
    }
    lines.push('')
  }
  lines.push(`Total: ${meta.total} command terdaftar (skenario ${meta.scenario}, profil ${meta.profile}). Regenerasi: \`node scripts/generate-command-catalog.mjs\`.`)
  lines.push('')
  return lines.join('\n')
}

// Parser katalog hasil generate (dipakai test pengunci). Mengembalikan
// Map nama -> { name, aliases, hidden, section, access, condition,
// description, example }. Baris dipisah pada `|` yang tidak di-escape.
export function parseCatalog(text) {
  const entries = new Map()
  let section = null
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line.startsWith('## ')) {
      const sectionMatch = line.match(/^##\s+(\S+)\s+\(\d+\)\s*$/)
      section = sectionMatch ? sectionMatch[1] : null
      continue
    }
    if (!section || !line.startsWith('| `!')) continue
    const cells = line.split(/(?<!\\)\|/).map((s) => s.trim())
    // cells: ['', '`!name` (aliases) [hidden]', 'Akses', 'Kondisi', 'Fungsi', 'Contoh', '']
    if (cells.length < 7) continue
    const head = cells[1]
    const nameMatch = head.match(/^`!([a-z0-9][a-z0-9_-]*)`(?: \(([^)]*)\))?( \[hidden\])?$/)
    if (!nameMatch) continue
    const unesc = (s) => s.replace(/\\\|/g, '|')
    entries.set(nameMatch[1], {
      name: nameMatch[1],
      aliases: nameMatch[2] ? nameMatch[2].split(',').map((a) => a.trim()).filter(Boolean).sort() : [],
      hidden: Boolean(nameMatch[3]),
      section,
      access: cells[2],
      condition: unesc(cells[3]),
      description: unesc(cells[4]),
      example: cells[5] === '—' ? null : unesc(cells[5]),
    })
  }
  return entries
}

// ---- CLI ----
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const args = process.argv.slice(2)
  const scenarioName = args.find((a) => !a.startsWith('--')) || process.env.CATALOG_SCENARIO || 'full'
  const outIdx = args.indexOf('--out')
  const outPath = outIdx >= 0 ? args[outIdx + 1] : join(REPO_ROOT, 'command-catalog.md')
  const check = args.includes('--check')
  const reg = await loadRegistry(scenarioName)
  try {
    const rendered = renderCatalog(reg)
    if (check) {
      const current = readFileSync(outPath, 'utf8')
      if (current === rendered) {
        console.log(`OK: ${outPath} sinkron dengan registry (skenario ${scenarioName}, ${reg.meta.total} command)`)
      } else {
        console.error(`DRIFT: ${outPath} berbeda dari hasil generate (skenario ${scenarioName}, ${reg.meta.total} command). Jalankan tanpa --check untuk regenerasi.`)
        process.exitCode = 1
      }
    } else {
      writeFileSync(outPath, rendered)
      console.log(`Wrote ${outPath} (skenario ${scenarioName}: ${reg.meta.total} command, ${reg.meta.menuVisible} visible di !menu, ${reg.meta.hidden} hidden, ${reg.meta.withoutHelp} tanpa contoh bantuan)`)
      if (reg.meta.pluginFailures.length > 0) {
        console.error(`PERINGATAN: ${reg.meta.pluginFailures.length} kegagalan plugin: ${reg.meta.pluginFailures.join('; ')}`)
        process.exitCode = 2
      }
    }
  } finally {
    await reg.dispose()
  }
}
