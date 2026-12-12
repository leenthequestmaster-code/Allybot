// Fase 2 (D2): archive_aggregate — getArchiveAggregate + validasi rentang
// + resolusi grup (resolveArchiveGroup / listPublicGroupNames).
//
// Dijalankan: `npm test` (atau: node --test tests/archive-aggregate.test.js)
// Aturan harness: sama seperti Fase 1 — HANYA SELECT; koneksi read-only
// disuntik langsung (db.sql = dbSql) TANPA initialize() supaya tidak ada
// backfill/sync yang menulis ke database. Bila PostgreSQL tidak tersedia,
// kasus DB di-skip; kasus murni tetap jalan.
//
// Catatan angka: arsip tumbuh live — S6 memakai konsistensi internal
// (total D2 vs total D1, jumlah bucket vs total); S7 memakai 1821 karena
// 30 Nov sudah lewat dan stabil; S13 memakai konsistensi internal yang
// sadar-truncated (default topN=10: arsip >10 hari terpotong, jumlah
// bucket < total) + from/to = cakupan arsip sebenarnya. Klasifikasi
// 2026-12-12: S13 lama mengasumsikan jumlah bucket == total dan bucket
// 30 Nov selalu ada — benar saat ditulis 4 Des (arsip Guide <=10 hari),
// gagal deterministik di deploy begitu arsip melewati 10 hari. Itu tes
// basi terhadap pertumbuhan data, bukan bug getArchiveAggregate:
// topN default 10 + flag truncated memang kontrak tool sejak 74b3891.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import postgres from 'postgres'
import { parseRecapDateRange } from '../dist/services/natural-time.js'
import { parseArchiveQueryRange, resolveArchiveGroup, listPublicGroupNames } from '../dist/services/allyssea-agent-service.js'
import { AllybotMemoryService, normalizeArchiveTokens } from '../dist/services/allybot-memory-service.js'

// Grup publik terbesar di arsip + grup staff untuk S10/S11 (JID + nama
// resmi dari daftar gatekeeper — dicocokkan lewat `includes`, sama
// seperti tool: user cukup menyebut "Guide" / "Gaia Room").
const GUIDE_JID = '120363400445337843@g.us'
const GUIDE_NAME = '🌻 ⋇ Roleplay Guide & Registration'
const GAIA_JID = '120363430539524880@g.us'
const GAIA_NAME = 'Gaia Room [ Purnama ]'
const OPS_JID = '120363411251133653@g.us'
const OPS_NAME = 'Mech-Ta Room'
const RAW_GROUPS = [
  { jid: GUIDE_JID, name: GUIDE_NAME },
  { jid: GAIA_JID, name: GAIA_NAME },
  { jid: OPS_JID, name: OPS_NAME },
  { jid: '120363421406209536@g.us', name: '🗣️🔥| Forsaken Land - OOC Talk' },
]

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
  if (!dbAvailable) {
    t.skip('PostgreSQL tidak tersedia — kasus DB dilewati')
    return false
  }
  return true
}

// Label tanggal bertahun eksplisit supaya deterministik (referensi hanya
// cadangan untuk label relatif).
const REF = new Date('2026-12-04T02:00:00.000Z')
function dayRange(label) {
  const r = parseRecapDateRange(label, REF)
  assert.ok(r, `tanggal "${label}" harus bisa diparse`)
  return r
}

function assertBucketsSortedDescThenKeyAsc(buckets) {
  for (let i = 1; i < buckets.length; i += 1) {
    const prev = buckets[i - 1]
    const cur = buckets[i]
    assert.ok(
      cur.count < prev.count || (cur.count === prev.count && cur.key >= prev.key),
      'bucket harus terurut count DESC lalu key ASC',
    )
  }
}

function assertNoText(buckets) {
  for (const b of buckets) {
    assert.deepEqual(Object.keys(b).sort(), ['count', 'key'], 'bucket hanya boleh berisi key + count, tanpa teks pesan')
    assert.equal(typeof b.key, 'string')
    assert.equal(typeof b.count, 'number')
    assert.ok(b.count > 0, 'setiap bucket harus punya count > 0')
  }
}

test('S6 Guide 4 Des 2026 groupBy hour: jumlah bucket = total D1, kunci jam WIB, tanpa teks', async (t) => {
  if (!needDb(t)) return
  const { startMs, endMs } = dayRange('4 Des 2026')
  const agg = await db.getArchiveAggregate(GUIDE_JID, { startMs, endMs, groupBy: 'hour' })
  const d1 = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 1)
  assert.ok(agg.total > 0, 'Guide 4 Des harus punya pesan')
  assert.equal(agg.total, d1.total, 'total D2 harus sama dengan totalCount D1 saat uji')
  // Bila terpotong topN 10, jumlah 10 bucket teratas < total (benar);
  // bila tidak terpotong, jumlah bucket harus sama dengan total.
  // (Latent: asersi lama hanya benar saat <=10 jam terisi — sejak sore
  // 4 Des 2026 pesan Guide tersebar 11+ jam, 76 vs total 77.)
  const bucketSum = agg.buckets.reduce((n, b) => n + b.count, 0)
  if (agg.truncated) assert.ok(bucketSum < agg.total, 'bila terpotong, jumlah bucket < total')
  else assert.equal(bucketSum, agg.total, 'jumlah bucket harus sama dengan total')
  assert.ok(agg.fromMs !== null && agg.toMs !== null, 'from/to harus terisi')
  assert.ok(agg.fromMs >= startMs && agg.toMs < endMs, 'from/to harus di dalam 4 Des')
  assert.ok(agg.buckets.length <= 10, 'topN default 10 = maks 10 bucket')
  if (agg.truncated) assert.equal(agg.buckets.length, 10, 'bila terpotong, bucket penuh 10')
  assert.ok(agg.buckets.every((b) => /^(0[0-9]|1[0-9]|2[0-3]):00$/.test(b.key)), 'kunci jam harus HH:00 WIB')
  assertBucketsSortedDescThenKeyAsc(agg.buckets)
  assertNoText(agg.buckets)
})

test('S7 Guide 30 Nov 2026 groupBy sender topN 10: total 1821, top 10 terurut', async (t) => {
  if (!needDb(t)) return
  const { startMs, endMs } = dayRange('30 Nov 2026')
  const agg = await db.getArchiveAggregate(GUIDE_JID, { startMs, endMs, groupBy: 'sender', topN: 10 })
  assert.equal(agg.total, 1821)
  assert.equal(agg.buckets.length, 10)
  assert.equal(agg.truncated, true, 'pengirim 30 Nov pasti > 10, jadi terpotong topN')
  assert.ok(agg.buckets.reduce((n, b) => n + b.count, 0) < agg.total, 'jumlah top 10 harus < total')
  assertBucketsSortedDescThenKeyAsc(agg.buckets)
  assertNoText(agg.buckets)
  assert.ok(agg.buckets.every((b) => b.key.length > 0), 'kunci sender adalah push_name, bukan JID')
  assert.ok(agg.buckets.every((b) => !b.key.includes('@')), 'kunci sender tidak boleh berisi JID')
})

test('S6b Guide 4 Des 2026 + keyword registrasi groupBy day: total sama dengan D1', async (t) => {
  if (!needDb(t)) return
  const { startMs, endMs } = dayRange('4 Des 2026')
  const tokens = normalizeArchiveTokens('registrasi')
  const agg = await db.getArchiveAggregate(GUIDE_JID, { startMs, endMs, groupBy: 'day', keywordTokens: tokens })
  const d1 = await db.getArchiveMessagesInRange(GUIDE_JID, startMs, endMs, 1, tokens)
  assert.equal(agg.total, d1.total, 'total D2 ber-keyword harus sama dengan totalCount D1')
  assert.ok(agg.total > 0, 'harus ada pesan registrasi 4 Des')
  assert.deepEqual(agg.buckets.map((b) => b.key), ['2026-12-04'], 'satu hari = satu bucket tanggal')
  assert.equal(agg.buckets[0].count, agg.total)
})

test('S13 D2 tanpa tanggal groupBy day: seluruh arsip grup, from/to = cakupan sebenarnya', async (t) => {
  if (!needDb(t)) return
  const agg = await db.getArchiveAggregate(GUIDE_JID, { groupBy: 'day' })
  assert.ok(agg.total > 0, 'arsip Guide harus punya pesan')
  assert.ok(agg.fromMs !== null && agg.toMs !== null, 'from/to harus terisi tanpa tanggal')
  assert.ok(agg.fromMs < agg.toMs, 'from harus < to')
  // Default topN=10 (kontrak tool): arsip tanpa tanggal yang lebih tua
  // dari 10 hari terpotong — jumlah bucket TIDAK sama dengan total.
  const bucketSum = agg.buckets.reduce((n, b) => n + b.count, 0)
  assert.ok(agg.buckets.length <= 10, 'default topN=10: maks 10 bucket harian')
  assert.ok(bucketSum <= agg.total, 'jumlah bucket tidak boleh melebihi total')
  if (agg.truncated) {
    assert.equal(agg.buckets.length, 10, 'truncated = tepat topN bucket dikembalikan')
    assert.ok(bucketSum < agg.total, 'truncated = sebagian hari tidak terwakili bucket')
  } else {
    assert.equal(bucketSum, agg.total, 'tanpa truncated jumlah bucket harus sama dengan total')
    assert.equal(agg.buckets.some((b) => b.key === '2026-11-30'), true, 'bucket 30 Nov harus ada bila tidak truncated')
  }
  assert.ok(agg.buckets.every((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.key)), 'kunci hari harus YYYY-MM-DD')
  assertBucketsSortedDescThenKeyAsc(agg.buckets)
  assertNoText(agg.buckets)
  const fromDay = new Date(agg.fromMs).toISOString().slice(0, 10)
  const toDay = new Date(agg.toMs).toISOString().slice(0, 10)
  assert.ok(fromDay >= '2026-11-26', `arsip mulai ${fromDay}, tidak boleh sebelum 2026-11-26`)
  assert.ok(toDay >= '2026-12-04', `arsip terakhir ${toDay}, harus mencapai 4 Des 2026`)
})

test('S13b groupBy day tanpa tanggal: arsip 17 hari terpotong topN default, utuh di topN 20 (fake sql, tanpa DB)', async () => {
  // Regresi S13 (klasifikasi 2026-12-12) dalam bentuk hermetik: semantik
  // truncated harus terlihat di worktree bersih, bukan hanya di deploy.
  const days = Array.from({ length: 17 }, (_, i) => ({
    bucket_key: i < 5 ? `2026-11-${26 + i}` : `2026-12-${String(i - 4).padStart(2, '0')}`,
    bucket_count: 10,
  }))
  const fake = new AllybotMemoryService({})
  fake.sql = (strings, ...vals) => {
    if (typeof strings === 'string') return { ident: strings }
    const q = strings.join('?')
    // Query bucket juga memuat COUNT(*) — cek bucket_key lebih dulu.
    if (q.includes('bucket_key')) return Promise.resolve(days.slice(0, vals[vals.length - 1]))
    if (q.includes('COUNT(*)')) {
      return Promise.resolve([{
        total: 170,
        from_ms: Date.parse('2026-11-26T00:00:00.000Z'),
        to_ms: Date.parse('2026-12-12T00:00:00.000Z'),
      }])
    }
    return { fragment: q }
  }
  const agg = await fake.getArchiveAggregate(GUIDE_JID, { groupBy: 'day' })
  assert.equal(agg.total, 170)
  assert.equal(agg.buckets.length, 10, 'default topN=10')
  assert.equal(agg.buckets.reduce((n, b) => n + b.count, 0), 100, 'jumlah bucket < total saat truncated')
  assert.equal(agg.truncated, true)
  const full = await fake.getArchiveAggregate(GUIDE_JID, { groupBy: 'day', topN: 20 })
  assert.equal(full.buckets.length, 17)
  assert.equal(full.buckets.reduce((n, b) => n + b.count, 0), full.total)
  assert.equal(full.truncated, false)
})

test('S10 grup staff Gaia Room dari luar: isStaffGroup (tier pillar); dari dalam: own_group', () => {
  const fromOutside = resolveArchiveGroup(RAW_GROUPS, 'Gaia Room', '120363421406209536@g.us')
  assert.ok(fromOutside.staffGroup, 'Gaia Room dari luar harus ditandai staffGroup')
  assert.equal(fromOutside.staffGroup.name, GAIA_NAME)
  assert.equal(fromOutside.staffGroup.tier, 'pillar')
  assert.equal(fromOutside.isOwnGroup, false)
  assert.equal(fromOutside.groupJid, GAIA_JID)
  const fromInside = resolveArchiveGroup(RAW_GROUPS, 'Gaia Room', GAIA_JID)
  assert.equal(fromInside.staffGroup, undefined, 'dari dalam grup itu sendiri bukan staffGroup')
  assert.equal(fromInside.isOwnGroup, true)
  assert.equal(fromInside.groupJid, GAIA_JID)
  const opsOutside = resolveArchiveGroup(RAW_GROUPS, 'Mech-Ta Room', '120363421406209536@g.us')
  assert.equal(opsOutside.staffGroup?.tier, 'ops')
})

test('S11 grup tidak dikenal: groupNotFound + daftar grup publik tanpa nama staff', () => {
  const res = resolveArchiveGroup(RAW_GROUPS, 'Grup Yang Tidak Ada', '120363421406209536@g.us')
  assert.equal(res.groupNotFound, 'Grup Yang Tidak Ada')
  assert.equal(res.groupJid, undefined)
  assert.ok(res.availablePublicGroups.includes(GUIDE_NAME), 'daftar publik harus berisi Guide')
  assert.ok(!res.availablePublicGroups.includes(GAIA_NAME), 'daftar publik tidak boleh berisi Gaia Room')
  assert.ok(!res.availablePublicGroups.includes(OPS_NAME), 'daftar publik tidak boleh berisi Mech-Ta Room')
  const pub = listPublicGroupNames(RAW_GROUPS)
  assert.deepEqual([...pub].sort(), [GUIDE_NAME, '🗣️🔥| Forsaken Land - OOC Talk'].sort())
})

test('S12 rentang > 7 hari ditolak (validasi yang dipakai D2); rentang valid diterima', () => {
  const over = parseArchiveQueryRange('4 Des 2026', '12 Des 2026')
  assert.equal(over.ok, false)
  assert.match(over.error, /7 hari/)
  const okRange = parseArchiveQueryRange('30 Nov 2026', '2 Des 2026')
  assert.equal(okRange.ok, true)
  const reversed = parseArchiveQueryRange('4 Des 2026', '30 Nov 2026')
  assert.equal(reversed.ok, false)
  assert.match(reversed.error, /terbalik/)
})

test('S6c Guide 4 Des groupBy sender topN 20: maks 20 bucket, kunci push_name', async (t) => {
  if (!needDb(t)) return
  const { startMs, endMs } = dayRange('4 Des 2026')
  const agg = await db.getArchiveAggregate(GUIDE_JID, { startMs, endMs, groupBy: 'sender', topN: 20 })
  assert.ok(agg.total > 0)
  assert.ok(agg.buckets.length <= 20, 'topN 20 = maks 20 bucket')
  assertBucketsSortedDescThenKeyAsc(agg.buckets)
  assertNoText(agg.buckets)
})
