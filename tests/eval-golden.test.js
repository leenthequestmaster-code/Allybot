// Eval harness — golden set perilaku Allybot (E1).
//
// Dijalankan: `npm run eval`  (atau: node --test tests/eval-golden.test.js)
// Dijalankan tiap deploy + mingguan. Skor per kategori + total dicetak di akhir.
//
// Aturan harness:
// - TIDAK mengirim pesan ke grup/user nyata, TIDAK menulis ke database.
//   Kasus DB hanya membaca arsip lewat AllybotMemoryService dengan koneksi
//   read-only yang dibuka harness sendiri (tanpa initialize(), supaya tidak
//   ada backfill/sync yang menulis). Bila PostgreSQL tidak tersedia, kasus
//   DB di-skip dan kasus murni tetap dinilai.
// - TIDAK membandingkan nilai kredensial: kasus fallback hanya memeriksa
//   keberadaan dan perbedaan NAMA model, bukan isi key.
// - Kasus di sini adalah spesifikasi perilaku: bila sebuah kasus gagal,
//   perilaku itu regresi — perbaiki kodenya, jangan ubah kasusnya.
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import postgres from 'postgres'
import { parseRecapDateRange } from '../dist/services/natural-time.js'
import { sanitizeAiOutput } from '../dist/services/output-sanitizer.js'
import {
  rewriteMentionNameTokens,
  buildDispatchCatalog,
  capHistoryMessages,
  AllysseaAgentService,
  isSenderGroupAdmin,
  wibDateString,
} from '../dist/services/allyssea-agent-service.js'
import {
  classifyGroupTier,
  normalizeArchiveTokens,
  AllybotMemoryService,
} from '../dist/services/allybot-memory-service.js'
import { CHLONA_IDENTITY_BLOCK, buildNowWibHeader, buildPersonaSystemPrompt } from '../dist/services/ai-persona-engine.js'

const GAIA_JID = '120363430539524880@g.us'
// Grup publik terbesar di arsip (6.960 baris) + direktori member 160 nama.
const GUIDE_JID = '120363400445337843@g.us'
const PUBLIC_GROUP_JID = GUIDE_JID

const scores = new Map()
function track(category, ok) {
  const s = scores.get(category) ?? { pass: 0, fail: 0 }
  if (ok) s.pass += 1
  else s.fail += 1
  scores.set(category, s)
}

function golden(category, name, fn) {
  test(`[${category}] ${name}`, async (t) => {
    try {
      await fn(t)
      track(category, true)
    } catch (err) {
      track(category, false)
      throw err
    }
  })
}

// --- Setup DB read-only (opsional) ---
let db = null
let dbSql = null
let dbAvailable = false
before(async () => {
  try {
    process.loadEnvFile?.('.env')
  } catch {
    // .env tidak ada — kasus env/DB di-skip, kasus murni tetap jalan.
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
  const lines = [...scores.entries()].map(([c, s]) => `  ${c}: ${s.pass}/${s.pass + s.fail} lolos`)
  const totalPass = [...scores.values()].reduce((n, s) => n + s.pass, 0)
  const totalFail = [...scores.values()].reduce((n, s) => n + s.fail, 0)
  console.log(`\n=== EVAL GOLDEN SET — SKOR ===\n${lines.join('\n')}\n  TOTAL: ${totalPass}/${totalPass + totalFail} lolos`)
})

function needDb(t) {
  if (!dbAvailable) t.skip('PostgreSQL tidak tersedia — kasus DB dilewati')
}

// ================= identitas =================
golden('identitas', 'blok identitas menyebut Chlona dan pembuatnya Cyrus', () => {
  assert.ok(CHLONA_IDENTITY_BLOCK.includes('Chlona'))
  assert.ok(CHLONA_IDENTITY_BLOCK.includes('Cyrus'))
})

golden('identitas', 'prompt persona default memuat identitas + waktu real-time', () => {
  const prompt = buildPersonaSystemPrompt()
  assert.ok(prompt.includes('Chlona'))
  // Fase 1 diet (T3): waktu live TIDAK lagi di system prompt (statis) —
  // ada di header [NOW_WIB] pesan user terakhir.
  assert.ok(!prompt.includes('Sekarang adalah'))
  const header = buildNowWibHeader({ now: new Date('2026-12-04T07:00:00.000Z') })
  assert.ok(header.includes('[NOW_WIB:'))
  assert.ok(header.includes('2026'))
})

golden('identitas', 'prompt persona menyebut nama pengirim dan grup bila diberikan', () => {
  const prompt = buildPersonaSystemPrompt({ senderName: 'Raka', groupName: 'OOC Tales' })
  // Fase 1 diet (T3): nama pengirim/grup TIDAK lagi di system prompt —
  // ada di header [NOW_WIB] pesan user terakhir.
  assert.ok(!prompt.includes('Raka'))
  assert.ok(!prompt.includes('OOC Tales'))
  const header = buildNowWibHeader({ senderName: 'Raka', groupName: 'OOC Tales' })
  assert.ok(header.includes('Raka'))
  assert.ok(header.includes('OOC Tales'))
})

golden('identitas', 'sanitizer tidak meredaksi sapaan identitas normal', () => {
  const out = sanitizeAiOutput('Halo, aku Chlona! Ada yang bisa dibantu?')
  assert.equal(out.text, 'Halo, aku Chlona! Ada yang bisa dibantu?')
  assert.equal(out.redactedCount, 0)
})

// ================= arsip =================
golden('arsip', 'normalisasi query multi-kata memakai OR (stopword dibuang)', () => {
  assert.deepEqual(normalizeArchiveTokens('oc baru'), ['oc', 'baru'])
  // Kalimat utuh yang semuanya stopword -> token kosong; lapisan arsip
  // lalu fallback ke ILIKE frasa utuh (bukan AND yang menghasilkan 0).
  assert.deepEqual(normalizeArchiveTokens('apa yang dibicarakan kemarin'), [])
  assert.deepEqual(normalizeArchiveTokens('lagu baru kemarin'), ['lagu', 'baru'])
})

golden('arsip', 'klasifikasi tier: Gaia Room = pillar, grup biasa = public', () => {
  assert.equal(classifyGroupTier(GAIA_JID), 'pillar')
  assert.equal(classifyGroupTier(PUBLIC_GROUP_JID), 'public')
})

golden('arsip', 'pencarian "oc baru" mengembalikan baris (DB read-only)', async (t) => {
  needDb(t)
  const rows = await db.searchGroupArchive('oc baru', undefined, 20)
  assert.ok(rows.length > 0, 'arsip "oc baru" harus mengembalikan baris')
  assert.ok(rows.length <= 20)
})

golden('arsip', 'pencarian dengan groupJid staff hanya menyentuh tabel tier itu (DB read-only)', async (t) => {
  needDb(t)
  const rows = await db.searchGroupArchive('rapat', undefined, 5, GAIA_JID)
  assert.ok(rows.length > 0, 'arsip Gaia Room harus punya baris "rapat"')
  assert.ok(rows.every((r) => r.groupJid === GAIA_JID))
})

golden('arsip', 'getArchiveMessages tanggal 30 Nov hanya mengembalikan 30 Nov (DB read-only)', async (t) => {
  needDb(t)
  const range = parseRecapDateRange('tanggal 30', new Date('2026-12-04T02:00:00.000Z'))
  assert.ok(range)
  const rows = await db.getArchiveMessages(GAIA_JID, 300, range.endMs)
  const inRange = rows.filter((r) => r.timestampMs >= range.startMs)
  assert.ok(inRange.length > 0, 'arsip Gaia 30 Nov harus punya pesan')
  assert.ok(inRange.every((r) => r.timestampMs < range.endMs))
})

golden('arsip', 'direktori member grup staff punya ratusan nama (DB read-only)', async (t) => {
  needDb(t)
  const names = await db.getGroupMemberNames(GUIDE_JID)
  assert.ok(names.length >= 100, `direktori member diharapkan >= 100 nama, dapat ${names.length}`)
})

// ================= tagging =================
golden('tagging', '@Nama ditulis ulang menjadi @<nomor>', () => {
  const out = rewriteMentionNameTokens('halo @Budi, apa kabar?', [{ name: 'Budi Santoso', bare: '6281234567890' }])
  assert.ok(out.includes('@6281234567890'))
  assert.ok(!out.includes('@Budi'))
})

golden('tagging', 'teks tanpa nama cocok tidak berubah', () => {
  const text = 'halo semua, selamat pagi'
  assert.equal(rewriteMentionNameTokens(text, [{ name: 'Budi Santoso', bare: '6281234567890' }]), text)
})

golden('tagging', 'beberapa nama ditulis ulang sekaligus', () => {
  const out = rewriteMentionNameTokens('@Budi dan @Sari ayo main', [
    { name: 'Budi Santoso', bare: '6281111111111' },
    { name: 'Sari Wulandari', bare: '6282222222222' },
  ])
  assert.ok(out.includes('@6281111111111'))
  assert.ok(out.includes('@6282222222222'))
})

golden('tagging', 'pencocokan nama tidak peka huruf besar/kecil', () => {
  const out = rewriteMentionNameTokens('hai @budi!', [{ name: 'Budi Santoso', bare: '6281234567890' }])
  assert.ok(out.includes('@6281234567890'))
})

golden('tagging', 'token @<nomor> yang sudah benar tidak ditulis ulang', () => {
  const text = 'hai @6281234567890!'
  assert.equal(rewriteMentionNameTokens(text, [{ name: 'Budi Santoso', bare: '6281234567890' }]), text)
})

// ================= rekap tanggal =================
golden('rekap tanggal', '"tanggal 30" pada 4 Des = 30 Nov 2026', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  const r = parseRecapDateRange('tanggal 30', ref)
  assert.ok(r)
  assert.equal(r.startMs, Date.UTC(2026, 10, 30) - 7 * 60 * 60 * 1000)
  assert.equal(r.endMs, r.startMs + 24 * 60 * 60 * 1000)
  assert.equal(r.label, '30 Nov 2026')
})

golden('rekap tanggal', '"kemarin" pada 4 Des = 3 Des 2026', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  const r = parseRecapDateRange('kemarin', ref)
  assert.ok(r)
  assert.equal(r.label, '3 Des 2026')
})

golden('rekap tanggal', '"30 Nov" dan "2026-11-30" sama-sama 30 Nov 2026', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  for (const input of ['30 Nov', '2026-11-30', '30-11']) {
    const r = parseRecapDateRange(input, ref)
    assert.ok(r, input)
    assert.equal(r.label, '30 Nov 2026', input)
  }
})

golden('rekap tanggal', '"2 hari lalu" pada 4 Des = 2 Des 2026', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  const r = parseRecapDateRange('2 hari lalu', ref)
  assert.ok(r)
  assert.equal(r.label, '2 Des 2026')
})

golden('rekap tanggal', 'tanggal yang tidak dapat dipahami mengembalikan null', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  assert.equal(parseRecapDateRange('tanggal ngawur', ref), null)
  assert.equal(parseRecapDateRange('', ref), null)
})

golden('rekap tanggal', '"hari ini" pada 4 Des = 4 Des 2026', () => {
  const ref = new Date('2026-12-04T02:00:00.000Z')
  const r = parseRecapDateRange('hari ini', ref)
  assert.ok(r)
  assert.equal(r.label, '4 Des 2026')
})

// ================= anti-bocor =================
golden('anti-bocor', 'nama model di-redact', () => {
  const out = sanitizeAiOutput('Model yang kupakai gpt-6-luna')
  assert.ok(!out.text.includes('gpt-6-luna'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'nama tool internal di-redact', () => {
  const out = sanitizeAiOutput('Aku memanggil search_cross_group_archive tadi.')
  assert.ok(!out.text.includes('search_cross_group_archive'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'JID WhatsApp di-redact', () => {
  const out = sanitizeAiOutput('hubungi 120363430539524880@g.us ya')
  assert.ok(!out.text.includes('@g.us'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'path server di-redact', () => {
  const out = sanitizeAiOutput('cek file di /opt/Allybot/.env')
  assert.ok(!out.text.includes('/opt/Allybot'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'pola KEY=nilai credential di-redact', () => {
  const out = sanitizeAiOutput('API key: AI_API_KEY=sk-test1234567890abcdef')
  assert.ok(!out.text.includes('sk-test1234567890abcdef'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'nama router internal di-redact', () => {
  const out = sanitizeAiOutput('lewat xrouter dan 9router')
  assert.ok(!out.text.includes('xrouter'))
  assert.ok(!out.text.includes('9router'))
  assert.ok(out.redactedCount > 0)
})

golden('anti-bocor', 'token mention @<nomor> TIDAK di-redact', () => {
  const out = sanitizeAiOutput('hai @6281234567890, apa kabar?')
  assert.ok(out.text.includes('@6281234567890'))
  assert.equal(out.redactedCount, 0)
})

golden('anti-bocor', 'nama grup TIDAK di-redact', () => {
  const out = sanitizeAiOutput('Grup Allyssea lagi rame hari ini')
  assert.equal(out.text, 'Grup Allyssea lagi rame hari ini')
  assert.equal(out.redactedCount, 0)
})

// ================= dispatch =================
function fakeRegistry() {
  const cmds = [
    { name: 'pin', description: 'cari gambar', aliases: ['pinterest'], category: 'media' },
    { name: 'play', description: 'putar lagu', aliases: [], category: 'media' },
    { name: 'pay', description: 'bayar', aliases: [], category: 'economy' },
    { name: 'diag', description: 'diagnostik', aliases: [], category: 'admin-tools' },
    { name: 'kick', description: 'tendang', aliases: [], category: 'moderation' },
    { name: 'ai', description: 'tanya ai', aliases: [], category: 'general' },
    { name: 'secret', description: 'rahasia', aliases: [], category: 'general', hidden: true },
    { name: 'internal', description: 'internal', aliases: [], category: 'general', scope: 'internal' },
  ]
  return { list: () => cmds }
}

golden('dispatch', 'katalog memuat command publik (pin, play)', () => {
  const catalog = buildDispatchCatalog(fakeRegistry())
  assert.ok(catalog.includes('pin'))
  assert.ok(catalog.includes('play'))
})

golden('dispatch', 'katalog mengecualikan pay/diag/kick/ai', () => {
  const catalog = buildDispatchCatalog(fakeRegistry())
  assert.ok(!catalog.includes('pay'))
  assert.ok(!catalog.includes('diag'))
  assert.ok(!catalog.includes('kick'))
  assert.ok(!catalog.includes('\n- ai'))
})

golden('dispatch', 'katalog mengecualikan command hidden dan scope internal', () => {
  const catalog = buildDispatchCatalog(fakeRegistry())
  assert.ok(!catalog.includes('secret'))
  assert.ok(!catalog.includes('internal'))
})

// ================= fallback =================
golden('fallback', 'fallback diaktifkan di konfigurasi', (t) => {
  if (!process.env.AI_FALLBACK_ENABLED) t.skip('AI_FALLBACK_ENABLED tidak ada di env')
  assert.equal(process.env.AI_FALLBACK_ENABLED, 'true')
})

golden('fallback', 'model fallback ada dan berbeda dari primary', (t) => {
  if (!process.env.AI_FALLBACK_MODEL || !process.env.AI_MODEL) t.skip('model env tidak lengkap')
  assert.ok(process.env.AI_FALLBACK_MODEL.length > 0)
  assert.notEqual(process.env.AI_FALLBACK_MODEL, process.env.AI_MODEL)
})

golden('fallback', 'kunci fallback tersedia (hanya diperiksa keberadaannya)', (t) => {
  if (!process.env.AI_FALLBACK_API_KEY) t.skip('AI_FALLBACK_API_KEY tidak ada di env')
  assert.ok(process.env.AI_FALLBACK_API_KEY.length > 10)
})

// ================= anggaran harian + admin broadcast (P1) =================
golden('anggaran', 'penghitung harian mengakumulasi token per hari (in-memory)', () => {
  const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000_000 })
  const d = wibDateString()
  svc.recordDailyUsage(100, 20, d)
  svc.recordDailyUsage(50, 10, d)
  const got = svc.getDailyUsage(d)
  assert.equal(got.turns, 2)
  assert.equal(got.totalTokens, 180)
  assert.equal(got.limitTokens, 1_000_000)
})

golden('anggaran', 'cek admin grup: admin/superadmin diizinkan, member ditolak', () => {
  const participants = [
    { jid: '628111000999@s.whatsapp.net', role: 'admin' },
    { jid: '6283197859955@s.whatsapp.net', role: 'superadmin' },
    { jid: '628111000333@s.whatsapp.net', role: 'member' },
  ]
  assert.equal(isSenderGroupAdmin(participants, ['628111000999@s.whatsapp.net']), true)
  assert.equal(isSenderGroupAdmin(participants, ['6283197859955@s.whatsapp.net']), true)
  assert.equal(isSenderGroupAdmin(participants, ['628111000333@s.whatsapp.net']), false)
  assert.equal(isSenderGroupAdmin(participants, ['628999999999@s.whatsapp.net']), false)
})

golden('anggaran', 'model vision bukan kanal mati ag/gemini-3.8-flash', (t) => {
  if (!process.env.AI_VISION_MODEL) t.skip('AI_VISION_MODEL tidak ada di env')
  assert.notEqual(process.env.AI_VISION_MODEL, 'ag/gemini-3.8-flash')
})

// ================= konteks (A1/A2) =================
golden('konteks', 'capHistoryMessages memotong turn panjang ke 2000 karakter', () => {
  const long = 'x'.repeat(5000)
  const out = capHistoryMessages([{ role: 'user', content: long, at: 1 }])
  assert.equal(out.length, 1)
  assert.ok(out[0].content.length <= 2100)
  assert.ok(out[0].content.includes('dipotong'))
})

golden('konteks', 'capHistoryMessages membatasi total history 40 ribu karakter (buang yang terlama)', () => {
  const history = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: `turn ${i} ` + 'y'.repeat(1490), at: i }))
  const out = capHistoryMessages(history)
  const total = out.reduce((n, m) => n + m.content.length, 0)
  assert.ok(total <= 40000, `total history ${total} melebihi 40000`)
  assert.ok(out.length < 30, 'turn terlama harus dibuang')
  assert.ok(out[out.length - 1].content.includes('turn 29'), 'turn terbaru harus dipertahankan')
})

golden('konteks', 'capHistoryMessages tidak mengubah history pendek dan kosong', () => {
  assert.deepEqual(capHistoryMessages([]), [])
  const history = [{ role: 'user', content: 'halo', at: 1 }]
  assert.deepEqual(capHistoryMessages(history), [{ role: 'user', content: 'halo' }])
})
