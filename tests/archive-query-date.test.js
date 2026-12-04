// Fase 1 (D1): filter tanggal di search_cross_group_archive —
// getArchiveMessagesInRange + validasi rentang parseArchiveQueryRange.
//
// Dijalankan: `npm test` (atau: node --test tests/archive-query-date.test.js)
// Aturan harness: HANYA SELECT via getArchiveMessagesInRange / COUNT;
// koneksi read-only disuntik langsung (db.sql = dbSql) TANPA initialize()
// supaya tidak ada backfill/sync yang menulis ke database.
// Bila PostgreSQL tidak tersedia, kasus DB di-skip; kasus murni tetap jalan.
//
// Catatan angka: arsip tumbuh live — S1 memakai konsistensi internal
// (total vs baris, bukan angka beku); S2 memakai 1821 karena 30 Nov
// sudah lewat dan stabil; S3 (20 Nov) sudah lewat dan stabil 0.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import postgres from 'postgres'
import { parseRecapDateRange } from '../dist/services/natural-time.js'
import { parseArchiveQueryRange } from '../dist/services/allyssea-agent-service.js'
import { AllybotMemoryService, normalizeArchiveTokens } from '../dist/services/allybot-memory-service.js'

// Grup publik terbesar di arsip.
const GUIDE_JID = '120363400445337843@g.us'

let db = null
let dbSql = null
let dbAvailable = false
before(async () => {
  try {
    process.loadEnvFile?.('.env')
  } catch {
    // .env tidak ada — kasus DB di-skip.
  }
  const url = process.env.POSTGRES_URL
  if (!url) return
  try {
    dbSql = postgres(url, { max: 2, idle_timeout: 10, connect_timeout: 5 })
    await dbSql`SELECT 1`
    db = new AllybotMemoryService({ postgresUrl: url })
    // Suntik koneksi langsung (tanpa initialize()) supaya harness
    // 100% read-only: initialize() menjalankan backfill member + sync
    // vault yang menulis ke database.
    db.sql = dbSql
    dbAvailable = true
  } catch {
    dbAvailable = false
    db = null
  }
})
after(async () => {
  if (dbSql) {
    try {
      await dbSql.end({ timeout: 3 })
    } catch {
      // abaikan
    }
  }
})

function needDb(t) {
  if (!dbAvailable) t.skip('PostgreSQL tidak tersedia — kasus DB dilewati')
}

// Label tanggal bertahun eksplisit supaya deterministik (referensi hanya
// cadangan untuk label relatif).
const REF = new Date('2026-12-04T02:00:00.000Z')
function dayRange(label) {
  const r = parseRecapDateRange(label, REF)
  assert.ok(r, `tanggal "${label}" harus bisa diparse`)
  return r
}

function assertAscending(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rows[i].timestampMs >= rows[i - 1].timestampMs, 'urutan harus kronologis ASC')
  }
}

function assertDescending(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rows[i].timestampMs <= rows[i - 1].timestampMs, 'urutan harus timestamp DESC')
  }
}

test('S1 Guide 4 Des 2026: total DB saat uji, semua baris 4 Des, kronologis ASC', async (t) => {
  needDb(t)
  const { startMs, endMs } = dayRange('4 Des 2026')
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 50)
  assert.ok(total > 0, 'Guide 4 Des harus punya pesan')
  assert.equal(rows.length, Math.min(total, 50))
  assert.ok(rows.every((r) => r.groupJid === GUIDE_JID))
  assert.ok(rows.every((r) => r.timestampMs >= startMs && r.timestampMs < endMs), 'semua baris harus dalam 4 Des')
  assertAscending(rows)
})

test('S2 Guide 30 Nov 2026: total 1821, returned 50, partial', async (t) => {
  needDb(t)
  const { startMs, endMs } = dayRange('30 Nov 2026')
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 50)
  assert.equal(total, 1821)
  assert.equal(rows.length, 50)
  assert.ok(rows.length < total, 'partial: returned < total')
  assert.ok(rows.every((r) => r.timestampMs >= startMs && r.timestampMs < endMs), 'semua baris harus dalam 30 Nov')
  assertAscending(rows)
})

test('S3 Guide 20 Nov 2026: total 0, rows kosong', async (t) => {
  needDb(t)
  const { startMs, endMs } = dayRange('20 Nov 2026')
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 50)
  assert.equal(total, 0)
  assert.equal(rows.length, 0)
})

test('S4 Guide 4 Des 2026 + keyword registrasi: hanya baris 4 Des yang mengandung registrasi', async (t) => {
  needDb(t)
  const { startMs, endMs } = dayRange('4 Des 2026')
  const tokens = normalizeArchiveTokens('registrasi')
  assert.deepEqual(tokens, ['registrasi'])
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 50, tokens)
  assert.ok(total > 0, 'harus ada pesan registrasi 4 Des')
  assert.ok(rows.every((r) => r.timestampMs >= startMs && r.timestampMs < endMs), 'semua baris harus dalam 4 Des')
  assert.ok(
    rows.every((r) => /registrasi/i.test(r.text) || /registrasi/i.test(r.pushName)),
    'setiap baris harus mengandung "registrasi" di teks atau nama',
  )
  assertAscending(rows)
})

test('S4b sort relevance tanpa keyword: terbaru dulu (timestamp DESC)', async (t) => {
  needDb(t)
  const { startMs, endMs } = dayRange('4 Des 2026')
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 10, undefined, undefined, 'relevance')
  assert.ok(total > 0)
  assert.equal(rows.length, Math.min(total, 10))
  assertDescending(rows)
})

test('S5 pencarian relevansi lama tetap bekerja (tanpa tanggal)', async (t) => {
  needDb(t)
  const rows = await db.searchGroupArchive('guide', undefined, 20, GUIDE_JID)
  assert.ok(rows.length > 0, 'pencarian "guide" harus mengembalikan baris')
  assert.ok(rows.length <= 20)
})

test('S6 sender saito pada 4 Des: hanya pesan saito', async (t) => {
  needDb(t)
  const members = await db.getGroupMemberNames(GUIDE_JID)
  const needle = 'saito'
  const hit = members.find((m) => m.pushName.toLowerCase() === needle)
    ?? members.find((m) => m.pushName.toLowerCase().includes(needle))
  assert.ok(hit, 'saito harus ada di direktori member Guide')
  const { startMs, endMs } = dayRange('4 Des 2026')
  const { total, rows } = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 50, undefined, hit.senderJid)
  assert.ok(total > 0, 'saito harus punya pesan 4 Des')
  assert.ok(rows.every((r) => r.senderJid === hit.senderJid), 'semua baris harus dari senderJid saito')
  assert.ok(rows.every((r) => r.timestampMs >= startMs && r.timestampMs < endMs))
})

test('S7 rentang > 7 hari ditolak; rentang valid diterima; terbalik ditolak; tanggal tak dikenal ditolak', () => {
  const over = parseArchiveQueryRange('4 Des 2026', '12 Des 2026')
  assert.equal(over.ok, false)
  assert.match(over.error, /7 hari/)
  const okRange = parseArchiveQueryRange('30 Nov 2026', '2 Des 2026')
  assert.equal(okRange.ok, true)
  assert.equal(okRange.requestedLabel, '30 Nov 2026 - 2 Des 2026')
  const reversed = parseArchiveQueryRange('4 Des 2026', '30 Nov 2026')
  assert.equal(reversed.ok, false)
  assert.match(reversed.error, /terbalik/)
  const bad = parseArchiveQueryRange('tanggal yang tidak jelas')
  assert.equal(bad.ok, false)
  const single = parseArchiveQueryRange('4 Des 2026')
  assert.equal(single.ok, true)
  assert.equal(single.requestedLabel, '4 Des 2026')
  assert.equal(single.endMs - single.startMs, 24 * 60 * 60 * 1000)
})
