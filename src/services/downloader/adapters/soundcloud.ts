/**
 * SoundCloud adapter via @zibot/scdl.
 * Dual mode: URL → download, query → search.
 * @module services/downloader/adapters/soundcloud
 */

import type { Readable } from 'node:stream'
import type { DownloaderAdapter, ResolveOptions, ResolveResult, SearchResult } from '../types.js'
import { MAX_MEDIA_BYTES } from '../safe-fetch.js'
import SoundCloud from '@zibot/scdl'

const MATCH = /^https?:\/\/(?:www\.)?soundcloud\.com\/.+/i

/** Anything smaller cannot be real audio; mirrors the !play SoundCloud fallback. */
const MIN_AUDIO_BYTES = 1000

let scInstance: SoundCloud | null = null

async function getSc(): Promise<SoundCloud> {
  if (scInstance) return scInstance
  scInstance = new SoundCloud()
  await scInstance.init()
  return scInstance
}

/**
 * Collect a downloadTrack stream into one buffer, capped so a runaway
 * stream cannot grow memory without bound. The downloader facade applies
 * the same cap again on the finished result; this stops the download early.
 */
async function collectTrackBuffer(stream: Readable, maxBytes: number, maxMB: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    total += buf.byteLength
    if (total > maxBytes) {
      stream.destroy()
      throw new Error(`File melebihi batas ${maxMB} MB.`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export async function searchSoundCloud(query: string): Promise<SearchResult[]> {
  const q = query?.trim()
  if (!q) throw new Error('Query pencarian SoundCloud tidak boleh kosong.')

  const sc = await getSc()
  const results = await sc.search({ query: q, limit: 5, type: 'tracks' })
  if (!Array.isArray(results)) return []

  return results
    .slice(0, 5)
    .map((t: any) => ({
      title: String(t.title || 'Untitled'),
      channel: t.user?.username || undefined,
      duration: typeof t.duration === 'number'
        ? `${Math.floor(t.duration / 60000)}:${String(Math.floor((t.duration % 60000) / 1000)).padStart(2, '0')}`
        : undefined,
      url: t.permalink_url || '',
      thumbnail: t.artwork_url || undefined,
    }))
    .filter((r) => Boolean(r.url)) // jangan kirim SearchResult tanpa URL
}

export const soundcloudAdapter: DownloaderAdapter = {
  name: 'soundcloud',
  match: MATCH,

  async resolve(url: string, opts?: ResolveOptions): Promise<ResolveResult> {
    const u = url?.trim()
    if (!u || typeof u !== 'string' || !MATCH.test(u)) {
      throw new Error('URL SoundCloud tidak valid.')
    }

    const maxMB = opts?.maxSizeMB && Number.isFinite(opts.maxSizeMB) && opts.maxSizeMB > 0
      ? Math.min(opts.maxSizeMB, MAX_MEDIA_BYTES / 1024 / 1024)
      : MAX_MEDIA_BYTES / 1024 / 1024
    const maxBytes = Math.floor(maxMB * 1024 * 1024)

    let details: any
    let sc: SoundCloud
    try {
      sc = await getSc()
      details = await sc.getTrackDetails(u)
      if (!details) throw new Error('Gagal resolve SoundCloud track.')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal resolve SoundCloud track.'
      throw new Error(msg)
    }

    // Download the real audio bytes here. deliver.ts only ever fetched
    // item.url, and for SoundCloud that is the track page, so what used to
    // be sent was the page HTML wearing an mp3 name. The audio now travels
    // in media[0].buffer, which deliver.ts already prefers over fetching.
    let buffer: Buffer
    try {
      const stream = await sc.downloadTrack(u)
      buffer = await collectTrackBuffer(stream, maxBytes, maxMB)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunduh track SoundCloud.'
      throw new Error(msg)
    }
    if (buffer.byteLength < MIN_AUDIO_BYTES) {
      throw new Error('Gagal mengunduh track SoundCloud.')
    }

    return {
      type: 'audio',
      title: String(details.title || 'SoundCloud Track'),
      author: details.user?.username || '',
      thumbnail: details.artwork_url || null,
      media: [{
        url: u,
        mime: 'audio/mpeg',
        ext: 'mp3',
        size: buffer.byteLength,
        buffer,
      }],
      meta: { platform: 'soundcloud' },
    }
  },
}
