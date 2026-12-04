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
  MAX_AGENT_STEPS,
  MAX_SAME_TOOL_ARGS_CALLS,
  MAX_TOOL_CALLS_PER_TURN,
  SCRATCHPAD_MAX_CHARS,
  ToolCallCap,
  buildToolCallCapKey,
  extractTurnScratchpad,
  stripTurnScratchpad,
  TurnScratchpad,
  AgentToolUsageTracker,
  toolResultCharsOf,
} from '../dist/services/allyssea-agent-service.js'

test('Fase 3 loop: MAX_AGENT_STEPS 10, AGENT_TIMEOUT_MS 60.000', () => {
  assert.equal(MAX_AGENT_STEPS, 10)
  assert.equal(AGENT_TIMEOUT_MS, 60_000)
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

test('Fase 3 scratchpad: ditulis langkah pertama, dibawa ke langkah berikut (sekali)', () => {
  const pad = new TurnScratchpad()
  const base = [{ role: 'user', content: 'cek Guide 4 Des, sepi kah?' }]
  // Langkah 0 belum menulis rencana -> messages tidak berubah (referensi sama).
  const unchanged = pad.apply([], base)
  assert.equal(unchanged, base)
  assert.equal(pad.getPlan(), null)
  // Langkah pertama menulis rencana -> disuntik sebagai pesan sistem.
  const withPlan = pad.apply(['RENCANA: total per jam → contoh pesan → jawab'], base)
  assert.notEqual(withPlan, base)
  assert.equal(withPlan.length, 2)
  assert.equal(withPlan[1].role, 'system')
  assert.match(withPlan[1].content, /RENCANA TURN INI: total per jam/)
  assert.equal(pad.getPlan(), 'total per jam → contoh pesan → jawab')
  // Langkah berikut: tidak diduplikasi, referensi sama (sudah terbawa).
  const carried = pad.apply(['RENCANA: total per jam → contoh pesan → jawab', 'teks langkah 2'], withPlan)
  assert.equal(carried, withPlan)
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
