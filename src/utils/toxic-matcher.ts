import { normalizeForToxicDetection } from './text-normalizer.js'

const TOXIC_WORDS: readonly string[] = [
  'kontol', 'memek', 'jembut', 'anjing', 'bangsat', 'babi', 'pantek', 'itil',
  'ngentot', 'bajingan', 'pepek', 'tolol', 'goblok', 'fuck', 'bitch',
  'asshole', 'pussy', 'asu', 'kampret', 'jancok', 'jancuk', 'kimak',
  'pukimak', 'sundal', 'lonte', 'bego', 'idiot', 'shit', 'dick', 'whore',
  'slut', 'bastard', 'motherfucker', 'fucking', 'ngocok', 'coli', 'bokep',
  'sange', 'horny', 'tetek', 'toket', 'peler', 'pler', 'kntl', 'mmk',
  'bangsad', 'keparat', 'tempik',
  // Slur rasial + plesetan vowel-drop-nya. 'niga'/'niger' sengaja ikut
  // diblokir: di konteks grup ini keduanya dipakai sebagai plesetan
  // (terbukti di lapangan 16 Des 2026), sedangkan pemakaian sah sebagai
  // nama negara sangat jarang dan 'nigeria' tetap lolos (token persis).
  // Varian collapse huruf ganda juga membuat 'nigga'->'niga' dan
  // 'nigger'->'niger' tertangkap dari daftar ini.
  'nigger', 'nigga', 'niger', 'niga',
]

// Kata yang juga dicocokkan lewat kerangka konsonan (vowel-drop) supaya
// plesetan seperti tmpk/empik/mpik/mpiks/twempek tertangkap dari kata
// dasarnya. Sengaja opt-in per kata, BUKAN untuk semua TOXIC_WORDS:
// kerangka konsonan kata lain bertabrakan dengan kata normal yang umum
// (kontol~kontrol, sundal~sandal, nigger~ngeri). Tambahkan kata ke sini
// hanya setelah memeriksa tabrakan kata normalnya satu per satu.
const SKELETON_MATCH_WORDS: readonly string[] = ['tempik']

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

function consonantSkeleton(token: string): string {
  return collapseRepeated(token.replace(/[aeiou]/g, ''), 2)
}

function vowelSet(token: string): Set<string> {
  return new Set(token.replace(/[^aeiou]/g, ''))
}

function editDistanceAtMost1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
      continue
    }
    edits++
    if (edits > 1) return false
    if (a.length === b.length) {
      i++
      j++
    } else if (a.length > b.length) {
      i++
    } else {
      j++
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

// Plesetan vowel-drop dari kata dasar: kerangka konsonan token berjarak
// edit <= 1 dari kerangka kata dasar, konsonan terakhir sama, dan vokal
// token hanya boleh memakai vokal kata dasar (atau tanpa vokal sama
// sekali). Syarat vokal + konsonan terakhir inilah yang menyelamatkan
// kata normal berkerangka mirip: tampak/tumpuk/tampik (vokal a/u),
// tempat/tembak/tambak (vokal a, akhiran beda), tempe (akhiran p),
// empuk (vokal u).
function matchesSkeletonVariant(token: string, word: string): boolean {
  // Akhiran -s penekanan/plural plesetan: mpiks -> mpik, tempiks -> tempik.
  const bare = token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token
  if (bare.length < 4) return false
  const tokenSkeleton = consonantSkeleton(bare)
  const wordSkeleton = consonantSkeleton(word)
  if (!tokenSkeleton || tokenSkeleton[tokenSkeleton.length - 1] !== wordSkeleton[wordSkeleton.length - 1]) {
    return false
  }
  if (!editDistanceAtMost1(tokenSkeleton, wordSkeleton)) return false
  const wordVowels = vowelSet(word)
  for (const vowel of vowelSet(bare)) {
    if (!wordVowels.has(vowel)) return false
  }
  return true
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
    for (const word of SKELETON_MATCH_WORDS) {
      for (const token of tokens) {
        if (matchesSkeletonVariant(token, word)) return word
      }
    }
  }
  return undefined
}

export function isToxicText(text: string): boolean {
  return findToxicWord(text) !== undefined
}
