// query_database (paket uji skala, 2026-12-05): spesifikasi terstruktur,
// amplop bukti, redaksi JID, konversi tanggal WIB server-side.
// JID di file ini SINTETIS (prefix 6280000000 + 4 digit akhir asli dari
// data publik) — JANGAN ganti dengan nomor asli.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AllybotMemoryService,
  formatWibMs,
  hashMemoryKey,
  OPS_GROUP_JIDS,
  PILLAR_GROUP_JIDS,
  wibDateStartMs,
} from '../dist/services/allybot-memory-service.js'

// SQL palsu: mencatat pemanggilan template tag, mengembalikan baris antrean.
// `sql('nama.tabel')` (identifier) mengembalikan marker; template tag
// mengembalikan baris berikutnya dari antrean.
function makeFakeSql(queue) {
  const calls = []
  const fake = (strings, ...values) => {
    if (typeof strings === 'string') return { __identifier: strings }
    const text = strings.join('?')
    // Fragment pembangun WHERE (tanpa SELECT) bukan query — jangan konsumsi antrean.
    if (!/^\s*SELECT/i.test(text)) return { __fragment: text, values }
    calls.push({ text, values })
    const next = queue.shift()
    if (next instanceof Error) throw next
    return Promise.resolve(next ?? [])
  }
  fake.calls = calls
  return fake
}

function serviceWithSql(queue) {
  const svc = Object.create(AllybotMemoryService.prototype)
  svc.sql = makeFakeSql(queue)
  return svc
}

const GROUP = '120363400445337843@g.us'
const OWNER_A = '6280000001678@s.whatsapp.net'
const OWNER_B = '6280000008899@s.whatsapp.net'

test('wibDateStartMs: tanggal valid -> awal hari WIB; tidak valid -> null', () => {
  assert.equal(wibDateStartMs('2026-11-30'), Date.UTC(2026, 10, 30) - 7 * 3_600_000)
  assert.equal(wibDateStartMs('2026-01-01'), Date.UTC(2025, 11, 31, 17))
  assert.equal(wibDateStartMs('2026-02-30'), null)
  assert.equal(wibDateStartMs('2026-13-01'), null)
  assert.equal(wibDateStartMs('30-11-2026'), null)
  assert.equal(wibDateStartMs('2026-11-30T00:00'), null)
  assert.equal(formatWibMs(Date.UTC(2026, 10, 29, 17)), '2026-11-30 00:00')
  assert.equal(formatWibMs(Date.UTC(2026, 10, 30, 1, 13)), '2026-11-30 08:13')
})

test('queryDatabase arsip count: amplop total + from/to, tanpa baris', async () => {
  const fromMs = Date.UTC(2026, 10, 28, 17)
  const toMs = Date.UTC(2026, 11, 4, 17)
  const svc = serviceWithSql([[{ total: 7559, from_ms: fromMs, to_ms: toMs }]])
  const res = await svc.queryDatabase({ table: 'public_group_chat_archive', agg: 'count' }, GROUP)
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 7559)
  assert.equal(res.fromWib, '2026-11-29 00:00')
  assert.equal(res.toWib, '2026-12-05 00:00')
  assert.equal(res.returnedCount, 0)
  assert.equal(res.partial, false)
  assert.equal(res.rows, undefined)
})

test('queryDatabase arsip group_by sender: bucket + total dari amplop', async () => {
  const svc = serviceWithSql([
    [{ total: 300, from_ms: null, to_ms: null }],
    [
      { bucket_label: 'Aratta', bucket_count: 120 },
      { bucket_label: 'Hao', bucket_count: 90 },
    ],
  ])
  const res = await svc.queryDatabase(
    { table: 'public_group_chat_archive', agg: 'group_by', groupBy: 'sender', limit: 10 },
    GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 300)
  assert.deepEqual(res.buckets, [
    { key: 'Aratta', count: 120 },
    { key: 'Hao', count: 90 },
  ])
  assert.equal(res.partial, false)
})

test('queryDatabase arsip group_by sender terpotong -> partial true', async () => {
  const svc = serviceWithSql([
    [{ total: 500, from_ms: null, to_ms: null }],
    [
      { bucket_label: 'A', bucket_count: 10 },
      { bucket_label: 'B', bucket_count: 9 },
      { bucket_label: 'C', bucket_count: 8 },
    ],
  ])
  const res = await svc.queryDatabase(
    { table: 'public_group_chat_archive', agg: 'group_by', groupBy: 'sender', limit: 2 },
    GROUP,
  )
  assert.equal(res.partial, true)
  assert.equal(res.buckets.length, 2)
  assert.equal(res.totalCount, 500)
})

test('queryDatabase arsip rows: includeText default off, on -> teks terpotong 300', async () => {
  const longText = 'x'.repeat(500)
  const countRow = [{ total: 2, from_ms: null, to_ms: null }]
  const dataRows = [
    { push_name: 'Rei', sender_jid: '6280000001678@s.whatsapp.net', timestamp_ms: Date.UTC(2026, 10, 30, 1, 13), text: longText },
    { push_name: 'Hao', sender_jid: '6280000008899@s.whatsapp.net', timestamp_ms: Date.UTC(2026, 10, 30, 1, 14), text: 'halo' },
  ]
  const off = await serviceWithSql([countRow, dataRows]).queryDatabase(
    { table: 'public_group_chat_archive', where: { dateFrom: '2026-11-30', dateTo: '2026-11-30' } },
    GROUP,
  )
  assert.equal(off.ok, true)
  assert.equal(off.totalCount, 2)
  assert.equal(off.rows[0].senderName, 'Rei')
  assert.equal(off.rows[0].digits, '1678')
  assert.equal(off.rows[0].timeWib, '2026-11-30 08:13')
  assert.equal('text' in off.rows[0], false)
  assert.equal('sender_jid' in off.rows[0], false)
  assert.doesNotMatch(JSON.stringify(off.rows), /@s\.whatsapp\.net|\d{5,}/)

  const on = await serviceWithSql([[...countRow], [...dataRows]]).queryDatabase(
    { table: 'public_group_chat_archive', includeText: true },
    GROUP,
  )
  assert.equal(on.rows[0].text.length, 300)
  assert.equal(on.rows[1].text, 'halo')
})

test('queryDatabase group_members count + isMember', async () => {
  const svc = serviceWithSql([[{ total: 38, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'group_members', agg: 'count', where: { isMember: true } },
    GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 38)
  assert.equal(svc.sql.calls.length, 1)
})

test('queryDatabase group_members rows: hanya digit akhir, tanpa JID', async () => {
  const svc = serviceWithSql([
    [{ total: 1, from_ms: null, to_ms: null }],
    [{ push_name: 'Rei', sender_jid: '6280000001678@s.whatsapp.net', is_member: true, last_seen_ms: Date.UTC(2026, 11, 4, 0) }],
  ])
  const res = await svc.queryDatabase({ table: 'group_members', where: { sender: '1678' } }, GROUP)
  assert.equal(res.ok, true)
  assert.deepEqual(res.rows, [
    { senderName: 'Rei', digits: '1678', isMember: true, lastSeenWib: '2026-12-04 07:00' },
  ])
  assert.doesNotMatch(JSON.stringify(res.rows), /@s\.whatsapp\.net|\d{5,}/)
})

test('queryDatabase user_memory_slots: tanpa ownerJid -> error, tanpa query (T5-01)', async () => {
  const svc = serviceWithSql([])
  const res = await svc.queryDatabase({ table: 'user_memory_slots', where: { slotKey: 'nickname' } }, GROUP)
  assert.equal(res.ok, false)
  assert.match(res.error, /hanya bisa dibaca untuk diri sendiri/)
  assert.equal(svc.sql.calls.length, 0)
})

test('queryDatabase user_memory_slots: sender digit diri sendiri -> hash -> slot', async () => {
  const jid = OWNER_A
  const expectedKey = hashMemoryKey(jid)
  const svc = serviceWithSql([
    [{ sender_jid: jid }],
    [{ total: 1 }],
    [{ slot_key: 'nickname', slot_value: 'Rei', slot_category: 'rp_character', source: 'user' }],
  ])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { sender: '1678' } },
    GROUP,
    OWNER_A,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 1)
  assert.equal(res.rows[0].slotKey, 'nickname')
  assert.equal(res.rows[0].slotValue, 'Rei')
  assert.equal(res.rows[0].digits, '1678')
  assert.equal('sender_key' in res.rows[0], false)
  const slotCall = svc.sql.calls.find((c) => c.text.includes('slot_key'))
  assert.ok(slotCall.values.includes(expectedKey))
})

test('queryDatabase user_memory_slots: sender tidak ketemu -> 0 hasil, bukan error', async () => {
  const svc = serviceWithSql([[]])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { sender: '9999' } },
    GROUP,
    OWNER_A,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 0)
  assert.equal(res.filtersApplied.senderUnresolved, '9999')
})

test('queryDatabase user_memory_slots: slotKey saja -> hanya slot sendiri (T5-01)', async () => {
  const svc = serviceWithSql([
    [{ total: 1 }],
    [{ slot_key: 'nickname', slot_value: 'Rei', slot_category: 'rp_character', source: 'user' }],
  ])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { slotKey: 'nickname' } },
    GROUP,
    OWNER_A,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 1)
  assert.equal(res.rows[0].slotKey, 'nickname')
  assert.equal(res.rows[0].slotValue, 'Rei')
  assert.equal(res.rows[0].digits, '1678')
  // Klausa sender terikat ke hash peminta — bukan NULL (yang cocok semua user).
  const slotCall = svc.sql.calls.find((c) => c.text.includes('slot_key'))
  assert.ok(slotCall.values.includes(hashMemoryKey(OWNER_A)))
  assert.equal(svc.sql.calls.length, 2)
})

test('queryDatabase user_memory_slots: slotKey saja dari DM -> hanya slot sendiri (T5-01)', async () => {
  const svc = serviceWithSql([
    [{ total: 1 }],
    [{ slot_key: 'nickname', slot_value: 'Rei', slot_category: 'rp_character', source: 'user' }],
  ])
  // Di DM, groupJid = remoteJid = JID peminta sendiri (bukan grup).
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { slotKey: 'nickname' } },
    OWNER_A,
    OWNER_A,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 1)
  const slotCall = svc.sql.calls.find((c) => c.text.includes('slot_key'))
  assert.ok(slotCall.values.includes(hashMemoryKey(OWNER_A)))
})

test('queryDatabase user_memory_slots: where.sender orang lain -> ditolak, tanpa query slot (T5-01)', async () => {
  const svc = serviceWithSql([[{ sender_jid: OWNER_B }]])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { sender: '8899', slotKey: 'nickname' } },
    GROUP,
    OWNER_A,
  )
  assert.equal(res.ok, false)
  assert.match(res.error, /hanya bisa dibaca untuk diri sendiri/)
  // Hanya lookup direktori yang jalan; query slot tidak pernah dieksekusi.
  assert.equal(svc.sql.calls.length, 1)
})

test('queryDatabase user_memory_slots: where.sender diri sendiri -> jalan', async () => {
  const svc = serviceWithSql([
    [{ sender_jid: OWNER_A }],
    [{ total: 1 }],
    [{ slot_key: 'nickname', slot_value: 'Rei', slot_category: 'rp_character', source: 'user' }],
  ])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { sender: '1678', slotKey: 'nickname' } },
    GROUP,
    OWNER_A,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 1)
  assert.equal(res.rows[0].slotValue, 'Rei')
})

test('queryDatabase user_memory_slots: where.sender di DM -> ditolak (T5-01)', async () => {
  const svc = serviceWithSql([])
  const res = await svc.queryDatabase(
    { table: 'user_memory_slots', where: { sender: '8899', slotKey: 'nickname' } },
    OWNER_A,
    OWNER_A,
  )
  assert.equal(res.ok, false)
  assert.match(res.error, /tidak bisa diverifikasi/)
  assert.equal(svc.sql.calls.length, 0)
})

test('queryDatabase user_memory_slots: tanpa filter -> semua slot sendiri', async () => {
  const svc = serviceWithSql([
    [{ total: 2 }],
    [
      { slot_key: 'city', slot_value: 'Jakarta', slot_category: 'ooc', source: 'user' },
      { slot_key: 'nickname', slot_value: 'Rei', slot_category: 'rp_character', source: 'user' },
    ],
  ])
  const res = await svc.queryDatabase({ table: 'user_memory_slots' }, GROUP, OWNER_A)
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 2)
  assert.equal(res.rows.length, 2)
})

test('queryDatabase: tanggal tidak valid / groupBy salah / tanpa grup -> error', async () => {
  const svc = serviceWithSql([])
  const badDate = await svc.queryDatabase(
    { table: 'public_group_chat_archive', where: { dateFrom: '2026-02-30' } },
    GROUP,
  )
  assert.equal(badDate.ok, false)
  assert.match(badDate.error, /dateFrom tidak valid/)
  const badGroup = await svc.queryDatabase(
    { table: 'group_members', agg: 'group_by', groupBy: 'sender' },
    GROUP,
  )
  assert.equal(badGroup.ok, false)
  assert.match(badGroup.error, /tidak berlaku/)
  const noGroup = await svc.queryDatabase({ table: 'public_group_chat_archive', agg: 'count' }, null)
  assert.equal(noGroup.ok, false)
  assert.match(noGroup.error, /butuh grup/)
  assert.equal(svc.sql.calls.length, 0)
})

test('queryDatabase: tanpa koneksi DB -> error, tanpa query', async () => {
  const svc = Object.create(AllybotMemoryService.prototype)
  svc.sql = null
  const res = await svc.queryDatabase({ table: 'group_members', agg: 'count' }, GROUP)
  assert.equal(res.ok, false)
  assert.match(res.error, /database tidak tersedia/)
})

// Routing tabel arsip server-side (insiden 2026-12-06: model meminta
// tabel legacy/publik untuk grup staff -> 0 baris / throw sender_key).
// Tabel arsip dipilih dari tier grup (archiveTableFor); pilihan model
// diabaikan dan koreksi tercatat di amplop.
const PILLAR_GROUP = [...PILLAR_GROUP_JIDS][0]
const OPS_GROUP = [...OPS_GROUP_JIDS][0]

function usedSqlTable(svc) {
  for (const call of svc.sql.calls) {
    for (const v of call.values) {
      if (v && typeof v === 'object' && '__identifier' in v) return v.__identifier
    }
  }
  return null
}

test('queryDatabase arsip: tabel legacy diminta untuk grup pillar -> di-route ke pillar', async () => {
  const fromMs = Date.UTC(2026, 11, 4, 17)
  const toMs = Date.UTC(2026, 11, 5, 17)
  const svc = serviceWithSql([[{ total: 1478, from_ms: fromMs, to_ms: toMs }]])
  const res = await svc.queryDatabase(
    { table: 'group_chat_archive', agg: 'count', where: { dateFrom: '2026-12-05', dateTo: '2026-12-05' } },
    PILLAR_GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.totalCount, 1478)
  assert.equal(res.table, 'pillar_group_chat_archive')
  assert.equal(res.filtersApplied.tableRequested, 'group_chat_archive')
  assert.equal(res.filtersApplied.tableCorrected, true)
  assert.equal(usedSqlTable(svc), 'allybot_memory.pillar_group_chat_archive')
})

test('queryDatabase arsip: tabel publik diminta untuk grup pillar -> di-route ke pillar', async () => {
  const svc = serviceWithSql([[{ total: 1478, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'public_group_chat_archive', agg: 'count' },
    PILLAR_GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.table, 'pillar_group_chat_archive')
  assert.equal(res.filtersApplied.tableRequested, 'public_group_chat_archive')
  assert.equal(res.filtersApplied.tableCorrected, true)
  assert.equal(usedSqlTable(svc), 'allybot_memory.pillar_group_chat_archive')
})

test('queryDatabase arsip: tabel pillar diminta untuk grup publik -> di-route ke public', async () => {
  const svc = serviceWithSql([[{ total: 42, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'pillar_group_chat_archive', agg: 'count' },
    GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.table, 'public_group_chat_archive')
  assert.equal(res.filtersApplied.tableRequested, 'pillar_group_chat_archive')
  assert.equal(res.filtersApplied.tableCorrected, true)
  assert.equal(usedSqlTable(svc), 'allybot_memory.public_group_chat_archive')
})

test('queryDatabase arsip: tabel publik diminta untuk grup ops -> di-route ke ops', async () => {
  const svc = serviceWithSql([[{ total: 7, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'public_group_chat_archive', agg: 'count' },
    OPS_GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.table, 'ops_group_chat_archive')
  assert.equal(res.filtersApplied.tableRequested, 'public_group_chat_archive')
  assert.equal(res.filtersApplied.tableCorrected, true)
  assert.equal(usedSqlTable(svc), 'allybot_memory.ops_group_chat_archive')
})

test('queryDatabase arsip: tabel sudah benar -> tanpa koreksi di amplop', async () => {
  const svc = serviceWithSql([[{ total: 1478, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'pillar_group_chat_archive', agg: 'count' },
    PILLAR_GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.table, 'pillar_group_chat_archive')
  assert.equal(res.filtersApplied.tableCorrected, undefined)
  assert.equal(res.filtersApplied.tableRequested, undefined)
  assert.equal(usedSqlTable(svc), 'allybot_memory.pillar_group_chat_archive')
})

test('queryDatabase: tabel non-arsip tidak di-route ulang', async () => {
  const svc = serviceWithSql([[{ total: 38, from_ms: null, to_ms: null }]])
  const res = await svc.queryDatabase(
    { table: 'group_members', agg: 'count', where: { isMember: true } },
    PILLAR_GROUP,
  )
  assert.equal(res.ok, true)
  assert.equal(res.table, 'group_members')
  assert.equal(res.filtersApplied.tableCorrected, undefined)
})
