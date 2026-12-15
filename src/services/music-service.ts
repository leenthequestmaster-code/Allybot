// @ts-ignore — gerdur-core ships CJS types in an ESM-first project; skipLibCheck covers this
import {
  initDeezerApi,
  searchMusic,
  getTrackInfo,
  downloadTrackBuffer,
  getLyrics,
  DeezerError,
} from 'gerdur-core'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, writeFileSync, mkdirSync } from 'fs'
import { readdir, readFile, unlink } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash, randomUUID } from 'crypto'
import * as mm from 'music-metadata'
import type { Config } from './music-config.js'
import * as cache from './music-cache.js'
import * as circuit from './music-circuit.js'
import {
  enrichAudioBuffer,
  searchItunesMetadata,
  cleanSearchQuery,
} from './music-enricher.js'
import {
  parseIntent,
  queryVariants,
  canonicalCacheKey,
  dedupeCandidates,
  rankCandidates,
  pickCanonical,
  selectLadder,
  confidenceOf,
  isValidDuration,
  parseDurationMs,
  type ParsedIntent,
  type MusicCandidate,
  type ScoredCandidate,
  type Confidence,
} from './music-search.js'

const execFileAsync = promisify(execFile)

// ─── Init ─────────────────────────────────────────────────────────────────────

let _initialized = false
let _deezerReady = false

export async function initMusic(config: Config): Promise<void> {
  if (_initialized) return
  _initialized = true
  mkdirSync(resolve(process.cwd(), 'data/cache/audio'), { recursive: true })
  cache.restoreMeta()
  cache.startGCInterval(config)
  try {
    await initDeezerApi(config.deezer_arl)
    _deezerReady = true
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[music-service] initDeezerApi failed (plugin still loaded):', msg)
  }
}

async function ensureDeezerReady(config: Config): Promise<void> {
  if (_deezerReady) return
  await initDeezerApi(config.deezer_arl)
  _deezerReady = true
}

// ─── Error codes ──────────────────────────────────────────────────────────────

export class MusicError extends Error {
  constructor(
    public readonly code:
      | 'ARL_EXPIRED'
      | 'REGION_LOCKED'
      | 'NOT_FOUND'
      | 'DOWNLOAD_FAILED'
      | 'CIRCUIT_OPEN',
    message: string,
  ) {
    super(message)
    this.name = 'MusicError'
  }
}

function classifyDeezerError(e: unknown): MusicError {
  if (e instanceof DeezerError) {
    const keys = e.keys ?? []
    const msg = e.message ?? ''
    if (
      keys.some((k: string) =>
        ['VALID_TOKEN_REQUIRED', 'USER_TOKEN_EMPTY', 'INVALID_TOKEN'].includes(k),
      ) ||
      msg.toLowerCase().includes('token')
    ) {
      return new MusicError('ARL_EXPIRED', `Deezer ARL expired: ${msg}`)
    }
    if (
      keys.some((k: string) => ['GEOBLOCKED', 'GEO_BLOCKED'].includes(k)) ||
      msg.toLowerCase().includes('geo')
    ) {
      return new MusicError('REGION_LOCKED', `Track region-locked: ${msg}`)
    }
  }
  return new MusicError('DOWNLOAD_FAILED', String(e))
}

// ─── Telemetry (per stage, no JID / no credentials) ──────────────────────────

function logStage(event: string, fields: Record<string, unknown>): void {
  try {
    console.info(`[music-search] ${JSON.stringify({ event, ...fields })}`)
  } catch {
    // telemetry must never break the pipeline
  }
}

function errName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e
}

/** Short stderr/message tail for telemetry (yt-dlp failures are opaque otherwise). */
function errDetail(e: unknown): string {
  const stderr = (e as any)?.stderr
  const text =
    typeof stderr === 'string' && stderr.trim()
      ? stderr.trim().split('\n').slice(-2).join(' ')
      : e instanceof Error
        ? e.message
        : String(e)
  return text.slice(0, 200)
}

// ─── Small helpers ────────────────────────────────────────────────────────────

/** Race a promise against a timeout; underlying work may finish in background. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms),
    ),
  ])
}

const PIPELINE_BUDGET_MS = 85_000 // plugin cuts at 90s; keep headroom to reply

interface Deadline {
  startedAt: number
  remaining(): number
}

function makeDeadline(): Deadline {
  const startedAt = Date.now()
  return {
    startedAt,
    remaining: () => Math.max(0, PIPELINE_BUDGET_MS - (Date.now() - startedAt)),
  }
}

export interface SearchResult {
  trackName: string
  artist: string
  album: string
  year?: string
  genre?: string
  coverUrl?: string
  filePath: string
  lyrics?: string
  syncedLyrics?: string
  durationMs: number
  /** 'nearest' = best available version, caption must say so honestly. */
  confidence: Confidence
  score?: number
}

// ─── Providers: metadata pool ─────────────────────────────────────────────────

async function searchLrclibMetadata(
  query: string,
  timeoutMs = 7_000,
): Promise<MusicCandidate[]> {
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    )
    if (!res.ok) return []
    const data: any = await res.json()
    if (!Array.isArray(data)) return []
    return data
      .filter((item: any) => item?.trackName)
      .slice(0, 10)
      .map((item: any): MusicCandidate => ({
        source: 'lrclib',
        id: String(item.id ?? `${item.artistName}:${item.trackName}`),
        title: String(item.trackName),
        artist: String(item.artistName || 'Unknown Artist'),
        album: item.albumName ? String(item.albumName) : undefined,
        durationMs: parseDurationMs(item.duration),
      }))
  } catch {
    return []
  }
}

async function searchMusicBrainzMetadata(
  intent: ParsedIntent,
  timeoutMs = 7_000,
): Promise<MusicCandidate[]> {
  try {
    const esc = (s: string) => s.replace(/["\\]/g, ' ').trim()
    const q =
      intent.titleHint && intent.artistHint
        ? `recording:"${esc(intent.titleHint)}" AND artist:"${esc(intent.artistHint)}"`
        : esc(intent.cleanQuery)
    const url =
      `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}` +
      `&fmt=json&limit=10`
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'Allybot/1.0 (music metadata search)' },
    })
    if (!res.ok) return []
    const data: any = await res.json()
    if (!Array.isArray(data.recordings)) return []
    return data.recordings
      .filter((r: any) => r?.title)
      .map((r: any): MusicCandidate => ({
        source: 'musicbrainz',
        id: String(r.id ?? r.title),
        title: String(r.title),
        artist: String(
          r['artist-credit']?.map((c: any) => c.name).filter(Boolean).join(', ') ||
            'Unknown Artist',
        ),
        album: r.releases?.[0]?.title ? String(r.releases[0].title) : undefined,
        year: r['first-release-date']
          ? String(r['first-release-date']).slice(0, 4)
          : undefined,
        durationMs: parseDurationMs(r.length),
        isrc: Array.isArray(r.isrcs) ? r.isrcs[0] : undefined,
      }))
  } catch {
    return []
  }
}

// ─── Providers: audio pool ────────────────────────────────────────────────────

interface DeezerPoolResult {
  candidates: MusicCandidate[]
  error?: MusicError
}

async function searchDeezerPool(
  variants: string[],
  config: Config,
): Promise<DeezerPoolResult> {
  if (circuit.isOpen()) {
    logStage('pool', { source: 'deezer', skipped: 'circuit-open' })
    return { candidates: [] }
  }
  try {
    await withTimeout(ensureDeezerReady(config), 8_000, 'deezer-init')
  } catch (e) {
    circuit.trip()
    return { candidates: [], error: classifyDeezerError(e) }
  }
  // First variant always; second variant too when it is a different phrasing
  // (title+artist vs artist-title), so the pool is not hostage to word order.
  const queries = variants.slice(0, 2)
  const settled = await Promise.allSettled(
    queries.map((q) => withTimeout(searchMusic(q, ['TRACK'], 10), 8_000, 'deezer-search')),
  )
  const candidates: MusicCandidate[] = []
  let lastError: MusicError | undefined
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      circuit.probe()
      const tracks = r.value?.TRACK?.data ?? []
      for (const t of tracks) {
        candidates.push({
          source: 'deezer',
          id: String(t.SNG_ID),
          title: String(t.SNG_TITLE),
          artist: String(t.ART_NAME),
          album: t.ALB_TITLE ? String(t.ALB_TITLE) : undefined,
          durationMs: parseDurationMs(Number(t.DURATION)),
          raw: t,
        })
      }
    } else {
      circuit.trip()
      lastError = classifyDeezerError(r.reason)
    }
  }
  if (lastError?.code === 'ARL_EXPIRED') {
    circuit.notifyOwner(config.owners, () => {})
  }
  return { candidates: dedupeCandidates(candidates), error: lastError }
}

function ytDlpProxy(): string | undefined {
  return process.env.YTDLP_PROXY?.trim() || undefined
}

async function runYtDlpJsonLines(
  target: string,
  timeoutMs: number,
  extraArgs: string[] = [],
): Promise<any[]> {
  const args = [
    '--flat-playlist',
    '--dump-json',
    '--no-warnings',
    '--js-runtimes',
    'node',
    ...(ytDlpProxy() ? ['--proxy', ytDlpProxy()!] : []),
    ...extraArgs,
    target,
  ]
  const { stdout } = await execFileAsync('yt-dlp', args, {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  })
  const out: any[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      // partial line from a killed process — skip
    }
  }
  return out
}

async function searchYouTubePool(query: string): Promise<MusicCandidate[]> {
  const [ytSearch, ytMusic] = await Promise.allSettled([
    runYtDlpJsonLines(`ytsearch10:${query}`, 20_000),
    runYtDlpJsonLines(
      `https://music.youtube.com/search?q=${encodeURIComponent(query)}`,
      20_000,
      ['--playlist-items', '1:5'],
    ),
  ])
  const candidates: MusicCandidate[] = []
  const pushAll = (rows: any[], viaYtMusic: boolean) => {
    for (const v of rows) {
      const id = String(v.id || '')
      if (!id || !v.title) continue
      candidates.push({
        source: 'youtube',
        id,
        title: String(v.title),
        artist: String(v.channel || v.uploader || v.artist || 'YouTube'),
        channel: v.channel || v.uploader ? String(v.channel || v.uploader) : undefined,
        durationMs: parseDurationMs(v.duration),
        url: `https://www.youtube.com/watch?v=${id}`,
        viewCount: typeof v.view_count === 'number' ? v.view_count : undefined,
        viaYtMusic: viaYtMusic || undefined,
      })
    }
  }
  if (ytSearch.status === 'fulfilled') pushAll(ytSearch.value, false)
  else logStage('pool-error', { source: 'youtube', error: errName(ytSearch.reason) })
  if (ytMusic.status === 'fulfilled') pushAll(ytMusic.value, true)
  else logStage('pool-error', { source: 'youtube-music', error: errName(ytMusic.reason) })

  // youtube-sr fallback only when yt-dlp produced nothing at all.
  if (candidates.length === 0) {
    try {
      const { searchYouTube } = await import('./downloader/adapters/youtube-search.js')
      const results = await withTimeout(searchYouTube(query), 15_000, 'youtube-sr')
      for (const r of results) {
        if (!r.url) continue
        candidates.push({
          source: 'youtube',
          id: r.url,
          title: r.title,
          artist: r.channel || 'YouTube',
          channel: r.channel,
          durationMs: parseDurationMs(r.duration),
          url: r.url,
        })
      }
    } catch (e) {
      logStage('pool-error', { source: 'youtube-sr', error: errName(e) })
    }
  }
  return dedupeCandidates(candidates)
}

async function searchSoundCloudPool(query: string): Promise<MusicCandidate[]> {
  try {
    const rows = await runYtDlpJsonLines(`scsearch10:${query}`, 20_000)
    const candidates: MusicCandidate[] = []
    for (const v of rows) {
      const url = v.webpage_url || v.url
      if (!url || !v.title) continue
      candidates.push({
        source: 'soundcloud',
        id: String(v.id || url),
        title: String(v.title),
        artist: String(v.uploader || 'SoundCloud'),
        channel: v.uploader ? String(v.uploader) : undefined,
        durationMs: parseDurationMs(v.duration),
        url: String(url),
        viewCount: typeof v.view_count === 'number' ? v.view_count : undefined,
        artworkUrl: Array.isArray(v.thumbnails) ? v.thumbnails.at(-1)?.url : undefined,
      })
    }
    return dedupeCandidates(candidates)
  } catch (e) {
    logStage('pool-error', { source: 'soundcloud', error: errName(e) })
    return []
  }
}

// ─── Downloaders ──────────────────────────────────────────────────────────────

async function downloadDeezerCandidate(
  candidate: MusicCandidate,
  timeoutMs: number,
): Promise<Buffer> {
  const info = await withTimeout(getTrackInfo(candidate.id), 10_000, 'deezer-info')
  let lastError: unknown = null
  for (const quality of [9, 3, 1]) {
    try {
      const buf = await withTimeout(
        downloadTrackBuffer(info, quality),
        Math.max(5_000, timeoutMs),
        'deezer-download',
      )
      if (buf && buf.length >= 10_000) return buf
      lastError = new Error('deezer buffer too small')
    } catch (e) {
      lastError = e
    }
  }
  throw lastError ?? new Error('deezer download failed')
}

async function downloadViaYtDlp(url: string, timeoutMs: number): Promise<Buffer> {
  const tmpId = `play_${Date.now()}_${randomUUID().slice(0, 8)}`
  const tmpOut = join(tmpdir(), `${tmpId}.%(ext)s`)
  const attempt = async (proxy: string | undefined) => {
    const args = [
      '--no-warnings',
      '--no-playlist',
      '--js-runtimes',
      'node',
      ...(proxy ? ['--proxy', proxy] : []),
      '-f',
      'ba/b',
      '-x',
      '--audio-format',
      'm4a',
      '--max-filesize',
      '30M',
      '-o',
      tmpOut,
      url,
    ]
    await execFileAsync('yt-dlp', args, { timeout: timeoutMs })
  }
  try {
    try {
      await attempt(ytDlpProxy())
    } catch (e) {
      if (!ytDlpProxy()) throw e
      await attempt(undefined)
    }
    const files = await readdir(tmpdir())
    const match = files.find((f) => f.startsWith(tmpId))
    if (!match) throw new Error('yt-dlp produced no file')
    const buffer = await readFile(join(tmpdir(), match))
    if (buffer.length < 10_000) throw new Error('yt-dlp buffer too small')
    return buffer
  } finally {
    const files = await readdir(tmpdir()).catch(() => [] as string[])
    for (const f of files) {
      if (f.startsWith(tmpId)) await unlink(join(tmpdir(), f)).catch(() => {})
    }
  }
}

async function downloadSoundCloudViaScdl(url: string): Promise<Buffer> {
  const { default: SoundCloud } = await import('@zibot/scdl')
  const sc = new SoundCloud()
  await sc.init()
  const stream = await sc.downloadTrack(url)
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new Error('soundcloud stream unavailable')
  }
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const buffer = Buffer.concat(chunks)
  if (buffer.length < 10_000) throw new Error('soundcloud buffer too small')
  return buffer
}

async function downloadCandidate(
  candidate: ScoredCandidate,
  timeoutMs: number,
): Promise<Buffer> {
  if (candidate.source === 'deezer') {
    return downloadDeezerCandidate(candidate, timeoutMs)
  }
  if (!candidate.url) throw new Error(`candidate ${candidate.source} has no url`)
  try {
    return await downloadViaYtDlp(candidate.url, timeoutMs)
  } catch (e) {
    if (candidate.source === 'soundcloud') {
      return withTimeout(
        downloadSoundCloudViaScdl(candidate.url),
        Math.max(5_000, timeoutMs),
        'soundcloud-download',
      )
    }
    throw e
  }
}

/** Probe real audio duration; null when unparseable (enrichment re-checks). */
async function probeDurationMs(buffer: Buffer): Promise<number | null> {
  try {
    const parsed = await mm.parseBuffer(buffer)
    if (parsed.format.duration && parsed.format.duration > 0) {
      return Math.round(parsed.format.duration * 1000)
    }
  } catch {
    // fall through
  }
  return null
}

// ─── Spotify track link → text intent ─────────────────────────────────────────

async function resolveSpotifyTrackIntent(
  intent: ParsedIntent,
): Promise<ParsedIntent | null> {
  try {
    const resp = await fetch(`https://open.spotify.com/track/${intent.spotifyTrackId}`, {
      headers: {
        'User-Agent':
          'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      },
      signal: AbortSignal.timeout(5_000),
    })
    if (!resp.ok) return null
    const html = await resp.text()
    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/i)?.[1]
    const ogDesc = html.match(/<meta property="og:description" content="([^"]+)"/i)?.[1]
    if (!ogTitle) return null
    const artist = ogDesc ? ogDesc.split(' · ')[0] : ''
    const text = artist ? `${artist} - ${ogTitle}` : ogTitle
    return { ...parseIntent(text), raw: intent.raw }
  } catch {
    return null
  }
}

// ─── Direct URL (YouTube / SoundCloud) ────────────────────────────────────────

async function fetchDirectCandidate(intent: ParsedIntent): Promise<MusicCandidate | null> {
  try {
    const rows = await runYtDlpJsonLines(intent.url!, 20_000, ['--no-playlist'])
    const v = rows[0]
    if (!v?.title) return null
    return {
      source: 'direct',
      id: String(v.id || intent.url),
      title: String(v.title),
      artist: String(v.channel || v.uploader || v.artist || 'Unknown Artist'),
      channel: v.channel || v.uploader ? String(v.channel || v.uploader) : undefined,
      album: v.album ? String(v.album) : undefined,
      durationMs: parseDurationMs(v.duration),
      url: intent.url,
      artworkUrl: Array.isArray(v.thumbnails) ? v.thumbnails.at(-1)?.url : undefined,
    }
  } catch (e) {
    logStage('pool-error', { source: 'direct-info', error: errName(e) })
    return null
  }
}

// ─── Main pipeline ────────────────────────────────────────────────────────────

function cachedResult(
  query: string,
  config: Config,
): SearchResult | null {
  const track = cache.getCachedTrack(query, config)
  if (!track) return null
  const cached = cache.getCachedById(String(track.SNG_ID), config)
  if (!cached || !existsSync(cached.filePath)) return null
  return {
    trackName: track.SNG_TITLE,
    artist: track.ART_NAME,
    album: track.ALB_TITLE,
    year: (track as any).YEAR,
    genre: (track as any).GENRE,
    coverUrl: (track as any).COVER_URL,
    filePath: cached.filePath,
    lyrics: cached.lyrics,
    syncedLyrics: cached.syncedLyrics,
    durationMs: Number(track.DURATION) * 1000,
    confidence: ((track as any).CONFIDENCE as Confidence) || 'confident',
  }
}

export async function searchAndDownload(
  query: string,
  _tier: string,
  config: Config,
): Promise<SearchResult> {
  const deadline = makeDeadline()
  const rawQuery = query.trim()
  let intent = parseIntent(rawQuery)
  logStage('intent', {
    kind: intent.kind,
    query: rawQuery.slice(0, 80),
    title: intent.titleHint,
    artist: intent.artistHint,
    versions: intent.requestedVersions,
  })

  if (intent.kind === 'spotify-track') {
    const resolved = await resolveSpotifyTrackIntent(intent)
    if (!resolved) {
      throw new MusicError('NOT_FOUND', 'Link Spotify itu tidak bisa dibaca.')
    }
    intent = resolved
    logStage('intent-resolved', { title: intent.titleHint, artist: intent.artistHint })
  }

  const canonicalKey = canonicalCacheKey(intent)

  // Positive cache (raw + canonical alias), then negative cache.
  const hit = cachedResult(rawQuery, config) ?? cachedResult(canonicalKey, config)
  if (hit) {
    logStage('cache-hit', { track: hit.trackName, confidence: hit.confidence })
    return hit
  }
  if (cache.isNegative(rawQuery, config) || cache.isNegative(canonicalKey, config)) {
    logStage('negative-cache-hit', { query: rawQuery.slice(0, 80) })
    throw new MusicError('NOT_FOUND', `Lagu "${rawQuery}" tidak ditemukan.`)
  }

  const variants = queryVariants(intent)
  let directCandidate: MusicCandidate | null = null
  let searchIntent = intent

  if (intent.kind === 'youtube' || intent.kind === 'soundcloud') {
    directCandidate = await fetchDirectCandidate(intent)
    if (directCandidate) {
      // Search pools by the real title so canonical metadata + fallbacks exist.
      searchIntent = {
        ...parseIntent(`${directCandidate.artist} - ${directCandidate.title}`),
        raw: rawQuery,
      }
    }
  }
  const searchVariants = directCandidate ? queryVariants(searchIntent) : variants
  const primaryQuery = searchVariants[0] ?? searchIntent.cleanQuery

  // ── Pools in parallel: metadata (≤~8s) + audio ───────────────────────────
  const deezerPromise = searchDeezerPool(searchVariants, config)
  const itunesPromise = searchItunesMetadata(primaryQuery, 7_000)
  const lrclibPromise = searchLrclibMetadata(primaryQuery)
  const musicBrainzPromise = searchMusicBrainzMetadata(searchIntent)
  const youtubePromise = searchYouTubePool(primaryQuery)
  const soundcloudPromise = searchSoundCloudPool(primaryQuery)

  const [deezer, itunes, lrclibMeta, mbMeta] = await Promise.all([
    deezerPromise,
    itunesPromise,
    lrclibPromise,
    musicBrainzPromise,
  ])
  const metadataPool = [...itunes, ...lrclibMeta, ...mbMeta, ...deezer.candidates]
  const canonical = pickCanonical(searchIntent, metadataPool)
  logStage('metadata-pool', {
    itunes: itunes.length,
    lrclib: lrclibMeta.length,
    musicbrainz: mbMeta.length,
    deezer: deezer.candidates.length,
    canonical: canonical
      ? { title: canonical.title, artist: canonical.artist, score: +canonical.score.toFixed(3) }
      : null,
    elapsedMs: Date.now() - deadline.startedAt,
  })

  let [youtube, soundcloud] = await Promise.all([youtubePromise, soundcloudPromise])
  let audioPool = dedupeCandidates([
    ...(directCandidate ? [directCandidate] : []),
    ...deezer.candidates,
    ...youtube,
    ...soundcloud,
  ])
  logStage('audio-pool', {
    deezer: deezer.candidates.length,
    youtube: youtube.length,
    soundcloud: soundcloud.length,
    direct: directCandidate ? 1 : 0,
    total: audioPool.length,
    elapsedMs: Date.now() - deadline.startedAt,
  })

  let ranked = rankCandidates(searchIntent, audioPool, canonical)

  // ── Tiered second wave: pool empty or nothing plausible yet ─────────────
  const bestScore = ranked[0]?.score ?? 0
  // Also wave-2 when the non-YouTube pool is thin: YouTube downloads from
  // this server frequently hit bot checks, so Deezer/SoundCloud depth is
  // what actually decides success.
  const nonYoutubeDepth = deezer.candidates.length + soundcloud.length
  if (
    (audioPool.length === 0 || bestScore < 0.35 || nonYoutubeDepth < 3) &&
    searchVariants.length > 1 &&
    deadline.remaining() > 30_000
  ) {
    const wave2Query = searchVariants[searchVariants.length - 1]!
    if (wave2Query !== primaryQuery) {
      logStage('pool-wave2', { query: wave2Query.slice(0, 80), bestScore: +bestScore.toFixed(3) })
      const [dz2, yt2, sc2] = await Promise.all([
        searchDeezerPool([wave2Query], config),
        searchYouTubePool(wave2Query),
        searchSoundCloudPool(wave2Query),
      ])
      audioPool = dedupeCandidates([
        ...audioPool,
        ...dz2.candidates,
        ...yt2,
        ...sc2,
      ])
      ranked = rankCandidates(searchIntent, audioPool, canonical)
      logStage('audio-pool-wave2', {
        total: audioPool.length,
        bestScore: +(ranked[0]?.score ?? 0).toFixed(3),
        elapsedMs: Date.now() - deadline.startedAt,
      })
    }
  }

  if (audioPool.length === 0) {
    // NOT_FOUND only when every pool is truly empty.
    cache.setNegative(rawQuery)
    cache.setNegative(canonicalKey)
    cache.persistMeta()
    logStage('not-found', { query: rawQuery.slice(0, 80), elapsedMs: Date.now() - deadline.startedAt })
    if (deezer.error?.code === 'ARL_EXPIRED') throw deezer.error
    throw new MusicError('NOT_FOUND', `Lagu "${rawQuery}" tidak ditemukan.`)
  }

  // Direct URL goes first regardless of score — the user pointed at it.
  if (directCandidate) {
    ranked.sort((a, b) =>
      a.source === 'direct' ? -1 : b.source === 'direct' ? 1 : b.score - a.score,
    )
  }

  const ladder = selectLadder(ranked, 12).filter((c) => isValidDuration(c.durationMs))
  logStage('ranked', {
    top: ranked.slice(0, 5).map((c) => ({
      source: c.source,
      title: c.title.slice(0, 60),
      score: +c.score.toFixed(3),
      reasons: c.reasons,
    })),
    ladder: Math.min(ladder.length, 5),
    reserve: ladder.length,
  })

  if (ladder.length === 0) {
    throw new MusicError(
      'DOWNLOAD_FAILED',
      'Versi yang ketemu durasinya di luar batas (30 detik–12 menit).',
    )
  }

  // ── Download ladder: max 5 attempts across sources. The reserve list is
  // longer: a source that fails twice is skipped and the next ranked
  // candidate takes its place instead of burning attempts identically.
  let lastError: unknown = null
  let attempts = 0
  const sourceFails = new Map<string, number>()
  for (const candidate of ladder) {
    if (attempts >= 5) break
    if ((sourceFails.get(candidate.source) ?? 0) >= 2) {
      logStage('ladder-skip-source', { source: candidate.source, title: candidate.title.slice(0, 60) })
      continue
    }
    const index = attempts
    attempts++
    const remaining = deadline.remaining()
    if (remaining < 8_000) {
      logStage('ladder-deadline', { attempt: index, remainingMs: remaining })
      break
    }
    // Reserve time for enrichment on the winning candidate.
    const attemptTimeout = Math.max(5_000, Math.min(35_000, remaining - 12_000))
    const attemptStart = Date.now()
    try {
      // Already-cached audio for this exact candidate?
      const cacheId =
        candidate.source === 'deezer'
          ? candidate.id
          : `fb_${createHash('sha1').update(`${candidate.source}:${candidate.id}`).digest('hex').slice(0, 12)}`
      const existing = cache.getCachedById(cacheId, config)
      if (existing && existsSync(existing.filePath)) {
        logStage('candidate-cache-hit', { source: candidate.source, title: candidate.title.slice(0, 60) })
        const track: any = existing.track
        return {
          trackName: track.SNG_TITLE,
          artist: track.ART_NAME,
          album: track.ALB_TITLE,
          year: track.YEAR,
          genre: track.GENRE,
          coverUrl: track.COVER_URL,
          filePath: existing.filePath,
          lyrics: existing.lyrics,
          syncedLyrics: existing.syncedLyrics,
          durationMs: Number(track.DURATION) * 1000,
          confidence: confidenceOf(candidate.score),
          score: candidate.score,
        }
      }

      const buffer = await downloadCandidate(candidate, attemptTimeout)
      const probedMs = await probeDurationMs(buffer)
      if (probedMs !== null && !isValidDuration(probedMs)) {
        throw new Error(`audio duration ${Math.round(probedMs / 1000)}s out of range`)
      }
      logStage('download-ok', {
        attempt: index,
        source: candidate.source,
        title: candidate.title.slice(0, 60),
        score: +candidate.score.toFixed(3),
        bytes: buffer.length,
        durationMs: probedMs ?? candidate.durationMs,
        elapsedMs: Date.now() - attemptStart,
      })

      // Deezer lyrics first when available; enrichment falls back to LRCLIB.
      let deezerLyrics: string | undefined
      let deezerSynced: string | undefined
      if (candidate.source === 'deezer') {
        try {
          const l = await withTimeout(getLyrics(candidate.id), 4_000, 'deezer-lyrics')
          if (l?.LYRICS_TEXT) {
            deezerLyrics = l.LYRICS_TEXT
            if (l.LYRICS_SYNC_JSON?.length) {
              deezerSynced = l.LYRICS_SYNC_JSON.map(
                (line: any) => `${line.lrc_timestamp} ${line.line}`,
              ).join('\n')
            }
          }
        } catch {
          // lyrics are best-effort
        }
      }

      const confidence = confidenceOf(candidate.score)
      const useCanonical = Boolean(canonical) && confidence === 'confident'
      let candidateArtist = candidate.artist.replace(/\s*-\s*Topic$/i, '').trim()
      let candidateTitle = cleanSearchQuery(candidate.title) || candidate.title
      // "Artist - Title" upload titles: split so the caption shows the
      // song title, not the whole upload string, and prefer the embedded
      // artist over an uploader name when they differ.
      const hyphenSplit = candidateTitle.match(/^(.+?)\s+-\s+(.+)$/)
      if (hyphenSplit) {
        const leftMatchesArtist =
          searchIntent.artistHint &&
          hyphenSplit[1]!
            .toLowerCase()
            .includes(searchIntent.artistHint.toLowerCase().split(' ')[0]!)
        if (leftMatchesArtist || candidate.source === 'direct') {
          candidateTitle = hyphenSplit[2]!.trim()
          candidateArtist = hyphenSplit[1]!.trim()
        }
      }
      const enriched = await enrichAudioBuffer({
        query: `${searchIntent.artistHint ?? candidateArtist} - ${searchIntent.titleHint ?? candidate.title}`,
        rawAudio: buffer,
        canonicalHint: useCanonical
          ? {
              title: cleanSearchQuery(canonical!.title) || canonical!.title,
              artist: canonical!.artist,
              album:
                canonical!.album && canonical!.album !== canonical!.title
                  ? canonical!.album
                  : candidate.album ?? 'Single',
              year: canonical!.year,
              genre: canonical!.genre,
              artworkUrl: canonical!.artworkUrl ?? candidate.artworkUrl,
              durationMs: probedMs ?? candidate.durationMs ?? canonical!.durationMs,
            }
          : {
              title: candidateTitle,
              artist: candidateArtist,
              album: candidate.album ?? 'Single',
              year: candidate.year,
              genre: candidate.genre,
              artworkUrl: candidate.artworkUrl,
              durationMs: probedMs ?? candidate.durationMs,
            },
        explicitLyrics: deezerLyrics,
        lyricsTimeoutMs: Math.max(2_000, Math.min(4_000, deadline.remaining() - 6_000)),
      })

      if (!isValidDuration(enriched.durationMs)) {
        throw new Error(
          `enriched duration ${Math.round(enriched.durationMs / 1000)}s out of range`,
        )
      }

      const filePath = cache.audioPathFor(cacheId)
      writeFileSync(filePath, enriched.buffer)

      const pseudoTrack: any = {
        SNG_ID: cacheId,
        SNG_TITLE: enriched.title,
        ART_NAME: enriched.artist,
        ALB_TITLE: enriched.album,
        YEAR: enriched.year,
        GENRE: enriched.genre,
        COVER_URL: enriched.coverUrl,
        DURATION: String(Math.round(enriched.durationMs / 1000)),
        CONFIDENCE: confidence,
      }
      cache.setCachedById(cacheId, {
        track: pseudoTrack,
        lyrics: enriched.lyrics || deezerLyrics,
        syncedLyrics: enriched.syncedLyrics || deezerSynced,
        filePath,
      })
      cache.setCachedTrackAliases(
        [rawQuery, canonicalKey, `${enriched.artist} - ${enriched.title}`],
        pseudoTrack,
      )
      cache.clearNegative(rawQuery)
      cache.clearNegative(canonicalKey)
      cache.persistMeta()

      logStage('success', {
        source: candidate.source,
        title: enriched.title.slice(0, 60),
        artist: enriched.artist.slice(0, 60),
        score: +candidate.score.toFixed(3),
        confidence,
        attempt: index,
        elapsedMs: Date.now() - deadline.startedAt,
      })

      return {
        trackName: enriched.title,
        artist: enriched.artist,
        album: enriched.album,
        year: enriched.year,
        genre: enriched.genre,
        coverUrl: enriched.coverUrl,
        filePath,
        lyrics: enriched.lyrics || deezerLyrics,
        syncedLyrics: enriched.syncedLyrics || deezerSynced,
        durationMs: enriched.durationMs,
        confidence,
        score: candidate.score,
      }
    } catch (e) {
      lastError = e
      sourceFails.set(candidate.source, (sourceFails.get(candidate.source) ?? 0) + 1)
      logStage('download-failed', {
        attempt: index,
        source: candidate.source,
        title: candidate.title.slice(0, 60),
        score: +candidate.score.toFixed(3),
        error: errName(e),
        message: errDetail(e),
        elapsedMs: Date.now() - attemptStart,
      })
    }
  }

  logStage('ladder-exhausted', {
    query: rawQuery.slice(0, 80),
    attempts,
    elapsedMs: Date.now() - deadline.startedAt,
  })
  throw new MusicError(
    'DOWNLOAD_FAILED',
    `Audio untuk "${rawQuery}" gagal diunduh dari semua sumber. (${errName(lastError)})`,
  )
}

/**
 * Compatibility wrapper (older callers/tests): same pipeline, null on miss.
 * The pool-parallel pipeline above already includes every fallback source.
 */
export async function fallbackSecondaryAudio(
  query: string,
  config: Config,
): Promise<SearchResult | null> {
  const q = query?.trim()
  if (!q) return null
  try {
    return await searchAndDownload(q, 'free', config)
  } catch {
    return null
  }
}
