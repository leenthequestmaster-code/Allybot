import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'vitest'
import { describeImageWithAi, describeMediaWithAi } from '../src/ai-handler.js'
import { extractMediaSourceFromMessage, mediaFailureUserMessage } from '../src/framework/plugins/ai.js'
import type { CoreMessage } from '../src/framework/contracts.js'
import {
  MultimodalMediaError,
  buildMultimodalPrompt,
  classifyMediaDescriptor,
  describeMediaWithCookies,
  isMultimodalCookiesPrimaryEnabled,
  isVoiceNoteDescriptor,
  peekMultimodalGlobalUsage,
  peekMultimodalUsage,
  resetMultimodalCapForTests,
  resolveMultimodalCapGlobal,
  resolveMultimodalCapPerUser,
  type MultimodalRunner,
  type MultimodalSidecarPayload,
} from '../src/services/multimodal-media-service.js'

// Tes hermetik multimodal cookies-primary: runner, fetch, gateway, dan
// cookies semuanya mock/dummy. Tidak ada request live, tidak ada kredit.

const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)])
const MP4_BYTES = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(64, 5)])
const PDF_BYTES = Buffer.from('%PDF-1.4 dummy')
const MP3_BYTES = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 9)])
const IMAGE_DATA_URL = `data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`

let tempDir: string
let cookiesPath: string

beforeEach(() => {
  resetMultimodalCapForTests()
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multimodal-test-'))
  cookiesPath = path.join(tempDir, 'cookies.json')
  fs.writeFileSync(cookiesPath, JSON.stringify({ '__Secure-1PSID': 'dummy' }), { mode: 0o600 })
})

afterEach(() => {
  resetMultimodalCapForTests()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function successRunner(captured: MultimodalSidecarPayload[], text = 'isi media dari jalur utama'): MultimodalRunner {
  return async (input) => {
    captured.push(input.payload)
    return { stdout: JSON.stringify({ ok: true, text, model: 'gemini-auto' }) + '\n', exitCode: 0 }
  }
}

function failureRunner(kind: string, captured?: MultimodalSidecarPayload[]): MultimodalRunner {
  return async (input) => {
    captured?.push(input.payload)
    return { stdout: JSON.stringify({ ok: false, errorKind: kind, message: `mock ${kind}` }) + '\n', exitCode: 0 }
  }
}

function baseMessage(partial: Partial<CoreMessage>): CoreMessage {
  return {
    id: 'm1',
    remoteJid: '120363000000000001@g.us',
    senderJid: '6281200000001@s.whatsapp.net',
    timestamp: Date.now(),
    fromMe: false,
    ...partial,
  }
}

// --- Klasifikasi VN vs file audio + routing media ---------------------------

test('VN (ptt=true / tidak diketahui) tidak pernah jadi media multimodal', () => {
  assert.equal(isVoiceNoteDescriptor({ kind: 'audio', ptt: true }), true)
  assert.equal(isVoiceNoteDescriptor({ kind: 'audio' }), true)
  assert.equal(isVoiceNoteDescriptor({ kind: 'audio', ptt: false }), false)
  assert.equal(classifyMediaDescriptor({ kind: 'audio', ptt: true, mimeType: 'audio/ogg; codecs=opus' }), undefined)
  assert.equal(classifyMediaDescriptor({ kind: 'audio', mimeType: 'audio/ogg' }), undefined)
  assert.deepEqual(classifyMediaDescriptor({ kind: 'audio', ptt: false, mimeType: 'audio/mpeg' }), {
    mediaClass: 'audio',
    mimeType: 'audio/mpeg',
  })
})

test('klasifikasi dokumen dari mime: pdf/mp3/foto bisa, docx/stiker tidak', () => {
  assert.equal(classifyMediaDescriptor({ kind: 'document', mimeType: 'application/pdf' })?.mediaClass, 'document')
  assert.equal(classifyMediaDescriptor({ kind: 'document', mimeType: 'audio/mpeg' })?.mediaClass, 'audio')
  assert.equal(classifyMediaDescriptor({ kind: 'document', mimeType: 'image/png' })?.mediaClass, 'image')
  assert.equal(classifyMediaDescriptor({ kind: 'document', mimeType: 'video/mp4' })?.mediaClass, 'video')
  assert.equal(
    classifyMediaDescriptor({
      kind: 'document',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
    undefined,
  )
  assert.equal(classifyMediaDescriptor({ kind: 'sticker', mimeType: 'image/webp' }), undefined)
  assert.equal(classifyMediaDescriptor({ kind: 'video', mimeType: 'video/mp4' })?.mediaClass, 'video')
  assert.equal(classifyMediaDescriptor(undefined), undefined)
})

test('routing: direct didahulukan, quoted video/dokumen/audio-file bisa, quoted VN tidak', () => {
  const direct = extractMediaSourceFromMessage(
    baseMessage({ media: { kind: 'video', mimeType: 'video/mp4' }, quotedMedia: { kind: 'image' } }),
  )
  assert.equal(direct?.source, 'direct')
  assert.equal(direct?.classified.mediaClass, 'video')

  const quotedDoc = extractMediaSourceFromMessage(
    baseMessage({ quotedMedia: { kind: 'document', mimeType: 'application/pdf', fileName: 'a.pdf' } }),
  )
  assert.equal(quotedDoc?.source, 'quoted')
  assert.equal(quotedDoc?.classified.mediaClass, 'document')

  const quotedAudioFile = extractMediaSourceFromMessage(
    baseMessage({ quotedMedia: { kind: 'audio', ptt: false, mimeType: 'audio/mpeg' } }),
  )
  assert.equal(quotedAudioFile?.classified.mediaClass, 'audio')

  const quotedVn = extractMediaSourceFromMessage(
    baseMessage({ quotedMedia: { kind: 'audio', ptt: true, mimeType: 'audio/ogg; codecs=opus' } }),
  )
  assert.equal(quotedVn, undefined)

  const directVn = extractMediaSourceFromMessage(baseMessage({ media: { kind: 'audio', ptt: true } }))
  assert.equal(directVn, undefined)
})

test('prompt default per kelas + prompt user diteruskan', () => {
  assert.match(buildMultimodalPrompt('video'), /transkrip/)
  assert.match(buildMultimodalPrompt('document'), /Ringkas/)
  assert.match(buildMultimodalPrompt('audio', 'lagu apa ini?'), /lagu apa ini\?/)
  assert.doesNotMatch(buildMultimodalPrompt('image'), /gemini|cookies|flash/i)
})

// --- Service cookies ----------------------------------------------------------

test('sukses: ekstensi temp benar (.mp4), cap tercatat, teks kembali', async () => {
  const captured: MultimodalSidecarPayload[] = []
  const result = await describeMediaWithCookies({
    prompt: 'jelaskan video ini',
    files: [{ buffer: MP4_BYTES, mimeType: 'video/mp4' }],
    mediaClass: 'video',
    userKey: 'user-1',
    cookiesPath,
    runner: successRunner(captured),
    env: {},
  })
  assert.equal(result.text, 'isi media dari jalur utama')
  assert.equal(captured.length, 1)
  assert.ok(captured[0].mediaPaths[0].endsWith('.mp4'))
  assert.equal(captured[0].cookiesPath, cookiesPath)
  assert.equal(peekMultimodalUsage('user-1'), 1)
  assert.equal(peekMultimodalGlobalUsage(), 1)
})

test('kill switch MULTIMODAL_COOKIES_PRIMARY=0/false/off/no -> disabled, runner tidak dipanggil', async () => {
  for (const value of ['0', 'false', 'off', 'no', ' OFF ']) {
    assert.equal(isMultimodalCookiesPrimaryEnabled({ MULTIMODAL_COOKIES_PRIMARY: value }), false)
  }
  assert.equal(isMultimodalCookiesPrimaryEnabled({}), true)
  assert.equal(isMultimodalCookiesPrimaryEnabled({ MULTIMODAL_COOKIES_PRIMARY: '1' }), true)

  const captured: MultimodalSidecarPayload[] = []
  await assert.rejects(
    describeMediaWithCookies({
      prompt: 'x',
      files: [{ buffer: PDF_BYTES, mimeType: 'application/pdf' }],
      mediaClass: 'document',
      userKey: 'user-1',
      cookiesPath,
      runner: successRunner(captured),
      env: { MULTIMODAL_COOKIES_PRIMARY: '0' },
    }),
    (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'disabled',
  )
  assert.equal(captured.length, 0)
})

test('tanpa cookies file -> no-cookies, runner tidak dipanggil', async () => {
  const captured: MultimodalSidecarPayload[] = []
  await assert.rejects(
    describeMediaWithCookies({
      prompt: 'x',
      files: [{ buffer: PDF_BYTES, mimeType: 'application/pdf' }],
      mediaClass: 'document',
      userKey: 'user-1',
      cookiesPath: path.join(tempDir, 'tidak-ada.json'),
      runner: successRunner(captured),
      env: {},
    }),
    (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'no-cookies',
  )
  assert.equal(captured.length, 0)
})

test('cap per user + global per jendela 5 jam; jendela berikutnya bebas lagi', async () => {
  const env = { MULTIMODAL_CAP_PER_USER_5H: '1', MULTIMODAL_CAP_GLOBAL_5H: '2' }
  const now = new Date('2026-12-11T15:00:00.000Z')
  const call = (userKey: string, at: Date) =>
    describeMediaWithCookies({
      prompt: 'x',
      files: [{ buffer: MP3_BYTES, mimeType: 'audio/mpeg' }],
      mediaClass: 'audio',
      userKey,
      cookiesPath,
      runner: successRunner([]),
      env,
      now: () => at,
    })

  await call('user-1', now)
  await assert.rejects(call('user-1', now), (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'cap')
  await call('user-2', now)
  // Global 2 tercapai: user ketiga ikut tertahan.
  await assert.rejects(call('user-3', now), (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'cap')
  // Jendela 5 jam berikutnya: bebas lagi.
  const later = new Date(now.getTime() + 5 * 60 * 60 * 1000)
  const result = await call('user-1', later)
  assert.equal(result.text, 'isi media dari jalur utama')
})

test('default cap 8/user + 24/global; env 0 = tanpa cap; env rusak = default', () => {
  assert.equal(resolveMultimodalCapPerUser({}), 8)
  assert.equal(resolveMultimodalCapGlobal({}), 24)
  assert.equal(resolveMultimodalCapPerUser({ MULTIMODAL_CAP_PER_USER_5H: '0' }), 0)
  assert.equal(resolveMultimodalCapGlobal({ MULTIMODAL_CAP_GLOBAL_5H: 'abc' }), 24)
  assert.equal(resolveMultimodalCapGlobal({ MULTIMODAL_CAP_GLOBAL_5H: '-3' }), 24)
})

test('format tak didukung ditolak sebelum runner + cap tidak terbakar', async () => {
  const captured: MultimodalSidecarPayload[] = []
  await assert.rejects(
    describeMediaWithCookies({
      prompt: 'x',
      files: [{ buffer: Buffer.from('PK dummy'), mimeType: 'application/zip', fileName: 'a.zip' }],
      mediaClass: 'document',
      userKey: 'user-1',
      cookiesPath,
      runner: successRunner(captured),
      env: {},
    }),
    (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'invalid-media',
  )
  assert.equal(captured.length, 0)
  assert.equal(peekMultimodalUsage('user-1'), 0)
})

test('error kind terstruktur sidecar diteruskan apa adanya', async () => {
  for (const kind of ['auth', 'limit', 'timeout', 'refusal', 'invalid-media', 'unknown']) {
    await assert.rejects(
      describeMediaWithCookies({
        prompt: 'x',
        files: [{ buffer: PDF_BYTES, mimeType: 'application/pdf' }],
        mediaClass: 'document',
        userKey: `user-${kind}`,
        cookiesPath,
        runner: failureRunner(kind),
        env: {},
      }),
      (err: unknown) => err instanceof MultimodalMediaError && err.kind === kind,
    )
  }
})

// --- Urutan fallback gambar ----------------------------------------------------

function geminiOkResponse(text = 'deskripsi dari fallback') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    }),
  }
}

test('gambar: cookies utama sukses -> fallback tidak dipanggil', async () => {
  const captured: MultimodalSidecarPayload[] = []
  let fetchCalls = 0
  const text = await describeImageWithAi(IMAGE_DATA_URL, 'gambar apa ini?', {
    userKey: 'user-1',
    multimodalRunner: successRunner(captured, 'teko merah dari jalur utama'),
    multimodalCookiesPath: cookiesPath,
    multimodalEnv: {},
    geminiApiKey: 'test-key',
    fetchImpl: async () => {
      fetchCalls += 1
      return geminiOkResponse()
    },
  })
  assert.equal(text, 'teko merah dari jalur utama')
  assert.equal(captured.length, 1)
  assert.ok(captured[0].mediaPaths[0].endsWith('.jpg'))
  assert.equal(fetchCalls, 0)
})

test('gambar: cookies gagal (auth) -> jatuh ke Flash-Lite fallback', async () => {
  let fetchCalls = 0
  const text = await describeImageWithAi(IMAGE_DATA_URL, 'gambar apa ini?', {
    userKey: 'user-1',
    multimodalRunner: failureRunner('auth'),
    multimodalCookiesPath: cookiesPath,
    multimodalEnv: {},
    geminiApiKey: 'test-key',
    fetchImpl: async () => {
      fetchCalls += 1
      return geminiOkResponse()
    },
  })
  assert.equal(text, 'deskripsi dari fallback')
  assert.equal(fetchCalls, 1)
})

test('gambar: kill switch / tanpa cookies -> perilaku lama (Flash-Lite langsung)', async () => {
  for (const multimodalEnv of [{ MULTIMODAL_COOKIES_PRIMARY: '0' }, {}]) {
    const captured: MultimodalSidecarPayload[] = []
    const text = await describeImageWithAi(IMAGE_DATA_URL, undefined, {
      userKey: 'user-1',
      multimodalRunner: successRunner(captured),
      multimodalCookiesPath:
        'MULTIMODAL_COOKIES_PRIMARY' in multimodalEnv ? cookiesPath : path.join(tempDir, 'tidak-ada.json'),
      multimodalEnv,
      geminiApiKey: 'test-key',
      fetchImpl: async () => geminiOkResponse(),
    })
    assert.equal(text, 'deskripsi dari fallback')
    assert.equal(captured.length, 0)
  }
})

test('gambar: tanpa userKey jalur cookies tidak dicoba (tes lama hermetik)', async () => {
  const captured: MultimodalSidecarPayload[] = []
  const text = await describeImageWithAi(IMAGE_DATA_URL, undefined, {
    multimodalRunner: successRunner(captured),
    multimodalCookiesPath: cookiesPath,
    multimodalEnv: {},
    geminiApiKey: 'test-key',
    fetchImpl: async () => geminiOkResponse(),
  })
  assert.equal(text, 'deskripsi dari fallback')
  assert.equal(captured.length, 0)
})

test('gambar: cookies + Flash-Lite gagal -> gateway terakhir', async () => {
  const requests: unknown[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      requests.push(JSON.parse(body || '{}'))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'deskripsi dari gateway' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }

  let text: string
  try {
    text = await describeImageWithAi(IMAGE_DATA_URL, undefined, {
    userKey: 'user-1',
    multimodalRunner: failureRunner('limit'),
    multimodalCookiesPath: cookiesPath,
    multimodalEnv: {},
    apiKey: 'test-gateway-key',
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: 'oc/nemotron-3.5-super-vl-free',
    geminiApiKey: 'test-key',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    })
  } finally {
    server.close()
  }
  assert.equal(text, 'deskripsi dari gateway')
  assert.equal(requests.length, 1)
})

// --- Media non-gambar -----------------------------------------------------------

test('video/dokumen/audio-file lewat describeMediaWithAi; cap = error jujur terstruktur', async () => {
  const captured: MultimodalSidecarPayload[] = []
  const text = await describeMediaWithAi('transkrip video ini', {
    buffer: MP4_BYTES,
    mimeType: 'video/mp4',
    mediaClass: 'video',
    userKey: 'user-1',
    multimodalRunner: successRunner(captured, 'transkrip: halo semua'),
    multimodalCookiesPath: cookiesPath,
    multimodalEnv: { MULTIMODAL_CAP_PER_USER_5H: '1' },
  })
  assert.equal(text, 'transkrip: halo semua')
  assert.match(captured[0].prompt, /transkrip video ini/)

  await assert.rejects(
    describeMediaWithAi(undefined, {
      buffer: PDF_BYTES,
      mimeType: 'application/pdf',
      mediaClass: 'document',
      userKey: 'user-1',
      multimodalRunner: successRunner([]),
      multimodalCookiesPath: cookiesPath,
      multimodalEnv: { MULTIMODAL_CAP_PER_USER_5H: '1' },
    }),
    (err: unknown) => err instanceof MultimodalMediaError && err.kind === 'cap',
  )
})

test('pesan gagal user jujur per kind, tanpa nama internal', () => {
  for (const kind of ['cap', 'limit', 'invalid-media', 'disabled', 'no-cookies', 'auth', 'timeout', 'unknown'] as const) {
    const message = mediaFailureUserMessage(new MultimodalMediaError(kind, 'mock'), 'video')
    assert.ok(message.length > 10)
    assert.doesNotMatch(message, /gemini|cookies|flash|nemotron|sidecar|multimodal/i)
  }
  assert.match(mediaFailureUserMessage(new MultimodalMediaError('cap', 'x'), 'document'), /Kuota/)
  assert.match(mediaFailureUserMessage(new MultimodalMediaError('invalid-media', 'x'), 'document'), /PDF/)
})

// --- Sidecar Python (validasi + klasifikasi, tanpa jaringan) -------------------

test('sidecar multimodal: validasi file + klasifikasi teks', () => {
  const sidecarPath = fileURLToPath(
    new URL('../scripts/gemini-image/gemini_multimodal_sidecar.py', import.meta.url),
  )
  const script = [
    'import importlib.util, json, sys, tempfile, os',
    'spec = importlib.util.spec_from_file_location("mm", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'tmp = tempfile.mkdtemp()',
    'mp4 = os.path.join(tmp, "a.mp4"); open(mp4, "wb").write(b"x" * 100)',
    'docx = os.path.join(tmp, "a.docx"); open(docx, "wb").write(b"x" * 100)',
    'empty = os.path.join(tmp, "a.pdf"); open(empty, "wb").write(b"")',
    'out = {',
    '  "ok_mp4": mod.validate_media_paths([mp4])[1],',
    '  "docx": mod.validate_media_paths([docx])[1]["errorKind"],',
    '  "empty": mod.validate_media_paths([empty])[1]["errorKind"],',
    '  "missing": mod.validate_media_paths([os.path.join(tmp, "no.mp4")])[1]["errorKind"],',
    '  "too_many": mod.validate_media_paths([mp4] * 5)[1]["errorKind"],',
    '  "none": mod.validate_media_paths([])[1]["errorKind"],',
    '  "signed_out": mod.classify_response_text("You are signed out, sign in")["errorKind"],',
    '  "blank": mod.classify_response_text("  ")["errorKind"],',
    '  "answer": mod.classify_response_text("isi dokumen")["ok"],',
    '}',
    'print(json.dumps(out))',
  ].join('\n')
  const out = execFileSync('python3', ['-c', script, sidecarPath], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), {
    ok_mp4: null,
    docx: 'invalid-media',
    empty: 'invalid-media',
    missing: 'invalid-media',
    too_many: 'invalid-media',
    none: 'invalid-media',
    signed_out: 'auth',
    blank: 'refusal',
    answer: true,
  })
})
