import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

export type ToxicMode = 'disabled' | 'normal' | 'strict'

export interface ToxicDiscourseModelData {
  readonly version: string
  readonly trainedAt: string
  readonly trainingSamples: number
  readonly bias: number
  readonly thresholds: {
    readonly normal: number
    readonly strict: number
  }
  readonly weights: Record<string, number>
}

export interface ToxicClassificationResult {
  readonly decision: 'toxic' | 'safe'
  readonly reason: 'policy_disabled' | 'empty' | 'discourse_model_toxic' | 'discourse_model_safe'
  readonly probability: number
  readonly threshold: number
}

const MAX_TEXT_LENGTH = 8_000
const NGRAM_CHAR_CAP = 1_000
const SLIDING_WINDOW_WORDS = 6
const SLIDING_WINDOW_STRIDE = 3
const SLIDING_WINDOW_MAX_CHUNKS = 16
const ONLINE_LEARNING_RATE = 0.22
const ONLINE_L2 = 1e-4

const LEET_MAP: Record<string, string> = {
  '4': 'a', '@': 'a',
  '3': 'e',
  '1': 'i', '!': 'i', '|': 'i',
  '0': 'o',
  '5': 's', '$': 's',
  '7': 't',
  '8': 'b',
}

const WORD_RE = /[a-z0-9]+/g
const UPPER_RE = /[A-Z]/g
const ALPHA_RE = /[A-Za-z]/g
const LEET_CHAR_RE = /[0134578@$]/g
const LEET_MIX_RE = /[a-z][0134578@$]|[0134578@$][a-z]/
const PUNCT_OBF_RE = /(?:[a-z][._-]){2,}[a-z]/
const DIALOGUE_QUOTE_RE = /["“「『][^"”」』\n]{6,}["”」』]/u

function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-Math.min(z, 30)))
  const ez = Math.exp(Math.max(z, -30))
  return ez / (1 + ez)
}

function foldUnicode(text: string): string {
  // NFKD folds fancy Unicode math/bold/italic fonts (e.g. 𝐚𝐧𝐣𝐢𝐧𝐠 -> anjing) and strips combining marks
  return text.normalize('NFKD').replace(/\p{Mn}/gu, '')
}

function translateLeet(token: string): string {
  let out = ''
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i]
    out += LEET_MAP[ch] ?? ch
  }
  return out
}

function normalizeToxicViews(text: string): {
  raw: string
  normText: string
  tokens: string[]
  hasSpacedEvasion: boolean
} {
  const raw = foldUnicode(text).replace(/\r\n?/gu, '\n').trim()
  const lower = raw.toLowerCase()
  const rawTokens = lower.match(/[a-z0-9@$!|._-]+/g) ?? []
  const normTokens: string[] = []

  for (const tok of rawTokens) {
    const stripped = tok.replace(/[._-]+/g, '')
    if (!stripped) continue
    const folded = translateLeet(stripped)
    const collapsed = folded.replace(/(.)\1{2,}/g, '$1$1')
    const stem = folded.replace(/(.)\1+/g, '$1')
    normTokens.push(collapsed)
    if (stem !== collapsed && stem.length >= 3) {
      normTokens.push(stem)
    }
  }

  // Space-evasion reconstruction: detect 3+ single-char tokens separated by spaces ("a n j i n g")
  const rawWords = lower.match(/[a-z0-9@$!|]+/g) ?? []
  const spacedJoined: string[] = []
  let i = 0
  while (i < rawWords.length) {
    if (rawWords[i].length === 1) {
      let run = rawWords[i]
      let j = i + 1
      while (j < rawWords.length && rawWords[j].length === 1) {
        run += rawWords[j]
        j += 1
      }
      if (run.length >= 3) {
        spacedJoined.push(translateLeet(run).replace(/(.)\1+/g, '$1'))
      }
      i = j
    } else {
      i += 1
    }
  }

  const allTokens = normTokens.concat(spacedJoined)
  const normText = allTokens.join(' ').slice(0, NGRAM_CHAR_CAP)
  return { raw, normText, tokens: allTokens, hasSpacedEvasion: spacedJoined.length > 0 }
}

export function extractToxicFeatures(text: string): Map<string, number> {
  const { raw, normText, tokens, hasSpacedEvasion } = normalizeToxicViews(text)
  const lower = raw.toLowerCase()
  const alphaCnt = raw.match(ALPHA_RE)?.length ?? 0
  const upperCnt = raw.match(UPPER_RE)?.length ?? 0
  let exclCnt = 0
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '!') exclCnt += 1
  }
  const leetCnt = raw.match(LEET_CHAR_RE)?.length ?? 0
  const hasLeetWord = LEET_MIX_RE.test(lower) ? 1 : 0
  const isRpFramed = raw.startsWith('>') || DIALOGUE_QUOTE_RE.test(raw) ? 1 : 0

  const feats = new Map<string, number>([
    ['$log_len', Math.min(1, Math.log1p(raw.length) / Math.log1p(400))],
    ['$log_words', Math.min(1, Math.log1p(tokens.length) / Math.log1p(60))],
    ['$upper_ratio', alphaCnt >= 4 ? upperCnt / alphaCnt : 0],
    ['$excl_ratio', Math.min(1, exclCnt / Math.max(1, tokens.length))],
    ['$leet_ratio', Math.min(1, leetCnt / Math.max(1, raw.length))],
    ['$has_leet_word', hasLeetWord],
    ['$has_spaced_evasion', hasSpacedEvasion ? 1 : 0],
    ['$is_short', tokens.length <= 4 ? 1 : 0],
    ['$is_rp_framed', isRpFramed],
    ['$punct_obfuscation', PUNCT_OBF_RE.test(lower) ? 1 : 0],
  ])

  const padded = ` ${normText} `
  const cGrams = new Set<string>()
  for (const n of [3, 4] as const) {
    for (let i = 0; i <= padded.length - n; i += 1) {
      const g = padded.slice(i, i + n)
      if (g.trim().length > 0) cGrams.add(`c${n}:${g}`)
    }
  }

  const uniqWords = new Set<string>()
  for (const w of normText.match(WORD_RE) ?? []) {
    if (w.length >= 2) uniqWords.add(w)
  }

  const sparseNorm = Math.sqrt(Math.max(1, cGrams.size + uniqWords.size))
  const cWeight = 1 / sparseNorm
  const wWeight = 1.8 / sparseNorm

  for (const g of cGrams) feats.set(g, cWeight)
  for (const w of uniqWords) feats.set(`w:${w}`, wWeight)

  return feats
}

function defaultModelPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const distAsset = path.resolve(here, '../assets/toxic-discourse-model.json')
  if (fs.existsSync(distAsset)) return distAsset
  return path.resolve(here, '../../assets/toxic-discourse-model.json')
}

export class ToxicDiscourseEngine {
  private bias = 0
  private thresholds = { normal: 0.80, strict: 0.65 }
  private readonly weights = new Map<string, number>()
  private db: Database.Database | null = null
  private loaded = false

  constructor(
    private readonly modelPath: string = defaultModelPath(),
    private readonly feedbackDbPath?: string,
  ) {}

  initialize(): void {
    if (this.loaded) return
    if (fs.existsSync(this.modelPath)) {
      const raw = JSON.parse(fs.readFileSync(this.modelPath, 'utf-8')) as ToxicDiscourseModelData
      this.bias = Number(raw.bias ?? 0)
      if (raw.thresholds) {
        this.thresholds = {
          normal: Number(raw.thresholds.normal ?? 0.80),
          strict: Number(raw.thresholds.strict ?? 0.65),
        }
      }
      this.weights.clear()
      for (const [k, v] of Object.entries(raw.weights ?? {})) {
        this.weights.set(k, v)
      }
    }

    if (this.feedbackDbPath) {
      fs.mkdirSync(path.dirname(this.feedbackDbPath), { recursive: true })
      this.db = new Database(this.feedbackDbPath)
      this.db.pragma('journal_mode = WAL')
      this.db.pragma('synchronous = NORMAL')
      this.db.pragma('busy_timeout = 5000')
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS toxic_training_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          label INTEGER NOT NULL CHECK (label IN (0, 1)),
          text TEXT NOT NULL,
          actor_jid TEXT,
          created_at INTEGER NOT NULL
        );
      `)
      const rows = this.db
        .prepare('SELECT label, text FROM toxic_training_samples ORDER BY id ASC')
        .all() as Array<{ label: 0 | 1; text: string }>
      for (const row of rows) {
        this.applyOnlineUpdate(row.text, row.label)
      }
    }

    this.loaded = true
  }

  shutdown(): void {
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }

  private scoreSingle(text: string): number {
    const feats = extractToxicFeatures(text)
    let z = this.bias
    for (const [k, v] of feats) {
      const w = this.weights.get(k)
      if (w !== undefined) z += w * v
    }
    return sigmoid(z)
  }

  /**
   * Scores full text AND uses 6-word sliding-window max-pooling on longer sentences (>8 words)
   * so obfuscated profanity hidden inside long paragraphs is never diluted by L2 normalization.
   */
  score(text: string): number {
    if (!this.loaded) this.initialize()
    const bounded = text.slice(0, MAX_TEXT_LENGTH).trim()
    if (!bounded) return 0

    let maxP = this.scoreSingle(bounded)
    if (maxP >= 0.95) return maxP

    const words = bounded.split(/\s+/).filter(Boolean)
    if (words.length <= 8) return maxP

    let chunks = 0
    for (let i = 0; i < words.length && chunks < SLIDING_WINDOW_MAX_CHUNKS; i += SLIDING_WINDOW_STRIDE) {
      const slice = words.slice(i, i + SLIDING_WINDOW_WORDS).join(' ')
      const p = this.scoreSingle(slice)
      if (p > maxP) maxP = p
      if (maxP >= 0.95) break
      chunks += 1
    }
    return maxP
  }

  classify(text: string, mode: ToxicMode = 'normal'): ToxicClassificationResult {
    if (mode === 'disabled') {
      return { decision: 'safe', reason: 'policy_disabled', probability: 0, threshold: 1 }
    }
    const trimmed = text.trim()
    if (!trimmed) {
      return { decision: 'safe', reason: 'empty', probability: 0, threshold: 1 }
    }
    const threshold = mode === 'strict' ? this.thresholds.strict : this.thresholds.normal
    const probability = this.score(trimmed)
    if (probability >= threshold) {
      return { decision: 'toxic', reason: 'discourse_model_toxic', probability, threshold }
    }
    return { decision: 'safe', reason: 'discourse_model_safe', probability, threshold }
  }

  /**
   * Online SGD learning: immediately updates weights in RAM & persists feedback to SQLite.
   * Used by admin commands `!marktoxic` (label=1) and `!marksafe` (label=0).
   */
  recordFeedback(text: string, label: 0 | 1, actorJid?: string): { before: number; after: number } {
    if (!this.loaded) this.initialize()
    const trimmed = text.trim().slice(0, MAX_TEXT_LENGTH)
    const before = this.score(trimmed)
    for (let step = 0; step < 3; step += 1) {
      this.applyOnlineUpdate(trimmed, label)
    }
    if (this.db) {
      this.db
        .prepare('INSERT INTO toxic_training_samples (label, text, actor_jid, created_at) VALUES (?, ?, ?, ?)')
        .run(label, trimmed, actorJid ?? null, Date.now())
    }
    const after = this.score(trimmed)
    return { before, after }
  }

  private applyOnlineUpdate(text: string, label: 0 | 1): void {
    const feats = extractToxicFeatures(text)
    let z = this.bias
    for (const [k, v] of feats) {
      const w = this.weights.get(k)
      if (w !== undefined) z += w * v
    }
    const err = label - sigmoid(z)
    this.bias += ONLINE_LEARNING_RATE * err
    for (const [k, v] of feats) {
      const cur = this.weights.get(k) ?? 0
      this.weights.set(k, cur + ONLINE_LEARNING_RATE * (err * v - ONLINE_L2 * cur))
    }
  }
}

let sharedEngine: ToxicDiscourseEngine | null = null

export function getSharedToxicDiscourseEngine(modelPath?: string, feedbackDbPath?: string): ToxicDiscourseEngine {
  if (!sharedEngine) {
    sharedEngine = new ToxicDiscourseEngine(modelPath, feedbackDbPath)
    sharedEngine.initialize()
  }
  return sharedEngine
}