import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  developerError,
  frameDeveloper,
  frameFun,
  frameSystem,
  funError,
  systemError,
} from '../dist/services/output-templates-fun-developer-system.js'

test('fun: header ꧁⋆⋆꧂, divider ★x18, bullet ★, tanpa footer default', () => {
  const text = frameFun('Lempar Koin', '- Hasil: *Kepala*\n• Lagi? Ketik `!flip`')
  const lines = text.split('\n')
  assert.equal(lines[0], '꧁⋆ *Lempar Koin* ⋆꧂')
  assert.equal(lines[1], '★'.repeat(18))
  assert.match(text, /★ Hasil: \*Kepala\*/)
  assert.match(text, /★ Lagi\? Ketik `!flip`/)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('developer: header 《»«》, divider ═x18, bullet », footer hanya bila diminta', () => {
  const text = frameDeveloper('Daftar Grup Resmi', '- Grup A\n• Grup B', { footer: true })
  const lines = text.split('\n')
  assert.equal(lines[0], '《» *Daftar Grup Resmi* «》')
  assert.equal(lines[1], '═'.repeat(18))
  assert.match(text, /» Grup A/)
  assert.match(text, /» Grup B/)
  assert.ok(text.endsWith('*© Allyssea Roleplay Community*'))
})

test('system: header ╔═◆═╗, divider ◆x18, bullet ◆', () => {
  const text = frameSystem('Menu Kategori', '- !menu fun')
  const lines = text.split('\n')
  assert.equal(lines[0], '╔═◆ *Menu Kategori* ◆═╗')
  assert.equal(lines[1], '◆'.repeat(18))
  assert.match(text, /◆ !menu fun/)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('raw: body mentah dipertahankan persis, bullet tidak diselaraskan', () => {
  const raw = '- baris log mentah\n• isi pesan member @628123'
  const text = frameDeveloper('Group Peek', raw, { raw: true })
  assert.ok(text.endsWith(raw))
})

test('mention dan prefix dinamis di body dipertahankan apa adanya', () => {
  const text = frameFun('Suit PvP', '★ @628123 vs @628456\nKetik `/rps batu` di DM.')
  assert.ok(text.includes('@628123 vs @628456'))
  assert.ok(text.includes('`/rps batu`'))
})

test('error singkat tanpa footer, baris contoh format tidak dibuang', () => {
  for (const [makeError, header] of [
    [funError, '꧁⋆ *Gagal* ⋆꧂'],
    [developerError, '《» *Gagal* «》'],
    [systemError, '╔═◆ *Gagal* ◆═╗'],
  ]) {
    const text = makeError('Format: !random <min> <max>\nContoh: `!random 1 100`')
    assert.equal(text.split('\n')[0], header)
    assert.ok(text.includes('Contoh: `!random 1 100`'))
    assert.doesNotMatch(text, /Allyssea Roleplay Community/)
  }
})
