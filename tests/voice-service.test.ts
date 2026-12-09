/**
 * Mock-based tests for the Fish Audio TTS path (voice-service.ts).
 *
 * No live token, no live network: global fetch is stubbed and the MP3 fixture
 * is generated locally with ffmpeg (sine tone). The fixture is transcoded by
 * the REAL ffmpeg path, so the OGG Opus output + waveform assertions are real.
 *
 * Covers (audit 2026-12-07 §7.5/§7.6):
 * - Fish request sends header `model: s3-pro-free` + `language: 'id'` +
 *   `prosody: { speed: 0.9 }`.
 * - Fish failures (401/402/429/5xx/timeout/missing token) are logged with the
 *   right status/reason and fall back to Google (provider 'google').
 * - Cache keys differ per provider and per model; Fish and Google audio for
 *   the same text live in separate cache entries and are served with the
 *   correct provider on a cache hit.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, test, vi } from 'vitest'
import {
  FISH_TTS_MODEL,
  FISH_TTS_TIMEOUT_MS,
  synthesizeNaturalSpeech,
  voiceCacheKey,
} from '../src/services/voice-service.js'

const TEXT = 'Halo, ini pengujian suara Chlona.'

let mp3Fixture: Buffer

beforeAll(() => {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-codec:a', 'libmp3lame', '-q:a', '9', '-f', 'mp3', 'pipe:1'],
    { maxBuffer: 10 * 1024 * 1024 },
  )
  assert.equal(res.status, 0, `ffmpeg fixture generation failed: ${res.stderr?.toString()}`)
  mp3Fixture = Buffer.from(res.stdout)
  assert.ok(mp3Fixture.length > 1000, `MP3 fixture too small: ${mp3Fixture.length} bytes`)
})

interface CapturedCall {
  url: string
  init: any
}

interface LogEntry {
  level: 'warn' | 'info'
  obj: Record<string, unknown>
  msg?: string
}

function makeLogger() {
  const entries: LogEntry[] = []
  const logger = {
    warn: (obj: Record<string, unknown>, msg?: string) => {
      entries.push({ level: 'warn', obj, msg })
    },
    info: (obj: Record<string, unknown>, msg?: string) => {
      entries.push({ level: 'info', obj, msg })
    },
  }
  return { logger, entries }
}

interface MockSetup {
  fishStatus?: number
  fishHang?: boolean
  /** Fish answers after this delay instead of immediately (still aborts on signal). */
  fishDelayMs?: number
  googleStatus?: number
}

/** Stubs global fetch: Fish answers per setup, Google always answers with the MP3 fixture. */
function stubFetch(setup: MockSetup, calls: CapturedCall[]) {
  vi.stubGlobal(
    'fetch',
    async (url: string, init?: any): Promise<Response> => {
      calls.push({ url, init })
      if (url.startsWith('https://api.fish.audio')) {
        if (setup.fishHang) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted', 'AbortError'))
            })
          })
        }
        if (setup.fishDelayMs !== undefined) {
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve(new Response(mp3Fixture, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }))
            }, setup.fishDelayMs)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new DOMException('The operation was aborted', 'AbortError'))
            })
          })
        }
        const status = setup.fishStatus ?? 200
        return new Response(mp3Fixture, { status, headers: { 'Content-Type': 'audio/mpeg' } })
      }
      const status = setup.googleStatus ?? 200
      return new Response(mp3Fixture, { status, headers: { 'Content-Type': 'audio/mpeg' } })
    },
  )
}

function fishCall(calls: CapturedCall[]): CapturedCall | undefined {
  return calls.find((c) => c.url.startsWith('https://api.fish.audio'))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('voice-service (mock fetch)', () => {
  test('Fish request sends model s3-pro-free, language id, prosody speed 0.9; serves Fish audio', async () => {
    const calls: CapturedCall[] = []
    stubFetch({}, calls)
    const { logger, entries } = makeLogger()
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-fish-'))
    try {
      const result = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir, logger: logger as any })

      const call = fishCall(calls)
      assert.ok(call, 'Fish Audio was not called')
      assert.equal(call.init.headers.model, 's3-pro-free')
      assert.equal(call.init.headers.Authorization, 'Bearer test-token')
      const body = JSON.parse(call.init.body)
      assert.equal(body.text, TEXT)
      assert.equal(body.format, 'mp3')
      assert.equal(body.language, 'id')
      assert.deepEqual(body.prosody, { speed: 0.9 })
      assert.ok(!('latency' in body), 'latency must not be sent')
      assert.ok(!JSON.stringify(body).includes('normalize_loudness'), 'normalize_loudness must not be sent')

      assert.equal(result.provider, 'fish')
      assert.equal(result.fallbackUsed, false)
      assert.equal(result.fromCache, false)
      assert.equal(result.mimeType, 'audio/ogg; codecs=opus')
      assert.equal(result.waveform.length, 64)
      assert.equal(Buffer.from(result.audioData.subarray(0, 4)).toString('latin1'), 'OggS')
      assert.equal(entries.filter((e) => e.level === 'warn').length, 0, 'no warning expected on Fish success')
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test.each([
    { status: 401, reasonPart: 'unauthorized' },
    { status: 402, reasonPart: 'payment required' },
    { status: 429, reasonPart: 'rate limited' },
    { status: 500, reasonPart: 'server error' },
    { status: 503, reasonPart: 'server error' },
  ])('Fish HTTP $status is logged with its status and falls back to Google', async ({ status, reasonPart }) => {
    const calls: CapturedCall[] = []
    stubFetch({ fishStatus: status }, calls)
    const { logger, entries } = makeLogger()
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-fishfail-'))
    try {
      const result = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir, logger: logger as any })

      assert.equal(result.provider, 'google')
      assert.equal(result.fallbackUsed, true)
      assert.equal(result.fromCache, false)
      const warns = entries.filter((e) => e.level === 'warn')
      assert.equal(warns.length, 1)
      assert.equal(warns[0].obj.status, status)
      assert.match(String(warns[0].obj.reason), new RegExp(reasonPart))
      assert.ok(calls.some((c) => c.url.includes('translate.google.com')), 'Google fallback was not called')
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test('Fish timeout is logged as timeout and falls back to Google', async () => {
    const calls: CapturedCall[] = []
    stubFetch({ fishHang: true }, calls)
    const { logger, entries } = makeLogger()
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-timeout-'))
    try {
      const result = await synthesizeNaturalSpeech(TEXT, {
        token: 'test-token',
        timeoutMs: 50,
        cacheDir,
        logger: logger as any,
      })

      assert.equal(result.provider, 'google')
      assert.equal(result.fallbackUsed, true)
      const warns = entries.filter((e) => e.level === 'warn')
      assert.equal(warns.length, 1)
      assert.equal(warns[0].obj.reason, 'timeout')
      assert.ok(!('status' in warns[0].obj), 'timeout must not carry an HTTP status')
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test('FISH_TTS_TIMEOUT_MS is 60 seconds (Fish answers in ~49 s live)', () => {
    assert.equal(FISH_TTS_TIMEOUT_MS, 60_000)
  })

  test('Slow Fish response within the default timeout still serves Fish audio', async () => {
    const calls: CapturedCall[] = []
    stubFetch({ fishDelayMs: 250 }, calls)
    const { logger, entries } = makeLogger()
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-slowfish-'))
    try {
      // No explicit timeoutMs: the call must succeed under the new 60 s default.
      const result = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir, logger: logger as any })

      assert.equal(result.provider, 'fish')
      assert.equal(result.fallbackUsed, false)
      assert.equal(result.fromCache, false)
      assert.equal(entries.filter((e) => e.level === 'warn').length, 0, 'no warning expected on slow-but-in-budget Fish success')
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test('Missing Fish token is logged and falls back to Google without calling Fish', async () => {
    const calls: CapturedCall[] = []
    stubFetch({}, calls)
    const { logger, entries } = makeLogger()
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-notoken-'))
    try {
      const result = await synthesizeNaturalSpeech(TEXT, { token: undefined, cacheDir, logger: logger as any })

      assert.equal(fishCall(calls), undefined, 'Fish must not be called without a token')
      assert.equal(result.provider, 'google')
      assert.equal(result.fallbackUsed, true)
      assert.equal(entries.filter((e) => e.level === 'warn').length, 1)
      assert.match(String(entries[0].obj.reason), /missing token/)
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test('Both providers failing throws', async () => {
    stubFetch({ fishStatus: 500, googleStatus: 500 }, [])
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-bothfail-'))
    try {
      await assert.rejects(
        synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir }),
        /All speech synthesis providers failed/,
      )
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  test('voiceCacheKey differs per provider and per model, identical for identical inputs', () => {
    const fish = voiceCacheKey('v1', 'fish', FISH_TTS_MODEL, TEXT)
    const google = voiceCacheKey('v1', 'google', 'google-tts', TEXT)
    const otherModel = voiceCacheKey('v1', 'fish', 's3-pro', TEXT)
    assert.notEqual(fish, google)
    assert.notEqual(fish, otherModel)
    assert.equal(fish, voiceCacheKey('v1', 'fish', FISH_TTS_MODEL, TEXT))
    assert.equal(fish, voiceCacheKey('v1', 'fish', FISH_TTS_MODEL, TEXT.toUpperCase()))
  })

  test('Fish and Google audio for the same text are cached separately; a recovered Fish heals fallback entries', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'voice-separate-'))
    try {
      // 1. Fish down -> Google fallback -> google cache entry.
      const callsGoogle: CapturedCall[] = []
      stubFetch({ fishStatus: 401 }, callsGoogle)
      const googleFirst = await synthesizeNaturalSpeech(TEXT, { token: 't', cacheDir })
      assert.equal(googleFirst.provider, 'google')
      assert.equal(googleFirst.fallbackUsed, true)
      assert.equal(googleFirst.fromCache, false)
      vi.unstubAllGlobals()

      // 2. Fish healthy again -> fresh Fish audio (Google cache is fallback-only),
      //    and the Fish entry is written next to the Google entry.
      const callsFish: CapturedCall[] = []
      stubFetch({}, callsFish)
      const fishFirst = await synthesizeNaturalSpeech(TEXT, { token: 't', cacheDir })
      assert.equal(fishFirst.provider, 'fish')
      assert.equal(fishFirst.fallbackUsed, false)
      assert.equal(fishFirst.fromCache, false)
      assert.ok(fishCall(callsFish), 'a recovered Fish must be fetched, not skipped for the Google cache')
      vi.unstubAllGlobals()

      const files = readdirSync(cacheDir)
      assert.equal(files.length, 2, `expected 2 cache files (fish + google), got: ${files.join(', ')}`)
      assert.ok(files.every((f) => f.endsWith('.ogg')))

      // 3. Fish healthy -> served from the Fish cache entry.
      const callsHit: CapturedCall[] = []
      stubFetch({}, callsHit)
      const fishHit = await synthesizeNaturalSpeech(TEXT, { token: 't', cacheDir })
      assert.equal(fishHit.fromCache, true)
      assert.equal(fishHit.provider, 'fish')
      assert.equal(fishHit.fallbackUsed, false)
      assert.equal(fishCall(callsHit), undefined, 'cache hit must not call Fish')
      vi.unstubAllGlobals()

      // 4. Fish down again -> the healed Fish cache entry still serves (the
      //    Google entry is now an unreachable leftover, like a pre-fix key).
      stubFetch({ fishStatus: 500 }, [])
      const fishHitDown = await synthesizeNaturalSpeech(TEXT, { token: 't', cacheDir })
      assert.equal(fishHitDown.fromCache, true)
      assert.equal(fishHitDown.provider, 'fish')
      assert.equal(fishHitDown.fallbackUsed, false)
      vi.unstubAllGlobals()
      assert.ok(existsSync(join(cacheDir, files[0])) && existsSync(join(cacheDir, files[1])))

      // 5. A text with ONLY a Google entry is served from that entry while Fish is down.
      const otherText = 'Teks lain yang hanya pernah lewat Google.'
      stubFetch({ fishStatus: 500 }, [])
      const otherGoogle = await synthesizeNaturalSpeech(otherText, { token: 't', cacheDir })
      assert.equal(otherGoogle.provider, 'google')
      assert.equal(otherGoogle.fromCache, false)
      const otherGoogleHit = await synthesizeNaturalSpeech(otherText, { token: 't', cacheDir })
      assert.equal(otherGoogleHit.fromCache, true)
      assert.equal(otherGoogleHit.provider, 'google')
      assert.equal(otherGoogleHit.fallbackUsed, true)
    } finally {
      vi.unstubAllGlobals()
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })
})
