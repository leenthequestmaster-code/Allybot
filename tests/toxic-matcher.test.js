import assert from 'node:assert/strict'
import test from 'node:test'
import { findToxicWord, isToxicText } from '../dist/utils/toxic-matcher.js'

test('antitoxic menangkap tempik dan plesetan vowel-drop-nya (kejadian 16 Des 2026)', () => {
  for (const variant of ['Tmpk', 'Empik', 'Mpik', 'Mpiks', 'Tempik', 'Twempek']) {
    assert.equal(isToxicText(variant), true, `varian lolos: ${variant}`)
    assert.equal(findToxicWord(variant), 'tempik')
  }
  // Di tengah kalimat dan dengan akhiran penekanan juga tertangkap.
  assert.equal(isToxicText('woi tempik lu'), true)
  assert.equal(isToxicText('tempiks'), true)
  assert.equal(isToxicText('t3mpik'), true)
})

test('antitoxic menangkap slur N-word dan plesetannya', () => {
  for (const variant of ['nigger', 'nigga', 'niger', 'niga', 'niggaaa']) {
    assert.equal(isToxicText(variant), true, `varian lolos: ${variant}`)
  }
  // Nama negara yang lebih panjang tidak ikut terblokir (token persis).
  assert.equal(isToxicText('Nigeria'), false)
  assert.equal(isToxicText('lagi bahas geografi Nigeria dan Ghana'), false)
})

test('antitoxic tidak memblokir kata normal berkerangka mirip tempik', () => {
  const normal = [
    'tempat', 'tampak', 'tampaknya', 'tumpuk', 'menumpuk', 'tempe',
    'empuk', 'tambak', 'tombak', 'tembak', 'tampik', 'menampik',
    'timpuk', 'tembok', 'tumbuk',
    'ketemu di tempat biasa ya',
    'tampaknya dia lagi makan tempe goreng',
    'tolong tumpuk kursinya di pojok',
  ]
  for (const text of normal) {
    assert.equal(isToxicText(text), false, `false positive: ${text}`)
  }
})

test('antitoxic tidak memblokir kata normal lain yang mirip daftar lama', () => {
  // Tabrakan kerangka konsonan yang membuat pencocokan skeleton tidak
  // boleh berlaku untuk semua kata: kontrol~kontol, sandal~sundal,
  // ngeri~nigger.
  for (const text of ['kontrol', 'sandal', 'ngeri', 'bangsa', 'kamper', 'kental']) {
    assert.equal(isToxicText(text), false, `false positive: ${text}`)
  }
})

test('antitoxic perilaku lama tidak berubah', () => {
  assert.equal(isToxicText('kontol'), true)
  assert.equal(isToxicText('kntl'), true)
  assert.equal(isToxicText('anjing'), true)
  assert.equal(isToxicText('anjing laut'), false)
  assert.equal(isToxicText('babi hutan'), false)
  assert.equal(isToxicText('halo semua, selamat malam'), false)
  assert.equal(isToxicText(''), false)
})
