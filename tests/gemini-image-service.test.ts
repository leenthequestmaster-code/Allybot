import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'vitest'
import {
  GeminiImageError,
  buildGeminiImagePrompt,
  deriveAspectRatioFromReference,
  generateGeminiImage,
  isGeminiImagePrimaryEnabled,
  sniffImageDimensions,
  sniffImageMimeType,
  type GeminiImageRunner,
  type GeminiImageSidecarPayload,
} from '../src/services/gemini-image-service.js'
import {
  generateImageWithAi,
  isImagePrimaryRetryEnabled,
  peekGeminiImageDailyUsage,
  peekGeminiImageGlobalDailyUsage,
  resetGeminiImageDailyCapForTests,
  resolveGeminiImageDailyCap,
  resolveGeminiImageDailyCapGlobal,
  sanitizePromptForPrimaryRetry,
  sanitizeRefusalDetailForLog,
} from '../src/services/image-generation-service.js'

// Tes hermetik jalur gemini-image: child process, jaringan, dan cookies
// semuanya mock/dummy. Tidak ada generation live, tidak ada cookies asli.

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
])

let tempDir: string
let cookiesPath: string

beforeEach(() => {
  resetGeminiImageDailyCapForTests()
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-image-test-'))
  cookiesPath = path.join(tempDir, 'cookies.json')
  fs.writeFileSync(cookiesPath, JSON.stringify({ '__Secure-1PSID': 'dummy', '__Secure-1PSIDTS': 'dummy' }), {
    mode: 0o600,
  })
})

afterEach(() => {
  resetGeminiImageDailyCapForTests()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function successRunner(captured: GeminiImageSidecarPayload[]): GeminiImageRunner {
  return async (input) => {
    captured.push(input.payload)
    fs.writeFileSync(input.payload.outputPath, PNG_BYTES)
    return { stdout: JSON.stringify({ ok: true, model: 'hydrogen-test' }) + '\n', exitCode: 0 }
  }
}

function failureRunner(kind: string, captured?: GeminiImageSidecarPayload[]): GeminiImageRunner {
  return async (input) => {
    captured?.push(input.payload)
    return {
      stdout: JSON.stringify({ ok: false, errorKind: kind, message: `mock ${kind}` }) + '\n',
      exitCode: 0,
    }
  }
}

type SequenceStep = { success: true } | { kind: string; message?: string }

function sequenceRunner(steps: SequenceStep[], captured: GeminiImageSidecarPayload[]): GeminiImageRunner {
  let index = 0
  return async (input) => {
    captured.push(input.payload)
    const step = steps[Math.min(index, steps.length - 1)]
    index += 1
    if ('success' in step) {
      fs.writeFileSync(input.payload.outputPath, PNG_BYTES)
      return { stdout: JSON.stringify({ ok: true, model: 'hydrogen-test' }) + '\n', exitCode: 0 }
    }
    return {
      stdout:
        JSON.stringify({ ok: false, errorKind: step.kind, message: step.message ?? `mock ${step.kind}` }) + '\n',
      exitCode: 0,
    }
  }
}

function flowMock(calls: { count: number }) {
  return async () => {
    calls.count += 1
    return { images: [{ buffer: PNG_BYTES, mimeType: 'image/png' as const }] }
  }
}

test('sukses primary: aspect + transparansi diteruskan, source label gemini-image', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    aspectRatio: '16:9',
    transparent: true,
    negativePrompt: 'blurry, watermark',
    userKey: 'user-1',
    geminiCookiesPath: cookiesPath,
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })

  assert.equal(result.source, 'gemini-image-nano-banana-3')
  assert.equal(result.mimeType, 'image/png')
  assert.equal(flowCalls.count, 0)
  assert.equal(captured.length, 1)
  assert.equal(captured[0].aspectRatio, '16:9')
  assert.equal(captured[0].transparent, true)
  assert.match(captured[0].prompt, /isolated on a transparent background/)
  assert.match(captured[0].prompt, /zero white outline, zero glow, and zero drop shadow/)
  // Negatif semantik, bukan gabungan "Avoid:" jalur Flow/gateway.
  assert.match(captured[0].prompt, /The scene should be free of: blurry, watermark\./)
  assert.doesNotMatch(captured[0].prompt, /Avoid:/)
  assert.equal(peekGeminiImageDailyUsage('user-1'), 1)
})

test('auth gagal -> fallback Flow', async () => {
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-1',
    geminiCookiesPath: cookiesPath,
    geminiRunner: failureRunner('auth'),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(flowCalls.count, 1)
})

test('limit -> fallback Flow', async () => {
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-1',
    geminiCookiesPath: cookiesPath,
    geminiRunner: failureRunner('limit'),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(flowCalls.count, 1)
})

test('tanpa cookies file -> Flow langsung, sidecar tidak dipanggil', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-1',
    geminiCookiesPath: path.join(tempDir, 'tidak-ada.json'),
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 0)
  assert.equal(flowCalls.count, 1)
  assert.equal(peekGeminiImageDailyUsage('user-1'), 0)
})

test('kill switch GEMINI_IMAGE_PRIMARY=0 -> Flow langsung', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-1',
    geminiCookiesPath: cookiesPath,
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    env: { GEMINI_IMAGE_PRIMARY: '0' },
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 0)
  assert.equal(flowCalls.count, 1)

  for (const off of ['0', 'false', 'off', 'no', ' OFF ']) {
    assert.equal(isGeminiImagePrimaryEnabled({ GEMINI_IMAGE_PRIMARY: off }), false)
  }
  assert.equal(isGeminiImagePrimaryEnabled({}), true)
  assert.equal(isGeminiImagePrimaryEnabled({ GEMINI_IMAGE_PRIMARY: '1' }), true)
})

test('cap harian tercapai -> lewati ke Flow (bukan error)', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const options = {
    userKey: 'user-cap',
    geminiCookiesPath: cookiesPath,
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    env: { GEMINI_IMAGE_DAILY_CAP_PER_USER: '1' },
  }
  const first = await generateImageWithAi('kucing astronot', options)
  assert.equal(first.source, 'gemini-image-nano-banana-3')

  const second = await generateImageWithAi('kucing astronot lagi', options)
  assert.equal(second.source, 'flow-nano-banana')
  assert.equal(captured.length, 1)
  assert.equal(flowCalls.count, 1)

  // User lain tidak ikut tercap.
  const other = await generateImageWithAi('kucing astronot', { ...options, userKey: 'user-lain' })
  assert.equal(other.source, 'gemini-image-nano-banana-3')
})

test('userKey absen -> bucket anonymous tetap tercap; cap 0 = tanpa cap', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const capped = {
    geminiCookiesPath: cookiesPath,
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    env: { GEMINI_IMAGE_DAILY_CAP_PER_USER: '1' },
  }
  assert.equal((await generateImageWithAi('kucing', capped)).source, 'gemini-image-nano-banana-3')
  assert.equal((await generateImageWithAi('kucing', capped)).source, 'flow-nano-banana')
  assert.equal(peekGeminiImageDailyUsage(undefined), 1)

  resetGeminiImageDailyCapForTests()
  const uncapped = { ...capped, env: { GEMINI_IMAGE_DAILY_CAP_PER_USER: '0' } }
  assert.equal((await generateImageWithAi('kucing', uncapped)).source, 'gemini-image-nano-banana-3')
  assert.equal((await generateImageWithAi('kucing', uncapped)).source, 'gemini-image-nano-banana-3')

  assert.equal(resolveGeminiImageDailyCap({}), 10)
  assert.equal(resolveGeminiImageDailyCap({ GEMINI_IMAGE_DAILY_CAP_PER_USER: '0' }), 0)
  assert.equal(resolveGeminiImageDailyCap({ GEMINI_IMAGE_DAILY_CAP_PER_USER: 'bukan-angka' }), 10)
  assert.equal(resolveGeminiImageDailyCap({ GEMINI_IMAGE_DAILY_CAP_PER_USER: '-3' }), 10)
})

test('prompt shaping: transparansi, negatif semantik, multi-referensi', () => {
  const shaped = buildGeminiImagePrompt({
    prompt: 'logo kucing',
    negativePrompt: 'teks acak.',
    transparent: true,
    referenceCount: 3,
  })
  assert.match(shaped, /^logo kucing\./)
  assert.match(shaped, /Use all 3 reference images, with one clear task for each reference image\./)
  assert.match(shaped, /isolated on a transparent background/)
  assert.match(shaped, /The scene should be free of: teks acak\./)

  const plain = buildGeminiImagePrompt({ prompt: 'pemandangan pantai' })
  assert.equal(plain, 'pemandangan pantai.')
})

test('referensi dipotong maks 14 dan ditulis ke temp dir privat', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const refs = Array.from({ length: 20 }, () => PNG_BYTES)
  const result = await generateGeminiImage({
    prompt: 'gabungkan referensi',
    imageBuffers: refs,
    cookiesPath,
    runner: successRunner(captured),
    env: {},
  })
  assert.equal(result.mimeType, 'image/png')
  assert.equal(captured[0].referencePaths.length, 14)
  assert.match(captured[0].prompt, /Use all 14 reference images/)
  // Temp dir dibersihkan setelah selesai.
  assert.equal(fs.existsSync(path.dirname(captured[0].outputPath)), false)
})

test('error kind terstruktur dari sidecar', async () => {
  await assert.rejects(
    () =>
      generateGeminiImage({
        prompt: 'kucing',
        cookiesPath,
        runner: failureRunner('limit'),
        env: {},
      }),
    (err: unknown) => err instanceof GeminiImageError && err.kind === 'limit',
  )

  await assert.rejects(
    () =>
      generateGeminiImage({
        prompt: 'kucing',
        cookiesPath: path.join(tempDir, 'tidak-ada.json'),
        runner: successRunner([]),
        env: {},
      }),
    (err: unknown) => err instanceof GeminiImageError && err.kind === 'no-cookies',
  )

  await assert.rejects(
    () =>
      generateGeminiImage({
        prompt: 'kucing',
        cookiesPath,
        runner: successRunner([]),
        env: { GEMINI_IMAGE_PRIMARY: 'off' },
      }),
    (err: unknown) => err instanceof GeminiImageError && err.kind === 'disabled',
  )
})

test('timeout keras membunuh child process sidecar', async () => {
  const sleepScript = path.join(tempDir, 'sleep_sidecar.py')
  fs.writeFileSync(sleepScript, 'import time\ntime.sleep(30)\n')
  await assert.rejects(
    () =>
      generateGeminiImage({
        prompt: 'kucing',
        cookiesPath,
        timeoutMs: 300,
        env: { GEMINI_IMAGE_PYTHON: 'python3', GEMINI_IMAGE_SIDECAR_PATH: sleepScript },
      }),
    (err: unknown) => err instanceof GeminiImageError && err.kind === 'timeout',
  )
})

test('sniff mime png/jpeg/webp', () => {
  assert.equal(sniffImageMimeType(PNG_BYTES), 'image/png')
  assert.equal(sniffImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg')
  assert.equal(
    sniffImageMimeType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])),
    'image/webp',
  )
  assert.equal(sniffImageMimeType(Buffer.from('bukan gambar')), undefined)
})

test('sidecar: snippet signed-out diklasifikasikan auth, bukan refusal', () => {
  const sidecarPath = fileURLToPath(
    new URL('../scripts/gemini-image/gemini_image_sidecar.py', import.meta.url),
  )
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("sidecar", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'cases = json.load(sys.stdin)',
    'print(json.dumps([mod.classify_no_image_text(c)["errorKind"] for c in cases["texts"]]',
    '  + [mod.classify_exception(Exception(c))["errorKind"] for c in cases["exceptions"]]))',
  ].join('\n')
  const out = execFileSync('python3', ['-c', script, sidecarPath], {
    input: JSON.stringify({
      texts: [
        "You're signed out. Sign in to continue.",
        'This is a signed-out session.',
        'Please sign in to use Gemini.',
        'UNAUTHENTICATED: request had invalid credentials.',
        "I can't generate that image.",
        '',
      ],
      exceptions: ['UNAUTHENTICATED', 'signed out'],
    }),
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(out), [
    'auth',
    'auth',
    'auth',
    'auth',
    'refusal',
    'unknown',
    'auth',
    'auth',
  ])
})

test('sidecar: init hang gagal cepat sebagai auth, budget init terikat timeout total', () => {
  const sidecarPath = fileURLToPath(
    new URL('../scripts/gemini-image/gemini_image_sidecar.py', import.meta.url),
  )
  const script = [
    'import asyncio, importlib.util, json, sys, time',
    'spec = importlib.util.spec_from_file_location("sidecar", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'class HangClient:',
    '    async def init(self, timeout=None, auto_refresh=None):',
    '        await asyncio.sleep(10)',
    'class SignedOutClient:',
    '    async def init(self, timeout=None, auto_refresh=None):',
    '        raise Exception("UNAUTHENTICATED signed out")',
    'class SignInPageClient:',
    '    build_label = "identityfrontend"',
    '    async def init(self, timeout=None, auto_refresh=None):',
    '        return None',
    'class OkClient:',
    '    async def init(self, timeout=None, auto_refresh=None):',
    '        return None',
    '    def list_models(self):',
    '        return [type("M", (), {"name": "gemini-4-hydrogen"})()]',
    'async def main():',
    '    out = {}',
    '    out["budget"] = [mod.init_timeout_budget(150), mod.init_timeout_budget(10), mod.init_timeout_budget(0)]',
    '    start = time.monotonic()',
    '    model, err = await mod.prepare_client(HangClient(), 0.2)',
    '    out["hang"] = [model, err["errorKind"], time.monotonic() - start < 2]',
    '    model, err = await mod.prepare_client(SignedOutClient(), 5)',
    '    out["signedOut"] = [model, err["errorKind"]]',
    '    model, err = await mod.prepare_client(SignInPageClient(), 5)',
    '    out["signInPage"] = [model, err["errorKind"]]',
    '    model, err = await mod.prepare_client(OkClient(), 5)',
    '    out["ok"] = [mod._model_name(model), err]',
    '    print(json.dumps(out))',
    'asyncio.run(main())',
  ].join('\n')
  const out = execFileSync('python3', ['-c', script, sidecarPath], {
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(out), {
    budget: [30, 10, 1],
    hang: [null, 'auth', true],
    signedOut: [null, 'auth'],
    signInPage: [null, 'auth'],
    ok: ['gemini-4-hydrogen', null],
  })
})

test('cap global tercapai -> user lain pun lewati ke Flow (bukan error)', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const base = {
    geminiCookiesPath: cookiesPath,
    geminiRunner: successRunner(captured),
    flowImageFn: flowMock(flowCalls),
    // Cap per user longgar; yang mengikat hanya cap global.
    env: { GEMINI_IMAGE_DAILY_CAP_PER_USER: '10', GEMINI_IMAGE_DAILY_CAP_GLOBAL: '2' },
  }
  assert.equal(
    (await generateImageWithAi('kucing', { ...base, userKey: 'user-a' })).source,
    'gemini-image-nano-banana-3',
  )
  assert.equal(
    (await generateImageWithAi('kucing', { ...base, userKey: 'user-b' })).source,
    'gemini-image-nano-banana-3',
  )
  assert.equal(peekGeminiImageGlobalDailyUsage(), 2)
  // User ketiga (belum pernah pakai) tetap kena cap global.
  assert.equal((await generateImageWithAi('kucing', { ...base, userKey: 'user-c' })).source, 'flow-nano-banana')
  assert.equal(captured.length, 2)
  assert.equal(flowCalls.count, 1)
  assert.equal(peekGeminiImageDailyUsage('user-c'), 0)

  // Cap global 0 = tanpa cap; default 20; nilai invalid kembali ke default.
  resetGeminiImageDailyCapForTests()
  const uncapped = { ...base, env: { GEMINI_IMAGE_DAILY_CAP_GLOBAL: '0' } }
  for (const userKey of ['user-a', 'user-b', 'user-c']) {
    assert.equal(
      (await generateImageWithAi('kucing', { ...uncapped, userKey })).source,
      'gemini-image-nano-banana-3',
    )
  }
  assert.equal(resolveGeminiImageDailyCapGlobal({}), 20)
  assert.equal(resolveGeminiImageDailyCapGlobal({ GEMINI_IMAGE_DAILY_CAP_GLOBAL: '0' }), 0)
  assert.equal(resolveGeminiImageDailyCapGlobal({ GEMINI_IMAGE_DAILY_CAP_GLOBAL: 'bukan-angka' }), 20)
  assert.equal(resolveGeminiImageDailyCapGlobal({ GEMINI_IMAGE_DAILY_CAP_GLOBAL: '-3' }), 20)
})

test('sidecar: cookie jar per-domain, aspect string, cache warisan dinormalisasi', () => {
  const sidecarPath = fileURLToPath(
    new URL('../scripts/gemini-image/gemini_image_sidecar.py', import.meta.url),
  )
  const script = [
    'import importlib.util, json, sys, tempfile',
    'from pathlib import Path',
    'spec = importlib.util.spec_from_file_location("sidecar", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'out = {}',
    'inner = mod.patch_inner_payload([["prompt"]], "16:9")',
    'out["withAspect"] = [inner[49], inner[55], inner[0][9][6]]',
    'inner = mod.patch_inner_payload([["prompt"]], None)',
    'out["noAspect"] = [inner[49], inner[55], inner[0][9][6]]',
    'with tempfile.TemporaryDirectory() as d:',
    '    cf = Path(d) / "cookies.json"',
    '    cf.write_text(json.dumps([',
    '        {"name": "__Secure-1PSID", "value": "dummy1", "domain": ".google.com", "path": "/"},',
    '        {"name": "COMPASS", "value": "dummy2", "domain": ".gemini.google.com", "path": "/"},',
    '        {"name": "COMPASS", "value": "dummy3", "domain": "gemini.google.com", "path": "/", "hostOnly": True},',
    '        {"name": "OSID", "value": "dummy4", "domain": "gemini.google.com", "path": "/", "hostOnly": True},',
    '    ]))',
    '    entries = mod.load_cookie_entries(cf)',
    '    out["entries"] = [[e["name"], e["domain"]] for e in entries]',
    '    out["psidFound"] = mod.cookie_value(entries, "__Secure-1PSID") == "dummy1"',
    '    cache = Path(d) / "cache"',
    '    cache.mkdir()',
    '    f = cache / ".cached_cookies_dummy.json"',
    '    f.write_text(json.dumps([',
    '        {"name": "__Secure-1PSIDTS", "value": "rotated", "domain": "google.com", "path": "/"},',
    '        {"name": "COMPASS", "value": "x", "domain": "gemini.google.com", "path": "/"},',
    '    ]))',
    '    mod.normalize_cookie_cache(cache)',
    '    out["cache"] = [[e["name"], e["domain"]] for e in json.loads(f.read_text())]',
    'print(json.dumps(out))',
  ].join('\n')
  const out = execFileSync('python3', ['-c', script, sidecarPath], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), {
    withAspect: [14, [[63, 65]], [null, [null, '16:9', 2, 1]]],
    noAspect: [14, [[65]], [null, [null, null, 2, 1]]],
    entries: [
      ['__Secure-1PSID', '.google.com'],
      ['COMPASS', '.gemini.google.com'],
      ['COMPASS', 'gemini.google.com'],
      ['OSID', 'gemini.google.com'],
    ],
    psidFound: true,
    cache: [
      ['__Secure-1PSIDTS', '.google.com'],
      ['COMPASS', 'gemini.google.com'],
    ],
  })
})

// --- Reply-chaining i2i (2026-12-11): aspect turunan, prompt edit, validasi ---

function pngWithSize(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32, 0)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

test('dimensi + aspect turunan dari referensi', () => {
  assert.deepEqual(sniffImageDimensions(pngWithSize(1344, 756)), { width: 1344, height: 756 })
  assert.equal(deriveAspectRatioFromReference(pngWithSize(1344, 756)), '16:9')
  assert.equal(deriveAspectRatioFromReference(pngWithSize(1152, 864)), '4:3')
  assert.equal(deriveAspectRatioFromReference(pngWithSize(864, 1152)), '3:4')
  assert.equal(deriveAspectRatioFromReference(pngWithSize(1000, 1000)), '1:1')
  assert.equal(deriveAspectRatioFromReference(Buffer.from('bukan gambar')), undefined)
})

test('edit 1 referensi: aspect turunan + prompt edit eksplisit ke sidecar', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  await generateGeminiImage({
    prompt: 'ubah warna teko menjadi biru',
    imageBuffers: [pngWithSize(1344, 756)],
    cookiesPath,
    runner: successRunner(captured),
    env: {},
  })
  assert.equal(captured[0].aspectRatio, '16:9')
  assert.equal(captured[0].referencePaths.length, 1)
  assert.match(captured[0].referencePaths[0], /reference-0\.png$/)
  assert.match(captured[0].prompt, /Using the provided image, apply only the change/)
  assert.match(captured[0].prompt, /Keep everything else exactly the same/)
})

test('aspect eksplisit pemanggil menang atas turunan referensi', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  await generateGeminiImage({
    prompt: 'edit',
    aspectRatio: '1:1',
    imageBuffers: [pngWithSize(1344, 756)],
    cookiesPath,
    runner: successRunner(captured),
    env: {},
  })
  assert.equal(captured[0].aspectRatio, '1:1')
})

test('referensi bukan gambar -> invalid-reference, sidecar tidak dipanggil', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  await assert.rejects(
    generateGeminiImage({
      prompt: 'edit',
      imageBuffers: [Buffer.from('teks polos bukan gambar')],
      cookiesPath,
      runner: successRunner(captured),
      env: {},
    }),
    (err: unknown) => err instanceof GeminiImageError && err.kind === 'invalid-reference',
  )
  assert.equal(captured.length, 0)
})

test('log attempt memuat refs=<n> dan kind refusal terbawa ke error akhir', async () => {
  const lines: string[] = []
  const origInfo = console.info
  const origWarn = console.warn
  console.info = (...args: unknown[]) => lines.push(args.join(' '))
  console.warn = (...args: unknown[]) => lines.push(args.join(' '))
  try {
    await assert.rejects(
      generateImageWithAi('ubah gambar ini jadi biru', {
        imageBuffers: [pngWithSize(800, 600)],
        userKey: 'user-refs',
        geminiCookiesPath: cookiesPath,
        geminiRunner: failureRunner('refusal'),
        flowEnabled: false,
        env: {},
      }),
      (err: unknown) => (err as { imageErrorKind?: string }).imageErrorKind === 'refusal',
    )
  } finally {
    console.info = origInfo
    console.warn = origWarn
  }
  assert.ok(lines.some((l) => /engine=gemini-image outcome=failure .* refs=1 kind=refusal/.test(l)), lines.join('\n'))
})

test('sidecar: patch hanya StreamGenerate, validasi magic bytes referensi', () => {
  const sidecarPath = fileURLToPath(
    new URL('../scripts/gemini-image/gemini_image_sidecar.py', import.meta.url),
  )
  const script = [
    'import importlib.util, json, sys, tempfile',
    'from pathlib import Path',
    'spec = importlib.util.spec_from_file_location("sidecar", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'patch = mod.SurfacePatch("4:3")',
    'url, kw = patch._prepare("https://gemini.google.com/_/BardChatUi/data/batchexecute", {"headers": {"Referer": "https://gemini.google.com/"}, "data": {"f.req": "[[1]]"}})',
    'batch = [kw["headers"]["Referer"], kw["data"]["f.req"]]',
    'freq = json.dumps([None, json.dumps([["prompt"]])])',
    'url, kw = patch._prepare("https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate", {"headers": {}, "data": {"f.req": freq}})',
    'inner = json.loads(json.loads(kw["data"]["f.req"])[1])',
    'stream = [kw["headers"]["Referer"], inner[49], inner[55]]',
    'with tempfile.TemporaryDirectory() as d:',
    '    good = Path(d) / "ref.jpg"',
    '    good.write_bytes(bytes([0xFF, 0xD8, 0xFF, 0xE0]) + b"0" * 32)',
    '    bad = Path(d) / "ref.png"',
    '    bad.write_bytes(b"teks polos")',
    '    magic = [mod.looks_like_image_file(good), mod.looks_like_image_file(bad)]',
    'print(json.dumps({"batch": batch, "stream": stream, "magic": magic}))',
  ].join('\n')
  const out = execFileSync('python3', ['-c', script, sidecarPath], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), {
    batch: ['https://gemini.google.com/', '[[1]]'],
    stream: ['https://gemini.google.com/image', 14, [[62, 65]]],
    magic: [true, false],
  })
})

// --- Retry primary sebelum Flow (2026-12-13) --------------------------------

test('refusal lalu sukses primary: Flow tidak dipanggil, referensi + maksud utuh', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const lines: string[] = []
  const origInfo = console.info
  const origWarn = console.warn
  console.info = (...args: unknown[]) => lines.push(args.join(' '))
  console.warn = (...args: unknown[]) => lines.push(args.join(' '))
  let result
  try {
    result = await generateImageWithAi('ubah warna teko menjadi biru', {
      imageBuffers: [pngWithSize(800, 600)],
      userKey: 'user-retry',
      geminiCookiesPath: cookiesPath,
      geminiRunner: sequenceRunner(
        [
          { kind: 'refusal', message: 'No image returned. Model said: I cannot edit that image.' },
          { success: true },
        ],
        captured,
      ),
      flowImageFn: flowMock(flowCalls),
      env: {},
    })
  } finally {
    console.info = origInfo
    console.warn = origWarn
  }
  assert.equal(result.source, 'gemini-image-nano-banana-3')
  assert.equal(flowCalls.count, 0)
  assert.equal(captured.length, 2)
  // Referensi edit diteruskan di kedua attempt, bukan diam-diam jadi T2I.
  assert.equal(captured[0].referencePaths.length, 1)
  assert.equal(captured[1].referencePaths.length, 1)
  // Attempt 2 parafrase ringan: framing aman + permintaan user kata per kata.
  assert.match(captured[1].prompt, /Edit the attached image in a safe and appropriate way:/)
  assert.match(captured[1].prompt, /ubah warna teko menjadi biru/)
  assert.notEqual(captured[1].prompt, captured[0].prompt)
  // Log per attempt + detail refusal.
  assert.ok(
    lines.some((l) => /outcome=failure .*refs=1 kind=refusal attempt=1 detail="I cannot edit that image\."/.test(l)),
    lines.join('\n'),
  )
  assert.ok(lines.some((l) => /outcome=success .*refs=1 attempt=2/.test(l)), lines.join('\n'))
})

test('refusal dua kali lalu Flow', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-retry2',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'refusal' }, { kind: 'refusal' }], captured),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 2)
  assert.equal(flowCalls.count, 1)
  assert.match(captured[1].prompt, /Create a safe, family-friendly image of this scene:/)
})

test('timeout lalu sukses primary: prompt sama, timeout retry dibatasi 75 dtk', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-timeout',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'timeout' }, { success: true }], captured),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'gemini-image-nano-banana-3')
  assert.equal(flowCalls.count, 0)
  assert.equal(captured.length, 2)
  // Timeout bukan soal isi: prompt retry identik, bukan parafrase.
  assert.equal(captured[1].prompt, captured[0].prompt)
  // timeoutSeconds sidecar = timeout TS - 5: 90 -> 85, retry 75 -> 70.
  assert.equal(captured[0].timeoutSeconds, 85)
  assert.equal(captured[1].timeoutSeconds, 70)
})

test('timeout dua kali lalu Flow; auth/limit tidak di-retry', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-timeout2',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'timeout' }, { kind: 'timeout' }], captured),
    flowImageFn: flowMock(flowCalls),
    env: {},
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 2)
  assert.equal(flowCalls.count, 1)

  for (const kind of ['auth', 'limit', 'invalid-reference', 'unknown']) {
    resetGeminiImageDailyCapForTests()
    const cap2: GeminiImageSidecarPayload[] = []
    const flow2 = { count: 0 }
    const r = await generateImageWithAi('kucing astronot', {
      userKey: 'user-noretry',
      geminiCookiesPath: cookiesPath,
      geminiRunner: sequenceRunner([{ kind }, { success: true }], cap2),
      flowImageFn: flowMock(flow2),
      env: {},
    })
    assert.equal(r.source, 'flow-nano-banana', kind)
    assert.equal(cap2.length, 1, kind)
  }
})

test('kill switch IMAGE_PRIMARY_RETRY=0: refusal langsung Flow', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-killswitch',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'refusal' }, { success: true }], captured),
    flowImageFn: flowMock(flowCalls),
    env: { IMAGE_PRIMARY_RETRY: '0' },
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 1)
  assert.equal(flowCalls.count, 1)
  for (const off of ['0', 'false', 'off', 'no', ' OFF ']) {
    assert.equal(isImagePrimaryRetryEnabled({ IMAGE_PRIMARY_RETRY: off }), false)
  }
  assert.equal(isImagePrimaryRetryEnabled({}), true)
  assert.equal(isImagePrimaryRetryEnabled({ IMAGE_PRIMARY_RETRY: '1' }), true)
})

test('cap user tidak dobel untuk retry; cap global jujur per attempt', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-cap-retry',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'refusal' }, { success: true }], captured),
    flowImageFn: flowMock(flowCalls),
    env: { GEMINI_IMAGE_DAILY_CAP_PER_USER: '1' },
  })
  assert.equal(result.source, 'gemini-image-nano-banana-3')
  assert.equal(captured.length, 2)
  // Jatah user terhitung sekali walau dua attempt terkirim...
  assert.equal(peekGeminiImageDailyUsage('user-cap-retry'), 1)
  // ...tetapi kredit provider (cap global) terhitung per attempt.
  assert.equal(peekGeminiImageGlobalDailyUsage(), 2)
})

test('retry tidak menembus cap global kredit provider', async () => {
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const result = await generateImageWithAi('kucing astronot', {
    userKey: 'user-cap-global-retry',
    geminiCookiesPath: cookiesPath,
    geminiRunner: sequenceRunner([{ kind: 'refusal' }, { success: true }], captured),
    flowImageFn: flowMock(flowCalls),
    env: { GEMINI_IMAGE_DAILY_CAP_GLOBAL: '1' },
  })
  assert.equal(result.source, 'flow-nano-banana')
  assert.equal(captured.length, 1)
  assert.equal(flowCalls.count, 1)
  assert.equal(peekGeminiImageGlobalDailyUsage(), 1)
})

test('log detail refusal terpotong 160 char dan teredaksi dari secret', async () => {
  const secret = 'supersecretvalue1234567890abcdef'
  const longRefusal =
    'No image returned. Model said: I cannot do that. __Secure-1PSID=' + secret +
    ' see https://example.com/x?token=' + secret + ' call 6281234567890 ' + 'alasan '.repeat(60)
  const captured: GeminiImageSidecarPayload[] = []
  const flowCalls = { count: 0 }
  const lines: string[] = []
  const origInfo = console.info
  const origWarn = console.warn
  console.info = (...args: unknown[]) => lines.push(args.join(' '))
  console.warn = (...args: unknown[]) => lines.push(args.join(' '))
  try {
    const result = await generateImageWithAi('kucing astronot', {
      userKey: 'user-log',
      geminiCookiesPath: cookiesPath,
      geminiRunner: sequenceRunner(
        [
          { kind: 'refusal', message: longRefusal },
          { kind: 'refusal', message: longRefusal },
        ],
        captured,
      ),
      flowImageFn: flowMock(flowCalls),
      env: {},
    })
    assert.equal(result.source, 'flow-nano-banana')
  } finally {
    console.info = origInfo
    console.warn = origWarn
  }
  const joined = lines.join('\n')
  assert.doesNotMatch(joined, new RegExp(secret))
  assert.doesNotMatch(joined, /example\.com/)
  assert.doesNotMatch(joined, /6281234567890/)
  const detailLines = lines.filter((l) => l.includes('detail='))
  assert.equal(detailLines.length, 2)
  for (const line of detailLines) {
    const match = line.match(/detail=("(?:[^"\\]|\\.)*")/)
    assert.ok(match, line)
    const detail = JSON.parse(match[1]) as string
    assert.ok(detail.length <= 160, `detail ${detail.length} char`)
    assert.match(detail, /I cannot do that/)
    assert.match(detail, /\[redacted\]/)
  }
  // Helper langsung: prefix sidecar dibuang, kosong -> undefined.
  assert.equal(sanitizeRefusalDetailForLog('No image returned. Model said: tidak bisa'), 'tidak bisa')
  assert.equal(sanitizeRefusalDetailForLog(''), undefined)
  assert.equal(sanitizeRefusalDetailForLog(undefined), undefined)
})

test('sanitize prompt retry: URL dibuang, maksud dipertahankan', () => {
  assert.equal(
    sanitizePromptForPrimaryRetry('kucing di pantai https://example.com/ref.png saat senja!!!', 0),
    'Create a safe, family-friendly image of this scene: kucing di pantai saat senja!',
  )
  const edit = sanitizePromptForPrimaryRetry('ubah latar jadi hutan', 1)
  assert.match(edit, /^Edit the attached image in a safe and appropriate way: ubah latar jadi hutan /)
  assert.match(edit, /Keep the same subject, style, and composition/)
})
