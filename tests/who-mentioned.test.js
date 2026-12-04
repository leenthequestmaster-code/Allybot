// Opsi A — lookup live mention (D5, 2026-12-04): who_mentioned memindai
// buffer pesan live (Redis, maks 400 / 24 jam) untuk token @-tag ke
// target, memakai pemetaan LID<->telepon live (identity_map) — BUKAN
// arsip PG (tanpa kolom mention/LID).
//
// Dijalankan: `npm test` (atau: node --test tests/who-mentioned.test.js)
// Semua kasus murni — tanpa DB, tanpa model. JID di file ini SINTETIS
// (prefix 6280000000 + 4 digit akhir asli dari data publik; LID
// 20000000000xxxx sintetis) — JANGAN ganti dengan nomor asli.
//
// Catatan: seam `scanBufferForMentions` mengembalikan teks match MENTAH
// (server-side); yang diuji tanpa-JID di sini adalah hasil MODEL-FACING
// (kutipan sesudah redactMentionTokensForModel) yang disusun tool dari
// seam itu — sama seperti pola PR #10.
import assert from 'node:assert/strict'
import test from 'node:test'
import { getStaffDirectory } from '../dist/services/staff-directory-service.js'
import {
  MENTION_BUFFER_LIMIT,
  WHO_MENTIONED_MAX_MATCHES,
  assessMentionCoverage,
  buildMentionTargetDigits,
  detectMentionQuestion,
  extractMentionTokens,
  redactMentionTokensForModel,
  resolveWhoMentionedTarget,
  scanBufferForMentions,
} from '../dist/services/allyssea-agent-service.js'

// Nomor sintetis — hanya 4 digit akhirnya yang menyamai data publik.
const KONAMI_JID = '6280000000496@s.whatsapp.net' // Konami, digit 0496
const REI_JID = '6280000001678@s.whatsapp.net' // Tachibana Rei (alias Izuna), digit 1678
const VALLEN_JID = '6280000002392@s.whatsapp.net' // Vallen, digit 2392
const OTHER_JID = '6280000000001@s.whatsapp.net' // member non-staff
const VALLEN_LID = '200000000002392@lid' // LID sintetis Vallen (alias identity_map)
const KONAMI_LID = '200000000000496@lid' // LID sintetis Konami (alias identity_map)
const STRAY_LID = '200000000010496@lid' // LID lain yang kebetulan berakhir 0496 — BUKAN telepon

const GROUP_JIDS = [KONAMI_JID, REI_JID, VALLEN_JID, OTHER_JID]

// identity_map sintetis: telepon <-> LID (seperti gatekeeper T7).
const ALIASES = new Map([
  [KONAMI_JID, [KONAMI_JID, KONAMI_LID]],
  [REI_JID, [REI_JID]],
  [VALLEN_JID, [VALLEN_JID, VALLEN_LID]],
  [OTHER_JID, [OTHER_JID]],
  [KONAMI_LID, [KONAMI_LID, KONAMI_JID]],
  [VALLEN_LID, [VALLEN_LID, VALLEN_JID]],
  [STRAY_LID, [STRAY_LID]],
])
const getAliases = (jid) => ALIASES.get(jid) ?? [jid]

const CANDIDATES = new Map([
  [KONAMI_JID, { name: 'Konami', aliases: [] }],
  [REI_JID, { name: 'Rei', aliases: ['Izuna'] }],
  [VALLEN_JID, { name: 'loveyoucia.', aliases: [] }],
  [OTHER_JID, { name: 'Member Biasa', aliases: [] }],
])

function noJidLeak(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.doesNotMatch(text, /@s\.whatsapp\.net|@lid|@g\.us/)
  assert.doesNotMatch(text, /\d{5,}/, 'rangkaian digit >= 5 (nomor lengkap) bocor')
  if (typeof value === 'object' && value !== null) {
    assert.ok(!('jid' in value) && !('senderJid' in value), 'hasil tool membawa JID')
  }
}

function modelFacingMatches(scan, digits, displayName) {
  return scan.matches.map((m) => ({
    sender: m.senderName,
    timeWib: m.timeWib,
    text: redactMentionTokensForModel(m.text.slice(0, 200), digits, displayName),
  }))
}

// 20:00 WIB 4 Des 2026 = 13:00 UTC.
const T0 = Date.UTC(2026, 11, 4, 13, 0, 0)
const entry = (minutesAfter, senderJid, pushName, text) => ({
  timestamp: T0 + minutesAfter * 60_000,
  pushName,
  senderJid,
  text,
})
const resolveName = (e) => CANDIDATES.get(e.senderJid)?.name ?? e.pushName

test('D5 token: @telepon + @LID diekstrak, duplikat dibuang, @tahun diabaikan', () => {
  assert.deepEqual(
    extractMentionTokens('halo @6280000002392 dan @200000000002392 lagi @6280000002392, tahun @2026'),
    ['6280000002392', '200000000002392'],
  )
  assert.deepEqual(extractMentionTokens('tidak ada tag di sini'), [])
  assert.deepEqual(extractMentionTokens('@6280000000496'), ['6280000000496'])
})

test('D5 digit target: telepon + LID alias ikut, LID lain berakhir 4 digit sama TIDAK ikut', () => {
  const built = buildMentionTargetDigits('0496', GROUP_JIDS, getAliases)
  assert.equal(built.status, 'unique')
  assert.ok(built.digits.has('6280000000496'))
  assert.ok(built.digits.has('200000000000496'))
  assert.ok(!built.digits.has('200000000010496'), 'LID asing berakhir 0496 ikut masuk')
  assert.ok(!built.digits.has('6280000002392'))
})

test('D5 digit target: LID saja (tanpa telepon) TIDAK PERNAH jadi pemegang', () => {
  const built = buildMentionTargetDigits('0496', [STRAY_LID], getAliases)
  assert.equal(built.status, 'not_in_group')
  assert.equal(built.digits.size, 0)
})

test('D5 digit target: tabrakan digit -> digit_collision; tidak di grup -> not_in_group', () => {
  const collision = buildMentionTargetDigits(
    '0496',
    [KONAMI_JID, '6281111110496@s.whatsapp.net'],
    (jid) => [jid],
  )
  assert.equal(collision.status, 'digit_collision')
  assert.equal(buildMentionTargetDigits('9999', GROUP_JIDS, getAliases).status, 'not_in_group')
})

test('D5 target: nickname Konami -> unik (digit 0496 + LID sintetis)', () => {
  const r = resolveWhoMentionedTarget({
    query: 'Konami',
    groupJids: GROUP_JIDS,
    candidateNames: CANDIDATES,
    getAliases,
  })
  assert.equal(r.status, 'unique')
  assert.equal(r.displayName, 'Konami')
  assert.ok(r.digits.has('6280000000496'))
  assert.ok(r.digits.has('200000000000496'))
})

test('D5 target: "aku" dari pengirim Vallen -> digit telepon + LID pengirim', () => {
  const r = resolveWhoMentionedTarget({
    query: 'aku',
    senderJid: VALLEN_JID,
    senderDisplayName: 'Vallen',
    groupJids: GROUP_JIDS,
    candidateNames: CANDIDATES,
    getAliases,
  })
  assert.equal(r.status, 'unique')
  assert.equal(r.displayName, 'Vallen')
  assert.ok(r.digits.has('6280000002392'))
  assert.ok(r.digits.has('200000000002392'))
})

test('D5 target: Papa -> context_only (0 match); Alaric -> ambiguous; Guider -> role', () => {
  const base = { groupJids: GROUP_JIDS, candidateNames: CANDIDATES, getAliases }
  assert.equal(resolveWhoMentionedTarget({ ...base, query: 'Papa' }).status, 'context_only')
  assert.equal(resolveWhoMentionedTarget({ ...base, query: 'Alaric' }).status, 'ambiguous')
  assert.equal(resolveWhoMentionedTarget({ ...base, query: 'Guider' }).status, 'role')
  assert.equal(resolveWhoMentionedTarget({ ...base, query: 'Zzzqq' }).status, 'not_found')
})

test('D5 target: member non-staff lewat push_name -> unik (fallback)', () => {
  const r = resolveWhoMentionedTarget({
    query: 'Member Biasa',
    groupJids: GROUP_JIDS,
    candidateNames: CANDIDATES,
    getAliases,
  })
  assert.equal(r.status, 'unique')
  assert.equal(r.displayName, 'Member Biasa')
  assert.ok(r.digits.has('6280000000001'))
})

test('D5 pindai: token LID sintetis + token telepon ke Vallen ketemu, yang lain tidak', () => {
  const digits = new Set(['6280000002392', '200000000002392'])
  const entries = [
    entry(0, OTHER_JID, 'Member Biasa', 'selamat pagi semua'),
    entry(46, KONAMI_JID, 'Konami', 'halo @200000000002392 apa kabar'),
    entry(56, REI_JID, 'Rei', '@6280000002392 tolong cek ini dong'),
    entry(63, KONAMI_JID, 'Konami', 'ngomongin @6280000000496 nih'),
    entry(70, OTHER_JID, 'Member Biasa', 'oke @200000000010496 dicatat'),
  ]
  const scan = scanBufferForMentions(entries, digits, resolveName)
  assert.equal(scan.scanned, 5)
  assert.equal(scan.totalMatches, 2)
  assert.equal(scan.truncated, false)
  assert.equal(scan.matches[0].senderName, 'Konami')
  assert.match(scan.matches[0].timeWib, /20\.46/)
  assert.equal(scan.matches[1].senderName, 'Rei')
  assert.match(scan.matches[1].timeWib, /20\.56/)
  assert.equal(scan.from, new Date(T0).toISOString())
  assert.equal(scan.to, new Date(T0 + 70 * 60_000).toISOString())
})

test('D5 pindai: urutan kronologis dipertahankan walau buffer acak; 21 match -> 20 + truncated', () => {
  const digits = new Set(['6280000002392'])
  const many = Array.from({ length: 21 }, (_, i) =>
    entry(20 - i, OTHER_JID, 'Member Biasa', `pesan ${i} @6280000002392`),
  )
  const scan = scanBufferForMentions(many, digits, resolveName)
  assert.equal(scan.totalMatches, 21)
  assert.equal(scan.matches.length, WHO_MENTIONED_MAX_MATCHES)
  assert.equal(scan.truncated, true)
  assert.match(scan.matches[0].timeWib, /20\.00/)
})

test('D5 pindai: buffer besar (5.000 entri sintetis) terpindai penuh, match di ujung buffer ketemu', () => {
  // Cap buffer naik 400 -> 10.000: pemindaian harus tetap mencakup seluruh
  // buffer, bukan hanya 400 entri pertama. Data sintetis (konvensi file ini).
  const digits = new Set(['6280000002392'])
  const many = Array.from({ length: 5000 }, (_, i) =>
    entry(i, OTHER_JID, 'Member Biasa', i === 4999 ? 'terakhir @6280000002392' : `pesan ${i}`),
  )
  const scan = scanBufferForMentions(many, digits, resolveName)
  assert.equal(scan.scanned, 5000)
  assert.equal(scan.totalMatches, 1)
  assert.equal(scan.matches.length, 1)
  assert.equal(scan.matches[0].senderName, 'Member Biasa')
  assert.match(scan.matches[0].text, /terakhir @6280000002392/)
})

test('D5 cakupan: kosong -> empty; sejak sebelum jendela -> out_of_window; di dalam -> in_window', () => {
  assert.equal(assessMentionCoverage(0, null, null), 'empty')
  assert.equal(assessMentionCoverage(100, T0, T0 - 24 * 60 * 60_000), 'out_of_window')
  assert.equal(assessMentionCoverage(100, T0, T0 + 60_000), 'in_window')
  assert.equal(assessMentionCoverage(100, T0, null), 'in_window')
  assert.equal(MENTION_BUFFER_LIMIT, 5000)
})

test('D5 sensor: token target jadi @Nama, token lain @[tag], tanpa digit/JID bocor', () => {
  const digits = new Set(['6280000002392', '200000000002392'])
  const redacted = redactMentionTokensForModel(
    'halo @6280000002392 dan @200000000002392, cc @6280000000496 hub 6280000002392',
    digits,
    'Vallen',
  )
  assert.equal(redacted, 'halo @Vallen dan @Vallen, cc @[tag] hub [nomor]')
  assert.equal(
    redactMentionTokensForModel('chat 6280000002392@s.whatsapp.net di sini', digits, 'Vallen'),
    'chat [tag] di sini',
  )
  noJidLeak(redacted)
})

test('D5 hasil model-facing: match berisi nama + jam + kutipan sensor, tanpa JID', () => {
  const digits = new Set(['6280000002392', '200000000002392'])
  const entries = [entry(46, KONAMI_JID, 'Konami', 'halo @200000000002392 apa kabar')]
  const scan = scanBufferForMentions(entries, digits, resolveName)
  const modelMatches = modelFacingMatches(scan, digits, 'Vallen')
  assert.equal(modelMatches.length, 1)
  assert.deepEqual(modelMatches[0], {
    sender: 'Konami',
    timeWib: scan.matches[0].timeWib,
    text: 'halo @Vallen apa kabar',
  })
  noJidLeak(modelMatches[0])
})

test('D5 detektor: pertanyaan mention -> true; perintah tag / tanya biasa -> false', () => {
  for (const q of [
    'siapa yang nge-tag aku?',
    'ada yang mention Vallen hari ini?',
    'siapa aja yang ngetag aku?',
    'Vallen di-tag siapa aja?',
    'kemarin ada yang tag aku nggak?',
    'siapa yang mention aku?',
  ]) {
    assert.equal(detectMentionQuestion(q), true, q)
  }
  for (const q of [
    'tolong tag mereka',
    'tag Konami dong',
    'tag orang paling aktif',
    'siapa X?',
    'coba lihat Ran',
    'mention Vallen dong',
    'bandingkan 2 grup',
    '',
  ]) {
    assert.equal(detectMentionQuestion(q), false, q)
  }
})
