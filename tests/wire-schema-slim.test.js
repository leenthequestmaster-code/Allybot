import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { stripWireSchema, formatZodErrorForLlm, getSlimInputSchema } from '../dist/services/wire-schema-slim.js'

// Fixture yang meniru bentuk run_sandbox_compute (satu-satunya tool
// dengan z.record + batas min/max + enum + default di wire-nya).
const sandboxLike = z.object({
  mode: z.enum(['eval', 'dice', 'table']),
  iterations: z.number().int().min(1).max(10000),
  variables: z.record(z.string(), z.union([z.string(), z.number()])),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).max(50),
  note: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(150).default(150),
})

test('S1: stripWireSchema menghapus boilerplate tapi mempertahankan enum + required', () => {
  const slim = stripWireSchema(z.toJSONSchema(sandboxLike))
  const raw = JSON.stringify(slim)
  assert.ok(!raw.includes('$schema'), 'masih ada $schema')
  assert.ok(!raw.includes('propertyNames'), 'masih ada propertyNames')
  assert.ok(!raw.includes('additionalProperties'), 'masih ada additionalProperties')
  assert.ok(!raw.includes('minLength') && !raw.includes('maxLength'), 'masih ada batas panjang')
  assert.ok(!raw.includes('minimum') && !raw.includes('maximum'), 'masih ada batas angka')
  assert.ok(!raw.includes('maxItems') && !raw.includes('minItems'), 'masih ada batas array')
  assert.ok(!raw.includes('"default"'), 'masih ada default')
  assert.ok(raw.includes('"enum":["eval","dice","table"]'), 'enum hilang')
  assert.ok(Array.isArray(slim.required) && slim.required.includes('mode'), 'required mode hilang')
  assert.ok(Array.isArray(slim.required) && slim.required.includes('iterations'), 'required iterations hilang')
})

test('S1: z.record runtuh menjadi {"type":"object"}', () => {
  const slim = stripWireSchema(z.toJSONSchema(sandboxLike))
  assert.deepEqual(slim.properties.variables, { type: 'object' })
  assert.equal(slim.properties.rows.items.type, 'object')
  assert.ok(!('additionalProperties' in slim.properties.rows.items), 'rows.items masih punya additionalProperties')
})

test('S1: getSlimInputSchema di-cache per tool dan fail-open untuk non-zod', () => {
  const a = getSlimInputSchema('test-tool-cache', sandboxLike)
  const b = getSlimInputSchema('test-tool-cache', sandboxLike)
  assert.equal(a, b)
  assert.equal(getSlimInputSchema('test-tool-non-zod', null), null)
  assert.equal(getSlimInputSchema('test-tool-non-zod-2', 42), 42)
})

test('S1: argumen ilegal menghasilkan INVALID_ARGS ringkas yang menyebut batas asli', () => {
  getSlimInputSchema('test-tool-errors', sandboxLike) // isi boundsCache
  const bad = sandboxLike.safeParse({ mode: 'invalid', iterations: 50000, limit: 0 })
  assert.equal(bad.success, false)
  const msg = formatZodErrorForLlm(bad.error, 'test-tool-errors')
  assert.match(msg, /^INVALID_ARGS: /)
  assert.match(msg, /iterations must be 1\.\.10000/)
  assert.match(msg, /mode must be one of: eval\|dice\|table/)
  assert.match(msg, /limit must be 1\.\.150/)
  assert.match(msg, /Perbaiki argumen lalu panggil ulang\./)
  assert.ok(msg.length < 300, 'pesan harus ringkas, dapat: ' + msg.length)
})
