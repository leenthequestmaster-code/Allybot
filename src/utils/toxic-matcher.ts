import { normalizeForToxicDetection } from './text-normalizer.js'

const TOXIC_WORDS: readonly string[] = [
  'kontol', 'memek', 'jembut', 'anjing', 'bangsat', 'babi', 'pantek', 'itil',
  'ngentot', 'bajingan', 'pepek', 'tolol', 'goblok', 'fuck', 'bitch',
  'asshole', 'pussy', 'asu', 'kampret', 'jancok', 'jancuk', 'kimak',
  'pukimak', 'sundal', 'lonte', 'bego', 'idiot', 'shit', 'dick', 'whore',
  'slut', 'bastard', 'motherfucker', 'fucking', 'ngocok', 'coli', 'bokep',
  'sange', 'horny', 'tetek', 'toket', 'peler', 'pler', 'kntl', 'mmk',
  'bangsad', 'keparat',
]

const SAFE_PHRASES: readonly RegExp[] = [
  /\banjing\s+laut\b/gi,
  /\bbabi\s+hutan\b/gi,
  /\bbabi\s+panggang\b/gi,
  /\bbabi\s+guling\b/gi,
  /\bbabi\s+ngepek\b/gi,
  /\bpussycat\b/gi,
  /\bbitchin\b/gi,
  /\btai\s+chi\b/gi,
  /\basu\s+laut\b/gi,
]

function collapseRepeated(text: string, minRun: number): string {
  return text.replace(new RegExp(`(.)\\1{${minRun - 1},}`, 'g'), '$1')
}

function variants(normalized: string): string[] {
  const set = new Set<string>([normalized])
  set.add(collapseRepeated(normalized, 3))
  set.add(collapseRepeated(normalized, 2))
  return [...set]
}

export function findToxicWord(text: string): string | undefined {
  if (!text) return undefined
  const normalized = normalizeForToxicDetection(text)
  if (!normalized) return undefined
  let filtered = normalized
  for (const safe of SAFE_PHRASES) filtered = filtered.replace(safe, ' ')
  for (const variant of variants(filtered)) {
    const tokens = variant.split(/[^a-z0-9]+/).filter(Boolean)
    const tokenSet = new Set(tokens)
    for (const word of TOXIC_WORDS) {
      if (word.length <= 5) {
        if (tokenSet.has(word)) return word
      } else if (tokenSet.has(word) || variant.includes(word)) {
        return word
      }
    }
  }
  return undefined
}

export function isToxicText(text: string): boolean {
  return findToxicWord(text) !== undefined
}
