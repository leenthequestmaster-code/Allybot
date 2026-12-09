/**
 * Tests untuk smart crop stiker (analisis konten sebelum crop 1:1).
 *
 * Covered:
 * 1. Unit murni: findBestSquareWindow / computeInterestMap / explicitCropFilter.
 * 2. analyzeImageBufferSmartCrop: subjek di pinggir → jendela bergeser;
 *    gambar polos/kotak → null (fallback center).
 * 3. Jalur sharp asli (transformer + smeme + spack): subjek di pinggir
 *    selamat di output 512x512, sementara center crop memotongnya habis.
 * 4. Jalur ffmpeg asli (transformer video + analyzeVideoFile): video
 *    1280x720 dengan subjek di pinggir → filter crop eksplisit + output
 *    512x512 memuat subjek.
 * 5. Regresi: filter builders tanpa window tetap mengembalikan string
 *    center PR #57; !autocrop off tetap letterbox.
 */
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import sharp from 'sharp'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  FfmpegMediaTransformer, stickerImageFilter, stickerVideoFilter,
} from '../dist/media.js'
import {
  soundStickerVideoFilter, soundStickerImageFilter,
} from '../dist/services/sound-sticker.js'
import {
  analyzeImageBufferSmartCrop, analyzeVideoFileSmartCrop,
  computeInterestMap, explicitCropFilter, findBestSquareWindow,
} from '../dist/services/smart-crop.js'
import { VisualCardService } from '../dist/services/visual-card-service.js'
import {
  startSpackSession, finishSpackSession, cancelSpackSession, addImageToSpack,
} from '../dist/services/spack-session.js'

const execFileAsync = promisify(execFile)

async function ffmpegAvailable() {
  try {
    await execFileAsync('ffmpeg', ['-version'])
    return true
  } catch {
    return false
  }
}

function stubRunner() {
  const calls = []
  const runner = async (args) => {
    calls.push([...args])
    return new Uint8Array([1, 2, 3])
  }
  return { runner, calls }
}

function vfArg(calls, index = 0) {
  const args = calls[index]
  const at = args.indexOf('-vf')
  assert.notEqual(at, -1, 'expected -vf in ffmpeg args')
  return args[at + 1]
}

/** Gambar 512x256: latar putih + kotak merah jenuh di sepertiga kiri. */
async function redLeftPng() {
  const svg = '<svg width="512" height="256" xmlns="http://www.w3.org/2000/svg">'
    + '<rect width="100%" height="100%" fill="white"/>'
    + '<rect x="20" y="60" width="60" height="130" fill="#ff0000"/></svg>'
  return sharp(Buffer.from(svg)).png().toBuffer()
}

/** Gambar 256x512: latar putih + kotak merah jenuh di sepertiga atas. */
async function redTopPng() {
  const svg = '<svg width="256" height="512" xmlns="http://www.w3.org/2000/svg">'
    + '<rect width="100%" height="100%" fill="white"/>'
    + '<rect x="60" y="20" width="130" height="60" fill="#ff0000"/></svg>'
  return sharp(Buffer.from(svg)).png().toBuffer()
}

async function countRed(buf) {
  const { data, info } = await sharp(buf, { page: 0 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let red = 0
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] < 80) red++
  }
  return red
}

function interestWithBlob(width, height, x0, y0, x1, y1, value = 1) {
  const interest = new Float32Array(width * height)
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) interest[y * width + x] = value
  }
  return interest
}

// --- 1. Unit murni ---

test('findBestSquareWindow: blob kiri → jendela geser kiri; blob kanan → geser kanan', () => {
  // Seri (jendela sama-sama memuat blob penuh) dimenangkan posisi paling
  // tengah — crop sedekat mungkin ke tengah sambil memuat subjek.
  const left = findBestSquareWindow(64, 36, interestWithBlob(64, 36, 2, 7, 10, 24))
  assert.deepEqual(left, { x: 2, y: 0, size: 36 })
  const right = findBestSquareWindow(64, 36, interestWithBlob(64, 36, 54, 7, 62, 24))
  assert.deepEqual(right, { x: 26, y: 0, size: 36 })
  const bottom = findBestSquareWindow(36, 64, interestWithBlob(36, 64, 7, 54, 24, 62))
  assert.deepEqual(bottom, { x: 0, y: 26, size: 36 })
})

test('findBestSquareWindow: seragam / kosong / kotak → null (fallback center)', () => {
  assert.equal(findBestSquareWindow(64, 36, new Float32Array(64 * 36).fill(0.5)), null)
  assert.equal(findBestSquareWindow(64, 36, new Float32Array(64 * 36)), null)
  assert.equal(findBestSquareWindow(32, 32, interestWithBlob(32, 32, 2, 2, 10, 10)), null)
  assert.equal(findBestSquareWindow(1, 1, new Float32Array([1])), null)
})

test('computeInterestMap: piksel merah jauh lebih menarik daripada putih', () => {
  const rgb = new Uint8Array([255, 0, 0, 255, 255, 255])
  const interest = computeInterestMap(2, 1, rgb)
  assert.ok(interest[0] > interest[1])
  assert.ok(interest[0] > 0.9)
})

test('explicitCropFilter: koordinat eksplisit tanpa min()', () => {
  assert.equal(explicitCropFilter({ x: 10, y: 0, size: 720 }), 'crop=720:720:10:0')
})

// --- 2. Analisis gambar ---

test('analyzeImageBufferSmartCrop: subjek pinggir → jendela bergeser; polos/kotak → null', async () => {
  const left = await analyzeImageBufferSmartCrop(await redLeftPng())
  assert.deepEqual(left, { x: 0, y: 0, size: 256 })
  const top = await analyzeImageBufferSmartCrop(await redTopPng())
  assert.deepEqual(top, { x: 0, y: 0, size: 256 })
  const blank = await sharp({
    create: { width: 512, height: 256, channels: 3, background: { r: 255, g: 255, b: 255 } },
  }).png().toBuffer()
  assert.equal(await analyzeImageBufferSmartCrop(blank), null)
  const square = await sharp({
    create: { width: 256, height: 256, channels: 3, background: { r: 255, g: 0, b: 0 } },
  }).png().toBuffer()
  assert.equal(await analyzeImageBufferSmartCrop(square), null)
  assert.equal(await analyzeImageBufferSmartCrop(Buffer.from([1, 2, 3])), null)
})

// --- 5. Regresi filter builders ---

test('filter builders: dengan window → crop eksplisit; tanpa window → string center PR #57', () => {
  const win = { x: 10, y: 0, size: 720 }
  assert.equal(stickerVideoFilter(true, win), 'fps=10,crop=720:720:10:0,scale=512:512,format=rgba')
  assert.equal(stickerImageFilter(true, win), 'crop=720:720:10:0,scale=512:512,format=rgba')
  assert.equal(soundStickerVideoFilter(12, true, win), 'fps=12,crop=720:720:10:0,scale=512:512,format=rgba')
  assert.equal(soundStickerImageFilter(true, win), 'crop=720:720:10:0,scale=512:512,format=rgba')
  assert.equal(stickerVideoFilter(true), 'fps=10,crop=min(iw\\,ih):min(iw\\,ih),scale=512:512,format=rgba')
  assert.equal(soundStickerImageFilter(true), 'crop=min(iw\\,ih):min(iw\\,ih),scale=512:512,format=rgba')
  assert.match(stickerVideoFilter(false, win), /force_original_aspect_ratio=decrease,pad=512:512/)
})

// --- 3. Jalur sharp asli ---

test('transformer gambar: smart crop menyelamatkan subjek pinggir, center memotongnya', async () => {
  const input = await redLeftPng()
  const transformer = new FfmpegMediaTransformer()
  const out = await transformer.transform(new Uint8Array(input), 'image/png', 'image', 'sticker', { autocrop: true })
  assert.ok((await countRed(Buffer.from(out))) > 1000, 'subjek merah harus selamat di output smart crop')
  // Kontrol: center cover yang lama memotong kotak merah sampai habis.
  const center = await sharp(input).resize(512, 512, { fit: 'cover' }).png().toBuffer()
  assert.equal(await countRed(center), 0)
  // OFF tetap letterbox: sudut transparan, subjek utuh.
  const letterboxed = await transformer.transform(new Uint8Array(input), 'image/png', 'image', 'sticker', { autocrop: false })
  const { data } = await sharp(Buffer.from(letterboxed)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(data[3], 0)
  assert.ok((await countRed(Buffer.from(letterboxed))) > 1000)
})

test('renderSmemeStatic: smart crop menyelamatkan subjek pinggir', async () => {
  const input = await redLeftPng()
  const out = await VisualCardService.renderSmemeStatic(input, 'ATAS', 'BAWAH', 50, true)
  assert.ok((await countRed(out)) > 500, 'subjek merah harus selamat di smeme smart crop')
})

test('finishSpackSession: smart crop menyelamatkan subjek pinggir di pack', async () => {
  const input = await redLeftPng()
  const remote = '120363000000000021@g.us'
  startSpackSession(remote, '6281200000101@s.whatsapp.net', 'PackSmart')
  for (let i = 0; i < 3; i++) await addImageToSpack(remote, input, 'image')
  const done = await finishSpackSession(remote, { autocrop: true })
  assert.ok(!('error' in done))
  assert.ok((await countRed(done.stickerBuffers[0])) > 500, 'subjek merah harus selamat di spack smart crop')
  await cancelSpackSession(remote)
})

// --- 4. Jalur ffmpeg asli ---

const videoDir = mkdtempSync(join(tmpdir(), 'allybot-smartcrop-vid-'))
after(() => rmSync(videoDir, { recursive: true, force: true }))

async function synthVideoMp4(t) {
  if (!(await ffmpegAvailable())) {
    t.skip('ffmpeg tidak tersedia')
    return null
  }
  const outPath = join(videoDir, `in-${Math.random().toString(36).slice(2, 8)}.mp4`)
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=white:s=1280x720:d=2',
    '-vf', 'drawbox=x=20:y=200:w=120:h=320:color=red:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outPath,
  ])
  const { readFileSync } = await import('node:fs')
  return { path: outPath, buffer: readFileSync(outPath) }
}

test('analyzeVideoFileSmartCrop: video 1280x720 subjek kiri → jendela x kecil', async (t) => {
  const vid = await synthVideoMp4(t)
  if (!vid) return
  const win = await analyzeVideoFileSmartCrop(vid.path)
  assert.ok(win, 'analisis video harus mengembalikan jendela')
  assert.equal(win.size, 720)
  assert.ok(win.x < 360, `jendela harus geser kiri, dapat x=${win.x}`)
  assert.equal(win.y, 0)
})

test('transformer video: stub runner menerima filter crop eksplisit smart', async (t) => {
  const vid = await synthVideoMp4(t)
  if (!vid) return
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  await transformer.transform(new Uint8Array(vid.buffer), 'video/mp4', 'video', 'sticker', { autocrop: true })
  const vf = vfArg(calls, 0)
  const m = vf.match(/crop=720:720:(\d+):0/)
  assert.ok(m, `filter harus crop eksplisit 720x720, dapat: ${vf}`)
  assert.ok(Number(m[1]) < 360, `x harus < 360, dapat ${m[1]}`)
})

test('transformer video: filter smart dijalankan ffmpeg ke file → 512x512 memuat subjek', async (t) => {
  const vid = await synthVideoMp4(t)
  if (!vid) return
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  await transformer.transform(new Uint8Array(vid.buffer), 'video/mp4', 'video', 'sticker', { autocrop: true })
  const vf = vfArg(calls, 0)
  // Output ke FILE (bukan pipe): muxer libwebp bisa seek & patch ukuran RIFF,
  // sehingga sharp bisa membaca hasilnya — pola yang sama dipakai tes PR #57.
  const outPath = join(videoDir, `smart-out-${Math.random().toString(36).slice(2, 8)}.webp`)
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-y', '-i', vid.path, '-vf', vf,
    '-c:v', 'libwebp', '-lossless', '0', '-q:v', '45', '-compression_level', '4',
    '-loop', '0', '-f', 'webp', outPath,
  ])
  const meta = await sharp(outPath).metadata()
  assert.equal(meta.width, 512)
  assert.equal(meta.height, 512)
  assert.ok((await countRed(readFileSync(outPath))) > 0, 'subjek merah harus selamat di stiker video')
})

test('transformer video: input rusak → fallback center, tidak throw', async () => {
  const { runner, calls } = stubRunner()
  const transformer = new FfmpegMediaTransformer(runner)
  await transformer.transform(new Uint8Array([9]), 'video/mp4', 'video', 'sticker', { autocrop: true })
  assert.equal(vfArg(calls, 0), 'fps=10,crop=min(iw\\,ih):min(iw\\,ih),scale=512:512,format=rgba')
})
