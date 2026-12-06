// Fase 3 — loop perencana (Commit 1): steps/timeout, cap per (tool+args),
// scratchpad rencana, telemetri per tool.
//
// Dijalankan: `npm test` (atau: node --test tests/fase3-planner-loop.test.js)
// Aturan: hanya helper yang diekspor dari dist yang diuji — loop agent
// live (model + WA) diuji Vallen setelah deploy (U9/U14), bukan di sini.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AGENT_TIMEOUT_MS,
  AGENT_TOOL_RECIPES,
  MAX_AGENT_STEPS,
  MAX_SAME_TOOL_ARGS_CALLS,
  MAX_TOOL_CALLS_PER_TURN,
  SCRATCHPAD_MAX_CHARS,
  ToolCallCap,
  buildAgentToolRulesBlock,
  buildToolCallCapKey,
  extractTurnScratchpad,
  stripTurnScratchpad,
  TurnScratchpad,
  AgentToolUsageTracker,
  toolResultCharsOf,
} from '../dist/services/allyssea-agent-service.js'

test('Fase 3 loop: MAX_AGENT_STEPS 10, AGENT_TIMEOUT_MS 300.000', () => {
  assert.equal(MAX_AGENT_STEPS, 10)
  assert.equal(AGENT_TIMEOUT_MS, 300_000)
  assert.equal(MAX_SAME_TOOL_ARGS_CALLS, 3)
  assert.equal(MAX_TOOL_CALLS_PER_TURN, 12)
  assert.equal(SCRATCHPAD_MAX_CHARS, 200)
})

test('Fase 3 cap: kunci (tool+args) stabil terhadap urutan kunci argumen', () => {
  assert.equal(
    buildToolCallCapKey('archive_aggregate', { groupName: 'Guide', date: '4 Des', groupBy: 'hour' }),
    buildToolCallCapKey('archive_aggregate', { groupBy: 'hour', date: '4 Des', groupName: 'Guide' }),
  )
  assert.notEqual(
    buildToolCallCapKey('archive_aggregate', { groupName: 'Guide', date: '4 Des', groupBy: 'hour' }),
    buildToolCallCapKey('archive_aggregate', { groupName: 'Guide', date: '30 Nov', groupBy: 'hour' }),
  )
  assert.notEqual(
    buildToolCallCapKey('archive_aggregate', { groupName: 'Guide' }),
    buildToolCallCapKey('search_cross_group_archive', { groupName: 'Guide' }),
  )
})

test('Fase 3 cap: argumen identik 4x ditolak, argumen berbeda diizinkan', () => {
  const cap = new ToolCallCap()
  const same = { groupName: 'Guide', date: '4 Des', groupBy: 'hour' }
  assert.equal(cap.check('archive_aggregate', same), null)
  assert.equal(cap.check('archive_aggregate', same), null)
  assert.equal(cap.check('archive_aggregate', same), null)
  const refused = cap.check('archive_aggregate', same)
  assert.ok(typeof refused === 'string' && refused.includes('3x'))
  // Argumen berbeda tetap boleh setelah penolakan argumen identik.
  assert.equal(cap.check('archive_aggregate', { groupName: 'Guide', date: '30 Nov', groupBy: 'hour' }), null)
  assert.equal(cap.check('archive_aggregate', { groupName: 'Guide', date: '2 Des', groupBy: 'hour' }), null)
  assert.equal(cap.totalCalls, 6)
})

test('Fase 3 cap: total 12 pemanggilan per turn, ke-13 ditolak', () => {
  const cap = new ToolCallCap()
  for (let i = 0; i < 12; i++) {
    assert.equal(cap.check('search_cross_group_archive', { query: `kata${i}` }), null)
  }
  const refused = cap.check('search_cross_group_archive', { query: 'kata12' })
  assert.ok(typeof refused === 'string' && refused.includes('12'))
  assert.equal(cap.totalCalls, 13)
})

test('Fase 3 scratchpad: diekstrak dari baris RENCANA, dicap 200 karakter', () => {
  assert.equal(
    extractTurnScratchpad('RENCANA: total per jam → contoh pesan → jawab'),
    'total per jam → contoh pesan → jawab',
  )
  assert.equal(extractTurnScratchpad('halo\nRENCANA: cek Guide 4 Des\nlanjut'), 'cek Guide 4 Des')
  assert.equal(extractTurnScratchpad('tidak ada rencana di sini'), null)
  assert.equal(extractTurnScratchpad('RENCANA:   '), null)
  const long = extractTurnScratchpad(`RENCANA: ${'x'.repeat(500)}`)
  assert.equal(long?.length, 200)
})

test('Fase 3 scratchpad: ditulis langkah pertama, dibawa sebagai instruksi langkah berikut (sekali)', () => {
  const pad = new TurnScratchpad()
  // Langkah 0 belum menulis rencana -> tidak ada yang dicatat.
  assert.equal(pad.capture([]), false)
  assert.equal(pad.getPlan(), null)
  assert.equal(pad.planInstructions('SISTEM'), 'SISTEM')
  // Langkah pertama menulis rencana -> dicatat sekali, dibawa sebagai
  // teks instruksi (prepareStep `{ system }`), BUKAN pesan sistem.
  assert.equal(pad.capture(['RENCANA: total per jam → contoh pesan → jawab']), true)
  assert.equal(pad.getPlan(), 'total per jam → contoh pesan → jawab')
  const instructions = pad.planInstructions('SISTEM')
  assert.match(instructions, /^SISTEM\n\[RENCANA TURN INI: total per jam → contoh pesan → jawab\]$/)
  // Langkah berikut: tidak dicatat ulang.
  assert.equal(pad.capture(['RENCANA: total per jam → contoh pesan → jawab', 'teks langkah 2']), false)
  assert.equal(pad.planInstructions('SISTEM'), instructions)
})

test('Fase 3 scratchpad REGRESI 5 Des 2026: rencana tidak pernah jadi pesan role system', () => {
  // AI SDK v7 standardizePrompt menolak pesan `role: 'system'` di tengah
  // percakapan (InvalidPromptError) — turn 06:40/06:41 mati 0 token dan
  // berakhir kalimat kaleng. TurnScratchpad tidak lagi punya API yang
  // mengembalikan messages: satu-satunya jalur keluar adalah teks
  // instruksi untuk prepareStep `{ system }`.
  const pad = new TurnScratchpad()
  assert.equal(typeof pad.apply, 'undefined')
  pad.capture(['RENCANA: total per jam → jawab'])
  const out = pad.planInstructions('SISTEM')
  assert.equal(typeof out, 'string')
  assert.ok(!out.includes(`'system'`) || out.includes('RENCANA TURN INI'))
})

test('Fase 3 scratchpad: baris RENCANA tidak terkirim ke user', () => {
  assert.equal(
    stripTurnScratchpad('RENCANA: total per jam → jawab\nGuide 4 Des cukup sepi, 61 pesan.'),
    'Guide 4 Des cukup sepi, 61 pesan.',
  )
  assert.equal(stripTurnScratchpad('Jawaban biasa tanpa rencana.'), 'Jawaban biasa tanpa rencana.')
  assert.equal(stripTurnScratchpad('RENCANA: hanya rencana'), '')
})

test('Fase 3 telemetri: per tool — nama + sukses/gagal + hitungan + karakter hasil', () => {
  const tracker = new AgentToolUsageTracker()
  tracker.record('archive_aggregate', true, toolResultCharsOf({ totalCount: 61, buckets: [{ key: '11', count: 19 }] }))
  tracker.record('archive_aggregate', true, toolResultCharsOf({ totalCount: 0, buckets: [] }))
  tracker.record('search_cross_group_archive', false, toolResultCharsOf({ ok: false, error: 'ditolak cap' }))
  const snap = tracker.snapshot()
  assert.equal(snap.length, 2)
  const agg = snap.find((u) => u.tool === 'archive_aggregate')
  assert.equal(agg.calls, 2)
  assert.equal(agg.ok, 2)
  assert.equal(agg.failed, 0)
  assert.ok(agg.resultChars > 0)
  const search = snap.find((u) => u.tool === 'search_cross_group_archive')
  assert.equal(search.calls, 1)
  assert.equal(search.ok, 0)
  assert.equal(search.failed, 1)
  // Total karakter hasil > 0 — inilah yang dulu 0 untuk turn D2-only.
  assert.equal(tracker.totalResultChars, agg.resultChars + search.resultChars)
  assert.ok(tracker.totalResultChars > 0)
  assert.equal(toolResultCharsOf(undefined), 0)
  assert.equal(toolResultCharsOf({ a: 1 }), JSON.stringify({ a: 1 }).length)
})

test('Fase 3 prompt: 13 resep komposisi, total <= ~1.750 karakter', (t) => {
  assert.equal(AGENT_TOOL_RECIPES.length, 13)
  const total = AGENT_TOOL_RECIPES.reduce((n, r) => n + r.length, 0)
  t.diagnostic(`total karakter 13 resep: ${total} (anggaran <= ~1.750)`)
  assert.ok(total <= 1750, `total resep ${total} melebihi anggaran ~1.750`)
  assert.equal(total, 1701) // +179 dari resep 13 arsip grup sendiri (pasca-insiden 2026-12-06), di atas 1522
  // Resep memakai singkatan D1/D2/D3/D4/D5 (legendanya ada di bullet
  // resep di blok aturan tool); nama lengkap tool diperiksa di test
  // blok di bawah.
  const joined = AGENT_TOOL_RECIPES.join('\n')
  assert.match(joined, /D2 groupBy=hour/)
  assert.match(joined, /D1 date sama/)
  assert.match(joined, /D3 kind=members/)
  assert.match(joined, /D4 lookup_person/)
  assert.match(joined, /D5 who_mentioned/)
  assert.match(joined, /resolve_group_mentions/)
  assert.match(joined, /run_moderation_triage/)
  // Resep 6 (integrasi direktori staff): "siapa X?" lewat D4
  // lookup_person dulu, baru D3 lalu D2; resep 7: "saat ini" lewat log
  // tanggal hari ini, bukan relevansi tanpa tanggal; resep 8: CST.
  assert.match(AGENT_TOOL_RECIPES[5], /D4 lookup_person dulu/)
  assert.match(AGENT_TOOL_RECIPES[5], /kind=members/)
  assert.match(AGENT_TOOL_RECIPES[5], /query_database group_members/)
  assert.match(AGENT_TOOL_RECIPES[6], /sort=chronological/)
  assert.match(AGENT_TOOL_RECIPES[6], /JANGAN pakai pencarian relevansi tanpa tanggal/)
  assert.match(AGENT_TOOL_RECIPES[7], /lookup_person "CST"/)
  // Resep 9-10 (perbaikan tagging): perintah singkat lanjutan lewat
  // D4 dari konteks sebelumnya; "tolong tag mereka" lewat
  // resolve_group_mentions dari jawaban sebelumnya.
  assert.match(AGENT_TOOL_RECIPES[8], /D4 lookup_person nama\/jabatan itu/)
  assert.match(AGENT_TOOL_RECIPES[8], /dari pesan \+ jawaban sebelumnya/)
  assert.match(AGENT_TOOL_RECIPES[9], /resolve_group_mentions nama-nama dari jawaban sebelumnya/)
  // Resep 11 (Opsi A mention live): "siapa yang nge-tag/mention X?"
  // lewat D5 who_mentioned — JANGAN read_group_history saja.
  assert.match(AGENT_TOOL_RECIPES[10], /D5 who_mentioned/)
  assert.match(AGENT_TOOL_RECIPES[10], /JANGAN read_group_history saja/)
  // Resep 12 (paket uji skala): hitungan staff/CST lewat query_database
  // tabel staff — kutip total dari amplop, jangan jumlahkan bucket.
  assert.match(AGENT_TOOL_RECIPES[11], /query_database tabel staff/)
  assert.match(AGENT_TOOL_RECIPES[11], /JANGAN jumlahkan bucket sendiri/)
  // Resep 13 (pasca-insiden 2026-12-06): rekap grup sendiri yang lebih
  // lama dari 24 jam lewat query_database arsip + tanggal — bukan
  // read_group_history yang hanya menjangkau 24 jam terakhir.
  assert.match(AGENT_TOOL_RECIPES[12], /query_database arsip/)
  assert.match(AGENT_TOOL_RECIPES[12], /read_group_history hanya menjangkau 24 jam terakhir/)
})

test('Fase 3 prompt: blok aturan tool memuat resep + rencana + cap baru', () => {
  const block = buildAgentToolRulesBlock()
  assert.match(block, /ATURAN WAJIB PEMANGGILAN TOOL/)
  // Legenda singkatan D1/D2/D3/D4/D5 memakai nama tool persis skema.
  assert.match(block, /D1=`search_cross_group_archive`, D2=`archive_aggregate`, D3=`list_directory`, D4=`lookup_person`, D5=`who_mentioned`/)
  // Semua 13 resep ada di prompt (bukan hanya di konstanta).
  for (const recipe of AGENT_TOOL_RECIPES) {
    assert.ok(block.includes(recipe), `resep hilang dari prompt: ${recipe.slice(0, 40)}`)
  }
  // Aturan out_of_window (D5): di luar jangkauan dikatakan jujur,
  // bukan "tidak ada".
  assert.match(block, /who_mentioned.*di luar jangkauan.*jangan jawab "tidak ada"/)
  // Aturan nama (integrasi direktori staff): nama utama; alias sebagai
  // alias; Papa/Mama/mom bukan nama.
  assert.match(block, /Panggil member dengan nama utama; alias boleh disebut sebagai alias; Papa\/Mama\/mom bukan nama\./)
  // Instruksi scratchpad ada di prompt.
  assert.match(block, /RENCANA:/)
  assert.match(block, /maks ~200 karakter/)
  // Cap baru tertulis; kata cap lama sudah tidak ada.
  assert.match(block, /argumen yang SAMA maksimal 3× per turn/)
  assert.match(block, /total maksimal 12 pemanggilan tool per turn/)
  assert.doesNotMatch(block, /Satu tool maksimal 3× per turn/)
  // Resep "sepi kah?" tidak diduplikasi di bullet D2 lagi.
  assert.doesNotMatch(block, /Resep "sepi kah\?": panggil/)
  // Tidak ada parameter khayalan: run_moderation_triage tidak punya dryRun
  // (itu Pack A Fase 4) — prompt tidak boleh menginstruksikannya.
  assert.doesNotMatch(block, /dryRun/)
  // Blok kanonik anti-bocor tidak diduplikasi di blok aturan tool.
  assert.doesNotMatch(block, /CHLONA_CANONICAL_SAFETY_BLOCK|blok kanonik/)
})
