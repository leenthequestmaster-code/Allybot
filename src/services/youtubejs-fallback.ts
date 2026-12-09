/**
 * YouTube.js fallback (Tier 2) untuk download YouTube.
 *
 * Dipakai hanya bila yt-dlp gagal total (kedua percobaan spawn gagal):
 * `resolveYtDlp()` di multidl.ts memanggil `resolveYoutubeJs()` untuk
 * jalur resolve-URL, dan `defaultDownloadYouTubeMedia()` di
 * media-common.ts memanggil `downloadYoutubeJsToFile()` untuk jalur
 * download-ke-file yang dipakai !ytmp3 / !ytmp4 / !yt2. Jalur utama
 * yt-dlp tidak berubah; fallback tidak pernah berjalan saat yt-dlp sehat.
 *
 * Cara kerja: klien InnerTube (API internal yang dipakai YouTube sendiri)
 * dibuat in-process, `getInfo()` mengambil info video, lalu format dipilih
 * dari `streaming_data` dengan prioritas kompatibilitas WhatsApp
 * (progressive mp4 h264 + audio untuk video, m4a untuk audio).
 *
 * Keterbatasan (jangan dihapus dari komentar ini):
 * - Sebagian video butuh PoToken (proof-of-origin); untuk video itu
 *   fallback ini gagal dan hasilnya tetap null, sama seperti yt-dlp gagal.
 * - InnerTube tidak terdokumentasi dan bisa berubah sewaktu-waktu; bila
 *   YouTube mengubah respons player, adapter ini bisa rusak tanpa
 *   perubahan apa pun di kode Allybot. Itulah kenapa ini Tier 2, bukan
 *   pengganti yt-dlp.
 * - Video fallback hanya format progressive (audio+video dalam satu
 *   stream, umumnya mentok 720p); resolusi di atas itu butuh gabung
 *   adaptive video+audio dan sengaja tidak dilakukan di fallback ini.
 * - URL hasil decipher bisa kedaluwarsa; pemanggil harus segera
 *   mengunduhnya (fetchMediaBuffer melakukannya di jalur resolve).
 */
import { Innertube } from 'youtubei.js'
import { open, unlink } from 'node:fs/promises'
import type { MediaResolveResult } from './multidl.js'

export const YOUTUBEJS_TIMEOUT_MS = 30_000
export const YOUTUBEJS_DOWNLOAD_TIMEOUT_MS = 90_000
export const YOUTUBEJS_MAX_BYTES_AUDIO = 30 * 1024 * 1024
export const YOUTUBEJS_MAX_BYTES_VIDEO = 45 * 1024 * 1024

/** Bentuk minimal format YouTube.js yang dipakai adapter ini. */
export interface YoutubeJsFormatLike {
  readonly mime_type?: string
  readonly has_audio?: boolean
  readonly has_video?: boolean
  readonly quality_label?: string
  readonly width?: number
  readonly height?: number
  readonly bitrate?: number
  readonly url?: string
  readonly decipher?: (player?: unknown) => Promise<string>
}

/** Bentuk minimal info video YouTube.js yang dipakai adapter ini. */
export interface YoutubeJsInfoLike {
  readonly basic_info?: {
    readonly id?: string
    readonly title?: string
    readonly author?: string
    readonly duration?: number
    readonly thumbnail?: ReadonlyArray<{ readonly url?: string }>
  }
  readonly streaming_data?: {
    readonly formats?: ReadonlyArray<YoutubeJsFormatLike>
    readonly adaptive_formats?: ReadonlyArray<YoutubeJsFormatLike>
  }
  readonly chooseFormat?: (options: {
    readonly type?: 'video' | 'audio' | 'video+audio'
    readonly quality?: string
    readonly format?: string
  }) => YoutubeJsFormatLike
  readonly download?: (options: {
    readonly type?: 'video' | 'audio' | 'video+audio'
    readonly quality?: string
    readonly format?: string
  }) => Promise<ReadableStream<Uint8Array>>
}

/** Bentuk minimal klien YouTube.js yang dipakai adapter ini. */
export interface YoutubeJsClientLike {
  readonly getInfo: (videoId: string) => Promise<YoutubeJsInfoLike>
  readonly session?: { readonly player?: unknown }
}

export type YoutubeJsClientFactory = () => Promise<YoutubeJsClientLike>

export interface YoutubeJsDeps {
  readonly createInnertube?: YoutubeJsClientFactory
}

const defaultCreateInnertube: YoutubeJsClientFactory = async () =>
  (await Innertube.create()) as unknown as YoutubeJsClientLike

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`YouTube.js timeout: ${label}`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Ambil ID video (11 karakter) dari URL YouTube. Mendukung watch?v=,
 * youtu.be/, shorts/, embed/, dan live/. URL lain mengembalikan null.
 */
export function extractYoutubeVideoId(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  const isYoutubeHost =
    host === 'youtube.com' || host === 'youtu.be' || host.endsWith('.youtube.com') || host.endsWith('.youtu.be')
  if (!isYoutubeHost) return null
  const fromQuery = parsed.searchParams.get('v')
  if (fromQuery && /^[a-zA-Z0-9_-]{11}$/.test(fromQuery)) return fromQuery
  const pathMatch = /^\/(?:shorts\/|embed\/|live\/|v\/)([a-zA-Z0-9_-]{11})(?:[/?#]|$)/.exec(parsed.pathname)
  if (pathMatch) return pathMatch[1]
  if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
    const idMatch = /^\/([a-zA-Z0-9_-]{11})(?:[/?#]|$)/.exec(parsed.pathname)
    if (idMatch) return idMatch[1]
  }
  return null
}

function isMp4(format: YoutubeJsFormatLike): boolean {
  return (format.mime_type ?? '').toLowerCase().includes('mp4')
}

function isH264(format: YoutubeJsFormatLike): boolean {
  return (format.mime_type ?? '').toLowerCase().includes('avc1')
}

/**
 * Pilih format video progressive (audio+video satu stream) yang paling
 * cocok untuk WhatsApp: mp4 h264 dulu, lalu mp4 apa pun, lalu progressive
 * lain; di dalam tiap kelompok, resolusi tertinggi menang. Format
 * video-only (adaptive) sengaja tidak dipilih: menggabungkannya butuh
 * muxing dan itu bukan tugas fallback.
 */
export function pickYoutubeJsVideoFormat(
  formats: ReadonlyArray<YoutubeJsFormatLike>,
): YoutubeJsFormatLike | null {
  const progressive = formats.filter(
    (f) => f.has_video && f.has_audio && (typeof f.url === 'string' || typeof f.decipher === 'function'),
  )
  if (progressive.length === 0) return null
  const rank = (f: YoutubeJsFormatLike): number => (isH264(f) ? 2 : isMp4(f) ? 1 : 0)
  const sorted = [...progressive].sort((a, b) => {
    const rankDiff = rank(b) - rank(a)
    if (rankDiff !== 0) return rankDiff
    const heightDiff = (b.height || 0) - (a.height || 0)
    if (heightDiff !== 0) return heightDiff
    return (b.bitrate || 0) - (a.bitrate || 0)
  })
  return sorted[0] ?? null
}

/**
 * Pilih format audio-only terbaik: m4a (audio/mp4) dulu karena paling
 * cocok dengan jalur audio bot, lalu webm/opus; di dalam tiap kelompok,
 * bitrate tertinggi menang.
 */
export function pickYoutubeJsAudioFormat(
  formats: ReadonlyArray<YoutubeJsFormatLike>,
): YoutubeJsFormatLike | null {
  const audioOnly = formats.filter(
    (f) => f.has_audio && !f.has_video && (typeof f.url === 'string' || typeof f.decipher === 'function'),
  )
  if (audioOnly.length === 0) return null
  const rank = (f: YoutubeJsFormatLike): number => {
    const mime = (f.mime_type ?? '').toLowerCase()
    if (mime.includes('audio/mp4')) return 2
    if (mime.includes('audio/webm')) return 1
    return 0
  }
  const sorted = [...audioOnly].sort((a, b) => {
    const rankDiff = rank(b) - rank(a)
    if (rankDiff !== 0) return rankDiff
    return (b.bitrate || 0) - (a.bitrate || 0)
  })
  return sorted[0] ?? null
}

async function resolveFormatUrl(format: YoutubeJsFormatLike, player: unknown): Promise<string | null> {
  if (typeof format.url === 'string' && /^https?:\/\//.test(format.url)) return format.url
  if (typeof format.decipher === 'function') {
    try {
      const deciphered = await format.decipher(player)
      if (typeof deciphered === 'string' && /^https?:\/\//.test(deciphered)) return deciphered
    } catch {
      return null
    }
  }
  return null
}

function allFormats(info: YoutubeJsInfoLike): YoutubeJsFormatLike[] {
  return [...(info.streaming_data?.formats ?? []), ...(info.streaming_data?.adaptive_formats ?? [])]
}

/**
 * Fallback resolve-URL untuk YouTube: kembalikan URL video/audio langsung
 * (dipakai pemanggil untuk diunduh sendiri). Mengembalikan null bila URL
 * bukan YouTube, info tidak didapat, atau tidak ada format yang bisa
 * dipakai. Tidak pernah throw.
 */
export async function resolveYoutubeJs(
  url: string,
  deps: YoutubeJsDeps = {},
): Promise<MediaResolveResult | null> {
  const videoId = extractYoutubeVideoId(url)
  if (!videoId) return null
  try {
    const createInnertube = deps.createInnertube ?? defaultCreateInnertube
    const client = await withTimeout(createInnertube(), YOUTUBEJS_TIMEOUT_MS, 'create')
    const info = await withTimeout(client.getInfo(videoId), YOUTUBEJS_TIMEOUT_MS, 'getInfo')
    const formats = allFormats(info)
    if (formats.length === 0) return null
    const player = client.session?.player
    const video = pickYoutubeJsVideoFormat(formats)
    const audio = pickYoutubeJsAudioFormat(formats)
    const playUrl = video ? await resolveFormatUrl(video, player) : null
    const musicUrl = audio ? await resolveFormatUrl(audio, player) : null
    if (!playUrl && !musicUrl) return null
    const thumbnails = info.basic_info?.thumbnail ?? []
    const coverUrl = [...thumbnails].reverse().find((t) => typeof t.url === 'string' && t.url)?.url
    const duration =
      typeof info.basic_info?.duration === 'number' && Number.isFinite(info.basic_info.duration)
        ? info.basic_info.duration
        : undefined
    return {
      id: info.basic_info?.id ?? videoId,
      title: String(info.basic_info?.title ?? '').trim(),
      author: String(info.basic_info?.author ?? '').trim(),
      playUrl: playUrl ?? musicUrl ?? undefined,
      ...(musicUrl ? { musicUrl } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(duration !== undefined ? { duration } : {}),
      platform: 'youtube',
    }
  } catch {
    return null
  }
}

/**
 * Fallback download stream untuk YouTube: kembalikan stream video
 * progressive mp4 (video) atau audio m4a (audio) dari `info.download()`,
 * yang menangani decipher di dalam library. Mengembalikan null bila URL
 * bukan YouTube atau stream tidak didapat. Tidak pernah throw.
 */
export async function downloadYoutubeJsStream(
  url: string,
  kind: 'audio' | 'video',
  deps: YoutubeJsDeps = {},
): Promise<{ readonly stream: ReadableStream<Uint8Array>; readonly mimeType: string } | null> {
  const videoId = extractYoutubeVideoId(url)
  if (!videoId) return null
  try {
    const createInnertube = deps.createInnertube ?? defaultCreateInnertube
    const client = await withTimeout(createInnertube(), YOUTUBEJS_TIMEOUT_MS, 'create')
    const info = await withTimeout(client.getInfo(videoId), YOUTUBEJS_TIMEOUT_MS, 'getInfo')
    if (typeof info.download !== 'function') return null
    const stream = await withTimeout(
      info.download(
        kind === 'audio'
          ? { type: 'audio', quality: 'best', format: 'mp4' }
          : { type: 'video+audio', quality: 'best', format: 'mp4' },
      ),
      YOUTUBEJS_DOWNLOAD_TIMEOUT_MS,
      'download-start',
    )
    return { stream, mimeType: kind === 'audio' ? 'audio/mp4' : 'video/mp4' }
  } catch {
    return null
  }
}

/**
 * Unduh fallback YouTube.js ke file. Mengembalikan jumlah byte yang
 * ditulis, atau null bila gagal / melebihi batas ukuran / timeout.
 * File parsial dihapus bila gagal. Batas ukuran mengikuti batas yt-dlp
 * di media-common.ts (30 MB audio, 45 MB video) supaya fallback tidak
 * pernah menghasilkan file yang jalur utama pun akan tolak.
 */
export async function downloadYoutubeJsToFile(
  url: string,
  kind: 'audio' | 'video',
  destPath: string,
  deps: YoutubeJsDeps & { readonly maxBytes?: number; readonly timeoutMs?: number } = {},
): Promise<number | null> {
  const maxBytes = deps.maxBytes ?? (kind === 'audio' ? YOUTUBEJS_MAX_BYTES_AUDIO : YOUTUBEJS_MAX_BYTES_VIDEO)
  const timeoutMs = deps.timeoutMs ?? YOUTUBEJS_DOWNLOAD_TIMEOUT_MS
  const started = await downloadYoutubeJsStream(url, kind, deps)
  if (!started) return null
  const deadline = Date.now() + timeoutMs
  const reader = started.stream.getReader()
  let fileHandle: Awaited<ReturnType<typeof open>> | null = null
  let bytes = 0
  let ok = false
  try {
    fileHandle = await open(destPath, 'w')
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return null
      const { done, value } = await withTimeout(reader.read(), remaining, 'download-read')
      if (done) break
      if (!value) continue
      bytes += value.byteLength
      if (bytes > maxBytes) return null
      await fileHandle.write(value)
    }
    if (bytes === 0) return null
    ok = true
    return bytes
  } catch {
    return null
  } finally {
    try {
      await reader.cancel()
    } catch {
      // Stream sudah selesai atau sudah dibatalkan; abaikan.
    }
    reader.releaseLock()
    if (fileHandle) await fileHandle.close().catch(() => {})
    if (!ok) {
      await unlink(destPath).catch(() => {})
    }
  }
}
