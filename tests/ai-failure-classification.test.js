// Klasifikasi kegagalan AI (paket uji skala, 2026-12-05): 429/timeout/
// kosong dikenali seperti dulu; kegagalan total gateway (502/503/504)
// jadi kind 'provider_down' dengan pesan jujur "semua jalur sudah
// dicoba" — bukan "Lagi pusing".
import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyAiError, describeAiError, isGatewayDownError } from '../dist/services/rate-limit-gate.js'
import { safeFailureMessage } from '../dist/framework/plugins/ai.js'

function statusError(status, message = 'boom') {
  const err = new Error(message)
  err.status = status
  return err
}

test('classifyAiError: 429 / timeout / kosong seperti dulu', () => {
  assert.equal(classifyAiError(statusError(429, '[429]: Rate limit reached (reset after 8s)')).kind, 'rate_limit')
  assert.equal(classifyAiError(new Error('AbortError: timed out')).kind, 'timeout')
  assert.equal(classifyAiError(new Error('EmptyPrimaryModelResponse')).kind, 'empty')
  assert.equal(classifyAiError(new Error('something broke')).kind, 'provider')
})

test('classifyAiError: 502/503/504 -> provider_down', () => {
  for (const status of [502, 503, 504]) {
    assert.equal(classifyAiError(statusError(status)).kind, 'provider_down', String(status))
    const viaCode = new Error('boom')
    viaCode.statusCode = status
    assert.equal(classifyAiError(viaCode).kind, 'provider_down', `statusCode ${status}`)
    const viaResponse = new Error('boom')
    viaResponse.response = { status }
    assert.equal(classifyAiError(viaResponse).kind, 'provider_down', `response.status ${status}`)
  }
  assert.equal(classifyAiError(new Error('Bad Gateway')).kind, 'provider_down')
  assert.equal(classifyAiError(new Error('Service Unavailable')).kind, 'provider_down')
  // "Gateway Timeout" mengandung kata "timeout" sehingga klasifikasi timeout
  // yang menang duluan — itu perilaku benar (timeout memang jenisnya).
  assert.equal(classifyAiError(new Error('Gateway Timeout')).kind, 'timeout')
  assert.equal(isGatewayDownError(new Error('boom')), false)
  assert.equal(classifyAiError(statusError(500, 'boom')).kind, 'provider')
})

test('describeAiError: nama + status + cuplikan 200 karakter', () => {
  const d = describeAiError(statusError(503, 'x'.repeat(500)))
  assert.equal(d.name, 'Error')
  assert.equal(d.status, 503)
  assert.equal(d.messageSnippet.length, 200)
  assert.equal(describeAiError(new Error('plain')).status, undefined)
})

test('safeFailureMessage: provider_down jujur, yang lain tidak berubah', () => {
  assert.match(safeFailureMessage(statusError(503)), /semua jalur sudah dicoba/)
  assert.doesNotMatch(safeFailureMessage(statusError(503)), /pusing/i)
  assert.match(safeFailureMessage(statusError(429, '[429]: Rate limit reached (reset after 8s)')), /Jatah AI lagi habis/)
  assert.match(safeFailureMessage(new Error('AbortError: timed out')), /lambat atau terputus/)
  assert.match(safeFailureMessage(new Error('misteri')), /pusing/i)
})
