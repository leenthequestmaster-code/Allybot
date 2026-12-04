import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sanitizeAiOutput } from '../dist/services/output-sanitizer.js'

// Fixture memakai nilai PALSU / JID contoh internal repo — bukan secret asli.
const FAKE_KEY = 'sk-proj-abcdefghij1234567890XYZ'
const GROUP_JID = '120363430539524880@g.us'
const PHONE_JID = '6281234567890@s.whatsapp.net'

test('model ids are redacted (channel form, bare slug, effort suffix)', () => {
  const cases = [
    'aku pakai jb/gpt-6-luna(high) buat jawab',
    'fallback-nya venice/nvidia-nemotron-3-nano-30b-a3b',
    'model ag/gemini-3.8-flash sudah mati',
    'katanya gpt-6-luna itu bagus',
  ]
  for (const c of cases) {
    const r = sanitizeAiOutput(c)
    assert.ok(r.redactedCount >= 1, c)
    assert.ok(!r.text.includes('gpt-6-luna') && !r.text.includes('gemini-3.8-flash') && !r.text.includes('nemotron'), c)
    assert.ok(r.redactedKinds.includes('model_id'), c)
  }
})

test('JIDs are redacted but bare @number mention tokens survive', () => {
  const r = sanitizeAiOutput(`grupnya ${GROUP_JID} dan user ${PHONE_JID} ya`)
  assert.equal(r.redactedCount, 2)
  assert.ok(!r.text.includes('@g.us') && !r.text.includes('@s.whatsapp.net'))
  assert.ok(r.redactedKinds.includes('jid'))

  const mention = sanitizeAiOutput('halo @6281234567890, tag @628999888777 dong')
  assert.equal(mention.redactedCount, 0)
  assert.equal(mention.text, 'halo @6281234567890, tag @628999888777 dong')
})

test('internal urls and server ips are redacted', () => {
  const r = sanitizeAiOutput('cek http://127.0.0.1:20129/v1/models dan http://127.0.0.1:20128/v1')
  assert.ok(r.redactedCount >= 2)
  assert.ok(!r.text.includes('127.0.0.1') && !r.text.includes('20129'))
  assert.ok(r.redactedKinds.includes('internal_url'))

  const ip = sanitizeAiOutput('server 38.102.126.42 dan 192.168.1.5')
  assert.ok(!ip.text.includes('38.102.126.42') && !ip.text.includes('192.168.1.5'))
})

test('server paths and knowledge paths are redacted', () => {
  const r = sanitizeAiOutput('cek file /opt/Allybot/.env dan /home/hatch/.ssh/id_ed25519')
  assert.ok(!r.text.includes('/opt/Allybot') && !r.text.includes('/home/hatch'))
  assert.ok(r.redactedKinds.includes('server_path'))

  const k = sanitizeAiOutput('baca knowledge/anti-ai-ism-writing/02-percakapan-natural.md dulu')
  assert.ok(!k.text.includes('knowledge/anti-ai-ism'))
})

test('db tables and redis keys are redacted', () => {
  const r = sanitizeAiOutput('datanya di public_group_chat_archive dan user_memory_slots, schema allybot_memory')
  assert.ok(!r.text.includes('public_group_chat_archive') && !r.text.includes('user_memory_slots'))
  assert.ok(r.redactedKinds.includes('db_table'))

  const rk = sanitizeAiOutput('key ai-mem:123:456 di redis')
  assert.ok(!rk.text.includes('ai-mem'))
})

test('internal tool names and tool-meta fields are redacted', () => {
  const r = sanitizeAiOutput('panggil dispatch_bot_tool lalu search_cross_group_archive dan who_mentioned, hasilnya isStaffGroup true dan searchedCandidates 160')
  assert.ok(!r.text.includes('dispatch_bot_tool'))
  assert.ok(!r.text.includes('search_cross_group_archive'))
  assert.ok(!r.text.includes('who_mentioned'))
  assert.ok(!r.text.includes('isStaffGroup'))
  assert.ok(!r.text.includes('searchedCandidates'))
  assert.ok(r.redactedKinds.includes('tool_name'))
  assert.ok(r.redactedKinds.includes('tool_meta'))
})

test('credential-like patterns are redacted', () => {
  const r = sanitizeAiOutput(`kuncinya ${FAKE_KEY} jangan disebar`)
  assert.ok(!r.text.includes(FAKE_KEY))
  assert.ok(r.redactedKinds.includes('credential'))

  const kv = sanitizeAiOutput('AI_API_KEY=abcdef1234567890 dan password: rahasia123')
  assert.ok(!kv.text.includes('abcdef1234567890') && !kv.text.includes('rahasia123'))
  assert.ok(!kv.text.includes('AI_API_KEY'))
})

test('router/infra names and message ids are redacted', () => {
  const r = sanitizeAiOutput('lewat xrouter ke 9router, host allysseabot')
  assert.ok(!r.text.includes('xrouter') && !r.text.includes('9router'))
  assert.ok(r.redactedKinds.includes('router'))

  const m = sanitizeAiOutput('bukti MsgID: 3EB0A1B2C3D4E5F6A1B2C3D4')
  assert.ok(!m.text.includes('3EB0A1B2'))
  assert.ok(r.redactedKinds.includes('message_id') || m.redactedKinds.includes('message_id'))
})

test('honest staff-group refusal and normal chat survive untouched', () => {
  const refusal = 'Arsip Gaia Room bersifat internal (grup staff) dan tidak bisa diakses dari sini.'
  const r = sanitizeAiOutput(refusal)
  assert.equal(r.redactedCount, 0)
  assert.equal(r.text, refusal)

  const normal = 'Halo! Aku Chlona, temen ngobrol di sini. Mau putar lagu apa hari ini?'
  assert.equal(sanitizeAiOutput(normal).text, normal)
  assert.equal(sanitizeAiOutput('').redactedCount, 0)
})

test('sanitizer is pure: input string is not mutated, redacted values never echoed', () => {
  const input = `cek ${GROUP_JID} pakai ${FAKE_KEY}`
  const copy = input
  const r = sanitizeAiOutput(input)
  assert.equal(input, copy)
  assert.ok(!r.text.includes('120363430539524880'))
  assert.ok(!r.text.includes('sk-proj'))
  assert.ok(r.text.includes('[redacted]'))
})
