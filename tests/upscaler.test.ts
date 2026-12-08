/**
 * Unit tests for the Colab HD upscaler (PR feat/hd-colab-animevideov3).
 *
 * Mock-based: `fetch` is injected, so no live Colab is needed. Covered:
 * 1. Colab success → PNG buffer returned, model + outputPx reported,
 *    request is multipart `file` + form `model=animevideov3`.
 * 2. Engine-aware cache: second identical call is a cache hit (fetch
 *    called once); a different model is a different cache key.
 * 3. Timeout (hanging fetch + short `colabTimeoutMs`) → honest error.
 * 4. Colab 413 / 500 / 200-non-PNG → honest errors, no PicWish fallback.
 * 5. No URL / kill-switch off → honest "server tidak tersedia" error.
 * 6. Upscale semaphore (1 slot, G2 pattern): second acquirer refused,
 *    slot reusable after release.
 * 7. Input downscale: 2048 px input is sent to Colab as 1024 px;
 *    small input is sent unchanged.
 * 8. Config helpers: URL trimming, kill-switch, model default/override.
 * 9. Validation: empty buffer / oversize buffer rejected before fetch.
 */
import assert from 'node:assert/strict'
import { describe, test, vi, beforeEach, afterEach } from 'vitest'
import sharp from 'sharp'
import {
  colabUpscaleUrl,
  getImageDimensions,
  isColabUpscaleEnabled,
  isUpscaleSlotHeld,
  tryAcquireUpscaleSlot,
  upscaleImage,
  upscaleModel,
  UPSCALE_DEFAULT_MODEL,
  UPSCALE_MAX_SIDE_PX,
} from '../src/services/upscaler.js'

const COLAB_URL = 'https://colab.test'

async function makePng(width: number, height: number, r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer()
}

function okFetch(png: Buffer, outputPx = '32x32'): typeof fetch {
  return (async () =>
    new Response(png, { status: 200, headers: { 'X-Output-Px': outputPx } })) as typeof fetch
}

function statusFetch(status: number, body: string | Buffer = ''): typeof fetch {
  return (async () => new Response(body as BodyInit, { status })) as typeof fetch
}

function hangingFetch(): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('The operation was aborted.', 'AbortError')),
        { once: true },
      )
    })) as typeof fetch
}

describe('colab upscale config', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('colabUpscaleUrl trims whitespace and trailing slashes, undefined when unset', () => {
    vi.stubEnv('COLAB_UPSCALE_URL', 'https://colab.test///  ')
    assert.equal(colabUpscaleUrl(), 'https://colab.test')
    vi.stubEnv('COLAB_UPSCALE_URL', '')
    assert.equal(colabUpscaleUrl(), undefined)
    vi.unstubAllEnvs()
    delete process.env.COLAB_UPSCALE_URL
    assert.equal(colabUpscaleUrl(), undefined)
  })

  test('isColabUpscaleEnabled defaults true, false only on "false"', () => {
    vi.stubEnv('COLAB_UPSCALE_ENABLED', 'false')
    assert.equal(isColabUpscaleEnabled(), false)
    vi.stubEnv('COLAB_UPSCALE_ENABLED', 'true')
    assert.equal(isColabUpscaleEnabled(), true)
    vi.unstubAllEnvs()
    delete process.env.COLAB_UPSCALE_ENABLED
    assert.equal(isColabUpscaleEnabled(), true)
  })

  test('upscaleModel defaults to animevideov3, env override wins', () => {
    vi.unstubAllEnvs()
    delete process.env.UPSCALE_MODEL
    assert.equal(upscaleModel(), UPSCALE_DEFAULT_MODEL)
    assert.equal(UPSCALE_DEFAULT_MODEL, 'animevideov3')
    vi.stubEnv('UPSCALE_MODEL', 'general-v3')
    assert.equal(upscaleModel(), 'general-v3')
  })
})

describe('upscaleImage via Colab', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    delete process.env.COLAB_UPSCALE_URL
    delete process.env.COLAB_UPSCALE_ENABLED
    delete process.env.UPSCALE_MODEL
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('Colab success returns PNG, model and outputPx; request is multipart with model field', async () => {
    const input = await makePng(8, 8, 255, 0, 0)
    const outPng = await makePng(32, 32, 0, 255, 0)
    let capturedInit: RequestInit | undefined
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedInit = init
      return new Response(outPng, { status: 200, headers: { 'X-Output-Px': '32x32' } })
    }) as typeof fetch
    const fetchSpy = vi.fn(fetchMock)

    const result = await upscaleImage(input, { colabUrl: COLAB_URL, fetchFn: fetchSpy })

    assert.equal(fetchSpy.mock.calls.length, 1)
    assert.ok(String(fetchSpy.mock.calls[0][0]).endsWith('/upscale'))
    assert.equal(capturedInit?.method, 'POST')
    const form = capturedInit?.body as FormData
    assert.equal(form.get('model'), 'animevideov3')
    assert.ok(form.get('file') instanceof Blob)
    assert.deepEqual(result.buffer, outPng)
    assert.equal(result.fromCache, false)
    assert.equal(result.model, 'animevideov3')
    assert.equal(result.outputPx, '32x32')
    assert.ok(result.latencyMs >= 0)
  })

  test('cache hit returns same result without a second fetch; different model is a different key', async () => {
    const input = await makePng(8, 8, 10, 20, 30)
    const outPng = await makePng(32, 32, 40, 50, 60)
    const fetchMock = vi.fn(okFetch(outPng))

    const first = await upscaleImage(input, { colabUrl: COLAB_URL, fetchFn: fetchMock })
    assert.equal(first.fromCache, false)
    const second = await upscaleImage(input, { colabUrl: COLAB_URL, fetchFn: fetchMock })
    assert.equal(second.fromCache, true)
    assert.deepEqual(second.buffer, outPng)
    assert.equal(fetchMock.mock.calls.length, 1)

    const otherModel = await upscaleImage(input, {
      colabUrl: COLAB_URL,
      model: 'general-v3',
      fetchFn: fetchMock,
    })
    assert.equal(otherModel.fromCache, false)
    assert.equal(otherModel.model, 'general-v3')
    assert.equal(fetchMock.mock.calls.length, 2)
  })

  test('hanging Colab + short timeout → honest error (no PicWish fallback)', async () => {
    const input = await makePng(8, 8, 70, 80, 90)
    await assert.rejects(
      () => upscaleImage(input, { colabUrl: COLAB_URL, colabTimeoutMs: 50, fetchFn: hangingFetch() }),
      /Server HD tidak bisa dijangkau \(AbortError\)/,
    )
  })

  test('Colab 413 → honest too-large error', async () => {
    const input = await makePng(8, 8, 100, 110, 120)
    await assert.rejects(
      () => upscaleImage(input, { colabUrl: COLAB_URL, fetchFn: statusFetch(413) }),
      /Gambar terlalu besar untuk server HD/,
    )
  })

  test('Colab 500 → honest error carrying the status', async () => {
    const input = await makePng(8, 8, 130, 140, 150)
    await assert.rejects(
      () => upscaleImage(input, { colabUrl: COLAB_URL, fetchFn: statusFetch(500) }),
      /Server HD gagal memproses gambar \(500\)/,
    )
  })

  test('Colab 200 with non-PNG body → honest error (e.g. ngrok warning page)', async () => {
    const input = await makePng(8, 8, 160, 170, 180)
    await assert.rejects(
      () =>
        upscaleImage(input, {
          colabUrl: COLAB_URL,
          fetchFn: statusFetch(200, '<html>not an image</html>'),
        }),
      /bukan gambar/,
    )
  })

  test('no URL → honest unavailable error without calling fetch', async () => {
    const input = await makePng(8, 8, 190, 200, 210)
    const fetchMock = vi.fn(okFetch(await makePng(32, 32, 1, 2, 3)))
    await assert.rejects(
      () => upscaleImage(input, { colabUrl: undefined, fetchFn: fetchMock }),
      /Server HD sedang tidak tersedia/,
    )
    assert.equal(fetchMock.mock.calls.length, 0)
  })

  test('kill-switch off → honest unavailable error without calling fetch', async () => {
    const input = await makePng(8, 8, 220, 230, 240)
    const fetchMock = vi.fn(okFetch(await makePng(32, 32, 4, 5, 6)))
    await assert.rejects(
      () => upscaleImage(input, { colabUrl: COLAB_URL, colabEnabled: false, fetchFn: fetchMock }),
      /Server HD sedang tidak tersedia/,
    )
    assert.equal(fetchMock.mock.calls.length, 0)
  })

  test('2048 px input is downscaled to 1024 px before Colab; small input sent unchanged', async () => {
    const big = await makePng(2048, 1024, 11, 22, 33)
    const outPng = await makePng(64, 32, 44, 55, 66)
    let sentFile: Blob | null = null
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentFile = (init?.body as FormData).get('file') as Blob
      return new Response(outPng, { status: 200, headers: { 'X-Output-Px': '4096x2048' } })
    }) as typeof fetch
    const result = await upscaleImage(big, { colabUrl: COLAB_URL, fetchFn: fetchMock })
    assert.equal(result.outputPx, '4096x2048')
    assert.ok(sentFile, 'file field must be present')
    const sentDims = await sharp(Buffer.from(await (sentFile as Blob).arrayBuffer())).metadata()
    assert.equal(sentDims.width, 1024)
    assert.equal(sentDims.height, 512)
    assert.equal(UPSCALE_MAX_SIDE_PX, 1024)

    const small = await makePng(64, 32, 77, 88, 99)
    let sentSmall: Blob | null = null
    const fetchMock2 = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentSmall = (init?.body as FormData).get('file') as Blob
      return new Response(outPng, { status: 200, headers: { 'X-Output-Px': '256x128' } })
    }) as typeof fetch
    await upscaleImage(small, { colabUrl: COLAB_URL, fetchFn: fetchMock2 })
    const sentSmallDims = await sharp(Buffer.from(await (sentSmall as Blob).arrayBuffer())).metadata()
    assert.equal(sentSmallDims.width, 64)
    assert.equal(sentSmallDims.height, 32)
  })

  test('getImageDimensions reads PNG dimensions', async () => {
    const input = await makePng(123, 45, 1, 2, 3)
    assert.deepEqual(await getImageDimensions(input), { width: 123, height: 45 })
    await assert.rejects(() => getImageDimensions(Buffer.from('bukan gambar')), /Gambar tidak bisa dibaca/)
  })

  test('empty buffer and oversize buffer rejected before fetch', async () => {
    const fetchMock = vi.fn(okFetch(await makePng(32, 32, 1, 2, 3)))
    await assert.rejects(
      () => upscaleImage(Buffer.alloc(0), { colabUrl: COLAB_URL, fetchFn: fetchMock }),
      /Gambar kosong/,
    )
    await assert.rejects(
      () =>
        upscaleImage(Buffer.alloc(10 * 1024 * 1024 + 1), { colabUrl: COLAB_URL, fetchFn: fetchMock }),
      /Gambar terlalu besar/,
    )
    assert.equal(fetchMock.mock.calls.length, 0)
  })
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
