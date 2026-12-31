import { z } from 'zod'
import type {
  DndActionParserInput,
  DndAiAdapters,
  DndNarratorInput,
  DndParsedIntent,
} from './types.js'
import { createOpenAiCompatibleTransport, type AiTransport } from '../../ai-handler.js'
import { sanitizeAiOutput } from '../output-sanitizer.js'

const parsedIntentSchema = z.discriminatedUnion('jenis', [
  z
    .object({
      jenis: z.literal('usulan'),
      aksi_id: z.string().min(1).max(64),
      sasaran_id: z.string().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      jenis: z.literal('pertanyaan'),
      topik: z.string().min(1).max(120).optional(),
    })
    .strict(),
  z
    .object({
      jenis: z.literal('ambigu'),
      kandidat: z.array(z.string().min(1).max(64)).max(5).optional(),
    })
    .strict(),
  z
    .object({
      jenis: z.literal('tidak_dikenali'),
    })
    .strict(),
])

const narratorOutputSchema = z
  .object({
    narasi: z.string().min(1).max(1_200),
  })
  .strict()

export const DEFAULT_DND_AI_TIMEOUT_MS = 5_000

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('dnd_ai_timeout')), timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Validates AI parser JSON strictly against schema and currently legal public options.
 * Rejects unknown keys, illegal action IDs, illegal targets, or malformed payloads.
 */
export function validateParsedIntent(
  raw: unknown,
  input: DndActionParserInput,
): DndParsedIntent {
  let candidate = raw
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate)
    } catch {
      return { jenis: 'tidak_dikenali' }
    }
  }
  const checked = parsedIntentSchema.safeParse(candidate)
  if (!checked.success) return { jenis: 'tidak_dikenali' }
  const intent = checked.data
  if (intent.jenis !== 'usulan') return intent

  const opt = input.legalOptions.find((o) => o.aksi_id === intent.aksi_id)
  if (!opt) return { jenis: 'tidak_dikenali' }

  if (opt.sasaran && opt.sasaran.length > 0) {
    if (!intent.sasaran_id) {
      return { jenis: 'ambigu', kandidat: opt.sasaran.map((s) => s.id) }
    }
    const validTarget = opt.sasaran.some((s) => s.id === intent.sasaran_id)
    if (!validTarget) return { jenis: 'tidak_dikenali' }
  } else if (intent.sasaran_id) {
    return { jenis: 'tidak_dikenali' }
  }

  return intent
}

/**
 * Validates AI narrator output against forbidden secret/fabrication terms and strips leaks.
 * Returns undefined whenever the narrator output must fall back to the deterministic template.
 */
export function validateNarratorOutput(
  raw: unknown,
  input: DndNarratorInput,
): string | undefined {
  let text: string | undefined
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed = narratorOutputSchema.safeParse(JSON.parse(trimmed))
        if (!parsed.success) return undefined
        text = parsed.data.narasi.trim()
      } catch {
        return undefined
      }
    } else {
      text = trimmed
    }
  } else if (raw && typeof raw === 'object') {
    const parsed = narratorOutputSchema.safeParse(raw)
    if (!parsed.success) return undefined
    text = parsed.data.narasi.trim()
  }
  if (!text || text.length > 1_200) return undefined

  const sanitized = sanitizeAiOutput(text)
  if (sanitized.redactedCount > 0) return undefined

  const lower = text.toLowerCase()
  for (const forbidden of input.forbiddenTerms) {
    const needle = forbidden.trim().toLowerCase()
    if (needle.length >= 3 && lower.includes(needle)) {
      return undefined
    }
  }
  // Ensure narrator doesn't hallucinate kuitansi drop if kuitansi isn't in the saved public facts
  const factsJoined = `${input.publicFacts.join(' ')} ${input.templateText}`.toLowerCase()
  if (lower.includes('kuitansi') && !factsJoined.includes('kuitansi')) {
    return undefined
  }
  // Ensure narrator doesn't claim arbitrary dice/HP/level mutations contradicting template numbers
  const diceClaim = /\b(?:hp|level|fajar|curiga)\s*(?:jadi|menjadi|=|\+|\-)\s*\d+/i
  if (diceClaim.test(text) && !diceClaim.test(input.templateText)) {
    return undefined
  }
  return text
}

/**
 * Deterministic minimal local matcher when AI parser is OFF.
 * Matches only clear questions or unambiguous full option labels / action IDs — never loose substring guesses.
 */
export function matchLocalIntent(input: DndActionParserInput): DndParsedIntent {
  const raw = input.text.trim()
  if (!raw) return { jenis: 'tidak_dikenali' }
  const lower = raw.toLowerCase().replace(/[.!]+$/, '').trim()

  if (lower.endsWith('?') || /^(?:kalau|bagaimana|gimana|apa|bisa gak|bisa nggak|boleh gak)\b/.test(lower)) {
    return { jenis: 'pertanyaan', topik: lower.slice(0, 80) }
  }

  // Exact action_id match
  const byId = input.legalOptions.find((o) => o.aksi_id === lower)
  if (byId) {
    if (byId.sasaran && byId.sasaran.length > 1) {
      return { jenis: 'ambigu', kandidat: byId.sasaran.map((s) => s.id) }
    }
    return {
      jenis: 'usulan',
      aksi_id: byId.aksi_id,
      ...(byId.sasaran && byId.sasaran.length === 1 ? { sasaran_id: byId.sasaran[0]!.id } : {}),
    }
  }

  // Explicit document disambiguation check (F05): "ajukan dokumen" without specifying surat/kuitansi
  const ajukan = input.legalOptions.find((o) => o.aksi_id === 'ajukan_dokumen')
  if (ajukan && (lower === 'ajukan dokumen' || lower === 'serahkan dokumen')) {
    if (ajukan.sasaran && ajukan.sasaran.length > 1) {
      return { jenis: 'ambigu', kandidat: ajukan.sasaran.map((s) => s.id) }
    }
    if (ajukan.sasaran && ajukan.sasaran.length === 1) {
      return { jenis: 'usulan', aksi_id: 'ajukan_dokumen', sasaran_id: ajukan.sasaran[0]!.id }
    }
  }

  // Exact clean label matches for common unambiguous phrases
  const exactPhrases: ReadonlyArray<readonly [string, string, string?]> = [
    ['menyelinap ke perahu', 'menyelinap'],
    ['minta izin membawa obat', 'minta_izin'],
    ['minta izin', 'minta_izin'],
    ['angkat gerobak', 'angkat_gerobak'],
    ['periksa dermaga', 'periksa_dermaga'],
    ['apungkan peti', 'apungkan_peti'],
    ['buat rakit', 'apungkan_peti'],
    ['tunjukkan kuitansi', 'tunjukkan_kuitansi_laga'],
    ['tunjukkan kuitansi', 'tunjukkan_kuitansi_tenang'],
    ['bujuk mundur', 'bujuk_mundur'],
    ['ajukan surat', 'ajukan_dokumen', 'surat'],
    ['ajukan kuitansi', 'ajukan_dokumen', 'kuitansi'],
    ['antar surat', 'antar_surat'],
    ['salin piagam', 'salin_piagam'],
    ['jemput mira', 'jemput_mira'],
    ['jemput tabib mira', 'jemput_mira'],
    ['bujuk pencatat', 'bujuk_pencatat'],
    ['lindungi warga', 'lindungi_warga'],
    ['bayar utang', 'bayar_utang'],
    ['lewat', 'lewat'],
    ['bertahan', 'bertahan'],
    ['kabur', 'kabur'],
    ['amankan obat', 'amankan_obat'],
  ]
  for (const [phrase, actionId, targetId] of exactPhrases) {
    if (lower !== phrase) continue
    const opt = input.legalOptions.find((o) => o.aksi_id === actionId)
    if (!opt) continue
    if (targetId && opt.sasaran?.some((s) => s.id === targetId)) {
      return { jenis: 'usulan', aksi_id: actionId, sasaran_id: targetId }
    }
    if (!targetId && !opt.sasaran?.length) {
      return { jenis: 'usulan', aksi_id: actionId }
    }
    if (!targetId && opt.sasaran?.length === 1) {
      return { jenis: 'usulan', aksi_id: actionId, sasaran_id: opt.sasaran[0]!.id }
    }
    if (!targetId && opt.sasaran && opt.sasaran.length > 1) {
      return { jenis: 'ambigu', kandidat: opt.sasaran.map((s) => s.id) }
    }
  }

  return { jenis: 'tidak_dikenali' }
}

export async function runDndParser(
  adapters: DndAiAdapters,
  input: DndActionParserInput,
  timeoutMs = DEFAULT_DND_AI_TIMEOUT_MS,
): Promise<DndParsedIntent> {
  if (!adapters.parserEnabled || !adapters.parseAction) {
    return matchLocalIntent(input)
  }
  try {
    const raw = await withTimeout(adapters.parseAction(input, timeoutMs), timeoutMs)
    return validateParsedIntent(raw, input)
  } catch {
    return matchLocalIntent(input)
  }
}

export async function runDndNarrator(
  adapters: DndAiAdapters,
  input: DndNarratorInput,
  timeoutMs = DEFAULT_DND_AI_TIMEOUT_MS,
): Promise<string> {
  if (!adapters.narratorEnabled || !adapters.narrateResult) {
    return input.templateText
  }
  try {
    const raw = await withTimeout(adapters.narrateResult(input, timeoutMs), timeoutMs)
    return validateNarratorOutput(raw, input) ?? input.templateText
  } catch {
    return input.templateText
  }
}

/**
 * Optional adapter wiring reusing Allybot's existing OpenAI-compatible transport (`src/ai-handler.ts`).
 * Never contacts any provider when both switches are false.
 */
export function createOpenAiCompatibleDndAdapters(options: {
  readonly parserEnabled: boolean
  readonly narratorEnabled: boolean
  readonly baseUrl?: string
  readonly model?: string
  readonly apiKey?: string
  readonly transport?: AiTransport
}): DndAiAdapters {
  const anyEnabled = options.parserEnabled || options.narratorEnabled
  const transport =
    anyEnabled && (options.transport || (options.apiKey && options.baseUrl && options.model))
      ? (options.transport ??
        createOpenAiCompatibleTransport({
          apiKey: options.apiKey!,
          baseUrl: options.baseUrl!,
        }))
      : undefined
  const model = options.model ?? process.env.AI_MODEL ?? 'gpt-4o-mini'

  return {
    parserEnabled: options.parserEnabled && Boolean(transport),
    narratorEnabled: options.narratorEnabled && Boolean(transport),
    ...(options.parserEnabled && transport
      ? {
          parseAction: async (input) => {
            const res = await transport({
              model,
              systemPrompt:
                'Kamu penerjemah aksi D&D. Balas HANYA JSON ketat tanpa teks tambahan: {"jenis":"usulan","aksi_id":"...","sasaran_id":"..."} atau {"jenis":"pertanyaan"} atau {"jenis":"ambigu","kandidat":[...]} atau {"jenis":"tidak_dikenali"}. Pilih hanya dari opsi legal yang diberikan. Jangan mengarang angka, dadu, HP, hadiah, atau ID.',
              userMessage: JSON.stringify({
                bahasa: input.language,
                fase: input.phase,
                konteks_publik: input.publicContext,
                opsi_legal: input.legalOptions,
                pesan: input.text,
              }),
            })
            return res.content ?? ''
          },
        }
      : {}),
    ...(options.narratorEnabled && transport
      ? {
          narrateResult: async (input) => {
            const res = await transport({
              model,
              systemPrompt:
                'Kamu narator D&D berbahasa Indonesia. Balas HANYA JSON ketat {"narasi":"..."}. Gunakan HANYA fakta publik tersimpan. Jangan menambah fakta baru, jangan menulis angka mekanis berbeda, dan jangan pernah menyebut istilah terlarang.',
              userMessage: JSON.stringify({
                mode: input.mode,
                suasana: input.mood,
                fakta_publik: input.publicFacts,
                templat: input.templateText,
              }),
            })
            return res.content ?? ''
          },
        }
      : {}),
  }
}
