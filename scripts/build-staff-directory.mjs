// build-staff-directory.mjs — generate JSON publik direktori staff +
// mapping nama panggilan dari CSV internal (yang memuat JID lengkap).
//
// JID TIDAK PERNAH masuk output: JSON hanya berisi 4 digit akhir
// (publik, dari bagan), nama utama, alias, jabatan, dan flag contextOnly.
// CSV sumber tetap di luar repo (bumbu dapur) dan tidak pernah di-commit.
//
// Pemakaian:
//   node scripts/build-staff-directory.mjs \
//     --staff <staff-directory-YYYY-MM-DD.csv> \
//     --guide <nickname-mapping-YYYY-MM-DD.csv> \
//     --pillar <nickname-mapping-pillar-YYYY-MM-DD.csv>
//
// Output:
//   src/data/staff-directory.public.json
//   src/data/member-nicknames.public.json
//
// Aturan isi (keputusan Vallen 2026-12-04; update 2026-12-05):
// - Staff: 38 orang (Hao masuk CST 2026-12-05; Lorem dihapus,
//   Bank lowong = tanpa baris orang).
// - Guide: HANYA confidence tinggi (8 orang). Sedang/rendah BELUM
//   dikonfirmasi Vallen — jangan masuk.
// - Pillar: HANYA klasifikasi publikasi_aman (11 baris SUMBER).
//   Output Pillar 10 entri: Hao (8899) dikecualikan — lihat
//   REDUNDANT_NICKNAME_DIGITS di bawah.
// - Digit 4 angka harus unik per orang; bila tabrakan, script gagal.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STAFF_OUT = resolve(ROOT, 'src', 'data', 'staff-directory.public.json')
const NICK_OUT = resolve(ROOT, 'src', 'data', 'member-nicknames.public.json')

// Istilah sapaan kontekstual peran keluarga RP — BUKAN nama orang.
// Ditegakkan di kode (staff-directory-service), bukan hanya di prompt.
const CONTEXT_ONLY_TERMS = ['papa', 'mama', 'mom']
const DATA_AS_OF = '2026-12-05'

// Entri nickname yang sepenuhnya redundan dengan direktori staff —
// nama panggilan == nama utama staff, orang yang sama — TIDAK
// diterbitkan sebagai nickname terpisah. Saat ini hanya Hao (8899,
// Pillar): masuk staff 2026-12-05 sebagai CST (nama utama Hao,
// alias Kaze), jadi entri nickname Pillar-nya dihapus dari output
// (SUMBER Pillar tetap 11 baris publikasi_aman; output 10 entri).
//
// Ini pengecualian EKSPLISIT, bukan aturan umum — JANGAN jadikan
// pengecualian blanket atas semua digit staff: 15 dari 19 entri
// nickname adalah digit staff BY DESIGN (bentuk nama per grup,
// mis. Oky vs Kiwi, Lio vs Liora, raru vs Kurenai Reiru).
// Blanket akan memangkas file ke ~7 entri dan merusak kontrak
// 8 Guide + 11 Pillar. Hanya digit yang terdaftar di sini yang
// dikecualikan, dan hanya bila nicknamenya == nama utama staff.
const REDUNDANT_NICKNAME_DIGITS = new Set(['8899'])

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--staff' || a === '--guide' || a === '--pillar') {
      const v = argv[i + 1]
      if (!v || v.startsWith('--')) throw new Error(`argumen ${a} butuh nilai path CSV`)
      out[a.slice(2)] = v
      i += 1
    } else {
      throw new Error(`argumen tidak dikenal: ${a}`)
    }
  }
  for (const k of ['staff', 'guide', 'pillar']) {
    if (!out[k]) throw new Error(`wajib: --${k} <path CSV>`)
  }
  return out
}

// Parser CSV minimal: dukung field ber-quote ("...") berisi koma dan
// "" sebagai escape quote. Tanpa dependensi.
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  let i = 0
  const pushField = () => { row.push(field); field = '' }
  const pushRow = () => { pushField(); rows.push(row); row = [] }
  while (i < text.length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"') { inQuotes = true; i += 1; continue }
    if (ch === ',') { pushField(); i += 1; continue }
    if (ch === '\r') { i += 1; continue }
    if (ch === '\n') { pushRow(); i += 1; continue }
    field += ch
    i += 1
  }
  if (field !== '' || row.length > 0) pushRow()
  const header = rows.shift() ?? []
  return rows
    .filter((r) => r.some((c) => c.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, idx) => [h.trim(), (r[idx] ?? '').trim()])))
}

function splitPipe(value) {
  return value ? value.split('|').map((s) => s.trim()).filter(Boolean) : []
}

function last4Digits(jid) {
  const bare = String(jid).split('@')[0] ?? ''
  if (!/^\d+$/.test(bare)) throw new Error(`JID bukan nomor telepon (LID?): ${jid}`)
  if (bare.length < 4) throw new Error(`nomor terlalu pendek: ${jid}`)
  return bare.slice(-4)
}

function assertNoJid(text, label) {
  if (text.includes('@')) throw new Error(`${label}: output mengandung '@' — kemungkinan JID bocor`)
  if (/\d{5,}/.test(text.replace(/2026-12-04/g, ''))) {
    throw new Error(`${label}: output mengandung rangkaian digit >= 5 — kemungkinan nomor bocor`)
  }
}

function buildStaff(rows) {
  const people = []
  const seenDigits = new Map()
  for (const r of rows) {
    const primaryName = (r.nama_utama ?? '').trim()
    if (!primaryName) continue
    const digits = (r.digit_akhir ?? '').trim()
    if (!/^\d{4}$/.test(digits)) throw new Error(`staff ${primaryName}: digit_akhir bukan 4 angka: "${digits}"`)
    if (seenDigits.has(digits)) {
      throw new Error(`digit ${digits} dipakai 2 orang: ${seenDigits.get(digits)} dan ${primaryName}`)
    }
    seenDigits.set(digits, primaryName)
    people.push({
      digits,
      primaryName,
      aliases: splitPipe(r.alias ?? ''),
      roles: splitPipe(r.jabatan ?? ''),
      contextOnly: (r.context_only ?? '').trim().toLowerCase() === 'ya',
      confidence: (r.confidence ?? '').trim().toLowerCase(),
      source: (r.bukti_singkat ?? '').includes('TERKONFIRMASI Vallen') ? 'Vallen' : 'bagan',
    })
  }
  if (people.length !== 38) {
    throw new Error(`jumlah staff ${people.length}, diharapkan 38 (Hao masuk CST 2026-12-05; Lorem dihapus, Bank lowong)`)
  }
  if (people.some((p) => p.primaryName.toLowerCase() === 'lorem')) {
    throw new Error('Lorem masih ada di direktori — harus dihapus')
  }
  if (people.some((p) => p.roles.some((role) => /bank/i.test(role)))) {
    throw new Error('jabatan Bank masih ada — Bank sedang lowong')
  }
  return people
}

function buildNicknames(guideRows, pillarRows, staffByDigits) {
  const entries = []
  const push = (digits, group, nickname, confidence, source) => {
    // Kecualikan entri redundan penuh dengan direktori staff
    // (lihat REDUNDANT_NICKNAME_DIGITS): nickname == nama utama.
    if (REDUNDANT_NICKNAME_DIGITS.has(digits)) {
      const person = staffByDigits.get(digits)
      if (person && nickname.trim().toLowerCase() === person.primaryName.trim().toLowerCase()) return
    }
    entries.push({ digits, group, nickname, confidence, source })
  }
  let guideCount = 0
  for (const r of guideRows) {
    const nickname = (r.nama_panggilan ?? '').trim()
    if ((r.confidence ?? '').trim().toLowerCase() !== 'tinggi' || !nickname) continue
    push(last4Digits(r.sender_jid), 'Guide', nickname, 'tinggi', 'arsip')
    guideCount += 1
  }
  if (guideCount !== 8) throw new Error(`mapping Guide tinggi ${guideCount}, diharapkan 8`)
  let pillarCount = 0
  for (const r of pillarRows) {
    if ((r.klasifikasi ?? '').trim() !== 'publikasi_aman') continue
    const nickname = (r.nama_panggilan ?? '').trim()
    if (!nickname) throw new Error(`baris Pillar publikasi_aman tanpa nama_panggilan: ${r.sender_jid}`)
    push(last4Digits(r.sender_jid), 'Pillar', nickname, (r.confidence ?? '').trim().toLowerCase(), 'arsip')
    pillarCount += 1
  }
  if (pillarCount !== 11) throw new Error(`mapping Pillar publikasi_aman ${pillarCount}, diharapkan 11`)
  return entries
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const staffRows = parseCsv(readFileSync(args.staff, 'utf8'))
  const guideRows = parseCsv(readFileSync(args.guide, 'utf8'))
  const pillarRows = parseCsv(readFileSync(args.pillar, 'utf8'))
  const people = buildStaff(staffRows)
  const staffByDigits = new Map(people.map((p) => [p.digits, p]))
  const nicknames = buildNicknames(guideRows, pillarRows, staffByDigits)
  // Kunci output: 8 Guide + 10 Pillar = 18 entri (Hao keluar).
  const guideOut = nicknames.filter((e) => e.group === 'Guide').length
  const pillarOut = nicknames.filter((e) => e.group === 'Pillar').length
  if (guideOut !== 8 || pillarOut !== 10 || nicknames.length !== 18) {
    throw new Error(`output nickname ${guideOut} Guide + ${pillarOut} Pillar = ${nicknames.length}, diharapkan 8 + 10 = 18`)
  }

  const staffDoc = {
    generatedAt: DATA_AS_OF,
    source: 'bagan The Pillar kanon 2026-12-04 + perintah Vallen 2026-12-05 (Hao/Kaze, Aratta CST)',
    contextOnlyTerms: CONTEXT_ONLY_TERMS,
    people,
  }
  const nickDoc = {
    generatedAt: DATA_AS_OF,
    source: 'nickname-mapping Guide (hanya confidence tinggi) + Pillar (hanya publikasi_aman); Hao 8899 dikecualikan dari output (redundan dengan direktori staff)',
    entries: nicknames,
  }
  const staffText = `${JSON.stringify(staffDoc, null, 2)}\n`
  const nickText = `${JSON.stringify(nickDoc, null, 2)}\n`
  assertNoJid(staffText, 'staff-directory.public.json')
  assertNoJid(nickText, 'member-nicknames.public.json')
  mkdirSync(dirname(STAFF_OUT), { recursive: true })
  writeFileSync(STAFF_OUT, staffText)
  writeFileSync(NICK_OUT, nickText)
  console.log(`staff: ${people.length} orang -> ${STAFF_OUT}`)
  console.log(`nicknames: ${nicknames.length} entri (${nicknames.filter((e) => e.group === 'Guide').length} Guide + ${nicknames.filter((e) => e.group === 'Pillar').length} Pillar) -> ${NICK_OUT}`)
}

main()
