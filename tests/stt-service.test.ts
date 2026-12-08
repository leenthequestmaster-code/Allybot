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
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, test, vi, beforeEach } from 'vitest'
import {
  checkSttPreconditions,
  isGroqSttFallbackEnabled,
  isSttSlotHeld,
  STT_GROQ_API_URL,
  STT_GROQ_MODEL,
  STT_GROQ_TIMEOUT_MS,
  STT_MAX_DURATION_SECONDS,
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

beforeEach(() => {
  spawnMock.mockReset()
  assert.equal(isSttSlotHeld(), false, 'STT slot must be free between tests')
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
    assert.equal(STT_GROQ_TIMEOUT_MS, 60_000)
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
