/**
 * Image Upscaler Service for Allybot
 *
 * Engine: ONNX Runtime lokal di VPS — Real-ESRGAN `animevideov3` via
 * sidecar Python `scripts/upscale-onnx.py`, di-spawn dari Node seperti
 * `whisper-cli` di STT (PR feat/hd-onnx-local). Pengganti Colab yang
 * diputus Vallen 2026-12-10: gambar member TIDAK PERNAH keluar dari VPS.
 *
 * TANPA fallback PicWish (keputusan Vallen 2026-12-08 ~22:46 WIB, D1:
 * konsistensi hasil). ONNX gagal → error jujur.
 *
 * Termasuk cache SHA-256 sadar-engine (TTL 1 jam) dan batas input/output.
 * Input di-downscale ke sisi terpanjang 1024 px sebelum diproses
 * (benchmark Hyperion 2026-12-10: 512 px ~6–14 dtk, 1024 px ~31–38 dtk
 * di jam sepi; 1024 px jalan tiled-128). Gambar 1024 px yang diproses
 * saat MemAvailable < 3 GB di-downscale dulu ke 512 px (RAM guard) dan
 * penurunan itu disebut jujur di caption balasan.
 * Path model TIDAK PERNAH di-log dan TIDAK PERNAH muncul di balasan user
 * (pola yang sama dengan URL Colab dulu).
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

export interface UpscaleResult {
  readonly buffer: Buffer
  readonly latencyMs: number
  readonly fromCache: boolean
  /** Model yang dipakai, selalu 'animevideov3' (bobot ONNX lokal). */
  readonly model: string
  /** Dimensi output, mis. '2048x2048' — dipakai nama file dokumen. */
  readonly outputPx: string
  /** True bila input 1024 px diturunkan dulu ke 512 px oleh RAM guard. */
  readonly ramDownscaled: boolean
}

export interface UpscaleOptions {
  /** Override path file model untuk tes; produksi memakai `HD_ONNX_MODEL_PATH` atau default. */
  readonly modelPath?: string
  /** Override path skrip sidecar untuk tes; produksi memakai `HD_ONNX_SIDECAR_PATH` atau repo `scripts/`. */
  readonly sidecarPath?: string
  /** Override interpreter Python untuk tes; produksi memakai `HD_ONNX_PYTHON` atau `python3`. */
  readonly pythonPath?: string
  /** Override timeout spawn untuk tes; produksi 180 dtk. */
  readonly timeoutMs?: number
  /** Override MemAvailable (KiB) untuk tes; produksi dibaca dari `/proc/meminfo`. */
  readonly memAvailableKb?: number
}

/**
 * Timeout satu job ONNX 180 dtk: kasus 1024 px ~31–38 dtk di jam sepi,
 * ~188 dtk di load berat — masih jauh di bawah deadline turn G8 (300 dtk)
 * sehingga masih ada ruang untuk unduh + kirim.
 */
export const UPSCALE_TIMEOUT_MS = 180_000
/** Sisi terpanjang input yang diproses (lebih besar di-downscale). */
export const UPSCALE_MAX_SIDE_PX = 1024
/** Model ONNX default (lisensi BSD-3-Clause, resmi Real-ESRGAN). */
export const UPSCALE_DEFAULT_MODEL = 'animevideov3'
/**
 * File model ONNX di VPS (TIDAK di-commit ke git — 1,2 MB, di luar repo).
 * Disalin dari file benchmark `/tmp/onnx-hd-bench/model_fp16.onnx`
 * (1.253.495 byte, sha256 `3e8ba049…c144c9`) ke path durable ini.
 */
export const UPSCALE_ONNX_MODEL_PATH = '/opt/tools/realesrgan/model_fp16.onnx'
/** Batas RAM guard: input 1024 px hanya jalan bila MemAvailable ≥ 3 GB. */
export const HD_RAM_GUARD_MIN_KB = 3 * 1024 * 1024
/** Sisi terpanjang yang dipakai RAM guard saat menurunkan input 1024 px. */
export const HD_RAM_GUARD_DOWNSCALE_SIDE = 512

const MAX_INPUT_BYTES = 10 * 1024 * 1024 // 10 MB
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024 // 20 MB

const UPSCALE_CACHE_TTL_MS = 3600_000 // 1 hour
const UPSCALE_CACHE_MAX = 200
const _upscaleCache = new Map<string, { ts: number; data: Buffer; outputPx: string; ramDownscaled: boolean }>()

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function getCachedUpscale(key: string): { data: Buffer; outputPx: string; ramDownscaled: boolean } | null {
  const entry = _upscaleCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts > UPSCALE_CACHE_TTL_MS) {
    _upscaleCache.delete(key)
    return null
  }
  return { data: entry.data, outputPx: entry.outputPx, ramDownscaled: entry.ramDownscaled }
}

function putCachedUpscale(key: string, data: Buffer, outputPx: string, ramDownscaled: boolean): void {
  if (_upscaleCache.size >= UPSCALE_CACHE_MAX) {
    const oldestKey = _upscaleCache.keys().next().value
    if (oldestKey) _upscaleCache.delete(oldestKey)
  }
  _upscaleCache.set(key, { ts: Date.now(), data, outputPx, ramDownscaled })
}

/** Path file model ONNX (`HD_ONNX_MODEL_PATH`, default path durable VPS). */
export function onnxModelPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.HD_ONNX_MODEL_PATH?.trim() || UPSCALE_ONNX_MODEL_PATH
}

/**
 * Path skrip sidecar (`HD_ONNX_SIDECAR_PATH`, default `scripts/` repo —
 * `import.meta.url` di `src/` maupun `dist/` sama-sama menunjuk ke root
 * repo, jadi tidak perlu disalin postbuild).
 */
export function onnxSidecarPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.HD_ONNX_SIDECAR_PATH?.trim() || fileURLToPath(new URL('../../scripts/upscale-onnx.py', import.meta.url))
}

/** Interpreter Python sidecar (`HD_ONNX_PYTHON`, default `python3`). */
export function onnxPythonPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.HD_ONNX_PYTHON?.trim() || 'python3'
}

/**
 * MemAvailable (KiB) dari `/proc/meminfo`, atau `null` bila tidak bisa
 * dibaca (bukan Linux / format tak dikenal) — pemanggil fail open tanpa
 * RAM guard bila null.
 */
export function getMemAvailableKb(meminfoPath = '/proc/meminfo'): number | null {
  try {
    const text = readFileSync(meminfoPath, 'utf8')
    const match = text.match(/^MemAvailable:\s+(\d+)\s+kB$/m)
    if (!match) return null
    const kb = Number(match[1])
    return Number.isFinite(kb) ? kb : null
  } catch {
    return null
  }
}

// Semaphore upscale 1 slot global, pola G2 (cermin tryAcquireSttSlot):
// coba-ambil, gagal → null. BUKAN antrean — antrean menumpuk beban di
// single instance. Pemanggil memegang slot selama job ONNX, lalu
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
 * upaya ONNX — engine, hasil, durasi, dimensi input/output, alasan.
 * TIDAK PERNAH me-log isi gambar atau path model. Gagal → `console.warn`,
 * sisanya `console.info` (pola `[stt]` yang sudah ada).
 */
export interface HdAttemptLog {
  readonly engine: 'onnx'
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
 * Output selalu PNG — sidecar menerima PNG dan hasil akhirnya memang PNG;
 * stiker WebP (termasuk animasi, diambil frame pertama) pun tertangani.
 */
async function downscaleToMaxSide(buffer: Buffer, maxSide: number): Promise<Buffer> {
  const dims = await getImageDimensions(buffer)
  if (Math.max(dims.width, dims.height) <= maxSide) return buffer
  return sharp(buffer, { page: 0 })
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer()
}

class SidecarTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`sidecar timeout after ${timeoutMs}ms`)
    this.name = 'SidecarTimeoutError'
  }
}

interface SpawnResult {
  stdout: string
  stderr: string
}

/**
 * Jalankan satu proses sidecar dengan timeout (cermin `runCommand` STT):
 * timeout → SIGKILL + `SidecarTimeoutError`; exit non-zero → Error dengan
 * ekor stderr; spawn gagal (mis. interpreter tak ada) → Error bawaan.
 */
function runSidecarProcess(command: string, args: readonly string[], timeoutMs: number): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(command, [...args])
    } catch (err) {
      reject(err)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill('SIGKILL')
      } catch {
        // best-effort
      }
      reject(new SidecarTimeoutError(timeoutMs))
    }, timeoutMs)
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8')
    })
    // stderr hanya untuk diagnosis — tidak pernah di-log isinya utuh oleh
    // pemanggil (ekor ≤300 karakter masuk log `[hd]`, tanpa path).
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8')
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        resolve({ stdout, stderr })
      } else {
        const tail = stderr.trim().slice(-500)
        reject(new Error(`sidecar exited with code ${code}${tail ? `: ${tail}` : ''}`))
      }
    })
  })
}

interface SidecarReport {
  readonly outputPx: string
  readonly tiled: boolean
  readonly elapsedMs: number
}

/**
 * Satu job ONNX via sidecar: tulis input PNG ke /tmp, spawn Python,
 * baca JSON satu baris dari stdout, validasi output PNG (magic bytes +
 * dimensi). Temp dir selalu dibersihkan. Throw bila sidecar gagal —
 * pemanggil TIDAK jatuh ke PicWish (D1) dan meneruskan error jujur.
 */
async function tryUpscaleViaOnnx(
  imageBuffer: Buffer,
  modelPath: string,
  sidecarPath: string,
  pythonPath: string,
  timeoutMs: number,
): Promise<{ buffer: Buffer; outputPx: string; report: SidecarReport }> {
  const workdir = mkdtempSync(join(tmpdir(), 'hd-onnx-'))
  const inPath = join(workdir, 'in.png')
  const outPath = join(workdir, 'out.png')
  try {
    writeFileSync(inPath, imageBuffer)
    let stdout: string
    try {
      ;({ stdout } = await runSidecarProcess(
        pythonPath,
        [sidecarPath, '--input', inPath, '--output', outPath, '--model', modelPath],
        timeoutMs,
      ))
    } catch (err) {
      if (err instanceof SidecarTimeoutError) {
        throw new Error('Proses HD kehabisan waktu. Coba lagi nanti ya~')
      }
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('Mesin HD lokal tidak bisa dijalankan. Coba lagi nanti ya~')
      }
      throw new Error('Proses HD gagal. Coba lagi nanti ya~')
    }
    let report: SidecarReport
    try {
      // Sidecar mencetak snake_case (`output_px`, `elapsed_ms`); dipetakan
      // ke camelCase di sini — JANGAN baca `parsed.outputPx` langsung.
      const parsed = JSON.parse(stdout.trim()) as {
        output_px?: unknown
        tiled?: unknown
        elapsed_ms?: unknown
      }
      if (typeof parsed.output_px !== 'string' || typeof parsed.tiled !== 'boolean') {
        throw new Error('bad report')
      }
      report = {
        outputPx: parsed.output_px,
        tiled: parsed.tiled,
        elapsedMs: typeof parsed.elapsed_ms === 'number' ? parsed.elapsed_ms : 0,
      }
    } catch {
      throw new Error('Mesin HD mengembalikan laporan yang tidak bisa dibaca.')
    }
    let resultBuffer: Buffer
    try {
      resultBuffer = readFileSync(outPath)
    } catch {
      throw new Error('Mesin HD tidak menghasilkan gambar.')
    }
    if (resultBuffer.length === 0) {
      throw new Error('Mesin HD mengembalikan gambar kosong.')
    }
    if (resultBuffer.length > MAX_OUTPUT_BYTES) {
      throw new Error('Ukuran hasil HD melebihi batas 20 MB.')
    }
    // Sidecar selalu menulis PNG — output yang bukan PNG ditolak supaya
    // tidak terkirim ke user.
    if (resultBuffer.length < 8 || resultBuffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      throw new Error('Mesin HD mengembalikan data yang bukan gambar.')
    }
    const measuredPx = await outputPxOf(resultBuffer)
    const outputPx = measuredPx === '?' ? report.outputPx : measuredPx
    return { buffer: resultBuffer, outputPx, report }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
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

  const model = UPSCALE_DEFAULT_MODEL
  const modelPath = options.modelPath ?? onnxModelPath()
  const sidecarPath = options.sidecarPath ?? onnxSidecarPath()
  const pythonPath = options.pythonPath ?? onnxPythonPath()
  const timeoutMs = options.timeoutMs ?? UPSCALE_TIMEOUT_MS
  if (!existsSync(modelPath)) {
    logHdAttempt({
      engine: 'onnx',
      outcome: 'skipped',
      latencyMs: Date.now() - t0,
      reason: 'no-model',
    })
    throw new Error('Mesin HD lokal belum siap. Coba lagi nanti ya~')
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

  // RAM guard: input 1024 px saat MemAvailable < 3 GB diturunkan dulu ke
  // 512 px (puncak RSS 1024 px ~2,5 GB; 512 px < 1 GB). Penurunan ini
  // dilaporkan lewat `ramDownscaled` supaya caption balasan jujur.
  // MemAvailable tak terbaca → fail open tanpa guard.
  let ramDownscaled = false
  try {
    const inputDims = await getImageDimensions(input)
    const memKb = options.memAvailableKb ?? getMemAvailableKb()
    if (
      memKb !== null &&
      memKb < HD_RAM_GUARD_MIN_KB &&
      Math.max(inputDims.width, inputDims.height) >= UPSCALE_MAX_SIDE_PX
    ) {
      input = await downscaleToMaxSide(input, HD_RAM_GUARD_DOWNSCALE_SIDE)
      ramDownscaled = true
    }
  } catch {
    // Dimensi sudah tervalidasi di atas; bila guard gagal, jalan terus
    // tanpa guard (fail open) — sidecar tetap memvalidasi inputnya.
  }

  // Cache sadar-engine: kunci membawa engine+model supaya hasil satu
  // engine tidak pernah tertukar dengan engine lain (pelajaran cache
  // suara TTS). Kunci dihitung dari input AKHIR (setelah RAM guard)
  // supaya hasil 512 px guard tidak tertukar dengan 1024 px normal.
  const cacheKey = `onnx-${model}:${sha256(input)}`
  const cached = getCachedUpscale(cacheKey)
  if (cached) {
    return {
      buffer: cached.data,
      latencyMs: Date.now() - t0,
      fromCache: true,
      model,
      outputPx: cached.outputPx,
      ramDownscaled: cached.ramDownscaled,
    }
  }

  let result: { buffer: Buffer; outputPx: string; report: SidecarReport }
  try {
    result = await tryUpscaleViaOnnx(input, modelPath, sidecarPath, pythonPath, timeoutMs)
  } catch (err) {
    logHdAttempt({
      engine: 'onnx',
      outcome: 'failed',
      latencyMs: Date.now() - t0,
      inputPx,
      reason: 'onnx-error',
      error: err instanceof Error ? err.message : 'UnknownError',
    })
    throw err
  }
  logHdAttempt({
    engine: 'onnx',
    outcome: 'success',
    latencyMs: Date.now() - t0,
    inputPx,
    outputPx: result.outputPx,
  })
  putCachedUpscale(cacheKey, result.buffer, result.outputPx, ramDownscaled)

  return {
    buffer: result.buffer,
    latencyMs: Date.now() - t0,
    fromCache: false,
    model,
    outputPx: result.outputPx,
    ramDownscaled,
  }
}
