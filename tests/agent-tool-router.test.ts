/**
 * Fase 2 token diet (router R2) — contract + integrasi.
 * Desain: `allybot-fase2-router-design-2026-12-07.md` §11.
 *
 * Unit (murni, tanpa model): pemilihan profil tiap trigger (positif +
 * negatif), `enable_extra_tools`, compound gate 3 high-impact, fallback,
 * arsip telemetri, prompt sadar-profil.
 * Integrasi (stub server OpenAI-compatible, tanpa model live): tool yang
 * benar-benar terkirim di request step-0 + arsip JSONL per turn.
 */
import assert from 'node:assert/strict'
import { afterAll, beforeAll, describe, test } from 'vitest'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALL_AGENT_TOOLS,
  buildFullToolSet,
  CHAT_CORE_TOOLS,
  collectEnabledExtraTools,
  composeActiveTools,
  createEnableExtraToolsTool,
  ENABLE_EXTRA_TOOLS_NAME,
  EXTRA_TOOLS_ENUM,
  HIGH_IMPACT_TOOLS,
  isEscalatableToolName,
  selectToolsForTurn,
  type AgentToolRouterContext,
} from '../src/services/agent-tool-router.js'
import {
  appendTurnTelemetry,
  wibDateString,
  type AgentTurnTelemetryArchiveRecord,
} from '../src/services/agent-telemetry-archive.js'
import {
  buildAgentToolRulesBlock,
  buildDispatchCatalog,
  AllysseaAgentService,
  ENABLE_EXTRA_TOOLS_NOTE,
} from '../src/services/allyssea-agent-service.js'

const CTX_GROUP: AgentToolRouterContext = { isGroup: true, isRpGroup: false, hasMedia: false, quotedHasMedia: false }
const CTX_DM: AgentToolRouterContext = { isGroup: false, isRpGroup: false, hasMedia: false, quotedHasMedia: false }
const CTX_RP: AgentToolRouterContext = { isGroup: true, isRpGroup: true, hasMedia: false, quotedHasMedia: false }

function select(text: string, ctx: AgentToolRouterContext = CTX_GROUP, quotedText = '') {
  return selectToolsForTurn({ messageText: text, quotedText }, ctx)
}

describe('router: profil inti + fallback (§6)', () => {
  test('tanpa trigger → inti saja + enable_extra_tools', () => {
    const s = select('halo, lagi apa?', CTX_DM)
    assert.equal(s.profile, 'chat_core')
    assert.deepEqual(s.triggerHits, [])
    assert.deepEqual([...s.tools], [...CHAT_CORE_TOOLS, ENABLE_EXTRA_TOOLS_NAME])
  })

  test('obrolan biasa tidak memicu tool apa pun', () => {
    for (const text of ['p', 'halo', 'lagi apa?', 'wkwk lucu banget', 'oke deh, makasih ya']) {
      assert.deepEqual(select(text, CTX_DM).triggerHits, [], text)
    }
  })

  test('fail-open: 31 tool penuh, tanpa enable_extra_tools', () => {
    const full = buildFullToolSet()
    assert.equal(full.length, 31)
    assert.equal(new Set(full).size, 31)
    assert.ok(!full.includes(ENABLE_EXTRA_TOOLS_NAME))
    assert.deepEqual([...full].sort(), [...ALL_AGENT_TOOLS].sort())
    for (const name of CHAT_CORE_TOOLS) assert.ok(full.includes(name), name)
    for (const name of HIGH_IMPACT_TOOLS) assert.ok(full.includes(name), name)
  })

  test('daftar inti = 9 tool §3.1, high-impact tidak ada di enum eskalasi', () => {
    assert.equal(CHAT_CORE_TOOLS.length, 11)
    assert.equal(EXTRA_TOOLS_ENUM.length, 17)
    for (const name of HIGH_IMPACT_TOOLS) assert.ok(!isEscalatableToolName(name), name)
    for (const name of EXTRA_TOOLS_ENUM) assert.ok(!CHAT_CORE_TOOLS.includes(name), name)
  })
})

describe('router: 12 tool aman §4.1 (Neon §4b verbatim)', () => {
  test('rp_check_character: positif + negatif', () => {
    assert.ok(select('!kartu', CTX_RP).triggerHits.includes('rp_check_character'))
    assert.ok(select('cek karakter dong', CTX_DM).triggerHits.includes('rp_check_character'))
    assert.ok(select('status karakter Aizori gimana?', CTX_DM).triggerHits.includes('rp_check_character'))
    // Perilaku verbatim Neon §4b: `\b` akhir pola membuat "cek karakterku"
    // (tanpa batas kata setelah "karakter") TIDAK cocok — dicatat di sini
    // sebagai pin, bukan bug; kandidat tuning dari data canary.
    assert.ok(!select('cek karakterku dong', CTX_DM).triggerHits.includes('rp_check_character'))
    // §11 negatif: kata "karakter" polos di grup OOC tidak memicu.
    assert.ok(!select('karakter orang itu keras', CTX_GROUP).triggerHits.includes('rp_check_character'))
    assert.ok(!select('status WA dia apa?', CTX_GROUP).triggerHits.includes('rp_check_character'))
    // Cabang isRpGroup: kata polos memicu hanya di grup RP.
    assert.ok(select('tier char ku berapa?', CTX_RP).triggerHits.includes('rp_check_character'))
    assert.ok(!select('tier char ku berapa?', CTX_GROUP).triggerHits.includes('rp_check_character'))
  })

  test('rp_check_sona: positif + negatif', () => {
    assert.ok(select('cek sona aku berapa?', CTX_DM).triggerHits.includes('rp_check_sona'))
    assert.ok(select('saldo sona ku tinggal berapa', CTX_DM).triggerHits.includes('rp_check_sona'))
    // "saldo" / "koin" tanpa "sona" tidak memicu (bentrok Vela).
    assert.ok(!select('saldo Vela ku berapa?', CTX_DM).triggerHits.includes('rp_check_sona'))
    assert.ok(!select('koinnya habis buat jajan', CTX_DM).triggerHits.includes('rp_check_sona'))
  })

  test('rp_world_pulse: positif + negatif', () => {
    assert.ok(select('world pulse hari ini gimana?', CTX_DM).triggerHits.includes('rp_world_pulse'))
    assert.ok(select('tanggal rp hari ini tanggal berapa?', CTX_DM).triggerHits.includes('rp_world_pulse'))
    assert.ok(!select('berita dunia hari ini apa?', CTX_DM).triggerHits.includes('rp_world_pulse'))
    assert.ok(!select('cuaca hari ini gimana?', CTX_DM).triggerHits.includes('rp_world_pulse'))
  })

  test('fetch_webpage: URL + kata kerja tautan; quotedText ikut', () => {
    assert.ok(select('tolong baca https://example.com/artikel ini', CTX_DM).triggerHits.includes('fetch_webpage'))
    assert.ok(select('ringkas link ini dong', CTX_DM, 'https://example.com/x').triggerHits.includes('fetch_webpage'))
    assert.ok(select('tolong ringkas ini', CTX_DM, 'https://example.com/x').triggerHits.includes('fetch_webpage'))
    assert.ok(!select('buka puasa jam berapa?', CTX_DM).triggerHits.includes('fetch_webpage'))
    assert.ok(!select('baca buku apa yang bagus?', CTX_DM).triggerHits.includes('fetch_webpage'))
  })

  test('wiki_lookup: positif + pengecualian wiki internal', () => {
    assert.ok(select('cari di wikipedia tentang Majapahit', CTX_DM).triggerHits.includes('wiki_lookup'))
    assert.ok(select('apa itu ensiklopedia?', CTX_DM).triggerHits.includes('wiki_lookup'))
    assert.ok(!select('baca wiki internal Allyssea soal Sona', CTX_DM).triggerHits.includes('wiki_lookup'))
    assert.ok(!select('aturan wiki allyssea yang baru', CTX_DM).triggerHits.includes('wiki_lookup'))
  })

  test('weather_lookup: positif + pengecualian cuaca rp', () => {
    assert.ok(select('cuaca Jakarta besok gimana?', CTX_DM).triggerHits.includes('weather_lookup'))
    assert.ok(select('prakiraan cuaca hari ini', CTX_DM).triggerHits.includes('weather_lookup'))
    assert.ok(!select('cuaca rp hari ini cerah?', CTX_DM).triggerHits.includes('weather_lookup'))
    assert.ok(!select('hati lagi panas banget nih', CTX_DM).triggerHits.includes('weather_lookup'))
  })

  test('prayer_times: positif + cerita kasual tidak memicu', () => {
    assert.ok(select('jadwal sholat hari ini jam berapa?', CTX_DM).triggerHits.includes('prayer_times'))
    assert.ok(select('kapan maghrib?', CTX_DM).triggerHits.includes('prayer_times'))
    assert.ok(!select('habis maghrib aku makan', CTX_DM).triggerHits.includes('prayer_times'))
    assert.ok(!select('ketiduran sampai subuh', CTX_DM).triggerHits.includes('prayer_times'))
  })

  test('manage_reminder: positif + bedakan dari save_user_fact', () => {
    assert.ok(select('ingetin aku jam 8 besok', CTX_DM).triggerHits.includes('manage_reminder'))
    assert.ok(select('pasang reminder buat besok pagi', CTX_DM).triggerHits.includes('manage_reminder'))
    assert.ok(!select('inget ya kalau aku alergi kacang', CTX_DM).triggerHits.includes('manage_reminder'))
    assert.ok(!select('inget gak kemarin kita ketemu?', CTX_DM).triggerHits.includes('manage_reminder'))
  })

  test('chess_lookup: positif + kiasan tidak memicu', () => {
    assert.ok(select('rating caturku di chess.com berapa?', CTX_DM).triggerHits.includes('chess_lookup'))
    assert.ok(select('main catur yuk', CTX_DM).triggerHits.includes('chess_lookup'))
    assert.ok(!select('dia cuma pion dalam permainan ini', CTX_DM).triggerHits.includes('chess_lookup'))
  })

  test('flow_studio: positif + stiker/pencarian gambar tidak memicu', () => {
    assert.ok(select('buatkan gambar kucing yang lucu', CTX_DM).triggerHits.includes('flow_studio'))
    assert.ok(select('bikin poster acara besok', CTX_DM).triggerHits.includes('flow_studio'))
    assert.ok(select('edit foto ini jadi anime', CTX_DM, '', ).triggerHits.includes('flow_studio'))
    assert.ok(!select('bikin stiker brat dong', CTX_DM).triggerHits.includes('flow_studio'))
    assert.ok(!select('cari gambar kucing', CTX_DM).triggerHits.includes('flow_studio'))
    assert.ok(!select('carikan foto pinterest yang aesthetic', CTX_DM).triggerHits.includes('flow_studio'))
  })

  test('save_user_fact: positif + perhatian kasual tidak memicu', () => {
    assert.ok(select('inget ya kalau aku alergi kacang', CTX_DM).triggerHits.includes('save_user_fact'))
    assert.ok(select('catat ya bahwa aku suka kopi pahit', CTX_DM).triggerHits.includes('save_user_fact'))
    assert.ok(select('panggil aku Budi mulai sekarang', CTX_DM).triggerHits.includes('save_user_fact'))
    assert.ok(!select('jangan lupa makan ya', CTX_DM).triggerHits.includes('save_user_fact'))
    assert.ok(!select('ingetin aku jam 8', CTX_DM).triggerHits.includes('save_user_fact'))
  })
})

describe('router: 3 compound gate high-impact §4.2', () => {
  test('tag_all_group_members: positif, negatif, bukan-grup, quoted saja', () => {
    assert.ok(select('tagall dong', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    assert.ok(select('@all tolong merapat', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    assert.ok(select('panggil semua member ke sini', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    // §11 negatif.
    assert.ok(!select('jangan tagall dulu', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    assert.ok(!select('tadi siapa yang tagall?', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    assert.ok(!select('kenapa @all tadi?', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
    // Bukan grup → tidak memicu.
    assert.ok(!select('tagall dong', CTX_DM).triggerHits.includes('tag_all_group_members'))
    // Hanya di quotedText → tidak memicu (scope messageText saja).
    assert.ok(!select('setuju', CTX_GROUP, 'tagall dong').triggerHits.includes('tag_all_group_members'))
    // Mention satu orang bukan tagall.
    assert.ok(!select('tag @Raka dong', CTX_GROUP).triggerHits.includes('tag_all_group_members'))
  })

  test('schedule_group_message: positif, negatif, pengecualian kata eksplisit', () => {
    assert.ok(select('jadwalkan pengumuman ini besok jam 9', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    assert.ok(select('kirim pesan ini besok jam 10 ya', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    assert.ok(select('umumkan nanti jam 8', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    assert.ok(!select('jadwal rapat besok jam berapa?', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    assert.ok(!select('kapan jadwal sholat besok?', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    // Kata kerja eksplisit mengalahkan negatif.
    assert.ok(select('jadwalkan jadwal rapat besok', CTX_GROUP).triggerHits.includes('schedule_group_message'))
    // Hanya di quotedText → tidak memicu.
    assert.ok(!select('oke', CTX_GROUP, 'jadwalkan ini besok').triggerHits.includes('schedule_group_message'))
  })

  test('set_afk_status: positif + negatif orang ketiga', () => {
    assert.ok(select('!afk lagi makan dulu', CTX_DM).triggerHits.includes('set_afk_status'))
    assert.ok(select('aku mau afk bentar', CTX_DM).triggerHits.includes('set_afk_status'))
    assert.ok(select('pasang afk dong', CTX_DM).triggerHits.includes('set_afk_status'))
    // §11 negatif.
    assert.ok(!select('si Raka lagi afk', CTX_DM).triggerHits.includes('set_afk_status'))
    assert.ok(!select('dia masih afk ya?', CTX_DM).triggerHits.includes('set_afk_status'))
    assert.ok(!select('apakah Raka afk?', CTX_DM).triggerHits.includes('set_afk_status'))
  })
})

describe('router: 6 trigger baru §4.3', () => {
  test('archive_aggregate: statistik saja, "rekap" polos tidak memicu', () => {
    assert.ok(select('grup sepi kah hari ini?', CTX_GROUP).triggerHits.includes('archive_aggregate'))
    assert.ok(select('berapa banyak pesan hari ini?', CTX_GROUP).triggerHits.includes('archive_aggregate'))
    assert.ok(select('siapa paling aktif di grup?', CTX_GROUP).triggerHits.includes('archive_aggregate'))
    assert.ok(select('statistik grup minggu ini', CTX_GROUP).triggerHits.includes('archive_aggregate'))
    assert.ok(!select('rekap obrolan kemarin dong', CTX_GROUP).triggerHits.includes('archive_aggregate'))
    assert.ok(!select('rekap rapat kemarin', CTX_GROUP).triggerHits.includes('archive_aggregate'))
  })

  test('list_directory vs lookup_person', () => {
    assert.ok(select('daftar member grup ini siapa saja?', CTX_GROUP).triggerHits.includes('list_directory'))
    assert.ok(select('list anggota grup dong', CTX_GROUP).triggerHits.includes('list_directory'))
    assert.ok(!select('siapa itu Raka?', CTX_GROUP).triggerHits.includes('list_directory'))
  })

  test('recall_user_memory vs save_user_fact', () => {
    assert.ok(select('apa yang kamu ingat tentang aku?', CTX_DM).triggerHits.includes('recall_user_memory'))
    assert.ok(select('inget nggak tentang aku?', CTX_DM).triggerHits.includes('recall_user_memory'))
    assert.ok(!select('inget ya kalau aku alergi kacang', CTX_DM).triggerHits.includes('recall_user_memory'))
  })

  test('web_search: sempit, "cari X" polos bukan tool ini', () => {
    assert.ok(select('cari berita terkini soal pemilu', CTX_DM).triggerHits.includes('web_search'))
    assert.ok(select('googling harga emas hari ini', CTX_DM).triggerHits.includes('web_search'))
    assert.ok(!select('cari restoran enak di Bandung', CTX_DM).triggerHits.includes('web_search'))
  })

  test('load_writing_skill: menulis/menyunting/audit', () => {
    assert.ok(select('tuliskan cerita pendek tentang hujan', CTX_DM).triggerHits.includes('load_writing_skill'))
    assert.ok(select('tolong sunting teks ini', CTX_DM, 'paragraf panjang...').triggerHits.includes('load_writing_skill'))
    assert.ok(select('audit tulisan ini dong', CTX_DM).triggerHits.includes('load_writing_skill'))
    assert.ok(!select('lagi apa? cerita dong', CTX_DM).triggerHits.includes('load_writing_skill'))
  })

  test('run_sandbox_compute: komputasi berat saja', () => {
    assert.ok(select('buatkan simulasi dadu 1000 iterasi', CTX_DM).triggerHits.includes('run_sandbox_compute'))
    assert.ok(select('hitung peluang menang dengan 2 dadu', CTX_DM).triggerHits.includes('run_sandbox_compute'))
    // §11 negatif.
    assert.ok(!select('hitung 2+2', CTX_DM).triggerHits.includes('run_sandbox_compute'))
    assert.ok(!select('berapa 15% dari 200?', CTX_DM).triggerHits.includes('run_sandbox_compute'))
  })

  test('profil berubah bila ada trigger', () => {
    const s = select('buatkan gambar kucing', CTX_DM)
    assert.equal(s.profile, 'chat_core_plus_triggers')
    assert.deepEqual(s.triggerHits, ['flow_studio'])
    assert.ok(s.tools.includes('flow_studio'))
  })
})

describe('enable_extra_tools (§5)', () => {
  test('tool luar inti hanya muncul SETELAH dipanggil', () => {
    const base = select('halo', CTX_DM).tools
    assert.ok(!base.includes('flow_studio'))
    // Tanpa panggilan eskalasi → tidak berubah.
    assert.equal(composeActiveTools(base, [{ toolCalls: [] }]), undefined)
    // Setelah dipanggil → masuk set.
    const after = composeActiveTools(base, [
      { toolCalls: [{ toolName: ENABLE_EXTRA_TOOLS_NAME, input: { tools: ['flow_studio'] } }] },
    ])
    assert.ok(after?.includes('flow_studio'))
    assert.ok(after?.includes(ENABLE_EXTRA_TOOLS_NAME))
  })

  test('high-impact tidak bisa dibuka lewat eskalasi', () => {
    const steps = [
      { toolCalls: [{ toolName: ENABLE_EXTRA_TOOLS_NAME, input: { tools: ['tag_all_group_members', 'schedule_group_message', 'set_afk_status'] } }] },
    ]
    assert.deepEqual(collectEnabledExtraTools(steps), [])
    // Nama di luar enum / bukan string / sudah aktif → diabaikan.
    assert.deepEqual(
      collectEnabledExtraTools([
        { toolCalls: [{ toolName: ENABLE_EXTRA_TOOLS_NAME, input: { tools: ['tidak_ada_tool', 42, 'flow_studio', 'flow_studio'] } }] },
      ]),
      ['flow_studio'],
    )
    assert.deepEqual(collectEnabledExtraTools([{ toolCalls: [{ toolName: 'flow_studio', input: {} }] }]), [])
  })

  test('executor: konfirmasi + callback, nama high-impact diabaikan', async () => {
    const seen: string[][] = []
    const def = createEnableExtraToolsTool((names) => seen.push([...names])) as unknown as {
      execute: (args: { tools: readonly string[] }) => Promise<{ ok: boolean; enabled: readonly string[] }>
    }
    const ok = await def.execute({ tools: ['flow_studio', 'archive_aggregate'] })
    assert.equal(ok.ok, true)
    assert.deepEqual([...ok.enabled], ['flow_studio', 'archive_aggregate'])
    assert.deepEqual(seen, [['flow_studio', 'archive_aggregate']])
    const ignored = await def.execute({ tools: ['tag_all_group_members'] })
    assert.deepEqual([...ignored.enabled], [])
  })
})

describe('arsip telemetri (§8)', () => {
  function baseRecord(overrides: Partial<AgentTurnTelemetryArchiveRecord> = {}): AgentTurnTelemetryArchiveRecord {
    return {
      at: new Date().toISOString(),
      requestedModel: 'stub-model',
      servingModel: 'stub-model',
      steps: 1,
      inputTokens: 100,
      outputTokens: 20,
      reasoningTokens: 0,
      stepInputTokens: [100],
      toolsCalled: [],
      toolUsage: [],
      toolResultChars: 0,
      attempts: 1,
      attemptTokens: 120,
      contextPolicy: 'full',
      profile: 'chat_core',
      activeTools: [...CHAT_CORE_TOOLS, ENABLE_EXTRA_TOOLS_NAME],
      triggerHits: [],
      extraToolsEnabled: [],
      ...overrides,
    }
  }

  test('baris tertulis + JSON valid + field profil/trigger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fase2-telemetry-'))
    const ok = await appendTurnTelemetry(baseRecord({ profile: 'chat_core_plus_triggers', triggerHits: ['flow_studio'] }), { baseDir: dir })
    assert.equal(ok, true)
    const file = join(dir, `agent-turns-${wibDateString()}.jsonl`)
    assert.ok(existsSync(file), file)
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const row = JSON.parse(lines[0] as string) as Record<string, unknown>
    assert.equal(row.profile, 'chat_core_plus_triggers')
    assert.deepEqual(row.triggerHits, ['flow_studio'])
    assert.deepEqual(row.extraToolsEnabled, [])
    assert.equal(row.servingModel, 'stub-model')
  })

  test('tulis gagal tidak melempar (best-effort)', async () => {
    // baseDir menunjuk ke sebuah FILE, bukan direktori → mkdir gagal.
    const dir = mkdtempSync(join(tmpdir(), 'fase2-telemetry-'))
    const filePath = join(dir, 'bukan-direktori')
    writeFileSync(filePath, 'ini file, bukan direktori')
    const warns: unknown[] = []
    const ok = await appendTurnTelemetry(baseRecord(), {
      baseDir: filePath,
      logger: { warn: (obj: unknown, msg: string) => warns.push(msg) },
    })
    assert.equal(ok, false)
    assert.equal(warns.length, 1)
  })
})

describe('prompt sadar-profil (§7)', () => {
  test('tanpa argumen → blok utuh (kompatibel lama)', () => {
    const block = buildAgentToolRulesBlock()
    assert.match(block, /flow_studio/)
    assert.match(block, /archive_aggregate/)
    assert.match(block, /tag_all_group_members/)
    assert.doesNotMatch(block, /enable_extra_tools/)
  })

  test('set inti: bullet non-aktif hilang + baris enable_extra_tools hadir', () => {
    const core = new Set([...CHAT_CORE_TOOLS, ENABLE_EXTRA_TOOLS_NAME])
    const block = buildAgentToolRulesBlock(core)
    assert.doesNotMatch(block, /Buat\/edit gambar atau video AI/)
    assert.doesNotMatch(block, /panggil `archive_aggregate`/)
    assert.doesNotMatch(block, /panggil `list_directory`/)
    assert.doesNotMatch(block, /tag_all_group_members/)
    // Bullet inti tetap ada.
    assert.match(block, /dispatch_bot_tool/)
    assert.match(block, /read_group_history/)
    assert.match(block, /search_knowledge_vault/)
    assert.match(block, /run_moderation_triage/)
    assert.match(block, /resolve_group_mentions/)
    // Baris dinamis hadir (kalimat persis §7).
    assert.ok(block.includes(ENABLE_EXTRA_TOOLS_NOTE))
  })

  test('set penuh → blok utuh, tanpa baris eskalasi', () => {
    const block = buildAgentToolRulesBlock(new Set(ALL_AGENT_TOOLS))
    assert.equal(block, buildAgentToolRulesBlock())
  })

  test('katalog tidak berubah oleh router', () => {
    const registry = {
      list: () => [
        { name: 'pin', aliases: [], hidden: false, permission: '', description: 'Pinterest', category: 'cari' },
        { name: 'play', aliases: [], hidden: false, permission: '', description: 'putar lagu', category: 'cari' },
      ],
    }
    const catalog = buildDispatchCatalog(registry as never)
    assert.match(catalog, /pin/)
    assert.match(catalog, /play/)
    assert.doesNotMatch(catalog, /enable_extra_tools/)
  })
})

// --- Integrasi: stub server OpenAI-compatible ---------------------------
const GUIDE_JID = '120363400445337843@g.us'
const GUIDE_NAME = '🌻 ⋇ Roleplay Guide & Registration'
const SENDER = '6281000000001@s.whatsapp.net'

function sseChunk(delta: Record<string, unknown>, finishReason: string | null) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-stub',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'stub',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}
const textStep = (text: string) => [
  { delta: { role: 'assistant', content: text }, finishReason: null },
  { delta: {}, finishReason: 'stop' },
]
const toolStep = (text: string, calls: { name: string; args: Record<string, unknown> }[]) => [
  { delta: { role: 'assistant', content: text }, finishReason: null },
  {
    delta: {
      tool_calls: calls.map((c, i) => ({
        index: i,
        id: `call_${i}`,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
    },
    finishReason: null,
  },
  { delta: {}, finishReason: 'tool_calls' },
]

describe('integrasi: tool yang terkirim + arsip per turn', () => {
  let requests: { tools?: { function: { name: string } }[]; messages?: { role: string; content: string }[] }[] = []
  let script: unknown[][] = []
  let baseUrl = ''
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      requests.push(JSON.parse(body) as never)
      const next = script.shift()
      if (!next) { res.writeHead(500); res.end('no script left'); return }
      const parts = next as { delta: Record<string, unknown>; finishReason: string | null }[]
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.end(parts.map((p) => sseChunk(p.delta, p.finishReason)).join('') + 'data: [DONE]\n\n')
    })
  })

  beforeAll(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
  })
  afterAll(async () => {
    await new Promise((r) => server.close(r))
  })

  const fakeServices = new Map<string, unknown>([
    ['allybot-memory', {
      isEnabled: true,
      searchKnowledgeVault: async () => [],
      searchEpisodic: async () => [],
      getUserSlots: async () => [],
    }],
    ['gatekeeper', { listOfficialGroups: () => [], getIdentityAliases: (jid: string) => [jid], getGroupKind: () => 'general' }],
    ['chat-history', { getRecentMessages: async () => [], getMessagesSince: async () => ({ entries: [], scanned: 0, partial: false }) }],
  ])
  const fakeCommands = { list: () => [], get: () => undefined, dispatch: async () => false, register: () => () => {} }

  function makeService(telemetryArchiveDir: string, toolRouterEnabled?: boolean) {
    return new AllysseaAgentService({
      baseUrl,
      apiKey: 'test-key',
      modelId: 'stub-model',
      fallbackEnabled: false,
      telemetryArchiveDir,
      ...(toolRouterEnabled === undefined ? {} : { toolRouterEnabled }),
    })
  }
  function makeInput(instruction: string) {
    return {
      message: {
        id: 'MSG-1', remoteJid: GUIDE_JID, senderJid: SENDER, pushName: 'Vallen',
        text: instruction, groupName: GUIDE_NAME, timestamp: Date.now(), fromMe: false,
      },
      instruction,
      prefix: '!',
      contextPolicy: 'full' as const,
      history: [],
      services: fakeServices as never,
      commands: fakeCommands as never,
    }
  }
  async function readArchiveRow(dir: string): Promise<Record<string, unknown>> {
    const file = join(dir, `agent-turns-${wibDateString()}.jsonl`)
    for (let i = 0; i < 40; i++) {
      if (existsSync(file)) {
        const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
        if (lines.length > 0) return JSON.parse(lines[lines.length - 1] as string) as Record<string, unknown>
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`arsip tidak tertulis di ${dir} (isi: ${existsSync(dir) ? readdirSync(dir).join(',') : 'tidak ada'})`)
  }
  const toolNamesOf = (req: (typeof requests)[number]) =>
    (req.tools ?? []).map((t) => t.function.name).sort()

  test('turn tanpa trigger: hanya inti + enable_extra_tools yang terkirim; arsip chat_core', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fase2-turn-'))
    requests = []
    script = [textStep('Halo! Lagi apa nih?')]
    const svc = makeService(dir)
    // Bukan obrolan sederhana: fast lane (Fase 3) hanya mengirim tool
    // eskalasi untuk sapaan; instruksi arsip ini tetap lane penuh
    // chat_core tanpa trigger router.
    const res = await svc.runMemberAgent(makeInput('cek arsip grup kemarin dong'))
    assert.match(res.text, /Halo/)
    assert.equal(requests.length, 1)
    assert.deepEqual(toolNamesOf(requests[0] as never), [...CHAT_CORE_TOOLS, ENABLE_EXTRA_TOOLS_NAME].sort())
    const system = (requests[0]?.messages ?? []).find((m) => m.role === 'system')?.content ?? ''
    assert.doesNotMatch(system, /Buat\/edit gambar atau video AI/)
    assert.ok(system.includes(ENABLE_EXTRA_TOOLS_NOTE))
    const row = await readArchiveRow(dir)
    assert.equal(row.profile, 'chat_core')
    assert.deepEqual(row.triggerHits, [])
    assert.deepEqual(row.extraToolsEnabled, [])
    assert.equal(row.servingModel, 'stub-model')
  })

  test('turn dengan trigger: flow_studio ikut terkirim; arsip membawa triggerHits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fase2-turn-'))
    requests = []
    script = [textStep('Siap, gambarnya lagi dibuat ya~')]
    const svc = makeService(dir)
    await svc.runMemberAgent(makeInput('buatkan gambar kucing yang lucu'))
    assert.ok(toolNamesOf(requests[0] as never).includes('flow_studio'))
    assert.ok(!toolNamesOf(requests[0] as never).includes('archive_aggregate'))
    const row = await readArchiveRow(dir)
    assert.equal(row.profile, 'chat_core_plus_triggers')
    assert.deepEqual(row.triggerHits, ['flow_studio'])
  })

  test('eskalasi: enable_extra_tools di langkah 1 membuka tool di langkah 2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fase2-turn-'))
    requests = []
    script = [
      toolStep('RENCANA: buka flow_studio dulu', [{ name: ENABLE_EXTRA_TOOLS_NAME, args: { tools: ['flow_studio'] } }]),
      textStep('Gambarnya sudah jadi~'),
    ]
    const svc = makeService(dir)
    const res = await svc.runMemberAgent(makeInput('halo, buatin sesuatu yang visual dong'))
    assert.match(res.text, /Gambarnya sudah jadi/)
    assert.equal(requests.length, 2)
    assert.ok(!toolNamesOf(requests[0] as never).includes('flow_studio'))
    assert.ok(toolNamesOf(requests[1] as never).includes('flow_studio'))
    const row = await readArchiveRow(dir)
    assert.deepEqual(row.extraToolsEnabled, ['flow_studio'])
  })

  test('kill-switch mati: 31 tool penuh terkirim, tanpa enable_extra_tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fase2-turn-'))
    requests = []
    script = [textStep('Halo!')]
    const svc = makeService(dir, false)
    await svc.runMemberAgent(makeInput('halo'))
    assert.deepEqual(toolNamesOf(requests[0] as never), [...ALL_AGENT_TOOLS].sort())
    const system = (requests[0]?.messages ?? []).find((m) => m.role === 'system')?.content ?? ''
    assert.match(system, /Buat\/edit gambar atau video AI/)
    assert.ok(!system.includes(ENABLE_EXTRA_TOOLS_NOTE))
    const row = await readArchiveRow(dir)
    assert.equal(row.profile, 'full')
  })
})
