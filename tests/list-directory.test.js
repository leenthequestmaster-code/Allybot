// Fase 2 (D3): list_directory — listDirectoryMembers + filter grup publik
// (listPublicGroupNames) + resolusi grup untuk jalur members
// (resolveArchiveGroup, dipakai bersama D2).
//
// Dijalankan: `npm test` (atau: node --test tests/list-directory.test.js)
// Aturan harness: sama seperti Fase 1 — HANYA SELECT; koneksi Postgres
// read-only disuntik langsung (db.sql = dbSql) TANPA initialize().
// Daftar grup resmi dibaca read-only dari SQLite lokal
// (better-sqlite3 readonly, tanpa GatekeeperService.initialize() yang
// menulis migrasi). Bila salah satu sumber tidak tersedia, kasus terkait
// di-skip; kasus murni tetap jalan.
//
// Catatan angka: member Guide = 162 saat uji ditulis (total group_members
// 533 — angka ini tumbuh live bila ada yang gabung/keluar; S9 memakai
// konsistensi internal total vs returned di samping angka 162).
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import postgres from 'postgres'
import { resolveArchiveGroup, listPublicGroupNames } from '../dist/services/allyssea-agent-service.js'
import { AllybotMemoryService } from '../dist/services/allybot-memory-service.js'

// JID + nama resmi dari daftar gatekeeper (dicocokkan lewat `includes`,
// sama seperti tool: user cukup menyebut "Guide" / "Gaia Room").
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
let sqliteGroups = null
before(async () => {
  try {
    process.loadEnvFile?.('.env')
  } catch {
    // .env tidak ada — kasus DB di-skip.
  }
  const url = process.env.POSTGRES_URL
  if (url) {
    try {
      dbSql = postgres(url, { max: 2, idle_timeout: 10, connect_timeout: 5 })
      await dbSql`SELECT 1`
      db = new AllybotMemoryService({ postgresUrl: url })
      // Suntik koneksi langsung (tanpa initialize()) supaya harness
      // 100% read-only.
      db.sql = dbSql
      dbAvailable = true
    } catch {
      dbAvailable = false
      db = null
    }
  }
  try {
    const { default: Database } = await import('better-sqlite3')
    const sqlite = new Database('./data/allyssea.sqlite', { readonly: true })
    sqliteGroups = sqlite.prepare('SELECT jid, name FROM community_groups').all()
    sqlite.close()
  } catch {
    sqliteGroups = null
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

function needSqlite(t) {
  if (!sqliteGroups) t.skip('SQLite gatekeeper tidak tersedia — kasus dilewati')
}

test('S8 list_directory kind=groups: hanya grup publik, tanpa nama grup staff', (t) => {
  needSqlite(t)
  assert.ok(sqliteGroups.length >= 50, `daftar resmi harus berisi puluhan grup, dapat ${sqliteGroups.length}`)
  const pub = listPublicGroupNames(sqliteGroups)
  assert.ok(pub.length > 0 && pub.length < sqliteGroups.length, 'daftar publik harus lebih sedikit dari daftar mentah')
  assert.ok(!pub.includes(GAIA_NAME), 'daftar publik tidak boleh berisi Gaia Room')
  assert.ok(!pub.includes(OPS_NAME), 'daftar publik tidak boleh berisi Mech-Ta Room')
  assert.ok(!pub.includes('Pillars Of Allyssea'), 'daftar publik tidak boleh berisi Pillars Of Allyssea')
  assert.ok(!pub.includes('Suggestion & Report Box'), 'daftar publik tidak boleh berisi Suggestion & Report Box')
  assert.ok(!pub.includes('Testing Bot jir'), 'daftar publik tidak boleh berisi Testing Bot jir')
  assert.ok(!pub.includes('The Horizon - OOC Room'), 'daftar publik tidak boleh berisi The Horizon - OOC Room')
  assert.ok(pub.includes(GUIDE_NAME), 'daftar publik harus berisi Guide')
  assert.ok(pub.includes('🗣️🔥| Forsaken Land - OOC Talk'), 'daftar publik harus berisi OOC Talk')
  // Enam grup staff di daftar mentah terverifikasi live (3 pillar + 3 ops).
  assert.equal(sqliteGroups.length - pub.length, 6, 'tepat 6 nama staff yang disaring')
})

test('S8b filter grup publik pada daftar contoh (tanpa SQLite)', () => {
  const pub = listPublicGroupNames(RAW_GROUPS)
  assert.deepEqual([...pub].sort(), [GUIDE_NAME, '🗣️🔥| Forsaken Land - OOC Talk'].sort())
})

// Jumlah member Guide adalah data live yang tumbuh (162 saat Fase 2, 163
// sejak 2026-12-04, terus berubah) — angka beku membuat tes ini gagal
// permanen di lingkungan deploy. Yang diuji: konsistensi internal
// total vs returned + bentuk entri, bukan snapshot jumlah.
test('S9 list_directory kind=members Guide: total konsisten, tanpa JID mentah', async (t) => {
  needDb(t)
  const { total, members } = await db.listDirectoryMembers(GUIDE_JID, 1000)
  assert.ok(total > 50, 'Guide harus punya banyak member saat uji')
  assert.equal(members.length, total, 'limit besar harus mengembalikan semua member')
  assert.ok(!JSON.stringify(members).includes('@'), 'output member tidak boleh berisi JID mentah')
  for (const m of members) {
    assert.deepEqual(Object.keys(m).sort(), ['displayName', 'lastSeen'], 'entri member hanya displayName + lastSeen')
    assert.equal(typeof m.displayName, 'string')
    assert.ok(m.displayName.length > 0, 'displayName tidak boleh kosong')
    assert.ok(m.lastSeen === null || /^\d{4}-\d{2}-\d{2}T/.test(m.lastSeen), 'lastSeen ISO atau null')
  }
})

test('S9b kind=members limit default 50: total konsisten, partial true', async (t) => {
  needDb(t)
  const { total, members } = await db.listDirectoryMembers(GUIDE_JID)
  assert.ok(total > 50, 'total harus melebihi limit default agar partial')
  assert.equal(members.length, 50, 'limit default 50')
  assert.ok(members.length < total, 'partial: returned < total')
})

test('S10 D3 kind=members grup staff Gaia Room dari luar: ditolak seperti D1/D2', () => {
  const fromOutside = resolveArchiveGroup(RAW_GROUPS, 'Gaia Room', '120363421406209536@g.us')
  assert.ok(fromOutside.staffGroup, 'Gaia Room dari luar harus ditandai staffGroup')
  assert.equal(fromOutside.staffGroup.tier, 'pillar')
  assert.equal(fromOutside.isOwnGroup, false)
  const fromInside = resolveArchiveGroup(RAW_GROUPS, 'Gaia Room', GAIA_JID)
  assert.equal(fromInside.staffGroup, undefined, 'dari dalam grup itu sendiri diizinkan (own_group)')
  assert.equal(fromInside.isOwnGroup, true)
})

test('S11 D3 kind=members grup tidak dikenal: groupNotFound + daftar grup publik', () => {
  const res = resolveArchiveGroup(RAW_GROUPS, 'Grup Yang Tidak Ada', '120363421406209536@g.us')
  assert.equal(res.groupNotFound, 'Grup Yang Tidak Ada')
  assert.ok(res.availablePublicGroups.includes(GUIDE_NAME))
  assert.ok(!res.availablePublicGroups.includes(GAIA_NAME))
})
