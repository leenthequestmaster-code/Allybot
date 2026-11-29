import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import YouTube from 'youtube-sr'
import type { SearchResult } from '../types.js'

const execFileAsync = promisify(execFile)

function formatSeconds(sec: unknown): string | undefined {
  const n = Number(sec)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const m = Math.floor(n / 60)
  const s = Math.floor(n % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

async function searchYouTubeViaYtdlp(query: string): Promise<SearchResult[]> {
  const { stdout } = await execFileAsync(
    'yt-dlp',
    ['--flat-playlist', '--dump-json', '--no-warnings', `ytsearch5:${query}`],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
  )
  const results: SearchResult[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const v = JSON.parse(trimmed)
      const id = v.id || ''
      const url = v.webpage_url || v.url || (id ? `https://www.youtube.com/watch?v=${id}` : '')
      if (!url) continue
      results.push({
        title: v.title || 'Untitled',
        channel: v.channel || v.uploader || undefined,
        duration: formatSeconds(v.duration),
        url: url.startsWith('http') ? url : `https://www.youtube.com/watch?v=${url}`,
        thumbnail: Array.isArray(v.thumbnails) ? v.thumbnails.at(-1)?.url : undefined,
      })
    } catch {}
  }
  return results.slice(0, 5)
}

export async function searchYouTube(query: string): Promise<SearchResult[]> {
  try {
    const yt: any = (YouTube as any).YouTube || (YouTube as any).default?.YouTube || (YouTube as any).default?.default || (YouTube as any).default || YouTube
    const searchFn = typeof yt?.search === 'function' ? yt.search.bind(yt) : typeof (YouTube as any).search === 'function' ? (YouTube as any).search.bind(YouTube) : undefined
    if (searchFn) {
      const results = await searchFn(query, { limit: 5, type: 'video' })
      if (Array.isArray(results) && results.length > 0) {
        return results.slice(0, 5).map((v: any) => ({
          title: v.title || 'Untitled',
          channel: v.channel?.name || undefined,
          duration: v.durationFormatted || undefined,
          url: v.url || '',
          thumbnail: v.thumbnail?.url || undefined,
        }))
      }
    }
  } catch {
    // Fallback to yt-dlp when youtube-sr hits Undici HeadersOverflowError or network issues
  }
  return searchYouTubeViaYtdlp(query)
}
