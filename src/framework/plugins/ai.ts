import {
  checkSttPreconditions,
  SttDailyCapError,
  SttTooLongError,
  transcribeAudioBuffer,
  tryAcquireSttSlot,
} from "../../services/stt-service.js"
import { synthesizeNaturalSpeech } from "../../services/voice-service.js"
import { directSpeechScript, isSpeechDirectorEnabled } from "../../services/speech-director.js"
import type {
  CommandContext,
  CommandDefinition,
  CoreMessage,
  Plugin,
  PluginContext,
  WhatsAppPort,
  WhatsAppSendOptions,
} from '../contracts.js'
import {
  buildAnimePrompt,
  buildLogoPrompt,
  buildI2iPrompt,
  buildBgChangePrompt,
  buildRestorePrompt,
  buildCosplayPrompt,
  buildRemixPrompt,
} from '../../services/image-prompts.js'
import {
  AiHandlerError,
  MAX_AI_INPUT_LENGTH,
  createAiHandler,
  describeImageWithAi,
  describeMediaWithAi,
  MultimodalMediaError,
  type AiTransport,
} from '../../ai-handler.js'
import {
  classifyMediaDescriptor,
  isVoiceNoteDescriptor,
  type ClassifiedMedia,
} from '../../services/multimodal-media-service.js'
import { generateImageWithAi } from '../../services/image-generation-service.js'
import { formatQuotaLimitMessage, type QuotaService } from '../../services/quota-service.js'
import { FLOW_STUDIO_PROMPT_MAX_CHARS } from '../../services/flow-studio-tool.js'
import { matchesFlowStudioIntent } from '../../services/agent-tool-router.js'
import { isSameJid } from '../../permissions.js'
import { classifyAiError, DailyUsageLimitError, DAILY_USAGE_LIMIT_MESSAGE, describeAiError, formatRateLimitWait } from '../../services/rate-limit-gate.js'
import { isGroupJid } from '../validation.js'
import {
  AGENT_DISPATCH_EXCLUDED_CATEGORIES,
  AGENT_DISPATCH_EXCLUDED_COMMANDS,
} from '../agent-dispatch-policy.js'
import { GroupConfigurationService } from '../../services/group-configuration-service.js'
import { AiMemoryService } from '../../services/ai-memory-service.js'
import { AllybotMemoryService } from '../../services/allybot-memory-service.js'
import { AllysseaAgentService, PerChatTurnConcurrencyError, PER_CHAT_BUSY_MESSAGE, TurnConcurrencyError, TURN_BUSY_MESSAGE, type DeferredAgentDispatch } from '../../services/allyssea-agent-service.js'
import { detectChlonaWake } from '../../services/chlona-wake-gate.js'
import { LivingModeratorService } from '../../services/living-moderator-service.js'
import type { ProactiveReactionService } from '../../services/proactive-reaction-service.js'
import {
  buildNowWibHeader,
  buildPersonaSystemPrompt,
  type PersonaProfile,
  DEFAULT_CHLONA_PERSONA,
  DEFAULT_ALLY_PERSONA,
  formatToWhatsApp,
} from '../../services/ai-persona-engine.js'
import { sanitizeAiOutput } from '../../services/output-sanitizer.js'
import {
  replyStructured,
  sanitizeModelText,
} from '../../services/output-formatter.js'
import { frameTools, mediaCaption } from '../../services/category-templates.js'

const AI_COMMAND_COOLDOWN_MS = 3_000

// P1.3 — anti-loop untuk mention handler:
// (a) in-flight dedupe: pesan yang sama (chat + id) hanya diproses sekali
//     dalam 60 detik. Entri dipertahankan selama TTL (bukan dihapus di
//     finally) supaya pengiriman ganda/redelivery Baileys ikut tertahan.
// (b) cooldown per (chat, sender): samakan dengan !ai (3 detik).
const MENTION_IN_FLIGHT_TTL_MS = 60_000
const mentionInFlight = new Map<string, number>()
const mentionCooldown = new Map<string, number>()

export function isVoiceResponseRequested(prompt: string, incomingAudio = false): boolean {
  const p = prompt.toLowerCase()

  // 1. Explicit text-only or negative intent overrides (even if sent via audio)
  if (/\b(?:jangan|gausah|nggak\s*usah|gak\s*usah|tak\s*usah)\s+(?:pake\s+|pakai\s+)?(?:vn|voicenote|voice\s*note|suara|audio)\b/i.test(p)) {
    return false
  }
  if (/\b(?:balas|jawab|respon|kirim|tulis|ketik)\s+(?:pake\s+|pakai\s+|lewat\s+)?(?:teks|tulisan)\s*(?:aja|saja)?\b/i.test(p)) {
    return false
  }
  if (/\b(?:teks|tulisan)\s+(?:aja|saja)\b/i.test(p)) {
    return false
  }

  // 2. Explicit voice requested
  if (/\b(?:balas|jawab|respon|kirim|kasih|dgn|dengan|lewat|pake|pakai)\s+(?:vn|voicenote|voice\s*note|suara|audio|rekaman)\b/i.test(p)) return true
  if (/\b(?:vn|voicenote|voice\s*note|suara|rekaman)\s*(?:dong|ya|aja|deh|pls|please)\b/i.test(p)) return true
  if (/\b(?:coba|bisa)?\s*(?:ngomong|bicara|suaranya)\s*(?:dong|pake|pakai|gimana)?\b/i.test(p) && !/\bbahasa\b/i.test(p)) return true
  if (/\bsuara\s+kamu\b/i.test(p)) return true

  // 3. Incoming audio default (seamless two-way voice conversation)
  if (incomingAudio) return true

  return false
}

export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ') // strip codeblocks
    .replace(/`[^`]*`/g, ' ')           // strip inline code
    .replace(/https?:\/\/\S+/gi, 'tautan') // replace URLs
    .replace(/[*_~#]/g, '')                 // strip markdown formatting
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '') // strip emojis
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Short notice sent together with a voice note when the audio was served by the
 * backup voice (Fish Audio unavailable). Human wording only — no internal names
 * (no "Fish", "Google", "API", "fallback") and no technical detail.
 */
export const VOICE_FALLBACK_NOTICE =
  'Suara utamaku sedang tidak tersedia, jadi pesan suara ini pakai suara cadangan dulu ya~ 🎙️'

/**
 * Truncate text for TTS at the last sentence boundary before `maxLength`
 * (a sentence-ending `.` / `!` / `?` / `…` followed by whitespace or end of
 * string), so a voice note never ends mid-sentence. Falls back to the last
 * word boundary, and only then to a hard cut. Text within the limit is
 * returned unchanged.
 */
export function truncateSpeechText(text: string, maxLength = 500): string {
  if (text.length <= maxLength) return text
  const head = text.slice(0, maxLength)
  for (let i = head.length - 1; i >= 0; i--) {
    const ch = head[i]
    if (
      (ch === '.' || ch === '!' || ch === '?' || ch === '…') &&
      (i === head.length - 1 || /\s/.test(head[i + 1]))
    ) {
      return head.slice(0, i + 1).trimEnd()
    }
  }
  const lastSpace = head.lastIndexOf(' ')
  if (lastSpace > 0) return head.slice(0, lastSpace)
  return head
}


/**
 * Transaksi saldo dan command sensitif tidak boleh dieksekusi AI secara
 * otomatis lewat bahasa natural demi keamanan saldo pengguna.
 */
// Daftar manual-only: single source of truth di
// `src/framework/agent-dispatch-policy.ts` (Fase 3 Wave 1 A-H1 / RC-1).
// Nama ini dipertahankan sebagai alias untuk kompatibilitas.
export const LOCKED_MANUAL_ONLY_COMMANDS = AGENT_DISPATCH_EXCLUDED_COMMANDS

const PRIVILEGED_CATEGORIES = AGENT_DISPATCH_EXCLUDED_CATEGORIES

function usage(context: CommandContext): string {
  return frameTools('Chlona (Omni)', [
    "*Chlona (Omni)*",
    `Format: ${context.prefix}ai <pertanyaan atau instruksi>`,
    `Atau tag *@Chlona <pesan>* / ketik *Chlona <pesan>* / reply langsung`,
    "Semua fitur AI sudah disatukan di sini:",
    "• Ngobrol Natural : `Chlona hari ini hari apa?`",
    "• Panggil Fitur   : `Chlona tolong ubah gambar ini jadi stiker`",
    "• Putar Musik     : `Chlona play Duka Last Child`",
    "• Reset Ingatan   : `!ai reset`",
    "• Terjemahan      : `!ai terjemahkan ke Jepang: Halo`",
    "• Ringkas         : reply pesan + `!ai ringkas intinya`",
    "• Analisis Foto   : kirim/reply foto + `!ai foto ini tentang apa?`",
  ].join("\n"), { footer: true })
}

function vnUsage(context: CommandContext): string {
  return frameTools('Chlona (Voice Note)', [
    "*Chlona (Voice Note)*",
    `Format: ${context.prefix}vn <pertanyaan atau instruksi>`,
    "Sama seperti `!ai`, tapi jawabannya dikirim sebagai pesan suara.",
    `Contoh: ${context.prefix}vn ceritakan dongeng singkat sebelum tidur`,
  ].join("\n"), { footer: true })
}

function pipeInput(context: CommandContext): { target: string; text: string } | undefined {
  const separator = context.args.join(' ').indexOf('|')
  if (separator < 0) return undefined
  const target = context.args.join(' ').slice(0, separator).trim()
  const text = context.args.join(' ').slice(separator + 1).trim()
  return target && text ? { target, text } : undefined
}

export function safeFailureMessage(error: unknown): string {
  // A-H2 §9.2: penolakan limit harian — teks final yang disetujui owner,
  // tanpa angka internal. Pesan ini dibuat lokal (bukan oleh model),
  // jadi tidak pernah melewati Refusal Shield / combo LLM.
  if (error instanceof DailyUsageLimitError) return DAILY_USAGE_LIMIT_MESSAGE
  // Batas per-chat — cek SEBELUM error global (subclass-nya) supaya pesan
  // per-chat yang keluar. Pesan dibuat lokal, tanpa angka internal.
  if (error instanceof PerChatTurnConcurrencyError) return PER_CHAT_BUSY_MESSAGE
  // A-H4/G2: semaphore penuh — tolak jujur (bukan antrean). Pesan dibuat
  // lokal, tanpa angka internal.
  if (error instanceof TurnConcurrencyError) return TURN_BUSY_MESSAGE
  if (error instanceof AiHandlerError) {
    // Anti-bocor: JANGAN kembalikan error.message mentah — pesan invalid_input
    // dari transport bisa memuat detail internal (mis. batas konteks/token).
    // Hanya pesan kosong yang dipakai ulang; sisanya jadi pesan generik.
    if (error.code === 'invalid_input') {
      if (/^Pesan AI kosong/.test(error.message)) return 'Pesan AI kosong.'
      return 'Pesan atau konteksnya kepanjangan nih, coba dipersingkat ya~ ✍️'
    }
    if (error.code === 'missing_api_key') return 'Fitur AI belum siap dipakai nih, colek owner ya~ 🙏'
    if (error.code === 'timeout') return 'Koneksi AI lagi lambat atau terputus nih, coba tanya lagi sebentar ya~ 🙏'
    if (error.code === 'rate_limited' || error.code === 'empty_response') return error.message
  }
  const classified = classifyAiError(error)
  if (classified.kind === 'rate_limit') return 'Jatah AI lagi habis, coba lagi ' + formatRateLimitWait(classified.resetMs ?? 60_000) + ' ya~ 🙏'
  if (classified.kind === 'timeout') return 'Koneksi AI lagi lambat atau terputus nih, coba tanya lagi sebentar ya~ 🙏'
  if (classified.kind === 'empty') return 'AI mengembalikan jawaban kosong, coba tanya lagi ya~ 🙏'
  if (classified.kind === 'provider_down') return 'AI lagi tidak bisa dijangkau sama sekali — semua jalur sudah dicoba dan gagal. Coba lagi beberapa menit ya~ 🙏'
  return 'Lagi pusing nih, coba tanya lagi beberapa saat ya~ 🤖🙏'
}

// Anti-bocor: sanitasi balasan AI sebelum dikirim ke user. Log hanya
// hitungan + jenis pola yang di-redact, TANPA nilai yang dihapus.
function sanitizeReply(
  text: string,
  logger?: { warn: (...args: any[]) => void },
): string {
  const sanitized = sanitizeAiOutput(text)
  if (sanitized.redactedCount > 0) {
    logger?.warn(
      { redacted: sanitized.redactedCount, kinds: sanitized.redactedKinds },
      'output sanitizer redacted internal patterns',
    )
  }
  return sanitized.text
}

/**
 * Hasil model mentah (!img2text/!ocr) wajib lewat sanitizer di semua
 * mode formatter — celah anti-bocor audit total §4.2. Log hanya
 * hitungan + jenis pola, tanpa nilai yang di-redact.
 */
function sanitizeModelResult(
  text: string,
  logger?: { warn: (...args: any[]) => void },
): string {
  const sanitized = sanitizeModelText(text)
  if (sanitized.redactedCount > 0) {
    logger?.warn(
      { redacted: sanitized.redactedCount, kinds: sanitized.redactedKinds },
      'output sanitizer redacted internal patterns from model result',
    )
  }
  return sanitized.text
}

// --- Streaming balasan via edit satu pesan (audit latensi Fase 2) ---
//
// Kontrak API kirim/edit (disediakan PR-2 struktural di whatsapp.ts):
// sendText mengembalikan key pesan dan editText mengedit pesan itu
// lewat SendGate. Di sini feature-detect: bila editText tidak ada,
// streaming tidak dimulai sama sekali dan balasan dikirim sekali
// seperti sebelumnya. Urutan merge PR-1/PR-2 bebas — streaming aktif
// otomatis begitu API-nya mendarat.

export interface StreamingMessageKey {
  readonly id: string
  readonly remoteJid: string
  readonly fromMe: boolean
}

export interface StreamingWhatsAppPort {
  sendText(
    remoteJid: string,
    text: string,
    options?: WhatsAppSendOptions,
  ): Promise<StreamingMessageKey | undefined>
  editText?(remoteJid: string, key: StreamingMessageKey, text: string): Promise<void>
}

/** Kill switch streaming edit. Default ON; matikan via AI_STREAMING_EDIT=0/false/off/no. */
export function isStreamingEditEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AI_STREAMING_EDIT?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'no'
}

/**
 * Potongan teks parsial yang aman ditampilkan: sampai batas kalimat/
 * baris terakhir, bukan token mentah di tengah kata. Routing internal
 * [RUN_CMD: ...] (termasuk prefix-nya yang masih mengalir) tidak
 * pernah ditampilkan. Tanpa batas kalimat, teks ditahan sampai cukup
 * panjang (160 karakter) atau dipaksa setelah menunggu lama (force,
 * >= 40 karakter) lalu dipotong di batas kata. Markdown tak tertutup
 * di ujung (fence ``` / ** / `) dibuang supaya tidak tampil mentah.
 */
export function displayablePartialText(
  text: string,
  options: { readonly force?: boolean } = {},
): string {
  const trimmedStart = text.trimStart()
  if (!trimmedStart) return ''
  if (/^\[RUN_CMD:/i.test(trimmedStart)) return ''
  if ('[RUN_CMD:'.startsWith(trimmedStart.toUpperCase())) return ''

  let cut = -1
  const boundary = /[.!?…](?=\s|$)|\n/g
  let match: RegExpExecArray | null
  while ((match = boundary.exec(text)) !== null) {
    cut = match[0] === '\n' ? match.index : match.index + 1
  }

  let candidate = ''
  if (cut > 0) {
    candidate = text.slice(0, cut).trimEnd()
  } else if (text.length >= 160 || (options.force === true && text.length >= 40)) {
    const lastSpace = text.lastIndexOf(' ')
    if (lastSpace > 0) candidate = text.slice(0, lastSpace).trimEnd()
  }
  if (!candidate) return ''

  // Fence kode tak tertutup: tampilkan hanya sampai sebelum fence
  // terakhir; sisanya menyusul di edit berikut/final.
  const fenceCount = candidate.split('```').length - 1
  if (fenceCount % 2 === 1) {
    candidate = candidate.slice(0, candidate.lastIndexOf('```')).trimEnd()
    if (!candidate) return ''
  }
  // Penanda markdown menggantung di ujung potongan.
  candidate = candidate.replace(/(\*\*|\*|`)+$/, '').trimEnd()
  return candidate
}

export interface StreamingReplySessionOptions {
  /** Jeda minimum antar edit (default 2.000 ms). */
  readonly throttleMs?: number
  /** Maks edit antara; edit final otoritatif selalu jalan (default 8). */
  readonly maxEdits?: number
  /** Panjang minimum potongan pertama sebelum pesan dikirim (default 24). */
  readonly firstChunkMinChars?: number
  /** Setelah sekian lama tanpa batas kalimat, potongan dipaksa tampil (default 3.500 ms). */
  readonly firstChunkForceMs?: number
  /** Sanitasi + format yang sama dengan balasan final. */
  readonly sanitize?: (text: string) => string
  /** Teruskan mentions dari agent pada kiriman pertama (jalur mention). */
  readonly useMentions?: boolean
  readonly logger?: { warn: (...args: any[]) => void }
  readonly now?: () => number
}

/**
 * Satu sesi streaming balasan: kirim potongan bermakna pertama sebagai
 * pesan, lalu edit pesan yang sama secara ter-throttle dengan cap,
 * dan akhiri dengan edit final otoritatif. Kegagalan kirim/edit di
 * tengah jalan menandai sesi gagal — finish() lalu mengirim teks
 * final sebagai pesan baru, jadi user tidak pernah hanya melihat
 * potongan awal. Semua operasi diserialkan lewat rantai promise
 * supaya edit tidak saling mendahului.
 */
export class StreamingReplySession {
  private key: StreamingMessageKey | undefined
  private sentText = ''
  private pendingText: string | undefined
  private latestMentions: readonly string[] = []
  private editCount = 0
  private lastEditAt = 0
  private chain: Promise<void> = Promise.resolve()
  private aborted = false
  private failed = false
  private finished = false
  private wakeSleep: (() => void) | undefined
  private readonly startedAt: number

  constructor(
    private readonly port: StreamingWhatsAppPort,
    private readonly remoteJid: string,
    private readonly options: StreamingReplySessionOptions = {},
  ) {
    this.startedAt = this.now()
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /** True bila pesan parsial sudah terkirim (dan bisa diedit). */
  get hasSentPartial(): boolean {
    return this.key !== undefined
  }

  pushPartial(rawAccumulated: string, mentions: readonly string[] = []): void {
    if (this.aborted || this.failed || this.finished) return
    if (mentions.length > 0) this.latestMentions = mentions
    const sanitized = this.options.sanitize ? this.options.sanitize(rawAccumulated) : rawAccumulated
    const force = this.now() - this.startedAt >= (this.options.firstChunkForceMs ?? 3_500)
    const candidate = displayablePartialText(sanitized, { force })
    if (!candidate) return
    if (!this.key && candidate.length < (this.options.firstChunkMinChars ?? 24)) return
    if (candidate === this.sentText || candidate === this.pendingText) return
    this.pendingText = candidate
    this.scheduleFlush()
  }

  /** Batalkan edit antara yang belum jalan (turn gagal/dispatch command). */
  abort(): void {
    this.aborted = true
    this.pendingText = undefined
    this.wakeSleep?.()
  }

  /**
   * Kirim teks final otoritatif: edit pesan streaming bila ada, atau
   * kirim sekali seperti biasa bila streaming belum/tidak jalan atau
   * edit gagal. Melempar hanya bila pengiriman final itu sendiri gagal.
   */
  async finish(
    finalText: string,
    options: { readonly mentions?: readonly string[] } = {},
  ): Promise<void> {
    this.finished = true
    this.pendingText = undefined
    this.wakeSleep?.()
    await this.chain
    const mentions = options.mentions?.length
      ? [...options.mentions]
      : this.options.useMentions && this.latestMentions.length > 0
        ? [...this.latestMentions]
        : []
    if (this.key && !this.failed) {
      if (finalText === this.sentText) return
      try {
        await this.port.editText!(this.remoteJid, this.key, finalText)
        this.sentText = finalText
        return
      } catch (err) {
        this.options.logger?.warn({ err }, 'streaming edit final gagal, kirim pesan final baru')
      }
    }
    await this.port.sendText(
      this.remoteJid,
      finalText,
      mentions.length > 0 ? { mentions } : undefined,
    )
    this.sentText = finalText
  }

  private scheduleFlush(): void {
    this.chain = this.chain.then(() => this.flush()).catch(() => {})
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeSleep = undefined
        resolve()
      }, ms)
      timer.unref?.()
      this.wakeSleep = () => {
        clearTimeout(timer)
        this.wakeSleep = undefined
        resolve()
      }
    })
  }

  private async flush(): Promise<void> {
    if (this.aborted || this.failed || this.finished) return
    const candidate = this.pendingText
    if (!candidate || candidate === this.sentText) return
    if (this.key) {
      // Cap edit antara tercapai: tahan, edit final di finish() tetap jalan.
      if (this.editCount >= (this.options.maxEdits ?? 8)) return
      // Pertumbuhan kecil dari teks terkirim tidak sepadan satu edit;
      // tunggu potongan berikutnya (atau final). Teks yang bukan
      // perpanjangan (langkah/attempt baru) selalu diedit.
      const isExtension = candidate.startsWith(this.sentText)
      if (isExtension && candidate.length - this.sentText.length < 16) return
      const waitMs = (this.options.throttleMs ?? 2_000) - (this.now() - this.lastEditAt)
      if (waitMs > 0) {
        await this.sleep(waitMs)
        if (this.aborted || this.failed || this.finished) return
        return this.flush()
      }
    }
    const textToSend = this.pendingText
    if (!textToSend || textToSend === this.sentText) return
    this.pendingText = undefined
    try {
      if (!this.key) {
        const mentions =
          this.options.useMentions && this.latestMentions.length > 0
            ? [...this.latestMentions]
            : []
        const key = await this.port.sendText(
          this.remoteJid,
          textToSend,
          mentions.length > 0 ? { mentions } : undefined,
        )
        if (!key?.id) {
          // Port tidak mengembalikan key: pesan parsial sudah terkirim
          // tapi tidak bisa diedit. Berhenti streaming; finish()
          // mengirim teks final sebagai pesan baru.
          this.failed = true
          this.options.logger?.warn(
            {},
            'streaming edit: sendText tidak mengembalikan key, fallback pesan final',
          )
          return
        }
        this.key = key
      } else {
        await this.port.editText!(this.remoteJid, this.key, textToSend)
        this.editCount += 1
      }
      this.sentText = textToSend
      this.lastEditAt = this.now()
    } catch (err) {
      this.failed = true
      this.options.logger?.warn({ err }, 'streaming edit gagal di tengah jalan, fallback pesan final')
      return
    }
    if (this.pendingText && this.pendingText !== this.sentText) this.scheduleFlush()
  }
}

/**
 * Buat sesi streaming bila kill switch menyala DAN port mendukung
 * editText (feature-detect API PR-2). Selain itu undefined = perilaku
 * lama, kirim final sekali.
 */
export function createStreamingReplySession(
  port: WhatsAppPort,
  remoteJid: string,
  options: StreamingReplySessionOptions & { readonly enabled?: boolean } = {},
): StreamingReplySession | undefined {
  if (options.enabled === false) return undefined
  if (options.enabled === undefined && !isStreamingEditEnabled()) return undefined
  const candidate = port as unknown as StreamingWhatsAppPort
  if (typeof candidate.editText !== 'function') return undefined
  return new StreamingReplySession(candidate, remoteJid, options)
}

/**
 * Reaksi ack fire-and-forget pada pesan pemicu (audit latensi Fase 1):
 * ⏳ seketika di awal penanganan AI, ✅ setelah balasan terkirim,
 * ❌ setelah pesan gagal terkirim. Tidak pernah menahan/menggagalkan
 * turn; port tanpa sendReaction dilewati diam-diam.
 */
function reactToMessageFireAndForget(
  whatsapp: WhatsAppPort,
  message: CoreMessage,
  emoji: string,
): void {
  if (!whatsapp.sendReaction) return
  const isGroup = isGroupJid(message.remoteJid)
  const key = message.rawKey ?? {
    id: message.id,
    remoteJid: message.remoteJid,
    fromMe: message.fromMe,
    ...(isGroup && message.senderJid ? { participant: message.senderJid } : {}),
  }
  try {
    void Promise.resolve(whatsapp.sendReaction(message.remoteJid, key, emoji)).catch(() => {})
  } catch {
    // Reaksi tidak pernah menggagalkan turn.
  }
}

/**
 * Catat pertukaran ke history SETELAH balasan terkirim (audit latensi
 * Fase 1): pengiriman tidak lagi menunggu dua RTT Redis. Tetap
 * di-await sesudah kirim supaya turn berikutnya membaca history yang
 * lengkap; kegagalan dicatat di log, tidak mengubah balasan yang
 * sudah sampai ke user menjadi pesan gagal.
 */
async function appendExchangeAfterDelivery(
  memory: AiMemoryService | undefined,
  remoteJid: string,
  senderJid: string,
  prompt: string,
  reply: string,
  logger: { warn: (...args: any[]) => void },
): Promise<void> {
  try {
    await memory?.appendExchange(remoteJid, senderJid, prompt, reply)
  } catch (err) {
    logger.warn({ err }, 'appendExchange setelah pengiriman gagal')
  }
}

/** Pemberitahuan singkat bila voice note tertunda gagal setelah teks terkirim. */
export const DEFERRED_TTS_FAILURE_NOTICE =
  'Pesan suara tambahannya gagal dibuat nih, tapi balasan teksnya sudah terkirim ya~ 🎙️'

/**
 * Jalankan dispatch tertunda dari agent (Fase 3, dispatch:tts)
 * SETELAH balasan final terkirim — fire-and-forget dari sisi handler:
 * teks tidak menunggu sintesis, voice note menyusul async. Kegagalan
 * dispatch (status bukan ok / throw) dicatat di log + pemberitahuan
 * singkat ke user; balasan teks yang sudah terkirim tidak berubah
 * jadi gagal. Kegagalan sintesis di dalam command !tts sendiri
 * sudah dijawab handler command itu (status tetap ok), jadi tidak
 * ada pemberitahuan ganda.
 */
export function runDeferredDispatchesAfterDelivery(
  deferred: readonly DeferredAgentDispatch[] | undefined,
  args: {
    readonly logger: { warn: (...args: any[]) => void }
    readonly notifyFailure: () => Promise<void>
  },
): void {
  if (!deferred || deferred.length === 0) return
  void (async () => {
    for (const item of deferred) {
      try {
        const result = await item.run()
        if (result.status !== 'ok') {
          args.logger.warn(
            { commandName: item.commandName, status: result.status },
            'deferred dispatch gagal setelah balasan terkirim',
          )
          await args.notifyFailure().catch(() => {})
        }
      } catch (err) {
        args.logger.warn(
          { err, commandName: item.commandName },
          'deferred dispatch melempar setelah balasan terkirim',
        )
        await args.notifyFailure().catch(() => {})
      }
    }
  })()
}

function extractImageSourceFromMessage(message: CoreMessage): { descriptor: any; source: 'direct' | 'quoted' } | undefined {
  if (message.media?.kind === 'image') {
    return { descriptor: message.media, source: 'direct' }
  }
  if (message.quotedMedia?.kind === 'image') {
    return { descriptor: message.quotedMedia, source: 'quoted' }
  }
  return undefined
}

export interface MediaSource {
  readonly descriptor: CoreMessage['media']
  readonly source: 'direct' | 'quoted'
  readonly classified: ClassifiedMedia
}

/**
 * Media yang bisa dipahami Chlona (gambar/video/file audio/dokumen),
 * langsung atau di-reply. Voice note TIDAK pernah jadi media source:
 * VN tetap jalur STT existing persis. Stiker juga bukan (jalur stiker
 * sendiri). Direct didahulukan dari quoted (caption menempel di direct).
 */
export function extractMediaSourceFromMessage(message: CoreMessage): MediaSource | undefined {
  const direct = classifyMediaDescriptor(message.media)
  if (direct && message.media) {
    return { descriptor: message.media, source: 'direct', classified: direct }
  }
  const quoted = classifyMediaDescriptor(message.quotedMedia)
  if (quoted && message.quotedMedia) {
    return { descriptor: message.quotedMedia, source: 'quoted', classified: quoted }
  }
  return undefined
}

const MEDIA_NOUN_ID: Readonly<Record<ClassifiedMedia['mediaClass'], string>> = {
  image: 'gambar',
  video: 'video',
  audio: 'file audio',
  document: 'dokumen',
}

/**
 * Pesan gagal media yang jujur per kelas kegagalan — tanpa nama
 * model/tool/internal (bumbu dapur). Format yang dijanjikan hanya yang
 * terbukti: gambar, video MP4, file audio, PDF.
 */
export function mediaFailureUserMessage(error: unknown, mediaClass: ClassifiedMedia['mediaClass']): string {
  const noun = MEDIA_NOUN_ID[mediaClass]
  if (error instanceof MultimodalMediaError) {
    switch (error.kind) {
      case 'cap':
      case 'limit':
        return `Kuota baca ${noun} lagi habis untuk beberapa jam ke depan nih, coba lagi nanti ya~ ⏳`
      case 'invalid-media':
        return `Format ${noun} itu belum bisa kubaca nih. Yang bisa: gambar, video MP4, file audio (MP3/M4A/OGG/WAV), dan dokumen PDF ya~ 📄`
      case 'disabled':
      case 'no-cookies':
      case 'auth':
      case 'dependency':
        return mediaClass === 'image'
          ? 'Gambarnya lagi gagal diproses nih, coba kirim ulang ya~ 🔍📷'
          : `Aku lagi belum bisa membaca ${noun} nih, coba lagi nanti ya~ 🙏`
      case 'timeout':
        return `Baca ${noun}nya kelamaan nih, coba lagi sebentar ya~ ⏳`
      default:
        break
    }
  }
  return mediaClass === 'image'
    ? 'Gambarnya kurang jelas atau lagi gagal diproses nih, coba foto yang lebih terang ya~ 🔍📷'
    : `${noun[0].toUpperCase()}${noun.slice(1)}nya lagi gagal kuproses nih, coba kirim ulang ya~ 🙏`
}

/**
 * Permintaan buat/edit gambar atas gambar terlampir/di-reply ("warnai
 * panel ini", "ganti background-nya", "color this panel") BUKAN tugas
 * vision: model vision hanya bisa menjawab teks dan pernah mengaku
 * tidak bisa mewarnai panel (2026-12-11). Permintaan seperti itu
 * melewati jalur vision dan masuk agent, yang router-nya membuka
 * flow_studio dan dispatch-nya mengambil gambar referensi yang sama.
 * Pertanyaan isi gambar ("gambar apa ini?") tetap jalur vision.
 * Satu sumber pola dengan trigger router: matchesFlowStudioIntent.
 */
export function isImageEditRequestText(instruction: string, quotedText?: string): boolean {
  return matchesFlowStudioIntent(instruction ?? '', quotedText ?? '', {
    hasMedia: true,
    quotedHasMedia: true,
    hasImageMedia: true,
    quotedHasImageMedia: true,
  })
}


async function deliverGeneratedImages(
  commandContext: CommandContext,
  result: { buffer: Buffer; mimeType: string; images?: readonly { readonly buffer: Buffer; readonly mimeType: string }[] },
  caption: string,
): Promise<void> {
  const imgs = result.images && result.images.length > 0 ? result.images : [{ buffer: result.buffer, mimeType: result.mimeType }]
  if (imgs.length > 1 && commandContext.whatsapp.sendMediaAlbum) {
    await commandContext.whatsapp.sendMediaAlbum(
      commandContext.message.remoteJid,
      imgs.map((img, idx) => ({
        kind: 'image' as const,
        data: new Uint8Array(img.buffer),
        mimeType: img.mimeType,
        ...(idx === 0 ? { caption } : {}),
      })),
    )
    return
  }
  if (commandContext.whatsapp.sendMedia) {
    await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
      kind: 'image',
      data: new Uint8Array(imgs[0].buffer),
      mimeType: imgs[0].mimeType,
      caption,
    })
  }
}


const RECENT_IMAGE_TTL_MS = 2 * 60 * 1000
const MAX_MULTI_IMAGE_INPUTS = 4

interface StagedImageEntry {
  readonly message: CoreMessage
  readonly at: number
}

const recentImagesByActor = new Map<string, StagedImageEntry[]>()

function recordRecentImage(message: CoreMessage): void {
  if (message.media?.kind !== 'image') return
  const actor = `${message.remoteJid}::${message.senderJid ?? message.remoteJid}`
  const now = Date.now()
  const existing = (recentImagesByActor.get(actor) ?? []).filter((e) => now - e.at <= RECENT_IMAGE_TTL_MS && e.message.id !== message.id)
  existing.push({ message, at: now })
  recentImagesByActor.set(actor, existing.slice(-MAX_MULTI_IMAGE_INPUTS))
}

export async function collectImageBuffers(commandContext: CommandContext): Promise<Buffer[]> {
  // JANGAN ambil method-nya lepas (const download = whatsapp.downloadMedia):
  // WhatsAppConnection adalah instance class dan downloadMedia membaca
  // this.socket/this.storage, jadi panggilan tak terikat melempar
  // TypeError "Cannot read properties of undefined (reading 'socket')"
  // untuk SETIAP edit gambar direct/quoted (insiden 2026-12-11 19:25 WIB).
  // Panggil selalu lewat objeknya supaya this terikat.
  const whatsapp = commandContext.whatsapp
  if (!whatsapp.downloadMedia) return []
  const download = (message: CoreMessage, source: 'direct' | 'quoted', limits: { maxBytes: number; timeoutMs: number }) =>
    whatsapp.downloadMedia!(message, source, limits)

  const buffers: Buffer[] = []
  const seenIds = new Set<string>()
  const msg = commandContext.message

  if (msg.media?.kind === 'image') {
    const dl = await download(msg, 'direct', { maxBytes: 15 * 1024 * 1024, timeoutMs: 30_000 })
    buffers.push(Buffer.from(dl.data))
    seenIds.add(msg.id)
  }

  if (msg.quotedMedia?.kind === 'image' && buffers.length < MAX_MULTI_IMAGE_INPUTS) {
    const dl = await download(msg, 'quoted', { maxBytes: 15 * 1024 * 1024, timeoutMs: 30_000 })
    buffers.push(Buffer.from(dl.data))
    if (msg.quotedMessageId) seenIds.add(msg.quotedMessageId)
  }

  const actor = `${msg.remoteJid}::${msg.senderJid ?? msg.remoteJid}`
  const now = Date.now()
  const staged = (recentImagesByActor.get(actor) ?? []).filter((e) => now - e.at <= RECENT_IMAGE_TTL_MS)
  recentImagesByActor.delete(actor)

  for (const entry of staged) {
    if (buffers.length >= MAX_MULTI_IMAGE_INPUTS) break
    if (seenIds.has(entry.message.id)) continue
    try {
      const dl = await download(entry.message, 'direct', { maxBytes: 15 * 1024 * 1024, timeoutMs: 30_000 })
      buffers.push(Buffer.from(dl.data))
      seenIds.add(entry.message.id)
    } catch {}
  }

  return buffers.slice(0, MAX_MULTI_IMAGE_INPUTS)
}

function extractImageSource(context: CommandContext): { descriptor: any; source: 'direct' | 'quoted' } | undefined {
  return extractImageSourceFromMessage(context.message)
}

/** Ada gambar staged yang masih segar untuk aktor ini? Entri kedaluwarsa dibuang. */
export function hasFreshStagedImage(actorKey: string, now: number = Date.now()): boolean {
  const entries = recentImagesByActor.get(actorKey)
  if (!entries || entries.length === 0) return false
  const fresh = entries.filter((e) => now - e.at <= RECENT_IMAGE_TTL_MS)
  if (fresh.length === 0) {
    recentImagesByActor.delete(actorKey)
    return false
  }
  if (fresh.length !== entries.length) recentImagesByActor.set(actorKey, fresh)
  return true
}

/**
 * Frame stack aman untuk log: hanya nama fungsi + basename file:baris:kolom.
 * Pesan error, path server, prompt, JID, dan cookies tidak pernah ikut —
 * serializer logger memang membuang message/stack mentah (bumbu dapur),
 * jadi tanpa ini kegagalan seperti TypeError tak terikat mustahil didiagnosis.
 */
export function safeErrorFrames(error: unknown, maxFrames = 5): string[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return []
  const frames: string[] = []
  for (const line of error.stack.split('\n').slice(1)) {
    const match = line.match(/^\s*at\s+(?:async\s+)?([A-Za-z0-9_$.<>\[\] ]+?)\s+\((?:.*\/)?([A-Za-z0-9_.-]+):(\d+):(\d+)\)\s*$/)
      ?? line.match(/^\s*at\s+(?:.*\/)?([A-Za-z0-9_.-]+):(\d+):(\d+)\s*$/)
    if (!match) continue
    if (match.length === 5) frames.push(`${match[1].trim()} ${match[2]}:${match[3]}:${match[4]}`)
    else frames.push(`${match[1]}:${match[2]}:${match[3]}`)
    if (frames.length >= maxFrames) break
  }
  return frames
}

/** Pesan gagal !img yang jujur per kelas kegagalan, tanpa detail internal. */
export function imgFailureUserMessage(error: unknown, mode: 'i2i' | 't2i'): string {
  const kind = (error as { imageErrorKind?: unknown } | null)?.imageErrorKind
  const message = error instanceof Error ? error.message : ''
  if (mode === 'i2i' && (message === 'NO_IMAGE' || kind === 'invalid-reference')) {
    return '❌ Belum berhasil\nGambar yang kamu balas/lampirkan tidak bisa dibaca. Kirim ulang gambarnya, lalu balas gambar itu dengan instruksi editnya ya.'
  }
  if (kind === 'refusal') {
    return mode === 'i2i'
      ? '❌ Belum berhasil\nGambarnya belum bisa diedit dengan instruksi itu. Coba ubah instruksinya, atau kirim gambar lain ya.'
      : '❌ Belum berhasil\nGambarnya belum bisa dibuat dari deskripsi itu. Coba ubah deskripsinya ya.'
  }
  if (kind === 'limit') {
    return '❌ Belum berhasil\nJatah pembuatan gambar hari ini sudah habis. Coba lagi besok ya.'
  }
  if (kind === 'auth' || kind === 'no-cookies' || kind === 'disabled') {
    return '❌ Belum berhasil\nLayanan gambar sedang tidak tersedia. Coba lagi beberapa saat lagi ya.'
  }
  if (kind === 'timeout') {
    return '❌ Belum berhasil\nPembuatan gambarnya terlalu lambat atau terputus. Coba ulangi sebentar lagi ya.'
  }
  return mode === 'i2i'
    ? '❌ Belum berhasil\nGagal memproses gambar. Silakan coba beberapa saat lagi.'
    : '❌ Belum berhasil\nPembuatan gambar tidak dapat diproses saat ini. Silakan coba beberapa saat lagi.'
}

export function isAllowedPublicMenuCommand(command: CommandDefinition): boolean {
  if (command.hidden) return false
  if (command.permission) return false
  if (command.scope === 'internal') return false
  const cat = command.category?.trim().toLowerCase() ?? ''
  if (PRIVILEGED_CATEGORIES.has(cat)) return false
  if (LOCKED_MANUAL_ONLY_COMMANDS.has(command.name.toLowerCase())) return false
  if ((command.aliases ?? []).some((alias) => LOCKED_MANUAL_ONLY_COMMANDS.has(alias.toLowerCase()))) return false
  return true
}

export function isManualOnlyTransactionIntent(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  const firstToken = normalized.split(/\s+/)[0] ?? ''
  if (
    ['pay', 'transfer', 'tf', 'bank', 'deposit', 'depo', 'withdraw', 'tarik', 'taxbayar', 'paytax'].includes(firstToken)
  ) {
    return true
  }
  return /\b(?:transfer\s+vela|kirim\s+vela|bayar\s+pajak|tarik\s+vela|simpan\s+vela|deposit\s+vela|withdraw\s+vela)\b/i.test(normalized)
}

/**
 * Deterministic natural-language command matcher for common Indonesian requests
 * so they execute in 0ms without needing an extra LLM round-trip.
 */
export function matchNaturalLanguageCommand(
  instruction: string,
  message: CoreMessage,
): { commandName: string; argsText: string } | undefined {
  const trimmed = instruction.trim()
  const lower = trimmed.toLowerCase()

  const hasImageOrVideo =
    message.media?.kind === 'image' ||
    message.media?.kind === 'video' ||
    message.quotedMedia?.kind === 'image' ||
    message.quotedMedia?.kind === 'video'
  const hasSticker = message.media?.kind === 'sticker' || message.quotedMedia?.kind === 'sticker'

  // 1. Sticker creation ("tolong ubah gambar ini jadi stiker", "bikinin stiker", etc.)
  if (
    hasImageOrVideo &&
    /\b(?:jadi(?:in|kan)?\s+stik?er|buat(?:in|kan)?\s+stik?er|bikin(?:in)?\s+stik?er|ubah\s+(?:gambar|foto|video)?\s*(?:ini\s+)?jadi\s+stik?er|stik?erin)\b/i.test(lower)
  ) {
    return { commandName: 'sticker', argsText: '' }
  }

  // 2. Sticker to image ("ubah stiker ini jadi gambar/foto")
  if (hasSticker && /\b(?:jadi(?:in|kan)?\s+(?:gambar|foto)|ubah\s+(?:stik?er\s+)?(?:ini\s+)?jadi\s+(?:gambar|foto)|toimg)\b/i.test(lower)) {
    return { commandName: 'toimg', argsText: '' }
  }

  // 3. Remove background ("hapus background gambar ini")
  if (
    (message.media?.kind === 'image' || message.quotedMedia?.kind === 'image') &&
    /\b(?:hapus\s+(?:background|bg|latar(?:\s+belakang)?)|removebg|nobg)\b/i.test(lower)
  ) {
    return { commandName: 'removebg', argsText: '' }
  }

  // 4. HD / Enhance image ("jernihkan foto ini", "hd-in gambar ini")
  if (
    (message.media?.kind === 'image' || message.quotedMedia?.kind === 'image') &&
    /\b(?:jernih(?:in|kan)|perjelas|hd(?:-?in|kan)?|remini)\b/i.test(lower)
  ) {
    return { commandName: 'hd', argsText: '' }
  }

  // 5. Play music ("play Duka Last Child", "puterin lagu Duka Last Child", "putar lagu ...")
  const playMatch = trimmed.match(
    /^(?:tolong\s+|coba\s+)?(?:play|putar(?:in|kan)?|puter(?:in|kan)?|stel(?:in)?|mainkan)\s+(?:lagu\s+|musik\s+)?(.+)$/i,
  )
  if (playMatch?.[1]) {
    return { commandName: 'play', argsText: playMatch[1].trim() }
  }

  // 6. Brat sticker ("bikin brat lagi pusing", "stiker brat lagi pusing")
  const bratMatch = trimmed.match(
    /^(?:tolong\s+|coba\s+)?(?:bikin(?:in)?|buat(?:in|kan)?)\s+(?:stik?er\s+)?brat\s+(?:tulisan\s+|teks\s+)?(.+)$/i,
  )
  if (bratMatch?.[1]) {
    return { commandName: 'brat', argsText: bratMatch[1].trim() }
  }

  // 7. Weather ("cek cuaca Jakarta", "cuaca di Medan")
  const cuacaMatch = trimmed.match(/^(?:tolong\s+|coba\s+)?(?:cek\s+|info\s+)?cuaca\s+(?:di\s+|kota\s+)?(.+)$/i)
  if (cuacaMatch?.[1]) {
    return { commandName: 'cuaca', argsText: cuacaMatch[1].trim() }
  }

  // 8. Prayer schedule ("jadwal sholat Jakarta")
  const sholatMatch = trimmed.match(/^(?:tolong\s+|coba\s+)?(?:cek\s+|info\s+)?(?:jadwal\s+)?sholat\s+(?:di\s+|kota\s+)?(.+)$/i)
  if (sholatMatch?.[1]) {
    return { commandName: 'sholat', argsText: sholatMatch[1].trim() }
  }

  // 9. Group chat recap ("rekap chat 50", "rangkum obrolan grup")
  const rekapMatch = trimmed.match(/^(?:tolong\s+|coba\s+)?(?:rekap|rangkum(?:in|kan)?)\s+(?:obrolan|chat|pesan)(?:\s+grup)?(?:\s+(\d+))?/i)
  if (rekapMatch) {
    return { commandName: 'rekap', argsText: rekapMatch[1] ?? '' }
  }

  // 10. Autonomous drawing / image generation ("gambarin kucing di luar angkasa", "buatkan gambar pemandangan", "lukis ...")
  const drawMatch = trimmed.match(
    /^(?:tolong\s+|coba\s+)?(?:gambar(?:in|kan)?|buat(?:in|kan)?\s+gambar|bikin(?:in)?\s+gambar|lukis(?:in|kan)?|generate\s+image)\s+(.+)$/i,
  )
  if (drawMatch?.[1]) {
    return { commandName: 'img', argsText: drawMatch[1].trim() }
  }

  return undefined
}

function buildPublicMenuCatalogPrompt(context: PluginContext, message: CoreMessage): string {
  const publicCommands = context.commands.list().filter(isAllowedPublicMenuCommand)
  if (publicCommands.length === 0) return ''

  const compactList = publicCommands
    .slice(0, 60)
    .map((cmd) => {
      const aliases = cmd.aliases?.length ? ` (${cmd.aliases.slice(0, 2).join('/')})` : ''
      const desc = cmd.description ? `: ${cmd.description}` : ''
      return `- ${cmd.name}${aliases}${desc}`
    })
    .join('\n')

  const mediaHints: string[] = []
  if (message.media?.kind) mediaHints.push(`lampiran langsung=${message.media.kind}`)
  if (message.quotedMedia?.kind) mediaHints.push(`reply media=${message.quotedMedia.kind}`)
  if (message.quotedText) mediaHints.push(`reply teks="${message.quotedText.slice(0, 120)}"`)

  return [
    '\n[INSTRUKSI SMART ROUTER FITUR BOT]:',
    'Jika pengguna secara eksplisit meminta kamu menjalankan salah satu fitur/command bot dari daftar di bawah ini (misalnya membuat stiker, memutar lagu, cek cuaca, cek jadwal sholat, kalkulator, dll.), balas HANYA dengan satu baris persis dalam format:',
    '[RUN_CMD: <nama_command> <argumen_jika_ada>]',
    'Contoh: [RUN_CMD: sticker] atau [RUN_CMD: play Duka Last Child] atau [RUN_CMD: cuaca Medan].',
    'PENTING: Jika pengguna hanya menyapa, bertanya kabar/hari/pengetahuan umum, curhat, atau mengobrol biasa (seperti "Halo Chlona, hari ini hari apa?"), JANGAN gunakan [RUN_CMD:...], melainkan balas langsung dengan obrolan natural sebagai Chlona.',
    mediaHints.length > 0 ? `Konteks media pesan saat ini: ${mediaHints.join(', ')}.` : '',
    'Daftar fitur publik yang tersedia:\n' + compactList,
  ]
    .filter(Boolean)
    .join('\n')
}

function detectBotMentionOrReply(
  message: CoreMessage,
  whatsapp: WhatsAppPort | undefined,
): { triggered: boolean; cleanText: string; triggerKind: 'mention' | 'reply' | 'audio' | 'dm' | 'none'; reason: string; mentionsBotToken: boolean } {
  return detectChlonaWake(message, whatsapp)
}

export interface AiPluginOptions {
  readonly transport?: AiTransport
  readonly fallbackEnabled?: boolean
  readonly whatsapp?: WhatsAppPort
  readonly persona?: PersonaProfile
  readonly humanTypingDelayMs?: number
  /** Kill-switch speech director (default true); false = teks polos ke Fish. */
  readonly speechDirectorEnabled?: boolean
  /**
   * Streaming balasan via edit pesan (audit latensi Fase 2). Default:
   * env AI_STREAMING_EDIT (default ON) + feature-detect editText di
   * port. false = matikan total tanpa ubah logika lain.
   */
  readonly streamingEditEnabled?: boolean
  readonly streamingThrottleMs?: number
  readonly streamingMaxEdits?: number
}

export function createAiPlugin(options: AiPluginOptions = {}): Plugin {
  return {
    name: 'ai-commands',
    version: '0.2.0',
    load(context) {
      const handler = createAiHandler({
        transport: options.transport,
        logger: context.logger,
        fallbackEnabled: options.fallbackEnabled,
        // A-H2/G1: jalur non-agent (fallback bila agent tidak ready,
        // !translate/!summarize/!aidetection) ikut limit harian yang sama
        // dengan turn agent — ditolak + dicatat, bukan lolos diam-diam.
        // Di mode test (options.transport terisi), getAgentService()
        // mengembalikan undefined dan gate nonaktif.
        checkDailyUsageLimit: (senderJid) => getAgentService()?.assertDailyUsageAvailable(undefined, senderJid),
        onUsage: (inputTokens, outputTokens, senderJid) =>
          getAgentService()?.recordExternalUsage(inputTokens, outputTokens, undefined, senderJid),
      })

      const getMemoryService = (): AiMemoryService | undefined => {
        if (typeof context.services?.has === 'function') {
          if (!context.services.has('ai-memory')) return undefined
          try {
            return context.services.get<AiMemoryService>('ai-memory')
          } catch {
            return undefined
          }
        }
        return undefined
      }

      const getAgentService = (): AllysseaAgentService | undefined => {
        if (options.transport) return undefined
        if (typeof context.services?.has === 'function' && context.services.has('allyssea-agent')) {
          try {
            const svc = context.services.get<AllysseaAgentService>('allyssea-agent')
            return svc.isReady ? svc : undefined
          } catch {
            return undefined
          }
        }
        return undefined
      }

      // A-H2/G1: jalur vision (describeImageWithAi) tidak melewati
      // runMemberAgent — cek gate di sini sebelum mengunduh/mengirim ke
      // model. Bila limit tercapai, pemanggil membalas dengan pesan §9.2.
      const isDailyCapReached = (senderJid?: string): boolean =>
        getAgentService()?.isDailyUsageLimitReached(undefined, senderJid) ?? false
      const recordVisionUsageFor = (senderJid?: string) =>
        (inputTokens: number, outputTokens: number): void => {
          getAgentService()?.recordExternalUsage(inputTokens, outputTokens, undefined, senderJid)
        }
      const getQuotaService = (): QuotaService | undefined => {
        if (typeof context.services?.has === 'function' && context.services.has('quota')) {
          try {
            return context.services.get<QuotaService>('quota')
          } catch {
            return undefined
          }
        }
        return undefined
      }

      const getContextPolicyFor = (remoteJid: string): 'full' | 'ooc_limited' | 'moderator_only' | 'silent' => {
        if (!isGroupJid(remoteJid)) return 'full'
        if (typeof context.services?.has === 'function' && context.services.has('gatekeeper')) {
          try {
            const gk = context.services.get('gatekeeper') as { getContextPolicy?: (jid: string) => string }
            const p = gk.getContextPolicy?.(remoteJid)
            if (p === 'ooc_limited' || p === 'moderator_only' || p === 'silent') return p
          } catch {}
        }
        return 'full'
      }

      const getLtmMemoryService = (): AllybotMemoryService | undefined => {
        if (typeof context.services?.has === 'function' && context.services.has('allybot-memory')) {
          try {
            return context.services.get<AllybotMemoryService>('allybot-memory')
          } catch {
            return undefined
          }
        }
        return undefined
      }

      const getLivingModeratorService = (): LivingModeratorService | undefined => {
        if (options.transport) return undefined
        if (typeof context.services?.has === 'function' && context.services.has('living-moderator')) {
          try {
            const svc = context.services.get<LivingModeratorService>('living-moderator')
            return svc.isReady ? svc : undefined
          } catch {
            return undefined
          }
        }
        return undefined
      }

      // Reaksi proaktif (Fase A): service di-resolve lazy + di-cache;
      // lookup gagal = fitur diam, jalur turn tidak pernah terganggu.
      let proactiveReactionService: ProactiveReactionService | undefined
      const getProactiveReactionService = (): ProactiveReactionService | undefined => {
        if (proactiveReactionService) return proactiveReactionService
        if (typeof context.services?.has === 'function' && context.services.has('proactive-reactions')) {
          try {
            proactiveReactionService =
              context.services.get<ProactiveReactionService>('proactive-reactions')
            return proactiveReactionService
          } catch {
            return undefined
          }
        }
        return undefined
      }

      const resolvePrefix = (message: CoreMessage): string => {
        if (isGroupJid(message.remoteJid) && typeof context.services?.has === 'function' && context.services.has('group-configuration')) {
          try {
            const groupConfig = context.services.get<GroupConfigurationService>('group-configuration')
            return groupConfig.resolvePrefix(message.remoteJid, context.config.commandPrefix)
          } catch {
            return context.config.commandPrefix
          }
        }
        return context.config.commandPrefix
      }

      // Satu-satunya tempat balasan AI diubah menjadi voice note
      // (dipakai !ai, !vn, dan mention/ambient). Mengembalikan true bila
      // VN terkirim; false bila sintesis/kirim gagal — pemanggil lalu
      // jatuh kembali ke balasan teks (semantik yang sama seperti !ai
      // sebelum refactor ini). Speech director HANYA di sini: !tts tetap
      // literal dan tidak pernah lewat helper ini.
      const deliverAiVoiceReply = async (args: {
        readonly senderJid?: string
        readonly remoteJid: string
        readonly isDM: boolean
        readonly formattedReply: string
        readonly whatsapp: WhatsAppPort
        readonly logger: CommandContext['logger']
        readonly sendPresence?: CommandContext['sendPresence']
        readonly notifyFallback: () => Promise<void>
        readonly source: string
      }): Promise<boolean> => {
        // Tanpa sendMedia, voice note tidak mungkin terkirim — pemanggil
        // jatuh kembali ke balasan teks.
        if (!args.whatsapp.sendMedia) return false
        // Bucket tts_vn (satu hitungan !tts + VN): reservasi sebelum
        // sintesis, commit sesudah terkirim, refund bila gagal.
        // Enforce + jatah habis -> false (pemanggil kirim teks) +
        // pemberitahuan jujur lewat notifyFallback tidak dipakai di
        // sini supaya tidak dobel; pesan limit dikirim langsung.
        const quotaService = getQuotaService()
        const senderJid = args.senderJid ?? args.remoteJid
        const reservation = quotaService?.reserveQuota(senderJid, 'tts_vn')
        if (reservation && !reservation.ok) {
          try {
            await args.whatsapp.sendText(args.remoteJid, formatQuotaLimitMessage('tts_vn', reservation))
          } catch {}
          return false
        }
        try {
          if (args.sendPresence) await args.sendPresence('recording')
          const cleanSpeech = cleanTextForSpeech(args.formattedReply)
          // Speech director: balasan AI diarahkan dulu menjadi naskah
          // bertag Fish S3 (emosi/tempo/jeda/tawa ala Chlona) sebelum
          // sintesis. `handler` di sini adalah jalur AI yang sama
          // (createAiHandler, G1: ikut limit harian).
          const plainSpeech = truncateSpeechText(cleanSpeech)
          const directedSpeech = await directSpeechScript(plainSpeech, {
            isDM: args.isDM,
            generate: (prompt: string, callOptions?: { readonly systemPrompt?: string }) =>
              handler(prompt, { ...callOptions, senderJid }),
            enabled: options.speechDirectorEnabled ?? isSpeechDirectorEnabled(),
            logger: args.logger,
          })
          const speech = await synthesizeNaturalSpeech(directedSpeech, { logger: args.logger })
          await args.whatsapp.sendMedia(args.remoteJid, {
            kind: 'audio',
            data: speech.audioData,
            mimeType: speech.mimeType,
            waveform: speech.waveform,
            durationSeconds: speech.durationSeconds,
            ptt: true,
          })
          quotaService?.commitQuota(senderJid, 'tts_vn')
          if (speech.provider === 'google') {
            try {
              await args.notifyFallback()
            } catch {}
          }
          return true
        } catch (err) {
          quotaService?.refundQuota(senderJid, 'tts_vn')
          args.logger.warn({ err }, `failed generating voice reply for ${args.source}`)
          return false
        }
      }

      // Jalur turn AI yang sama untuk !ai dan !vn: limit harian (G1),
      // cap konkurensi, dan aturan AI-diam-saat-Arcade berlaku identik —
      // !vn hanya memaksa balasan lewat deliverAiVoiceReply.
      const runAiTurn = async (
        commandContext: CommandContext,
        opts: { forceVoiceNote?: boolean } = {},
      ): Promise<void> => {
        const rawPrompt = commandContext.args.join(' ').trim()
        const quotedText = commandContext.message.quotedText?.trim()
        const mediaSource = extractMediaSourceFromMessage(commandContext.message)
        const senderJid = commandContext.message.senderJid ?? commandContext.message.remoteJid
        const memory = getMemoryService()

        // Subcommand: !ai reset / !ai clear
        if (/^(?:reset|clear|hapus|lupakan)$/i.test(rawPrompt) && !quotedText && !mediaSource) {
          await memory?.clearHistory(commandContext.message.remoteJid, senderJid)
          await commandContext.reply('🧹 Oke, ingatan obrolan kita udah di-reset ya! Yuk mulai topik baru~')
          return
        }

        // Guardrail: blokir eksekusi otomatis transaksi saldo (transfer/bank/pajak)
        if (isManualOnlyTransactionIntent(rawPrompt)) {
          await commandContext.reply(
            `🛡️ Demi keamanan saldo kamu, transaksi seperti transfer, bank, atau pembayaran pajak tidak bisa kujalankan otomatis ya~`,
          )
          return
        }

        // Stage 1: Fast-Path Direct Command/Alias Match (e.g. "!ai play Duka Last Child")
        const [firstWord, ...restTokens] = rawPrompt.split(/\s+/)
        if (firstWord && !quotedText && !mediaSource) {
          const directCmd = context.commands.get(firstWord.toLowerCase())
          if (directCmd && isAllowedPublicMenuCommand(directCmd) && directCmd.name !== 'ai') {
            const syntheticText = `${commandContext.prefix}${directCmd.name}${restTokens.length > 0 ? ` ${restTokens.join(' ')}` : ''}`
            await context.commands.dispatch({ ...commandContext.message, text: syntheticText })
            return
          }
        }

        // Stage 2: Deterministic Natural Language Command Matcher (e.g. "!ai tolong jadikan stiker")
        if (rawPrompt && !quotedText && !mediaSource) {
          const matchedNlu = matchNaturalLanguageCommand(rawPrompt, commandContext.message)
          if (matchedNlu && matchedNlu.commandName !== 'ai') {
            const targetCmd = context.commands.get(matchedNlu.commandName)
            if (targetCmd && isAllowedPublicMenuCommand(targetCmd)) {
              const syntheticText = `${commandContext.prefix}${targetCmd.name}${matchedNlu.argsText ? ` ${matchedNlu.argsText}` : ''}`
              await context.commands.dispatch({ ...commandContext.message, text: syntheticText })
              return
            }
          }
        }

        // 1A. Pemahaman media (gambar/video/file audio/dokumen, direct
        // atau quoted): cookies multimodal utama, Flash-Lite fallback
        // gambar. Permintaan edit/warna atas GAMBAR itu BUKAN tugas
        // pemahaman — lewati ke 1B/agent (flow_studio) bila agent
        // tersedia; tanpa agent jalur pemahaman tetap jalan.
        const isImageEditBypass =
          mediaSource?.classified.mediaClass === 'image' &&
          isImageEditRequestText(rawPrompt, quotedText) &&
          Boolean(getAgentService())
        if (mediaSource && !isImageEditBypass) {
          const mediaClass = mediaSource.classified.mediaClass
          if (!commandContext.whatsapp.downloadMedia) {
            await commandContext.reply(`Waduh, belum bisa ambil ${MEDIA_NOUN_ID[mediaClass]}nya nih. Coba kirim ulang ya~ 📥`)
            return
          }
          // A-H2/G1: vision tidak lewat runMemberAgent — tolak di sini
          // sebelum mengunduh/membakar token (balasan = pesan §9.2).
          if (isDailyCapReached(senderJid)) {
            await commandContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
            return
          }
          try {
            // Ack seketika (Fase 1): composing + ⏳ fire-and-forget
            // sebelum download + panggilan vision.
            void commandContext.sendPresence?.('composing').catch(() => {})
            reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '⏳')
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, mediaSource.source, {
              maxBytes: mediaClass === 'image' ? 10 * 1024 * 1024 : 20 * 1024 * 1024,
              timeoutMs: 25_000,
            })

            const prompt =
              rawPrompt ||
              (quotedText
                ? `Perhatikan ${MEDIA_NOUN_ID[mediaClass]} ini berdasarkan konteks berikut:\n"${quotedText}"`
                : undefined)
            const result = await describeMediaWithAi(prompt, {
              buffer: Buffer.from(downloaded.data),
              mimeType: downloaded.mimeType || mediaSource.classified.mimeType,
              fileName: mediaSource.descriptor?.fileName,
              mediaClass,
              userKey: senderJid,
              onUsage: recordVisionUsageFor(senderJid),
            })
            const formattedResult = formatToWhatsApp(sanitizeReply(result, commandContext.logger))
            // !vn: balasan vision juga dipaksa jadi voice note; bila
            // sintesis/kirim gagal, jatuh kembali ke balasan teks.
            let visionVoiceSent = false
            if (opts.forceVoiceNote === true && commandContext.whatsapp.sendMedia) {
              visionVoiceSent = await deliverAiVoiceReply({
                senderJid,
                remoteJid: commandContext.message.remoteJid,
                isDM: !isGroupJid(commandContext.message.remoteJid),
                formattedReply: formattedResult,
                whatsapp: commandContext.whatsapp,
                logger: commandContext.logger,
                sendPresence: commandContext.sendPresence,
                notifyFallback: async () => {
                  await commandContext.reply(VOICE_FALLBACK_NOTICE)
                },
                source: '!vn',
              })
            }
            if (!visionVoiceSent) await commandContext.reply(formattedResult)
            await appendExchangeAfterDelivery(
              memory,
              commandContext.message.remoteJid,
              senderJid,
              prompt ?? `[Kirim ${MEDIA_NOUN_ID[mediaClass]}]`,
              formattedResult,
              commandContext.logger,
            )
            reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '✅')
          } catch (error) {
            commandContext.logger.warn(
              {
                errorName: error instanceof Error ? error.name : 'UnknownError',
                errorKind: error instanceof MultimodalMediaError ? error.kind : undefined,
                mediaClass,
              },
              'ai media understanding failed',
            )
            await commandContext.reply(mediaFailureUserMessage(error, mediaClass))
            reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '❌')
          }
          return
        }

        // 1B. Text Handling (Standalone or Quoted Message Context)
        let finalPrompt = rawPrompt
        if (quotedText) {
          if (rawPrompt) {
            finalPrompt = `Rujukan pesan yang dibalas:\n"${quotedText}"\n\nInstruksi pengguna:\n${rawPrompt}`
          } else {
            finalPrompt = `Ringkas dan jelaskan inti dari pesan berikut secara singkat dalam bahasa Indonesia:\n"${quotedText}"`
          }
        }

        if (!finalPrompt) {
          await commandContext.reply(opts.forceVoiceNote === true ? vnUsage(commandContext) : usage(commandContext))
          return
        }

        if (finalPrompt.length > MAX_AI_INPUT_LENGTH) {
          await commandContext.reply(`Pertanyaannya kepanjangan nih, maksimal ${MAX_AI_INPUT_LENGTH} karakter ya~ ✍️`)
          return
        }

        // Fase 1 audit latensi: ack seketika sebelum gate/semaphore di
        // agent — composing + ⏳ fire-and-forget, tidak di-await.
        // ✅ dikirim di bawah setelah balasan benar-benar terkirim;
        // agent ditekan reaksinya lewat suppressTurnReactions.
        let streamSession: StreamingReplySession | undefined
        try {
          void commandContext.sendPresence?.('composing').catch(() => {})
          reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '⏳')
          const history = (await memory?.getHistory(commandContext.message.remoteJid, senderJid)) ?? []
          const agentSvc = getAgentService()
          // !vn / permintaan suara tidak di-stream sebagai teks: balasan
          // akhirnya voice note, teks parsial hanya akan jadi duplikat.
          const wantsVoice = opts.forceVoiceNote === true || isVoiceResponseRequested(rawPrompt)
          if (agentSvc && !wantsVoice) {
            streamSession = createStreamingReplySession(
              commandContext.whatsapp,
              commandContext.message.remoteJid,
              {
                enabled: options.streamingEditEnabled,
                throttleMs: options.streamingThrottleMs,
                maxEdits: options.streamingMaxEdits,
                sanitize: (partial) =>
                  formatToWhatsApp(sanitizeReply(partial, commandContext.logger)),
                logger: commandContext.logger,
              },
            )
          }
          let rawReply: string
          let deferredDispatches: readonly DeferredAgentDispatch[] | undefined
          if (agentSvc) {
            const agentRes = await agentSvc.runMemberAgent({
              message: commandContext.message,
              instruction: finalPrompt,
              prefix: commandContext.prefix,
              contextPolicy: getContextPolicyFor(commandContext.message.remoteJid),
              history,
              persona: options.persona,
              services: context.services,
              commands: context.commands,
              whatsapp: commandContext.whatsapp,
              suppressTurnReactions: true,
              ...(streamSession
                ? {
                    onPartialText: (partial: string, mentions: readonly string[]) =>
                      streamSession?.pushPartial(partial, mentions),
                  }
                : {}),
            })
            rawReply = agentRes.text
            deferredDispatches = agentRes.deferredDispatches
          } else {
            const personaPrompt =
              buildPersonaSystemPrompt(
                {
                  senderName: commandContext.message.pushName,
                  isGroup: isGroupJid(commandContext.message.remoteJid),
                  groupName: commandContext.message.groupName,
                },
                options.persona ?? DEFAULT_CHLONA_PERSONA,
              ) + buildPublicMenuCatalogPrompt(context, commandContext.message)

            // Fase 1 diet (T3): persona tidak lagi membawa timestamp /
            // nama pengirim — suntik header [NOW_WIB] di pesan user
            // terakhir. Hanya di argumen handler (bukan finalPrompt)
            // supaya header tidak tersimpan ke history/memory.
            const nowWibHeader = buildNowWibHeader({
              senderName: commandContext.message.pushName,
              isGroup: isGroupJid(commandContext.message.remoteJid),
              groupName: commandContext.message.groupName,
            })
            rawReply = await handler(`${nowWibHeader}\n${finalPrompt}`, {
              history,
              systemPrompt: personaPrompt,
              senderJid,
            })
          }

          // Check if the LLM routed the request to a public !menu command: [RUN_CMD: <name> <args>]
          const cmdMatch = rawReply.trim().match(/^\[RUN_CMD:\s*([a-z0-9_-]+)(?:\s+([^\]]*))?\]$/i)
          if (cmdMatch?.[1]) {
            // Routing internal tidak pernah ditampilkan sebagai parsial
            // (displayablePartialText menahannya); batalkan sesi supaya
            // tidak ada edit menyusul setelah command di-dispatch.
            streamSession?.abort()
            const cmdName = cmdMatch[1].toLowerCase()
            const cmdArgs = (cmdMatch[2] ?? '').trim()
            if (isManualOnlyTransactionIntent(`${cmdName} ${cmdArgs}`)) {
              await commandContext.reply(
                `🛡️ Demi keamanan saldo kamu, transaksi saldo tidak bisa kujalankan otomatis ya~`,
              )
              // Observabilitas STT (PR feat/stt-observability): turn
              // [RUN_CMD:] yang di-dispatch tidak pernah appendExchange —
              // balasannya tidak bisa dilacak (diagnosis 2026-12-08).
              // Rekam marker supaya turn-nya terlacak di ai-mem.
              await appendExchangeAfterDelivery(
                memory,
                commandContext.message.remoteJid,
                senderJid,
                finalPrompt,
                `${rawReply.trim()} (blocked: manual-only)`,
                commandContext.logger,
              )
              reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '✅')
              runDeferredDispatchesAfterDelivery(deferredDispatches, {
                logger: commandContext.logger,
                notifyFailure: async () => {
                  await commandContext.reply(DEFERRED_TTS_FAILURE_NOTICE)
                },
              })
              return
            }
            const targetCmd = context.commands.get(cmdName)
            if (targetCmd && isAllowedPublicMenuCommand(targetCmd) && targetCmd.name !== 'ai') {
              const syntheticText = `${commandContext.prefix}${targetCmd.name}${cmdArgs ? ` ${cmdArgs}` : ''}`
              await context.commands.dispatch({ ...commandContext.message, text: syntheticText })
              await appendExchangeAfterDelivery(
                memory,
                commandContext.message.remoteJid,
                senderJid,
                finalPrompt,
                rawReply.trim(),
                commandContext.logger,
              )
              reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '✅')
              runDeferredDispatchesAfterDelivery(deferredDispatches, {
                logger: commandContext.logger,
                notifyFailure: async () => {
                  await commandContext.reply(DEFERRED_TTS_FAILURE_NOTICE)
                },
              })
              return
            }
          }

          const formattedReply = formatToWhatsApp(sanitizeReply(rawReply, commandContext.logger))
          // Fase 1 audit latensi: delay typing buatan 300–1.200 ms
          // dihapus. Opsi eksplisit humanTypingDelayMs tetap dihormati
          // (tes/kebutuhan khusus), default tanpa delay.
          const typingDelayMs = options.humanTypingDelayMs ?? 0
          if (typingDelayMs > 0 && !streamSession?.hasSentPartial) {
            await new Promise((resolve) => setTimeout(resolve, typingDelayMs))
          }

          // !vn memaksa voice note tanpa peduli isi prompt (bahkan bila
          // prompt minta teks — paksa menang, sesuai spek !vn). !ai
          // tetap memakai deteksi isVoiceResponseRequested.
          // P1.4 (a) VN ATAU teks — bila VN berhasil terkirim, teks tidak dikirim lagi.
          let voiceReplySent = false
          if (wantsVoice && commandContext.whatsapp.sendMedia) {
            voiceReplySent = await deliverAiVoiceReply({
              senderJid,
              remoteJid: commandContext.message.remoteJid,
              isDM: !isGroupJid(commandContext.message.remoteJid),
              formattedReply,
              whatsapp: commandContext.whatsapp,
              logger: commandContext.logger,
              sendPresence: commandContext.sendPresence,
              notifyFallback: async () => {
                await commandContext.reply(VOICE_FALLBACK_NOTICE)
              },
              source: opts.forceVoiceNote === true ? '!vn' : '!ai',
            })
          }

          if (!voiceReplySent) {
            if (streamSession) {
              await streamSession.finish(formattedReply)
            } else {
              await commandContext.reply(formattedReply)
            }
          }
          // History dicatat setelah balasan terkirim, bukan sebelumnya.
          await appendExchangeAfterDelivery(
            memory,
            commandContext.message.remoteJid,
            senderJid,
            finalPrompt,
            formattedReply,
            commandContext.logger,
          )
          reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '✅')
          // Fase 3: voice note dispatch:tts menyusul async SETELAH
          // teks final terkirim (semantik !vn tidak berubah: jalur
          // wantsVoice di atas tetap VN menggantikan teks; dispatch
          // tertunda hanya ada bila model memanggil dispatch tts).
          runDeferredDispatchesAfterDelivery(deferredDispatches, {
            logger: commandContext.logger,
            notifyFailure: async () => {
              await commandContext.reply(DEFERRED_TTS_FAILURE_NOTICE)
            },
          })
        } catch (error) {
          streamSession?.abort()
          commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'AI command failed safely')
          await commandContext.reply(safeFailureMessage(error))
          reactToMessageFireAndForget(commandContext.whatsapp, commandContext.message, '❌')
        }
      }

      // 1. Omni-AI: Single entry point for general chat, contextual reply, multi-turn memory, and vision
      context.commands.register({
        name: 'ai',
        aliases: ['chlona', 'ally', 'tanya'],
        description: 'Tanya atau ngobrol bareng Chlona secara serbaguna',
        category: 'tools',
        menuOrder: 1,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => runAiTurn(commandContext),
      })

      // 1A. !vn — sama seperti !ai, tapi balasan DIPAKSA sebagai voice
      // note. Keputusan desain (lihat laporan PR): pakai ulang limit yang
      // sudah ada (limit harian G1 + cap per chat 3 / global 8) — TIDAK
      // ada kuota VN terpisah, karena belum ada mekanisme kuota VN di
      // codebase; Fish gagal -> notice fallback yang sama seperti VN
      // balasan AI (VOICE_FALLBACK_NOTICE), atau teks bila sintesis
      // gagal total. !vn tanpa teks -> hint pemakaian seperti !ai.
      // !vn juga diblokir dari agent dispatch (lihat
      // agent-dispatch-policy.ts) seperti !ai — turn AI tidak boleh
      // di-dispatch bersarang oleh agent.
      context.commands.register({
        name: 'vn',
        aliases: ['voicenote'],
        description: 'Tanya Chlona, jawabannya dikirim sebagai pesan suara',
        category: 'tools',
        menuOrder: 2,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => runAiTurn(commandContext, { forceVoiceNote: true }),
      })

      // 1C. Natural @Allybot Mention, Reply-Chain & Smart !menu Command Router
      context.events.on('message.received', async (message: CoreMessage) => {
        if (message.fromMe) return
        // P1.3 (a) in-flight dedupe — di-set sebelum await pertama.
        // Hanya bila message.id ada, supaya pesan tanpa id tidak saling menahan.
        if (message.id) {
          const mentionKey = `${message.remoteJid}::${message.id}`
          const mentionNow = Date.now()
          for (const [key, ts] of mentionInFlight) {
            if (mentionNow - ts > MENTION_IN_FLIGHT_TTL_MS) mentionInFlight.delete(key)
          }
          if (mentionInFlight.has(mentionKey)) return
          mentionInFlight.set(mentionKey, mentionNow)
        }
        const whatsapp = options.whatsapp
        if (!whatsapp) return

        const prefix = resolvePrefix(message)
        const isAudio = message.media?.kind === 'audio'
        // VN (ptt) → STT existing persis; file audio (ptt=false) →
        // pemahaman multimodal di Stage 3, bukan transkrip VN.
        const isVoiceNote = isVoiceNoteDescriptor(message.media)
        const rawText = (message.text ?? '').trim()
        if (message.media?.kind === 'image' && (!rawText || (!rawText.startsWith(prefix) && !rawText.startsWith(context.config.commandPrefix)))) {
          recordRecentImage(message)
        }
        if (!rawText && !isAudio) return

        // Ignore explicit prefixed commands (!menu, .ai, etc.) because CommandRegistry handles them
        if (rawText && (rawText.startsWith(prefix) || rawText.startsWith(context.config.commandPrefix))) {
          return
        }

        const detection = detectBotMentionOrReply(message, whatsapp)
        if (detection.mentionsBotToken && isGroupJid(message.remoteJid) && rawText) {
          const ltm = getLtmMemoryService()
          void ltm?.logWakeCorpus(
            message.remoteJid,
            message.senderJid ?? message.remoteJid,
            rawText,
            detection.triggered ? 'wake' : 'ignore',
            detection.reason,
          )
        }
        if (!detection.triggered) {
          // Fase A reaksi proaktif: pesan grup yang tidak membangunkan
          // Chlona boleh dipertimbangkan untuk satu reaksi emoji
          // spontan. Fire-and-forget sesudah keputusan wake selesai:
          // tidak menahan semaphore turn, tidak memperlambat balasan,
          // dan pesan wake tidak pernah sampai sini (ack ⏳/✅ aman).
          // Kill switch/opt-in/shadow semuanya di dalam service.
          try {
            if (isGroupJid(message.remoteJid)) void getProactiveReactionService()
              ?.consider(message, {
                mentionsBotToken: detection.mentionsBotToken,
                commandPrefixes: [prefix, context.config.commandPrefix],
              })
              .catch(() => {})
          } catch {
            // Reaksi proaktif tidak pernah menggagalkan listener.
          }
          return
        }

        const senderJid = message.senderJid ?? message.remoteJid
        // P1.3 (b) cooldown per (chat, sender) — samakan dengan !ai (3 detik).
        // Dicatat saat run dimulai; pesan wake kedua dalam 3 detik ditahan.
        const cooldownKey = `${message.remoteJid}::${senderJid}`
        const cooldownNow = Date.now()
        for (const [key, ts] of mentionCooldown) {
          if (cooldownNow - ts > MENTION_IN_FLIGHT_TTL_MS) mentionCooldown.delete(key)
        }
        const lastMentionRun = mentionCooldown.get(cooldownKey)
        if (lastMentionRun !== undefined && cooldownNow - lastMentionRun < AI_COMMAND_COOLDOWN_MS) return
        mentionCooldown.set(cooldownKey, cooldownNow)
        if (isGroupJid(message.remoteJid) && typeof context.services?.has === 'function' && context.services.has('gatekeeper')) {
          const gk = context.services.get('gatekeeper') as {
            isOwner?: (jid: string) => boolean
            getContextPolicy?: (jid: string) => string
          }
          const policy = gk.getContextPolicy?.(message.remoteJid)
          if (!gk.isOwner?.(senderJid) && (policy === 'silent' || policy === 'moderator_only')) {
            return
          }
        }

        // Guard: If user is replying to a game bubble/board or playing in an active game, do NOT hijack with AI Chlona
        if (detection.triggerKind === 'reply') {
          const quotedText = message.quotedText ?? ''
          const isQuotingChess =
            /[♟♞♝♜♛♚]/u.test(quotedText) ||
            /\b(?:catur|chess|skak|skakmat|giliran jalan|langkah terakhir|game review)\b/i.test(quotedText)

          const isQuotingMinigame =
            /\b(?:connect 4|tictactoe|tic-tac-toe|dam|checkers|koin|petak|papan)\b/i.test(quotedText)

          const chessService = context.services.has('chess')
            ? (context.services.get('chess') as any)
            : undefined

          const minigamesService = context.services.has('minigames')
            ? (context.services.get('minigames') as any)
            : undefined

          const activeGame = chessService?.getActiveGame?.(message.remoteJid)
          const isPlayerInActiveGame =
            activeGame &&
            !activeGame.gameOver &&
            senderJid &&
            (isSameJid(senderJid, activeGame.whiteJid) || isSameJid(senderJid, activeGame.blackJid))

          const isMinigameActive = minigamesService?.isMinigameMoveOrReply?.({
            chatJid: message.remoteJid,
            senderJid,
            text: message.text ?? '',
            quotedMessageId: message.quotedMessageId,
          })

          // Arcade: reply ke bubble game saat sesi aktif harus diam — AI
          // tidak boleh membajak permainan (lihat ArcadeService.
          // shouldSilenceAiReply). Input game sendiri tetap jalan lewat
          // router Arcade; yang dibungkam hanya jalur AI ini.
          const arcadeService = context.services.has('arcade')
            ? (context.services.get('arcade') as any)
            : undefined

          const isArcadeReplySilenced = arcadeService?.shouldSilenceAiReply?.({
            chatJid: message.remoteJid,
            senderJid,
          })

          if (isQuotingChess || isPlayerInActiveGame || isQuotingMinigame || isMinigameActive || isArcadeReplySilenced) {
            return
          }
        }

        let instruction = detection.cleanText
        const memory = getMemoryService()

        const sendPresence = async (presence: 'composing' | 'recording' | 'paused') => {
          try {
            if (whatsapp.sendPresenceUpdate) {
              await whatsapp.sendPresenceUpdate(message.remoteJid, presence)
            }
          } catch {
            // fail-soft
          }
        }

        if (isVoiceNote && whatsapp.downloadMedia) {
          void sendPresence('composing')
          // P0 STT guardrails (audit 2026-12-08): semua pagar dicek SEBELUM
          // download/transkrip, supaya CPU tidak terbakar untuk VN yang
          // ujung-ujungnya ditolak.
          try {
            checkSttPreconditions({
              durationSeconds: message.media?.durationSeconds,
              sizeBytes: message.media?.sizeBytes,
              isDailyCapReached: () => isDailyCapReached(senderJid),
            })
          } catch (err) {
            if (err instanceof SttTooLongError) {
              context.logger.warn(
                { reason: 'too-long', chat: message.remoteJid, sender: senderJid, durationSeconds: message.media?.durationSeconds },
                'stt guardrail rejected voice note',
              )
              await whatsapp.sendText(message.remoteJid, 'VN-nya kepanjangan nih (maks 60 detik), coba potong atau ketik aja ya~')
              return
            }
            if (err instanceof SttDailyCapError) {
              context.logger.warn(
                { reason: 'daily-cap', chat: message.remoteJid, sender: senderJid },
                'stt guardrail rejected voice note',
              )
              await whatsapp.sendText(message.remoteJid, DAILY_USAGE_LIMIT_MESSAGE)
              return
            }
            throw err
          }
          // Semaphore STT 1 slot (pola G2): penuh → tolak jujur, BUKAN
          // antrean. Slot dipegang selama download + transkrip.
          const releaseSttSlot = tryAcquireSttSlot()
          if (!releaseSttSlot) {
            context.logger.warn(
              { reason: 'busy', chat: message.remoteJid, sender: senderJid },
              'stt guardrail rejected voice note',
            )
            await whatsapp.sendText(message.remoteJid, 'Lagi mendengarkan VN lain nih, coba sebentar lagi ya~')
            return
          }
          try {
            const downloaded = await whatsapp.downloadMedia(message, 'direct', {
              maxBytes: 15 * 1024 * 1024,
              // Jujur soal timeout: downloadMedia men-clamp ke
              // MEDIA_DOWNLOAD_TIMEOUT_MS (20 dtk) — permintaan 30 dtk
              // tidak pernah berlaku.
              timeoutMs: 20_000,
            })
            // R2 (PR #52): teruskan durasi VN supaya transcribeAudioBuffer
            // bisa menilai "transkrip mencurigakan" (terlalu sedikit kata
            // untuk durasinya). Opsional — bila kosong, kriteria itu dilewati.
            const transcript = await transcribeAudioBuffer(Buffer.from(downloaded.data), {
              durationSeconds: message.media?.durationSeconds,
            })
            if (transcript && transcript.length > 0) {
              instruction = transcript
            } else {
              await whatsapp.sendText(message.remoteJid, 'Suara di pesan suaramu kurang jelas nih, bisa tolong diulangi lagi? 🎙️😅')
              return
            }
          } catch (err) {
            context.logger.warn({ err }, 'failed to transcribe voice note in mention handler')
            await whatsapp.sendText(message.remoteJid, 'Waduh, gagal mendengarkan pesan suara kamu nih. Coba lagi ya~ 🎙️')
            return
          } finally {
            releaseSttSlot()
          }
        }

        // If user just tagged @Chlona with no text and no media
        if (!instruction && !extractMediaSourceFromMessage(message)) {
          await whatsapp.sendText(
            message.remoteJid,
            `Halo${message.pushName ? ` *${message.pushName}*` : ''}! 👋 Ada yang bisa kubantu? Kamu bisa langsung ngobrol sama aku atau minta jalankan fitur (contoh: *Chlona play Duka Last Child* atau kirim foto sambil ketik *Chlona ubah jadi stiker*).`,
          )
          return
        }

        // Reset memory via Chlona reset
        if (/^(?:reset|clear|reset\s+ingatan|lupakan\s+obrolan)$/i.test(instruction)) {
          await memory?.clearHistory(message.remoteJid, senderJid)
          await whatsapp.sendText(message.remoteJid, '🧹 Oke, ingatan obrolan kita udah kuhapus ya. Mau bahas apa nih sekarang?')
          return
        }

        // Guardrail: blokir eksekusi otomatis transaksi saldo (transfer/bank/pajak)
        if (isManualOnlyTransactionIntent(instruction)) {
          await whatsapp.sendText(
            message.remoteJid,
            `🛡️ Demi keamanan saldo kamu, transaksi seperti transfer, bank, atau pembayaran pajak tidak bisa kujalankan otomatis ya~`,
          )
          return
        }

        // Stage 1: Fast-Path Direct Command/Alias Match (e.g. "@Chlona play Duka Last Child")
        const [firstWord, ...restTokens] = instruction.split(/\s+/)
        if (firstWord) {
          const directCmd = context.commands.get(firstWord.toLowerCase())
          if (directCmd && isAllowedPublicMenuCommand(directCmd)) {
            const syntheticText = `${prefix}${directCmd.name}${restTokens.length > 0 ? ` ${restTokens.join(' ')}` : ''}`
            await context.commands.dispatch({ ...message, text: syntheticText })
            return
          }
        }

        // Stage 2: Deterministic Natural Language Command Matcher (0ms)
        const matchedNlu = matchNaturalLanguageCommand(instruction, message)
        if (matchedNlu) {
          const targetCmd = context.commands.get(matchedNlu.commandName)
          if (targetCmd && isAllowedPublicMenuCommand(targetCmd)) {
            const syntheticText = `${prefix}${targetCmd.name}${matchedNlu.argsText ? ` ${matchedNlu.argsText}` : ''}`
            await context.commands.dispatch({ ...message, text: syntheticText })
            return
          }
        }

        // Wrap LLM, Vision, and Conversational synthesis in active composing presence + heartbeat.
        // Fase 1 audit latensi: composing seketika, fire-and-forget —
        // tidak di-await sebelum kerja AI dimulai.
        void sendPresence('composing')
        const presenceHeartbeat = setInterval(() => {
          void sendPresence('composing')
        }, 8_000)

        let streamSession: StreamingReplySession | undefined
        let ackSent = false
        try {
          // Stage 3: Pemahaman media pada mention (gambar/video/file
          // audio/dokumen, direct atau quoted): cookies multimodal
          // utama, Flash-Lite fallback gambar. Permintaan edit/warna
          // atas GAMBAR bukan tugas pemahaman — jatuh ke Stage 4/agent
          // (flow_studio) bila agent tersedia.
          const mediaSource = extractMediaSourceFromMessage(message)
          const isImageEditBypass =
            mediaSource?.classified.mediaClass === 'image' &&
            isImageEditRequestText(instruction, message.quotedText) &&
            Boolean(getAgentService())
          if (mediaSource && whatsapp.downloadMedia && !isImageEditBypass) {
            const mediaClass = mediaSource.classified.mediaClass
            // A-H2/G1: lihat catatan di 1A — tolak sebelum mengunduh/
            // membakar token; pesan §9.2 via sendText.
            if (isDailyCapReached(senderJid)) {
              await whatsapp.sendText(message.remoteJid, DAILY_USAGE_LIMIT_MESSAGE)
              return
            }
            try {
              const downloaded = await whatsapp.downloadMedia(message, mediaSource.source, {
                maxBytes: mediaClass === 'image' ? 10 * 1024 * 1024 : 20 * 1024 * 1024,
                timeoutMs: 25_000,
              })
              const mediaPrompt =
                instruction ||
                (message.quotedText
                  ? `Perhatikan ${MEDIA_NOUN_ID[mediaClass]} ini berdasarkan konteks: "${message.quotedText}"`
                  : undefined)
              const result = await describeMediaWithAi(mediaPrompt, {
                buffer: Buffer.from(downloaded.data),
                mimeType: downloaded.mimeType || mediaSource.classified.mimeType,
                fileName: mediaSource.descriptor?.fileName,
                mediaClass,
                userKey: senderJid,
                onUsage: recordVisionUsageFor(senderJid),
              })
              const formattedResult = formatToWhatsApp(sanitizeReply(result, context.logger))
              await whatsapp.sendText(message.remoteJid, formattedResult)
              await appendExchangeAfterDelivery(
                memory,
                message.remoteJid,
                senderJid,
                mediaPrompt ?? `[${MEDIA_NOUN_ID[mediaClass]}]`,
                formattedResult,
                context.logger,
              )
            } catch (error) {
              context.logger.warn(
                {
                  errorName: error instanceof Error ? error.name : 'UnknownError',
                  errorKind: error instanceof MultimodalMediaError ? error.kind : undefined,
                  mediaClass,
                },
                'mention media understanding failed',
              )
              await whatsapp.sendText(message.remoteJid, mediaFailureUserMessage(error, mediaClass))
            }
            return
          }

          // Stage 4: Single-Call Conversational Persona + LLM-Driven Tool & Moderation Router
          const boundedInstruction = instruction.slice(0, MAX_AI_INPUT_LENGTH)
          const promptWithQuote =
            message.quotedText && detection.triggerKind === 'mention'
              ? `Rujukan pesan yang dibalas:\n"${message.quotedText.trim()}"\n\nPesan pengguna:\n${boundedInstruction}`
              : boundedInstruction

          // Fase 1 audit latensi: ack ⏳ seketika di awal turn AI
          // (sebelum gate/semaphore agent); ✅ setelah balasan
          // terkirim di bawah, agent ditekan reaksinya.
          reactToMessageFireAndForget(whatsapp, message, '⏳')
          ackSent = true
          const history = (await memory?.getHistory(message.remoteJid, senderJid)) ?? []
          const agentSvc = getAgentService()
          const wantsVoice = isVoiceResponseRequested(boundedInstruction, isVoiceNote)
          if (agentSvc && !wantsVoice) {
            streamSession = createStreamingReplySession(whatsapp, message.remoteJid, {
              enabled: options.streamingEditEnabled,
              throttleMs: options.streamingThrottleMs,
              maxEdits: options.streamingMaxEdits,
              useMentions: true,
              sanitize: (partial) => formatToWhatsApp(sanitizeReply(partial, context.logger)),
              logger: context.logger,
            })
          }
          let rawReply: string
          let agentMentions: readonly string[] = []
          let deferredDispatches: readonly DeferredAgentDispatch[] | undefined
          if (agentSvc) {
            const agentRes = await agentSvc.runMemberAgent({
              message,
              instruction: promptWithQuote.slice(0, MAX_AI_INPUT_LENGTH),
              prefix,
              contextPolicy: getContextPolicyFor(message.remoteJid),
              history,
              persona: options.persona,
              services: context.services,
              commands: context.commands,
              whatsapp,
              botOwnerJid: context.config.botOwnerJid,
              suppressTurnReactions: true,
              ...(streamSession
                ? {
                    onPartialText: (partial: string, mentions: readonly string[]) =>
                      streamSession?.pushPartial(partial, mentions),
                  }
                : {}),
            })
            rawReply = agentRes.text
            agentMentions = agentRes.mentions ?? []
            deferredDispatches = agentRes.deferredDispatches
          } else {
            const personaPrompt =
              buildPersonaSystemPrompt(
                {
                  senderName: message.pushName,
                  isGroup: isGroupJid(message.remoteJid),
                  groupName: message.groupName,
                },
                options.persona ?? DEFAULT_CHLONA_PERSONA,
              ) + buildPublicMenuCatalogPrompt(context, message)

            // Fase 1 diet (T3): lihat catatan di atas (jalur mention) —
            // header [NOW_WIB] hanya di argumen handler, bukan di
            // promptWithQuote, supaya tidak tersimpan ke history/memory.
            const nowWibHeader = buildNowWibHeader({
              senderName: message.pushName,
              isGroup: isGroupJid(message.remoteJid),
              groupName: message.groupName,
            })
            rawReply = await handler(`${nowWibHeader}\n${promptWithQuote.slice(0, MAX_AI_INPUT_LENGTH)}`, {
              history,
              systemPrompt: personaPrompt,
              senderJid,
            })
          }

          // Check if the LLM routed the request to a public !menu command: [RUN_CMD: <name> <args>]
          const cmdMatch = rawReply.trim().match(/^\[RUN_CMD:\s*([a-z0-9_-]+)(?:\s+([^\]]*))?\]$/i)
          if (cmdMatch?.[1]) {
            streamSession?.abort()
            const cmdName = cmdMatch[1].toLowerCase()
            const cmdArgs = (cmdMatch[2] ?? '').trim()
            if (isManualOnlyTransactionIntent(`${cmdName} ${cmdArgs}`)) {
              await whatsapp.sendText(
                message.remoteJid,
                `🛡️ Demi keamanan saldo kamu, transaksi saldo tidak bisa kujalankan otomatis ya~`,
              )
              // Observabilitas STT (PR feat/stt-observability): turn
              // [RUN_CMD:] yang di-dispatch tidak pernah appendExchange —
              // balasannya tidak bisa dilacak (diagnosis 2026-12-08).
              // Rekam marker supaya turn-nya terlacak di ai-mem.
              await appendExchangeAfterDelivery(
                memory,
                message.remoteJid,
                senderJid,
                boundedInstruction,
                `${rawReply.trim()} (blocked: manual-only)`,
                context.logger,
              )
              reactToMessageFireAndForget(whatsapp, message, '✅')
              runDeferredDispatchesAfterDelivery(deferredDispatches, {
                logger: context.logger,
                notifyFailure: async () => {
                  await whatsapp.sendText(message.remoteJid, DEFERRED_TTS_FAILURE_NOTICE)
                },
              })
              return
            }
            const targetCmd = context.commands.get(cmdName)
            if (targetCmd && isAllowedPublicMenuCommand(targetCmd)) {
              const syntheticText = `${prefix}${targetCmd.name}${cmdArgs ? ` ${cmdArgs}` : ''}`
              await context.commands.dispatch({ ...message, text: syntheticText })
              await appendExchangeAfterDelivery(
                memory,
                message.remoteJid,
                senderJid,
                boundedInstruction,
                rawReply.trim(),
                context.logger,
              )
              reactToMessageFireAndForget(whatsapp, message, '✅')
              runDeferredDispatchesAfterDelivery(deferredDispatches, {
                logger: context.logger,
                notifyFailure: async () => {
                  await whatsapp.sendText(message.remoteJid, DEFERRED_TTS_FAILURE_NOTICE)
                },
              })
              return
            }
          }

          const formattedReply = formatToWhatsApp(sanitizeReply(rawReply, context.logger))
          // Fase 1 audit latensi: delay typing buatan dihapus; opsi
          // eksplisit humanTypingDelayMs tetap dihormati.
          const typingDelayMs = options.humanTypingDelayMs ?? 0
          if (typingDelayMs > 0 && !streamSession?.hasSentPartial) {
            await new Promise((resolve) => setTimeout(resolve, typingDelayMs))
          }

          // P1.4 (a) VN ATAU teks — bila VN berhasil terkirim, teks tidak dikirim lagi.
          let voiceReplySent = false
          if (wantsVoice && whatsapp.sendMedia) {
            // Speech director hanya untuk voice note balasan AI (lihat
            // deliverAiVoiceReply di atas). !tts tetap literal.
            voiceReplySent = await deliverAiVoiceReply({
              senderJid,
              remoteJid: message.remoteJid,
              isDM: !isGroupJid(message.remoteJid),
              formattedReply,
              whatsapp,
              logger: context.logger,
              sendPresence,
              notifyFallback: async () => {
                await whatsapp.sendText(message.remoteJid, VOICE_FALLBACK_NOTICE).catch(() => {})
              },
              source: 'mention',
            })
          }

          if (!voiceReplySent) {
            if (streamSession) {
              await streamSession.finish(formattedReply, { mentions: agentMentions })
            } else {
              await whatsapp.sendText(
                message.remoteJid,
                formattedReply,
                agentMentions.length > 0 ? { mentions: [...agentMentions] } : undefined,
              )
            }
          }
          // History dicatat setelah balasan terkirim, bukan sebelumnya.
          await appendExchangeAfterDelivery(
            memory,
            message.remoteJid,
            senderJid,
            boundedInstruction,
            formattedReply,
            context.logger,
          )
          reactToMessageFireAndForget(whatsapp, message, '✅')
          // Fase 3: voice note dispatch:tts menyusul async SETELAH
          // teks final terkirim (semantik VN-menggantikan-teks di
          // jalur wantsVoice tidak berubah).
          runDeferredDispatchesAfterDelivery(deferredDispatches, {
            logger: context.logger,
            notifyFailure: async () => {
              await whatsapp.sendText(message.remoteJid, DEFERRED_TTS_FAILURE_NOTICE)
            },
          })
        } catch (error) {
          streamSession?.abort()
          const failure = describeAiError(error)
          context.logger.warn(
            { errorName: failure.name, ...(failure.status !== undefined ? { status: failure.status } : {}), messageSnippet: failure.messageSnippet },
            'AI mention handler failed safely',
          )
          await whatsapp.sendText(message.remoteJid, safeFailureMessage(error)).catch(() => {})
          if (ackSent) reactToMessageFireAndForget(whatsapp, message, '❌')
        } finally {
          clearInterval(presenceHeartbeat)
          await sendPresence('paused')
        }
      })

      // 2. Shortcut: Translate
      context.commands.register({
        name: 'translate',
        aliases: ['terjemah', 'trans'],
        description: 'Terjemahkan teks yang kamu kirim secara langsung',
        category: 'tools',
        hidden: true,
        menuOrder: 2,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const input = pipeInput(commandContext)
          if (!input || input.target.length > 40 || input.text.length > MAX_AI_INPUT_LENGTH - 120) {
            await commandContext.reply(`Format: ${commandContext.prefix}translate <bahasa> | <teks>\nContoh: ${commandContext.prefix}translate Inggris | Selamat datang di grup.`)
            return
          }
          try {
            const response = await handler(`Terjemahkan teks berikut ke bahasa ${input.target}. Pertahankan makna dan jangan menambahkan penjelasan:\n${input.text}`, { senderJid: commandContext.message.senderJid ?? commandContext.message.remoteJid })
            await commandContext.reply(frameTools('Terjemahan', `🌐 *Terjemahan*\n${formatToWhatsApp(sanitizeReply(response, commandContext.logger))}`))
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'translate command failed safely')
            await commandContext.reply(safeFailureMessage(error))
          }
        },
      })

      // 3. Shortcut: Summarize
      context.commands.register({
        name: 'summarize',
        aliases: ['ringkas'],
        description: 'Ringkas teks yang kamu kirim secara langsung',
        category: 'tools',
        hidden: true,
        menuOrder: 3,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const text = commandContext.message.quotedText?.trim() || commandContext.args.join(' ').trim()
          if (!text || text.length > MAX_AI_INPUT_LENGTH) {
            await commandContext.reply(`Format: ${commandContext.prefix}summarize <teks>\nContoh: ${commandContext.prefix}summarize [tempel teks di sini]`)
            return
          }
          try {
            const response = await handler(`Ringkas teks berikut menjadi beberapa kalimat singkat dalam bahasa Indonesia. Jangan menambahkan fakta baru:\n${text}`, { senderJid: commandContext.message.senderJid ?? commandContext.message.remoteJid })
            await commandContext.reply(frameTools('Ringkasan', `📝 *Ringkasan*\n${formatToWhatsApp(sanitizeReply(response, commandContext.logger))}`))
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'summarize command failed safely')
            await commandContext.reply(safeFailureMessage(error))
          }
        },
      })

      // 4. AI Detection
      context.commands.register({
        name: 'aidetection',
        aliases: ['deteksiai', 'aidetect'],
        description: 'Deteksi teks AI via reply message atau teks input',
        category: 'tools',
        hidden: true,
        menuOrder: 4,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const text = commandContext.message.quotedText ?? commandContext.args.join(' ').trim()
          if (!text) {
            await commandContext.reply(`Format: ${commandContext.prefix}aidetection <teks>\nAtau reply pesan lalu ketik ${commandContext.prefix}aidetection`)
            return
          }
          if (text.length > MAX_AI_INPUT_LENGTH) {
            await commandContext.reply(`Teksnya kepanjangan nih, maksimal ${MAX_AI_INPUT_LENGTH} karakter ya~ ✍️`)
            return
          }
          try {
            const response = await handler(`Analisis teks berikut dan tentukan apakah ditulis oleh AI atau manusia. Berikan skor kepercayaan 0-100% dan alasan singkat:\n\n${text}`, { senderJid: commandContext.message.senderJid ?? commandContext.message.remoteJid })
            await commandContext.reply(frameTools('AI Detection', `🔍 *AI Detection*\n${formatToWhatsApp(sanitizeReply(response, commandContext.logger))}`))
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'AI detection failed safely')
            await commandContext.reply(safeFailureMessage(error))
          }
        },
      })

      // 5. Text-to-Speech (Natural Chlona Voice via Fish Audio + PTT Waveform)
      context.commands.register({
        name: 'tts',
        aliases: ['suara'],
        description: 'Ubah teks menjadi pesan suara alami Chlona',
        category: 'tools',
        menuOrder: 5,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const text = commandContext.args.join(' ').trim()
          if (!text) {
            await commandContext.reply(`Format: ${commandContext.prefix}tts <teks>\nContoh: ${commandContext.prefix}tts Halo, selamat pagi`)
            return
          }
          if (text.length > 500) {
            await commandContext.reply('Teksnya kepanjangan buat pesan suara nih, maksimal 500 karakter ya~ 🎙️')
            return
          }
          // Bucket tts_vn: satu hitungan dengan VN balasan AI.
          const quotaService = getQuotaService()
          const senderJid = commandContext.message.senderJid ?? commandContext.message.remoteJid
          const reservation = quotaService?.reserveQuota(senderJid, 'tts_vn')
          if (reservation && !reservation.ok) {
            await commandContext.reply(formatQuotaLimitMessage('tts_vn', reservation, commandContext.prefix))
            return
          }
          try {
            const speech = await synthesizeNaturalSpeech(text, { logger: commandContext.logger })
            if (commandContext.whatsapp.sendMedia) {
              await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
                kind: 'audio',
                data: speech.audioData,
                mimeType: speech.mimeType,
                waveform: speech.waveform,
                durationSeconds: speech.durationSeconds,
                ptt: true,
              })
              quotaService?.commitQuota(senderJid, 'tts_vn')
              if (speech.provider === 'google') {
                try {
                  await commandContext.reply(VOICE_FALLBACK_NOTICE)
                } catch {}
              }
            } else {
              quotaService?.refundQuota(senderJid, 'tts_vn')
              await commandContext.reply('Pesan suara belum bisa kekirim nih, coba lagi nanti ya~ 🎙️')
            }
          } catch (error) {
            quotaService?.refundQuota(senderJid, 'tts_vn')
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'tts command failed')
            await commandContext.reply('Gagal bikin pesan suara nih, coba kalimat lain ya~ 😅')
          }
        },
      })

      // 6. Unified Image Generator (!img — T2I, I2I & Multi-Image up to 4)
      context.commands.register({
        name: 'img',
        aliases: [
          'text2img', 'draw', 'buatgambar', 't2i',
          'anime', 'animeart', 'logo', 'vectorlogo',
          'i2i', 'editgambar', 'bgchange', 'gantibg',
          'restore', 'jernihkan', 'cosplay', 'charedit',
          'remix', 'blendimage',
        ],
        description: 'Membuat atau mengedit gambar dari teks maupun hingga 4 foto referensi',
        category: 'tools',
        scope: 'both',
        menuOrder: 6,
        cooldownMs: 5_000,
        handler: async (commandContext) => {
          const invoked = (commandContext.commandName || 'img').toLowerCase()
          const raw = commandContext.args.join(' ').trim()
          // Opsi terstruktur dari tool flow_studio (agent): aspectRatio/
          // transparent + penanda prompt sudah disusun agent. Dispatch
          // user biasa tidak membawanya — perilaku lama utuh.
          const agentImage = commandContext.dispatchOptions?.image
          const actorKey = `${commandContext.message.remoteJid}::${commandContext.message.senderJid ?? commandContext.message.remoteJid}`
          const hasImage = Boolean(extractImageSource(commandContext)) || hasFreshStagedImage(actorKey)

          if (hasImage && commandContext.whatsapp.downloadMedia) {
            if (raw.length > FLOW_STUDIO_PROMPT_MAX_CHARS) {
              await commandContext.reply(`❌ Belum berhasil\nDeskripsi terlalu panjang. Maksimal ${FLOW_STUDIO_PROMPT_MAX_CHARS} karakter.`)
              return
            }

            const needsText = invoked === 'bgchange' || invoked === 'gantibg' || invoked === 'cosplay' || invoked === 'charedit'
            if (needsText && !raw) {
              await commandContext.reply(
                `❌ Belum berhasil\nFormat perintah:\nKirim atau balas gambar dengan:\n${commandContext.prefix}img <instruksi perubahan>`,
              )
              return
            }

            // G1 (P1): !img ikut limit harian AI — tolak sebelum memanggil
            // provider gambar, sama seperti !img2text/!ocr. Pesan penolakan
            // = DAILY_USAGE_LIMIT_MESSAGE (tanpa detail internal).
            if (isDailyCapReached(commandContext.message.senderJid ?? commandContext.message.remoteJid)) {
              await commandContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
              return
            }

            // Bucket ai_image: buat + edit satu hitungan yang sama.
            const quotaService = getQuotaService()
            const senderJid = commandContext.message.senderJid ?? commandContext.message.remoteJid
            const reservation = quotaService?.reserveQuota(senderJid, 'ai_image')
            if (reservation && !reservation.ok) {
              await commandContext.reply(formatQuotaLimitMessage('ai_image', reservation, commandContext.prefix))
              return
            }

            await commandContext.react('⏳')
            await commandContext.reply('⏳ Sedang diproses\nGambar sedang diproses.')

            try {
              const imageBuffers = await collectImageBuffers(commandContext)
              if (imageBuffers.length === 0) throw new Error('NO_IMAGE')

              let promptText = raw || 'Enhance and refine the image while preserving details'
              let negativePrompt: string | undefined

              if (invoked === 'bgchange' || invoked === 'gantibg') {
                const w = buildBgChangePrompt(raw)
                promptText = w.prompt
                negativePrompt = w.negativePrompt
              } else if (invoked === 'restore' || invoked === 'jernihkan') {
                const w = buildRestorePrompt()
                promptText = w.prompt
                negativePrompt = w.negativePrompt
              } else if (invoked === 'cosplay' || invoked === 'charedit') {
                const w = buildCosplayPrompt(raw)
                promptText = w.prompt
                negativePrompt = w.negativePrompt
              } else if (invoked === 'remix' || invoked === 'blendimage') {
                const w = buildRemixPrompt(raw || 'artistic digital painting')
                promptText = w.prompt
                negativePrompt = w.negativePrompt
              } else if (agentImage) {
                // Prompt agent sudah memuat elemen yang diubah + sisanya
                // tetap persis; wrapper generik (identitas/fotorealistik)
                // justru bertabrakan dengan cutout/stiker/gabung referensi.
              } else {
                const w = buildI2iPrompt(promptText)
                promptText = w.prompt
                negativePrompt = w.negativePrompt
              }

              const result = await generateImageWithAi(promptText, {
                imageBuffer: imageBuffers[0],
                imageBuffers,
                negativePrompt,
                aspectRatio: agentImage?.aspectRatio,
                transparent: agentImage?.transparent,
                preservePrompt: Boolean(agentImage),
                userKey: commandContext.message.senderJid ?? commandContext.message.remoteJid,
              })

              // G1 (P1): catat pemakaian sebagai baris log — provider
              // gambar (Flow/9Router) tidak mengembalikan pemakaian token,
              // jadi tidak ada angka token yang bisa dicatat (lihat PR).
              commandContext.logger.info({ source: result.source, refs: imageBuffers.length }, '[img] generated')

              if (commandContext.whatsapp.sendMedia || commandContext.whatsapp.sendMediaAlbum) {
                await deliverGeneratedImages(commandContext, result, mediaCaption('Gambar AI', ['✅ Berhasil', 'Gambar selesai diproses.']))
                quotaService?.commitQuota(senderJid, 'ai_image')
                await commandContext.react('✅')
              } else {
                quotaService?.refundQuota(senderJid, 'ai_image')
              }
            } catch (error) {
              quotaService?.refundQuota(senderJid, 'ai_image')
              commandContext.logger.warn(
                {
                  err: error,
                  errorName: error instanceof Error ? error.name : 'UnknownError',
                  errorFrames: safeErrorFrames(error),
                  errorKind: (error as { imageErrorKind?: unknown } | null)?.imageErrorKind,
                },
                'img i2i failed',
              )
              await commandContext.react('❌')
              await commandContext.reply(imgFailureUserMessage(error, 'i2i'))
            }
            return
          }

          if (!raw || raw.length < 3) {
            await commandContext.reply(
              '❌ Belum berhasil\nFormat perintah:\n' +
              `• ${commandContext.prefix}img <deskripsi> (teks ke gambar)\n` +
              `• Kirim/balas 1-4 gambar dengan ${commandContext.prefix}img <instruksi> (edit/gabung gambar)\n\n` +
              `Contoh:\n${commandContext.prefix}img kucing kecil memakai topi jerami di pantai`,
            )
            return
          }

          if (raw.length > FLOW_STUDIO_PROMPT_MAX_CHARS) {
            await commandContext.reply(`❌ Belum berhasil\nDeskripsi terlalu panjang. Maksimal ${FLOW_STUDIO_PROMPT_MAX_CHARS} karakter.`)
            return
          }

          // G1 (P1): !img ikut limit harian AI — tolak sebelum memanggil
          // provider gambar (lihat catatan di cabang i2i di atas).
          if (isDailyCapReached(commandContext.message.senderJid ?? commandContext.message.remoteJid)) {
            await commandContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
            return
          }

          // Bucket ai_image yang sama dengan cabang edit di atas.
          const quotaService = getQuotaService()
          const senderJid = commandContext.message.senderJid ?? commandContext.message.remoteJid
          const reservation = quotaService?.reserveQuota(senderJid, 'ai_image')
          if (reservation && !reservation.ok) {
            await commandContext.reply(formatQuotaLimitMessage('ai_image', reservation, commandContext.prefix))
            return
          }

          let finalPrompt = raw
          let negativePrompt: string | undefined

          if (agentImage) {
            // Prompt agent sudah final (lihat catatan agentImage di atas).
          } else if (invoked === 'anime' || invoked === 'animeart') {
            const w = buildAnimePrompt(raw)
            finalPrompt = w.prompt
            negativePrompt = w.negativePrompt
          } else if (invoked === 'logo' || invoked === 'vectorlogo') {
            const parts = raw.split('|').map((s) => s.trim()).filter(Boolean)
            const w = buildLogoPrompt(parts[0] || raw, parts[1] || 'modern clean branding')
            finalPrompt = w.prompt
            negativePrompt = w.negativePrompt
          }

          await commandContext.react('⏳')
          await commandContext.reply('⏳ Sedang diproses\nGambar sedang dibuat.')

          try {
            const result = await generateImageWithAi(finalPrompt, {
              negativePrompt,
              aspectRatio: agentImage?.aspectRatio,
              transparent: agentImage?.transparent,
              preservePrompt: Boolean(agentImage),
              userKey: commandContext.message.senderJid ?? commandContext.message.remoteJid,
            })
            commandContext.logger.info({ source: result.source }, '[img] generated')
            if (commandContext.whatsapp.sendMedia || commandContext.whatsapp.sendMediaAlbum) {
              await deliverGeneratedImages(commandContext, result, mediaCaption('Gambar AI', ['✅ Berhasil', 'Gambar selesai dibuat.']))
              quotaService?.commitQuota(senderJid, 'ai_image')
              await commandContext.react('✅')
            } else {
              quotaService?.refundQuota(senderJid, 'ai_image')
            }
          } catch (error) {
            quotaService?.refundQuota(senderJid, 'ai_image')
            commandContext.logger.warn(
              {
                err: error,
                errorName: error instanceof Error ? error.name : 'UnknownError',
                errorFrames: safeErrorFrames(error),
                errorKind: (error as { imageErrorKind?: unknown } | null)?.imageErrorKind,
              },
              'img t2i failed',
            )
            await commandContext.react('❌')
            await commandContext.reply(imgFailureUserMessage(error, 't2i'))
          }
        },
      })

      // 7. Vision Description: img2text
      context.commands.register({
        name: 'img2text',
        aliases: ['deskripsigambar'],
        description: 'Deskripsikan isi gambar menggunakan AI',
        category: 'tools',
        hidden: true,
        menuOrder: 7,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = extractImageSource(commandContext)

          if (!selected) {
            await commandContext.reply(`Kirim gambar dengan caption ${commandContext.prefix}img2text [opsional: instruksi], atau balas gambar lalu ketik ${commandContext.prefix}img2text.`)
            return
          }

          if (!commandContext.whatsapp.downloadMedia) {
            await commandContext.reply('Waduh, belum bisa ambil gambarnya nih. Coba kirim ulang ya~ 📥')
            return
          }

          // A-H2/G1: lihat catatan di 1A (!ai vision).
          if (isDailyCapReached(commandContext.message.senderJid ?? commandContext.message.remoteJid)) {
            await commandContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
            return
          }

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: 10 * 1024 * 1024,
              timeoutMs: 25_000,
            })
            const base64 = Buffer.from(downloaded.data).toString('base64')
            const mime = downloaded.mimeType || 'image/jpeg'
            const dataUrl = `data:${mime};base64,${base64}`

            const prompt = commandContext.args.join(' ').trim() || undefined
            const result = await describeImageWithAi(dataUrl, prompt, {
              onUsage: recordVisionUsageFor(commandContext.message.senderJid ?? commandContext.message.remoteJid),
              userKey: commandContext.message.senderJid ?? commandContext.message.remoteJid,
            })
            const sanitizedResult = sanitizeModelResult(result, commandContext.logger)
            await replyStructured(
              commandContext,
              { kind: 'ai', title: 'Analisis Gambar', emoji: '🔍', text: result },
              frameTools('Analisis Gambar', `🤖 *Analisis Gambar (AI Vision):*\n\n${sanitizedResult}`),
            )
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'img2text command failed')
            await commandContext.reply('Gambarnya kurang jelas nih, coba kirim foto yang lebih terang ya~ 🔍📷')
          }
        },
      })

      // 8. OCR: Extract text from image via Multimodal AI
      context.commands.register({
        name: 'ocr',
        description: 'Ekstrak teks dari gambar secara presisi menggunakan AI Vision',
        category: 'tools',
        hidden: true,
        menuOrder: 8,
        cooldownMs: AI_COMMAND_COOLDOWN_MS,
        handler: async (commandContext) => {
          const selected = extractImageSource(commandContext)

          if (!selected) {
            await commandContext.reply(`Balas gambar lalu ketik ${commandContext.prefix}ocr, atau kirim gambar dengan caption ${commandContext.prefix}ocr.`)
            return
          }

          if (!commandContext.whatsapp.downloadMedia) {
            await commandContext.reply('Waduh, belum bisa ambil gambarnya nih. Coba kirim ulang ya~ 📥')
            return
          }

          // A-H2/G1: lihat catatan di 1A (!ai vision).
          if (isDailyCapReached(commandContext.message.senderJid ?? commandContext.message.remoteJid)) {
            await commandContext.reply(DAILY_USAGE_LIMIT_MESSAGE)
            return
          }

          try {
            const downloaded = await commandContext.whatsapp.downloadMedia(commandContext.message, selected.source, {
              maxBytes: 10 * 1024 * 1024,
              timeoutMs: 25_000,
            })
            const base64 = Buffer.from(downloaded.data).toString('base64')
            const mime = downloaded.mimeType || 'image/jpeg'
            const dataUrl = `data:${mime};base64,${base64}`

            const result = await describeImageWithAi(
              dataUrl,
              'Ekstrak dan salin seluruh teks yang tertulis di dalam gambar ini secara presisi dan lengkap. Tuliskan ulang teksnya saja tanpa basa-basi atau analisis visual.',
              {
                maxTokens: 1_200,
                onUsage: recordVisionUsageFor(commandContext.message.senderJid ?? commandContext.message.remoteJid),
                userKey: commandContext.message.senderJid ?? commandContext.message.remoteJid,
              },
            )
            const sanitizedResult = sanitizeModelResult(result, commandContext.logger)
            await replyStructured(
              commandContext,
              { kind: 'ai', title: 'Hasil Ekstraksi Teks (OCR)', emoji: '🔍', text: result },
              frameTools('Hasil OCR', `🔍 *Hasil Ekstraksi Teks (OCR):*\n\n${sanitizedResult}`),
            )
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'ocr command failed')
            await commandContext.reply('Gagal membaca tulisan di gambar nih, coba foto yang lebih terang dan jelas ya~ 📝📷')
          }
        },
      })
    },
  }
}

export const aiPlugin = createAiPlugin()
export default aiPlugin
