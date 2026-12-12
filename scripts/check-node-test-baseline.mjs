#!/usr/bin/env node
// Pembanding baseline node --test: gate berdasarkan IDENTITAS tes gagal
// (file + nama), bukan jumlah. Lihat tests/known-failures.json dan
// docs/test-baseline.md.
//
// Pakai:
//   node --test tests/*.test.js > /tmp/node-test.tap 2>&1; true
//   node scripts/check-node-test-baseline.mjs /tmp/node-test.tap [--env worktree|deploy]
//
// Exit 0: tidak ada kegagalan tak dikenal untuk lingkungan itu.
// Exit 1: ada kegagalan baru/tak dikenal (daftar dicetak).
// Exit 2: argumen/input tidak valid.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
let env = 'worktree'
let baselinePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'known-failures.json')
let tapPath
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--env') env = args[++i]
  else if (args[i] === '--baseline') baselinePath = args[++i]
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log('usage: node scripts/check-node-test-baseline.mjs <tap-file|-> [--env worktree|deploy] [--baseline <path>]')
    process.exit(0)
  } else if (!tapPath) tapPath = args[i]
  else { console.error(`argumen tidak dikenal: ${args[i]}`); process.exit(2) }
}
if (!tapPath || !['worktree', 'deploy'].includes(env)) {
  console.error('usage: node scripts/check-node-test-baseline.mjs <tap-file|-> [--env worktree|deploy] [--baseline <path>]')
  process.exit(2)
}

const tap = tapPath === '-' ? readFileSync(0, 'utf8') : readFileSync(tapPath, 'utf8')
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

// Parse TAP node --test: baris "ok/not ok N - nama [# SKIP ...]" plus
// blok diagnostik YAML sesudahnya yang memuat location: '.../tests/x.js:..'
const results = []
const lines = tap.split('\n')
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^(\s*)(not )?ok \d+ - (.*)$/)
  if (!m) continue
  let name = m[3].trim()
  let status = m[2] ? 'fail' : 'pass'
  const skipAt = name.indexOf(' # SKIP')
  if (skipAt >= 0) { status = 'skip'; name = name.slice(0, skipAt).trim() }
  let file
  let type
  for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
    const loc = lines[j].match(/location: '.*\/(tests\/[^:']+):/)
    if (loc) file = loc[1]
    const typ = lines[j].match(/^\s*type: '(\w+)'/)
    if (typ) type = typ[1]
    if (/^\s*(not )?ok \d+ - /.test(lines[j]) || lines[j].trim() === '...') break
  }
  // Suite rollup tidak dihitung node --test sebagai tes; abaikan agar
  // hitungan cocok ringkasan TAP dan kegagalan subtes tidak dobel.
  if (type === 'suite') continue
  results.push({ file, name, status })
}
if (results.length === 0) {
  console.error('tidak ada hasil tes TAP yang bisa diparse dari input')
  process.exit(2)
}

const key = (file, name) => `${file ?? ''}::${name}`
const byKey = new Map(results.map((r) => [key(r.file, r.name), r]))
const byName = new Map(results.map((r) => [r.name, r]))
const find = (entry) => byKey.get(key(entry.file, entry.name)) ?? byName.get(entry.name)

const allowedFail = new Map()
for (const e of baseline.flakyKnown ?? []) { if (e.scope && e.scope !== 'node') continue; allowedFail.set(key(e.file, e.name), { ...e, why: 'flaky dikenal' }) }
if (env === 'deploy') {
  for (const e of baseline.environmentDependent ?? []) {
    if (e.deploy === 'fail') allowedFail.set(key(e.file, e.name), { ...e, why: 'gagal lingkungan deploy yang dikenal' })
  }
}
const isAllowed = (r) => allowedFail.has(key(r.file, r.name)) ||
  [...allowedFail.values()].some((e) => e.name === r.name)

const failures = results.filter((r) => r.status === 'fail')
const unexpected = failures.filter((r) => !isAllowed(r))
const knownFailing = failures.filter((r) => isAllowed(r))

const warnings = []
// Kegagalan dikenal yang sekarang lolos = baseline basi, perbarui file-nya.
for (const e of allowedFail.values()) {
  const r = find(e)
  if (r && r.status === 'pass' && e.why !== 'flaky dikenal') warnings.push(`sekarang LOLOS, perbarui baseline: ${e.file} :: ${e.name}`)
  if (!r) warnings.push(`tidak ditemukan di hasil (nama berubah?): ${e.file} :: ${e.name}`)
}
// Di deploy, tes bergantung lingkungan yang skip berarti sumbernya hilang.
if (env === 'deploy') {
  for (const e of baseline.environmentDependent ?? []) {
    const r = find(e)
    if (r && r.status === 'skip') warnings.push(`skip di deploy (sumber lingkungan hilang?): ${e.file} :: ${e.name}`)
    if (r && r.status === 'fail' && e.deploy === 'unknown') {
      warnings.push(`gagal deploy yang sebelumnya unknown — catat sebagai deploy=fail atau perbaiki: ${e.file} :: ${e.name}`)
    }
  }
}

const counts = { pass: 0, fail: 0, skip: 0 }
for (const r of results) counts[r.status]++
console.log(`lingkungan: ${env}`)
console.log(`hasil TAP: ${results.length} tes, ${counts.pass} lolos, ${counts.fail} gagal, ${counts.skip} skip`)
if (knownFailing.length) {
  console.log(`\ngagal yang dikenal (${knownFailing.length}):`)
  for (const r of knownFailing) console.log(`  - ${r.file ?? '(file tidak diketahui)'} :: ${r.name}`)
}
if (warnings.length) {
  console.log(`\nperingatan (${warnings.length}):`)
  for (const w of warnings) console.log(`  - ${w}`)
}
if (unexpected.length) {
  console.log(`\nGAGAL BARU / TIDAK DIKENAL (${unexpected.length}) — gate GAGAL:`)
  for (const r of unexpected) console.log(`  - ${r.file ?? '(file tidak diketahui)'} :: ${r.name}`)
  process.exit(1)
}
console.log('\ngate baseline: OK (nol kegagalan tak dikenal)')
