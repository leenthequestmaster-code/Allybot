import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  categoryError,
  frameTools,
  frameUtility,
  listCategory,
  mediaCaption,
} from '../dist/services/category-templates.js'

test('tools: header, divider 18, bullet ▹, tanpa footer default', () => {
  const text = frameTools('Cuaca Jakarta', '- Suhu: 31°C\n• Kelembapan: 70%')
  assert.equal(text.split('\n')[0], '〔 ◈ *Cuaca Jakarta* ◈ 〕')
  assert.equal(text.split('\n')[1], '─'.repeat(18))
  assert.match(text, /▹ Suhu: 31°C/)
  assert.match(text, /▹ Kelembapan: 70%/)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('utility: header, divider putus, bullet •, footer hanya bila diminta', () => {
  const text = frameUtility('Jadwal Sholat', '- Subuh: 04.30', { footer: true })
  assert.equal(text.split('\n')[0], '『 ◇ *Jadwal Sholat* ◇ 』')
  assert.equal(text.split('\n')[1], '─ ─ ─')
  assert.match(text, /• Subuh: 04\.30/)
  assert.ok(text.endsWith('*© Allyssea Roleplay Community*'))
})

test('listCategory sub-bullet tools · dan utility ◦', () => {
  assert.match(listCategory('tools', 'Hasil', ['utama', 'rincian'], { sub: true }), /· rincian/)
  assert.match(listCategory('utility', 'Hasil', ['utama', 'rincian'], { sub: true }), /◦ rincian/)
})

test('media caption maks 5 baris, tanpa footer, link utuh', () => {
  const url = 'https://example.com/path?x=1&y=2'
  const text = mediaCaption('TikTok', ['Judul video', 'Penulis', '1080p', 'ekstra', url])
  assert.ok(text.split('\n').length <= 5)
  assert.equal(text.split('\n')[0], '‹ ❖ *TikTok* ❖ ›')
  assert.equal(text.split('\n')[1], '╍'.repeat(18))
  assert.ok(text.includes(url))
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('error singkat tanpa footer untuk tiga kategori', () => {
  for (const kind of ['tools', 'utility', 'media']) {
    const text = categoryError(kind, 'Link tidak valid.\nDetail panjang tidak ikut.')
    assert.equal(text.split('\n').length, 3)
    assert.match(text, /Link tidak valid\./)
    assert.doesNotMatch(text, /Detail panjang|Allyssea Roleplay Community/)
  }
})
