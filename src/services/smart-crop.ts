/**
 * Smart crop stiker: analisis konten sebelum crop ke 1:1.
 *
 * Autocrop lama buta konten — crop tengah geometris (`crop=min(iw,ih)` /
 * sharp `cover`), jadi subjek di luar tengah kepotong. Modul ini mencari
 * jendela 1:1 yang paling "menarik" dari peta saliency ringan:
 * saturasi + magnitudo edge, tanpa dependensi/model baru.
 *
 * Aturan keras: analisis TIDAK BOLEH menggagalkan stiker. Setiap kegagalan
 * (format aneh, ffmpeg/sharp error, timeout, tidak ada sinyal) mengembalikan
 * `null` → pemanggil memakai center crop seperti sebelumnya.
 */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'

const execFileAsync = promisify(execFile)

/** Jendela crop 1:1 dalam koordinat resolusi penuh (sudut kiri-atas + sisi). */
export interface SmartCropWindow {
  readonly x: number
  readonly y: number
  readonly size: number
}

/** Sisi panjang saat downscale untuk analisis (kecil = cepat, cukup akurat). */
const SMALL_LONG_SIDE = 64
/** Jendela smart harus mengalahkan center minimal segini, kalau tidak center. */
const MIN_IMPROVEMENT_RATIO = 1.15
const IMAGE_ANALYSIS_TIMEOUT_MS = 3_000
const VIDEO_ANALYSIS_TIMEOUT_MS = 8_000

/**
 * Peta ketertarikan per piksel (row-major, `width * height`): saturasi
 * (0..1) + magnitudo edge vs tetangga kanan/bawah (0..2). `rgb` = 3 channel.
 */
export function computeInterestMap(width: number, height: number, rgb: Uint8Array): Float32Array {
  const interest = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const r = rgb[i]
      const g = rgb[i + 1]
      const b = rgb[i + 2]
      const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255
      const gray = (r + g + b) / 3
      let edge = 0
      if (x + 1 < width) {
        const j = i + 3
        edge += Math.abs(gray - (rgb[j] + rgb[j + 1] + rgb[j + 2]) / 3) / 255
      }
      if (y + 1 < height) {
        const j = i + width * 3
        edge += Math.abs(gray - (rgb[j] + rgb[j + 1] + rgb[j + 2]) / 3) / 255
      }
      interest[y * width + x] = sat + edge
    }
  }
  return interest
}

/**
 * Jendela 1:1 terbaik (koordinat ruang peta yang sama) via summed-area table.
 * Seri dimenangkan posisi paling tengah; bila jendela terbaik tidak
 * mengalahkan center secara jelas, kembalikan `null` (pakai center).
 */
export function findBestSquareWindow(width: number, height: number, interest: Float32Array): SmartCropWindow | null {
  const size = Math.min(width, height)
  if (size < 2 || interest.length !== width * height) return null
  const iw = width + 1
  const integral = new Float64Array(iw * (height + 1))
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    for (let x = 0; x < width; x++) {
      rowSum += interest[y * width + x]
      integral[(y + 1) * iw + (x + 1)] = integral[y * iw + (x + 1)] + rowSum
    }
  }
  const windowSum = (x: number, y: number): number =>
    integral[(y + size) * iw + (x + size)]
    - integral[y * iw + (x + size)]
    - integral[(y + size) * iw + x]
    + integral[y * iw + x]
  const cx = Math.floor((width - size) / 2)
  const cy = Math.floor((height - size) / 2)
  const centerSum = windowSum(cx, cy)
  // Urutkan posisi berdasarkan jarak ke tengah: seri → posisi paling tengah menang.
  const positions: Array<readonly [number, number]> = []
  for (let y = 0; y <= height - size; y++) {
    for (let x = 0; x <= width - size; x++) positions.push([x, y])
  }
  positions.sort((a, b) => {
    const da = Math.abs(a[0] + size / 2 - width / 2) + Math.abs(a[1] + size / 2 - height / 2)
    const db = Math.abs(b[0] + size / 2 - width / 2) + Math.abs(b[1] + size / 2 - height / 2)
    return da - db
  })
  let bestX = cx
  let bestY = cy
  let bestSum = centerSum
  for (const [x, y] of positions) {
    const s = windowSum(x, y)
    if (s > bestSum + 1e-9) {
      bestX = x
      bestY = y
      bestSum = s
    }
  }
  if (bestSum <= 0) return null
  if (bestSum < centerSum * MIN_IMPROVEMENT_RATIO) return null
  return { x: bestX, y: bestY, size }
}

/** Petakan jendela dari ruang downscale ke koordinat resolusi penuh. */
export function mapWindowToFullRes(
  smallW: number, smallH: number, fullW: number, fullH: number,
  win: SmartCropWindow,
): SmartCropWindow {
  const f = smallW / fullW // == smallH / fullH (fit:inside menjaga aspek)
  const size = Math.min(fullW, fullH)
  const x = Math.max(0, Math.min(fullW - size, Math.round(win.x / f)))
  const y = Math.max(0, Math.min(fullH - size, Math.round(win.y / f)))
  return { x, y, size }
}

/** Analisis satu gambar (buffer): downscale → peta saliency → jendela terbaik. */
export async function analyzeImageBufferSmartCrop(buffer: Buffer): Promise<SmartCropWindow | null> {
  return withTimeout((async (): Promise<SmartCropWindow | null> => {
    try {
      const meta = await sharp(buffer).metadata()
      const fullW = meta.width ?? 0
      const fullH = meta.height ?? 0
      if (!fullW || !fullH || Math.min(fullW, fullH) < 2 || fullW === fullH) return null
      const { data, info } = await sharp(buffer)
        .resize(SMALL_LONG_SIDE, SMALL_LONG_SIDE, { fit: 'inside' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      if (info.channels !== 3) return null
      const interest = computeInterestMap(info.width, info.height, data)
      const small = findBestSquareWindow(info.width, info.height, interest)
      if (!small) return null
      return mapWindowToFullRes(info.width, info.height, fullW, fullH, small)
    } catch {
      return null
    }
  })(), IMAGE_ANALYSIS_TIMEOUT_MS)
}

/** Ekstrak satu frame tengah dari file video, lalu analisis sebagai gambar. */
export async function analyzeVideoFileSmartCrop(filePath: string): Promise<SmartCropWindow | null> {
  return withTimeout((async (): Promise<SmartCropWindow | null> => {
    try {
      let seekSec = 0
      try {
        const { stdout } = await execFileAsync(
          'ffprobe',
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
          { timeout: 5_000, maxBuffer: 1024 * 1024 },
        )
        const dur = Number.parseFloat(String(stdout).trim())
        if (Number.isFinite(dur) && dur > 0) seekSec = dur / 2
      } catch {
        seekSec = 0
      }
      for (const t of seekSec > 0 ? [seekSec, 0] : [0]) {
        try {
          const { stdout } = await execFileAsync(
            'ffmpeg',
            ['-hide_banner', '-v', 'error', '-ss', String(t), '-i', filePath,
              '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
            { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' },
          )
          const frame = stdout as unknown as Buffer
          if (frame?.length) return await analyzeImageBufferSmartCrop(frame)
        } catch {
          // Coba timestamp berikutnya (t=0); gagal lagi → null di bawah.
        }
      }
      return null
    } catch {
      return null
    }
  })(), VIDEO_ANALYSIS_TIMEOUT_MS)
}

/** Analisis video dari buffer (tulis ke file temp, analisis, bersihkan). */
export async function analyzeVideoBufferSmartCrop(buffer: Buffer): Promise<SmartCropWindow | null> {
  const workDir = await mkdtemp(join(tmpdir(), 'allybot-smartcrop-'))
  try {
    const inPath = join(workDir, 'in.bin')
    await writeFile(inPath, buffer)
    return await analyzeVideoFileSmartCrop(inPath)
  } catch {
    return null
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Filter crop ffmpeg dengan koordinat eksplisit. Koordinat integer + pemisah
 * titik-dua aman di filtergraph/filter_complex — tidak ada `min()` sehingga
 * tidak butuh escaping koma (berbeda dengan STICKER_CROP_FILTER).
 */
export function explicitCropFilter(window: SmartCropWindow): string {
  return `crop=${window.size}:${window.size}:${window.x}:${window.y}`
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(null as T), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
