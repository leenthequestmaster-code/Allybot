// Give-up deterministik + fragmen sampah (paket uji skala, 2026-12-05).
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  GIVE_UP_EMPTY_THRESHOLD,
  isEmptyToolResult,
  isGarbageFragmentText,
  ToolCallCap,
} from '../dist/services/allyssea-agent-service.js'

test('isEmptyToolResult: sinyal kosong yang dikenal', () => {
  assert.equal(GIVE_UP_EMPTY_THRESHOLD, 2)
  assert.equal(isEmptyToolResult('lookup_person', { found: false, kind: 'not_found' }), true)
  assert.equal(isEmptyToolResult('search_cross_group_archive', { totalCount: 0, hits: [] }), true)
  assert.equal(isEmptyToolResult('archive_aggregate', { totalCount: 0, buckets: [] }), true)
  assert.equal(isEmptyToolResult('resolve_group_mentions', { ok: true, matches: [], unresolved: [] }), true)
  assert.equal(isEmptyToolResult('who_mentioned', { totalMatches: 0, scanned: 100 }), true)
  assert.equal(isEmptyToolResult('read_group_history', { transcript: '', hits: 0 }), true)
  assert.equal(isEmptyToolResult('lookup_person', { ok: false, error: 'Tool X sudah dipanggil 3x' }), true)
  assert.equal(isEmptyToolResult('search_knowledge_vault', []), true)
  assert.equal(isEmptyToolResult('x', null), true)
})

test('isEmptyToolResult: hasil berisi bukti bukan kosong', () => {
  assert.equal(isEmptyToolResult('lookup_person', { found: true, kind: 'person', primaryName: 'Aratta' }), false)
  assert.equal(isEmptyToolResult('archive_aggregate', { totalCount: 7559, buckets: [{ key: '2026-11-29', count: 3963 }] }), false)
  assert.equal(isEmptyToolResult('resolve_group_mentions', { ok: true, matches: [{ query: 'Raka', name: 'Aratta' }] }), false)
  assert.equal(isEmptyToolResult('read_group_history', { transcript: '[30 Nov] X: halo', hits: 1 }), false)
  assert.equal(isEmptyToolResult('search_knowledge_vault', [{ title: 'x' }]), false)
})

test('isGarbageFragmentText: hanya fragmen persis yang ditangkap', () => {
  assert.equal(isGarbageFragmentText('## Direct Answer\n\nProceeding straight to the technical detail.'), true)
  assert.equal(isGarbageFragmentText('## Direct Answer\nProceeding straight to the technical detail'), true)
  assert.equal(isGarbageFragmentText('  ## Direct Answer\n\nProceeding straight to the technical detail.  '), true)
  assert.equal(isGarbageFragmentText(''), false)
  assert.equal(isGarbageFragmentText('Ada 38 staff di Allyssea.'), false)
  assert.equal(isGarbageFragmentText('## Direct Answer\n\nJumlah staff 38 orang.'), false)
  assert.equal(isGarbageFragmentText('## Jawaban\n\nProceeding straight to the technical detail.'), false)
})

test('ToolCallCap: read_group_history maks 2x/turn walau argumen berbeda', () => {
  const cap = new ToolCallCap()
  assert.equal(cap.check('read_group_history', { hours: 1 }), null)
  assert.equal(cap.check('read_group_history', { hours: 24 }), null)
  const refused = cap.check('read_group_history', { date: '2026-11-30' })
  assert.match(refused ?? '', /sudah dipanggil 2x/)
  // Tool lain tidak kena rem ini.
  assert.equal(cap.check('lookup_person', { name: 'Raka' }), null)
  assert.equal(cap.check('lookup_person', { name: 'Raka' }), null)
  assert.equal(cap.check('lookup_person', { name: 'Raka' }), null)
  assert.match(cap.check('lookup_person', { name: 'Raka' }) ?? '', /argumen yang sama sudah dipanggil 3x/)
})
