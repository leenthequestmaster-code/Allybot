import type {
  MissionDefinition,
  MissionResponse,
  MissionTransition,
} from './mission.js'
import {
  groupField,
  groupNote,
  renderGroupFrame,
} from '../services/output-templates-group-moderation.js'

export const GROUP_SETUP_MISSION_ID = 'group-setup'

export interface GroupSetupDraft {
  readonly groupJid: string
  readonly updatedBy: string
  readonly rules?: string
  readonly welcome?: string
  readonly leave?: string
  readonly prefix?: string
  readonly language?: 'id' | 'en'
  readonly timezone?: string
  readonly mode?: 'normal' | 'ooc' | 'guide' | 'ic'
  readonly icSubtype?: string
}

export interface GroupSetupGateway {
  apply(draft: GroupSetupDraft): Promise<void> | void
}

export function createGroupSetupMissionDefinition(gateway: GroupSetupGateway): MissionDefinition<GroupSetupDraft, string> {
  const next = (state: string, data: GroupSetupDraft, response: string | MissionResponse): MissionTransition<GroupSetupDraft> => ({
    type: 'transition',
    state,
    data,
    response: typeof response === 'string' ? textResponse(response) : response,
  })

  return {
    id: GROUP_SETUP_MISSION_ID,
    version: 1,
    initialState: 'rules',
    states: {
      rules: {
        onInput: (_context, rawInput) => {
          const value = optionalValue(rawInput)
          if (value === 'invalid') return stay('Aturan tidak boleh kosong. Kirim teks aturan atau ketik `lewati`.')
          return next('welcome', { ..._context.mission.data, ...(value === undefined ? {} : { rules: value }) }, 'Kirim teks pesan sambutan member baru, atau ketik `lewati`.')
        },
      },
      welcome: {
        onInput: (_context, rawInput) => {
          const value = optionalValue(rawInput)
          if (value === 'invalid') return stay('Pesan sambutan tidak boleh kosong. Kirim teks atau ketik `lewati`.')
          return next('leave', { ..._context.mission.data, ...(value === undefined ? {} : { welcome: value }) }, 'Kirim teks pesan perpisahan, atau ketik `lewati`.')
        },
      },
      leave: {
        onInput: (_context, rawInput) => {
          const value = optionalValue(rawInput)
          if (value === 'invalid') return stay('Pesan perpisahan tidak boleh kosong. Kirim teks atau ketik `lewati`.')
          return next('prefix', { ..._context.mission.data, ...(value === undefined ? {} : { leave: value }) }, 'Kirim awalan perintah grup, misalnya `!`, atau ketik `lewati`.')
        },
      },
      prefix: {
        onInput: (_context, rawInput) => {
          const normalized = rawInput.trim()
          if (isSkip(normalized)) return next('language', _context.mission.data, LANGUAGE_PROMPT)
          if (!/^[!#$%&*+./?@~_\-]{1,4}$/.test(normalized)) return stay('Awalan perintah harus terdiri dari 1 sampai 4 simbol, misalnya `!`.')
          return next('language', { ..._context.mission.data, prefix: normalized }, LANGUAGE_PROMPT)
        },
      },
      language: {
        onInput: (_context, rawInput) => {
          const normalized = rawInput.trim().toLowerCase()
          if (isSkip(normalized)) return next('timezone', _context.mission.data, TIMEZONE_PROMPT)
          const language = normalized === 'indonesia' || normalized === 'id'
            ? 'id' as const
            : normalized === 'inggris' || normalized === 'english' || normalized === 'en'
              ? 'en' as const
              : undefined
          if (!language) return stay('Bahasa yang tersedia: `Indonesia` atau `Inggris`.')
          return next('timezone', { ..._context.mission.data, language }, TIMEZONE_PROMPT)
        },
      },
      timezone: {
        onInput: (_context, rawInput) => {
          const normalized = rawInput.trim()
          if (isSkip(normalized)) return next('mode', _context.mission.data, MODE_PROMPT)
          if (!isValidTimezone(normalized)) return stay('Zona waktu tidak valid. Gunakan nama zona waktu, misalnya `Asia/Jakarta`.')
          return next('mode', { ..._context.mission.data, timezone: normalized }, MODE_PROMPT)
        },
      },
      mode: {
        onInput: (_context, rawInput) => {
          const normalized = rawInput.trim().toLowerCase()
          if (isSkip(normalized)) return next('review', _context.mission.data, renderReview(_context.mission.data))
          if (normalized === 'rp' || normalized === 'roleplay' || normalized === 'ic') {
            return next('icsubtype', { ..._context.mission.data, mode: 'ic' }, IC_SUBTYPE_PROMPT)
          }
          if (normalized === 'normal' || normalized === 'umum' || normalized === 'default') {
            return next('review', { ..._context.mission.data, mode: 'normal' }, renderReview({ ..._context.mission.data, mode: 'normal' }))
          }
          if (normalized === 'ooc') {
            return next('review', { ..._context.mission.data, mode: 'ooc' }, renderReview({ ..._context.mission.data, mode: 'ooc' }))
          }
          if (normalized === 'guide' || normalized === 'panduan') {
            return next('review', { ..._context.mission.data, mode: 'guide' }, renderReview({ ..._context.mission.data, mode: 'guide' }))
          }
          return stay('Jenis grup tidak valid. Pilih: `umum`, `ooc`, `panduan`, atau `roleplay`, atau ketik `lewati`.')
        },
      },
      icsubtype: {
        onInput: (_context, rawInput) => {
          const normalized = rawInput.trim().toLowerCase()
          const chosen = isSkip(normalized) ? 'other' : (IC_SUBTYPE_INPUTS[normalized] ?? 'other')
          const updated = { ..._context.mission.data, mode: 'ic' as const, icSubtype: chosen }
          return next('review', updated, renderReview(updated))
        },
      },
      review: {
        onInput: async (_context, rawInput) => {
          const normalized = rawInput.trim().toLowerCase()
          if (normalized === 'cancel' || normalized === 'batalkan') return { type: 'cancel', response: textResponse(renderGroupFrame('Penyiapan Grup Dibatalkan', ['▸ Penyiapan grup dibatalkan. Tidak ada perubahan yang diterapkan.'])) }
          if (normalized !== 'confirm' && normalized !== 'terapkan') return stay('Ketik `terapkan` untuk menerapkan pengaturan atau `batalkan` untuk membatalkan.')
          try {
            await gateway.apply(_context.mission.data)
            return { type: 'complete', response: textResponse(renderGroupFrame('Penyiapan Grup Selesai', ['▸ Penyiapan grup selesai. Pengaturan grup berhasil diterapkan.'], { footer: true })) }
          } catch {
            return { type: 'fail', errorCode: 'group_setup_apply_failed', response: textResponse(renderGroupFrame('Penyiapan Grup Gagal', ['▸ Pengaturan gagal diterapkan. Penyiapan dihentikan agar tidak mengulang perubahan secara tidak aman.'])) }
          }
        },
      },
    },
  }
}

const LANGUAGE_PROMPT = 'Kirim bahasa grup: `Indonesia` atau `Inggris`, atau ketik `lewati`.'
const TIMEZONE_PROMPT = 'Kirim zona waktu, misalnya `Asia/Jakarta`, atau ketik `lewati`.'
const MODE_PROMPT = 'Pilih jenis grup: `umum`, `ooc`, `panduan` (pendaftaran karakter), atau `roleplay`, atau ketik `lewati`.'
const IC_SUBTYPE_PROMPT =
  'Kirim konteks/tempat roleplay: `bank`, `pasar`, `tambang`, `pemancingan`, `penyelaman`, `pengumpulan`, `ruang bawah tanah`, `cerita`, atau `lainnya` (atau ketik `lewati` untuk lainnya).'

/** Pilihan tempat roleplay berbahasa Indonesia -> nilai internal tersimpan. */
const IC_SUBTYPE_INPUTS: Readonly<Record<string, string>> = {
  bank: 'bank',
  pasar: 'market',
  market: 'market',
  tambang: 'miningplace',
  miningplace: 'miningplace',
  pemancingan: 'fishingplace',
  fishingplace: 'fishingplace',
  penyelaman: 'divingplace',
  divingplace: 'divingplace',
  pengumpulan: 'gatheringplace',
  gatheringplace: 'gatheringplace',
  'ruang bawah tanah': 'dungeon',
  dungeon: 'dungeon',
  cerita: 'story_event',
  story_event: 'story_event',
  lainnya: 'other',
  other: 'other',
}

const IC_SUBTYPE_LABELS: Readonly<Record<string, string>> = {
  bank: 'bank',
  market: 'pasar',
  miningplace: 'tambang',
  fishingplace: 'pemancingan',
  divingplace: 'penyelaman',
  gatheringplace: 'pengumpulan',
  dungeon: 'ruang bawah tanah',
  story_event: 'cerita',
  other: 'lainnya',
}

function isSkip(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized === 'skip' || normalized === 'lewati'
}

function optionalValue(rawInput: string): string | undefined | 'invalid' {
  const normalized = rawInput.trim()
  if (isSkip(normalized)) return undefined
  if (!normalized) return 'invalid'
  if (normalized.length > 2_000) return 'invalid'
  return normalized
}

function textResponse(text: string): MissionResponse {
  return { kind: 'text', text }
}

function stay(text: string): MissionTransition<GroupSetupDraft> {
  return { type: 'stay', response: textResponse(text) }
}

function renderReview(draft: GroupSetupDraft): MissionResponse {
  const modeLabel = draft.mode === 'normal'
    ? 'Umum'
    : draft.mode === 'ooc'
      ? 'OOC'
      : draft.mode === 'guide'
        ? 'Panduan'
        : draft.mode === 'ic'
          ? `Roleplay (${IC_SUBTYPE_LABELS[draft.icSubtype ?? 'other'] ?? 'lainnya'})`
          : '(dilewati)'
  return textResponse(renderGroupFrame('Tinjau Penyiapan Grup', [
    groupField('Aturan', draft.rules ?? '(dilewati)'),
    groupField('Pesan sambutan', draft.welcome ?? '(dilewati)'),
    groupField('Pesan perpisahan', draft.leave ?? '(dilewati)'),
    groupField('Awalan perintah', draft.prefix ?? '(dilewati)'),
    groupField('Bahasa', draft.language === 'en' ? 'Inggris' : draft.language === 'id' ? 'Indonesia' : '(dilewati)'),
    groupField('Zona waktu', draft.timezone ?? '(dilewati)'),
    groupField('Jenis grup', modeLabel),
    groupNote('Ketik `terapkan` untuk menerapkan atau `batalkan` untuk membatalkan.'),
  ], { footer: true }))
}

function isValidTimezone(value: string): boolean {
  if (!value || value.length > 64 || /\s/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format()
    return true
  } catch {
    return false
  }
}
