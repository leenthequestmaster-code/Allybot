import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { writeFileSync, unlinkSync, readdirSync, statSync, readFileSync } from 'node:fs'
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
 *
 * Revisi R2 (2026-12-08, disetujui Vallen ~13:49 WIB): pemicu fallback
 * diperluas ke "transkrip mencurigakan" — transkrip lokal yang "sukses"
 * tapi terlalu sedikit kata untuk durasinya, atau rata-rata probabilitas
 * token whisper-nya rendah. Alasan: diagnosis 2026-12-08 membuktikan kasus
 * Vallen ("jam berapa" → "jember/jembar apa") adalah transkrip buruk yang
 * sukses, bukan kegagalan total — fallback PR #52 yang lama tidak akan
 * pernah terpanggil untuk kasus itu. Ditambah normalisasi pasca-transkrip
 * untuk varian salah-dengar nama "Chlona" yang terbukti ("kelona" dkk).
 *
 * STT via Google Colab — engine utama (keputusan Vallen 2026-12-08
 * ~14:10 WIB: "tiap ada request STT, kita lempar ke Google Colab yang
 * kita pasangi Whisper Open AI, hanya itu"). Notebook Colab menjalankan
 * OpenAI Whisper (model `small`, bahasa dipaksa `id`) sebagai server
 * FastAPI, diekspos via ngrok: GET /health, POST /transcribe (multipart
 * `file`, audio OGG/Opus) → {"text": "..."}. Kontrak API:
 * `~/workspace/your_files/chlona-stt-colab.ipynb`.
 *
 * Colab dicoba DULU untuk tiap request bila COLAB_STT_URL di-set (dan
 * kill-switch tidak dimatikan). Gagal (timeout / tidak terjangkau / HTTP
 * error / respons tak valid) → jatuh ke whisper lokal (jalur yang sudah
 * ada, termasuk R2). Sukses → normalisasi + kriteria "mencurigakan" R2
 * diterapkan seperti pada hasil lokal — hanya kriteria (a) kata/durasi,
 * karena notebook hanya mengembalikan teks (tanpa probabilitas token),
 * jadi kriteria (b) tidak bisa dipakai di sini.
 *
 * Operasional (dicatat juga di `.env.example`): URL ngrok berubah tiap
 * sesi Colab → COLAB_STT_URL harus diupdate + restart tiap notebook
 * di-restart; sesi Colab maks ~12 jam dan bisa mati saat idle — saat
 * mati, bot otomatis jatuh ke whisper lokal. Privasi: bila URL di-set,
 * SETIAP audio VN member dikirim ke Colab (akun Google Vallen) — berbeda
 * dari Groq yang hanya dipanggil saat gagal/mencurigakan. Tanpa auth
 * header — URL ngrok yang tak bisa ditebak adalah satu-satunya
 * perlindungan endpoint; URL TIDAK PERNAH di-log.
 *
 * Groq primary + fallback lokal base-id (keputusan Vallen 2026-12-11
 * 16:02 WIB, sesudah benchmark sampel ID 12,36 dtk: Groq turbo 0,70 dtk,
 * lokal base 11,6 dtk, lokal base-id-q8_0 4,5 dtk): bila GROQ_API_KEY
 * ter-set dan STT_GROQ_PRIMARY tidak dimatikan, Groq dicoba DULU untuk
 * tiap VN (audio member keluar VPS ke Groq — persetujuan eksplisit),
 * mendahului Colab maupun lokal. Error/timeout/429 Groq → fallback
 * whisper lokal model base-id; Groq TIDAK dicoba kedua kali dalam
 * request yang sama. STT_GROQ_PRIMARY=0 mengembalikan rantai lama
 * (Colab bila URL di-set → lokal → Groq hanya saat lokal
 * gagal/mencurigakan). Tanpa key, perilaku lokal seperti sebelumnya.
 * GROQ_STT_FALLBACK_ENABLED=false tetap kill-switch master lama:
 * Groq tidak pernah dipanggil, primary maupun fallback.
 *
 * Gemini Transcribe 1 primary, Groq fallback, lokal base-id terakhir
 * (keputusan Vallen 2026-12-11 16:27 WIB, sesudah benchmark dari VPS
 * sampel ID 12,36 dtk: Gemini inline base64 + custom vocabulary
 * 1,62 dtk transkrip sempurna termasuk nama-nama Allyssea, Groq turbo
 * 0,26 dtk tapi 3 salah dengar nama, lokal base-id 4,5 dtk): bila
 * GEMINI_API_KEY ter-set dan STT_GEMINI_PRIMARY tidak dimatikan, Gemini
 * dicoba DULU untuk tiap VN (audio member keluar VPS ke Google —
 * persetujuan eksplisit; tier berbayar via kredit AI Pro, data tidak
 * dipakai training). Error/timeout/429 Gemini → rantai PR #82 apa
 * adanya (Groq primary bila key ada → lokal base-id). Tiap provider
 * maksimal sekali per request. STT_GEMINI_PRIMARY=0 atau tanpa key →
 * perilaku persis PR #82. Key hanya dari env, tidak pernah di-log.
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

// Model lokal fallback: base-id q8_0 (benchmark 2026-12-11: 4,5 dtk untuk
// sampel 12,36 dtk vs 11,6 dtk model base; output lowercase tanpa tanda
// baca). Bila file model hilang, whisper-cli gagal dan error-nya
// diteruskan apa adanya — TIDAK ada fallback diam-diam ke model base.
export const STT_WHISPER_MODEL_PATH = '/opt/tools/whisper.cpp/models/ggml-base-id-q8_0.bin'

// Groq — engine utama bila key ada (lihat header modul); pada rantai lama
// (STT_GROQ_PRIMARY=0) ia kembali jadi fallback saat whisper lokal gagal
// atau transkripnya mencurigakan. Model `whisper-large-v3-turbo`, $0,04/jam audio
// (docs Groq, diverifikasi 2026-12-08; tagihan minimum 10 dtk/request, jadi
// satu VN pendek ≈ $0,00011). Endpoint kompatibel OpenAI; tanpa dependency
// baru (fetch + FormData global Node 22).
export const STT_GROQ_MODEL = 'whisper-large-v3-turbo'
export const STT_GROQ_API_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
// Timeout panggilan Groq 15 dtk: benchmark 2026-12-11 mentranskrip sampel
// 12,36 dtk dalam 0,70 dtk total; 15 dtk sangat longgar untuk VN maks
// 60 dtk, tapi cukup cepat menyerah ke fallback lokal base-id bila Groq
// menggantung/kuota habis, alih-alih menahan turn sampai 60 dtk.
// Respons yang datang setelah timeout dibatalkan/diabaikan (AbortSignal).
export const STT_GROQ_TIMEOUT_MS = 15_000

// Gemini Transcribe 1 — engine utama bila key ada (lihat header modul).
// REST Interactions API tanpa SDK (terbukti jalan dari VPS 2026-12-11):
// audio dikirim inline base64, bukan Files API. Model batch
// `gemini-transcribe-1`, tarif tier berbayar $1,25/1M token audio masuk
// + $7,50/1M token teks keluar (≈ $0,19/jam audio; satu VN 12 dtk
// terukur 309 token masuk + 52 keluar ≈ Rp12).
export const STT_GEMINI_MODEL = 'gemini-transcribe-1'
export const STT_GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'
// Timeout panggilan Gemini 20 dtk: benchmark 2026-12-11 dari VPS
// mentranskrip sampel 12,36 dtk dalam 1,62 dtk end-to-end (inline);
// 20 dtk longgar untuk VN maks 60 dtk, tapi cukup cepat menyerah ke
// Groq bila Gemini menggantung/kuota habis.
export const STT_GEMINI_TIMEOUT_MS = 20_000
// Custom vocabulary: istilah Allyssea yang terbukti salah dengar di
// engine lain (benchmark 2026-12-11: dengan daftar ini transkrip
// sempurna; tanpa, "Gaia Room"→"gaya room", "Astrevia"→"Astravia").
// Daftar terpusat di sini supaya gampang ditambah — maks 1.000 istilah
// per request menurut docs Google.
export const STT_GEMINI_CUSTOM_VOCABULARY = [
  'Chlona',
  'Allyssea',
  'Gaia Room',
  'Astrevia',
  'Astrevita',
  'Astresence',
  'Sona',
  'Werewolf',
  'Allybot',
] as const

// STT via Google Colab — engine utama (lihat komentar modul di atas).
// Timeout panggilan Colab 60 dtk: model `small` di GPU Colab men-transkrip
// VN 60 dtk dalam hitungan detik + latensi ngrok; 60 dtk longgar. Skenario
// terburuk sebelum turn AI: Colab timeout 60 dtk + ffmpeg 30 dtk +
// whisper lokal 120 dtk = 210 dtk — masih muat di deadline turn G8
// (300 dtk), meski mepet; kasus tipikal jauh di bawah itu (detik).
export const STT_COLAB_TIMEOUT_MS = 60_000

/**
 * URL server STT Colab dari env (`COLAB_STT_URL`) — tanpa URL, Colab
 * tidak pernah dicoba dan perilaku sama seperti hari ini (lokal dulu).
 * Trailing slash dibuang supaya `${url}/transcribe` selalu benar.
 * Mengembalikan `undefined` bila unset/kosong.
 */
export function colabSttUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const url = env.COLAB_STT_URL?.trim()
  return url ? url.replace(/\/+$/, '') : undefined
}

/**
 * Kill-switch Colab (`COLAB_STT_ENABLED`, default true). `false` = jangan
 * pernah panggil Colab; jalur lokal dipakai seperti hari ini.
 */
export function isColabSttEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COLAB_STT_ENABLED !== 'false'
}

// Revisi R2 — ambang "transkrip mencurigakan" (lihat laporan implementasi
// PR #52 §R2 untuk kalibrasi + keterbatasan yang diketahui).
//
// (a) Terlalu sedikit kata untuk durasinya: VN >= 10 dtk dengan
//     < 0,3 kata/detik. Ucapan normal ~2 kata/detik, jadi 0,3 ≈ 7x di
//     bawah normal — hanya memicu bila sebagian besar audio tidak
//     menghasilkan kata (terpotong / salah dengar berat). Durasi diambil
//     dari opsi `durationSeconds`; bila tidak diketahui, kriteria ini
//     dilewati (bukan ditebak).
// (b) Rata-rata probabilitas token whisper rendah: whisper-cli
//     `--output-json-full` menulis `p` per token di file JSON. Kalibrasi
//     lab 2026-12-08 (13 klip TTS Bahasa Indonesia, model base): transkrip
//     bagus mean_p 0,79–0,91; sampel paling garbled (WER 55,6%) 0,768.
//     Ambang 0,70 berada DI BAWAH semua nilai lab — hanya memicu bila
//     model jelas lebih tidak yakin daripada apa pun yang terukur di lab.
//     Keterbatasan yang diketahui: garbled sedang (seperti sampel lab s07)
//     TIDAK tertangkap ambang ini; ini jaring pengaman untuk ketidakpastian
//     yang jelas, bukan obat untuk semua salah dengar.
//
// Hening valid (transkrip kosong) TETAP bukan pemicu — keputusan PR #52
// dipertahankan. Bila Groq dipanggil untuk transkrip mencurigakan lalu
// mengembalikan teks kosong, transkrip LOKAL yang dipakai (definisi
// "terbaik": hasil Groq menang bila tidak kosong — model jauh lebih besar;
// kosong kalah dari apa pun yang tidak kosong). Sekali percobaan Groq
// saja, tanpa loop.
export const STT_SUSPICIOUS_MIN_DURATION_SECONDS = 10
export const STT_SUSPICIOUS_MIN_WORDS_PER_SECOND = 0.3
export const STT_SUSPICIOUS_MIN_MEAN_TOKEN_PROBABILITY = 0.7

/**
 * Varian salah-dengar nama "Chlona" yang terbukti dari diagnosis/lab
 * 2026-12-08 (WER lab + 3 VN live Vallen): "kelona" selalu, "clona"
 * (mode auto-detect), "kolona" (varian fonetis); benchmark 2026-12-11
 * menambah "chelona" (lokal base-id) dan "celona" (Groq turbo). Daftar
 * kecil dan sengaja
 * TIDAK diperluas ke kata lain — hanya nama ini yang dinormalisasi, supaya
 * tidak ada kata user lain yang ikut berubah.
 */
export const CHLONA_MISHEARD_VARIANTS = ['kelona', 'clona', 'kolona', 'chelona', 'celona'] as const

/**
 * Normalisasi pasca-transkrip: varian salah-dengar di atas → "Chlona"
 * (case-insensitive, batas kata — "kelonanya" tidak ikut berubah).
 * Diterapkan pada transkrip AKHIR apa pun sumbernya (lokal maupun Groq)
 * sebelum diteruskan ke AI.
 */
export function normalizeChlonaName(text: string): string {
  return text.replace(/\b(kelona|clona|kolona|chelona|celona)\b/gi, 'Chlona')
}

/**
 * Apakah transkrip lokal "mencurigakan" (R2) — pemicu fallback Groq
 * selain kegagalan total whisper. Hening valid (kosong) BUKAN mencurigakan.
 *
 * - `durationSeconds`: durasi VN; kriteria (a) hanya jalan bila durasi
 *   diketahui dan >= `STT_SUSPICIOUS_MIN_DURATION_SECONDS`.
 * - `meanTokenProbability`: rata-rata `p` token whisper (dari JSON
 *   `--output-json-full`); kriteria (b) hanya jalan bila nilainya ada.
 */
export function isSuspiciousTranscript(
  transcript: string,
  durationSeconds?: number,
  meanTokenProbability?: number | null,
): boolean {
  const trimmed = transcript.trim()
  if (trimmed.length === 0) return false // Hening valid — bukan mencurigakan.
  const wordCount = trimmed.split(/\s+/).length
  if (
    durationSeconds !== undefined &&
    durationSeconds >= STT_SUSPICIOUS_MIN_DURATION_SECONDS &&
    wordCount / durationSeconds < STT_SUSPICIOUS_MIN_WORDS_PER_SECOND
  ) {
    return true
  }
  if (
    meanTokenProbability !== undefined &&
    meanTokenProbability !== null &&
    meanTokenProbability < STT_SUSPICIOUS_MIN_MEAN_TOKEN_PROBABILITY
  ) {
    return true
  }
  return false
}

/**
 * Rata-rata probabilitas token dari file JSON `--output-json-full`
 * whisper.cpp 1.9.5-dev (bentuk terverifikasi di VPS 2026-12-08):
 * `{ transcription: [{ text, tokens: [{ text, p, ... }] }] }`. Perhatikan:
 * `--output-json` (tanpa -full) TIDAK menyertakan `tokens`, jadi kriteria
 * confidence memakai `-ojf`. Token spesial (`[_EOT_]` dkk) dikeluarkan.
 * Mengembalikan `null` bila struktur tidak ada / tidak ada token yang
 * valid — pemanggil lalu hanya memakai kriteria (a), bukan gagal.
 */
export function meanTokenProbabilityFromWhisperJson(data: unknown): number | null {
  const transcription = (data as { transcription?: unknown } | null)?.transcription
  if (!Array.isArray(transcription)) return null
  let sum = 0
  let count = 0
  for (const segment of transcription) {
    const tokens = (segment as { tokens?: unknown } | null)?.tokens
    if (!Array.isArray(tokens)) continue
    for (const token of tokens) {
      const t = token as { text?: unknown; p?: unknown }
      if (typeof t.p !== 'number' || !Number.isFinite(t.p)) continue
      if (typeof t.text === 'string' && t.text.startsWith('[') && t.text.endsWith(']')) continue
      sum += t.p
      count += 1
    }
  }
  if (count === 0) return null
  return sum / count
}

/**
 * Kill-switch master Groq (`GROQ_STT_FALLBACK_ENABLED`, default true;
 * nama env dipertahankan dari era fallback). `false` = jangan pernah
 * panggil Groq, primary maupun fallback; kegagalan lokal dikembalikan
 * apa adanya. Nilai lain selain string 'false' (termasuk unset) = aktif.
 * Kunci API dibaca dari env SAJA (`GROQ_API_KEY`) — tidak pernah hardcode.
 */
export function isGroqSttFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GROQ_STT_FALLBACK_ENABLED !== 'false'
}

/**
 * Groq sebagai engine utama (`STT_GROQ_PRIMARY`, default aktif).
 * `0`/`false`/`off`/`no` = lokal dulu (rantai lama: Colab bila URL
 * di-set → lokal → Groq hanya saat lokal gagal/mencurigakan). Primary
 * hanya benar-benar jalan bila kill-switch master di atas aktif DAN
 * `GROQ_API_KEY` ter-set; tanpa key perilaku lokal seperti sebelumnya.
 */
export function isGroqSttPrimaryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.STT_GROQ_PRIMARY?.trim().toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no'
}

/**
 * Gemini sebagai engine utama (`STT_GEMINI_PRIMARY`, default aktif).
 * `0`/`false`/`off`/`no` = lewati Gemini, rantai PR #82 apa adanya
 * (Groq primary bila key ada → lokal base-id). Primary hanya
 * benar-benar jalan bila `GEMINI_API_KEY` ter-set; tanpa key perilaku
 * persis PR #82. Kunci API dibaca dari env SAJA — tidak pernah
 * hardcode, tidak pernah di-log.
 */
export function isGeminiSttPrimaryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.STT_GEMINI_PRIMARY?.trim().toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no'
}

/**
 * Observabilitas STT (PR feat/stt-observability, 2026-12-08): satu baris
 * log per upaya engine, supaya kegagalan STT live tidak pernah buta lagi
 * (diagnosis 2026-12-08: jalur STT tidak punya satu pun log — tidak bisa
 * dibuktikan apakah Colab dicoba, berhasil, atau jatuh ke lokal).
 * TIDAK PERNAH me-log isi transkrip atau URL Colab — hanya metadata:
 * engine, hasil, durasi, panjang transkrip, latensi, mean_p, alasan.
 * Gagal → `console.warn`, sisanya `console.info` (pola `[stt]` yang
 * sudah ada).
 */
export interface SttAttemptLog {
  readonly engine: 'colab' | 'local' | 'groq' | 'gemini'
  readonly outcome: 'success' | 'empty' | 'failed' | 'skipped'
  readonly durationSec?: number
  readonly chars?: number
  readonly words?: number
  readonly latencyMs: number
  readonly meanP?: number | null
  readonly suspicious?: boolean
  readonly reason?: string
  readonly error?: string
}

function wordCountOf(text: string): number {
  const trimmed = text.trim()
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length
}

function logSttAttempt(entry: SttAttemptLog): void {
  const parts = [`engine=${entry.engine}`, `outcome=${entry.outcome}`, `latencyMs=${entry.latencyMs}`]
  if (entry.durationSec !== undefined) parts.push(`durationSec=${entry.durationSec}`)
  if (entry.chars !== undefined) parts.push(`chars=${entry.chars}`)
  if (entry.words !== undefined) parts.push(`words=${entry.words}`)
  if (entry.meanP !== undefined && entry.meanP !== null) parts.push(`meanP=${entry.meanP.toFixed(3)}`)
  if (entry.suspicious !== undefined) parts.push(`suspicious=${entry.suspicious}`)
  if (entry.reason) parts.push(`reason=${entry.reason}`)
  if (entry.error) parts.push(`error=${entry.error.replace(/[\r\n]+/g, ' ').slice(0, 300)}`)
  const line = `[stt] attempt ${parts.join(' ')}`
  if (entry.outcome === 'failed') console.warn(line)
  else console.info(line)
}

/**
 * Alasan Groq dilewati (`tryTranscribeViaGroq` mengembalikan `null`
 * untuk kedua kasus): kill-switch mati → `disabled`; key tidak ada →
 * `no-key`. Dipakai penanda log supaya "dilewati" pun terlacak.
 */
function groqSkipReason(options: TranscribeOptions): 'disabled' | 'no-key' {
  const enabled = options.groqFallbackEnabled ?? isGroqSttFallbackEnabled()
  if (!enabled) return 'disabled'
  return 'no-key'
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
  /**
   * Durasi VN (detik) dari deskriptor pesan — dipakai R2 untuk kriteria
   * "transkrip mencurigakan" (a). Opsional; bila tidak diisi, kriteria
   * itu dilewati. Produksi: `ai.ts` meneruskan
   * `message.media?.durationSeconds`.
   */
  readonly durationSeconds?: number
  /** Override kunci Groq untuk tes; produksi memakai `process.env.GROQ_API_KEY`. */
  readonly groqApiKey?: string
  /** Override kill-switch master untuk tes; produksi memakai `GROQ_STT_FALLBACK_ENABLED`. */
  readonly groqFallbackEnabled?: boolean
  /** Override Groq-primary untuk tes; produksi memakai `STT_GROQ_PRIMARY`. */
  readonly groqPrimaryEnabled?: boolean
  readonly groqTimeoutMs?: number
  /** Override kunci Gemini untuk tes; produksi memakai `process.env.GEMINI_API_KEY`. */
  readonly geminiApiKey?: string
  /** Override Gemini-primary untuk tes; produksi memakai `STT_GEMINI_PRIMARY`. */
  readonly geminiPrimaryEnabled?: boolean
  readonly geminiTimeoutMs?: number
  /** Override URL Colab untuk tes; produksi memakai `process.env.COLAB_STT_URL`. */
  readonly colabUrl?: string
  /** Override kill-switch untuk tes; produksi memakai `COLAB_STT_ENABLED`. */
  readonly colabEnabled?: boolean
  readonly colabTimeoutMs?: number
  /** Injeksi fetch untuk tes (mock-based, tanpa panggil Colab/Groq live). */
  readonly fetchFn?: typeof fetch
}

/**
 * Satu percobaan transkripsi via Groq (`whisper-large-v3-turbo`).
 *
 * Mengembalikan:
 * - `string` — transkrip Groq (sudah di-trim; bisa kosong bila Groq
 *   mengembalikan teks kosong, itu tetap hasil valid, bukan pemicu ulang).
 * - `null` — Groq dilewati: kill-switch master mati, atau `GROQ_API_KEY`
 *   tidak ada (pemanggil mencatatnya lewat log observabilitas).
 * - throw — Groq dicoba tapi gagal (timeout, HTTP non-2xx termasuk 429
 *   kuota, JSON tak valid, tanpa field `text`); pemanggil yang memutuskan
 *   langkah berikutnya (primary → fallback lokal; fallback lama →
 *   kegagalan lokal dikembalikan apa adanya).
 *
 * Dikirim: buffer audio OGG/Opus asli (Groq menerima OGG; tidak perlu
 * re-encode — file WAV hanya untuk whisper.cpp lokal). Privasi: sejak
 * keputusan Vallen 2026-12-11, jalur ini adalah engine utama bila key
 * ada, jadi setiap audio VN member keluar VPS ke Groq; pada rantai lama
 * (STT_GROQ_PRIMARY=0) ia hanya dicapai bila lokal gagal/mencurigakan.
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
    // Dilewati diam-diam — pemanggil mencatatnya lewat logSttAttempt
    // (outcome=skipped, reason=no-key) supaya tetap terlacak.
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

/**
 * Satu percobaan transkripsi via Google Colab (OpenAI Whisper `small`,
 * bahasa `id` — server FastAPI di notebook, diekspos via ngrok).
 *
 * Mengembalikan `string` — transkrip Colab (sudah di-trim; bisa kosong
 * bila Colab mengembalikan teks kosong, itu hasil valid = hening, bukan
 * pemicu fallback lokal). Throw bila Colab dicoba tapi gagal (timeout,
 * tidak terjangkau, HTTP non-2xx, JSON tak valid, tanpa field `text`) —
 * pemanggil mencatat satu baris lalu jatuh ke whisper lokal.
 *
 * Dikirim: buffer audio OGG/Opus asli (notebook menerima OGG; tidak perlu
 * re-encode). Tanpa auth header — notebook tidak memakai autentikasi;
 * URL ngrok yang tak bisa ditebak adalah satu-satunya perlindungan
 * endpoint. Privasi: SETIAP audio VN member dikirim ke Colab bila URL
 * di-set (keputusan Vallen 2026-12-08 ~14:10 WIB). Transcript dan URL
 * TIDAK PERNAH di-log; hanya status + HTTP status.
 */
async function tryTranscribeViaColab(
  audio: Buffer,
  url: string,
  options: TranscribeOptions,
): Promise<string> {
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.colabTimeoutMs ?? STT_COLAB_TIMEOUT_MS
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/ogg' }), 'audio.ogg')
  let res: Response
  try {
    res = await fetchFn(`${url}/transcribe`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    // Termasuk AbortError saat timeout — respons telat diabaikan.
    throw new Error(`Colab STT request failed: ${err instanceof Error ? err.message : 'UnknownError'}`)
  }
  if (!res.ok) {
    throw new Error(`Colab STT request failed with HTTP ${res.status}`)
  }
  let data: unknown
  try {
    data = (await res.json()) as unknown
  } catch {
    throw new Error('Colab STT returned invalid JSON')
  }
  const text = (data as { text?: unknown } | null)?.text
  if (typeof text !== 'string') {
    throw new Error('Colab STT response missing text field')
  }
  return text.trim()
}

/**
 * Satu percobaan Groq dengan logging observabilitas. Mengembalikan hasil
 * `tryTranscribeViaGroq` apa adanya (`string | null`); throw diteruskan
 * ke pemanggil — pemanggil yang memutuskan apa yang terjadi bila Groq
 * gagal. `reason` = pemicu percobaan ini; untuk skip, reason diganti
 * `no-key`/`disabled` (lihat `groqSkipReason`).
 */
async function attemptGroqWithLog(
  audio: Buffer,
  options: TranscribeOptions,
  reason: 'primary' | 'local-failure' | 'suspicious-local' | 'suspicious-colab',
): Promise<string | null> {
  const startMs = Date.now()
  let result: string | null
  try {
    result = await tryTranscribeViaGroq(audio, options)
  } catch (err) {
    logSttAttempt({
      engine: 'groq',
      outcome: 'failed',
      latencyMs: Date.now() - startMs,
      reason,
      error: err instanceof Error ? err.message : 'UnknownError',
    })
    throw err
  }
  if (result === null) {
    logSttAttempt({
      engine: 'groq',
      outcome: 'skipped',
      latencyMs: Date.now() - startMs,
      reason: groqSkipReason(options),
    })
    return null
  }
  if (result.length === 0) {
    logSttAttempt({
      engine: 'groq',
      outcome: 'empty',
      latencyMs: Date.now() - startMs,
      chars: 0,
      words: 0,
      reason,
    })
    return result
  }
  logSttAttempt({
    engine: 'groq',
    outcome: 'success',
    latencyMs: Date.now() - startMs,
    chars: result.length,
    words: wordCountOf(result),
    reason,
  })
  return result
}

/**
 * Ambil teks transkrip dari respons Interactions API Gemini secara
 * defensif. Bentuk terverifikasi dari VPS 2026-12-11:
 * `{ steps: [{ content: [{ text: "..." }] }], usage: {...} }`.
 * `output_text` tingkat atas (bentuk SDK) juga diterima bila ada.
 * Mengembalikan `null` bila tidak ada teks sama sekali di respons —
 * pemanggil memperlakukannya sebagai kegagalan, bukan hening.
 */
export function geminiTranscriptFromResponse(data: unknown): string | null {
  const root = data as { output_text?: unknown; steps?: unknown } | null
  if (typeof root?.output_text === 'string') {
    return root.output_text.trim()
  }
  if (!Array.isArray(root?.steps)) return null
  const parts: string[] = []
  for (const step of root.steps) {
    const content = (step as { content?: unknown } | null)?.content
    if (!Array.isArray(content)) continue
    for (const item of content) {
      const text = (item as { text?: unknown } | null)?.text
      if (typeof text === 'string') parts.push(text)
    }
  }
  if (parts.length === 0) return null
  return parts.join('').trim()
}

/**
 * Satu percobaan transkripsi via Gemini Transcribe 1 (REST Interactions
 * API, tanpa SDK — bentuk request terbukti jalan dari VPS 2026-12-11).
 *
 * Mengembalikan:
 * - `string` — transkrip Gemini (sudah di-trim; bisa kosong bila Gemini
 *   mengembalikan teks kosong, itu hasil valid = hening).
 * - `null` — Gemini dilewati: `GEMINI_API_KEY` tidak ada.
 * - throw — Gemini dicoba tapi gagal (timeout, HTTP non-2xx termasuk
 *   429 kuota, JSON tak valid, tanpa teks di respons); pemanggil jatuh
 *   ke rantai PR #82 (Groq → lokal base-id).
 *
 * Dikirim: buffer audio OGG/Opus asli, inline base64 dengan
 * `mime_type: audio/ogg` (format OGG/Opus diterima Gemini; benchmark
 * inline memakai WAV — jalur OGG diverifikasi saat tes live, dan
 * kegagalan apa pun jatuh ke Groq). Custom vocabulary Allyssea +
 * `language_codes: [id-ID]` selalu dikirim. Privasi: sejak keputusan
 * Vallen 2026-12-11, jalur ini engine utama bila key ada, jadi setiap
 * audio VN member keluar VPS ke Google. Transcript dan key TIDAK
 * PERNAH di-log; hanya status + HTTP status.
 */
async function tryTranscribeViaGemini(
  audio: Buffer,
  options: TranscribeOptions,
): Promise<string | null> {
  const apiKey = options.geminiApiKey ?? process.env.GEMINI_API_KEY
  if (!apiKey) {
    return null
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.geminiTimeoutMs ?? STT_GEMINI_TIMEOUT_MS
  const body = {
    model: STT_GEMINI_MODEL,
    input: [
      {
        type: 'audio',
        data: audio.toString('base64'),
        mime_type: 'audio/ogg',
      },
    ],
    generation_config: {
      transcription_config: {
        language_codes: ['id-ID'],
        custom_vocabulary: [...STT_GEMINI_CUSTOM_VOCABULARY],
      },
    },
  }
  let res: Response
  try {
    res = await fetchFn(STT_GEMINI_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    // Termasuk AbortError saat timeout — respons telat diabaikan.
    // Pesan error fetch tidak memuat key (key hanya di header).
    throw new Error(`Gemini request failed: ${err instanceof Error ? err.message : 'UnknownError'}`)
  }
  if (!res.ok) {
    throw new Error(`Gemini request failed with HTTP ${res.status}`)
  }
  let data: unknown
  try {
    data = (await res.json()) as unknown
  } catch {
    throw new Error('Gemini returned invalid JSON')
  }
  const text = geminiTranscriptFromResponse(data)
  if (text === null) {
    throw new Error('Gemini response missing transcript text')
  }
  return text
}

/**
 * Satu percobaan Gemini dengan logging observabilitas, pola yang sama
 * dengan `attemptGroqWithLog`. Mengembalikan `string | null`; throw
 * diteruskan ke pemanggil (jatuh ke Groq). Key dan transkrip tidak
 * pernah masuk log.
 */
async function attemptGeminiWithLog(
  audio: Buffer,
  options: TranscribeOptions,
): Promise<string | null> {
  const startMs = Date.now()
  let result: string | null
  try {
    result = await tryTranscribeViaGemini(audio, options)
  } catch (err) {
    logSttAttempt({
      engine: 'gemini',
      outcome: 'failed',
      latencyMs: Date.now() - startMs,
      reason: 'primary',
      error: err instanceof Error ? err.message : 'UnknownError',
    })
    throw err
  }
  if (result === null) {
    logSttAttempt({
      engine: 'gemini',
      outcome: 'skipped',
      latencyMs: Date.now() - startMs,
      reason: 'no-key',
    })
    return null
  }
  if (result.length === 0) {
    logSttAttempt({
      engine: 'gemini',
      outcome: 'empty',
      latencyMs: Date.now() - startMs,
      chars: 0,
      words: 0,
      reason: 'primary',
    })
    return result
  }
  logSttAttempt({
    engine: 'gemini',
    outcome: 'success',
    latencyMs: Date.now() - startMs,
    chars: result.length,
    words: wordCountOf(result),
    reason: 'primary',
  })
  return result
}

export async function transcribeAudioBuffer(buffer: Buffer, options: TranscribeOptions = {}): Promise<string> {
  // (7) Sapu sisa transkrip lama sebelum mulai (best-effort).
  try {
    sweepStaleSttTempFiles()
  } catch {
    // best-effort
  }

  // Gemini primary (keputusan Vallen 2026-12-11 16:27 WIB): bila key
  // ada dan kill-switch mengizinkan, Gemini dicoba DULU — mendahului
  // Groq/Colab/lokal. Sukses (termasuk hening valid) → selesai. Gagal
  // → rantai PR #82 apa adanya di bawah (Groq primary bila key ada →
  // lokal base-id), TANPA melewati Colab dan TANPA percobaan Gemini
  // kedua. Tanpa key / primary dimatikan → perilaku persis PR #82.
  const geminiPrimaryEnabled = options.geminiPrimaryEnabled ?? isGeminiSttPrimaryEnabled()
  const geminiApiKey = options.geminiApiKey ?? process.env.GEMINI_API_KEY
  let geminiAttempted = false
  if (geminiPrimaryEnabled && geminiApiKey) {
    geminiAttempted = true
    try {
      const geminiText = await attemptGeminiWithLog(buffer, options)
      if (geminiText !== null) {
        return normalizeChlonaName(geminiText)
      }
    } catch {
      // Sudah tercatat di log observabilitas (engine=gemini
      // outcome=failed reason=primary) — jatuh ke Groq di bawah.
    }
  }

  // Groq primary (keputusan Vallen 2026-12-11): bila key ada dan kedua
  // kill-switch mengizinkan, Groq dicoba DULU — mendahului Colab/lokal,
  // sebelum ffmpeg/whisper disentuh (hemat CPU + latensi terendah).
  // Sukses (termasuk hening valid) → selesai. Gagal → fallback lokal
  // base-id di bawah, TANPA melewati Colab dan TANPA percobaan Groq
  // kedua dalam request yang sama (kuota tidak dibakar dua kali).
  // Tanpa key / primary dimatikan → rantai lama persis seperti sebelumnya.
  const groqPrimaryEnabled = options.groqPrimaryEnabled ?? isGroqSttPrimaryEnabled()
  const groqEnabled = options.groqFallbackEnabled ?? isGroqSttFallbackEnabled()
  const groqApiKey = options.groqApiKey ?? process.env.GROQ_API_KEY
  let groqPrimaryAttempted = false
  if (groqPrimaryEnabled && groqEnabled && groqApiKey) {
    groqPrimaryAttempted = true
    try {
      const groqText = await attemptGroqWithLog(buffer, options, 'primary')
      if (groqText !== null) {
        return normalizeChlonaName(groqText)
      }
    } catch {
      // Sudah tercatat di log observabilitas (engine=groq outcome=failed
      // reason=primary) — jatuh ke fallback lokal di bawah.
    }
  }

  // Colab primary (keputusan Vallen 2026-12-08 ~14:10 WIB): bila
  // COLAB_STT_URL di-set dan kill-switch tidak dimatikan, Colab dicoba
  // DULU untuk tiap request — sebelum ffmpeg/whisper lokal disentuh
  // (hemat CPU bila Colab bekerja). Gagal → jatuh ke jalur lokal di
  // bawah (termasuk R2). Sukses → normalisasi + kriteria "mencurigakan"
  // R2 diterapkan seperti pada hasil lokal; kriteria (b) dilewati
  // (notebook hanya mengembalikan teks, tanpa probabilitas token).
  // Pagar P0 (cap 60 dtk, gate G1, semaphore 1 slot) sudah ditegakkan
  // pemanggil SEBELUM fungsi ini dipanggil; slot dipegang selama
  // percobaan Colab juga (semua terjadi di dalam fungsi ini).
  const colabUrl = options.colabUrl ?? colabSttUrl()
  const colabEnabled = options.colabEnabled ?? isColabSttEnabled()
  if (!geminiAttempted && !groqPrimaryAttempted && colabEnabled && colabUrl) {
    const colabStartMs = Date.now()
    try {
      const colabText = await tryTranscribeViaColab(buffer, colabUrl, options)
      if (colabText.length === 0) {
        // Colab mendengar hening — hasil valid, sama seperti lokal.
        logSttAttempt({
          engine: 'colab',
          outcome: 'empty',
          latencyMs: Date.now() - colabStartMs,
          durationSec: options.durationSeconds,
          chars: 0,
          words: 0,
        })
        return ''
      }
      let transcript = colabText
      const colabSuspicious = isSuspiciousTranscript(transcript, options.durationSeconds, undefined)
      if (colabSuspicious) {
        let groqTranscript: string | null = null
        try {
          groqTranscript = await attemptGroqWithLog(buffer, options, 'suspicious-colab')
        } catch {
          // Groq gagal di jalur ini: transkrip COLAB tetap dipakai —
          // meski mencurigakan, ia lebih baik daripada tidak ada
          // (pola yang sama dengan jalur lokal R2).
        }
        if (groqTranscript !== null && groqTranscript.length > 0) {
          transcript = groqTranscript
        }
        // groqTranscript null (dilewati: kill-switch mati / key tidak
        // ada) atau '' (Groq mendengar hening) → transkrip Colab
        // dipertahankan — definisi "terbaik" R2.
      }
      logSttAttempt({
        engine: 'colab',
        outcome: 'success',
        latencyMs: Date.now() - colabStartMs,
        durationSec: options.durationSeconds,
        chars: colabText.length,
        words: wordCountOf(colabText),
        suspicious: colabSuspicious,
      })
      return normalizeChlonaName(transcript)
    } catch (colabErr) {
      logSttAttempt({
        engine: 'colab',
        outcome: 'failed',
        latencyMs: Date.now() - colabStartMs,
        durationSec: options.durationSeconds,
        error: colabErr instanceof Error ? colabErr.message : 'UnknownError',
      })
      // Jatuh ke jalur lokal di bawah.
    }
  } else if (!geminiAttempted && !groqPrimaryAttempted) {
    logSttAttempt({
      engine: 'colab',
      outcome: 'skipped',
      latencyMs: 0,
      reason: !colabEnabled ? 'disabled' : 'no-url',
    })
  }

  const id = randomUUID()
  const inPath = join(tmpdir(), `stt-${id}.ogg`)
  const wavPath = join(tmpdir(), `stt-${id}.wav`)
  // `-of` whisper-cli menerima path TANPA ekstensi lalu menambahkan
  // `.json` sendiri — file ini dibaca untuk kriteria confidence R2 (b)
  // lalu dihapus di `finally` (penyapu /tmp hanya mengenal .ogg/.wav).
  const jsonBasePath = join(tmpdir(), `stt-${id}`)
  const jsonPath = `${jsonBasePath}.json`
  const ffmpegTimeoutMs = options.ffmpegTimeoutMs ?? STT_FFMPEG_TIMEOUT_MS
  const whisperTimeoutMs = options.whisperTimeoutMs ?? STT_WHISPER_TIMEOUT_MS

  const localStartMs = Date.now()
  try {
    writeFileSync(inPath, buffer)
    // Convert to 16kHz mono WAV for whisper
    try {
      await runCommand(
        'ffmpeg',
        ['-y', '-i', inPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
        ffmpegTimeoutMs,
        'ffmpeg',
      )
    } catch (ffmpegErr) {
      logSttAttempt({
        engine: 'local',
        outcome: 'failed',
        latencyMs: Date.now() - localStartMs,
        durationSec: options.durationSeconds,
        error: ffmpegErr instanceof Error ? ffmpegErr.message : 'UnknownError',
      })
      throw ffmpegErr
    }

    // Transcribe with whisper-cli (`-t 2`: sisakan core untuk bot).
    // HANYA kegagalan whisper yang memicu fallback Groq (spawn error,
    // timeout, exit non-zero). Kegagalan ffmpeg TIDAK di-fallback
    // (audio tak bisa di-decode lokal — dan transkrip kosong yang valid
    // alias hening juga BUKAN kegagalan, jadi tidak memicu fallback).
    // Revisi R2: transkrip yang "sukses" tapi mencurigakan (terlalu
    // sedikit kata untuk durasinya, atau rata-rata probabilitas token
    // rendah) JUGA memicu satu percobaan Groq — lihat
    // `isSuspiciousTranscript`. `--output-json-full` menulis file JSON
    // berisi `p` per token; stdout tetap teks biasa seperti sebelumnya.
    let transcript: string
    let meanTokenProbability: number | null = null
    let localSuspicious = false
    try {
      const { stdout } = await runCommand(
        'whisper-cli',
        ['-m', STT_WHISPER_MODEL_PATH, '-t', String(STT_WHISPER_THREADS), '-f', wavPath, '--no-timestamps', '-l', 'id', '--output-json-full', '-of', jsonBasePath],
        whisperTimeoutMs,
        'whisper',
      )
      transcript = stdout.trim()
      const localChars = transcript.length
      const localWords = wordCountOf(transcript)
      if (transcript.length > 0) {
        try {
          meanTokenProbability = meanTokenProbabilityFromWhisperJson(
            JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown,
          )
        } catch {
          // File JSON tidak ada / rusak — kriteria confidence (b) dilewati;
          // kriteria (a) tetap jalan. Transkripsi tidak gagal karenanya.
          meanTokenProbability = null
        }
        localSuspicious = isSuspiciousTranscript(transcript, options.durationSeconds, meanTokenProbability)
        if (localSuspicious && !groqPrimaryAttempted) {
          let groqTranscript: string | null = null
          try {
            groqTranscript = await attemptGroqWithLog(buffer, options, 'suspicious-local')
          } catch {
            // Groq gagal di jalur ini: transkrip LOKAL tetap dipakai —
            // meski mencurigakan, ia lebih baik daripada tidak ada.
            // (Beda dengan jalur kegagalan total di bawah, yang melempar
            // ulang kegagalan lokal bila Groq gagal.)
          }
          if (groqTranscript !== null && groqTranscript.length > 0) {
            transcript = groqTranscript
          }
          // groqTranscript null (dilewati: kill-switch mati / key tidak
          // ada) atau '' (Groq mendengar hening) → transkrip lokal
          // dipertahankan — definisi "terbaik" R2.
        }
      }
      logSttAttempt({
        engine: 'local',
        outcome: transcript.length === 0 ? 'empty' : 'success',
        latencyMs: Date.now() - localStartMs,
        durationSec: options.durationSeconds,
        chars: localChars,
        words: localWords,
        meanP: meanTokenProbability,
        suspicious: localSuspicious,
      })
    } catch (localErr) {
      logSttAttempt({
        engine: 'local',
        outcome: 'failed',
        latencyMs: Date.now() - localStartMs,
        durationSec: options.durationSeconds,
        error: localErr instanceof Error ? localErr.message : 'UnknownError',
      })
      if (groqPrimaryAttempted) {
        // Groq sudah gagal sebagai primary; lokal adalah fallback
        // terakhir — kegagalannya final, Groq tidak dicoba lagi.
        throw localErr
      }
      let groqTranscript: string | null
      try {
        groqTranscript = await attemptGroqWithLog(buffer, options, 'local-failure')
      } catch {
        // Groq dicoba tapi gagal — kembalikan kegagalan LOKAL supaya pesan
        // gagal ke user dan identitas error tak berubah.
        throw localErr
      }
      if (groqTranscript === null) {
        // Fallback dilewati (kill-switch mati / key tidak ada).
        throw localErr
      }
      transcript = groqTranscript
    }
    // R2: normalisasi nama bot pada transkrip AKHIR apa pun sumbernya
    // (lokal maupun Groq) sebelum diteruskan ke AI.
    return normalizeChlonaName(transcript)
  } finally {
    try {
      unlinkSync(inPath)
    } catch {}
    try {
      unlinkSync(wavPath)
    } catch {}
    try {
      unlinkSync(jsonPath)
    } catch {}
  }
}
