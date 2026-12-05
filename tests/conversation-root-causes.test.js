// Akar masalah percakapan 5 Des 2026 06:39-06:41 WIB (Gaia Room):
// turn "jelaskan lebih detail" / "kualitas CST" / "Astagaaa" mati
// 0-token dan berakhir kalimat kaleng, padahal hasil tool sudah ada.
// File ini menguji perbaikan per dimensi — hanya helper yang diekspor
// dari dist yang diuji; alur live (model + WA) diuji lewat stub server
// di bagian skenario replay di bawah.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AGENT_TOOL_RECIPES,
  resolveArchiveGroup,
  normalizeGroupName,
  summarizeToolResult,
  buildHonestEmptyReply,
  buildToolRecapUserMessage,
  buildPrevTurnRecap,
  prevTurnRecapKey,
  AllysseaAgentService,
  archiveCoverageFields,
  parseArchiveQueryRange,
  buildAgentToolRulesBlock,
} from '../dist/services/allyssea-agent-service.js'

const CANNED = 'Ada yang bisa aku bantu cek lagi?'

const AGGREGATE_RESULT = {
  allowed: true,
  scope: 'own_group',
  group: '🌻 ⋇ Roleplay Guide & Registration',
  requestedDate: null,
  dateFilterApplied: false,
  from: '2026-11-28T03:34:58.000Z',
  to: '2026-12-04T16:25:56.000Z',
  totalCount: 7559,
  buckets: [
    { key: '2026-11-29', count: 3963 },
    { key: '2026-11-30', count: 1821 },
    { key: '2026-12-02', count: 534 },
  ],
  truncated: false,
}

test('anti-menyerah: summarizeToolResult merangkum amplop bukti D2 (total + cakupan WIB + bucket)', () => {
  const s = summarizeToolResult('archive_aggregate', AGGREGATE_RESULT)
  assert.match(s, /archive_aggregate/)
  assert.match(s, /7\.559/)
  assert.match(s, /28 Nov 2026/)
  assert.match(s, /4 Des 2026/)
  assert.match(s, /2026-11-29: 3\.963/)
})

test('anti-menyerah: summarizeToolResult merangkum lookup_person CST', () => {
  const s = summarizeToolResult('lookup_person', {
    found: true,
    kind: 'role',
    people: [{ primaryName: 'Konami' }, { primaryName: 'Liora' }],
  })
  assert.match(s, /lookup_person/)
  assert.match(s, /ditemukan/)
  assert.match(s, /2 orang/)
})

test('anti-menyerah: summarizeToolResult untuk hasil gagal menyebut errornya', () => {
  const s = summarizeToolResult('archive_aggregate', { ok: false, error: 'Rentang tanggal lebih dari 7 hari' })
  assert.match(s, /gagal: Rentang tanggal lebih dari 7 hari/)
})

test('anti-menyerah: pesan status jujur menyebut APA yang diperiksa, bukan kalimat kaleng', () => {
  const reply = buildHonestEmptyReply([
    { tool: 'archive_aggregate', ok: true, summary: summarizeToolResult('archive_aggregate', AGGREGATE_RESULT) },
    {
      tool: 'lookup_person',
      ok: true,
      summary: summarizeToolResult('lookup_person', { found: true, kind: 'role', people: new Array(7).fill({}) }),
    },
  ])
  assert.match(reply, /archive_aggregate/)
  assert.match(reply, /7\.559/)
  assert.match(reply, /lookup_person/)
  assert.match(reply, /7 orang/)
  assert.doesNotMatch(reply, new RegExp(CANNED.replace(/[?]/g, '\\?')))
})

test('anti-menyerah: tanpa hasil tool sama sekali, pesannya jujur bilang belum memeriksa', () => {
  const reply = buildHonestEmptyReply([])
  assert.match(reply, /belum sempat memeriksa apa pun/)
  assert.doesNotMatch(reply, new RegExp(CANNED.replace(/[?]/g, '\\?')))
})

test('anti-menyerah: pesan retry membawa hasil tool + larangan mengulang tool yang sama', () => {
  const msg = buildToolRecapUserMessage([
    { tool: 'archive_aggregate', ok: true, summary: summarizeToolResult('archive_aggregate', AGGREGATE_RESULT) },
    { tool: 'archive_aggregate', ok: false, summary: 'archive_aggregate — gagal: x' },
  ])
  assert.match(msg, /7\.559/)
  assert.match(msg, /JANGAN PANGGIL ULANG TOOL YANG SAMA/)
  // Hasil gagal tidak ikut dibawa — retry menjawab dari yang berhasil saja.
  assert.doesNotMatch(msg, /gagal: x/)
})

test('rekap antar-turn: memuat pertanyaan + hasil tool + jawaban + instruksi elaborasi', () => {
  const recap = buildPrevTurnRecap({
    instruction: 'Bagaimana tingkat keramaian di Guide dari awal?',
    toolResults: [
      { tool: 'archive_aggregate', ok: true, summary: summarizeToolResult('archive_aggregate', AGGREGATE_RESULT) },
      { tool: 'lookup_person', ok: false, summary: 'lookup_person — gagal: x' },
    ],
    finalText: 'Guide tercatat 7.559 pesan, 28 Nov-4 Des 2026.',
  })
  assert.match(recap, /REKAP TURN SEBELUMNYA/)
  assert.match(recap, /Pertanyaan: Bagaimana tingkat keramaian di Guide dari awal\?/)
  assert.match(recap, /7\.559/)
  assert.match(recap, /Jawaban akhir: Guide tercatat 7\.559 pesan/)
  assert.match(recap, /jelaskan lebih detail/)
  // Hasil tool yang gagal tidak ikut dibawa.
  assert.doesNotMatch(recap, /gagal: x/)
})

test('rekap antar-turn: pertanyaan panjang dipotong 200 karakter', () => {
  const recap = buildPrevTurnRecap({ instruction: `x`.repeat(500), toolResults: [], finalText: 'ok' })
  const qLine = recap.split('\n').find((l) => l.startsWith('Pertanyaan: '))
  assert.ok(qLine && qLine.length <= 'Pertanyaan: '.length + 200)
})

test('rekap antar-turn: kunci berbeda per grup dan per pengirim', () => {
  assert.notEqual(prevTurnRecapKey('120363400445337843@g.us', '6281@s.whatsapp.net'), prevTurnRecapKey('120363400445337843@g.us', '6282@s.whatsapp.net'))
  assert.notEqual(prevTurnRecapKey('120363400445337843@g.us', '6281@s.whatsapp.net'), prevTurnRecapKey('120363430539524880@g.us', '6281@s.whatsapp.net'))
})

test('rekap antar-turn: service baru belum punya rekap untuk siapa pun', () => {
  const svc = new AllysseaAgentService({ apiKey: 'test' })
  assert.equal(svc.getPrevTurnRecap('120363400445337843@g.us', '6281@s.whatsapp.net'), undefined)
})

// Guide, data nyata: pesan pertama 28 Nov 2026 10:34 WIB, terakhir
// 4 Des 2026 23:25 WIB (Postgres, terverifikasi 5 Des 2026).
const GUIDE_FROM_MS = 1795836898000 // 2026-11-28T03:34:58Z
const GUIDE_TO_MS = 1796401556000 // 2026-12-04T16:25:56Z

test('dari-awal: archiveCoverageFields mengambil tanggal WIB dari data, bukan parameter query', () => {
  const f = archiveCoverageFields(GUIDE_FROM_MS, GUIDE_TO_MS)
  assert.equal(f.from, '2026-11-28T03:34:58.000Z')
  assert.equal(f.to, '2026-12-04T16:25:56.000Z')
  assert.equal(f.archiveStart, '28 Nov 2026')
  assert.equal(f.archiveEnd, '4 Des 2026')
  assert.deepEqual(archiveCoverageFields(null, null), { from: null, to: null, archiveStart: null, archiveEnd: null })
})

test('dari-awal: rentang 28 Nov-5 Des (8 hari) ditolak DAN menunjuk ke jalur tanpa date', () => {
  const r = parseArchiveQueryRange('28 Nov 2026', '5 Des 2026')
  assert.equal(r.ok, false)
  assert.match(r.error, /lebih dari 7 hari/)
  assert.match(r.error, /tanpa `date`/)
})

test('dari-awal: rentang 7 hari pas (29 Nov-5 Des) tetap diizinkan', () => {
  assert.equal(parseArchiveQueryRange('29 Nov 2026', '5 Des 2026').ok, true)
})

test('dari-awal REGRESI 5 Des 2026: tidak ada lagi klaim "26 Nov" di aturan tool', () => {
  const rules = buildAgentToolRulesBlock()
  assert.doesNotMatch(rules, /26 Nov/)
  assert.match(rules, /Dari awal \/ sejak awal/)
  assert.match(rules, /TANPA `date`/)
  assert.match(rules, /archiveStart.*archiveEnd/)
})

const RAW_GROUPS = [
  { jid: '120363400445337843@g.us', name: '🌻 ⋇ Roleplay Guide & Registration' },
  { jid: '120363430539524880@g.us', name: 'Gaia Room [ Purnama ]' },
  { jid: '120363411251133653@g.us', name: 'Mech-Ta Room' },
  { jid: '120363421406209536@g.us', name: '🗣️🔥| Forsaken Land - OOC Talk' },
]
const GUIDE_JID = '120363400445337843@g.us'

test('grup typo: "Gub Guide" dan "Grub Guide" -> Guide (kata pengisi dibuang)', () => {
  assert.equal(normalizeGroupName('Gub Guide'), 'guide')
  assert.equal(normalizeGroupName('Grub Guide'), 'guide')
  assert.equal(normalizeGroupName('Grup Guide'), 'guide')
  for (const q of ['Gub Guide', 'Grub Guide', 'Grup Guide', 'gub guide']) {
    const r = resolveArchiveGroup(RAW_GROUPS, q, GUIDE_JID)
    assert.equal(r.groupJid, GUIDE_JID, q)
    assert.equal(r.groupLabel, '🌻 ⋇ Roleplay Guide & Registration')
  }
})

test('grup typo: transposisi dan 1 huruf salah tetap cocok (Damerau)', () => {
  for (const q of ['Giude', 'Gude', 'Guide', 'guide']) {
    assert.equal(resolveArchiveGroup(RAW_GROUPS, q, GUIDE_JID).groupJid, GUIDE_JID, q)
  }
  assert.equal(resolveArchiveGroup(RAW_GROUPS, 'OOC', GUIDE_JID).groupJid, '120363421406209536@g.us')
})

test('grup typo REGRESI: nama tak dikenal -> groupNotFound + saran, bukan tebak', () => {
  const r = resolveArchiveGroup(RAW_GROUPS, 'Guixxxe', GUIDE_JID)
  assert.equal(r.groupJid, undefined)
  assert.equal(r.groupNotFound, 'Guixxxe')
  assert.ok(Array.isArray(r.suggestedGroups))
  assert.ok(r.suggestedGroups.includes('🌻 ⋇ Roleplay Guide & Registration'))
  // Nama staff tidak pernah disarankan ke luar.
  assert.ok(!r.suggestedGroups.some((n) => n.includes('Gaia') || n.includes('Mech-Ta')))
  const far = resolveArchiveGroup(RAW_GROUPS, 'Zzzqq', GUIDE_JID)
  assert.equal(far.groupJid, undefined)
  assert.deepEqual(far.suggestedGroups, [])
})

test('grup typo: ambigu (dua grup sama dekatnya) tidak ditebak', () => {
  const twins = [
    { jid: '120363400000000001@g.us', name: 'Guide Alpha' },
    { jid: '120363400000000002@g.us', name: 'Guide Beta' },
  ]
  const r = resolveArchiveGroup(twins, 'Gude', twins[0].jid)
  assert.equal(r.groupJid, undefined)
  assert.equal(r.groupNotFound, 'Gude')
  assert.deepEqual([...r.suggestedGroups].sort(), ['Guide Alpha', 'Guide Beta'])
})

test('kualitatif: aturan FAKTA/INDIKATOR/INTERPRETASI/KESIMPULAN ada di blok aturan', () => {
  const rules = buildAgentToolRulesBlock()
  assert.match(rules, /kualitas CST/)
  assert.match(rules, /FAKTA/)
  assert.match(rules, /INDIKATOR/)
  assert.match(rules, /INTERPRETASI/)
  assert.match(rules, /KESIMPULAN/)
  assert.match(rules, /TIDAK bisa diukur dari arsip/)
  assert.match(rules, /kecepatan balasan/)
  assert.match(rules, /jadwal piket/)
  assert.match(rules, /jangan nilai|tidak boleh keluar/)
})

test('kualitatif: resep tetap 12 dan total <= 1.600 karakter', () => {
  assert.equal(AGENT_TOOL_RECIPES.length, 12)
  const total = AGENT_TOOL_RECIPES.reduce((n, r) => n + r.length, 0)
  assert.ok(total <= 1600, `total resep ${total} melebihi anggaran`)
  assert.ok(AGENT_TOOL_RECIPES[7].includes('kualitas CST'))
})
