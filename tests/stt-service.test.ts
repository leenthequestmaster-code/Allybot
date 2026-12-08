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
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, test, vi, beforeEach } from 'vitest'
import {
  checkSttPreconditions,
  isSttSlotHeld,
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
