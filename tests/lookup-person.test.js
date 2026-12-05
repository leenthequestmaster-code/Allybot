// Integrasi direktori staff (2026-12-04): tool D4 `lookup_person` —
// hasil tool lewat seam `buildLookupPersonResult` (logika tool yang
// sama seperti yang dipanggil execute tool di dalam runMemberAgent;
// tool itu sendiri dibangun di dalam runMemberAgent dan butuh model,
// jadi seam ini yang diuji di sini).
//
// Dijalankan: `npm test` (atau: node --test tests/lookup-person.test.js)
// Semua kasus murni — tanpa DB, tanpa model.
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLookupPersonResult } from '../dist/services/allyssea-agent-service.js'

function noJidLeak(value) {
  const text = JSON.stringify(value)
  assert.doesNotMatch(text, /@s\.whatsapp\.net|@lid|@g\.us/)
  assert.doesNotMatch(text, /\d{5,}/, 'rangkaian digit >= 5 (nomor lengkap) bocor')
  assert.ok(!('jid' in value) && !('senderJid' in value), 'hasil tool membawa JID')
}

test('D4 T1: lookup_person("Konami") -> person lengkap, tanpa JID', () => {
  const res = buildLookupPersonResult('Konami', 'Guide')
  assert.equal(res.found, true)
  assert.equal(res.kind, 'person')
  assert.equal(res.primaryName, 'Konami')
  assert.ok(res.roles.includes('Community Support Team'))
  assert.ok(res.roles.includes('Director of Magi Astrentia'))
  assert.equal(res.confidence, 'tinggi')
  assert.equal(res.source, 'bagan')
  noJidLeak(res)
})

test('D4 T2/T4: alias + jabatan masuk lewat tool yang sama', () => {
  const izuna = buildLookupPersonResult('Izuna')
  assert.equal(izuna.primaryName, 'Tachibana Rei')
  const artificer = buildLookupPersonResult('Head of Artificer')
  assert.equal(artificer.kind, 'role')
  assert.equal(artificer.people[0].primaryName, 'Vallen')
  noJidLeak(izuna)
  noJidLeak(artificer)
})

test('D4 T3: lookup_person("CST") -> 9 orang + catatan piket', () => {
  const res = buildLookupPersonResult('CST', 'Guide')
  assert.equal(res.kind, 'role')
  assert.equal(res.people.length, 9)
  assert.match(res.note ?? '', /jadwal piket belum dipasang/i)
  noJidLeak(res)
})

test('D4 T5/T6: contextOnly + alias ganda dijawab di level tool', () => {
  const papa = buildLookupPersonResult('Papa')
  assert.equal(papa.found, false)
  assert.equal(papa.kind, 'context_only')
  const alaric = buildLookupPersonResult('Alaric')
  assert.equal(alaric.found, false)
  assert.equal(alaric.kind, 'ambiguous')
  assert.deepEqual([...(alaric.candidates ?? [])].sort(), ['Charlie', 'Kaiser'])
  noJidLeak(papa)
  noJidLeak(alaric)
})

test('D4 T7: "Alicia" -> Aliciaa; tak dikenal -> "tidak ditemukan" + saran', () => {
  const alicia = buildLookupPersonResult('Alicia')
  assert.equal(alicia.primaryName, 'Aliciaa')
  const miss = buildLookupPersonResult('Zzzzz')
  assert.equal(miss.found, false)
  assert.equal(miss.kind, 'not_found')
  assert.match(miss.message, /Tidak ditemukan/)
  noJidLeak(alicia)
  noJidLeak(miss)
})

test('D4 T8 (2026-12-05): lookup_person("Kaze")/"Hao" -> Hao person; "Aratta" -> alias Raka + 2 peran', () => {
  const kaze = buildLookupPersonResult('Kaze')
  assert.equal(kaze.found, true)
  assert.equal(kaze.kind, 'person')
  assert.equal(kaze.primaryName, 'Hao')
  assert.ok(kaze.aliases.includes('Kaze'))
  assert.ok(kaze.roles.includes('Community Support Team'))
  const hao = buildLookupPersonResult('Hao', 'Guide')
  assert.equal(hao.kind, 'person')
  assert.equal(hao.primaryName, 'Hao')
  // Raka terdata sebagai alias Aratta (2 peran). CATATAN: lookup
  // langsung 'Raka' saat ini tertelan substring jabatan 'Archon of
  // Sarakan' — bug resolver, didokumentasi + di-skip di
  // staff-directory.test.js; perbaikan di pekerjaan tagging berikut.
  const aratta = buildLookupPersonResult('Aratta')
  assert.equal(aratta.primaryName, 'Aratta')
  assert.ok(aratta.aliases.includes('Raka'))
  assert.deepEqual([...aratta.roles].sort(), ['Community Support Team', 'Director of Blacksmith'])
  noJidLeak(kaze)
  noJidLeak(hao)
  noJidLeak(aratta)
})

test('D4 T10: grep semua hasil tool — 0 JID/nomor lengkap', () => {
  const queries = [
    'Konami', 'Izuna', 'CST', 'Head of Artificer', 'Papa', 'mom', 'Alaric',
    'Alicia', 'Vallen', 'Kaiser', 'Charlie', 'Liv', 'Hao', 'Kaze', 'Raka', '0927', '0000',
    'Zzzzz', 'saito', 'Kanna', 'Liora', 'Director of Bank',
  ]
  for (const q of queries) {
    noJidLeak(buildLookupPersonResult(q, 'Guide'))
    noJidLeak(buildLookupPersonResult(q, 'Pillar'))
    noJidLeak(buildLookupPersonResult(q))
  }
})
