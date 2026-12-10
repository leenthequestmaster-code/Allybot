/**
 * Unit tests for the local ONNX HD upscaler (PR feat/hd-onnx-local).
 *
 * The Node side spawns `scripts/upscale-onnx.py` (Python + onnxruntime),
 * like STT spawns `whisper-cli`. Two test seams:
 * 1. A stub sidecar (written to /tmp by this file) that mimics the
 *    sidecar protocol (one JSON line on stdout, PNG out) — used for
 *    cache, timeout, failure, RAM-guard and validation tests. Fast,
 *    no ONNX needed.
 * 2. One real-sidecar test against the production model file
 *    (`/opt/tools/realesrgan/model_fp16.onnx`) — skipped when the file
 *    is absent, so the suite stays green off-VPS.
 *
 * Covered:
 * 1. Real ONNX sidecar: 8x8 PNG → 32x32 PNG, model + outputPx reported.
 * 2. Engine-aware cache: second identical call is a cache hit (stub
 *    invoked once); a different input is a different cache key.
 * 3. Timeout (sleeping stub + short `timeoutMs`) → honest error.
 * 4. Failing sidecar / non-PNG output / missing python → honest errors.
 * 5. Missing model file → honest "belum siap" error without spawning.
 * 6. RAM guard: 1024 px input + MemAvailable < 3 GB → downscaled to
 *    512 px first (`ramDownscaled: true`, recorded input 512 px);
 *    plenty of RAM or small input → no downscale.
 * 7. Input downscale: 2048 px input is sent to the sidecar as 1024 px;
 *    small input is sent unchanged.
 * 8. Config helpers: model/sidecar/python path defaults + env overrides,
 *    `getMemAvailableKb` parsing.
 * 9. Upscale semaphore (1 slot, G2 pattern): second acquirer refused,
 *    slot reusable after release.
 * 10. Validation: empty buffer / oversize buffer rejected before spawn.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import sharp from 'sharp'
import {
  getImageDimensions,
  getMemAvailableKb,
  isUpscaleSlotHeld,
  onnxModelPath,
  onnxPythonPath,
  onnxSidecarPath,
  tryAcquireUpscaleSlot,
  upscaleImage,
  HD_RAM_GUARD_MIN_KB,
  UPSCALE_DEFAULT_MODEL,
  UPSCALE_MAX_SIDE_PX,
  UPSCALE_ONNX_MODEL_PATH,
} from '../src/services/upscaler.js'

const STUB_MODE_ENV = 'HD_TEST_STUB_MODE'
const STUB_COUNT_ENV = 'HD_TEST_COUNT_FILE'
const STUB_RECORD_ENV = 'HD_TEST_RECORD_FILE'

const STUB_SCRIPT = `
import argparse, json, os, sys, time
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument("--input", required=True)
ap.add_argument("--output", required=True)
ap.add_argument("--model", required=True)
ap.add_argument("--tile", type=int, default=128)
ap.add_argument("--pad", type=int, default=16)
ap.add_argument("--threads", type=int, default=4)
args = ap.parse_args()

mode = os.environ.get("HD_TEST_STUB_MODE", "ok")
count_file = os.environ.get("HD_TEST_COUNT_FILE")
if count_file:
    with open(count_file, "a") as f:
        f.write("x\\n")
if mode == "sleep":
    time.sleep(60)
if mode == "fail":
    print("boom: model corrupt (stub)", file=sys.stderr)
    sys.exit(3)

img = Image.open(args.input).convert("RGB")
record_file = os.environ.get("HD_TEST_RECORD_FILE")
if record_file:
    with open(record_file, "w") as f:
        f.write(f"{img.size[0]}x{img.size[1]}")
if mode == "text":
    with open(args.output, "w") as f:
        f.write("not an image")
else:
    out = img.resize((img.size[0] * 4, img.size[1] * 4), Image.LANCZOS)
    out.save(args.output, format="PNG")
print(json.dumps({
    "input_px": f"{img.size[0]}x{img.size[1]}",
    "output_px": f"{img.size[0] * 4}x{img.size[1] * 4}",
    "tiled": max(img.size) > 512,
    "elapsed_ms": 1,
    "model": "animevideov3",
}))
`

let stubPath = ''
let countFile = ''
let recordFile = ''
let fakeModelPath = ''

async function makePng(width: number, height: number, r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer()
}

function countCalls(): number {
  if (!existsSync(countFile)) return 0
  return readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length
}

function recordedInputPx(): string {
  return readFileSync(recordFile, 'utf8')
}

beforeAll(() => {
  const tag = `hd-test-${process.pid}`
  stubPath = join(tmpdir(), `${tag}-stub.py`)
  countFile = join(tmpdir(), `${tag}-count.txt`)
  recordFile = join(tmpdir(), `${tag}-record.txt`)
  fakeModelPath = join(tmpdir(), `${tag}-model.onnx`)
  writeFileSync(stubPath, STUB_SCRIPT)
  writeFileSync(fakeModelPath, 'fake-model-bytes')
})

afterAll(() => {
  for (const p of [stubPath, countFile, recordFile, fakeModelPath]) {
    rmSync(p, { force: true })
  }
})

beforeEach(() => {
  delete process.env.HD_ONNX_MODEL_PATH
  delete process.env.HD_ONNX_SIDECAR_PATH
  delete process.env.HD_ONNX_PYTHON
  delete process.env[STUB_MODE_ENV]
  delete process.env[STUB_COUNT_ENV]
  delete process.env[STUB_RECORD_ENV]
  rmSync(countFile, { force: true })
  rmSync(recordFile, { force: true })
})

afterEach(() => {
  delete process.env.HD_ONNX_MODEL_PATH
  delete process.env.HD_ONNX_SIDECAR_PATH
  delete process.env.HD_ONNX_PYTHON
  delete process.env[STUB_MODE_ENV]
  delete process.env[STUB_COUNT_ENV]
  delete process.env[STUB_RECORD_ENV]
})

/** Base options pointing at the stub sidecar + fake (existing) model file. */
function stubOptions(extra: Record<string, unknown> = {}) {
  return {
    modelPath: fakeModelPath,
    sidecarPath: stubPath,
    pythonPath: 'python3',
    ...extra,
  }
}

describe('onnx upscale config', () => {
  test('onnxModelPath defaults to the durable VPS path, env override wins', () => {
    assert.equal(onnxModelPath(), UPSCALE_ONNX_MODEL_PATH)
    assert.equal(UPSCALE_ONNX_MODEL_PATH, '/opt/tools/realesrgan/model_fp16.onnx')
    process.env.HD_ONNX_MODEL_PATH = '  /tmp/custom-model.onnx '
    assert.equal(onnxModelPath(), '/tmp/custom-model.onnx')
  })

  test('onnxSidecarPath defaults to repo scripts/upscale-onnx.py', () => {
    assert.ok(onnxSidecarPath().endsWith('scripts/upscale-onnx.py'))
    process.env.HD_ONNX_SIDECAR_PATH = '/tmp/custom-sidecar.py'
    assert.equal(onnxSidecarPath(), '/tmp/custom-sidecar.py')
  })

  test('onnxPythonPath defaults to python3, env override wins', () => {
    assert.equal(onnxPythonPath(), 'python3')
    process.env.HD_ONNX_PYTHON = '/usr/local/bin/python3.12'
    assert.equal(onnxPythonPath(), '/usr/local/bin/python3.12')
  })

  test('getMemAvailableKb parses /proc/meminfo, null when unreadable', () => {
    const meminfo = join(tmpdir(), `hd-test-${process.pid}-meminfo`)
    writeFileSync(meminfo, 'MemTotal:       7941000 kB\nMemFree:         428000 kB\nMemAvailable:   5149000 kB\n')
    try {
      assert.equal(getMemAvailableKb(meminfo), 5149000)
    } finally {
      rmSync(meminfo, { force: true })
    }
    assert.equal(getMemAvailableKb('/nonexistent/meminfo'), null)
  })

  test('constants: model animevideov3, max side 1024, RAM guard 3 GB', () => {
    assert.equal(UPSCALE_DEFAULT_MODEL, 'animevideov3')
    assert.equal(UPSCALE_MAX_SIDE_PX, 1024)
    assert.equal(HD_RAM_GUARD_MIN_KB, 3 * 1024 * 1024)
  })
})

describe('upscaleImage via local ONNX sidecar', () => {
  test('stub success returns PNG, model and outputPx; cache hit does not respawn', async () => {
    process.env[STUB_COUNT_ENV] = countFile
    const input = await makePng(8, 8, 255, 0, 0)

    const first = await upscaleImage(input, stubOptions())
    assert.equal(countCalls(), 1)
    assert.equal(first.fromCache, false)
    assert.equal(first.model, 'animevideov3')
    assert.equal(first.outputPx, '32x32')
    assert.equal(first.ramDownscaled, false)
    assert.ok(first.latencyMs >= 0)
    assert.equal(first.buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.deepEqual(await getImageDimensions(first.buffer), { width: 32, height: 32 })

    const second = await upscaleImage(input, stubOptions())
    assert.equal(second.fromCache, true)
    assert.deepEqual(second.buffer, first.buffer)
    assert.equal(countCalls(), 1)

    const other = await upscaleImage(await makePng(8, 8, 0, 0, 255), stubOptions())
    assert.equal(other.fromCache, false)
    assert.equal(countCalls(), 2)
  })

  test('sleeping sidecar + short timeout → honest error (no PicWish fallback)', async () => {
    process.env[STUB_MODE_ENV] = 'sleep'
    const input = await makePng(8, 8, 70, 80, 90)
    await assert.rejects(
      () => upscaleImage(input, stubOptions({ timeoutMs: 50 })),
      /Proses HD kehabisan waktu/,
    )
  })

  test('failing sidecar → honest error', async () => {
    process.env[STUB_MODE_ENV] = 'fail'
    const input = await makePng(8, 8, 100, 110, 120)
    await assert.rejects(() => upscaleImage(input, stubOptions()), /Proses HD gagal/)
  })

  test('sidecar writing non-PNG output → honest error', async () => {
    process.env[STUB_MODE_ENV] = 'text'
    const input = await makePng(8, 8, 130, 140, 150)
    await assert.rejects(() => upscaleImage(input, stubOptions()), /bukan gambar/)
  })

  test('missing model file → honest not-ready error without spawning', async () => {
    process.env[STUB_COUNT_ENV] = countFile
    const input = await makePng(8, 8, 160, 170, 180)
    await assert.rejects(
      () => upscaleImage(input, stubOptions({ modelPath: '/nonexistent/model_fp16.onnx' })),
      /Mesin HD lokal belum siap/,
    )
    assert.equal(countCalls(), 0)
  })

  test('missing python interpreter → honest error', async () => {
    const input = await makePng(8, 8, 190, 200, 210)
    await assert.rejects(
      () => upscaleImage(input, stubOptions({ pythonPath: '/nonexistent/python3' })),
      /tidak bisa dijalankan/,
    )
  })

  test('RAM guard: 1024 px input + low RAM → downscaled to 512 px first', async () => {
    process.env[STUB_RECORD_ENV] = recordFile
    const big = await makePng(1024, 512, 11, 22, 33)
    const result = await upscaleImage(
      big,
      stubOptions({ memAvailableKb: 2 * 1024 * 1024 }),
    )
    assert.equal(result.ramDownscaled, true)
    assert.equal(recordedInputPx(), '512x256')
    assert.equal(result.outputPx, '2048x1024')

    const normal = await upscaleImage(
      await makePng(1024, 512, 44, 55, 66),
      stubOptions({ memAvailableKb: 8 * 1024 * 1024 }),
    )
    assert.equal(normal.ramDownscaled, false)
    assert.equal(recordedInputPx(), '1024x512')
    assert.equal(normal.outputPx, '4096x2048')
  })

  test('RAM guard does not trigger for small input even with low RAM', async () => {
    process.env[STUB_RECORD_ENV] = recordFile
    const small = await makePng(64, 32, 77, 88, 99)
    const result = await upscaleImage(small, stubOptions({ memAvailableKb: 512 * 1024 }))
    assert.equal(result.ramDownscaled, false)
    assert.equal(recordedInputPx(), '64x32')
  })

  test('2048 px input is downscaled to 1024 px before the sidecar; small input sent unchanged', async () => {
    process.env[STUB_RECORD_ENV] = recordFile
    const big = await makePng(2048, 1024, 11, 22, 33)
    const result = await upscaleImage(big, stubOptions({ memAvailableKb: 8 * 1024 * 1024 }))
    assert.equal(result.outputPx, '4096x2048')
    assert.equal(recordedInputPx(), '1024x512')
    assert.equal(UPSCALE_MAX_SIDE_PX, 1024)

    // Warna dibedakan dari tes RAM-guard (64x32 77,88,99) supaya bukan
    // cache hit dari tes itu — cache modul ini hidup selama satu file tes.
    const small = await makePng(64, 32, 5, 6, 7)
    await upscaleImage(small, stubOptions({ memAvailableKb: 8 * 1024 * 1024 }))
    assert.equal(recordedInputPx(), '64x32')
  })

  test('getImageDimensions reads PNG dimensions', async () => {
    const input = await makePng(123, 45, 1, 2, 3)
    assert.deepEqual(await getImageDimensions(input), { width: 123, height: 45 })
    await assert.rejects(() => getImageDimensions(Buffer.from('bukan gambar')), /Gambar tidak bisa dibaca/)
  })

  test('empty buffer and oversize buffer rejected before spawn', async () => {
    process.env[STUB_COUNT_ENV] = countFile
    await assert.rejects(() => upscaleImage(Buffer.alloc(0), stubOptions()), /Gambar kosong/)
    await assert.rejects(
      () => upscaleImage(Buffer.alloc(10 * 1024 * 1024 + 1), stubOptions()),
      /Gambar terlalu besar/,
    )
    assert.equal(countCalls(), 0)
  })

  // Runs the real ONNX sidecar + production model file on the VPS.
  // Skipped where the model file is absent (e.g. off-VPS checkouts).
  test.skipIf(!existsSync(UPSCALE_ONNX_MODEL_PATH))(
    'real ONNX sidecar: 8x8 PNG → 32x32 PNG',
    { timeout: 120_000 },
    async () => {
      const input = await makePng(8, 8, 200, 30, 40)
      const result = await upscaleImage(input)
      assert.equal(result.fromCache, false)
      assert.equal(result.model, 'animevideov3')
      assert.equal(result.outputPx, '32x32')
      assert.equal(result.ramDownscaled, false)
      assert.deepEqual(await getImageDimensions(result.buffer), { width: 32, height: 32 })
    },
  )
})

describe('upscale semaphore (1 slot, G2 pattern)', () => {
  test('second acquirer is refused; slot reusable after release; double release is safe', () => {
    assert.equal(isUpscaleSlotHeld(), false)
    const release = tryAcquireUpscaleSlot()
    assert.ok(release)
    assert.equal(isUpscaleSlotHeld(), true)
    assert.equal(tryAcquireUpscaleSlot(), null)
    release?.()
    assert.equal(isUpscaleSlotHeld(), false)
    release?.()
    assert.equal(isUpscaleSlotHeld(), false)
    const again = tryAcquireUpscaleSlot()
    assert.ok(again)
    again?.()
  })
})
