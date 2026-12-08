/**
 * Image Upscaler Service for Allybot
 *
 * Engine UTAMA: Google Colab Real-ESRGAN (`animevideov3`) — TANPA fallback
 * PicWish (keputusan Vallen 2026-12-08 ~22:46 WIB, D1: konsistensi hasil).
 * Colab gagal → error jujur. Kode PicWish lama dihapus dari rantai ini
 * (riwayat git menyimpan kode lama bila kelak dibutuhkan).
 *
 * Termasuk cache SHA-256 sadar-engine (TTL 1 jam) dan batas input/output.
 * Input di-downscale ke sisi terpanjang 1024 px sebelum dikirim (teruji
 * live 2026-12-08: 1024 px ~45 dtk; 2048 px hampir pasti menabrak batas
 * mati ~270 dtk). Gambar member dikirim ke Colab (akun Google Vallen) —
 * disetujui Vallen 2026-12-08 ~22:46 WIB (D2: hanya ke Colab).
 * URL Colab TIDAK PERNAH di-log (pola yang sama dengan STT).
 */

import crypto from 'node:crypto'
import sharp from 'sharp'

export interface UpscaleResult {
  readonly buffer: Buffer
  readonly latencyMs: number
  readonly fromCache: boolean
  /** Model Colab yang dipakai, mis. 'animevideov3'. */
  readonly model: string
  /** Dimensi output, mis. '2048x2048' — dipakai nama file dokumen. */
  readonly outputPx: string
}

export interface UpscaleOptions {
  /** Override URL Colab untuk tes; produksi memakai `process.env.COLAB_UPSCALE_URL`. */
  readonly colabUrl?: string
  /** Override kill-switch untuk tes; produksi memakai `COLAB_UPSCALE_ENABLED`. */
  readonly colabEnabled?: boolean
  /** Override model untuk tes; produksi memakai `UPSCALE_MODEL`. */
  readonly model?: string
  readonly colabTimeoutMs?: number
  /** Injeksi fetch untuk tes (mock-based, tanpa panggil Colab live). */
  readonly fetchFn?: typeof fetch
}

/**
 * Timeout satu request Colab 180 dtk: kasus 1024 px ~45 dtk live + load
 * bobot pertama + margin — masih jauh di bawah deadline turn G8 (300 dtk)
 * sehingga masih ada ruang untuk unduh + kirim.
 */
export const UPSCALE_COLAB_TIMEOUT_MS = 180_000
/** Sisi terpanjang input yang dikirim ke Colab (lebih besar di-downscale). */
export const UPSCALE_MAX_SIDE_PX = 1024
/** Model Colab default (lisensi BSD-3-Clause, resmi Real-ESRGAN). */
export const UPSCALE_DEFAULT_MODEL = 'animevideov3'

const MAX_INPUT_BYTES = 10 * 1024 * 1024 // 10 MB
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024 // 20 MB

const UPSCALE_CACHE_TTL_MS = 3600_000 // 1 hour
const UPSCALE_CACHE_MAX = 200
const _upscaleCache = new Map<string, { ts: number; data: Buffer; outputPx: string }>()

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function getCachedUpscale(key: string): { data: Buffer; outputPx: string } | null {
  const entry = _upscaleCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts > UPSCALE_CACHE_TTL_MS) {
    _upscaleCache.delete(key)
    return null
  }
  return { data: entry.data, outputPx: entry.outputPx }
}

function putCachedUpscale(key: string, data: Buffer, outputPx: string): void {
  if (_upscaleCache.size >= UPSCALE_CACHE_MAX) {
    const oldestKey = _upscaleCache.keys().next().value
    if (oldestKey) _upscaleCache.delete(oldestKey)
  }
  _upscaleCache.set(key, { ts: Date.now(), data, outputPx })
}

/**
 * URL server upscale Colab dari env (`COLAB_UPSCALE_URL`) — tanpa URL,
 * Colab tidak pernah dicoba dan `upscaleImage` melempar error jujur.
 * Trailing slash dibuang supaya `${url}/upscale` selalu benar.
 * Mengembalikan `undefined` bila unset/kosong.
 */
export function colabUpscaleUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const url = env.COLAB_UPSCALE_URL?.trim()
  return url ? url.replace(/\/+$/, '') : undefined
}

/**
 * Kill-switch Colab (`COLAB_UPSCALE_ENABLED`, default true). `false` =
 * jangan pernah panggil Colab; `upscaleImage` melempar error jujur.
 */
export function isColabUpscaleEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COLAB_UPSCALE_ENABLED !== 'false'
}

/** Model Colab yang dipakai (`UPSCALE_MODEL`, default `animevideov3`). */
export function upscaleModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.UPSCALE_MODEL?.trim() || UPSCALE_DEFAULT_MODEL
}

// Semaphore upscale 1 slot global, pola G2 (cermin tryAcquireSttSlot):
// coba-ambil, gagal → null. BUKAN antrean — antrean menumpuk beban di
// single instance. Pemanggil memegang slot selama request Colab, lalu
// memanggil pelepasnya.
let upscaleSlotHeld = false

export function tryAcquireUpscaleSlot(): (() => void) | null {
  if (upscaleSlotHeld) return null
  upscaleSlotHeld = true
  let released = false
  return () => {
    if (released) return
    released = true
    upscaleSlotHeld = false
  }
}

export function isUpscaleSlotHeld(): boolean {
  return upscaleSlotHeld
}

/**
 * Observabilitas HD (cermin `logSttAttempt` PR #54): satu baris log per
 * upaya Colab — engine, hasil, durasi, dimensi input/output, alasan.
 * TIDAK PERNAH me-log isi gambar atau URL Colab. Gagal → `console.warn`,
 * sisanya `console.info` (pola `[stt]` yang sudah ada).
 */
export interface HdAttemptLog {
  readonly engine: 'colab'
  readonly outcome: 'success' | 'failed' | 'skipped'
  readonly latencyMs: number
  readonly inputPx?: string
  readonly outputPx?: string
  readonly reason?: string
  readonly error?: string
}

function logHdAttempt(entry: HdAttemptLog): void {
  const parts = [`engine=${entry.engine}`, `outcome=${entry.outcome}`, `latencyMs=${entry.latencyMs}`]
  if (entry.inputPx) parts.push(`inputPx=${entry.inputPx}`)
  if (entry.outputPx) parts.push(`outputPx=${entry.outputPx}`)
  if (entry.reason) parts.push(`reason=${entry.reason}`)
  if (entry.error) parts.push(`error=${entry.error.replace(/[\r\n]+/g, ' ').slice(0, 300)}`)
  const line = `[hd] attempt ${parts.join(' ')}`
  if (entry.outcome === 'failed') console.warn(line)
  else console.info(line)
}

/** Dimensi gambar dari metadata (tanpa decode penuh). */
export async function getImageDimensions(buffer: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(buffer, { page: 0 }).metadata().catch(() => {
    throw new Error('Gambar tidak bisa dibaca.')
  })
  if (!meta.width || !meta.height) {
    throw new Error('Gambar tidak bisa dibaca.')
  }
  return { width: meta.width, height: meta.height }
}

/** Dimensi output dari metadata buffer hasil (fallback bila header tak ada). */
async function outputPxOf(buffer: Buffer): Promise<string> {
  try {
    const dims = await getImageDimensions(buffer)
    return `${dims.width}x${dims.height}`
  } catch {
    return '?'
  }
}

/**
 * Downscale ke sisi terpanjang `maxSide` (fit inside, tanpa pembesaran).
 * Input yang sudah ≤ `maxSide` dikembalikan apa adanya (tanpa re-encode).
 * Output selalu PNG — Colab menerima format apa pun dan hasil akhirnya
 * memang PNG; stiker WebP (termasuk animasi, diambil frame pertama) pun
 * tertangani.
 */
async function downscaleToMaxSide(buffer: Buffer, maxSide: number): Promise<Buffer> {
  const dims = await getImageDimensions(buffer)
  if (Math.max(dims.width, dims.height) <= maxSide) return buffer
  return sharp(buffer, { page: 0 })
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer()
}

/**
 * Satu percobaan upscale via Colab (`POST {url}/upscale`, multipart `file`
 * + form `model`). Tanpa auth header — notebook tidak memakai autentikasi;
 * URL ngrok yang tak bisa ditebak adalah satu-satunya perlindungan
 * endpoint. Throw bila Colab dicoba tapi gagal (timeout, tidak terjangkau,
 * HTTP non-2xx, respons bukan PNG) — pemanggil TIDAK jatuh ke PicWish
 * (D1) dan meneruskan error jujur ke user.
 */
async function tryUpscaleViaColab(
  imageBuffer: Buffer,
  model: string,
  url: string,
  options: UpscaleOptions,
): Promise<{ buffer: Buffer; outputPx: string }> {
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.colabTimeoutMs ?? UPSCALE_COLAB_TIMEOUT_MS
  const form = new FormData()
  form.append('file', new Blob([imageBuffer], { type: 'image/png' }), 'image.png')
  form.append('model', model)
  let res: Response
  try {
    res = await fetchFn(`${url}/upscale`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    // Termasuk AbortError saat timeout — respons telat diabaikan.
    throw new Error(
      `Server HD tidak bisa dijangkau (${err instanceof Error ? err.name : 'UnknownError'}). Coba lagi nanti ya~`,
    )
  }
  if (!res.ok) {
    if (res.status === 413) {
      throw new Error('Gambar terlalu besar untuk server HD.')
    }
    throw new Error(`Server HD gagal memproses gambar (${res.status}). Coba lagi nanti ya~`)
  }
  const arrayBuffer = await res.arrayBuffer()
  if (arrayBuffer.byteLength === 0) {
    throw new Error('Server HD mengembalikan gambar kosong.')
  }
  if (arrayBuffer.byteLength > MAX_OUTPUT_BYTES) {
    throw new Error('Ukuran hasil HD melebihi batas 20 MB.')
  }
  const resultBuffer = Buffer.from(arrayBuffer)
  // Colab selalu mengembalikan PNG — respons 200 yang bukan PNG (mis.
  // halaman peringatan ngrok) ditolak supaya tidak terkirim ke user.
  if (resultBuffer.length < 8 || resultBuffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('Server HD mengembalikan data yang bukan gambar.')
  }
  const outputPx = res.headers.get('x-output-px')?.trim() || (await outputPxOf(resultBuffer))
  return { buffer: resultBuffer, outputPx }
}

export async function upscaleImage(
  imageBuffer: Buffer,
  options: UpscaleOptions = {},
): Promise<UpscaleResult> {
  const t0 = Date.now()

  if (imageBuffer.length === 0) {
    throw new Error('Gambar kosong.')
  }
  if (imageBuffer.length > MAX_INPUT_BYTES) {
    throw new Error(`Gambar terlalu besar (maksimal ${MAX_INPUT_BYTES / (1024 * 1024)} MB).`)
  }

  const colabUrl = options.colabUrl ?? colabUpscaleUrl()
  const colabEnabled = options.colabEnabled ?? isColabUpscaleEnabled()
  const model = options.model ?? upscaleModel()
  if (!colabEnabled || !colabUrl) {
    logHdAttempt({
      engine: 'colab',
      outcome: 'skipped',
      latencyMs: Date.now() - t0,
      reason: !colabEnabled ? 'disabled' : 'no-url',
    })
    throw new Error('Server HD sedang tidak tersedia. Coba lagi nanti ya~')
  }

  // Cap input 1024 px (downscale bila perlu) — lihat komentar modul.
  let input: Buffer
  let inputPx: string
  try {
    const dims = await getImageDimensions(imageBuffer)
    inputPx = `${dims.width}x${dims.height}`
    input = await downscaleToMaxSide(imageBuffer, UPSCALE_MAX_SIDE_PX)
  } catch (err) {
    if (err instanceof Error && err.message === 'Gambar tidak bisa dibaca.') throw err
    throw new Error('Gambar tidak bisa dibaca.')
  }

  // Cache sadar-engine: kunci membawa model supaya hasil satu engine
  // tidak pernah tertukar dengan engine lain (pelajaran cache suara TTS).
  const cacheKey = `colab-${model}:${sha256(input)}`
  const cached = getCachedUpscale(cacheKey)
  if (cached) {
    return {
      buffer: cached.data,
      latencyMs: Date.now() - t0,
      fromCache: true,
      model,
      outputPx: cached.outputPx,
    }
  }

  let result: { buffer: Buffer; outputPx: string }
  try {
    result = await tryUpscaleViaColab(input, model, colabUrl, options)
  } catch (err) {
    logHdAttempt({
      engine: 'colab',
      outcome: 'failed',
      latencyMs: Date.now() - t0,
      inputPx,
      reason: 'colab-error',
      error: err instanceof Error ? err.message : 'UnknownError',
    })
    throw err
  }
  logHdAttempt({
    engine: 'colab',
    outcome: 'success',
    latencyMs: Date.now() - t0,
    inputPx,
    outputPx: result.outputPx,
  })
  putCachedUpscale(cacheKey, result.buffer, result.outputPx)

  return {
    buffer: result.buffer,
    latencyMs: Date.now() - t0,
    fromCache: false,
    model,
    outputPx: result.outputPx,
  }
}
