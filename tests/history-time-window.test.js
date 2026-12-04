// Bacaan riwayat berbasis WAKTU (feat/history-time-window, 2026-12-04):
// getMessagesSince memfilter BERDASARKAN TIMESTAMP server-side, default
// jendela 1 jam, maks 24 jam, katup 500 entri + amplop bukti (scanned /
// partial / from-to); who_mentioned memindai 24 jam penuh (bukan 400
// pesan terakhir saja).
//
// Dijalankan: `npm test` (atau: node --test tests/history-time-window.test.js)
// Semua kasus murni — tanpa DB, tanpa Redis, tanpa model. JID di file ini
// SINTETIS (prefix 6280000000 + 4 digit akhir) — JANGAN ganti dengan nomor asli.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ChatHistoryService,
  clampHistoryWindowHours,
  HISTORY_DEFAULT_WINDOW_HOURS,
  HISTORY_MAX_WINDOW_HOURS,
  HISTORY_TOOL_MAX_ENTRIES,
} from '../dist/services/chat-history-service.js'
import {
  MENTION_BUFFER_LIMIT,
  scanBufferForMentions,
  redactMentionTokensForModel,
} from '../dist/services/allyssea-agent-service.js'

// Nomor sintetis.
const GROUP_JID = '120363000000000001@g.us'
const SENDER_JID = '6280000000001@s.whatsapp.net'
const TARGET_JID = '6280000002392@s.whatsapp.net' // target mention (digit 2392)

// 20:00 WIB 4 Des 2026 = 13:00 UTC.
const T0 = Date.UTC(2026, 11, 4, 13, 0, 0)
const HOUR_MS = 60 * 60 * 1000

const record = (ch, groupJid, id, minutesAfter, text) =>
  ch.recordMessage({
    id,
    remoteJid: groupJid,
    senderJid: SENDER_JID,
    pushName: 'Member',
    text,
    timestamp: T0 + minutesAfter * 60_000,
    fromMe: false,
  })

test('jendela 1 jam: hanya pesan dalam 1 jam terakhir yang kembali', async () => {
  const ch = new ChatHistoryService()
  await record(ch, GROUP_JID, 'MSG-OLD25', -25 * 60, '25 jam lalu')
  await record(ch, GROUP_JID, 'MSG-OLD23', -23 * 60, '23 jam lalu')
  await record(ch, GROUP_JID, 'MSG-30M', -30, '30 menit lalu')
  await record(ch, GROUP_JID, 'MSG-5M', -5, '5 menit lalu')
  const win = await ch.getMessagesSince(GROUP_JID, T0 - HOUR_MS, { nowMs: T0 })
  assert.equal(win.entries.length, 2)
  assert.deepEqual(win.entries.map((e) => e.messageId), ['MSG-30M', 'MSG-5M'])
  assert.equal(win.scanned, 4)
  assert.equal(win.partial, false)
  assert.equal(win.windowFromMs, T0 - HOUR_MS)
  assert.equal(win.windowToMs, T0)
  assert.equal(win.bufferFromMs, T0 - 25 * 60 * 60_000)
  assert.equal(win.bufferToMs, T0 - 5 * 60_000)
})

test('jendela 24 jam: pesan 25 jam lalu tidak kembali, 23 jam lalu kembali', async () => {
  const ch = new ChatHistoryService()
  await record(ch, GROUP_JID, 'MSG-OLD25', -25 * 60, '25 jam lalu')
  await record(ch, GROUP_JID, 'MSG-OLD23', -23 * 60, '23 jam lalu')
  await record(ch, GROUP_JID, 'MSG-5M', -5, '5 menit lalu')
  const win = await ch.getMessagesSince(GROUP_JID, T0 - 24 * HOUR_MS, { nowMs: T0 })
  assert.deepEqual(win.entries.map((e) => e.messageId), ['MSG-OLD23', 'MSG-5M'])
  assert.equal(win.partial, false)
})

test('jendela kosong: hasil kosong + cakupan jujur, bukan karangan', async () => {
  const ch = new ChatHistoryService()
  await record(ch, GROUP_JID, 'MSG-OLD25', -25 * 60, '25 jam lalu')
  const win = await ch.getMessagesSince(GROUP_JID, T0 - HOUR_MS, { nowMs: T0 })
  assert.equal(win.entries.length, 0)
  assert.equal(win.scanned, 1)
  assert.equal(win.partial, false)
  assert.equal(win.windowFromMs, T0 - HOUR_MS)
  assert.equal(win.windowToMs, T0)
  // Grup tanpa pesan sama sekali: scanned 0, buffer null.
  const empty = await ch.getMessagesSince('120363000000000002@g.us', T0 - HOUR_MS, { nowMs: T0 })
  assert.equal(empty.entries.length, 0)
  assert.equal(empty.scanned, 0)
  assert.equal(empty.bufferFromMs, null)
  assert.equal(empty.bufferToMs, null)
  assert.equal(empty.partial, false)
})

test('katup 500: jendela berisi 600 pesan -> 500 terbaru + partial true', async () => {
  const ch = new ChatHistoryService()
  for (let i = 1; i <= 600; i++) {
    await record(ch, GROUP_JID, `MSG-${i}`, -59 + (i - 1) * 0.1, `pesan ke-${i}`)
  }
  const win = await ch.getMessagesSince(GROUP_JID, T0 - HOUR_MS, { nowMs: T0 })
  assert.equal(win.entries.length, HISTORY_TOOL_MAX_ENTRIES)
  assert.equal(win.entries[0].messageId, 'MSG-101')
  assert.equal(win.entries[499].messageId, 'MSG-600')
  assert.equal(win.scanned, 500)
  assert.equal(win.partial, true)
})

test('partial false bila seluruh jendela terpindai (ekor tidak mencapai cap)', async () => {
  const ch = new ChatHistoryService()
  for (let i = 1; i <= 10; i++) await record(ch, GROUP_JID, `MSG-IN-${i}`, -50 + i, `dalam ${i}`)
  for (let i = 1; i <= 5; i++) await record(ch, GROUP_JID, `MSG-OUT-${i}`, -25 * 60 + i, `luar ${i}`)
  const win = await ch.getMessagesSince(GROUP_JID, T0 - HOUR_MS, { nowMs: T0 })
  assert.equal(win.entries.length, 10)
  assert.equal(win.scanned, 15)
  assert.equal(win.partial, false)
})

test('batas 24 jam ditegakkan: clamp 0/48/NaN -> 1/24/1', () => {
  assert.equal(HISTORY_DEFAULT_WINDOW_HOURS, 1)
  assert.equal(HISTORY_MAX_WINDOW_HOURS, 24)
  assert.equal(HISTORY_TOOL_MAX_ENTRIES, 500)
  assert.equal(clampHistoryWindowHours(0), 1)
  assert.equal(clampHistoryWindowHours(0.5), 1)
  assert.equal(clampHistoryWindowHours(1), 1)
  assert.equal(clampHistoryWindowHours(24), 24)
  assert.equal(clampHistoryWindowHours(48), 24)
  assert.equal(clampHistoryWindowHours(Number.NaN), 1)
  assert.equal(clampHistoryWindowHours(Number.POSITIVE_INFINITY), 1)
})

test('who_mentioned menjangkau 24 jam: mention 23 jam lalu ketemu di pindai 5000, hilang di cap lama 400', async () => {
  assert.equal(MENTION_BUFFER_LIMIT, 5000)
  const ch = new ChatHistoryService()
  // 5.000 pesan merata selama 24 jam; mention target di pesan ke-150
  // (~23 jam lalu) — di luar jangkauan 400 pesan terakhir.
  const total = 5000
  const stepMs = (24 * HOUR_MS) / total
  for (let i = 0; i < total; i++) {
    const ts = T0 - 24 * HOUR_MS + i * stepMs
    const text = i === 150 ? `halo @${TARGET_JID.split('@')[0]} apa kabar` : `pesan biasa ke-${i}`
    await ch.recordMessage({
      id: `MSG-${i}`,
      remoteJid: GROUP_JID,
      senderJid: SENDER_JID,
      pushName: 'Member',
      text,
      timestamp: ts,
      fromMe: false,
    })
  }
  // Pindai baru (24 jam, scan 5000): mention ketemu.
  const win = await ch.getMessagesSince(GROUP_JID, T0 - 24 * HOUR_MS, {
    maxReturn: MENTION_BUFFER_LIMIT,
    scanLimit: MENTION_BUFFER_LIMIT,
    nowMs: T0,
  })
  assert.equal(win.scanned, 5000)
  // Pindai tepat menyentuh cap 5000 DI tepi jendela (entri terawal yang
  // dipindai persis di awal jendela) -> tidak bisa dibuktikan tidak ada
  // entri lebih tua di jendela, jadi partial: true adalah jawaban jujur.
  assert.equal(win.partial, true)
  const scan = scanBufferForMentions(win.entries, new Set(['6280000002392']), (e) => e.pushName)
  assert.equal(scan.totalMatches, 1)
  assert.equal(scan.scanned, 5000)
  const redacted = redactMentionTokensForModel(scan.matches[0].text, new Set(['6280000002392']), 'Vallen')
  assert.match(redacted, /@Vallen/)
  assert.doesNotMatch(redacted, /@s\.whatsapp\.net|@lid|@g\.us/)
  assert.doesNotMatch(redacted, /\d{5,}/, 'digit nomor bocor ke hasil model-facing')
  // Cap lama (400 pesan terakhir): mention 23 jam lalu TIDAK terpindai.
  const oldWin = await ch.getMessagesSince(GROUP_JID, T0 - 24 * HOUR_MS, {
    maxReturn: 400,
    scanLimit: 400,
    nowMs: T0,
  })
  const oldScan = scanBufferForMentions(oldWin.entries, new Set(['6280000002392']), (e) => e.pushName)
  assert.equal(oldScan.totalMatches, 0)
})

test('getRecentMessages tidak berubah: tetap hitungan pesan, konteks 50 aman', async () => {
  const ch = new ChatHistoryService()
  for (let i = 1; i <= 5; i++) await record(ch, GROUP_JID, `MSG-${i}`, -10 + i, `pesan ${i}`)
  const recent = await ch.getRecentMessages(GROUP_JID, 3)
  assert.deepEqual(recent.map((e) => e.messageId), ['MSG-3', 'MSG-4', 'MSG-5'])
})
