/**
 * @module voice-service
 * Natural Voice Synthesis Engine powered by Fish Audio S3-Pro-Free & WhatsApp VOIP Opus Transcoder.
 *
 * Key Highlights:
 * 1. Ultra-natural human voice (breath, cadence, Indonesian conversational flow).
 * 2. Persistent Disk Cache: repeated phrases are stored in `data/cache/voice/` (zero latency, zero tokens).
 *    Cache keys are provider-aware (`voiceId:provider:model:text`), so audio served from the
 *    Google fallback can never be mistaken for Fish Audio output (and vice versa).
 * 3. FFmpeg in-memory audio transcode to WhatsApp Voice Note standard (OGG Opus 48kHz mono, VOIP profile).
 * 4. Automatic 64-sample green waveform extraction via `generateWaveform`.
 * 5. Fail-soft fallback to legacy Google TTS if remote API is unreachable — the failure is
 *    logged with its HTTP status (never silent), and the result reports which provider
 *    actually served the audio (`provider` / `fallbackUsed`) so callers can tell the user.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { Logger } from 'pino'
import { generateWaveform } from './waveform-generator.js'

export const DEFAULT_CHLONA_VOICE_ID = '8ba556e867e0422caf319ead9911b274' // Wanita Santai Berbicara

/** Fish Audio model sent in the `model` header. `s2.1-pro-free` was retired 30 Nov 2026. */
export const FISH_TTS_MODEL = 's3-pro-free'
/** BCP-47 language tag: explicit Indonesian so server-side normalisation does not guess. */
export const FISH_TTS_LANGUAGE = 'id'
/** Prosody tempo, aligned with the Chlona identity (voice notes softer + slower). Range 0.5–2. */
export const FISH_TTS_PROSODY_SPEED = 0.9
/** Default timeout for one Fish Audio TTS request. Fish free tier answers in
 *  ~49 s live (measured 2026-12-09, twice in a row); the old 15 s default
 *  aborted every new request into the Google fallback. 60 s keeps Fish usable
 *  while staying far below the G8 turn deadline (300 s). Override per call via
 *  `VoiceSynthesisOptions.timeoutMs`. */
export const FISH_TTS_TIMEOUT_MS = 60_000

const VOICE_CACHE_DIR = join(process.cwd(), 'data', 'cache', 'voice')

try {
  mkdirSync(VOICE_CACHE_DIR, { recursive: true })
} catch {}

export type VoiceProvider = 'fish' | 'google'

export interface VoiceSynthesisOptions {
  readonly voiceId?: string
  readonly token?: string
  readonly timeoutMs?: number
  /** Override the cache directory (tests). Defaults to `data/cache/voice/`. */
  readonly cacheDir?: string
  /** Optional logger for Fish Audio failures (status-classified, server-side only). */
  readonly logger?: Pick<Logger, 'warn' | 'info'>
}

export interface VoiceSynthesisResult {
  readonly audioData: Uint8Array
  readonly mimeType: string
  readonly waveform: Uint8Array
  readonly fromCache: boolean
  /** Which provider actually produced the audio being served. */
  readonly provider: VoiceProvider
  /** True when the audio came from the Google fallback (fresh or cached). */
  readonly fallbackUsed: boolean
  readonly durationSeconds?: number
}

/**
 * Provider-aware cache key: `sha1(voiceId:provider:model:text)`.
 * The provider + model are part of the key so a Google-fallback recording can
 * never be served as Fish audio (and a model/parameter change invalidates old entries).
 * Google has no model header; its key uses the stable marker `google-tts`.
 */
export function voiceCacheKey(
  voiceId: string,
  provider: VoiceProvider,
  model: string,
  text: string,
): string {
  return createHash('sha1').update(`${voiceId}:${provider}:${model}:${text.toLowerCase()}`).digest('hex')
}

function fishCacheKey(voiceId: string, text: string): string {
  return voiceCacheKey(voiceId, 'fish', FISH_TTS_MODEL, text)
}

function googleCacheKey(voiceId: string, text: string): string {
  return voiceCacheKey(voiceId, 'google', 'google-tts', text)
}

/**
 * Transcodes an MP3 buffer to WhatsApp PTT Opus (OGG container, 48kHz, mono, VOIP profile).
 */
function transcodeToOpusPtt(mp3Buffer: Buffer, timeoutMs = 15_000): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    const ff = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      'pipe:0',
      '-vn',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-application',
      'voip',
      '-avoid_negative_ts',
      'make_zero',
      '-f',
      'ogg',
      'pipe:1',
    ])

    const chunks: Buffer[] = []
    ff.stdout.on('data', (d: Buffer) => chunks.push(d))

    ff.on('close', (code) => {
      if (timer) clearTimeout(timer)
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks))
      } else {
        reject(new Error(`FFmpeg exited with code ${code}`))
      }
    })

    ff.on('error', (err) => {
      if (timer) clearTimeout(timer)
      reject(err)
    })

    timer = setTimeout(() => {
      try {
        ff.kill('SIGKILL')
      } catch {}
      reject(new Error(`FFmpeg PTT transcode timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()

    ff.stdin.end(mp3Buffer)
  })
}

/**
 * Fetches legacy Google TTS MP3 buffer as fallback.
 */
async function fetchGoogleTtsFallback(text: string, timeoutMs = 8_000): Promise<Buffer> {
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(text)}&tl=id&client=tw-ob`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(timer)
    if (!res.ok) throw new Error(`Google TTS HTTP ${res.status}`)
    const arrayBuf = await res.arrayBuffer()
    return Buffer.from(arrayBuf)
  } catch (err) {
    clearTimeout(timer)
    throw err
  }
}

/**
 * Short human-readable reason for a Fish Audio failure, for server-side logs only.
 * Never includes tokens, URLs, or stack traces (bumbu dapur: never leak internals).
 */
export function classifyFishFailure(err: unknown, status?: number): string {
  if (status === 401) return 'unauthorized (401) — token invalid or expired'
  if (status === 402) return 'payment required (402) — model no longer free for this account'
  if (status === 429) return 'rate limited (429)'
  if (status !== undefined && status >= 500) return `server error (${status})`
  if (status !== undefined) return `HTTP ${status}`
  if (err instanceof DOMException && err.name === 'AbortError') return 'timeout'
  if (err instanceof Error && /abort/i.test(err.message)) return 'timeout'
  if (err instanceof Error && /fetch failed/i.test(err.message)) return 'network error'
  return 'network error'
}

/**
 * Synthesizes natural speech using Fish Audio S3-Pro-Free with persistent cache and waveform.
 * Falls back to Google TTS when Fish fails; the failure is logged (status-classified)
 * and the result reports the serving provider so callers can notify the user.
 */
export async function synthesizeNaturalSpeech(
  text: string,
  options?: VoiceSynthesisOptions,
): Promise<VoiceSynthesisResult> {
  const cleanText = text.trim()
  if (!cleanText) throw new Error('Text cannot be empty')

  const voiceId = options?.voiceId || process.env.FISH_VOICE_ID || DEFAULT_CHLONA_VOICE_ID
  const token = options?.token || process.env.FISH_AUDIO_TOKEN
  const timeoutMs = options?.timeoutMs ?? FISH_TTS_TIMEOUT_MS
  const cacheDir = options?.cacheDir ?? VOICE_CACHE_DIR
  const logger = options?.logger

  // 1. Check the Fish cache. (A Google-fallback entry is only consulted after
  //    Fish fails — see step 3 — so a recovered Fish voice heals texts that
  //    were cached from the fallback instead of replaying them forever.)
  const fishCachePath = join(cacheDir, `${fishCacheKey(voiceId, cleanText)}.ogg`)
  if (existsSync(fishCachePath)) {
    try {
      const cachedBuffer = readFileSync(fishCachePath)
      const waveform = await generateWaveform(cachedBuffer)
      return {
        audioData: new Uint8Array(cachedBuffer),
        mimeType: 'audio/ogg; codecs=opus',
        waveform,
        fromCache: true,
        provider: 'fish',
        fallbackUsed: false,
      }
    } catch {}
  }

  // 2. Fetch from Fish Audio API
  let rawMp3Buffer: Buffer | null = null
  let fishFailure: { status?: number; reason: string } | null = null
  if (!token) {
    fishFailure = { reason: 'missing token (FISH_AUDIO_TOKEN not set)' }
  } else {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()

      const res = await fetch('https://api.fish.audio/v1/tts', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          model: FISH_TTS_MODEL,
        },
        body: JSON.stringify({
          text: cleanText,
          reference_id: voiceId,
          format: 'mp3',
          language: FISH_TTS_LANGUAGE,
          prosody: { speed: FISH_TTS_PROSODY_SPEED },
        }),
      })
      clearTimeout(timer)

      if (res.ok) {
        const arrayBuf = await res.arrayBuffer()
        const buf = Buffer.from(arrayBuf)
        if (buf.length > 1000) {
          rawMp3Buffer = buf
        } else {
          fishFailure = { status: res.status, reason: 'empty response' }
        }
      } else {
        fishFailure = { status: res.status, reason: classifyFishFailure(null, res.status) }
      }
    } catch (err) {
      fishFailure = { reason: classifyFishFailure(err) }
    }
  }

  // 3. Fallback to Google TTS if Fish Audio fails (failure is logged, never silent).
  let provider: VoiceProvider = 'fish'
  if (!rawMp3Buffer) {
    logger?.warn(
      { provider: 'fish', ...(fishFailure?.status !== undefined ? { status: fishFailure.status } : {}), reason: fishFailure?.reason ?? 'unknown' },
      'Fish Audio TTS failed; falling back to Google TTS',
    )
    // 3a. A cached Google-fallback recording for this text beats a fresh
    //     Google request (same voice the user already heard).
    const googleCachePath = join(cacheDir, `${googleCacheKey(voiceId, cleanText)}.ogg`)
    if (existsSync(googleCachePath)) {
      try {
        const cachedBuffer = readFileSync(googleCachePath)
        const waveform = await generateWaveform(cachedBuffer)
        return {
          audioData: new Uint8Array(cachedBuffer),
          mimeType: 'audio/ogg; codecs=opus',
          waveform,
          fromCache: true,
          provider: 'google',
          fallbackUsed: true,
        }
      } catch {}
    }
    try {
      rawMp3Buffer = await fetchGoogleTtsFallback(cleanText)
      provider = 'google'
    } catch (fallbackErr) {
      throw new Error(`All speech synthesis providers failed: ${String(fallbackErr)}`)
    }
  }

  // 4. Transcode to WhatsApp VOIP Opus
  const opusBuffer = await transcodeToOpusPtt(rawMp3Buffer)

  // 5. Save to persistent cache (provider-aware key).
  const cacheKey = provider === 'fish' ? fishCacheKey(voiceId, cleanText) : googleCacheKey(voiceId, cleanText)
  try {
    writeFileSync(join(cacheDir, `${cacheKey}.ogg`), opusBuffer)
  } catch {}

  // 6. Generate 64-sample waveform
  const waveform = await generateWaveform(opusBuffer)

  return {
    audioData: new Uint8Array(opusBuffer),
    mimeType: 'audio/ogg; codecs=opus',
    waveform,
    fromCache: false,
    provider,
    fallbackUsed: provider === 'google',
  }
}
