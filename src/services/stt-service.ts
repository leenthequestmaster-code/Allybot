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
 *
 * Fallback Groq (PR feat/stt-groq-fallback, 2026-12-08): disetujui Vallen
 * 2026-12-08 ~13:10 WIB — audio member BOLEH keluar VPS ke Groq, HANYA bila
 * whisper lokal gagal. Fallback ini hidup DI DALAM alur berpagar: cap durasi,
 * gate G1, dan semaphore 1 slot tetap ditegakkan pemanggil SEBELUM
 * `transcribeAudioBuffer` dipanggil, dan slot dipegang selama percobaan
 * Groq juga. Transkrip kosong yang valid (hening) BUKAN kegagalan — tidak
 * memicu fallback.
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

// Fallback Groq — HANYA bila whisper lokal gagal (spawn error, timeout
// 120 dtk, exit non-zero). Model `whisper-large-v3-turbo`, $0,04/jam audio
// (docs Groq, diverifikasi 2026-12-08; tagihan minimum 10 dtk/request, jadi
// satu VN pendek ≈ $0,00011). Endpoint kompatibel OpenAI; tanpa dependency
// baru (fetch + FormData global Node 22).
export const STT_GROQ_MODEL = 'whisper-large-v3-turbo'
export const STT_GROQ_API_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
// Timeout panggilan Groq 60 dtk: Groq ~216× realtime (docs) → VN 60 dtk
// ≈ < 1 dtk; 60 dtk longgar, dan tetap muat di sisa deadline turn G8
// (300 dtk) meski lokal sudah menghabiskan timeout whisper 120 dtk.
// Respons yang datang setelah timeout dibatalkan/diabaikan (AbortSignal).
export const STT_GROQ_TIMEOUT_MS = 60_000

/**
 * Kill-switch fallback Groq (`GROQ_STT_FALLBACK_ENABLED`, default true).
 * `false` = jangan pernah panggil Groq; kegagalan lokal dikembalikan apa
 * adanya. Nilai lain selain string 'false' (termasuk unset) = aktif.
 * Kunci API dibaca dari env SAJA (`GROQ_API_KEY`) — tidak pernah hardcode.
 */
export function isGroqSttFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GROQ_STT_FALLBACK_ENABLED !== 'false'
}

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
  /** Override kunci Groq untuk tes; produksi memakai `process.env.GROQ_API_KEY`. */
  readonly groqApiKey?: string
  /** Override kill-switch untuk tes; produksi memakai `GROQ_STT_FALLBACK_ENABLED`. */
  readonly groqFallbackEnabled?: boolean
  readonly groqTimeoutMs?: number
  /** Injeksi fetch untuk tes (mock-based, tanpa panggil Groq live). */
  readonly fetchFn?: typeof fetch
}

/**
 * Satu percobaan transkripsi via Groq (`whisper-large-v3-turbo`).
 *
 * Mengembalikan:
 * - `string` — transkrip Groq (sudah di-trim; bisa kosong bila Groq
 *   mengembalikan teks kosong, itu tetap hasil valid, bukan pemicu ulang).
 * - `null` — fallback dilewati: kill-switch mati, atau `GROQ_API_KEY` tidak
 *   ada (satu baris log; pemanggil mengembalikan kegagalan lokal apa adanya).
 * - throw — Groq dicoba tapi gagal (timeout, HTTP non-2xx, JSON tak valid,
 *   tanpa field `text`); pemanggil mencatat satu baris lalu mengembalikan
 *   kegagalan LOKAL (bukan error Groq), supaya pesan gagal ke user tak berubah.
 *
 * Dikirim: buffer audio OGG/Opus asli (Groq menerima OGG; tidak perlu
 * re-encode — file WAV hanya untuk whisper.cpp lokal). Privasi: audio
 * member keluar VPS HANYA di jalur ini, dan jalur ini hanya dicapai bila
 * whisper lokal sudah gagal (keputusan Vallen 2026-12-08 ~13:10 WIB).
 * Transcript TIDAK PERNAH di-log; hanya status + HTTP status.
 */
async function tryTranscribeViaGroq(
  audio: Buffer,
  options: TranscribeOptions,
): Promise<string | null> {
  const fallbackEnabled = options.groqFallbackEnabled ?? isGroqSttFallbackEnabled()
  if (!fallbackEnabled) {
    return null
  }
  const apiKey = options.groqApiKey ?? process.env.GROQ_API_KEY
  if (!apiKey) {
    console.warn('[stt] Groq fallback skipped: GROQ_API_KEY not set, returning local failure as-is')
    return null
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.groqTimeoutMs ?? STT_GROQ_TIMEOUT_MS
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/ogg' }), 'audio.ogg')
  form.append('model', STT_GROQ_MODEL)
  form.append('language', 'id')
  form.append('response_format', 'json')
  let res: Response
  try {
    res = await fetchFn(STT_GROQ_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    // Termasuk AbortError saat timeout — respons telat diabaikan.
    throw new Error(`Groq request failed: ${err instanceof Error ? err.message : 'UnknownError'}`)
  }
  if (!res.ok) {
    throw new Error(`Groq request failed with HTTP ${res.status}`)
  }
  let data: unknown
  try {
    data = (await res.json()) as unknown
  } catch {
    throw new Error('Groq returned invalid JSON')
  }
  const text = (data as { text?: unknown } | null)?.text
  if (typeof text !== 'string') {
    throw new Error('Groq response missing text field')
  }
  return text.trim()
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
    // HANYA kegagalan whisper yang memicu fallback Groq (spawn error,
    // timeout, exit non-zero). Kegagalan ffmpeg TIDAK di-fallback
    // (audio tak bisa di-decode lokal — dan transkrip kosong yang valid
    // alias hening juga BUKAN kegagalan, jadi tidak memicu fallback).
    let transcript: string
    try {
      const { stdout } = await runCommand(
        'whisper-cli',
        ['-m', STT_WHISPER_MODEL_PATH, '-t', String(STT_WHISPER_THREADS), '-f', wavPath, '--no-timestamps', '-l', 'id'],
        whisperTimeoutMs,
        'whisper',
      )
      transcript = stdout.trim()
    } catch (localErr) {
      let groqTranscript: string | null
      try {
        groqTranscript = await tryTranscribeViaGroq(buffer, options)
      } catch (groqErr) {
        // Groq dicoba tapi gagal — kembalikan kegagalan LOKAL supaya pesan
        // gagal ke user dan identitas error tak berubah.
        console.warn(
          '[stt] Groq fallback failed, returning local failure:',
          groqErr instanceof Error ? groqErr.message : 'UnknownError',
        )
        throw localErr
      }
      if (groqTranscript === null) {
        // Fallback dilewati (kill-switch mati / key tidak ada).
        throw localErr
      }
      console.info('[stt] Groq fallback succeeded after local whisper failure')
      transcript = groqTranscript
    }
    return transcript
  } finally {
    try {
      unlinkSync(inPath)
    } catch {}
    try {
      unlinkSync(wavPath)
    } catch {}
  }
}
