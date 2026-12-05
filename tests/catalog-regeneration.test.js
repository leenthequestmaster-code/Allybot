import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { after } from 'node:test'
import {
  loadRegistry,
  parseCatalog,
  renderCatalog,
  accessLabel,
  PHANTOM_REMOVED_ALL,
} from '../scripts/generate-command-catalog.mjs'

// R-C01 [High] — test pengunci regenerasi katalog (rencana §6.2 C).
// Katalog hasil generate dari commands.list() == `!menu` output (visible set)
// == dokumen command-catalog.md (diff kosong); 45 phantom tidak muncul.
// Skenario `full`: semua flag kondisional ON, profil general — permukaan
// terluas yang bisa dihidupkan produksi, sama dengan katalog yang di-commit.
// Test ini GAGAL by design terhadap katalog lama (45 phantom + 108 command
// terdaftar yang tidak dikatalogkan) dan HIJAU setelah regenerasi.

const catalogText = await readFile(new URL('../command-catalog.md', import.meta.url), 'utf8')
const catalog = parseCatalog(catalogText)

// Satu load registry dipakai semua test di file ini (load ~puluhan detik
// karena atribusi kumulatif per plugin); framework dipertahankan hidup untuk
// probe `!menu`, lalu di-dispose di akhir.
const reg = await loadRegistry('full')
after(async () => { await reg.dispose() })

const byName = new Map(reg.commands.map((c) => [c.name, c]))

test('registry full memuat tanpa kegagalan plugin', () => {
  assert.deepEqual(reg.meta.pluginFailures, [])
  assert.equal(reg.meta.scenario, 'full')
  assert.equal(reg.meta.profile, 'general')
})

test('katalog berisi tepat seluruh command registry (tidak kurang, tidak lebih)', () => {
  assert.deepEqual([...catalog.keys()].sort(), [...byName.keys()].sort())
})

test('45 command phantom katalog lama tidak muncul di katalog', () => {
  assert.ok(catalog.size > 0, 'katalog tidak ter-parse sama sekali (0 entri)')
  assert.equal(PHANTOM_REMOVED_ALL.length, 45)
  for (const phantom of PHANTOM_REMOVED_ALL) {
    assert.equal(catalog.has(phantom), false, `phantom !${phantom} masih ada di katalog`)
    assert.equal(byName.has(phantom), false, `phantom !${phantom} ternyata terdaftar`)
  }
})

test('alias, hidden, kategori, deskripsi, dan akses katalog cocok dengan registry', () => {
  assert.ok(catalog.size > 0, 'katalog tidak ter-parse sama sekali (0 entri)')
  let checked = 0
  for (const [name, entry] of catalog) {
    const cmd = byName.get(name)
    assert.ok(cmd, `!${name} ada di katalog tapi tidak di registry`)
    assert.deepEqual(entry.aliases, cmd.aliases, `alias !${name}`)
    assert.equal(entry.hidden, cmd.hidden, `hidden !${name}`)
    assert.equal(entry.section, cmd.category, `kategori !${name}`)
    assert.equal(entry.description, cmd.description, `deskripsi !${name}`)
    assert.equal(entry.access, accessLabel(cmd.permission), `akses !${name}`)
    assert.equal(entry.condition, cmd.condition, `kondisi !${name}`)
    assert.equal(entry.example, cmd.helpUsage, `contoh !${name}`)
    checked += 1
  }
  assert.equal(checked, catalog.size)
})

test('visible set katalog == visible set !menu (menu.ts:650)', () => {
  // Predikat yang sama dengan menu.ts: `list().filter(c => c.name !== 'menu' && !c.hidden)`.
  const menuVisible = reg.commands.filter((c) => c.name !== 'menu' && !c.hidden).map((c) => c.name).sort()
  const catalogVisible = [...catalog.values()].filter((e) => e.name !== 'menu' && !e.hidden).map((e) => e.name).sort()
  assert.deepEqual(catalogVisible, menuVisible)
  assert.equal(menuVisible.length, reg.meta.menuVisible)
})

test('!menu dispatch dari registry yang sama merender menu (probe runtime)', async () => {
  reg.whatsapp.sent.length = 0
  const dispatched = await reg.framework.commands.dispatch({
    id: 'catalog-test-menu',
    remoteJid: '120363000000000001@g.us',
    senderJid: 'user@s.whatsapp.net',
    text: '!menu',
    timestamp: Date.now(),
    fromMe: false,
  })
  assert.equal(dispatched, true)
  assert.ok(reg.whatsapp.sent.length >= 1, '!menu tidak mengirim balasan')
  assert.match(reg.whatsapp.sent[0].text, /Allybot Menu/)
})

test('header katalog menyatakan skenario full dan total konsisten', () => {
  assert.match(catalogText, /Skenario: \*\*full\*\*/)
  assert.match(catalogText, /BOT_PROFILE.*`general`/)
  assert.match(catalogText, new RegExp(`Total: \\*\\*${reg.meta.total} command\\*\\*`))
  assert.match(catalogText, new RegExp(`Total: ${reg.meta.total} command terdaftar \\(skenario full, profil general\\)`))
})

test('render ulang dari registry menghasilkan dokumen yang identik (diff kosong)', () => {
  assert.equal(renderCatalog(reg), catalogText)
})

test('katalog mendokumentasikan user-tools yang belum terdaftar (R-J3-01)', () => {
  // Generator berjalan dari registry sebagaimana adanya di branch ini:
  // kurs/note/tz/clean tidak terdaftar, jadi tidak ada di katalog — tapi
  // katalog harus menyatakan bahwa mereka akan bertambah setelah J3 mendarat.
  assert.deepEqual(reg.meta.missingUserTools, ['kurs', 'note', 'tz', 'clean'])
  for (const name of reg.meta.missingUserTools) {
    assert.equal(catalog.has(name), false)
  }
  assert.match(catalogText, /User-tools belum terdaftar \(R-J3-01\)/)
  assert.match(catalogText, /!kurs.*!note.*!tz.*!clean/)
})
