import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { writeFileSync, unlinkSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

/**
 * P0 guardrails STT (audit 2026-12-08, `allybot-stt-audit-2026-12-08.md`).
 *
 * STT sudah live sejak Okt 2026 (whisper.cpp lokal, model `base`), tapi tanpa
 * pagar: tanpa cap durasi, tanpa cek limit harian (G1), tanpa serialisasi,
 * tiap job memakai seluruh 4 core (`-t` tidak di-pass), tanpa timeout spawn,
 * dan permintaan timeout download berbohong (30 dtk diminta, 20 dtk efektif).
 * Paket ini menutup semuanya tanpa mengubah engine, model, atau privasi
 * (audio tetap di VPS; TIDAK ada fallback API — itu butuh keputusan Vallen).
 */

// (1) Cap durasi 60 detik — VN tipikal < 30 dtk; 60 dtk ≈ 17–33 dtk transkrip
// (diukur di VPS ini, model `base`). Dicek SEBELUM download.
export const STT_MAX_DURATION_SECONDS = 60
// Jaring pengaman bila `durationSeconds` kosong di deskriptor: 2 MB ≈ > 8 menit
// pada Opus 32 kbps — longgar, hanya menolak yang jelas-jelas bukan VN pendek.
export const STT_MAX_BYTES_WITHOUT_DURATION = 2 * 1024 * 1024
// (4) whisper-cli default `-t 4` menyedot semua core VPS; `-t 2` menyisakan
// 2 core untuk bot + layanan lain.
export const STT_WHISPER_THREADS = 2
// (5) Timeout spawn: ffmpeg 30 dtk, whisper 120 dtk.
export const STT_FFMPEG_TIMEOUT_MS = 30_000
export const STT_WHISPER_TIMEOUT_MS = 120_000
// (7) Penyapu /tmp: file `stt-*` lebih tua dari 1 jam.
export const STT_TEMP_FILE_MAX_AGE_MS = 3_600_000

export const STT_WHISPER_MODEL_PATH = '/opt/tools/whisper.cpp/models/ggml-base.bin'

export class SttTooLongError extends Error {
  readonly durationSeconds?: number
  constructor(durationSeconds?: number) {
    super(
      durationSeconds !== undefined
        ? `voice note too long: ${durationSeconds}s exceeds ${STT_MAX_DURATION_SECONDS}s`
        : `voice note too long: exceeds ${STT_MAX_DURATION_SECONDS}s`,
    )
    this.name = 'SttTooLongError'
    this.durationSeconds = durationSeconds
  }
}

export class SttDailyCapError extends Error {
  constructor() {
    super('daily AI usage limit reached before transcription')
    this.name = 'SttDailyCapError'
  }
}

export class SttBusyError extends Error {
  constructor() {
    super('another voice note transcription is already in progress')
    this.name = 'SttBusyError'
  }
}

export class SttTimeoutError extends Error {
  readonly step: 'ffmpeg' | 'whisper'
  readonly timeoutMs: number
  constructor(step: 'ffmpeg' | 'whisper', timeoutMs: number) {
    super(`${step} timed out after ${timeoutMs}ms`)
    this.name = 'SttTimeoutError'
    this.step = step
    this.timeoutMs = timeoutMs
  }
}

export interface SttPreconditions {
  /** Durasi VN dari deskriptor pesan (`message.media.durationSeconds`). */
  readonly durationSeconds?: number
  /** Ukuran file dari deskriptor (`message.media.sizeBytes`) — jaring pengaman. */
  readonly sizeBytes?: number
  /** Cek limit harian G1 milik pemanggil (pola yang sama dengan jalur vision). */
  readonly isDailyCapReached: () => boolean
}

/**
 * (1)+(2) Pagar pra-transkrip: cap durasi lalu gate G1, SEBELUM download.
 * Urutan sengaja: durasi dulu (termurah, tanpa panggil service), lalu G1.
 * Melempar `SttTooLongError` / `SttDailyCapError`; pemanggil membalas jujur.
 */
export function checkSttPreconditions({ durationSeconds, sizeBytes, isDailyCapReached }: SttPreconditions): void {
  if (durationSeconds !== undefined && durationSeconds > STT_MAX_DURATION_SECONDS) {
    throw new SttTooLongError(durationSeconds)
  }
  if (durationSeconds === undefined && sizeBytes !== undefined && sizeBytes > STT_MAX_BYTES_WITHOUT_DURATION) {
    throw new SttTooLongError(undefined)
  }
  if (isDailyCapReached()) {
    throw new SttDailyCapError()
  }
}

// (3) Semaphore STT 1 slot global, pola G2: coba-ambil, gagal → null.
// BUKAN antrean — antrean menumpuk beban di single instance. Pemanggil
// memegang slot selama download + transkrip, lalu memanggil pelepasnya.
let sttSlotHeld = false

export function tryAcquireSttSlot(): (() => void) | null {
  if (sttSlotHeld) return null
  sttSlotHeld = true
  let released = false
  return () => {
    if (released) return
    released = true
    sttSlotHeld = false
  }
}

export function isSttSlotHeld(): boolean {
  return sttSlotHeld
}

// (7) Penyapu sisa file audio STT di /tmp — jaga-jaga bila proses mati di
// tengah transkrip (jalur normal sudah menghapus di `finally`). Hanya
// menyentuh file `stt-<uuid>.ogg/.wav` yang lebih tua dari `maxAgeMs`.
// Mengembalikan jumlah file yang dihapus; best-effort, tidak pernah throw.
export function sweepStaleSttTempFiles(
  nowMs: number = Date.now(),
  maxAgeMs: number = STT_TEMP_FILE_MAX_AGE_MS,
  dir: string = tmpdir(),
): number {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return 0
  }
  let removed = 0
  for (const entry of entries) {
    if (!/^stt-[0-9a-f-]+\.(ogg|wav)$/.test(entry)) continue
    const path = join(dir, entry)
    try {
      if (nowMs - statSync(path).mtimeMs > maxAgeMs) {
        unlinkSync(path)
        removed += 1
      }
    } catch {
      // best-effort
    }
  }
  return removed
}

interface SpawnResult {
  stdout: string
  stderr: string
}

function runCommand(command: string, args: readonly string[], timeoutMs: number, step: 'ffmpeg' | 'whisper'): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(command, [...args])
    } catch (err) {
      reject(err)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill('SIGKILL')
      } catch {
        // best-effort
      }
      reject(new SttTimeoutError(step, timeoutMs))
    }, timeoutMs)
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8')
    })
    // stderr hanya untuk diagnosis (progress/error tool) — bukan transcript,
    // dan tidak pernah di-log isinya oleh pemanggil.
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8')
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        resolve({ stdout, stderr })
      } else {
        const tail = stderr.trim().slice(-500)
        reject(new Error(`${command} exited with code ${code}${tail ? `: ${tail}` : ''}`))
      }
    })
  })
}

export interface TranscribeOptions {
  readonly ffmpegTimeoutMs?: number
  readonly whisperTimeoutMs?: number
}

export async function transcribeAudioBuffer(buffer: Buffer, options: TranscribeOptions = {}): Promise<string> {
  // (7) Sapu sisa transkrip lama sebelum mulai (best-effort).
  try {
    sweepStaleSttTempFiles()
  } catch {
    // best-effort
  }
  const id = randomUUID()
  const inPath = join(tmpdir(), `stt-${id}.ogg`)
  const wavPath = join(tmpdir(), `stt-${id}.wav`)
  const ffmpegTimeoutMs = options.ffmpegTimeoutMs ?? STT_FFMPEG_TIMEOUT_MS
  const whisperTimeoutMs = options.whisperTimeoutMs ?? STT_WHISPER_TIMEOUT_MS

  try {
    writeFileSync(inPath, buffer)
    // Convert to 16kHz mono WAV for whisper
    await runCommand(
      'ffmpeg',
      ['-y', '-i', inPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
      ffmpegTimeoutMs,
      'ffmpeg',
    )

    // Transcribe with whisper-cli (`-t 2`: sisakan core untuk bot).
    const { stdout } = await runCommand(
      'whisper-cli',
      ['-m', STT_WHISPER_MODEL_PATH, '-t', String(STT_WHISPER_THREADS), '-f', wavPath, '--no-timestamps', '-l', 'id'],
      whisperTimeoutMs,
      'whisper',
    )
    return stdout.trim()
  } finally {
    try {
      unlinkSync(inPath)
    } catch {}
    try {
      unlinkSync(wavPath)
    } catch {}
  }
}
