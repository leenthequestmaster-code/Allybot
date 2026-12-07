import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FISH_TTS_MODEL, synthesizeNaturalSpeech, voiceCacheKey } from '../dist/services/voice-service.js'

// Mock-based, provider-aware. No live token and no live network needed:
// global fetch is stubbed and the MP3 fixture is a locally generated sine
// tone, transcoded by the REAL ffmpeg path (so OGG Opus + waveform are real).
// The old version of this file called the live Fish API and passed even when
// 100% of the audio came from the Google fallback (audit 2026-12-07 §7.5).

const TEXT = 'Halo Cyrus, ini pengujian suara Chlona.'

function mp3Fixture() {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-codec:a', 'libmp3lame', '-q:a', '9', '-f', 'mp3', 'pipe:1'],
    { maxBuffer: 10 * 1024 * 1024 },
  )
  assert.equal(res.status, 0, `ffmpeg fixture generation failed: ${res.stderr?.toString()}`)
  const buf = Buffer.from(res.stdout)
  assert.ok(buf.length > 1000, `MP3 fixture too small: ${buf.length} bytes`)
  return buf
}

const MP3 = mp3Fixture()

/** Stubs global fetch (Fish answers per fishStatus, Google always answers). Returns { calls, restore }. */
function stubFetch({ fishStatus = 200 } = {}) {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    if (String(url).startsWith('https://api.fish.audio')) {
      return new Response(MP3, { status: fishStatus, headers: { 'Content-Type': 'audio/mpeg' } })
    }
    return new Response(MP3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
  }
  return { calls, restore: () => { globalThis.fetch = originalFetch } }
}

function tmpCacheDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-service-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('1. synthesizeNaturalSpeech sends s3-pro-free + id/speed 0.9 and serves Fish audio with 64-sample waveform', async (t) => {
  const { calls, restore } = stubFetch()
  t.after(restore)
  const cacheDir = tmpCacheDir(t)

  const result = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir })
  const fishCall = calls.find((c) => String(c.url).startsWith('https://api.fish.audio'))
  assert.ok(fishCall, 'Fish Audio was not called')
  assert.equal(fishCall.init.headers.model, 's3-pro-free')
  assert.equal(fishCall.init.headers.model, FISH_TTS_MODEL)
  const body = JSON.parse(fishCall.init.body)
  assert.equal(body.language, 'id')
  assert.deepEqual(body.prosody, { speed: 0.9 })

  assert.ok(result.audioData instanceof Uint8Array)
  assert.ok(result.audioData.length > 500)
  assert.equal(result.mimeType, 'audio/ogg; codecs=opus')
  assert.equal(result.waveform.length, 64)
  assert.equal(result.provider, 'fish')
  assert.equal(result.fallbackUsed, false)

  // Verify second call is served from cache (fromCache = true, still Fish)
  const cachedResult = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir })
  assert.equal(cachedResult.fromCache, true)
  assert.equal(cachedResult.provider, 'fish')
  assert.equal(cachedResult.fallbackUsed, false)
  assert.equal(cachedResult.audioData.length, result.audioData.length)
})

test('2. Fish failure falls back to Google, is flagged, and caches per provider', async (t) => {
  const cacheDir = tmpCacheDir(t)

  // Fish 401 -> Google fallback, flagged as fallback.
  const down = stubFetch({ fishStatus: 401 })
  const googleResult = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir })
  assert.equal(googleResult.provider, 'google')
  assert.equal(googleResult.fallbackUsed, true)
  assert.equal(googleResult.fromCache, false)
  assert.ok(down.calls.some((c) => String(c.url).includes('translate.google.com')))
  down.restore()

  // Fish healthy again -> fresh Fish audio (Google cache is fallback-only),
  // written as a second, separate cache file.
  const up = stubFetch()
  t.after(up.restore)
  const fishResult = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir })
  assert.equal(fishResult.provider, 'fish')
  assert.equal(fishResult.fallbackUsed, false)
  assert.equal(fishResult.fromCache, false)
  assert.equal(readdirSync(cacheDir).length, 2)

  // Fish cache hit still reports Fish.
  const fishHit = await synthesizeNaturalSpeech(TEXT, { token: 'test-token', cacheDir })
  assert.equal(fishHit.fromCache, true)
  assert.equal(fishHit.provider, 'fish')
})

test('3. voiceCacheKey differs per provider and per model', () => {
  const fish = voiceCacheKey('v1', 'fish', FISH_TTS_MODEL, TEXT)
  const google = voiceCacheKey('v1', 'google', 'google-tts', TEXT)
  const otherModel = voiceCacheKey('v1', 'fish', 's3-pro', TEXT)
  assert.notEqual(fish, google)
  assert.notEqual(fish, otherModel)
  assert.equal(fish, voiceCacheKey('v1', 'fish', FISH_TTS_MODEL, TEXT))
})
