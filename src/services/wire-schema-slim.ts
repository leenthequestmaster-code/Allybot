/**
 * Fase 1 token diet — S1 wire-schema serializer (hook H1, desain Neon).
 *
 * Skema tool didefinisikan sebagai Zod (zod v4), dikonversi ke JSON Schema
 * lewat z.toJSONSchema lalu dikirim ke model sebagai inputSchema. JSON
 * Schema hasil konversi membawa banyak boilerplate yang tidak memengaruhi
 * keputusan model (mis. `$schema`, `propertyNames`, batas min/max, dan
 * `additionalProperties: false`) — semuanya tetap divalidasi Zod di
 * executor, jadi aman dihapus dari wire.
 *
 * Aturan strip (per field, rekursif):
 * - hapus `$schema`, `$id`, `title` (root + nested)
 * - hapus `propertyNames`
 * - hapus batas min/max (minLength/maxLength/minItems/maxItems/minimum/
 *   maximum/exclusiveMinimum/exclusiveMaximum) — batas asli disimpan di
 *   boundsCache per tool untuk formatter error
 * - hapus `additionalProperties: false` (aman selama provider tidak
 *   memakai strict mode)
 * - runtuhkan z.record (object tanpa `properties` tapi dengan
 *   `additionalProperties`) menjadi `{"type":"object"}`
 * - unwrap nullable anyOf/oneOf ke cabang non-null; buang `"null"` dari
 *   type array
 * - hapus `default` (executor Zod tetap menerapkan `.default(...)`
 *   saat safeParse)
 * - PERTAHANKAN `enum` + `required` non-kosong (satu-satunya penjaga
 *   nilai diskret dan field wajib di sisi model)
 *
 * Validasi argumen TETAP berjalan: AI SDK tidak memvalidasi argumen
 * terhadap inputSchema jsonSchema() (validate: undefined), jadi
 * executor memanggil safeParse() terhadap skema Zod asli dan
 * mengembalikan pesan INVALID_ARGS ringkas bila tidak valid.
 */
import { jsonSchema } from 'ai'
import { z } from 'zod'

type JsonSchemaNode = Record<string, unknown>

const BOUND_KEYS = new Set([
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
])

export interface FieldBounds {
  readonly min?: number
  readonly max?: number
  readonly options?: readonly (string | number)[]
}

const slimSchemaCache = new Map<string, ReturnType<typeof jsonSchema>>()
const boundsCache = new Map<string, Map<string, FieldBounds>>()

function isObject(value: unknown): value is JsonSchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripNode)
  if (!isObject(node)) return node
  const union = node.anyOf ?? node.oneOf
  if (Array.isArray(union)) {
    const nonNull = union.filter((branch) => !(isObject(branch) && branch.type === 'null'))
    if (nonNull.length === 1) return stripNode(nonNull[0])
    if (nonNull.length > 1) {
      const out: JsonSchemaNode = {}
      for (const [key, value] of Object.entries(node)) {
        if (key === 'anyOf' || key === 'oneOf') continue
        out[key] = stripNode(value)
      }
      out.anyOf = nonNull.map(stripNode)
      return out
    }
  }
  // Bentuk z.record: object tanpa properties tapi dengan
  // additionalProperties (dan/atau propertyNames) — runtuhkan.
  if (node.type === 'object' && !('properties' in node) && ('additionalProperties' in node || 'propertyNames' in node)) {
    return { type: 'object' }
  }
  const out: JsonSchemaNode = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema' || key === '$id' || key === 'title' || key === 'propertyNames' || key === 'default') continue
    if (BOUND_KEYS.has(key)) continue
    if (key === 'additionalProperties' && value === false) continue
    if (key === 'required' && Array.isArray(value) && value.length === 0) continue
    if (key === 'type' && Array.isArray(value)) {
      const filtered = (value as unknown[]).filter((entry) => entry !== 'null')
      if (filtered.length === 1) {
        out.type = filtered[0]
        continue
      }
      if (filtered.length === 0) continue
      out.type = filtered
      continue
    }
    out[key] = stripNode(value)
  }
  return out
}

export function stripWireSchema(schema: unknown): JsonSchemaNode {
  const stripped = stripNode(schema)
  return isObject(stripped) ? stripped : { type: 'object' }
}

// Kumpulkan batas asli (min/max/enum) dari JSON Schema LENGKAP sebelum
// strip, per property top-level — dipakai formatZodErrorForLlm supaya
// pesan error bisa menyebut batas aslinya (mis. "limit must be 1..150").
// Penyederhanaan vs draf Neon: tidak ada boundsMap terpisah — batas
// diambil dari JSON Schema lengkap di sini, dan ZodError hasil safeParse
// juga membawa batas yang dilanggar; keduanya digabungkan di formatter.
function collectBounds(toolName: string, fullSchema: unknown): void {
  const bounds = new Map<string, FieldBounds>()
  if (isObject(fullSchema) && isObject(fullSchema.properties)) {
    for (const [prop, propSchema] of Object.entries(fullSchema.properties)) {
      if (!isObject(propSchema)) continue
      const entry: { min?: number; max?: number; options?: readonly (string | number)[] } = {}
      for (const candidate of [propSchema.minLength, propSchema.minimum, propSchema.minItems]) {
        if (typeof candidate === 'number') entry.min = candidate
      }
      for (const candidate of [propSchema.maxLength, propSchema.maximum, propSchema.maxItems]) {
        if (typeof candidate === 'number') entry.max = candidate
      }
      if (Array.isArray(propSchema.enum)) {
        entry.options = (propSchema.enum as unknown[]).filter(
          (option): option is string | number => typeof option === 'string' || typeof option === 'number',
        )
      }
      if (entry.min !== undefined || entry.max !== undefined || entry.options !== undefined) {
        bounds.set(prop, entry)
      }
    }
  }
  boundsCache.set(toolName, bounds)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getSlimInputSchema(toolName: string, zodSchema: unknown): any {
  const cached = slimSchemaCache.get(toolName)
  if (cached) return cached
  try {
    if (!zodSchema || typeof (zodSchema as { safeParse?: unknown }).safeParse !== 'function') {
      return zodSchema
    }
    const full = z.toJSONSchema(zodSchema as z.ZodType)
    collectBounds(toolName, full)
    const slim = stripWireSchema(full)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wrapped = jsonSchema(slim as any)
    slimSchemaCache.set(toolName, wrapped)
    return wrapped
  } catch {
    return zodSchema
  }
}

function formatIssue(issue: z.ZodIssue, toolName?: string): string {
  const path = issue.path.length > 0 ? issue.path.join('.') : 'argumen'
  const bounds = toolName ? boundsCache.get(toolName)?.get(String(issue.path[0] ?? '')) : undefined
  switch (issue.code) {
    case 'too_big': {
      const maximum = (issue as { maximum?: unknown }).maximum
      const max = typeof maximum === 'number' ? maximum : bounds?.max
      if (bounds?.min !== undefined && max !== undefined) return `${path} must be ${bounds.min}..${max}`
      if (max !== undefined) return `${path} must be <= ${max}`
      return `${path} terlalu besar`
    }
    case 'too_small': {
      const minimum = (issue as { minimum?: unknown }).minimum
      const min = typeof minimum === 'number' ? minimum : bounds?.min
      if (min !== undefined && bounds?.max !== undefined) return `${path} must be ${min}..${bounds.max}`
      if (min !== undefined) return `${path} must be >= ${min}`
      return `${path} terlalu kecil`
    }
    case 'invalid_value': {
      const values = (issue as { values?: unknown }).values
      const options = Array.isArray(values) ? values : bounds?.options
      if (options && options.length > 0) return `${path} must be one of: ${options.join('|')}`
      return `${path} nilainya tidak valid`
    }
    case 'invalid_type': {
      const expected = (issue as { expected?: unknown }).expected
      return typeof expected === 'string' ? `${path} harus bertipe ${expected}` : `${path} tipenya salah`
    }
    default: {
      return issue.message ? `${path}: ${issue.message}` : `${path} tidak valid`
    }
  }
}

export function formatZodErrorForLlm(error: z.ZodError, toolName?: string): string {
  const issues = error.issues.slice(0, 5)
  const parts = issues.map((issue) => formatIssue(issue, toolName))
  const suffix = error.issues.length > 5 ? ` (+${error.issues.length - 5} masalah lain)` : ''
  return `INVALID_ARGS: ${parts.join('; ')}${suffix}. Perbaiki argumen lalu panggil ulang.`
}
