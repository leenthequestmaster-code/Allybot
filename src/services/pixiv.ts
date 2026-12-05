/**
 * Pixiv App API Service for Allybot
 * Integrates with Pixiv mobile App API via OAuth refresh_token.
 * Uses i.pixiv.re proxy for hotlinking images and zero external dependencies.
 */

import { safeFetch, boundedBuffer, MAX_MEDIA_BYTES } from './downloader/safe-fetch.js'

export interface PixivItem {
  readonly id: string
  readonly title: string
  readonly author: string
  readonly tags: readonly string[]
  readonly imageUrls: readonly string[]
  readonly pageCount: number
}

export interface PixivSearchOptions {
  readonly page?: number
  readonly offset?: number
  readonly randomize?: boolean
}

export interface PixivSearchResult {
  readonly items: readonly PixivItem[]
  readonly nextPage: string | null
  readonly nextOffset?: number | null
}

export class PixivError extends Error {
  constructor(message: string, public readonly code?: string | number) {
    super(message)
    this.name = 'PixivError'
  }
}

const CLIENT_ID = 'MOBrBDS8blbauoSck0ZfDbtuzpyT'
const CLIENT_SECRET = 'lsACyCD94FhDUtGTXi3QzcFE2uU1hqtDaKeqrdwj'
const AUTH_TOKEN_URL = 'https://oauth.secure.pixiv.net/auth/token'
const API_BASE = 'https://app-api.pixiv.net'
const API_USER_AGENT = 'PixivIOSApp/7.13.3 (iOS 14.6; iPhone13,2)'

export function proxyImageUrl(url: string): string {
  return url.replace(/i\.pximg\.net/g, 'i.pixiv.re')
}

export class AppPixivAPI {
  private accessToken: string | null = null
  private refreshToken: string | null = null
  private tokenExpiresAt = 0
  private authPromise: Promise<void> | null = null

  constructor(refreshToken?: string) {
    this.refreshToken = refreshToken || process.env.PIXIV_REFRESH_TOKEN || null
  }

  setRefreshToken(token: string | null): void {
    this.refreshToken = token
    this.accessToken = null
    this.tokenExpiresAt = 0
  }

  getRefreshToken(): string | null {
    return this.refreshToken || process.env.PIXIV_REFRESH_TOKEN || null
  }

  async auth(): Promise<void> {
    const token = this.getRefreshToken()
    if (!token) {
      throw new PixivError('PIXIV_REFRESH_TOKEN tidak dikonfigurasi')
    }

    if (this.authPromise) return this.authPromise

    this.authPromise = (async () => {
      try {
        const body = new URLSearchParams({
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          grant_type: 'refresh_token',
          refresh_token: token,
          include_policy: 'true',
        })

        const res = await fetch(AUTH_TOKEN_URL, {
          method: 'POST',
          headers: {
            'User-Agent': API_USER_AGENT,
            'App-OS': 'ios',
            'App-OS-Version': '14.6',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
          signal: AbortSignal.timeout(15_000),
        })

        if (!res.ok) {
          const text = await res.text().catch(() => '')
          throw new PixivError(`Pixiv authentication failed (${res.status}): ${text}`, res.status)
        }

        const data = (await res.json()) as any
        if (!data.access_token) {
          throw new PixivError('No access_token returned by Pixiv OAuth')
        }

        this.accessToken = data.access_token
        if (data.refresh_token) {
          this.refreshToken = data.refresh_token
        }
        const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600
        this.tokenExpiresAt = Date.now() + (expiresIn - 60) * 1000
      } catch (err) {
        if (err instanceof PixivError) throw err
        throw new PixivError(`Gagal autentikasi Pixiv: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        this.authPromise = null
      }
    })()

    return this.authPromise
  }

  async ensureAuth(): Promise<string> {
    if (!this.accessToken || Date.now() >= this.tokenExpiresAt) {
      await this.auth()
    }
    return this.accessToken!
  }

  async searchIllust(query: string, options?: PixivSearchOptions | number): Promise<PixivSearchResult> {
    const opts: PixivSearchOptions = typeof options === 'number' ? { page: options } : (options || {})
    return this._executeSearchWithRetry(query, opts, 0)
  }

  private async _executeSearchWithRetry(
    query: string,
    options: PixivSearchOptions,
    attempt: number,
  ): Promise<PixivSearchResult> {
    const page = options.page || 1
    const shouldRandomize = Boolean(options.randomize)
    const explicitOffset = typeof options.offset === 'number' && Number.isFinite(options.offset)
      ? Math.max(0, Math.floor(options.offset))
      : undefined
    let offset = explicitOffset !== undefined ? explicitOffset : Math.max(0, (page - 1) * 5)

    if (shouldRandomize && explicitOffset === undefined) {
      // Pick between offset 0 or 30 (covers 60 latest artworks) without risking deep empty pagination
      const candidateOffsets = [0, 30]
      offset = candidateOffsets[Math.floor(Math.random() * candidateOffsets.length)]
    }

    try {
      const token = await this.ensureAuth()
      const fetchIllustsAtOffset = async (off: number) => {
        const params = new URLSearchParams({
          word: query,
          search_target: 'partial_match_for_tags',
          filter: 'for_android',
          offset: String(off),
        })
        const searchUrl = `${API_BASE}/v1/search/illust?${params.toString()}`
        return await fetch(searchUrl, {
          headers: {
            Authorization: `Bearer ${token}`,
            'User-Agent': API_USER_AGENT,
            'App-OS': 'ios',
            'App-OS-Version': '14.6',
          },
          signal: AbortSignal.timeout(15_000),
        })
      }

      let res = await fetchIllustsAtOffset(offset)

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        const errorText = await res.text().catch(() => '')
        this.accessToken = null
        this.tokenExpiresAt = 0
        if (attempt < 1) {
          await this.auth()
          return this._executeSearchWithRetry(query, options, attempt + 1)
        }
        throw new PixivError(`Pixiv API auth error (${res.status}): ${errorText}`, res.status)
      }

      if (!res.ok) {
        const errorText = await res.text().catch(() => '')
        throw new PixivError(`Pixiv search error (${res.status}): ${errorText}`, res.status)
      }

      let data = (await res.json()) as any
      let rawIllusts: any[] = Array.isArray(data.illusts) ? data.illusts : []

      // If random offset yielded 0 results, fallback to offset 0
      if (shouldRandomize && offset > 0 && rawIllusts.length === 0) {
        const fallbackRes = await fetchIllustsAtOffset(0)
        if (fallbackRes.ok) {
          data = (await fallbackRes.json()) as any
          rawIllusts = Array.isArray(data.illusts) ? data.illusts : []
        }
      }

      // Shuffle when randomize is requested
      if (shouldRandomize && rawIllusts.length > 1) {
        for (let i = rawIllusts.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[rawIllusts[i], rawIllusts[j]] = [rawIllusts[j], rawIllusts[i]]
        }
      }

      // Cap results to 5 per page if not randomized
      const capped = shouldRandomize ? rawIllusts : rawIllusts.slice(0, 5)

      const items: PixivItem[] = capped.map((ill) => {
        const id = String(ill.id || '')
        const title = String(ill.title || '').trim() || 'Untitled'
        const author = String(ill.user?.name || ill.user?.account || 'Unknown')
        const tags: string[] = Array.isArray(ill.tags) ? ill.tags.map((t: any) => String(t.name || '')) : []
        const pageCount = typeof ill.page_count === 'number' ? ill.page_count : 1

        const imageUrls: string[] = []
        if (Array.isArray(ill.meta_pages) && ill.meta_pages.length > 0) {
          for (const p of ill.meta_pages) {
            const rawUrl = p.image_urls?.large || p.image_urls?.medium || p.image_urls?.original || ''
            if (rawUrl) imageUrls.push(proxyImageUrl(rawUrl))
          }
        } else {
          const rawUrl = ill.image_urls?.large || ill.image_urls?.medium || ill.meta_single_page?.original_image_url || ''
          if (rawUrl) imageUrls.push(proxyImageUrl(rawUrl))
        }

        return {
          id,
          title,
          author,
          tags,
          imageUrls,
          pageCount,
        }
      })

      let nextOffset: number | null = null
      if (typeof data.next_url === 'string' && data.next_url) {
        try {
          const parsedNext = new URL(data.next_url)
          const rawNextOffset = parsedNext.searchParams.get('offset')
          if (rawNextOffset !== null && /^\d+$/.test(rawNextOffset)) {
            nextOffset = Number.parseInt(rawNextOffset, 10)
          }
        } catch {}
      }
      if (nextOffset === null && rawIllusts.length >= 30) {
        nextOffset = offset + rawIllusts.length
      }

      const hasNext = (rawIllusts.length > 5) || Boolean(data.next_url)
      const nextPage = hasNext ? String(page + 1) : null

      return { items, nextPage, nextOffset }
    } catch (err) {
      if (err instanceof PixivError) throw err
      if (attempt < 1) {
        this.accessToken = null
        this.tokenExpiresAt = 0
        try {
          await this.auth()
          return this._executeSearchWithRetry(query, options, attempt + 1)
        } catch {
          // Fall through to raise typed error
        }
      }
      throw new PixivError(`Pixiv search error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

// Single AppPixivAPI instance, reused across bot lifecycle
export const pixivApi = new AppPixivAPI()

export async function searchIllust(query: string, options?: PixivSearchOptions | number): Promise<PixivSearchResult> {
  return pixivApi.searchIllust(query, options)
}

export async function fetchImage(
  url: string,
  options?: { logger?: { warn: (obj: any, msg: string) => void }; illustId?: string },
): Promise<Buffer | null> {
  const directUrl = url.replace(/i\.pixiv\.re/g, 'i.pximg.net')
  const proxiedUrl = url.replace(/i\.pximg\.net/g, 'i.pixiv.re')

  const tryDownload = async (targetUrl: string, timeoutMs: number): Promise<Buffer | null> => {
    try {
      // R-J3-03: same guard as fetchBuffer — image URLs are API-supplied,
      // so they must go through safeFetch (SSRF + byte cap), not raw fetch.
      const res = await safeFetch(
        targetUrl,
        {
          headers: {
            Referer: 'https://www.pixiv.net/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          },
        },
        { timeoutMs, maxBytes: MAX_MEDIA_BYTES },
      )
      if (!res.ok) return null
      return await boundedBuffer(res, MAX_MEDIA_BYTES)
    } catch {
      return null
    }
  }

  // 1. Direct fetch dari i.pximg.net dengan Pixiv Referer (super cepat: ~0.5s)
  const directBuf = await tryDownload(directUrl, 4_000)
  if (directBuf && directBuf.length > 0) return directBuf

  // 2. Fallback ke reverse proxy i.pixiv.re jika direct gagal/terblokir
  const proxyBuf = await tryDownload(proxiedUrl, 10_000)
  if (proxyBuf && proxyBuf.length > 0) return proxyBuf

  if (options?.logger) {
    options.logger.warn({ id: options.illustId }, 'Failed to fetch Pixiv image from both direct and proxy')
  }
  return null
}
