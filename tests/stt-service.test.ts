/**
 * Unit tests for the STT P0 guardrails (audit 2026-12-08).
 *
 * Mock-based: `spawn` is stubbed, so no ffmpeg/whisper runs and no live
 * audio is needed. Covered:
 * 1. Duration cap rejects before transcription (60 s ok, 61 s rejected;
 *    size safety-net when `durationSeconds` is missing).
 * 2. Daily-cap gate G1 rejects before transcription (and duration is
 *    checked before G1).
 * 3. STT semaphore (1 slot, G2 pattern): second acquirer is refused
 *    honestly instead of queuing; the slot is reusable after release.
 * 4. Spawn timeout: a hanging whisper-cli is killed and rejected with
 *    `SttTimeoutError`; the happy path passes `-t 2` and returns the
 *    trimmed transcript.
 * 5. `/tmp` sweeper removes only stale `stt-*` audio files.
 * 6. Groq fallback (`whisper-large-v3-turbo`, mock-based, no live Groq):
 *    local whisper failure → Groq tried once, its transcript used; local
 *    success or valid empty transcript → Groq NOT called; missing key or
 *    kill-switch off → local failure returned as-is; Groq failure/timeout
 *    → local failure returned (old failure message unchanged); ffmpeg
 *    failure never triggers the fallback.
 * 7. Revisi R2: "transkrip mencurigakan" (terlalu sedikit kata untuk
 *    durasinya, atau rata-rata probabilitas token whisper rendah) → Groq
 *    dicoba sekali; Groq kosong/gagal → transkrip lokal dipertahankan;
 *    normalisasi `kelona`/`clona`/`kolona` → `Chlona` pada transkrip akhir
 *    apa pun sumbernya.
 * 8. STT via Google Colab (engine utama, mock-based, tanpa Colab live):
 *    URL di-set + Colab sukses → transkrip dipakai, whisper lokal TIDAK
 *    dipanggil; Colab gagal (timeout/HTTP/respons tak valid) → whisper
 *    lokal dipanggil; URL tidak di-set / kill-switch mati → jalur lama;
 *    transkrip Colab mencurigakan → Groq (seperti R2); normalisasi
 *    diterapkan pada hasil Colab.
 * 9. Groq primary (keputusan Vallen 2026-12-11): key ada → Groq dicoba
 *    dulu (mendahului Colab/lokal); error/429/timeout → fallback lokal
 *    base-id tanpa percobaan Groq kedua; STT_GROQ_PRIMARY=0 → rantai
 *    lama (tes lama di file ini berjalan dengan primary dimatikan via
 *    beforeEach, kecuali tes primary yang mengaktifkannya eksplisit).
 * 10. Gemini primary (keputusan Vallen 2026-12-11 16:27 WIB): key ada →
 *    Gemini Transcribe 1 dicoba dulu (inline base64 + custom
 *    vocabulary Allyssea); error/429/timeout → Groq; keduanya gagal →
 *    lokal base-id; tiap provider maksimal sekali; STT_GEMINI_PRIMARY=0
 *    / tanpa key → perilaku persis PR #82 (tes lama berjalan dengan
 *    Gemini-primary dimatikan via beforeEach).
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, test, vi, beforeEach, afterAll } from 'vitest'
import {
  checkSttPreconditions,
  colabSttUrl,
  geminiTranscriptFromResponse,
  isColabSttEnabled,
  isGeminiSttPrimaryEnabled,
  isGroqSttFallbackEnabled,
  isGroqSttPrimaryEnabled,
  isSttSlotHeld,
  isSuspiciousTranscript,
  meanTokenProbabilityFromWhisperJson,
  normalizeChlonaName,
  STT_COLAB_TIMEOUT_MS,
  STT_GEMINI_API_URL,
  STT_GEMINI_CUSTOM_VOCABULARY,
  STT_GEMINI_MODEL,
  STT_GEMINI_TIMEOUT_MS,
  STT_GROQ_API_URL,
  STT_GROQ_MODEL,
  STT_GROQ_TIMEOUT_MS,
  STT_MAX_DURATION_SECONDS,
  STT_SUSPICIOUS_MIN_DURATION_SECONDS,
  STT_SUSPICIOUS_MIN_MEAN_TOKEN_PROBABILITY,
  STT_SUSPICIOUS_MIN_WORDS_PER_SECOND,
  STT_TEMP_FILE_MAX_AGE_MS,
  STT_WHISPER_MODEL_PATH,
  SttDailyCapError,
  SttTimeoutError,
  SttTooLongError,
  sweepStaleSttTempFiles,
  transcribeAudioBuffer,
  tryAcquireSttSlot,
} from '../src/services/stt-service.js'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}))

vi.mock('node:child_process', () => ({
  spawn: mocks.spawn,
}))

const spawnMock = mocks.spawn

interface FakeChild extends EventEmitter {
  stdout: EventEmitter
  stderr: EventEmitter
  kill: ReturnType<typeof vi.fn>
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = vi.fn()
  return child
}

const savedGroqPrimaryEnv = process.env.STT_GROQ_PRIMARY
const savedGeminiPrimaryEnv = process.env.STT_GEMINI_PRIMARY

beforeEach(() => {
  spawnMock.mockReset()
  // Tes lama menguji rantai fallback/Colab: primary dimatikan secara
  // default di file ini; tes primary mengaktifkannya per pemanggilan.
  process.env.STT_GROQ_PRIMARY = '0'
  process.env.STT_GEMINI_PRIMARY = '0'
  assert.equal(isSttSlotHeld(), false, 'STT slot must be free between tests')
})

afterAll(() => {
  if (savedGroqPrimaryEnv === undefined) delete process.env.STT_GROQ_PRIMARY
  else process.env.STT_GROQ_PRIMARY = savedGroqPrimaryEnv
  if (savedGeminiPrimaryEnv === undefined) delete process.env.STT_GEMINI_PRIMARY
  else process.env.STT_GEMINI_PRIMARY = savedGeminiPrimaryEnv
})

describe('checkSttPreconditions (cap durasi + gate G1, pra-transkrip)', () => {
  test('VN 60 detik lolos, 61 detik ditolak dengan SttTooLongError', () => {
    assert.doesNotThrow(() =>
      checkSttPreconditions({ durationSeconds: 60, isDailyCapReached: () => false }),
    )
    assert.throws(
      () => checkSttPreconditions({ durationSeconds: 61, isDailyCapReached: () => false }),
      (err: unknown) => err instanceof SttTooLongError && err.durationSeconds === 61,
    )
    assert.equal(STT_MAX_DURATION_SECONDS, 60)
  })

  test('tanpa durationSeconds, ukuran > 2 MB ditolak sebagai jaring pengaman', () => {
    assert.throws(
      () =>
        checkSttPreconditions({
          durationSeconds: undefined,
          sizeBytes: 3 * 1024 * 1024,
          isDailyCapReached: () => false,
        }),
      SttTooLongError,
    )
    assert.doesNotThrow(() =>
      checkSttPreconditions({
        durationSeconds: undefined,
        sizeBytes: 1 * 1024 * 1024,
        isDailyCapReached: () => false,
      }),
    )
  })

  test('limit harian tercapai ditolak sebelum transkrip; durasi dicek lebih dulu dari G1', () => {
    assert.throws(
      () => checkSttPreconditions({ durationSeconds: 10, isDailyCapReached: () => true }),
      SttDailyCapError,
    )
    // 61 detik + kuota habis → kesalahan durasi (pagar termurah lebih dulu).
    assert.throws(
      () => checkSttPreconditions({ durationSeconds: 61, isDailyCapReached: () => true }),
      SttTooLongError,
    )
    assert.doesNotThrow(() =>
      checkSttPreconditions({ durationSeconds: 10, isDailyCapReached: () => false }),
    )
  })
})

describe('tryAcquireSttSlot (semaphore 1 slot, pola G2)', () => {
  test('slot kedua ditolak jujur (null, bukan antrean); bisa dipakai lagi setelah dilepas', () => {
    const release = tryAcquireSttSlot()
    assert.notEqual(release, null)
    assert.equal(isSttSlotHeld(), true)
    assert.equal(tryAcquireSttSlot(), null)
    release?.()
    assert.equal(isSttSlotHeld(), false)
    const releaseAgain = tryAcquireSttSlot()
    assert.notEqual(releaseAgain, null)
    // Pelepas ganda aman (idempotent).
    releaseAgain?.()
    releaseAgain?.()
    assert.equal(isSttSlotHeld(), false)
  })
})

describe('transcribeAudioBuffer (mock spawn)', () => {
  test('sukses: whisper dipanggil dengan -t 2, transcript di-trim, file temp dibersihkan', async () => {
    let inPath = ''
    let wavPath = ''
    spawnMock.mockImplementation((command: string, args: string[]) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        inPath = args[args.indexOf('-i') + 1]
        wavPath = args[args.length - 1]
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(' halo dunia \n'))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })

    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'))
    assert.equal(transcript, 'halo dunia')
    assert.equal(spawnMock.mock.calls.length, 2)
    const whisperArgs = spawnMock.mock.calls[1][1] as string[]
    assert.deepEqual(whisperArgs.slice(0, 5), ['-m', STT_WHISPER_MODEL_PATH, '-t', '2', '-f'])
    assert.equal(STT_WHISPER_MODEL_PATH, '/opt/tools/whisper.cpp/models/ggml-base-id-q8_0.bin')
    assert.ok(whisperArgs.includes('--no-timestamps'))
    assert.ok(whisperArgs.includes('id'))
    assert.notEqual(inPath, '')
    assert.equal(existsSync(inPath), false)
    assert.equal(existsSync(wavPath), false)
  })

  test('whisper menggantung → SttTimeoutError (step whisper), proses di-kill, file temp dibersihkan', async () => {
    let whisperChild: FakeChild | undefined
    let inPath = ''
    let wavPath = ''
    spawnMock.mockImplementation((command: string, args: string[]) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        inPath = args[args.indexOf('-i') + 1]
        wavPath = args[args.length - 1]
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        // whisper tidak pernah emit close — hanya timeout yang menyelamatkan.
        whisperChild = child
      }
      return child as never
    })

    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { whisperTimeoutMs: 50, ffmpegTimeoutMs: 5_000 }),
      (err: unknown) => err instanceof SttTimeoutError && err.step === 'whisper' && err.timeoutMs === 50,
    )
    assert.equal(whisperChild?.kill.mock.calls.length, 1)
    assert.equal(whisperChild?.kill.mock.calls[0][0], 'SIGKILL')
    assert.equal(existsSync(inPath), false)
    assert.equal(existsSync(wavPath), false)
  })
})

describe('sweepStaleSttTempFiles (penyapu /tmp)', () => {
  test('hanya file stt-* basi yang dihapus; file segar dan file lain dibiarkan', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stt-sweep-test-'))
    try {
      const staleOgg = join(dir, 'stt-123e4567-e89b-12d3-a456-426614174000.ogg')
      const freshWav = join(dir, 'stt-123e4567-e89b-12d3-a456-426614174001.wav')
      const otherOld = join(dir, 'random.ogg')
      const staleTxt = join(dir, 'stt-123e4567-e89b-12d3-a456-426614174002.txt')
      for (const file of [staleOgg, freshWav, otherOld, staleTxt]) writeFileSync(file, 'x')
      const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000)
      utimesSync(staleOgg, twoHoursAgo, twoHoursAgo)
      utimesSync(otherOld, twoHoursAgo, twoHoursAgo)
      utimesSync(staleTxt, twoHoursAgo, twoHoursAgo)

      const removed = sweepStaleSttTempFiles(Date.now(), STT_TEMP_FILE_MAX_AGE_MS, dir)
      assert.equal(removed, 1)
      assert.equal(existsSync(staleOgg), false)
      assert.equal(existsSync(freshWav), true)
      assert.equal(existsSync(otherOld), true)
      assert.equal(existsSync(staleTxt), true)
      assert.deepEqual(readdirSync(dir).sort(), ['random.ogg', 'stt-123e4567-e89b-12d3-a456-426614174001.wav', 'stt-123e4567-e89b-12d3-a456-426614174002.txt'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('isGroqSttFallbackEnabled (kill-switch GROQ_STT_FALLBACK_ENABLED, default true)', () => {
  test('unset → true; "false" → false; "true" → true', () => {
    const saved = process.env.GROQ_STT_FALLBACK_ENABLED
    try {
      delete process.env.GROQ_STT_FALLBACK_ENABLED
      assert.equal(isGroqSttFallbackEnabled(), true)
      process.env.GROQ_STT_FALLBACK_ENABLED = 'false'
      assert.equal(isGroqSttFallbackEnabled(), false)
      process.env.GROQ_STT_FALLBACK_ENABLED = 'true'
      assert.equal(isGroqSttFallbackEnabled(), true)
    } finally {
      if (saved === undefined) delete process.env.GROQ_STT_FALLBACK_ENABLED
      else process.env.GROQ_STT_FALLBACK_ENABLED = saved
    }
  })
})

describe('Groq fallback (transcribeAudioBuffer, fetch di-injeksi — tanpa Groq live)', () => {
  interface CapturedGroqCall {
    url: string
    init: RequestInit
  }

  function groqOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  function groqErrorResponse(status: number): Response {
    return {
      ok: false,
      status,
      json: async () => ({ error: { message: 'boom' } }),
    } as Response
  }

  /** ffmpeg sukses, whisper gagal sesuai mode ('hang' = tidak pernah selesai). */
  function spawnFfmpegOkWhisperFails(mode: 'exit' | 'error' | 'hang'): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else if (mode === 'exit') {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('whisper: boom'))
          child.emit('close', 1)
        }, 0)
      } else if (mode === 'error') {
        setTimeout(() => child.emit('error', new Error('spawn whisper-cli ENOENT')), 0)
      }
      // 'hang': tidak pernah emit close — hanya timeout yang menyelamatkan.
      return child as never
    })
  }

  function spawnBothOk(stdoutText: string): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  function makeFetchMock(
    calls: CapturedGroqCall[],
    behavior: (call: CapturedGroqCall) => Promise<Response>,
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedGroqCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      return behavior(call)
    }) as typeof fetch
  }

  function assertGroqRequestShape(calls: CapturedGroqCall[]): void {
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, STT_GROQ_API_URL)
    assert.equal(calls[0].init.method, 'POST')
    const headers = calls[0].init.headers as Record<string, string>
    assert.equal(headers.Authorization, 'Bearer test-key')
    assert.ok(calls[0].init.signal instanceof AbortSignal)
    const body = calls[0].init.body as FormData
    assert.equal(body.get('model'), STT_GROQ_MODEL)
    assert.equal(body.get('model'), 'whisper-large-v3-turbo')
    assert.equal(body.get('language'), 'id')
    const file = body.get('file')
    assert.ok(file instanceof Blob)
    assert.equal((file as File).name, 'audio.ogg')
  }

  test('lokal gagal (exit non-zero) → Groq dipanggil sekali, transkripnya dipakai', async () => {
    spawnFfmpegOkWhisperFails('exit')
    const audio = Buffer.from('fake-opus-bytes')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse(' halo dari groq \n'))
    const transcript = await transcribeAudioBuffer(audio, { groqApiKey: 'test-key', fetchFn })
    assert.equal(transcript, 'halo dari groq')
    // Lokal TIDAK di-retry: ffmpeg + whisper masing-masing sekali.
    assert.equal(spawnMock.mock.calls.length, 2)
    assertGroqRequestShape(calls)
    // Audio yang dikirim ke Groq adalah buffer asli (OGG/Opus member).
    const sentFile = (calls[0].init.body as FormData).get('file') as File
    assert.deepEqual(Buffer.from(await sentFile.arrayBuffer()), audio)
  })

  test('lokal gagal (timeout whisper) → Groq dipanggil, transkripnya dipakai', async () => {
    spawnFfmpegOkWhisperFails('hang')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('hasil groq setelah timeout'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      whisperTimeoutMs: 50,
      ffmpegTimeoutMs: 5_000,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'hasil groq setelah timeout')
    assert.equal(calls.length, 1)
  })

  test('lokal gagal (spawn error) → Groq dipanggil, transkripnya dipakai', async () => {
    spawnFfmpegOkWhisperFails('error')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('groq menyelamatkan'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'groq menyelamatkan')
    assert.equal(calls.length, 1)
  })

  test('lokal berhasil → Groq TIDAK dipanggil', async () => {
    spawnBothOk(' halo dunia \n')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia')
    assert.equal(calls.length, 0)
  })

  test('transkrip lokal kosong (hening, valid) → TIDAK fallback, kosong dikembalikan', async () => {
    spawnBothOk('  \n')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, '')
    assert.equal(calls.length, 0)
  })

  test('key tidak ada → fallback dilewati, kegagalan lokal dikembalikan', async () => {
    const saved = process.env.GROQ_API_KEY
    try {
      delete process.env.GROQ_API_KEY
      spawnFfmpegOkWhisperFails('exit')
      const calls: CapturedGroqCall[] = []
      const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
      await assert.rejects(
        transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { fetchFn }),
        (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
      )
      assert.equal(calls.length, 0)
    } finally {
      if (saved === undefined) delete process.env.GROQ_API_KEY
      else process.env.GROQ_API_KEY = saved
    }
  })

  test('kill-switch mati → Groq TIDAK dipanggil, kegagalan lokal dikembalikan', async () => {
    spawnFfmpegOkWhisperFails('exit')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        groqApiKey: 'test-key',
        groqFallbackEnabled: false,
        fetchFn,
      }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 0)
  })

  test('Groq gagal (HTTP 500) → kegagalan LOKAL yang dikembalikan, bukan error Groq', async () => {
    spawnFfmpegOkWhisperFails('exit')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqErrorResponse(500))
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { groqApiKey: 'test-key', fetchFn }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 1)
  })

  test('Groq gagal (network throw) → kegagalan LOKAL yang dikembalikan', async () => {
    spawnFfmpegOkWhisperFails('exit')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => {
      throw new Error('fetch failed')
    })
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { groqApiKey: 'test-key', fetchFn }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 1)
  })

  test('Groq menggantung → timeout sendiri menyelamatkan, kegagalan lokal dikembalikan', async () => {
    spawnFfmpegOkWhisperFails('exit')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) => {
      // Tiru pola voice-service.test.ts: tolak saat signal di-abort.
      return new Promise<Response>((_resolve, reject) => {
        call.init.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'))
        })
      })
    })
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        groqApiKey: 'test-key',
        groqTimeoutMs: 50,
        fetchFn,
      }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 1)
    assert.equal(STT_GROQ_TIMEOUT_MS, 15_000)
  })

  test('ffmpeg gagal → TIDAK fallback (hanya kegagalan whisper yang memicu Groq)', async () => {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      setTimeout(() => child.emit('close', command === 'ffmpeg' ? 1 : 0), 0)
      return child as never
    })
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { groqApiKey: 'test-key', fetchFn }),
      (err: unknown) => err instanceof Error && /ffmpeg exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 0)
  })
})

describe('R2: transkrip mencurigakan → fallback Groq, normalisasi kelona → Chlona', () => {
  interface CapturedGroqCall {
    url: string
    init: RequestInit
  }

  function groqOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  function makeFetchMock(
    calls: CapturedGroqCall[],
    behavior: (call: CapturedGroqCall) => Promise<Response>,
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedGroqCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      return behavior(call)
    }) as typeof fetch
  }

  /**
   * ffmpeg sukses, whisper sukses dengan stdout `stdoutText`. Bila `tokens`
   * diisi, mock menulis file JSON `--output-json-full` di path `-of` (bentuk
   * yang sama dengan whisper.cpp 1.9.5-dev); bila tidak diisi, file JSON
   * tidak ada — kode harus tetap jalan (kriteria confidence dilewati).
   */
  function spawnLocalOk(stdoutText: string, tokens?: { text: string; p: number }[]): void {
    spawnMock.mockImplementation((command: string, args: string[]) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        const ofIdx = args.indexOf('-of')
        if (ofIdx >= 0 && tokens !== undefined) {
          writeFileSync(
            `${args[ofIdx + 1]}.json`,
            JSON.stringify({
              transcription: [
                {
                  text: stdoutText,
                  tokens: tokens.map((t) => ({
                    ...t,
                    id: 1,
                    timestamps: { from: '00:00:00,000', to: '00:00:01,000' },
                    offsets: { from: 0, to: 1000 },
                    t_dtw: -1,
                  })),
                },
              ],
            }),
          )
        }
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  test('ambang tercatat: durasi min 10 dtk, 0,3 kata/detik, mean_p 0,70', () => {
    assert.equal(STT_SUSPICIOUS_MIN_DURATION_SECONDS, 10)
    assert.equal(STT_SUSPICIOUS_MIN_WORDS_PER_SECOND, 0.3)
    assert.equal(STT_SUSPICIOUS_MIN_MEAN_TOKEN_PROBABILITY, 0.7)
  })

  test('isSuspiciousTranscript: hening bukan mencurigakan; (a) kata/durasi; (b) mean_p', () => {
    assert.equal(isSuspiciousTranscript(''), false)
    assert.equal(isSuspiciousTranscript('   \n'), false)
    // (a) 2 kata / 30 dtk = 0,067 < 0,3 → mencurigakan.
    assert.equal(isSuspiciousTranscript('satu dua', 30), true)
    // Batas: 3 kata / 10 dtk = 0,3 → TIDAK (< 0,3 yang memicu).
    assert.equal(isSuspiciousTranscript('satu dua tiga', 10), false)
    // 17 kata / 60 dtk = 0,283 → mencurigakan; 18 kata / 60 dtk = 0,3 → tidak.
    assert.equal(isSuspiciousTranscript(Array(17).fill('kata').join(' '), 60), true)
    assert.equal(isSuspiciousTranscript(Array(18).fill('kata').join(' '), 60), false)
    // Durasi < 10 dtk atau tidak diketahui → kriteria (a) tidak jalan.
    assert.equal(isSuspiciousTranscript('satu dua', 5), false)
    assert.equal(isSuspiciousTranscript('satu dua'), false)
    // (b) mean_p di bawah 0,70 → mencurigakan; tepat 0,70 tidak.
    assert.equal(isSuspiciousTranscript('halo dunia apa kabar', undefined, 0.69), true)
    assert.equal(isSuspiciousTranscript('halo dunia apa kabar', undefined, 0.7), false)
    // 0,768 = nilai sampel lab s07 (WER 55,6%): garbled sedang TIDAK
    // tertangkap ambang ini — keterbatasan yang didokumentasikan.
    assert.equal(isSuspiciousTranscript('halo dunia apa kabar', undefined, 0.768), false)
    assert.equal(isSuspiciousTranscript('halo dunia apa kabar', undefined, null), false)
  })

  test('meanTokenProbabilityFromWhisperJson: rata-rata p, token spesial dikeluarkan', () => {
    assert.equal(
      meanTokenProbabilityFromWhisperJson({
        transcription: [
          { text: ' halo', tokens: [{ text: ' halo', p: 0.5 }, { text: '[_EOT_]', p: 0.99 }] },
          { text: ' dunia', tokens: [{ text: ' dunia', p: 0.9 }] },
        ],
      }),
      0.7,
    )
    assert.equal(meanTokenProbabilityFromWhisperJson({}), null)
    assert.equal(meanTokenProbabilityFromWhisperJson({ transcription: [] }), null)
    assert.equal(meanTokenProbabilityFromWhisperJson({ transcription: [{ tokens: [] }] }), null)
    // p bukan angka dilewati; bila tidak ada p valid → null.
    assert.equal(
      meanTokenProbabilityFromWhisperJson({ transcription: [{ tokens: [{ text: 'x', p: 'tinggi' }] }] }),
      null,
    )
  })

  test('normalizeChlonaName: kelona/clona/kolona/chelona/celona → Chlona; batas kata dijaga', () => {
    assert.equal(normalizeChlonaName('halo kelona, apa kabar'), 'halo Chlona, apa kabar')
    assert.equal(normalizeChlonaName('KELONA dan Clona dan kolona'), 'Chlona dan Chlona dan Chlona')
    assert.equal(normalizeChlonaName('halo chelona dan celona'), 'halo Chlona dan Chlona')
    assert.equal(normalizeChlonaName('kelona'), 'Chlona')
    assert.equal(normalizeChlonaName('kelonanya tetap'), 'kelonanya tetap')
    assert.equal(normalizeChlonaName('bukan kelonaan'), 'bukan kelonaan')
    assert.equal(normalizeChlonaName('chelonanya dan celonanya tetap'), 'chelonanya dan celonanya tetap')
    assert.equal(normalizeChlonaName('halo dunia'), 'halo dunia')
  })

  test('(a) 2 kata untuk VN 30 dtk → Groq dipanggil, transkripnya dipakai; whisper pakai -ojf -of', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('hasil groq yang jelas sekali'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'hasil groq yang jelas sekali')
    assert.equal(calls.length, 1)
    const whisperArgs = spawnMock.mock.calls[1][1] as string[]
    assert.ok(whisperArgs.includes('--output-json-full'))
    assert.ok(whisperArgs.includes('-of'))
  })

  test('(a) TIDAK memicu: 2 kata tapi VN 5 dtk, atau durasi tidak diketahui', async () => {
    for (const durationSeconds of [5, undefined]) {
      spawnMock.mockReset()
      spawnLocalOk('satu dua')
      const calls: CapturedGroqCall[] = []
      const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'satu dua')
      assert.equal(calls.length, 0)
    }
  })

  test('(b) mean_p token rendah (0,50) → Groq dipanggil; mean_p tinggi (0,90) → tidak', async () => {
    spawnLocalOk('halo dunia apa kabar hari ini', [
      { text: ' halo', p: 0.4 },
      { text: ' dunia', p: 0.6 },
    ])
    const callsLow: CapturedGroqCall[] = []
    const transcriptLow = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn: makeFetchMock(callsLow, async () => groqOkResponse('groq lebih yakin')),
    })
    assert.equal(transcriptLow, 'groq lebih yakin')
    assert.equal(callsLow.length, 1)

    spawnMock.mockReset()
    spawnLocalOk('halo dunia apa kabar hari ini', [
      { text: ' halo', p: 0.9 },
      { text: ' dunia', p: 0.9 },
    ])
    const callsHigh: CapturedGroqCall[] = []
    const transcriptHigh = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn: makeFetchMock(callsHigh, async () => groqOkResponse('tidak boleh dipakai')),
    })
    assert.equal(transcriptHigh, 'halo dunia apa kabar hari ini')
    assert.equal(callsHigh.length, 0)
  })

  test('file JSON tidak ada (mock lama) → kriteria confidence dilewati, transkrip bagus tidak fallback', async () => {
    spawnLocalOk('halo dunia apa kabar hari ini, semuanya baik baik saja')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia apa kabar hari ini, semuanya baik baik saja')
    assert.equal(calls.length, 0)
  })

  test('normalisasi lokal: "halo kelona selamat pagi" → "halo Chlona selamat pagi", Groq tidak dipanggil', async () => {
    spawnLocalOk('halo kelona selamat pagi apa kabar hari ini semuanya')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 5,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo Chlona selamat pagi apa kabar hari ini semuanya')
    assert.equal(calls.length, 0)
  })

  test('normalisasi Groq: transkrip Groq "hai kelona" → "hai Chlona"', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('hai kelona dari groq'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'hai Chlona dari groq')
    assert.equal(calls.length, 1)
  })

  test('Groq kosong untuk transkrip mencurigakan → transkrip LOKAL dipertahankan', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('   '))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'satu dua')
    assert.equal(calls.length, 1)
  })

  test('Groq gagal untuk transkrip mencurigakan → transkrip LOKAL dipertahankan, tidak throw', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => {
      throw new Error('fetch failed')
    })
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'satu dua')
    assert.equal(calls.length, 1)
  })

  test('transkrip mencurigakan + kill-switch mati → Groq TIDAK dipanggil, lokal dipertahankan', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      groqFallbackEnabled: false,
      fetchFn,
    })
    assert.equal(transcript, 'satu dua')
    assert.equal(calls.length, 0)
  })

  test('transkrip mencurigakan + key tidak ada → Groq TIDAK dipanggil, lokal dipertahankan', async () => {
    const saved = process.env.GROQ_API_KEY
    try {
      delete process.env.GROQ_API_KEY
      spawnLocalOk('satu dua')
      const calls: CapturedGroqCall[] = []
      const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 30,
        fetchFn,
      })
      assert.equal(transcript, 'satu dua')
      assert.equal(calls.length, 0)
    } finally {
      if (saved === undefined) delete process.env.GROQ_API_KEY
      else process.env.GROQ_API_KEY = saved
    }
  })

  test('hening valid + durasi 30 dtk → TIDAK fallback (keputusan PR #52 dipertahankan)', async () => {
    spawnLocalOk('  \n')
    const calls: CapturedGroqCall[] = []
    const fetchFn = makeFetchMock(calls, async () => groqOkResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, '')
    assert.equal(calls.length, 0)
  })
})

describe('Colab STT primary (transcribeAudioBuffer, fetch di-injeksi — tanpa Colab live)', () => {
  const COLAB_URL = 'https://abc123.ngrok-free.app'

  interface CapturedCall {
    url: string
    init: RequestInit
  }

  function colabOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  function colabErrorResponse(status: number): Response {
    return {
      ok: false,
      status,
      json: async () => ({ error: { message: 'boom' } }),
    } as Response
  }

  function groqOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  /** Mock fetch yang merutekan berdasarkan URL: Colab vs Groq. */
  function makeRoutingFetchMock(
    calls: CapturedCall[],
    colabBehavior: (call: CapturedCall) => Promise<Response>,
    groqBehavior: (call: CapturedCall) => Promise<Response>,
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      if (call.url.startsWith(COLAB_URL)) return colabBehavior(call)
      return groqBehavior(call)
    }) as typeof fetch
  }

  function spawnLocalOk(stdoutText: string): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  function assertColabRequestShape(calls: CapturedCall[]): void {
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${COLAB_URL}/transcribe`)
    assert.equal(calls[0].init.method, 'POST')
    // Notebook tanpa auth — tidak ada header Authorization.
    assert.equal(calls[0].init.headers, undefined)
    assert.ok(calls[0].init.signal instanceof AbortSignal)
    const body = calls[0].init.body as FormData
    const file = body.get('file')
    assert.ok(file instanceof Blob)
    assert.equal((file as File).name, 'audio.ogg')
  }

  test('colabSttUrl / isColabSttEnabled: unset → undefined/true; "false" → false; trailing slash dibuang', () => {
    const savedUrl = process.env.COLAB_STT_URL
    const savedEnabled = process.env.COLAB_STT_ENABLED
    try {
      delete process.env.COLAB_STT_URL
      delete process.env.COLAB_STT_ENABLED
      assert.equal(colabSttUrl(), undefined)
      assert.equal(isColabSttEnabled(), true)
      process.env.COLAB_STT_URL = 'https://abc123.ngrok-free.app///'
      assert.equal(colabSttUrl(), 'https://abc123.ngrok-free.app')
      process.env.COLAB_STT_ENABLED = 'false'
      assert.equal(isColabSttEnabled(), false)
      process.env.COLAB_STT_ENABLED = 'true'
      assert.equal(isColabSttEnabled(), true)
      assert.equal(STT_COLAB_TIMEOUT_MS, 60_000)
    } finally {
      if (savedUrl === undefined) delete process.env.COLAB_STT_URL
      else process.env.COLAB_STT_URL = savedUrl
      if (savedEnabled === undefined) delete process.env.COLAB_STT_ENABLED
      else process.env.COLAB_STT_ENABLED = savedEnabled
    }
  })

  test('Colab sukses → transkrip dipakai, whisper lokal TIDAK dipanggil (spawn 0×)', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse(' halo dari colab \n'),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dari colab')
    assert.equal(spawnMock.mock.calls.length, 0)
    assertColabRequestShape(calls)
    // Audio yang dikirim ke Colab adalah buffer asli (OGG/Opus member).
    const sentFile = (calls[0].init.body as FormData).get('file') as File
    assert.deepEqual(Buffer.from(await sentFile.arrayBuffer()), Buffer.from('fake-opus-bytes'))
  })

  test('Colab sukses + "halo kelona" → ternormalisasi jadi "halo Chlona", lokal tidak dipanggil', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('halo kelona selamat pagi apa kabar'),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      durationSeconds: 5,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo Chlona selamat pagi apa kabar')
    assert.equal(spawnMock.mock.calls.length, 0)
    assert.equal(calls.length, 1)
  })

  test('Colab gagal (HTTP 500) → whisper lokal dipanggil, transkripnya dipakai', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabErrorResponse(500),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(spawnMock.mock.calls.length, 2)
    assert.equal(calls.filter((c) => c.url.startsWith(COLAB_URL)).length, 1)
    assert.equal(calls.filter((c) => c.url === STT_GROQ_API_URL).length, 0)
  })

  test('Colab gagal (network throw) → whisper lokal dipanggil', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => {
        throw new Error('fetch failed')
      },
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(spawnMock.mock.calls.length, 2)
  })

  test('Colab menggantung → timeout sendiri menyelamatkan, whisper lokal dipanggil', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async (call) => {
        return new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'))
          })
        })
      },
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      colabTimeoutMs: 50,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(spawnMock.mock.calls.length, 2)
  })

  test('Colab respons tak valid (tanpa field text) → whisper lokal dipanggil', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }) as Response,
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(spawnMock.mock.calls.length, 2)
  })

  test('URL tidak di-set → Colab TIDAK dicoba (fetch 0×), jalur lokal dipakai', async () => {
    const saved = process.env.COLAB_STT_URL
    try {
      delete process.env.COLAB_STT_URL
      spawnLocalOk('halo dunia dari lokal')
      const calls: CapturedCall[] = []
      const fetchFn = makeRoutingFetchMock(
        calls,
        async () => colabOkResponse('tidak boleh dipakai'),
        async () => groqOkResponse('tidak boleh dipakai'),
      )
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'halo dunia dari lokal')
      assert.equal(calls.length, 0)
      assert.equal(spawnMock.mock.calls.length, 2)
    } finally {
      if (saved === undefined) delete process.env.COLAB_STT_URL
      else process.env.COLAB_STT_URL = saved
    }
  })

  test('kill-switch mati → Colab TIDAK dicoba, jalur lokal dipakai', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('tidak boleh dipakai'),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      colabEnabled: false,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(calls.length, 0)
    assert.equal(spawnMock.mock.calls.length, 2)
  })

  test('transkrip Colab mencurigakan (2 kata / 30 dtk) → Groq dipanggil, transkripnya dipakai', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('satu dua'),
      async () => groqOkResponse('hasil groq yang jelas sekali'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'hasil groq yang jelas sekali')
    assert.equal(calls.filter((c) => c.url.startsWith(COLAB_URL)).length, 1)
    assert.equal(calls.filter((c) => c.url === STT_GROQ_API_URL).length, 1)
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('transkrip Colab mencurigakan + Groq gagal → transkrip Colab dipertahankan, lokal tidak dipanggil', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('satu dua'),
      async () => {
        throw new Error('fetch failed')
      },
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'satu dua')
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('Colab hening (teks kosong) → kosong dikembalikan, lokal + Groq TIDAK dipanggil', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('   '),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      durationSeconds: 30,
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, '')
    assert.equal(calls.length, 1)
    assert.equal(spawnMock.mock.calls.length, 0)
  })
})

describe('Groq primary (transcribeAudioBuffer, fetch di-injeksi — tanpa Groq live)', () => {
  const COLAB_URL = 'https://abc123.ngrok-free.app'

  interface CapturedCall {
    url: string
    init: RequestInit
  }

  function okResponse(text: string): Response {
    return { ok: true, status: 200, json: async () => ({ text }) } as Response
  }

  function errorResponse(status: number): Response {
    return { ok: false, status, json: async () => ({ error: { message: 'boom' } }) } as Response
  }

  function makeFetchMock(
    calls: CapturedCall[],
    behavior: (call: CapturedCall) => Promise<Response>,
    events?: string[],
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      events?.push(`fetch:${call.url === STT_GROQ_API_URL ? 'groq' : 'colab'}`)
      return behavior(call)
    }) as typeof fetch
  }

  function spawnLocalOk(stdoutText: string, events?: string[]): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      events?.push(`spawn:${command}`)
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  function spawnLocalFail(events?: string[]): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      events?.push(`spawn:${command}`)
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('whisper: boom'))
          child.emit('close', 1)
        }, 0)
      }
      return child as never
    })
  }

  test('isGroqSttPrimaryEnabled: unset/1/true → true; 0/false/off/no → false', () => {
    assert.equal(isGroqSttPrimaryEnabled({}), true)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: '1' }), true)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: 'true' }), true)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: '0' }), false)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: 'false' }), false)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: ' OFF ' }), false)
    assert.equal(isGroqSttPrimaryEnabled({ STT_GROQ_PRIMARY: 'no' }), false)
  })

  test('key ada → Groq dicoba dulu, lokal TIDAK dipanggil, celona ternormalisasi', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => okResponse(' halo celona dari groq \n'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'halo Chlona dari groq')
    assert.equal(spawnMock.mock.calls.length, 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, STT_GROQ_API_URL)
    const body = calls[0].init.body as FormData
    assert.equal(body.get('model'), 'whisper-large-v3-turbo')
    assert.equal(body.get('language'), 'id')
  })

  test('env STT_GROQ_PRIMARY unset (default) + key → Groq primary jalan', async () => {
    delete process.env.STT_GROQ_PRIMARY
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => okResponse('hasil primary default'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      fetchFn,
    })
    assert.equal(transcript, 'hasil primary default')
    assert.equal(calls.length, 1)
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('Groq hening (teks kosong) → kosong dikembalikan, lokal TIDAK dipanggil', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => okResponse('   '))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, '')
    assert.equal(calls.length, 1)
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('Groq 429 kuota → fallback lokal base-id, fetch tepat sekali, urutan Groq→lokal', async () => {
    const events: string[] = []
    spawnLocalOk('halo chelona dari lokal base id', events)
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => errorResponse(429), events)
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'halo Chlona dari lokal base id')
    assert.equal(calls.length, 1)
    assert.deepEqual(events, ['fetch:groq', 'spawn:ffmpeg', 'spawn:whisper-cli'])
    const whisperArgs = spawnMock.mock.calls[1][1] as string[]
    assert.equal(whisperArgs[1], '/opt/tools/whisper.cpp/models/ggml-base-id-q8_0.bin')
  })

  test('Groq timeout → fallback lokal, fetch tepat sekali', async () => {
    spawnLocalOk('hasil lokal setelah groq timeout')
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) => {
      return new Promise<Response>((_resolve, reject) => {
        call.init.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'))
        })
      })
    })
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      groqTimeoutMs: 50,
      fetchFn,
    })
    assert.equal(transcript, 'hasil lokal setelah groq timeout')
    assert.equal(calls.length, 1)
    assert.equal(STT_GROQ_TIMEOUT_MS, 15_000)
  })

  test('Groq gagal + transkrip lokal mencurigakan → Groq TIDAK dicoba kedua kali', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => errorResponse(500))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'satu dua')
    assert.equal(calls.length, 1)
  })

  test('Groq gagal + lokal gagal → kegagalan lokal final, fetch tepat sekali', async () => {
    spawnLocalFail()
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => errorResponse(429))
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        groqApiKey: 'test-key',
        groqPrimaryEnabled: true,
        fetchFn,
      }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 1)
  })

  test('key tidak ada → primary dilewati, jalur lokal dipakai, fetch 0×', async () => {
    const saved = process.env.GROQ_API_KEY
    try {
      delete process.env.GROQ_API_KEY
      spawnLocalOk('halo dunia dari lokal')
      const calls: CapturedCall[] = []
      const fetchFn = makeFetchMock(calls, async () => okResponse('tidak boleh dipakai'))
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        groqPrimaryEnabled: true,
        fetchFn,
      })
      assert.equal(transcript, 'halo dunia dari lokal')
      assert.equal(calls.length, 0)
      assert.equal(spawnMock.mock.calls.length, 2)
    } finally {
      if (saved === undefined) delete process.env.GROQ_API_KEY
      else process.env.GROQ_API_KEY = saved
    }
  })

  test('STT_GROQ_PRIMARY mati (opsi false) → lokal dulu; lokal gagal → Groq fallback lama', async () => {
    spawnLocalFail()
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => okResponse('groq fallback lama'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      groqPrimaryEnabled: false,
      fetchFn,
    })
    assert.equal(transcript, 'groq fallback lama')
    assert.equal(spawnMock.mock.calls.length, 2)
    assert.equal(calls.length, 1)
  })

  test('kill-switch master mati → Groq primary TIDAK dipanggil, lokal dipakai', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => okResponse('tidak boleh dipakai'))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      groqFallbackEnabled: false,
      fetchFn,
    })
    assert.equal(transcript, 'halo dunia dari lokal')
    assert.equal(calls.length, 0)
  })

  test('Groq primary mendahului Colab; Groq gagal → lokal, Colab tidak dicoba', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) =>
      call.url === STT_GROQ_API_URL ? okResponse('groq menang') : okResponse('colab tidak boleh'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'groq menang')
    assert.deepEqual(calls.map((c) => c.url), [STT_GROQ_API_URL])

    spawnMock.mockReset()
    spawnLocalOk('lokal sesudah groq gagal')
    const calls2: CapturedCall[] = []
    const fetchFn2 = makeFetchMock(calls2, async (call) =>
      call.url === STT_GROQ_API_URL ? errorResponse(429) : okResponse('colab tidak boleh'),
    )
    const transcript2 = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      groqApiKey: 'test-key',
      groqPrimaryEnabled: true,
      fetchFn: fetchFn2,
    })
    assert.equal(transcript2, 'lokal sesudah groq gagal')
    assert.deepEqual(calls2.map((c) => c.url), [STT_GROQ_API_URL])
  })

  test('observabilitas primary: sukses satu baris groq reason=primary; gagal groq+lokal', async () => {
    const infos: string[] = []
    const warns: string[] = []
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infos.push(args.map((a) => String(a)).join(' '))
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warns.push(args.map((a) => String(a)).join(' '))
    })
    try {
      const calls: CapturedCall[] = []
      const fetchFn = makeFetchMock(calls, async () => okResponse('transkrip primary rahasia'))
      await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 5,
        groqApiKey: 'test-key',
        groqPrimaryEnabled: true,
        fetchFn,
      })
      let lines = [...infos, ...warns].filter((l) => l.includes('[stt] attempt'))
      assert.equal(lines.length, 1)
      assert.match(lines[0], /engine=groq outcome=success/)
      assert.match(lines[0], /reason=primary/)
      assert.equal(lines[0].includes('transkrip primary rahasia'), false)

      infos.length = 0
      warns.length = 0
      spawnLocalOk('hasil lokal')
      const calls2: CapturedCall[] = []
      const fetchFn2 = makeFetchMock(calls2, async () => errorResponse(429))
      await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 5,
        groqApiKey: 'test-key',
        groqPrimaryEnabled: true,
        fetchFn: fetchFn2,
      })
      lines = [...infos, ...warns].filter((l) => l.includes('[stt] attempt'))
      assert.equal(lines.length, 2)
      assert.match(lines.find((l) => l.includes('engine=groq')) ?? '', /outcome=failed/)
      assert.match(lines.find((l) => l.includes('engine=groq')) ?? '', /reason=primary/)
      assert.match(lines.find((l) => l.includes('engine=groq')) ?? '', /HTTP 429/)
      assert.match(lines.find((l) => l.includes('engine=local')) ?? '', /outcome=success/)
    } finally {
      infoSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})

describe('Observabilitas STT (satu baris log per upaya engine, tanpa isi transkrip)', () => {
  const COLAB_URL = 'https://abc123.ngrok-free.app'

  interface CapturedCall {
    url: string
    init: RequestInit
  }

  function colabOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  function colabErrorResponse(status: number): Response {
    return {
      ok: false,
      status,
      json: async () => ({ error: { message: 'boom' } }),
    } as Response
  }

  function groqOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({ text }),
    } as Response
  }

  /** Mock fetch yang merutekan berdasarkan URL: Colab vs Groq. */
  function makeRoutingFetchMock(
    calls: CapturedCall[],
    colabBehavior: (call: CapturedCall) => Promise<Response>,
    groqBehavior: (call: CapturedCall) => Promise<Response>,
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      if (call.url.startsWith(COLAB_URL)) return colabBehavior(call)
      return groqBehavior(call)
    }) as typeof fetch
  }

  function spawnLocalOk(stdoutText: string): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  function spawnLocalFail(): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('whisper: boom'))
          child.emit('close', 1)
        }, 0)
      }
      return child as never
    })
  }

  function spawnFfmpegFail(): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      if (command === 'ffmpeg') {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('ffmpeg: cannot decode'))
          child.emit('close', 1)
        }, 0)
      } else {
        setTimeout(() => child.emit('close', 0), 0)
      }
      return child as never
    })
  }

  /** Tangkap console.info/console.warn selama satu pemanggilan. */
  function captureConsole() {
    const infos: string[] = []
    const warns: string[] = []
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infos.push(args.map((a) => String(a)).join(' '))
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warns.push(args.map((a) => String(a)).join(' '))
    })
    return {
      infos,
      warns,
      restore() {
        infoSpy.mockRestore()
        warnSpy.mockRestore()
      },
    }
  }

  function attemptLines(captured: { infos: string[]; warns: string[] }): string[] {
    return [...captured.infos, ...captured.warns].filter((line) => line.includes('[stt] attempt'))
  }

  function lineFor(lines: string[], engine: 'colab' | 'local' | 'groq'): string | undefined {
    return lines.find((line) => line.includes(`engine=${engine} `))
  }

  test('Colab sukses → satu baris log engine=colab outcome=success + chars/words, tanpa isi transkrip', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('halo dari colab'),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        durationSeconds: 5,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'halo dari colab')
      const lines = attemptLines(captured)
      assert.equal(lines.length, 1)
      assert.match(lines[0], /engine=colab outcome=success/)
      assert.match(lines[0], /durationSec=5/)
      assert.match(lines[0], /chars=15/)
      assert.match(lines[0], /words=3/)
      assert.match(lines[0], /latencyMs=\d+/)
      assert.equal(lines[0].includes('halo dari colab'), false)
    } finally {
      captured.restore()
    }
  })

  test('Colab gagal (HTTP 500) → log colab failed + local success, transkrip lokal dipakai', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabErrorResponse(500),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    spawnLocalOk('halo dunia dari lokal')
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        durationSeconds: 10,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'halo dunia dari lokal')
      const lines = attemptLines(captured)
      const colabLine = lineFor(lines, 'colab')
      const localLine = lineFor(lines, 'local')
      assert.ok(colabLine, 'expected colab attempt line')
      assert.ok(localLine, 'expected local attempt line')
      assert.match(colabLine, /outcome=failed/)
      assert.match(colabLine, /error=.*HTTP 500/)
      assert.match(localLine, /outcome=success/)
      assert.match(localLine, /chars=21/)
      assert.match(localLine, /words=4/)
      assert.equal(captured.warns.some((w) => w.includes('[stt] attempt') && w.includes('engine=colab')), true)
      assert.equal(lines.some((l) => l.includes('halo dunia dari lokal')), false)
    } finally {
      captured.restore()
    }
  })

  test('Colab hening → log colab empty, lokal + Groq TIDAK dicoba', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabOkResponse('   '),
      async () => groqOkResponse('tidak boleh dipakai'),
    )
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        durationSeconds: 30,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, '')
      const lines = attemptLines(captured)
      assert.equal(lines.length, 1)
      assert.match(lines[0], /engine=colab outcome=empty/)
      assert.equal(spawnMock.mock.calls.length, 0)
    } finally {
      captured.restore()
    }
  })

  test('URL tidak di-set → log colab skipped reason=no-url + local success', async () => {
    const savedUrl = process.env.COLAB_STT_URL
    const savedEnabled = process.env.COLAB_STT_ENABLED
    spawnLocalOk('halo dunia dari lokal')
    const captured = captureConsole()
    try {
      delete process.env.COLAB_STT_URL
      delete process.env.COLAB_STT_ENABLED
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 10,
        groqApiKey: 'test-key',
      })
      assert.equal(transcript, 'halo dunia dari lokal')
      const lines = attemptLines(captured)
      const colabLine = lineFor(lines, 'colab')
      const localLine = lineFor(lines, 'local')
      assert.ok(colabLine, 'expected colab attempt line')
      assert.ok(localLine, 'expected local attempt line')
      assert.match(colabLine, /outcome=skipped/)
      assert.match(colabLine, /reason=no-url/)
      assert.match(localLine, /outcome=success/)
    } finally {
      captured.restore()
      if (savedUrl === undefined) delete process.env.COLAB_STT_URL
      else process.env.COLAB_STT_URL = savedUrl
      if (savedEnabled === undefined) delete process.env.COLAB_STT_ENABLED
      else process.env.COLAB_STT_ENABLED = savedEnabled
    }
  })

  test('kill-switch Colab mati → log colab skipped reason=disabled + local success', async () => {
    spawnLocalOk('halo dunia dari lokal')
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        colabEnabled: false,
        durationSeconds: 10,
        groqApiKey: 'test-key',
      })
      assert.equal(transcript, 'halo dunia dari lokal')
      const lines = attemptLines(captured)
      assert.match(lineFor(lines, 'colab') ?? '', /outcome=skipped/)
      assert.match(lineFor(lines, 'colab') ?? '', /reason=disabled/)
      assert.match(lineFor(lines, 'local') ?? '', /outcome=success/)
    } finally {
      captured.restore()
    }
  })

  test('lokal gagal → Groq sukses: log local failed + groq success reason=local-failure, satu baris per upaya', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabErrorResponse(500),
      async () => groqOkResponse('transkrip dari groq'),
    )
    spawnLocalFail()
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        durationSeconds: 10,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'transkrip dari groq')
      const lines = attemptLines(captured)
      const localLine = lineFor(lines, 'local')
      const groqLine = lineFor(lines, 'groq')
      assert.ok(localLine, 'expected local attempt line')
      assert.ok(groqLine, 'expected groq attempt line')
      assert.match(localLine, /outcome=failed/)
      assert.match(localLine, /whisper-cli exited with code 1/)
      assert.equal(localLine.includes('\n'), false)
      assert.match(groqLine, /outcome=success/)
      assert.match(groqLine, /reason=local-failure/)
      assert.match(groqLine, /chars=19/)
      assert.match(groqLine, /words=3/)
      assert.equal(lines.some((l) => l.includes('transkrip dari groq')), false)
    } finally {
      captured.restore()
    }
  })

  test('lokal gagal + key tidak ada → log local failed + groq skipped reason=no-key, kegagalan lokal dikembalikan', async () => {
    spawnLocalFail()
    const captured = captureConsole()
    try {
      await assert.rejects(
        transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { durationSeconds: 10 }),
        (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
      )
      const lines = attemptLines(captured)
      assert.match(lineFor(lines, 'local') ?? '', /outcome=failed/)
      assert.match(lineFor(lines, 'groq') ?? '', /outcome=skipped/)
      assert.match(lineFor(lines, 'groq') ?? '', /reason=no-key/)
    } finally {
      captured.restore()
    }
  })

  test('transkrip mencurigakan → Groq dipanggil: log local success suspicious=true + groq success reason=suspicious-local', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeRoutingFetchMock(
      calls,
      async () => colabErrorResponse(500),
      async () => groqOkResponse('transkrip groq yang bagus'),
    )
    spawnLocalOk('dua kata')
    const captured = captureConsole()
    try {
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        colabUrl: COLAB_URL,
        durationSeconds: 30,
        groqApiKey: 'test-key',
        fetchFn,
      })
      assert.equal(transcript, 'transkrip groq yang bagus')
      const lines = attemptLines(captured)
      const localLine = lineFor(lines, 'local')
      const groqLine = lineFor(lines, 'groq')
      assert.ok(localLine, 'expected local attempt line')
      assert.ok(groqLine, 'expected groq attempt line')
      assert.match(localLine, /outcome=success/)
      assert.match(localLine, /suspicious=true/)
      assert.match(groqLine, /outcome=success/)
      assert.match(groqLine, /reason=suspicious-local/)
    } finally {
      captured.restore()
    }
  })

  test('ffmpeg gagal → log local failed (tanpa Groq), error menyebut ffmpeg', async () => {
    spawnFfmpegFail()
    const captured = captureConsole()
    try {
      await assert.rejects(
        transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), { durationSeconds: 10 }),
        (err: unknown) => err instanceof Error && /ffmpeg exited with code 1/.test(err.message),
      )
      const lines = attemptLines(captured)
      assert.match(lineFor(lines, 'local') ?? '', /outcome=failed/)
      assert.match(lineFor(lines, 'local') ?? '', /ffmpeg exited with code 1/)
      assert.equal(lineFor(lines, 'groq'), undefined)
    } finally {
      captured.restore()
    }
  })
})

describe('Gemini primary (transcribeAudioBuffer, fetch di-injeksi — tanpa Gemini live)', () => {
  const COLAB_URL = 'https://abc123.ngrok-free.app'

  interface CapturedCall {
    url: string
    init: RequestInit
  }

  function geminiOkResponse(text: string): Response {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: 'completed',
        steps: [{ content: [{ text }] }],
        usage: { total_tokens: 362 },
      }),
    } as Response
  }

  function groqOkResponse(text: string): Response {
    return { ok: true, status: 200, json: async () => ({ text }) } as Response
  }

  function errorResponse(status: number): Response {
    return { ok: false, status, json: async () => ({ error: { message: 'boom' } }) } as Response
  }

  function makeFetchMock(
    calls: CapturedCall[],
    behavior: (call: CapturedCall) => Promise<Response>,
    events?: string[],
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const call: CapturedCall = { url: String(url), init: init ?? {} }
      calls.push(call)
      const engine =
        call.url === STT_GEMINI_API_URL ? 'gemini' : call.url === STT_GROQ_API_URL ? 'groq' : 'colab'
      events?.push(`fetch:${engine}`)
      return behavior(call)
    }) as typeof fetch
  }

  function spawnLocalOk(stdoutText: string, events?: string[]): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      events?.push(`spawn:${command}`)
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(stdoutText))
          child.emit('close', 0)
        }, 0)
      }
      return child as never
    })
  }

  function spawnLocalFail(events?: string[]): void {
    spawnMock.mockImplementation((command: string) => {
      const child = makeFakeChild()
      events?.push(`spawn:${command}`)
      if (command === 'ffmpeg') {
        setTimeout(() => child.emit('close', 0), 0)
      } else {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('whisper: boom'))
          child.emit('close', 1)
        }, 0)
      }
      return child as never
    })
  }

  test('isGeminiSttPrimaryEnabled: unset/1/true → true; 0/false/off/no → false', () => {
    assert.equal(isGeminiSttPrimaryEnabled({}), true)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: '1' }), true)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: 'true' }), true)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: '0' }), false)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: 'false' }), false)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: ' OFF ' }), false)
    assert.equal(isGeminiSttPrimaryEnabled({ STT_GEMINI_PRIMARY: 'no' }), false)
  })

  test('geminiTranscriptFromResponse: steps, output_text, sampah → null', () => {
    assert.equal(
      geminiTranscriptFromResponse({ steps: [{ content: [{ text: ' halo ' }] }] }),
      'halo',
    )
    assert.equal(
      geminiTranscriptFromResponse({
        steps: [{ content: [{ text: 'halo ' }, { text: 'dunia' }] }, { content: [] }],
      }),
      'halo dunia',
    )
    assert.equal(geminiTranscriptFromResponse({ output_text: ' dari sdk ' }), 'dari sdk')
    assert.equal(geminiTranscriptFromResponse({ steps: [] }), null)
    assert.equal(geminiTranscriptFromResponse({ steps: [{ content: [{ type: 'audio' }] }] }), null)
    assert.equal(geminiTranscriptFromResponse(null), null)
    assert.equal(geminiTranscriptFromResponse('bukan objek'), null)
  })

  test('key ada → Gemini dicoba dulu, Groq/lokal TIDAK dipanggil, vocabulary + inline base64 terkirim', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () =>
      geminiOkResponse(' Halo Chlona, rapat Gaia Room besok jam 9 pagi. '),
    )
    const audio = Buffer.from('fake-opus-bytes')
    const transcript = await transcribeAudioBuffer(audio, {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'Halo Chlona, rapat Gaia Room besok jam 9 pagi.')
    assert.equal(spawnMock.mock.calls.length, 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, STT_GEMINI_API_URL)
    const headers = calls[0].init.headers as Record<string, string>
    assert.equal(headers['x-goog-api-key'], 'test-gemini-key')
    assert.equal(headers['Content-Type'], 'application/json')
    const body = JSON.parse(String(calls[0].init.body)) as {
      model: string
      input: Array<{ type: string; data: string; mime_type: string }>
      generation_config: {
        transcription_config: { language_codes: string[]; custom_vocabulary: string[] }
      }
    }
    assert.equal(body.model, STT_GEMINI_MODEL)
    assert.equal(body.model, 'gemini-transcribe-1')
    assert.equal(body.input.length, 1)
    assert.equal(body.input[0].type, 'audio')
    assert.equal(body.input[0].mime_type, 'audio/ogg')
    assert.equal(body.input[0].data, audio.toString('base64'))
    assert.deepEqual(body.generation_config.transcription_config.language_codes, ['id-ID'])
    assert.deepEqual(
      body.generation_config.transcription_config.custom_vocabulary,
      [...STT_GEMINI_CUSTOM_VOCABULARY],
    )
    for (const term of ['Chlona', 'Allyssea', 'Gaia Room', 'Astrevia', 'Sona', 'Werewolf']) {
      assert.ok(
        body.generation_config.transcription_config.custom_vocabulary.includes(term),
        `vocabulary harus memuat ${term}`,
      )
    }
  })

  test('Gemini hening (teks kosong) → kosong dikembalikan, Groq/lokal TIDAK dipanggil', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => geminiOkResponse('   '))
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, '')
    assert.equal(calls.length, 1)
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('Gemini 429 kuota → Groq dipakai, urutan Gemini→Groq, lokal tidak dipanggil', async () => {
    const events: string[] = []
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(
      calls,
      async (call) =>
        call.url === STT_GEMINI_API_URL ? errorResponse(429) : groqOkResponse('hasil groq fallback'),
      events,
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'hasil groq fallback')
    assert.deepEqual(events, ['fetch:gemini', 'fetch:groq'])
    assert.equal(spawnMock.mock.calls.length, 0)
  })

  test('Gemini timeout → Groq dipakai, fetch Gemini tepat sekali', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) => {
      if (call.url !== STT_GEMINI_API_URL) return groqOkResponse('groq sesudah gemini timeout')
      return new Promise<Response>((_resolve, reject) => {
        call.init.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'))
        })
      })
    })
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      geminiTimeoutMs: 50,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'groq sesudah gemini timeout')
    assert.equal(calls.filter((c) => c.url === STT_GEMINI_API_URL).length, 1)
    assert.equal(STT_GEMINI_TIMEOUT_MS, 20_000)
  })

  test('Gemini respons tanpa teks → Groq dipakai', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) =>
      call.url === STT_GEMINI_API_URL
        ? ({ ok: true, status: 200, json: async () => ({ status: 'completed', steps: [] }) } as Response)
        : groqOkResponse('groq menyelamatkan'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'groq menyelamatkan')
    assert.equal(calls.length, 2)
  })

  test('Gemini + Groq gagal → lokal base-id, tiap provider tepat sekali, urutan Gemini→Groq→lokal', async () => {
    const events: string[] = []
    spawnLocalOk('halo chelona dari lokal base id', events)
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => errorResponse(429), events)
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'halo Chlona dari lokal base id')
    assert.deepEqual(events, ['fetch:gemini', 'fetch:groq', 'spawn:ffmpeg', 'spawn:whisper-cli'])
    const whisperArgs = spawnMock.mock.calls[1][1] as string[]
    assert.equal(whisperArgs[1], '/opt/tools/whisper.cpp/models/ggml-base-id-q8_0.bin')
  })

  test('Gemini + Groq + lokal gagal → kegagalan lokal final, fetch tepat dua', async () => {
    spawnLocalFail()
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async () => errorResponse(500))
    await assert.rejects(
      transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        geminiApiKey: 'test-gemini-key',
        geminiPrimaryEnabled: true,
        groqApiKey: 'test-groq-key',
        groqPrimaryEnabled: true,
        fetchFn,
      }),
      (err: unknown) => err instanceof Error && /whisper-cli exited with code 1/.test(err.message),
    )
    assert.equal(calls.length, 2)
  })

  test('key Gemini tidak ada → perilaku PR #82: Groq primary jalan, Gemini tidak dicoba', async () => {
    const saved = process.env.GEMINI_API_KEY
    try {
      delete process.env.GEMINI_API_KEY
      const calls: CapturedCall[] = []
      const fetchFn = makeFetchMock(calls, async (call) =>
        call.url === STT_GROQ_API_URL
          ? groqOkResponse('groq primary seperti pr82')
          : geminiOkResponse('tidak boleh dipakai'),
      )
      const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        geminiPrimaryEnabled: true,
        groqApiKey: 'test-groq-key',
        groqPrimaryEnabled: true,
        fetchFn,
      })
      assert.equal(transcript, 'groq primary seperti pr82')
      assert.deepEqual(calls.map((c) => c.url), [STT_GROQ_API_URL])
      assert.equal(spawnMock.mock.calls.length, 0)
    } finally {
      if (saved === undefined) delete process.env.GEMINI_API_KEY
      else process.env.GEMINI_API_KEY = saved
    }
  })

  test('kill-switch STT_GEMINI_PRIMARY mati → Gemini TIDAK dipanggil meski key ada, Groq dipakai', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) =>
      call.url === STT_GROQ_API_URL
        ? groqOkResponse('groq tanpa gemini')
        : geminiOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: false,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'groq tanpa gemini')
    assert.deepEqual(calls.map((c) => c.url), [STT_GROQ_API_URL])
  })

  test('Gemini gagal + Groq-primary mati + lokal mencurigakan → Groq dicoba sekali sebagai fallback R2', async () => {
    spawnLocalOk('satu dua')
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) =>
      call.url === STT_GEMINI_API_URL
        ? errorResponse(500)
        : groqOkResponse('transkrip groq yang lengkap dan bagus'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      durationSeconds: 30,
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: false,
      fetchFn,
    })
    assert.equal(transcript, 'transkrip groq yang lengkap dan bagus')
    assert.deepEqual(calls.map((c) => c.url), [STT_GEMINI_API_URL, STT_GROQ_API_URL])
  })

  test('Gemini mendahului Colab; Gemini gagal + Groq sukses → Colab tidak dicoba', async () => {
    const calls: CapturedCall[] = []
    const fetchFn = makeFetchMock(calls, async (call) =>
      call.url === STT_GEMINI_API_URL
        ? geminiOkResponse('gemini menang')
        : groqOkResponse('tidak boleh dipakai'),
    )
    const transcript = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn,
    })
    assert.equal(transcript, 'gemini menang')
    assert.deepEqual(calls.map((c) => c.url), [STT_GEMINI_API_URL])

    const calls2: CapturedCall[] = []
    const fetchFn2 = makeFetchMock(calls2, async (call) => {
      if (call.url === STT_GEMINI_API_URL) return errorResponse(429)
      if (call.url === STT_GROQ_API_URL) return groqOkResponse('groq sesudah gemini')
      return groqOkResponse('colab tidak boleh')
    })
    const transcript2 = await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
      colabUrl: COLAB_URL,
      geminiApiKey: 'test-gemini-key',
      geminiPrimaryEnabled: true,
      groqApiKey: 'test-groq-key',
      groqPrimaryEnabled: true,
      fetchFn: fetchFn2,
    })
    assert.equal(transcript2, 'groq sesudah gemini')
    assert.deepEqual(calls2.map((c) => c.url), [STT_GEMINI_API_URL, STT_GROQ_API_URL])
  })

  test('observabilitas: sukses satu baris gemini reason=primary; gagal gemini + groq sukses; tanpa transkrip/key di log', async () => {
    const infos: string[] = []
    const warns: string[] = []
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infos.push(args.map((a) => String(a)).join(' '))
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warns.push(args.map((a) => String(a)).join(' '))
    })
    try {
      const calls: CapturedCall[] = []
      const fetchFn = makeFetchMock(calls, async () => geminiOkResponse('transkrip gemini rahasia'))
      await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 5,
        geminiApiKey: 'test-gemini-key',
        geminiPrimaryEnabled: true,
        groqApiKey: 'test-groq-key',
        groqPrimaryEnabled: true,
        fetchFn,
      })
      let lines = [...infos, ...warns].filter((l) => l.includes('[stt] attempt'))
      assert.equal(lines.length, 1)
      assert.match(lines[0], /engine=gemini outcome=success/)
      assert.match(lines[0], /reason=primary/)
      assert.equal(lines[0].includes('transkrip gemini rahasia'), false)
      assert.equal(lines[0].includes('test-gemini-key'), false)

      infos.length = 0
      warns.length = 0
      const calls2: CapturedCall[] = []
      const fetchFn2 = makeFetchMock(calls2, async (call) =>
        call.url === STT_GEMINI_API_URL ? errorResponse(429) : groqOkResponse('hasil groq'),
      )
      await transcribeAudioBuffer(Buffer.from('fake-opus-bytes'), {
        durationSeconds: 5,
        geminiApiKey: 'test-gemini-key',
        geminiPrimaryEnabled: true,
        groqApiKey: 'test-groq-key',
        groqPrimaryEnabled: true,
        fetchFn: fetchFn2,
      })
      lines = [...infos, ...warns].filter((l) => l.includes('[stt] attempt'))
      assert.equal(lines.length, 2)
      assert.match(lines.find((l) => l.includes('engine=gemini')) ?? '', /outcome=failed/)
      assert.match(lines.find((l) => l.includes('engine=gemini')) ?? '', /reason=primary/)
      assert.match(lines.find((l) => l.includes('engine=gemini')) ?? '', /HTTP 429/)
      assert.match(lines.find((l) => l.includes('engine=groq')) ?? '', /outcome=success/)
      assert.equal(lines.some((l) => l.includes('test-gemini-key')), false)
    } finally {
      infoSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
