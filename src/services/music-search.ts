/**
 * @module music-search
 * Pure search brain for !play: intent parsing, Unicode-safe normalization,
 * tiered query variants, and candidate scoring. No I/O here — providers and
 * downloads live in music-service.ts, so everything in this file is
 * hermetically testable.
 *
 * Principle (audit 2026-12-15): never NOT_FOUND while a plausible audio
 * candidate exists. Below the confident threshold the best candidate is
 * still delivered, flagged `nearest` so the caption can say so honestly.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export type VersionAttr =
  | 'dj'
  | 'remix'
  | 'live'
  | 'cover'
  | 'instrumental'
  | 'slowed'
  | 'sped-up'
  | 'nightcore'
  | 'karaoke'
  | 'acoustic'
  | '8d'
  | 'loop'

export type IntentKind = 'text' | 'youtube' | 'soundcloud' | 'spotify-track'

export interface ParsedIntent {
  /** Original user input, untouched. */
  raw: string
  kind: IntentKind
  /** Direct-download URL for youtube/soundcloud intents. */
  url?: string
  /** Spotify track id for spotify-track intents. */
  spotifyTrackId?: string
  /** Title hint from quotes / by-pattern / hyphen split, original casing. */
  titleHint?: string
  /** Artist hint from by-pattern / hyphen split, original casing. */
  artistHint?: string
  /** Version attributes the user explicitly asked for (kept, not stripped). */
  requestedVersions: VersionAttr[]
  /** Cleaned query text (noise removed, version words kept). */
  cleanQuery: string
}

export type CandidateSource =
  | 'deezer'
  | 'youtube'
  | 'soundcloud'
  | 'itunes'
  | 'lrclib'
  | 'musicbrainz'
  | 'direct'

export interface MusicCandidate {
  source: CandidateSource
  /** Provider-native id (Deezer SNG_ID, YouTube video id, SC id, ...). */
  id: string
  title: string
  artist: string
  album?: string
  year?: string
  genre?: string
  artworkUrl?: string
  durationMs?: number
  /** Downloadable page URL (youtube/soundcloud/direct). */
  url?: string
  /** Uploader/channel name when different from artist (YouTube/SC). */
  channel?: string
  viewCount?: number
  isrc?: string
  /** Came from YouTube Music search — strong official-catalog signal. */
  viaYtMusic?: boolean
  /** Provider payload kept for the downloader (e.g. Deezer track row). */
  raw?: unknown
}

export interface ScoredCandidate extends MusicCandidate {
  score: number
  /** Human-readable score components, for telemetry/debugging only. */
  reasons: string[]
}

export type Confidence = 'confident' | 'nearest'

/** At/above this score we present the result as the requested song. */
export const CONFIDENT_THRESHOLD = 0.72
/** Valid audio duration window for delivery (30s–12min). */
export const MIN_DURATION_MS = 30_000
export const MAX_DURATION_MS = 12 * 60_000
/** Download ladder size across sources. */
export const MAX_DOWNLOAD_ATTEMPTS = 5

// ─── Normalization ────────────────────────────────────────────────────────────

/**
 * Fold text for comparison: NFKC, lowercase, diacritics folded, every
 * non-letter/non-digit becomes a space. Letters from ALL scripts survive
 * (Japanese/Korean/Arabic titles must not be erased by an ASCII \w regex).
 * The original string is always kept separately by callers.
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokensOf(input: string): string[] {
  const n = normalizeText(input)
  return n ? n.split(' ') : []
}

const NOISE_PHRASES = [
  'official music video',
  'official lyric video',
  'official audio',
  'official video',
  'official mv',
  'music video',
  'lyric video',
  'lyrics video',
  'audio only',
  'lirik lagu',
  'lirik',
  'lyrics',
  'visualizer',
  'remastered',
  'explicit',
]

const NOISE_TOKENS = new Set([
  'official',
  'audio',
  'video',
  'mv',
  'hd',
  '4k',
  'hq',
  'full',
  'version', // handled via version attrs; generic "version" is noise
  'ver',
  'ost',
])

/** Remove distribution noise (official/video/lirik/...) but keep version words. */
export function stripNoise(input: string): string {
  let s = ` ${normalizeText(input)} `
  for (const phrase of NOISE_PHRASES) {
    s = s.split(` ${phrase} `).join(' ')
  }
  return s
    .split(' ')
    .filter((t) => t && !NOISE_TOKENS.has(t))
    .join(' ')
}

// ─── Version attributes ───────────────────────────────────────────────────────

const VERSION_PATTERNS: Array<[VersionAttr, RegExp]> = [
  ['sped-up', /\bsped[\s-]?up\b|\bspedup\b/],
  ['slowed', /\bslowed\b|\bslow\s?reverb\b/],
  ['nightcore', /\bnightcore\b/],
  ['instrumental', /\binstrumental\b|\binstrument\b|\bminus\s?one\b/],
  ['karaoke', /\bkaraoke\b/],
  ['cover', /\bcover\b/],
  ['live', /\blive\b|\bkonser\b|\bconcert\b/],
  ['acoustic', /\bacc?oustic\b|\bakustik\b/],
  ['remix', /\bremix\b|\bmashup\b/],
  ['dj', /\bdj\b|\bjedag\b|\bjedug\b|\bkoplo\b|\bfunkot\b|\bbreakbeat\b|\bbreakfunk\b/],
  ['8d', /\b8d\b/],
  ['loop', /\bloop\b|\b1\s?hour\b|\b1\s?jam\b|\bone\s?hour\b|\bextended\b/],
]

export function detectVersions(input: string): VersionAttr[] {
  const n = normalizeText(input)
  const found: VersionAttr[] = []
  for (const [attr, re] of VERSION_PATTERNS) {
    if (re.test(n)) found.push(attr)
  }
  return found
}

const VERSION_TOKENS = new Set([
  'dj', 'remix', 'mashup', 'live', 'konser', 'concert', 'cover',
  'instrumental', 'instrument', 'karaoke', 'acoustic', 'accoustic',
  'akustik', 'slowed', 'sped', 'up', 'spedup', 'nightcore', '8d',
  'loop', 'hour', 'jam', 'jedag', 'jedug', 'koplo', 'funkot',
  'breakbeat', 'breakfunk', 'reverb', 'extended', 'minus', 'one',
])

/** Tokens that identify the song itself: no noise, no version words. */
export function coreTokens(input: string): string[] {
  return stripNoise(input)
    .split(' ')
    .filter((t) => t && !VERSION_TOKENS.has(t))
}

// ─── Intent parsing ───────────────────────────────────────────────────────────

const YOUTUBE_RE =
  /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/i
const SOUNDCLOUD_RE =
  /(?:https?:\/\/)?(?:www\.|m\.)?soundcloud\.com\/([A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)/i
const SPOTIFY_TRACK_RE = /(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]+)/i

function cleanHint(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/^[-–—:]+|[-–—:]+$/g, '').trim()
}

/**
 * Parse a raw !play argument into an intent: direct URLs, quoted titles,
 * `title by artist` / `"title" dari artist`, hyphen artist-title splits
 * (both directions are kept as query variants), and requested versions.
 */
export function parseIntent(rawInput: string): ParsedIntent {
  const raw = rawInput.trim()

  const yt = raw.match(YOUTUBE_RE)
  if (yt) {
    return {
      raw,
      kind: 'youtube',
      url: `https://www.youtube.com/watch?v=${yt[1]}`,
      requestedVersions: [],
      cleanQuery: raw,
    }
  }
  const sc = raw.match(SOUNDCLOUD_RE)
  if (sc && !/^(discover|stream|search|you|upload|settings)\//i.test(sc[1]!)) {
    return {
      raw,
      kind: 'soundcloud',
      url: `https://soundcloud.com/${sc[1]}`,
      requestedVersions: [],
      cleanQuery: raw,
    }
  }
  const sp = raw.match(SPOTIFY_TRACK_RE)
  if (sp) {
    return {
      raw,
      kind: 'spotify-track',
      spotifyTrackId: sp[1],
      requestedVersions: [],
      cleanQuery: raw,
    }
  }

  const requestedVersions = detectVersions(raw)
  let titleHint: string | undefined
  let artistHint: string | undefined
  let rest = raw

  // Quoted title: "cinta terbaik" by Yovie & Nuno
  const quoted = raw.match(/["“”«]([^"“”»]{2,})["“”»]/) ?? raw.match(/'([^']{2,})'/)
  if (quoted) {
    titleHint = cleanHint(quoted[1]!)
    rest = cleanHint(raw.replace(quoted[0], ' '))
    const byMatch = rest.match(/^(?:by|dari|oleh)\s+(.+)$/i)
    if (byMatch) {
      artistHint = cleanHint(byMatch[1]!)
      rest = ''
    } else if (rest && !/^(by|dari|oleh)$/i.test(rest)) {
      // Unquoted remainder after a quoted title is usually the artist.
      artistHint = cleanHint(rest.replace(/^(?:by|dari|oleh)\s+/i, ''))
      rest = ''
    }
  }

  // title by artist (unquoted)
  if (!titleHint) {
    const byMatch = raw.match(/^(.+?)\s+by\s+(.+)$/i)
    if (byMatch && coreTokens(byMatch[1]!).length > 0) {
      titleHint = cleanHint(byMatch[1]!)
      artistHint = cleanHint(byMatch[2]!)
      rest = ''
    }
  }

  // lagu <title> dari <artist>
  if (!titleHint) {
    const dariMatch = raw.match(/^(?:lagu|song)\s+(.+?)\s+dari\s+(.+)$/i)
    if (dariMatch) {
      titleHint = cleanHint(dariMatch[1]!)
      artistHint = cleanHint(dariMatch[2]!)
      rest = ''
    }
  }

  // Hyphen split: "Artist - Title" (convention) — title/artist hints set,
  // and queryVariants() also tries the reversed reading.
  if (!titleHint && !artistHint) {
    const hyphen = raw.match(/^(.+?)\s+[-–—]\s+(.+)$/)
    if (hyphen) {
      artistHint = cleanHint(hyphen[1]!)
      titleHint = cleanHint(hyphen[2]!)
      rest = ''
    }
  }

  const cleanQuery = cleanHint(
    [titleHint, artistHint].filter(Boolean).join(' ') || rest || raw,
  )

  return {
    raw,
    kind: 'text',
    ...(titleHint ? { titleHint } : {}),
    ...(artistHint ? { artistHint } : {}),
    requestedVersions,
    cleanQuery,
  }
}

/**
 * Tiered query variants, most specific first. Providers try the first
 * variant(s); broader ones exist so a miss on the exact phrasing still
 * fills the candidate pool.
 */
export function queryVariants(intent: ParsedIntent): string[] {
  const variants: string[] = []
  const push = (v?: string) => {
    const t = v?.replace(/\s+/g, ' ').trim()
    if (t && !variants.some((x) => normalizeText(x) === normalizeText(t))) {
      variants.push(t)
    }
  }
  const versionWords = intent.requestedVersions.join(' ')
  const { titleHint, artistHint } = intent

  if (titleHint && artistHint) {
    push(`${artistHint} - ${titleHint}${versionWords ? ` ${versionWords}` : ''}`)
    push(`${titleHint} ${artistHint}`)
    // (Reversed hyphen reading is covered in scoring, where candidate
    // titles are tried both ways; as a search query it normalizes to the
    // same tokens as the line above.)
    push(titleHint)
  } else if (titleHint) {
    push(`${titleHint}${versionWords ? ` ${versionWords}` : ''}`)
    push(titleHint)
  } else {
    push(intent.cleanQuery)
    // Without feat./ft. tails
    push(intent.cleanQuery.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ''))
    // Core-token subset (noise/version words dropped)
    const core = coreTokens(intent.cleanQuery).join(' ')
    push(core)
    // Drop the last token (often the artist in "title artist" phrasing)
    const toks = core.split(' ').filter(Boolean)
    if (toks.length >= 3) push(toks.slice(0, -1).join(' '))
    if (toks.length >= 4) push(toks.slice(0, 2).join(' '))
  }
  return variants.slice(0, 6)
}

/** Canonical cache key: artist|title|requested-versions, folded. */
export function canonicalCacheKey(intent: ParsedIntent): string {
  const title = intent.titleHint ?? intent.cleanQuery
  const artist = intent.artistHint ?? ''
  const versions = [...intent.requestedVersions].sort().join(',')
  return `play:${normalizeText(artist)}|${normalizeText(title)}|${versions}`
}

// ─── Similarity ───────────────────────────────────────────────────────────────

function tokenF1(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const bSet = new Map<string, number>()
  for (const t of b) bSet.set(t, (bSet.get(t) ?? 0) + 1)
  let hits = 0
  for (const t of a) {
    const n = bSet.get(t) ?? 0
    if (n > 0) {
      hits++
      bSet.set(t, n - 1)
    }
  }
  const precision = hits / b.length
  const recall = hits / a.length
  if (precision + recall === 0) return 0
  return (2 * precision * recall) / (precision + recall)
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    prev = cur
  }
  return prev[b.length]!
}

export function editSimilarity(a: string, b: string): number {
  const na = normalizeText(a)
  const nb = normalizeText(b)
  if (!na || !nb) return 0
  const dist = levenshtein(na, nb)
  return Math.max(0, 1 - dist / Math.max(na.length, nb.length))
}

/** Title similarity: token F1 blended with edit distance (typo tolerance). */
export function titleSimilarity(wanted: string, candidateTitle: string): number {
  const wantedTokens = coreTokens(wanted)
  const candTokens = coreTokens(candidateTitle)
  const f1 = tokenF1(wantedTokens, candTokens)
  const edit = editSimilarity(wantedTokens.join(' '), candTokens.join(' '))
  return 0.7 * f1 + 0.3 * edit
}

function artistSimilarity(wantedArtist: string, candidate: MusicCandidate): number {
  const wanted = coreTokens(wantedArtist)
  if (wanted.length === 0) return 0.5
  const haystacks = [candidate.artist, candidate.channel ?? '', candidate.title]
  let best = 0
  for (const h of haystacks) {
    if (!h) continue
    best = Math.max(best, tokenF1(wanted, coreTokens(h)))
    // Full containment of the artist name inside a channel/title counts.
    const normH = ` ${normalizeText(h)} `
    if (normH.includes(` ${normalizeText(wantedArtist)} `)) best = Math.max(best, 0.95)
  }
  return best
}

function durationScore(candidateMs?: number, canonicalMs?: number): number | null {
  if (!candidateMs || !canonicalMs) return null
  const diffSec = Math.abs(candidateMs - canonicalMs) / 1000
  if (diffSec <= 3) return 1
  if (diffSec <= 8) return 0.85
  if (diffSec <= 15) return 0.65
  if (diffSec <= 30) return 0.4
  if (diffSec <= 60) return 0.2
  return 0.05
}

const UNWANTED_PENALTY: Partial<Record<VersionAttr, number>> = {
  cover: 0.22,
  karaoke: 0.3,
  live: 0.16,
  instrumental: 0.2,
  'sped-up': 0.28,
  slowed: 0.28,
  nightcore: 0.3,
  '8d': 0.3,
  loop: 0.35,
  remix: 0.18,
  dj: 0.18,
  acoustic: 0.12,
}

const SOURCE_PRIOR: Record<CandidateSource, number> = {
  deezer: 0.05,
  direct: 0.05,
  youtube: 0.02,
  soundcloud: 0,
  itunes: 0.03,
  lrclib: 0,
  musicbrainz: 0,
}

export function isValidDuration(durationMs?: number): boolean {
  if (durationMs === undefined) return true // unknown: judged after download
  return durationMs >= MIN_DURATION_MS && durationMs <= MAX_DURATION_MS
}

/**
 * Score one audio candidate against the intent (+ canonical metadata when
 * the metadata pool found a confident match). Score is clamped to [0, 1].
 */
export function scoreCandidate(
  intent: ParsedIntent,
  candidate: MusicCandidate,
  canonical?: MusicCandidate,
): ScoredCandidate {
  const reasons: string[] = []

  // What title are we looking for? Hint first, then canonical, then the
  // whole cleaned query minus artist/version tokens.
  const wantedTitle =
    intent.titleHint ??
    canonical?.title ??
    coreTokens(intent.cleanQuery)
      .filter((t) => !coreTokens(intent.artistHint ?? '').includes(t))
      .join(' ')
  const wantedArtist = intent.artistHint ?? canonical?.artist

  // Candidate title often embeds "Artist - Title"; score both readings.
  let titleScore = titleSimilarity(wantedTitle, candidate.title)
  const hyphen = candidate.title.match(/^(.+?)\s+[-–—]\s+(.+)$/)
  if (hyphen) {
    titleScore = Math.max(
      titleScore,
      titleSimilarity(wantedTitle, hyphen[2]!),
      titleSimilarity(wantedTitle, hyphen[1]!),
    )
  }
  // Without a title hint, the query may be "title artist" in any order:
  // also compare against title+artist combined.
  if (!intent.titleHint) {
    titleScore = Math.max(
      titleScore,
      titleSimilarity(intent.cleanQuery, `${candidate.title} ${candidate.artist}`),
      titleSimilarity(intent.cleanQuery, `${candidate.artist} ${candidate.title}`),
    )
  }
  reasons.push(`title=${titleScore.toFixed(2)}`)

  let weighted = titleScore * 0.55
  let weightSum = 0.55

  if (wantedArtist) {
    const aScore = artistSimilarity(wantedArtist, candidate)
    weighted += aScore * 0.25
    weightSum += 0.25
    reasons.push(`artist=${aScore.toFixed(2)}`)
  }

  const dScore = durationScore(candidate.durationMs, canonical?.durationMs)
  if (dScore !== null) {
    weighted += dScore * 0.2
    weightSum += 0.2
    reasons.push(`dur=${dScore.toFixed(2)}`)
  }

  let score = weighted / weightSum

  // Version attributes: penalize unrequested, reward requested. Related
  // attributes travel together ("DJ Remix", "nightcore sped up"): asking
  // for one must not penalize the other.
  const VERSION_GROUPS: VersionAttr[][] = [
    ['dj', 'remix'],
    ['sped-up', 'nightcore'],
  ]
  const isRequested = (v: VersionAttr) =>
    intent.requestedVersions.includes(v) ||
    VERSION_GROUPS.some(
      (g) => g.includes(v) && g.some((x) => intent.requestedVersions.includes(x)),
    )
  const candidateVersions = detectVersions(
    `${candidate.title} ${candidate.artist} ${candidate.channel ?? ''}`,
  )
  let rewarded = false
  for (const v of candidateVersions) {
    if (isRequested(v)) {
      if (!rewarded) {
        score += 0.08
        rewarded = true
      }
      reasons.push(`+req:${v}`)
    } else {
      const penalty = UNWANTED_PENALTY[v] ?? 0.15
      score -= penalty
      reasons.push(`-unreq:${v}`)
    }
  }
  for (const v of intent.requestedVersions) {
    if (!candidateVersions.some((c) => isRequested(c) && (c === v || VERSION_GROUPS.some((g) => g.includes(c) && g.includes(v))))) {
      score -= 0.15
      reasons.push(`-missing:${v}`)
    }
  }

  // Official-channel signals.
  const channel = normalizeText(candidate.channel ?? '')
  const artistNorm = normalizeText(candidate.artist)
  if (channel.endsWith(' topic') || artistNorm.endsWith(' topic')) {
    score += 0.06
    reasons.push('+topic')
  } else if (/\bvevo\b/.test(channel) || /\bofficial\b/.test(channel)) {
    score += 0.05
    reasons.push('+official-channel')
  }
  if (candidate.viaYtMusic) {
    score += 0.04
    reasons.push('+ytmusic')
  }

  // Popularity, weakly.
  if (candidate.viewCount && candidate.viewCount > 0) {
    const boost = Math.min(0.04, Math.log10(candidate.viewCount) / 250)
    score += boost
    reasons.push(`+views=${boost.toFixed(3)}`)
  }

  score += SOURCE_PRIOR[candidate.source]

  if (!isValidDuration(candidate.durationMs)) {
    score -= 0.5
    reasons.push('-duration-out-of-range')
  }

  score = Math.max(0, Math.min(1, score))
  return { ...candidate, score, reasons }
}

export function rankCandidates(
  intent: ParsedIntent,
  candidates: MusicCandidate[],
  canonical?: MusicCandidate,
): ScoredCandidate[] {
  return candidates
    .map((c) => scoreCandidate(intent, c, canonical))
    .sort((a, b) => b.score - a.score)
}

export function confidenceOf(score: number): Confidence {
  return score >= CONFIDENT_THRESHOLD ? 'confident' : 'nearest'
}

/**
 * Pick the canonical metadata record: best-scoring metadata candidate, but
 * only trusted at/above the confident threshold (a wrong canonical would
 * poison duration scoring and enrichment).
 */
export function pickCanonical(
  intent: ParsedIntent,
  metadata: MusicCandidate[],
): ScoredCandidate | undefined {
  if (metadata.length === 0) return undefined
  const ranked = rankCandidates(intent, metadata)
  const best = ranked[0]!
  return best.score >= 0.7 ? best : undefined
}

/** Dedupe by source+id, then by folded title|artist|duration-bucket. */
export function dedupeCandidates(candidates: MusicCandidate[]): MusicCandidate[] {
  const seen = new Set<string>()
  const out: MusicCandidate[] = []
  for (const c of candidates) {
    const idKey = `${c.source}:${c.id}`
    const durBucket = c.durationMs ? Math.round(c.durationMs / 5000) : -1
    const metaKey = `${normalizeText(c.title)}|${normalizeText(c.artist)}|${durBucket}`
    if (seen.has(idKey) || seen.has(metaKey)) continue
    seen.add(idKey)
    seen.add(metaKey)
    out.push(c)
  }
  return out
}

/**
 * Choose the download ladder: top candidates, at most 3 per source in the
 * first pass so one broken source cannot eat the whole ladder.
 */
export function selectLadder(
  ranked: ScoredCandidate[],
  max: number = MAX_DOWNLOAD_ATTEMPTS,
): ScoredCandidate[] {
  const ladder: ScoredCandidate[] = []
  const perSource = new Map<string, number>()
  for (const c of ranked) {
    if (ladder.length >= max) break
    const n = perSource.get(c.source) ?? 0
    if (n >= 3) continue
    perSource.set(c.source, n + 1)
    ladder.push(c)
  }
  if (ladder.length < max) {
    for (const c of ranked) {
      if (ladder.length >= max) break
      if (!ladder.includes(c)) ladder.push(c)
    }
  }
  return ladder
}

/** Parse provider durations: seconds number, "m:ss", "h:mm:ss", ms number. */
export function parseDurationMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Heuristic: > 10000 is already milliseconds.
    return value > 10_000 ? Math.round(value) : Math.round(value * 1000)
  }
  if (typeof value === 'string') {
    const parts = value.trim().split(':').map(Number)
    if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => Number.isFinite(p))) {
      const sec = parts.reduce((acc, p) => acc * 60 + p, 0)
      if (sec > 0) return sec * 1000
    }
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) return parseDurationMs(n)
  }
  return undefined
}
