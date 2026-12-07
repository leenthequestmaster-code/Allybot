import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { VOICE_FALLBACK_NOTICE, cleanTextForSpeech, isVoiceResponseRequested, truncateSpeechText } from '../dist/framework/plugins/ai.js'

test('1. isVoiceResponseRequested accurately detects VN and voice requests', () => {
  assert.equal(isVoiceResponseRequested('Chlona bales pake vn dong'), true)
  assert.equal(isVoiceResponseRequested('jawab pake voice note ya'), true)
  assert.equal(isVoiceResponseRequested('coba ngomong dong Chlona'), true)
  assert.equal(isVoiceResponseRequested('kirim vn dong'), true)
  assert.equal(isVoiceResponseRequested('suara kamu gimana sih?'), true)
  // Incoming audio default: natural two-way voice chat
  assert.equal(isVoiceResponseRequested('halo Chlona apa kabar', true), true)

  // Contextual override: user spoke via VN but explicitly asked for text response
  assert.equal(isVoiceResponseRequested('Chlona tolong catat ini ya, balas pake teks aja', true), false)
  assert.equal(isVoiceResponseRequested('jangan vn ya Chlona', true), false)
  assert.equal(isVoiceResponseRequested('tolong ketik teks aja ya', true), false)

  // Negative tests
  assert.equal(isVoiceResponseRequested('Chlona tolong jelasin catur'), false)
  assert.equal(isVoiceResponseRequested('cara bikin stiker gimana'), false)
  assert.equal(isVoiceResponseRequested('apa itu bot WA'), false)
})

test('2. cleanTextForSpeech removes markdown formatting, emojis, and codeblocks for natural voice', () => {
  const dirty = 'Halo *Cyrus*! 👋 Aku lagi santai nih di https://allyssea.com/join _hehe_.'
  const clean = cleanTextForSpeech(dirty)
  assert.equal(clean, 'Halo Cyrus! Aku lagi santai nih di tautan hehe.')
  assert.ok(!clean.includes('*'))
  assert.ok(!clean.includes('👋'))
})

test('3. truncateSpeechText cuts at the last sentence boundary before 500 chars', () => {
  // First sentence ends well before 500; the rest is filler without a period.
  const first = 'Halo, ini kalimat pertama yang selesai sebelum batas. '
  const filler = 'dan ini kelanjutan tanpa titik '.repeat(30)
  const text = first + filler
  assert.ok(text.length > 500)
  const cut = truncateSpeechText(text)
  assert.equal(cut, first.trimEnd())
  assert.ok(cut.endsWith('.'))
  assert.ok(cut.length <= 500)
})

test('4. truncateSpeechText respects ! and ? boundaries and exact-boundary sentences', () => {
  const text = 'Wah seru banget! ' + 'lanjutannya '.repeat(60)
  assert.ok(text.length > 500)
  assert.equal(truncateSpeechText(text), 'Wah seru banget!')

  // Sentence ends exactly at character 500: head ends with '.', keep all 500.
  const exact = 'x'.repeat(499) + '. ' + 'y'.repeat(100)
  assert.equal(truncateSpeechText(exact).length, 500)
  assert.ok(truncateSpeechText(exact).endsWith('.'))

  // Custom limit: 'Satu. Dua tiga.' at 8 chars -> 'Satu.'
  assert.equal(truncateSpeechText('Satu. Dua tiga empat.', 8), 'Satu.')
})

test('5. truncateSpeechText falls back to word boundary, then hard cut', () => {
  // No sentence-ending punctuation at all: cut at the last whole word.
  const text = 'kata '.repeat(150)
  assert.ok(text.length > 500)
  const cut = truncateSpeechText(text)
  assert.ok(cut.length <= 500)
  assert.ok(!cut.endsWith('a') || text[cut.length] === ' ', 'must not end mid-word')
  assert.equal(text[cut.length], ' ', 'cut must land on a word boundary')
  assert.ok(text.startsWith(cut))

  // No spaces at all: hard cut at exactly 500.
  const word = 'a'.repeat(600)
  assert.equal(truncateSpeechText(word).length, 500)

  // Within the limit: unchanged.
  assert.equal(truncateSpeechText('Halo, apa kabar?'), 'Halo, apa kabar?')
})

test('6. VOICE_FALLBACK_NOTICE is short, human, and names no internal provider', () => {
  assert.ok(VOICE_FALLBACK_NOTICE.length > 0 && VOICE_FALLBACK_NOTICE.length < 120)
  for (const banned of ['fish', 'google', 'api', 'fallback']) {
    assert.ok(!VOICE_FALLBACK_NOTICE.toLowerCase().includes(banned), `notice must not mention "${banned}"`)
  }
})

test('7. speech director is wired into AI voice-note replies only, never into !tts', () => {
  // Wiring guard: the director must run for every AI VN reply (!ai, !vn,
  // mention/ambient) through the single shared helper, and never for
  // user-literal !tts.
  const aiSrc = readFileSync(new URL('../src/framework/plugins/ai.ts', import.meta.url), 'utf8')
  const calls = aiSrc.match(/directSpeechScript\(/g) ?? []
  assert.equal(calls.length, 1, `expected exactly 1 directSpeechScript call site (inside deliverAiVoiceReply), got ${calls.length}`)
  assert.ok(aiSrc.includes('const deliverAiVoiceReply'), 'expected the shared deliverAiVoiceReply helper')
  const helperCalls = aiSrc.match(/deliverAiVoiceReply\(\{/g) ?? []
  assert.equal(helperCalls.length, 3, `expected 3 deliverAiVoiceReply call sites (!ai/!vn text turn, !vn vision, mention), got ${helperCalls.length}`)
  assert.ok(aiSrc.includes("name: 'vn'"), 'expected the !vn command registration')
  const ttsRegion = aiSrc.slice(aiSrc.indexOf("name: 'tts'"))
  assert.equal(ttsRegion.includes('directSpeechScript('), false, '!tts must stay literal and never call the director')
  assert.equal(ttsRegion.includes('deliverAiVoiceReply'), false, '!tts must never go through the AI voice helper')
})
