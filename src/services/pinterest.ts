/**
 * Pinterest Resource API Service for Allybot
 * Searches Pinterest and fetches image buffers with zero external dependencies.
 */

import { safeFetch, boundedBuffer, MAX_MEDIA_BYTES } from './downloader/safe-fetch.js'

export interface PinterestPin {
  readonly id: string
  readonly title: string
  readonly author: string
  readonly imageUrl: string
  readonly mediaType: string
  readonly videoUrl?: string | null
}

const RESOURCE_URL = 'https://www.pinterest.com/resource/BaseSearchResource/get/'
const FETCH_HEADERS = {
  'Referer': 'https://www.pinterest.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/javascript, */*, q=0.01',
  'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
  'X-Requested-With': 'XMLHttpRequest',
  'X-Pinterest-AppState': 'active',
  'X-Pinterest-PWS-Handler': 'www/[username]/search/pins.js',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
}
// --- Pinterest: cookie csrftoken + header browser (anti-403) ---
// Resource API menolak request tanpa cookie csrftoken + header browser lengkap
// (HTTP 403 dari IP VPS — terverifikasi 2026-12-03; dengan cookie + header lengkap
// endpoint mengembalikan HTTP 200 + data). Cookie diambil dari homepage lalu
// di-cache di memori 30 menit; bila 403, refresh sekali lalu retry sekali.
let cachedPinterestCookie = ''
let cachedPinterestCookieExpiresAt = 0
const PINTEREST_COOKIE_TTL_MS = 30 * 60 * 1000

function parsePinterestCsrfToken(cookieHeader: string): string {
  const match = /(?:^|;\s*)csrftoken=([^;]+)/.exec(cookieHeader)
  return match?.[1] ?? ''
}

function invalidatePinterestCookie(): void {
  cachedPinterestCookie = ''
  cachedPinterestCookieExpiresAt = 0
}

async function getPinterestCookieHeader(): Promise<string> {
  const now = Date.now()
  if (cachedPinterestCookie && now < cachedPinterestCookieExpiresAt) return cachedPinterestCookie
  const res = await fetch('https://www.pinterest.com/', {
    headers: {
      'User-Agent': FETCH_HEADERS['User-Agent'],
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(10_000),
  })
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie
  const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : []
  const parts = rawCookies.map((c) => c.split(';')[0]?.trim()).filter(Boolean)
  if (parts.length === 0) return ''
  cachedPinterestCookie = parts.join('; ')
  cachedPinterestCookieExpiresAt = now + PINTEREST_COOKIE_TTL_MS
  return cachedPinterestCookie
}

export interface PinterestSearchOptions {
  readonly limit?: number
  readonly randomize?: boolean
  readonly bookmark?: string
}

export interface PinterestSearchPageResult {
  readonly items: PinterestPin[]
  readonly nextBookmark: string | null
}

const PIN_CACHE_TTL_MS = 600_000 // 10 minutes
const PIN_CACHE_MAX_ENTRIES = 500
const _pinCache = new Map<string, { ts: number; data: PinterestPin[]; nextBookmark: string | null }>()

function getCachedPins(key: string): { items: PinterestPin[]; nextBookmark: string | null } | null {
  const entry = _pinCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts > PIN_CACHE_TTL_MS) {
    _pinCache.delete(key)
    return null
  }
  return { items: entry.data, nextBookmark: entry.nextBookmark }
}

function putCachedPins(key: string, data: PinterestPin[], nextBookmark: string | null): void {
  if (_pinCache.size >= PIN_CACHE_MAX_ENTRIES) {
    const oldestKey = _pinCache.keys().next().value
    if (oldestKey) _pinCache.delete(oldestKey)
  }
  _pinCache.set(key, { ts: Date.now(), data, nextBookmark })
}

export async function searchPinterest(
  query: string,
  options?: PinterestSearchOptions | number,
): Promise<PinterestPin[]> {
  const page = await searchPinterestPage(query, options)
  return page.items
}

export async function searchPinterestPage(
  query: string,
  options?: PinterestSearchOptions | number,
): Promise<PinterestSearchPageResult> {
  const opts: PinterestSearchOptions = typeof options === 'number' ? { limit: options } : (options || {})
  const limit = opts.limit || 5
  const shouldRandomize = Boolean(opts.randomize)
  const pageSize = shouldRandomize ? 25 : Math.min(Math.max(1, limit), 25)
  const bookmark = opts.bookmark?.trim() || ''

  const cacheKey = `${query.trim().toLowerCase()}::${pageSize}::${bookmark}`
  const cached = getCachedPins(cacheKey)
  if (cached) {
    const pool = [...cached.items]
    if (shouldRandomize && pool.length > 1) {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[pool[i], pool[j]] = [pool[j], pool[i]]
      }
    }
    return { items: pool, nextBookmark: cached.nextBookmark }
  }

  const sourceUrl = `/search/pins/?q=${encodeURIComponent(query)}`
  const searchOptions = {
    query,
    scope: 'pins',
    page_size: pageSize,
    bookmarks: bookmark ? [bookmark] : [],
  }

  const params = new URLSearchParams({
    source_url: sourceUrl,
    data: JSON.stringify({ options: searchOptions, context: {} }),
  })

  const url = `${RESOURCE_URL}?${params.toString()}`

  const cookieHeader = await getPinterestCookieHeader().catch(() => '')
  const doPinterestFetch = (cookie: string) =>
    fetch(url, {
      headers: {
        ...FETCH_HEADERS,
        Referer: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`,
        ...(cookie
          ? { Cookie: cookie, 'X-CSRFToken': parsePinterestCsrfToken(cookie) }
          : {}),
      },
      signal: AbortSignal.timeout(15_000),
    })

  let res = await doPinterestFetch(cookieHeader)
  if (res.status === 403) {
    // Token mungkin basi: refresh cookie sekali lalu coba lagi.
    invalidatePinterestCookie()
    const freshCookie = await getPinterestCookieHeader().catch(() => '')
    if (freshCookie && freshCookie !== cookieHeader) {
      res = await doPinterestFetch(freshCookie)
    }
  }

  if (!res.ok) {
    throw new Error(`Pinterest search failed (HTTP ${res.status})`)
  }

  const data = (await res.json()) as any
  const resourceResponse = data?.resource_response

  if (resourceResponse?.status !== 'success') {
    const errorMsg = resourceResponse?.message || resourceResponse?.error?.message || 'Unknown Pinterest API error'
    throw new Error(`Pinterest search error: ${errorMsg}`)
  }

  let results: any[] = Array.isArray(resourceResponse?.data?.results) ? resourceResponse.data.results : []

  if (shouldRandomize && results.length > 1) {
    for (let i = results.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[results[i], results[j]] = [results[j], results[i]]
    }
  }

  const out: PinterestPin[] = []

  for (const pin of results) {
    if (!pin || typeof pin !== 'object') continue
    const pinId = String(pin.id || '')
    if (!pinId) continue

    const images = pin.images || {}
    let orig: string | undefined = images.orig?.url

    if (!orig) {
      for (const size of ['736x', '474x', '236x', '170x']) {
        if (images[size]?.url) {
          orig = images[size].url
          break
        }
      }
    }

    if (!orig) continue

    const title = String(pin.title || pin.grid_title || pin.description || '').trim()
    const pinner = pin.pinner || pin.author || {}
    const author = String(pinner.username || pinner.full_name || '').trim()
    const mediaType = String(pin.media_type || (pin.videos ? 'video' : 'image'))

    out.push({
      id: pinId,
      title,
      author,
      imageUrl: orig,
      mediaType,
    })
  }

  const rawBookmark = typeof resourceResponse?.bookmark === 'string' ? resourceResponse.bookmark.trim() : ''
  const nextBookmark = rawBookmark && rawBookmark !== '-end-' ? rawBookmark : null

  if (out.length > 0) {
    putCachedPins(cacheKey, out, nextBookmark)
  }

  return { items: out, nextBookmark }
}

export async function fetchBuffer(
  url: string,
  timeoutMs = 15_000,
  options?: { logger?: { warn: (obj: any, msg: string) => void }; pinId?: string },
): Promise<Buffer | null> {
  try {
    // R-J3-03: image URLs come from API results and are attacker-influenced,
    // so they must go through safeFetch (private-IP/DNS/redirect validation
    // + byte cap) instead of raw fetch.
    const res = await safeFetch(
      url,
      {
        headers: {
          Referer: 'https://www.pinterest.com/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      },
      { timeoutMs, maxBytes: MAX_MEDIA_BYTES },
    )

    if (!res.ok) {
      if (options?.logger) {
        options.logger.warn({ id: options.pinId, status: res.status }, 'Non-200 response fetching Pinterest image')
      }
      return null
    }

    return await boundedBuffer(res, MAX_MEDIA_BYTES)
  } catch (err) {
    if (options?.logger) {
      options.logger.warn({ id: options.pinId, error: err instanceof Error ? err.message : String(err) }, 'Failed to fetch Pinterest image buffer')
    }
    return null
  }
}
