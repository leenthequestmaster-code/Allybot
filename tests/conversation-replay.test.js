// Replay skenario transkrip 5 Des 2026 06:39–06:41 WIB (ruang Gaia)
// lewat stub server OpenAI-compatible: "model" disimulasikan per
// skenario (termasuk menulis RENCANA + memanggil tool seperti aslinya),
// sementara tool D2/D4 berjalan beneran (fake memory + resolusi grup
// + direktori staff asli). Ini menguji jalur kode ujung-ke-ujung tanpa
// model live dan tanpa WA.
//
// Skenario:
//  A "dari awal" -> 2 request (langkah 2 TIDAK BOLEH abort seperti dulu),
//    jawaban menyebut 7.559 + 28 Nov, rekap tersimpan.
//  B "jelaskan lebih detail" -> system prompt turn 2 membawa rekap turn 1.
//  C "kualitas CST" -> output kosong setelah tool -> retry sekali ->
//    pesan status jujur (bukan kalimat kaleng).
//  D "Gub Guide" -> model meneruskan typo mentah -> kode tetap
//    menyelesaikan ke Guide (totalCount 7.559 di hasil tool).
//  R1 (K1) "berapa jumlah staff?" -> query_database staff count 38.
//  R2 (K2) pesan "Hee" dikirim siapa? -> query_database group_members 1678.
//  R3 (K3) "tag Raka" -> Aratta + role, bukan Sarakan.
//  R4 (give-up) 2 hasil kosong berturut-turut -> berhenti, jawab jujur.
//  R5 (token cap) read_group_history ke-3 dalam turn ditolak.
//
// Fase 2 (router R2): skrip stub yang memanggil tool non-inti
// (archive_aggregate) mengawali dengan satu langkah eskalasi
// enable_extra_tools — meniru model yang sadar-router. Mekanik yang
// diuji tiap skenario tidak berubah, hanya bergeser satu langkah.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { createServer } from 'node:http'
import { AllysseaAgentService } from '../dist/services/allyssea-agent-service.js'

const GUIDE_JID = '120363400445337843@g.us'
const GUIDE_NAME = '🌻 ⋇ Roleplay Guide & Registration'
const SENDER = '6281000000001@s.whatsapp.net'
const FROM_MS = 1795836898000 // 28 Nov 2026 10:34 WIB
const TO_MS = 1796401556000 // 4 Des 2026 23:25 WIB

const DAY_BUCKETS = [
  { key: '2026-11-28', count: 55 },
  { key: '2026-11-29', count: 3963 },
  { key: '2026-11-30', count: 1821 },
  { key: '2026-12-01', count: 98 },
  { key: '2026-12-02', count: 534 },
  { key: '2026-12-03', count: 489 },
  { key: '2026-12-04', count: 599 },
]
const HOUR_BUCKETS = [
  { key: '18:00', count: 977 },
  { key: '21:00', count: 888 },
  { key: '15:00', count: 866 },
]
const SENDER_BUCKETS = Array.from({ length: 21 }, (_, i) => ({
  key: `Member${String(i + 1).padStart(2, '0')}`,
  count: 200 - i * 9,
}))

const RAW_GROUPS = [
  { jid: GUIDE_JID, name: GUIDE_NAME },
  { jid: '120363430539524880@g.us', name: 'Gaia Room [ Purnama ]' },
  { jid: '120363421406209536@g.us', name: '🗣️🔥| Forsaken Land - OOC Talk' },
]

const fakeMemory = {
  isEnabled: true,
  searchKnowledgeVault: async () => [],
  searchEpisodic: async () => [],
  getUserSlots: async () => [],
  async getArchiveAggregate(groupJid, opts) {
    if (groupJid !== GUIDE_JID) return { total: 0, fromMs: null, toMs: null, buckets: [], truncated: false }
    if (opts.keywordTokens?.length) {
      return {
        total: 307,
        fromMs: FROM_MS,
        toMs: TO_MS,
        buckets: [
          { key: '2026-11-29', count: 142 },
          { key: '2026-11-30', count: 72 },
        ],
        truncated: false,
      }
    }
    if (opts.groupBy === 'hour') return { total: 7559, fromMs: FROM_MS, toMs: TO_MS, buckets: HOUR_BUCKETS, truncated: false }
    if (opts.groupBy === 'sender') {
      const topN = opts.topN ?? 10
      return {
        total: 7559,
        fromMs: FROM_MS,
        toMs: TO_MS,
        buckets: SENDER_BUCKETS.slice(0, topN),
        truncated: SENDER_BUCKETS.length > topN,
      }
    }
    return { total: 7559, fromMs: FROM_MS, toMs: TO_MS, buckets: DAY_BUCKETS, truncated: false }
  },
  async getGroupMemberNames(groupJid) {
    if (groupJid !== GUIDE_JID) return []
    return [
      { senderJid: '6280000000599@s.whatsapp.net', pushName: 'Aratta', aliases: ['Hihu', 'Raka'], lastSeenMs: Date.now() },
      { senderJid: '6280000001678@s.whatsapp.net', pushName: 'Tachibana Rei', aliases: ['Rei', 'Izuna', 'Kanna'], lastSeenMs: Date.now() },
    ]
  },
  async queryDatabase(spec) {
    if (spec.table === 'group_members' && spec.where?.sender === '1678') {
      return { ok: true, table: spec.table, filtersApplied: { table: spec.table, sender: '1678' }, fromWib: null, toWib: null, totalCount: 1, returnedCount: 1, partial: false, rows: [{ senderName: '·_AN_/·', digits: '1678', isMember: true, lastSeenWib: '2026-12-05 08:13' }] }
    }
    return { ok: true, table: spec.table, filtersApplied: { table: spec.table }, fromWib: null, toWib: null, totalCount: 0, returnedCount: 0, partial: false, rows: [] }
  },
}

const fakeServices = new Map([
  ['allybot-memory', fakeMemory],
  ['gatekeeper', { listOfficialGroups: () => RAW_GROUPS, getIdentityAliases: (jid) => [jid] }],
  ['chat-history', {
    getRecentMessages: async () => [],
    getMessagesSince: async () => ({
      entries: [
        { timestamp: Date.now() - 1000, pushName: 'Aratta', senderJid: '6280000000599@s.whatsapp.net', text: 'halo' },
        { timestamp: Date.now() - 2000, pushName: 'Hao', senderJid: '6280000008899@s.whatsapp.net', text: 'hai' },
      ],
      scanned: 2,
      partial: false,
    }),
  }],
])
const fakeCommands = {
  list: () => [],
  get: () => undefined,
  dispatch: async () => false,
  register: () => () => {},
}

// --- Stub server OpenAI-compatible (SSE) ---
function sseChunk(delta, finishReason) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-stub',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'stub',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}
function sseResponse(parts) {
  return parts.map((p) => sseChunk(p.delta, p.finishReason ?? null)).join('') + 'data: [DONE]\n\n'
}
const textStep = (text) => [
  { delta: { role: 'assistant', content: text }, finishReason: null },
  { delta: {}, finishReason: 'stop' },
]
const toolStep = (text, calls) => [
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

let requests = []
let script = []
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => {
    body += c
  })
  req.on('end', () => {
    requests.push(JSON.parse(body))
    const next = script.shift()
    if (!next) {
      res.writeHead(500)
      res.end('no script left')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.end(sseResponse(next))
  })
})

let baseUrl = ''
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${server.address().port}/v1`
})
after(async () => {
  await new Promise((r) => server.close(r))
})

function makeService() {
  return new AllysseaAgentService({ baseUrl, apiKey: 'test-key', modelId: 'stub-model', fallbackEnabled: false })
}
function makeInput(instruction, history = []) {
  return {
    message: {
      id: 'MSG-1',
      remoteJid: GUIDE_JID,
      senderJid: SENDER,
      pushName: 'Vallen',
      text: instruction,
      groupName: GUIDE_NAME,
      timestamp: Date.now(),
      fromMe: false,
    },
    instruction,
    prefix: '!',
    contextPolicy: 'full',
    history,
    services: fakeServices,
    commands: fakeCommands,
  }
}
const systemMessagesOf = (req) => req.messages.filter((m) => m.role === 'system')
const toolResultContentsOf = (req) =>
  req.messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))

test('replay A: "dari awal" — langkah 2 terkirim (bukan abort), jawaban 7.559 + 28 Nov', async () => {
  requests = []
  script = [
    toolStep('RENCANA: hitung seluruh arsip Guide lalu jawab', [{ name: 'enable_extra_tools', args: { tools: ['archive_aggregate'] } }]),
    toolStep('', [{ name: 'archive_aggregate', args: { groupName: 'Guide', groupBy: 'day' } }]),
    textStep('Guide tercatat 7.559 pesan, 28 Nov–4 Des 2026. Paling ramai 29 Nov (3.963).'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Bagaimana tingkat keramaian di Guide dari awal?'))
  assert.match(res.text, /7\.559/)
  assert.match(res.text, /28 Nov/)
  assert.doesNotMatch(res.text, /Ada yang bisa aku bantu cek lagi/)
  // REGRESI 5 Des 2026: kode lama abort di langkah setelah tool pertama
  // (InvalidPromptError client-side) sehingga request itu tidak pernah
  // sampai ke model. Kini: 1 eskalasi + 1 D2 + 1 jawaban = 3 request.
  assert.equal(requests.length, 3)
  const req2 = requests[2]
  const systems = systemMessagesOf(req2)
  assert.equal(systems.length, 1, 'hanya 1 pesan sistem (instruksi), di awal')
  assert.equal(req2.messages[0].role, 'system')
  assert.match(systems[0].content, /RENCANA TURN INI: hitung seluruh arsip Guide lalu jawab/)
  // Hasil tool D2 (tanpa date = seluruh arsip) sampai ke model di langkah 2.
  const toolContents = toolResultContentsOf(req2)
  assert.ok(toolContents.some((c) => c.includes('"totalCount":7559')), 'hasil D2 totalCount 7559')
  assert.ok(toolContents.some((c) => c.includes('"archiveStart":"28 Nov 2026"')), 'amplop archiveStart dari data')
  // Rekap turn ini tersimpan untuk turn berikut.
  const recap = svc.getPrevTurnRecap(GUIDE_JID, SENDER)
  assert.match(recap, /7\.559/)
})

test('replay B: "jelaskan lebih detail" — system prompt turn 2 membawa rekap turn 1', async () => {
  requests = []
  const svc = makeService()
  script = [
    toolStep('RENCANA: hitung seluruh arsip Guide lalu jawab', [{ name: 'enable_extra_tools', args: { tools: ['archive_aggregate'] } }]),
    toolStep('', [{ name: 'archive_aggregate', args: { groupName: 'Guide', groupBy: 'day' } }]),
    textStep('Guide tercatat 7.559 pesan, 28 Nov–4 Des 2026.'),
  ]
  await svc.runMemberAgent(makeInput('Bagaimana tingkat keramaian di Guide dari awal?'))
  requests = []
  script = [
    textStep('Rinciannya: 29 Nov paling ramai dengan 3.963 pesan (52%), lalu 30 Nov 1.821. Jam tersibuk 18.00 (977 pesan).'),
  ]
  const history = [
    { role: 'user', content: 'Bagaimana tingkat keramaian di Guide dari awal?' },
    { role: 'assistant', content: 'Guide tercatat 7.559 pesan, 28 Nov–4 Des 2026.' },
  ]
  const res = await svc.runMemberAgent(makeInput('Jelaskan lebih detail.', history))
  assert.match(res.text, /3\.963/)
  assert.doesNotMatch(res.text, /Ada yang bisa aku bantu cek lagi/)
  const sys0 = requests[0].messages[0]
  assert.equal(sys0.role, 'system')
  assert.match(sys0.content, /REKAP TURN SEBELUMNYA/)
  assert.match(sys0.content, /7\.559/)
  assert.match(sys0.content, /28 Nov/)
})

test('replay C: "kualitas CST" — output kosong setelah tool -> retry sekali -> pesan jujur', async () => {
  requests = []
  script = [
    toolStep('RENCANA: cek kualitas CST', [{ name: 'enable_extra_tools', args: { tools: ['archive_aggregate'] } }]),
    toolStep('', [
      { name: 'lookup_person', args: { name: 'CST' } },
      { name: 'archive_aggregate', args: { groupName: 'Guide', groupBy: 'sender', topN: 20 } },
    ]),
    textStep(''),
    textStep(''),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Kualitas CST sendiri bagaimana'))
  // Retry sekali: 1 (eskalasi) + 1 (tool) + 1 (kosong) + 1 (retry kosong) = 4 request.
  assert.equal(requests.length, 4)
  // Request retry membawa hasil tool di konteks (pesan user terakhir).
  const retryReq = requests[3]
  const lastMsg = retryReq.messages[retryReq.messages.length - 1]
  assert.equal(lastMsg.role, 'user')
  assert.match(lastMsg.content, /HASIL TOOL TURN INI/)
  assert.match(lastMsg.content, /7\.559/)
  // Pesan akhir jujur: menyebut tool + cakupan + hasil, bukan kaleng.
  assert.match(res.text, /archive_aggregate/)
  assert.match(res.text, /7\.559/)
  assert.match(res.text, /lookup_person/)
  assert.doesNotMatch(res.text, /Ada yang bisa aku bantu cek lagi/)
})

test('replay D: "Gub Guide" — typo diteruskan model, kode tetap selesaikan ke Guide', async () => {
  requests = []
  script = [
    toolStep('RENCANA: hitung Gub Guide', [{ name: 'enable_extra_tools', args: { tools: ['archive_aggregate'] } }]),
    toolStep('', [{ name: 'archive_aggregate', args: { groupName: 'Gub Guide', groupBy: 'day' } }]),
    textStep('Guide tercatat 7.559 pesan, 28 Nov–4 Des 2026.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Bagaimana tingkat keramaian di Gub Guide dari awal?'))
  assert.match(res.text, /7\.559/)
  const toolContents = toolResultContentsOf(requests[2])
  assert.ok(toolContents.some((c) => c.includes('"totalCount":7559')), 'typo Gub Guide tetap terhitung sebagai Guide')
  assert.ok(toolContents.some((c) => c.includes('Roleplay Guide')), 'grup teresolusi = Guide')
})

test('replay R1 (K1): "berapa jumlah staff?" — query_database staff count 38', async () => {
  requests = []
  script = [
    toolStep('RENCANA: hitung staff lewat query_database', [{ name: 'query_database', args: { table: 'staff', agg: 'count' } }]),
    textStep('Ada 38 staff di Allyssea, 9 di antaranya CST.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Berapa jumlah staff?'))
  assert.match(res.text, /38/)
  const toolContents = toolResultContentsOf(requests[1])
  assert.ok(toolContents.some((c) => c.includes('"totalCount":38')), 'amplop query_database staff totalCount 38')
})

test('replay R2 (K2): pesan "Hee" dikirim siapa? — query_database group_members digit 1678', async () => {
  requests = []
  script = [
    toolStep('RENCANA: cari pengirim 1678 di group_members', [{ name: 'query_database', args: { table: 'group_members', where: { sender: '1678' } } }]),
    textStep('Pesan "Hee" dikirim Tachibana Rei [1678].'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Ini namanya siapa? (pesan "Hee")'))
  assert.match(res.text, /Tachibana Rei/)
  const toolContents = toolResultContentsOf(requests[1])
  assert.ok(toolContents.some((c) => c.includes('"digits":"1678"')), 'baris group_members digit 1678')
  assert.ok(!toolContents.some((c) => c.includes('@s.whatsapp.net')), 'tanpa JID mentah')
})

test('replay R3 (K3): "tag Raka" — resolve ke Aratta + role, bukan Sarakan', async () => {
  requests = []
  script = [
    toolStep('RENCANA: tag Raka lewat resolve_group_mentions', [{ name: 'resolve_group_mentions', args: { namesOrNumbers: ['Raka'] } }]),
    textStep('Sudah aku tag Aratta @tag1 ya.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Tolong tag Raka'))
  assert.match(res.text, /Aratta/)
  // Token buram @tag1 ditulis ulang kode menjadi mention nomor saat kirim.
  assert.match(res.text, /@6280000000599/)
  const toolContents = toolResultContentsOf(requests[1])
  assert.ok(toolContents.some((c) => c.includes('"mentionToken":"@tag1"')), 'token buram @tag1')
  assert.ok(toolContents.some((c) => c.includes('"name":"Aratta"')), 'match Aratta')
  assert.ok(toolContents.some((c) => c.includes('"role":"Community Support Team"')), 'match membawa role')
  assert.ok(!toolContents.some((c) => c.includes('Sarakan')), 'bukan Sarakan')
})

test('replay R4 (give-up): 2 hasil kosong berturut-turut -> berhenti, jawab jujur', async () => {
  requests = []
  script = [
    toolStep('RENCANA: cari nama yang tidak ada', [
      { name: 'lookup_person', args: { name: 'Zzzqqq' } },
      { name: 'lookup_person', args: { name: 'Qqqzzz' } },
    ]),
    textStep('Sudah aku cek lewat lookup_person, dua-duanya tidak ditemukan — tidak bisa dipastikan siapa itu.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Siapa itu Zzzqqq?'))
  // Give-up: tidak ada pemanggilan tool ke-3; system prompt langkah 2
  // membawa instruksi berhenti.
  assert.equal(requests.length, 2)
  const systems = systemMessagesOf(requests[1])
  assert.ok(systems.some((s) => s.content.includes('BERHENTI memanggil tool')), 'instruksi give-up di system')
  assert.match(res.text, /tidak bisa dipastikan/)
})

test('replay R5 (token cap): read_group_history ke-3 dalam turn ditolak', async () => {
  requests = []
  script = [
    toolStep('RENCANA: baca riwayat 1 jam', [{ name: 'read_group_history', args: { hours: 1 } }]),
    toolStep('RENCANA: baca riwayat 24 jam', [{ name: 'read_group_history', args: { hours: 24 } }]),
    toolStep('RENCANA: baca riwayat 30 Nov', [{ name: 'read_group_history', args: { date: '30 Nov' } }]),
    textStep('Sudah aku baca 2 jendela riwayat — cukup untuk menjawab.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Bacain semua pesan dari awal sampai sekarang dong'))
  assert.equal(requests.length, 4)
  const toolContents = toolResultContentsOf(requests[3])
  assert.ok(toolContents.some((c) => c.includes('sudah dipanggil 2x')), 'panggilan ke-3 ditolak cap')
  assert.match(res.text, /2 jendela/)
})

test('replay R6 (fragmen sampah): jawaban akhir fragmen -> retry -> jawaban bersih', async () => {
  requests = []
  script = [
    toolStep('RENCANA: cek kualitas CST', [{ name: 'enable_extra_tools', args: { tools: ['archive_aggregate'] } }]),
    toolStep('', [
      { name: 'lookup_person', args: { name: 'CST' } },
      { name: 'archive_aggregate', args: { groupName: 'Guide', groupBy: 'sender', topN: 20 } },
    ]),
    textStep('## Direct Answer\n\nProceeding straight to the technical detail.'),
    textStep('CST ada 9 orang; yang paling aktif di Guide adalah Member01 dengan 200 pesan.'),
  ]
  const svc = makeService()
  const res = await svc.runMemberAgent(makeInput('Kualitas CST sendiri bagaimana'))
  // Fragmen tidak pernah jadi jawaban akhir: retry sekali lalu jawaban bersih.
  assert.equal(requests.length, 4)
  assert.doesNotMatch(res.text, /Proceeding straight to the technical detail/)
  assert.match(res.text, /9 orang/)
})
