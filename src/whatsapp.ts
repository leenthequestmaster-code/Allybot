import { generateWaveform } from './services/waveform-generator.js'
import { generateMessageSecret, patchSoundStickerProtobuf } from './services/sound-sticker.js'
import { buildAndUploadNativeStickerPack } from './services/sticker-pack-native.js'
import NodeCache from '@cacheable/node-cache'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  normalizeMessageContent,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  prepareWAMessageMedia,
  proto,
  type BaileysEventMap,
  type BinaryNode,
  type CacheStore,
  type WASocket,
  type WAMessage,
} from '@whiskeysockets/baileys'
import qrcode from 'qrcode-terminal'
import type { AppConfig } from './config.js'
import type { NativeQuickReplyPayload, NativeQuickReplyTransport } from './framework/buttons.js'
import type {
  CoreConnectionState,
  CoreConnectionStatus,
  CoreGroupParticipantUpdate,
  GroupModerationAction,
  GroupSettingValue,
  RuntimeCacheClearResult,
  WhatsAppGroupParticipantActionResult,
  CoreMessage,
  CoreMediaDescriptor,
  CoreMediaKind,
  CoreNonTextKind,
  GroupParticipantRole,
  WhatsAppGroupMetadata,
  WhatsAppGroupSummary,
  WhatsAppPollOptions,
  WhatsAppPort,
  CoreMessageKey,
  WhatsAppMediaLimits,
  WhatsAppMediaPayload,
  WhatsAppSendOptions,
  WhatsAppSendPriority,
  WhatsAppSentMessageKey,
} from './framework/contracts.js'
import { AllybotError, statusCodeFromError } from './errors.js'
import type { AppLogger } from './logger.js'
import { SqliteStorage } from './storage.js'
import type { RedisService } from './redis.js'
import { isGroupJid } from './framework/validation.js'
import { decideOutputText } from './services/output-formatter.js'


/** Identitas companion standar: WhatsApp menolak platform WEB/non-standar sejak akhir 2026. */
export function companionBrowser(): [string, string, string] {
  return Browsers.macOS('Chrome') as [string, string, string]
}

/** Pairing code hanya boleh diminta sekali per sesi socket (generation). */
export class PairingCodeGuard {
  private attemptedGeneration = -1
  tryAcquire(generation: number): boolean {
    if (this.attemptedGeneration === generation) return false
    this.attemptedGeneration = generation
    return true
  }
}

/** Detail error pairing tanpa nomor/JID, untuk diagnosis penolakan tautan. */
export function describePairingError(error: unknown): Record<string, unknown> {
  const e = error as Record<string, any> | null
  const out: Record<string, unknown> = {}
  if (e?.name) out.name = String(e.name)
  if (e?.message) out.message = String(e.message).slice(0, 300)
  const code = e?.output?.statusCode ?? e?.statusCode ?? e?.code
  if (code !== undefined) out.statusCode = code
  if (e?.data) out.data = JSON.stringify(e.data).slice(0, 300)
  return out
}

/** JID chat pribadi (bukan grup/status/broadcast/newsletter). */
export function isDmJid(jid: string): boolean {
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')
}

function isEditedWrapper(content: unknown): boolean {
  const c = content as Record<string, any> | null | undefined
  return Boolean(c?.editedMessage || c?.protocolMessage?.editedMessage)
}

function extractMessageText(message: WAMessage['message'] | null | undefined): string | undefined {
  // Pesan hasil edit tidak boleh memicu ulang command/AI; isinya hanya
  // masuk permukaan moderasi (extractModerationText).
  if (isEditedWrapper(message)) return undefined
  const unwrapped = deepUnwrapMessageContent(message) as Record<string, any> | null
  const text = (
    unwrapped?.conversation ??
    unwrapped?.extendedTextMessage?.text ??
    unwrapped?.imageMessage?.caption ??
    unwrapped?.videoMessage?.caption ??
    unwrapped?.documentMessage?.caption
  )
  return typeof text === 'string' ? text : undefined
}

function collectModerationStrings(value: unknown, out: string[], depth = 0): void {
  if (!value || depth > 4 || out.join(' ').length > 8000) return
  if (typeof value === 'string') {
    if (value.trim()) out.push(value.trim())
    return
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 30)) collectModerationStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>
    for (const key of ['name', 'displayName', 'title', 'description', 'desc', 'caption', 'text', 'body', 'footer', 'address', 'optionName', 'selectedDisplayText']) {
      if (typeof rec[key] === 'string') collectModerationStrings(rec[key], out, depth + 1)
    }
    if (typeof rec.vcard === 'string') {
      // Hanya FN/ORG/URL dari vCard; baris TEL bukan link.
      const kept = rec.vcard.split(/\r?\n/).filter((line) => /^(FN|ORG|URL)[;:]/i.test(line.trim()))
      if (kept.length > 0) out.push(kept.join('\n'))
    }
    for (const key of ['options', 'contacts', 'buttons', 'sections', 'rows', 'hydratedButtons', 'nativeFlowMessage']) {
      if (rec[key]) collectModerationStrings(rec[key], out, depth + 1)
    }
  }
}

/**
 * Teks permukaan moderasi: semua vektor penyelundupan link/kata kasar
 * (caption terbungkus ephemeral/viewOnce, poll, kontak, lokasi, event,
 * interaktif, hasil edit). Terpisah dari text utama agar poll/contact
 * tidak memicu command.
 */
export function extractModerationText(message: WAMessage): string | undefined {
  const unwrapped = deepUnwrapMessageContent(message.message) as Record<string, any> | null
  if (!unwrapped) return undefined
  const parts: string[] = []
  const main = (
    unwrapped.conversation ??
    unwrapped.extendedTextMessage?.text ??
    unwrapped.imageMessage?.caption ??
    unwrapped.videoMessage?.caption ??
    unwrapped.documentMessage?.caption ??
    unwrapped.audioMessage?.caption
  )
  if (typeof main === 'string' && main.trim()) parts.push(main.trim())
  for (const key of [
    'pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3',
    'contactMessage', 'contactsArrayMessage', 'locationMessage', 'liveLocationMessage',
    'eventMessage', 'albumMessage', 'orderMessage', 'interactiveMessage',
    'buttonsMessage', 'listMessage', 'templateMessage', 'ptvMessage',
  ]) {
    if (unwrapped[key]) collectModerationStrings(unwrapped[key], parts)
  }
  const joined = [...new Set(parts)].join('\n').trim()
  return joined ? joined.slice(0, 8000) : undefined
}

const MEDIA_DESCRIPTOR_KEYS: readonly [CoreMediaKind, string][] = [
  ['image', 'imageMessage'],
  ['video', 'videoMessage'],
  ['audio', 'audioMessage'],
  ['document', 'documentMessage'],
  ['sticker', 'stickerMessage'],
]
const NON_TEXT_KIND_KEYS: readonly [CoreNonTextKind, string][] = [
  ['ptv', 'ptvMessage'],
  ['poll', 'pollCreationMessage'],
  ['poll', 'pollCreationMessageV2'],
  ['poll', 'pollCreationMessageV3'],
  ['contact', 'contactMessage'],
  ['contact', 'contactsArrayMessage'],
  ['location', 'locationMessage'],
  ['location', 'liveLocationMessage'],
  ['event', 'eventMessage'],
  ['album', 'albumMessage'],
  ['order', 'orderMessage'],
  ['interactive', 'interactiveMessage'],
  ['interactive', 'buttonsMessage'],
  ['interactive', 'listMessage'],
]
const MEDIA_DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024
const MEDIA_DOWNLOAD_TIMEOUT_MS = 20_000
const MEDIA_SEND_MAX_BYTES = 50 * 1024 * 1024

function finiteMediaNumber(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : undefined
}

function defaultMimeType(kind: CoreMediaKind): string {
  switch (kind) {
    case 'image': return 'image/jpeg'
    case 'video': return 'video/mp4'
    case 'audio': return 'audio/ogg; codecs=opus'
    case 'document': return 'application/octet-stream'
    case 'sticker': return 'image/webp'
  }
}

function deepUnwrapMessageContent(content: WAMessage['message'] | null | undefined): Record<string, unknown> | null {
  let current: any = content
  let depth = 0
  while (current && depth < 8) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message
      depth++
      continue
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message
      depth++
      continue
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message
      depth++
      continue
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message
      depth++
      continue
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message
      depth++
      continue
    }
    // Saudio (stiker bersuara): wrapper audioStickerMessage membungkus
    // stickerMessage yang membawa audioMessage terpasang. Tanpa unwrap
    // ini descriptor media kosong sehingga antispam/banstc dan gate
    // arena Werewolf tidak melihatnya sebagai stiker/media.
    if (current.audioStickerMessage?.message) {
      current = current.audioStickerMessage.message
      depth++
      continue
    }
    if (current.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage
      depth++
      continue
    }
    if (current.protocolMessage?.editedMessage) {
      current = current.protocolMessage.editedMessage
      depth++
      continue
    }
    if (current.editedMessage?.message) {
      current = current.editedMessage.message
      depth++
      continue
    }
    break
  }
  return (normalizeMessageContent(current) ?? current) as Record<string, unknown> | null
}

export function mediaDescriptorFromContent(content: WAMessage['message'] | null | undefined, quoted = false): CoreMediaDescriptor | undefined {
  const unwrapped = deepUnwrapMessageContent(content)
  if (!unwrapped) return undefined
  for (const [kind, key] of MEDIA_DESCRIPTOR_KEYS) {
    const candidate = unwrapped[key]
    if (!candidate || typeof candidate !== 'object') continue
    const value = candidate as Record<string, unknown>
    const descriptor: CoreMediaDescriptor = {
      kind,
      ...(typeof value.mimetype === 'string' && value.mimetype.trim() ? { mimeType: value.mimetype.trim().toLowerCase() } : {}),
      ...(finiteMediaNumber(value.fileLength) ? { sizeBytes: finiteMediaNumber(value.fileLength) } : {}),
      ...(finiteMediaNumber(value.width) ? { width: finiteMediaNumber(value.width) } : {}),
      ...(finiteMediaNumber(value.height) ? { height: finiteMediaNumber(value.height) } : {}),
      ...(finiteMediaNumber(value.seconds) ? { durationSeconds: finiteMediaNumber(value.seconds) } : {}),
      ...(quoted ? { quoted: true } : {}),
      // Pembedaan VN vs file audio: keduanya audioMessage, flag ptt
      // (push-to-talk) yang membedakan. Absen pada pesan asli = false.
      ...(kind === 'audio' ? { ptt: value.ptt === true } : {}),
      ...(typeof value.fileName === 'string' && value.fileName.trim()
        ? { fileName: value.fileName.trim().slice(0, 200) }
        : {}),
    }
    return descriptor
  }
  return undefined
}

function nonTextKindFromContent(content: WAMessage['message'] | null | undefined): CoreNonTextKind | undefined {
  const unwrapped = deepUnwrapMessageContent(content)
  if (!unwrapped) return undefined
  for (const [kind, key] of NON_TEXT_KIND_KEYS) {
    const candidate = unwrapped[key]
    if (candidate && typeof candidate === 'object') {
      return kind
    }
  }
  return undefined
}

const PROFILE_PICTURE_TIMEOUT_MS = 5_000
const PROFILE_PICTURE_CACHE_TTL_MS = 5 * 60_000

function nativeFlowAdditionalNodes(remoteJid: string) {
  const nodes: BinaryNode[] = [
    {
      tag: 'biz',
      attrs: {},
      content: [
        {
          tag: 'interactive',
          attrs: { type: 'native_flow', v: '1' },
          content: [
            { tag: 'native_flow', attrs: { v: '9', name: 'mixed' } },
          ],
        },
      ],
    },
  ]

  if (!isGroupJid(remoteJid)) {
    nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } })
  }

  return nodes
}

export function extractText(message: WAMessage): string | undefined {
  return extractMessageText(message.message)
}

export function extractButtonId(message: WAMessage): string | undefined {
  const content = message.message as unknown as Record<string, unknown> | null | undefined
  const buttonsResponse = content?.buttonsResponseMessage as Record<string, unknown> | null | undefined
  const templateResponse = content?.templateButtonReplyMessage as Record<string, unknown> | null | undefined
  const listResponse = content?.listResponseMessage as Record<string, unknown> | null | undefined
  const singleSelectReply = listResponse?.singleSelectReply as Record<string, unknown> | null | undefined
  const interactiveResponse = content?.interactiveResponseMessage as Record<string, unknown> | null | undefined
  const nativeFlowResponse = interactiveResponse?.nativeFlowResponseMessage as Record<string, unknown> | null | undefined
  const paramsJson = nativeFlowResponse?.paramsJson

  const direct = [buttonsResponse?.selectedButtonId, templateResponse?.selectedId, singleSelectReply?.selectedRowId]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
  if (direct) return direct.trim()

  if (typeof paramsJson !== 'string' || paramsJson.length > 4096) return undefined
  try {
    const parsed = JSON.parse(paramsJson) as unknown
    if (!parsed || typeof parsed !== 'object') return undefined
    const candidate = (parsed as Record<string, unknown>).id
      ?? (parsed as Record<string, unknown>).buttonId
      ?? (parsed as Record<string, unknown>).selectedId
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : undefined
  } catch {
    return undefined
  }
}

function extractContextInfo(message: WAMessage): proto.IContextInfo | null | undefined {
  const unwrapped = deepUnwrapMessageContent(message.message)
  const normalized = (unwrapped ?? normalizeMessageContent(message.message) ?? message.message) as
    | (proto.IMessage & Record<string, unknown>)
    | null
    | undefined
  const known =
    normalized?.extendedTextMessage?.contextInfo ??
    normalized?.imageMessage?.contextInfo ??
    normalized?.videoMessage?.contextInfo ??
    normalized?.audioMessage?.contextInfo ??
    normalized?.documentMessage?.contextInfo ??
    normalized?.stickerMessage?.contextInfo
  if (known) return known
  if (normalized) {
    for (const [, key] of NON_TEXT_KIND_KEYS) {
      const candidate = normalized[key] as { contextInfo?: proto.IContextInfo | null } | undefined
      if (candidate?.contextInfo) return candidate.contextInfo
    }
  }
  return undefined
}

function extractMentionedJids(message: WAMessage): readonly string[] {
  const contextInfo = extractContextInfo(message)
  return [...new Set(contextInfo?.mentionedJid?.filter((jid): jid is string => Boolean(jid)) ?? [])]
}

export async function normalizeContactJid(
  jid: string,
  resolvePnForLid?: (lid: string) => Promise<string | null>,
): Promise<string> {
  const normalized = jidNormalizedUser(jid)
  if (!normalized.endsWith('@lid') || !resolvePnForLid) return normalized

  try {
    const phoneJid = await resolvePnForLid(normalized)
    return phoneJid ? jidNormalizedUser(phoneJid) : normalized
  } catch {
    return normalized
  }
}

/**
 * Pasangan identitas LID <-> nomor telepon dari dua bentuk JID orang yang
 * sama (mis. `participant` + `participantAlt` pada pesan grup, atau
 * `remoteJid` + `remoteJidAlt` pada DM). Undefined bila keduanya bukan
 * pasangan LID/nomor.
 */
export function identityPairFromJids(
  a?: string | null,
  b?: string | null,
): { lidJid: string; phoneJid: string } | undefined {
  if (!a || !b) return undefined
  const na = jidNormalizedUser(a)
  const nb = jidNormalizedUser(b)
  if (na.endsWith('@lid') && nb.endsWith('@s.whatsapp.net')) {
    return { lidJid: na, phoneJid: nb }
  }
  if (nb.endsWith('@lid') && na.endsWith('@s.whatsapp.net')) {
    return { lidJid: nb, phoneJid: na }
  }
  return undefined
}

function extractQuotedText(message: WAMessage): string | undefined {
  return extractMessageText(extractContextInfo(message)?.quotedMessage)
}

function extractQuotedSenderJid(message: WAMessage): string | undefined {
  const participant = extractContextInfo(message)?.participant
  return participant || undefined
}

export function normalizeMessageTimestamp(value: unknown, fallback = Date.now()): number {
  const timestamp = Number(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return fallback
  return timestamp < 10_000_000_000 ? timestamp * 1_000 : timestamp
}

function formatQr(qr: string): void {
  qrcode.generate(qr, { small: true })
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${operation} timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type SendPriority = WhatsAppSendPriority

/**
 * Dispatch satu batch pesan: chat berbeda jalan paralel, urutan dalam
 * chat yang sama (remoteJid sama) dipertahankan serial. Sebelumnya
 * emitMessages memproses batch serial global, jadi satu turn AI lambat
 * menahan pesan chat lain dalam batch yang sama. `dispatch` diharapkan
 * menangani error listener-nya sendiri (emitMessages memakai
 * Promise.allSettled + log per listener); bila dispatch tetap throw,
 * pesan berikutnya di chat yang sama tetap jalan dan error pertama
 * dilempar ulang setelah semua chat selesai.
 */
export async function dispatchByChat<T extends { readonly remoteJid: string }>(
  messages: readonly T[],
  dispatch: (message: T) => Promise<void>,
): Promise<void> {
  const chains = new Map<string, Promise<void>>()
  let firstError: unknown
  let hasError = false
  for (const message of messages) {
    const previous = chains.get(message.remoteJid) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(() => dispatch(message))
      .catch((error: unknown) => {
        if (!hasError) {
          hasError = true
          firstError = error
        }
      })
    chains.set(message.remoteJid, next)
  }
  await Promise.all(chains.values())
  if (hasError) throw firstError
}

export class SendGate {
  private tokens: number
  private readonly maxTokens: number
  private readonly refillIntervalMs: number
  private lastRefill: number
  private activeMediaCount = 0
  private readonly maxMediaInFlight: number
  private readonly maxMediaWaiters: number
  private readonly mediaWaitTimeoutMs: number
  private readonly mediaWaiters: {
    resolve: () => void
    reject: (err: Error) => void
    timer: NodeJS.Timeout
  }[] = []
  // Lane prioritas antrean permit kirim. Token bucket tidak berubah
  // (burst + refill sama); lane hanya menentukan urutan saat token
  // habis: high -> normal -> low, FIFO di dalam lane yang sama.
  private readonly sendWaiters: Record<SendPriority, { resolve: () => void }[]> = {
    high: [],
    normal: [],
    low: [],
  }
  private sendPumpTimer: NodeJS.Timeout | undefined
  // Antrean DM global anti-spam (insiden 13 Des 2026: DM massal sesi
  // Werewolf terbaca spam WhatsApp, nomor dibatasi + sesi logout).
  // DM non-interaktif (priority normal/low) dikirim serial dengan jeda
  // acak antar-penerima + cap per menit; balasan interaktif 'high'
  // melewati antrean. Antrean penuh ditolak jujur agar retry pemanggil
  // tidak menumpuk, dan dedupeKey yang sama digabung jadi satu permit.
  private readonly dmSpacingMinMs: number
  private readonly dmSpacingMaxMs: number
  private readonly dmCapPerMinute: number
  private readonly dmMaxWaiters: number
  private readonly dmCapWindowMs: number
  private dmChain: Promise<void> = Promise.resolve()
  private dmLastPermitAt = 0
  private dmPermitTimestamps: number[] = []
  private dmWaiterCount = 0
  private readonly dmPendingByKey = new Map<string, Promise<void>>()

  constructor(options: {
    maxBurst?: number
    refillIntervalMs?: number
    maxMediaInFlight?: number
    maxMediaWaiters?: number
    mediaWaitTimeoutMs?: number
    dmSpacingMinMs?: number
    dmSpacingMaxMs?: number
    dmCapPerMinute?: number
    dmMaxWaiters?: number
    dmCapWindowMs?: number
  } = {}) {
    this.maxTokens = options.maxBurst ?? 10
    this.tokens = this.maxTokens
    this.refillIntervalMs = options.refillIntervalMs ?? 120
    this.lastRefill = Date.now()
    this.maxMediaInFlight = options.maxMediaInFlight ?? 2
    this.maxMediaWaiters = options.maxMediaWaiters ?? 50
    this.mediaWaitTimeoutMs = options.mediaWaitTimeoutMs ?? 15_000
    this.dmSpacingMinMs = options.dmSpacingMinMs ?? 2_000
    this.dmSpacingMaxMs = Math.max(this.dmSpacingMinMs, options.dmSpacingMaxMs ?? 4_000)
    this.dmCapPerMinute = options.dmCapPerMinute ?? 20
    this.dmMaxWaiters = options.dmMaxWaiters ?? 64
    this.dmCapWindowMs = options.dmCapWindowMs ?? 60_000
  }

  private totalRejections = 0

  getActiveMediaCount(): number {
    return this.activeMediaCount
  }

  getMediaWaiterCount(): number {
    return this.mediaWaiters.length
  }

  getSendWaiterCount(): number {
    return this.sendWaiters.high.length + this.sendWaiters.normal.length + this.sendWaiters.low.length
  }

  getRejectionCount(): number {
    return this.totalRejections
  }

  getDmWaiterCount(): number {
    return this.dmWaiterCount
  }

  /**
   * Permit kirim DM anti-spam. 'high' (balasan interaktif yang ditunggu
   * user) langsung lolos; normal/low antre serial: jeda acak
   * dmSpacingMinMs..dmSpacingMaxMs sejak permit DM terakhir dan cap
   * dmCapPerMinute permit per 60 detik. dedupeKey sama yang masih antre
   * digabung (retry tidak menumpuk jadi kiriman ganda).
   */
  acquireDmPermit(priority: SendPriority = 'normal', dedupeKey?: string): Promise<void> {
    if (priority === 'high') return Promise.resolve()
    if (dedupeKey) {
      const pending = this.dmPendingByKey.get(dedupeKey)
      if (pending) return pending
    }
    if (this.dmWaiterCount >= this.dmMaxWaiters) {
      this.totalRejections++
      return Promise.reject(new Error(`DM queue full (max ${this.dmMaxWaiters} waiters), please try again later`))
    }
    this.dmWaiterCount++
    const task = this.dmChain.then(async () => {
      try {
        for (;;) {
          const now = Date.now()
          this.dmPermitTimestamps = this.dmPermitTimestamps.filter((t) => now - t < this.dmCapWindowMs)
          let waitMs = 0
          if (this.dmLastPermitAt > 0) {
            const spacing = this.dmSpacingMinMs + Math.random() * (this.dmSpacingMaxMs - this.dmSpacingMinMs)
            waitMs = Math.max(waitMs, this.dmLastPermitAt + spacing - now)
          }
          if (this.dmPermitTimestamps.length >= this.dmCapPerMinute) {
            waitMs = Math.max(waitMs, this.dmPermitTimestamps[0] + this.dmCapWindowMs - now)
          }
          if (waitMs <= 0) break
          await new Promise((resolve) => setTimeout(resolve, waitMs))
        }
        const grantedAt = Date.now()
        this.dmLastPermitAt = grantedAt
        this.dmPermitTimestamps.push(grantedAt)
      } finally {
        this.dmWaiterCount--
        if (dedupeKey) this.dmPendingByKey.delete(dedupeKey)
      }
    })
    // Rantai tidak boleh putus oleh satu permit yang gagal.
    this.dmChain = task.catch(() => undefined)
    if (dedupeKey) this.dmPendingByKey.set(dedupeKey, task)
    return task
  }

  private refillTokens(): void {
    const now = Date.now()
    const elapsed = now - this.lastRefill
    if (elapsed >= this.refillIntervalMs) {
      const addedTokens = Math.floor(elapsed / this.refillIntervalMs)
      this.tokens = Math.min(this.maxTokens, this.tokens + addedTokens)
      this.lastRefill = now
    }
  }

  async acquireSendPermit(priority: SendPriority = 'normal'): Promise<void> {
    this.refillTokens()
    // Fast path hanya bila tidak ada yang antre, supaya pendatang baru
    // tidak menyerobot waiter lama (termasuk lane rendah yang sudah
    // menunggu lama) selama token masih tersedia untuk mereka.
    if (this.tokens > 0 && this.getSendWaiterCount() === 0) {
      this.tokens -= 1
      return
    }
    await new Promise<void>((resolve) => {
      this.sendWaiters[priority].push({ resolve })
      this.pumpSendWaiters()
    })
  }

  private pumpSendWaiters(): void {
    this.refillTokens()
    while (this.tokens > 0) {
      const next = this.sendWaiters.high.shift() ?? this.sendWaiters.normal.shift() ?? this.sendWaiters.low.shift()
      if (!next) break
      this.tokens -= 1
      next.resolve()
    }
    if (this.getSendWaiterCount() > 0 && !this.sendPumpTimer) {
      const waitMs = Math.max(1, this.refillIntervalMs - (Date.now() - this.lastRefill))
      this.sendPumpTimer = setTimeout(() => {
        this.sendPumpTimer = undefined
        this.pumpSendWaiters()
      }, waitMs)
    }
  }

  async acquireMediaSlot(): Promise<() => void> {
    const createRelease = (): (() => void) => {
      let released = false
      return () => {
        if (!released) {
          released = true
          const next = this.mediaWaiters.shift()
          if (next) {
            clearTimeout(next.timer)
            // Transfer slot ownership directly to next waiter without dropping activeMediaCount
            next.resolve()
          } else {
            this.activeMediaCount -= 1
          }
        }
      }
    }

    if (this.activeMediaCount < this.maxMediaInFlight) {
      this.activeMediaCount += 1
      return createRelease()
    }

    if (this.mediaWaiters.length >= this.maxMediaWaiters) {
      this.totalRejections++
      throw new Error(`Media upload queue full (max ${this.maxMediaWaiters} waiters), please try again later`)
    }

    await new Promise<void>((resolve, reject) => {
      const waiterEntry = {
        resolve: () => {
          resolve()
        },
        reject: (err: Error) => {
          reject(err)
        },
        timer: setTimeout(() => {
          const idx = this.mediaWaiters.indexOf(waiterEntry)
          if (idx !== -1) {
            this.mediaWaiters.splice(idx, 1)
          }
          reject(new Error(`Media upload slot acquisition timed out (${this.mediaWaitTimeoutMs}ms)`))
        }, this.mediaWaitTimeoutMs),
      }
      this.mediaWaiters.push(waiterEntry)
    })

    return createRelease()
  }
}

export class WhatsAppConnection implements WhatsAppPort, NativeQuickReplyTransport {
  socket: WASocket | undefined = undefined
  /** T7: dipanggil setiap kali sebuah LID berhasil dipetakan ke nomor telepon. */
  onIdentityResolved?: (lidJid: string, phoneJid: string) => void
  private reconnectTimer: NodeJS.Timeout | undefined
  private starting = false
  private stopping = false
  private failures = 0
  private generation = 0
  private readonly pairingCodeGuard = new PairingCodeGuard()
  private status: CoreConnectionStatus = 'idle'
  private readonly retryCounterCache: CacheStore
  private watchdogTimer: NodeJS.Timeout | undefined
  private lastActivityAt = Date.now()
  private lastKeepAliveAt = Date.now()
  private readonly seenMessages = new Map<string, number>()
  private readonly presenceSubscribedJids = new Set<string>()
  private readonly groupNameCache = new Map<string, { name: string; expiresAt: number }>()
  private readonly groupMetadataCache = new Map<string, { metadata: WhatsAppGroupMetadata; expiresAt: number }>()
  private readonly profilePictureCache = new Map<string, { url?: string; expiresAt: number }>()
  private static readonly MAX_PROFILE_PICTURE_CACHE_SIZE = 500
  private readonly messageListeners = new Set<(message: CoreMessage) => Promise<void> | void>()
  private readonly groupParticipantListeners = new Set<(event: CoreGroupParticipantUpdate) => Promise<void> | void>()
  private readonly connectionListeners = new Set<(event: CoreConnectionState) => Promise<void> | void>()
  private lastDedupCleanupAt = 0
  private readonly sendGate: SendGate
  private readonly albumQueueByJid = new Map<string, Promise<void>>()

  constructor(
    private readonly config: AppConfig,
    private readonly storage: SqliteStorage,
    private readonly logger: AppLogger,
    private readonly redis?: RedisService,
  ) {
    this.retryCounterCache = new NodeCache({ stdTTL: 300, useClones: false }) as unknown as CacheStore
    this.sendGate = new SendGate({ maxBurst: 10, refillIntervalMs: 120, maxMediaInFlight: 2 })
  }

  private requireSocket(): WASocket {
    const socket = this.socket
    if (!socket || !this.isConnected) throw new Error('WhatsApp socket is not connected')
    return socket
  }

  private resolvePnForLid = async (lid: string): Promise<string | null> => {
    const phoneJid = (await this.socket?.signalRepository.lidMapping.getPNForLID(lid)) ?? null
    if (phoneJid) this.noteIdentityMapping(lid, phoneJid)
    return phoneJid
  }

  /** T7: teruskan pasangan LID -> nomor ke pencatat identitas (bila ada). */
  private noteIdentityMapping(lid: string, phoneJid: string | null): void {
    if (!phoneJid) return
    try {
      this.onIdentityResolved?.(lid, phoneJid)
    } catch {
      // fail-soft: pemetaan identitas tidak boleh mengganggu pesan
    }
  }

  /**
   * Rekam pasangan LID <-> nomor dari dua bentuk JID yang dibawa pesan /
   * metadata (participant+participantAlt, remoteJid+remoteJidAlt,
   * id+phoneNumber). Tanpa ini pasangan hanya tercatat bila transport
   * kebetulan me-resolve LID lewat signal repository; pemain yang identitas
   * join-nya beda bentuk dengan DM-nya lalu tidak dikenali (aksi DM
   * Werewolf ditelan diam-diam).
   */
  private noteIdentityPair(a?: string | null, b?: string | null): void {
    const pair = identityPairFromJids(a, b)
    if (pair) this.noteIdentityMapping(pair.lidJid, pair.phoneJid)
  }

  get currentStatus(): CoreConnectionStatus {
    return this.status
  }

  get isConnected(): boolean {
    return this.status === 'connected'
  }

  get userJid(): string | undefined {
    const raw = this.socket?.user?.id
    return raw ? jidNormalizedUser(raw) : undefined
  }

  get userLid(): string | undefined {
    const raw = (this.socket?.user as { lid?: string } | undefined)?.lid
    return raw ? jidNormalizedUser(raw) : undefined
  }

  clearRuntimeCaches(): RuntimeCacheClearResult {
    const retryCache = this.retryCounterCache as unknown as NodeCache<unknown>
    const result = {
      duplicateMessages: this.seenMessages.size,
      groupNames: this.groupNameCache.size,
      retryCounters: retryCache.keys().length,
    }
    this.seenMessages.clear()
    this.groupNameCache.clear()
    this.groupMetadataCache.clear()
    this.profilePictureCache.clear()
    retryCache.flushAll()
    return result
  }

  getSendGateMetrics(): { activeMedia: number; mediaWaiters: number; maxWaiters: number; rejections: number } {
    return {
      activeMedia: this.sendGate.getActiveMediaCount(),
      mediaWaiters: this.sendGate.getMediaWaiterCount(),
      maxWaiters: 50,
      rejections: this.sendGate.getRejectionCount(),
    }
  }

  onMessage(listener: (message: CoreMessage) => Promise<void> | void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onGroupParticipantUpdate(listener: (event: CoreGroupParticipantUpdate) => Promise<void> | void): () => void {
    this.groupParticipantListeners.add(listener)
    return () => this.groupParticipantListeners.delete(listener)
  }

  onConnectionState(listener: (event: CoreConnectionState) => Promise<void> | void): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  async sendText(remoteJid: string, text: string, options?: WhatsAppSendOptions): Promise<WhatsAppSentMessageKey | undefined> {
    const socket = this.requireSocket()
    // Choke point formatter untuk kirim langsung di luar context.reply
    // (spek v0.1): shadow-compare saja — tanpa struktur/kategori,
    // teks legacy selalu terkirim persis di semua mode. Jalur yang
    // sudah memutuskan di context.reply/sendStructuredText ditandai
    // outputFormatterHandled agar tidak di-log dua kali.
    if (!options?.outputFormatterHandled) {
      text = decideOutputText({
        legacyText: text,
        source: 'sendText',
        logger: this.logger,
      }).text
    }
    if (isDmJid(remoteJid)) {
      await this.sendGate.acquireDmPermit(options?.priority ?? 'normal')
    }
    await this.sendGate.acquireSendPermit(options?.priority ?? 'normal')
    const getPNForLID = (socket as unknown as {
      signalRepository?: { lidMapping?: { getPNForLID?: (lid: string) => Promise<string | null> } }
    }).signalRepository?.lidMapping?.getPNForLID

    let normalizedText = text
    const resolvedMentions: string[] = []
    if (options?.mentions?.length) {
      for (const rawJid of options.mentions) {
        let finalJid = rawJid
        if (rawJid.endsWith('@lid') && typeof getPNForLID === 'function') {
          try {
            const pn = await getPNForLID(rawJid)
            if (pn) {
              const oldUser = rawJid.split('@')[0]?.split(':')[0]
              const newUser = pn.split('@')[0]?.split(':')[0]
              if (oldUser && newUser && oldUser !== newUser) {
                normalizedText = normalizedText.replaceAll(`@${oldUser}`, `@${newUser}`)
              }
              finalJid = `${newUser}@s.whatsapp.net`
            }
          } catch {}
        }
        if (!resolvedMentions.includes(finalJid)) resolvedMentions.push(finalJid)
      }
    } else if (!options?.mentionAll) {
      // Auto-attach mentions for any raw @<digits> tag in text when caller omitted options.mentions
      const matches = [...normalizedText.matchAll(/@(\d{8,16})\b/g)]
      for (const m of matches) {
        const digits = m[1]
        if (!digits) continue
        let targetJid = digits.length >= 14 ? `${digits}@lid` : `${digits}@s.whatsapp.net`
        if (typeof getPNForLID === 'function') {
          try {
            const pn = await getPNForLID(`${digits}@lid`)
            if (pn) {
              const newUser = pn.split('@')[0]?.split(':')[0]
              if (newUser) {
                if (newUser !== digits) {
                  normalizedText = normalizedText.replaceAll(`@${digits}`, `@${newUser}`)
                }
                targetJid = `${newUser}@s.whatsapp.net`
              }
            }
          } catch {}
        }
        if (!resolvedMentions.includes(targetJid)) resolvedMentions.push(targetJid)
      }
    }

    const content = resolvedMentions.length || options?.mentionAll
      ? {
          text: normalizedText,
          ...(resolvedMentions.length ? { mentions: resolvedMentions } : {}),
          ...(options?.mentionAll ? { mentionAll: true } : {}),
          linkPreview: null,
        }
      : { text: normalizedText, linkPreview: null }
    const sent = await withTimeout(socket.sendMessage(remoteJid, content), 20_000, 'framework text response')
    const key = sent?.key
    if (!key?.id) return undefined
    return { id: key.id, remoteJid: key.remoteJid ?? remoteJid, fromMe: Boolean(key.fromMe) }
  }

  /**
   * Edit pesan terkirim (streaming jawaban). Ikut budget SendGate yang
   * sama dengan lane default 'low' supaya edit berkala tidak mengalahkan
   * balasan interaktif. Throw saat gagal; caller yang memutuskan fallback.
   */
  async editText(
    remoteJid: string,
    key: WhatsAppSentMessageKey,
    text: string,
    options?: WhatsAppSendOptions,
  ): Promise<void> {
    const socket = this.requireSocket()
    await this.sendGate.acquireSendPermit(options?.priority ?? 'low')
    await withTimeout(
      socket.sendMessage(remoteJid, {
        text,
        edit: { id: key.id, remoteJid: key.remoteJid, fromMe: key.fromMe },
      }),
      20_000,
      'framework text edit',
    )
  }

  async groupLeave(groupJid: string): Promise<void> {
    const socket = this.requireSocket()
    await withTimeout(socket.groupLeave(groupJid), 20_000, 'group leave')
  }

  async sendNativePoll(remoteJid: string, options: WhatsAppPollOptions): Promise<void> {
    const socket = this.requireSocket()
    const name = options.name.trim()
    const values = options.values.map((value) => value.trim())
    if (!name || name.length > 200 || values.length < 2 || values.length > 12 || values.some((value) => !value || value.length > 100)) {
      throw new Error('Invalid native poll payload')
    }
    if (!Number.isInteger(options.selectableCount) || options.selectableCount < 1 || options.selectableCount > values.length) {
      throw new Error('Invalid native poll selection count')
    }
    await withTimeout(
      socket.sendMessage(remoteJid, {
        poll: {
          name,
          values,
          selectableCount: options.selectableCount,
        },
      }),
      20_000,
      'native poll response',
    )
  }

  getDisplayName(jid: string): string | undefined {
    return this.storage.getContactName(jid)
  }

  async getProfilePictureUrl(jid: string, type: 'preview' | 'image' = 'image', timeoutMs = PROFILE_PICTURE_TIMEOUT_MS): Promise<string | undefined> {
    const socket = this.socket
    if (!socket || !this.isConnected) return undefined

    let normalizedJid: string
    try {
      normalizedJid = jidNormalizedUser(jid)
    } catch {
      return undefined
    }

    const cacheKey = `${normalizedJid}:${type}`
    const cached = this.profilePictureCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.url
    this.profilePictureCache.delete(cacheKey)

    const boundedTimeout = Number.isFinite(timeoutMs)
      ? Math.max(1_000, Math.min(Math.floor(timeoutMs), 10_000))
      : PROFILE_PICTURE_TIMEOUT_MS

    try {
      const url = await withTimeout(
        socket.profilePictureUrl(normalizedJid, type, boundedTimeout),
        boundedTimeout,
        'profile picture lookup',
      )
      const parsed = url ? new URL(url) : undefined
      const safeUrl = parsed?.protocol === 'https:' ? parsed.toString() : undefined
      this.profilePictureCache.set(cacheKey, {
        url: safeUrl,
        expiresAt: Date.now() + PROFILE_PICTURE_CACHE_TTL_MS,
      })
      if (this.profilePictureCache.size > WhatsAppConnection.MAX_PROFILE_PICTURE_CACHE_SIZE) {
        const oldestKey = this.profilePictureCache.keys().next().value
        if (oldestKey) this.profilePictureCache.delete(oldestKey)
      }
      return safeUrl
    } catch (error) {
      this.logger.debug({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'profile picture lookup unavailable')
      this.profilePictureCache.set(cacheKey, {
        expiresAt: Date.now() + 30_000,
      })
      return undefined
    }
  }

  async sendImage(remoteJid: string, imageUrl: string, caption?: string): Promise<void> {
    const socket = this.requireSocket()
    const parsed = new URL(imageUrl)
    if (parsed.protocol !== 'https:') throw new Error('Image URL must use HTTPS')
    const content = caption ? { image: { url: parsed.toString() }, caption } : { image: { url: parsed.toString() } }
    await withTimeout(socket.sendMessage(remoteJid, content), 20_000, 'framework image response')
  }

  async sendLocation(remoteJid: string, payload: {
    readonly degreesLatitude: number
    readonly degreesLongitude: number
    readonly name?: string
    readonly address?: string
    readonly contextInfo?: {
      readonly externalAdReply?: {
        readonly showAdAttribution: boolean
        readonly title: string
        readonly body: string
        readonly mediaType: number
        readonly thumbnail?: Uint8Array
        readonly thumbnailUrl?: string
        readonly sourceUrl?: string
      }
    }
  }): Promise<void> {
    const socket = this.requireSocket()
    const content = {
      location: {
        degreesLatitude: payload.degreesLatitude,
        degreesLongitude: payload.degreesLongitude,
        ...(payload.name ? { name: payload.name } : {}),
        ...(payload.address ? { address: payload.address } : {}),
      },
      ...(payload.contextInfo ? { contextInfo: payload.contextInfo } : {}),
    }
    await withTimeout(socket.sendMessage(remoteJid, content), 20_000, 'framework location response')
  }

  async downloadMedia(message: CoreMessage, source: 'direct' | 'quoted', limits: WhatsAppMediaLimits): Promise<WhatsAppMediaPayload> {
    const socket = this.socket
    if (!socket || !this.isConnected) throw new Error('WhatsApp socket is not connected')
    if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || limits.maxBytes > MEDIA_DOWNLOAD_MAX_BYTES) {
      throw new Error('Media download byte limit is out of bounds')
    }
    const content = await this.storage.getMessage({ remoteJid: message.remoteJid, id: message.id, fromMe: message.fromMe })
    if (!content) throw new Error('Media source is no longer available')
    const currentMessage: WAMessage = {
      key: { remoteJid: message.remoteJid, id: message.id },
      message: content,
    }
    const mediaContent = source === 'direct'
      ? content
      : (normalizeMessageContent(extractContextInfo(currentMessage)?.quotedMessage) ?? undefined)
    if (!mediaContent) throw new Error('Quoted media source is no longer available')
    const descriptor = mediaDescriptorFromContent(mediaContent, source === 'quoted')
    if (!descriptor) throw new Error('Unsupported media source')
    if (descriptor.sizeBytes !== undefined && descriptor.sizeBytes > limits.maxBytes) throw new Error('Media source exceeds byte limit')

    const quotedContext = source === 'quoted' ? extractContextInfo(currentMessage) : undefined
    const rawMessage: WAMessage = {
      key: {
        remoteJid: message.remoteJid,
        id: source === 'quoted' && quotedContext?.stanzaId ? quotedContext.stanzaId : message.id,
        ...(source === 'quoted' && quotedContext?.participant ? { participant: quotedContext.participant } : {}),
      },
      message: mediaContent,
    }
    const timeoutMs = Number.isFinite(limits.timeoutMs)
      ? Math.max(1_000, Math.min(Math.floor(limits.timeoutMs as number), MEDIA_DOWNLOAD_TIMEOUT_MS))
      : MEDIA_DOWNLOAD_TIMEOUT_MS
    const controller = new AbortController()
    const operation = (async (): Promise<WhatsAppMediaPayload> => {
      const stream = await downloadMediaMessage(
        rawMessage,
        'stream',
        { options: { signal: controller.signal } },
        { reuploadRequest: (stale) => socket.updateMediaMessage(stale), logger: this.logger },
      )
      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buffer.length
        if (total > limits.maxBytes) throw new Error('Media download exceeded byte limit')
        chunks.push(buffer)
      }
      return {
        kind: descriptor.kind,
        data: Buffer.concat(chunks, total),
        mimeType: descriptor.mimeType ?? defaultMimeType(descriptor.kind),
        ...(descriptor.durationSeconds ? { durationSeconds: descriptor.durationSeconds } : {}),
      }
    })()
    try {
      return await withTimeout(operation, timeoutMs, 'media download')
    } finally {
      controller.abort()
    }
  }

  async sendMedia(remoteJid: string, payload: WhatsAppMediaPayload, options?: WhatsAppSendOptions): Promise<void> {
    const socket = this.requireSocket()
    const releaseMediaSlot = await this.sendGate.acquireMediaSlot()
    try {
      if (isDmJid(remoteJid)) {
        await this.sendGate.acquireDmPermit(options?.priority ?? 'normal')
      }
      await this.sendGate.acquireSendPermit(options?.priority ?? 'normal')
      const data = Buffer.from(payload.data)
      if (!remoteJid || data.length === 0 || data.length > MEDIA_SEND_MAX_BYTES) throw new Error('Media payload is out of bounds')
      const mimeType = payload.mimeType.trim().toLowerCase()
      if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;\s*[a-z0-9!#$&^_.+-]+=[a-z0-9!#$&^_.+-]+)*$/.test(mimeType)) throw new Error('Invalid media MIME type')
      if (payload.caption && payload.caption.length > 1_000) throw new Error('Media caption is too long')
      let content:
        | { sticker: Buffer; mimetype?: string; isAnimated?: boolean }
        | { image: Buffer; mimetype?: string; caption?: string }
        | { video: Buffer; mimetype?: string; caption?: string; gifPlayback?: boolean }
        | { audio: Buffer; mimetype?: string; ptt?: boolean; waveform?: Uint8Array; seconds?: number }
        | { document: Buffer; mimetype: string; fileName?: string; caption?: string }
      switch (payload.kind) {
        case 'sticker':
          if (mimeType !== 'image/webp') throw new Error('Sticker payload must be image/webp')
          content = { sticker: data, mimetype: mimeType, ...(payload.isAnimated ? { isAnimated: true } : {}) }
          break
        case 'image':
          if (!mimeType.startsWith('image/')) throw new Error('Image payload MIME mismatch')
          content = {
            image: data,
            mimetype: mimeType,
            ...(payload.caption ? { caption: payload.caption } : {}),
            ...(payload.mentions && payload.mentions.length > 0 ? { mentions: [...payload.mentions] } : {}),
          }
          break
        case 'video':
          if (!mimeType.startsWith('video/')) throw new Error('Video payload MIME mismatch')
          content = {
            video: data,
            mimetype: mimeType,
            ...(payload.caption ? { caption: payload.caption } : {}),
            ...(payload.gifPlayback ? { gifPlayback: true } : {}),
            ...(payload.mentions && payload.mentions.length > 0 ? { mentions: [...payload.mentions] } : {}),
          }
          break
        case 'audio': {
          if (!mimeType.startsWith('audio/')) throw new Error('Audio payload MIME mismatch')
          let waveform: Uint8Array | undefined = payload.waveform
          if (payload.ptt && !waveform) {
            try {
              waveform = await generateWaveform(data)
            } catch {}
          }
          const seconds = typeof payload.durationSeconds === 'number' && Number.isFinite(payload.durationSeconds) && payload.durationSeconds > 0
            ? Math.round(payload.durationSeconds)
            : undefined
          content = {
            audio: data,
            mimetype: mimeType,
            ...(payload.ptt !== undefined ? { ptt: payload.ptt } : {}),
            ...(waveform ? { waveform } : {}),
            ...(seconds !== undefined ? { seconds } : {}),
          }
          break
        }
        case 'document':
          if (!payload.fileName || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}$/.test(payload.fileName)) throw new Error('Document filename is invalid')
          content = { document: data, mimetype: mimeType, fileName: payload.fileName, ...(payload.caption ? { caption: payload.caption } : {}) }
          break
        default:
          throw new Error('Unsupported media kind')
      }
      await withTimeout(socket.sendMessage(remoteJid, content), 120_000, 'framework media response')
    } finally {
      releaseMediaSlot()
    }
  }

  async sendSoundSticker(
    remoteJid: string,
    payload: {
      readonly sticker: Uint8Array
      readonly audio: Uint8Array
      readonly isAnimated: boolean
      readonly durationSeconds: number
    },
  ): Promise<void> {
    const socket = this.requireSocket()
    const releaseMediaSlot = await this.sendGate.acquireMediaSlot()
    try {
      await this.sendGate.acquireSendPermit()
      patchSoundStickerProtobuf(proto)
      const stickerBuffer = Buffer.from(payload.sticker)
      const audioBuffer = Buffer.from(payload.audio)

      const [preparedSticker, preparedAudio] = await Promise.all([
        prepareWAMessageMedia(
          { sticker: stickerBuffer, isAnimated: payload.isAnimated },
          { upload: socket.waUploadToServer },
        ),
        prepareWAMessageMedia(
          { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true },
          { upload: socket.waUploadToServer },
        ),
      ])

      if (!preparedSticker.stickerMessage || !preparedAudio.audioMessage) {
        throw new Error('Gagal menyiapkan media sound sticker')
      }

      let waveform: Uint8Array | undefined
      try {
        waveform = await generateWaveform(audioBuffer)
      } catch {}

      preparedAudio.audioMessage.seconds = Math.max(1, Math.min(10, Math.round(payload.durationSeconds || 5)))
      preparedAudio.audioMessage.ptt = true
      preparedAudio.audioMessage.mimetype = 'audio/ogg; codecs=opus'
      if (waveform) preparedAudio.audioMessage.waveform = waveform

      preparedSticker.stickerMessage.isAnimated = Boolean(payload.isAnimated)
      ;(preparedSticker.stickerMessage as Record<string, unknown>).audioMessage = preparedAudio.audioMessage

      const relayPayload = Object.assign(Object.create(preparedSticker), {
        audioStickerMessage: { message: preparedSticker },
        messageContextInfo: { messageSecret: generateMessageSecret() },
      })

      await withTimeout(
        socket.relayMessage(remoteJid, relayPayload as proto.IMessage, {}),
        120_000,
        'framework sound sticker response',
      )
    } finally {
      releaseMediaSlot()
    }
  }

  async sendStickerPack(
    remoteJid: string,
    payload: {
      readonly packName: string
      readonly publisher: string
      readonly description?: string
      readonly caption?: string
      readonly stickerBuffers: readonly Buffer[]
      readonly stickerAnimatedFlags?: readonly boolean[]
    },
  ): Promise<void> {
    const socket = this.requireSocket()
    const releaseMediaSlot = await this.sendGate.acquireMediaSlot()
    try {
      await this.sendGate.acquireSendPermit()
      const stickerPackMessage = await buildAndUploadNativeStickerPack(
        payload,
        socket.waUploadToServer as never,
      )
      await withTimeout(
        socket.relayMessage(remoteJid, { stickerPackMessage } as proto.IMessage, {}),
        120_000,
        'framework sticker pack response',
      )
    } finally {
      releaseMediaSlot()
    }
  }

  async updateMemberLabel(groupJid: string, label: string): Promise<void> {
    const socket = this.requireSocket() as WASocket & {
      updateMemberLabel?: (jid: string, memberLabel: string) => Promise<string>
    }
    if (typeof socket.updateMemberLabel !== 'function') {
      throw new Error('updateMemberLabel tidak tersedia di transport Baileys ini')
    }
    await this.sendGate.acquireSendPermit('low')
    await withTimeout(socket.updateMemberLabel(groupJid, label.slice(0, 30)), 25_000, 'update member label')
  }

  async sendMediaAlbum(
    remoteJid: string,
    items: readonly WhatsAppMediaPayload[],
    options?: WhatsAppSendOptions,
  ): Promise<void> {
    if (!remoteJid || items.length === 0) return
    const prev = this.albumQueueByJid.get(remoteJid) ?? Promise.resolve()
    const run = prev.catch(() => {}).then(() => this._sendMediaAlbumInternal(remoteJid, items, options))
    const tracked = run.catch(() => {})
    this.albumQueueByJid.set(remoteJid, tracked)
    try {
      await run
    } finally {
      if (this.albumQueueByJid.get(remoteJid) === tracked) {
        this.albumQueueByJid.delete(remoteJid)
      }
    }
  }

  private async _sendMediaAlbumInternal(
    remoteJid: string,
    items: readonly WhatsAppMediaPayload[],
    options?: WhatsAppSendOptions,
  ): Promise<void> {
    // Album = kiriman massal multi-pesan; default lane rendah kecuali
    // caller menyatakan ini balasan interaktif lewat options.priority.
    const priority = options?.priority ?? 'low'
    if (items.length === 0) return
    if (items.length === 1) {
      await this.sendMedia(remoteJid, items[0], { priority })
      return
    }

    const validatedItems = items.map((payload) => {
      const data = Buffer.from(payload.data)
      if (data.length === 0 || data.length > MEDIA_SEND_MAX_BYTES) {
        throw new Error('Media payload is out of bounds')
      }
      const mimeType = payload.mimeType.trim().toLowerCase()
      if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;\s*[a-z0-9!#$&^_.+-]+=[a-z0-9!#$&^_.+-]+)*$/.test(mimeType)) {
        throw new Error('Invalid media MIME type')
      }
      if (payload.caption && payload.caption.length > 1_000) {
        throw new Error('Media caption is too long')
      }
      if (payload.kind === 'image') {
        if (!mimeType.startsWith('image/')) throw new Error('Image payload MIME mismatch')
      } else if (payload.kind === 'video') {
        if (!mimeType.startsWith('video/')) throw new Error('Video payload MIME mismatch')
      } else {
        throw new Error('Album only supports image and video media payloads')
      }
      return { payload, data, mimeType }
    })

    const expectedImageCount = validatedItems.filter((entry) => entry.payload.kind === 'image').length
    const expectedVideoCount = validatedItems.filter((entry) => entry.payload.kind === 'video').length
    const socket = this.requireSocket()

    let parentResult: Awaited<ReturnType<WASocket['sendMessage']>> | undefined
    try {
      await this.sendGate.acquireSendPermit(priority)
      parentResult = await withTimeout(
        socket.sendMessage(remoteJid, {
          album: {
            ...(expectedImageCount > 0 ? { expectedImageCount } : {}),
            ...(expectedVideoCount > 0 ? { expectedVideoCount } : {}),
          },
        }),
        20_000,
        'framework album parent response',
      )
    } catch (error) {
      this.logger.warn(
        { remoteJid, itemCount: items.length, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Album parent send failed; falling back to sequential sendMedia',
      )
      for (const item of items) {
        await this.sendMedia(remoteJid, item, { priority })
      }
      return
    }

    if (!parentResult?.key) {
      this.logger.warn({ remoteJid, itemCount: items.length }, 'Album parent returned no message key; falling back to sequential sendMedia')
      for (const item of items) {
        await this.sendMedia(remoteJid, item, { priority })
      }
      return
    }

    for (const { payload, data, mimeType } of validatedItems) {
      const releaseMediaSlot = await this.sendGate.acquireMediaSlot()
      try {
        await this.sendGate.acquireSendPermit(priority)
        const content = payload.kind === 'video'
          ? {
              video: data,
              mimetype: mimeType,
              ...(payload.caption ? { caption: payload.caption } : {}),
              ...(payload.gifPlayback ? { gifPlayback: true } : {}),
              ...(payload.mentions && payload.mentions.length > 0 ? { mentions: [...payload.mentions] } : {}),
              albumParentKey: parentResult.key,
            }
          : {
              image: data,
              mimetype: mimeType,
              ...(payload.caption ? { caption: payload.caption } : {}),
              ...(payload.mentions && payload.mentions.length > 0 ? { mentions: [...payload.mentions] } : {}),
              albumParentKey: parentResult.key,
            }
        await withTimeout(socket.sendMessage(remoteJid, content), 120_000, 'framework album item response')
      } finally {
        releaseMediaSlot()
      }
    }
  }

  async sendNativeQuickReplies(remoteJid: string, payload: NativeQuickReplyPayload): Promise<void> {
    const socket = this.requireSocket()
    await this.sendGate.acquireSendPermit()
    if (!remoteJid || payload.buttons.length === 0 || payload.buttons.length > 3) throw new Error('Invalid native quick-reply payload')

    const message = proto.Message.create({
      interactiveMessage: proto.Message.InteractiveMessage.create({
        body: proto.Message.InteractiveMessage.Body.create({ text: payload.body }),
        ...(payload.footer ? { footer: proto.Message.InteractiveMessage.Footer.create({ text: payload.footer }) } : {}),
        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
          messageVersion: 1,
          buttons: payload.buttons.map((button) => proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({ display_text: button.title, id: button.id }),
          })),
        }),
      }),
    })

    await withTimeout(
      socket.relayMessage(remoteJid, message, {
        messageId: generateMessageIDV2(socket.user?.id),
        additionalNodes: nativeFlowAdditionalNodes(remoteJid),
      }),
      20_000,
      'native quick-reply response',
    )
  }

  async listParticipatingGroups(): Promise<readonly WhatsAppGroupSummary[]> {
    const socket = this.requireSocket()

    const groups = await withTimeout(socket.groupFetchAllParticipating(), 10_000, 'participating group lookup')
    return Object.entries(groups)
      .filter(([jid]) => isGroupJid(jid))
      .map(([jid, metadata]) => ({
        jid,
        subject: metadata.subject?.trim() || 'Unnamed group',
      }))
      .sort((left, right) => left.subject.localeCompare(right.subject) || left.jid.localeCompare(right.jid))
  }

  async getGroupMetadata(
    groupJid: string,
    options?: { readonly bypassCache?: boolean },
  ): Promise<WhatsAppGroupMetadata> {
    if (!isGroupJid(groupJid)) throw new Error('group metadata is only available for WhatsApp groups')
    if (!options?.bypassCache) {
      const cached = this.groupMetadataCache.get(groupJid)
      if (cached && cached.expiresAt > Date.now()) return cached.metadata
    }

    const socket = this.requireSocket()
    const ownLid = (socket.user as { lid?: string } | undefined)?.lid
    const ownPn = socket.user?.id

    const metadata = await withTimeout(socket.groupMetadata(groupJid), 10_000, 'group metadata lookup')
    const resolvePnForLid = async (lid: string) => {
      const normLid = jidNormalizedUser(lid)
      if (ownLid && ownPn && (normLid === jidNormalizedUser(ownLid) || normLid.split(':')[0] === ownLid.split(':')[0])) {
        this.noteIdentityMapping(normLid, ownPn)
        return ownPn
      }
      const phoneJid = await socket.signalRepository.lidMapping.getPNForLID(lid)
      if (phoneJid) this.noteIdentityMapping(normLid, phoneJid)
      return phoneJid
    }
    const participants = await Promise.all(metadata.participants.map(async (participant) => {
      // Metadata grup membawa kedua bentuk identitas peserta; catat
      // pasangannya agar peserta dikenali juga saat DM memakai bentuk lain.
      this.noteIdentityPair(participant.id, participant.phoneNumber)
      this.noteIdentityPair(participant.lid, participant.phoneNumber)
      const jid = await normalizeContactJid(participant.phoneNumber ?? participant.id, resolvePnForLid)
      const role: GroupParticipantRole = participant.admin === 'superadmin'
        ? 'superadmin'
        : participant.admin === 'admin'
          ? 'admin'
          : participant.admin
            ? 'unknown'
            : 'member'
      return { jid, role }
    }))
    const ownerJid = metadata.owner
      ? await normalizeContactJid(metadata.owner, resolvePnForLid)
      : undefined
    const subject = metadata.subject?.trim() || 'Unnamed group'
    const description = metadata.desc?.trim() || undefined
    const result: WhatsAppGroupMetadata = {
      jid: groupJid,
      subject,
      ...(ownerJid ? { ownerJid } : {}),
      ...(description ? { description } : {}),
      announce: Boolean(metadata.announce),
      participants,
    }
    this.groupMetadataCache.set(groupJid, { metadata: result, expiresAt: Date.now() + 300_000 })
    return result
  }

  async groupParticipantsUpdate(
    groupJid: string,
    participantJids: readonly string[],
    action: GroupModerationAction,
  ): Promise<readonly WhatsAppGroupParticipantActionResult[]> {
    if (!isGroupJid(groupJid)) throw new Error('group participant update is only available for WhatsApp groups')
    if (participantJids.length < 1 || participantJids.length > 20) throw new Error('group participant update target count is out of bounds')
    const socket = this.requireSocket()

    const normalizedJids = [...new Set(await Promise.all(participantJids.map((jid) => normalizeContactJid(jid, this.resolvePnForLid))))]
    if (normalizedJids.length === 0) throw new Error('group participant update requires at least one target')

    try {
      this.groupMetadataCache.delete(groupJid)
      const results = await withTimeout(socket.groupParticipantsUpdate(groupJid, normalizedJids, action), 20_000, 'group participant update')
      return Promise.all(results.map(async (result, index) => ({
        participantJid: result.jid
          ? await normalizeContactJid(result.jid, this.resolvePnForLid)
          : normalizedJids[index] ?? 'unknown',
        status: result.status === '200' ? 'ok' : (typeof result.status === 'string' && result.status ? result.status : 'unknown'),
      })))
    } catch (error) {
      this.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'group participant update failed')
      throw error
    }
  }

  async groupSettingUpdate(groupJid: string, setting: GroupSettingValue): Promise<void> {
    if (!isGroupJid(groupJid)) throw new Error('group setting update is only available for WhatsApp groups')
    const socket = this.requireSocket()

    try {
      this.groupMetadataCache.delete(groupJid)
      await withTimeout(socket.groupSettingUpdate(groupJid, setting), 20_000, 'group setting update')
      this.groupMetadataCache.delete(groupJid)
    } catch (error) {
      this.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'group setting update failed')
      throw error
    }
  }

  async getGroupInviteLink(groupJid: string): Promise<string | undefined> {
    if (!isGroupJid(groupJid)) throw new Error('group invite link is only available for WhatsApp groups')
    const socket = this.requireSocket()
    const code = await withTimeout(socket.groupInviteCode(groupJid), 10_000, 'group invite link lookup')
    return code ? `https://chat.whatsapp.com/${code}` : undefined
  }

  async groupRevokeInvite(groupJid: string): Promise<string | undefined> {
    if (!isGroupJid(groupJid)) throw new Error('group invite revoke is only available for WhatsApp groups')
    const socket = this.requireSocket()
    try {
      return await withTimeout(socket.groupRevokeInvite(groupJid), 20_000, 'group invite revoke')
    } catch (error) {
      this.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'group invite revoke failed')
      throw error
    }
  }

  async deleteMessage(remoteJid: string, key: { readonly id: string; readonly remoteJid?: string; readonly fromMe?: boolean; readonly participant?: string }): Promise<void> {
    const socket = this.requireSocket()
    try {
      const isGroup = isGroupJid(remoteJid)
      let targetParticipant: string | undefined
      if (isGroup && key.participant) {
        targetParticipant = jidNormalizedUser(key.participant)
      }
      await withTimeout(
        socket.sendMessage(remoteJid, {
          delete: {
            id: key.id,
            remoteJid: key.remoteJid ?? remoteJid,
            fromMe: key.fromMe ?? false,
            ...(targetParticipant ? { participant: targetParticipant } : {}),
          },
        }),
        20_000,
        'delete message',
      )
    } catch (error) {
      this.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', remoteJid, messageId: key.id }, 'delete message failed')
      throw error
    }
  }

  deleteStoredMessage(remoteJid: string, id: string): boolean {
    return this.storage.deleteStoredMessage({ remoteJid, id })
  }

  async sendReaction(
    remoteJid: string,
    key: { readonly id: string; readonly remoteJid?: string; readonly fromMe?: boolean; readonly participant?: string },
    emoji: string,
  ): Promise<void> {
    const socket = this.socket
    if (!socket || !this.isConnected) return
    try {
      const isGroup = isGroupJid(remoteJid)
      let targetParticipant: string | undefined
      if (isGroup) {
        targetParticipant = key.participant
        if (targetParticipant && !targetParticipant.endsWith('@lid') && (socket as any).signalRepository?.lidMapping?.getLIDForPN) {
          try {
            const mappedLid = await (socket as any).signalRepository.lidMapping.getLIDForPN(targetParticipant)
            if (mappedLid) targetParticipant = mappedLid
          } catch {}
        }
      }
      await withTimeout(
        socket.sendMessage(remoteJid, {
          react: {
            text: emoji,
            key: {
              id: key.id,
              remoteJid: key.remoteJid ?? remoteJid,
              fromMe: key.fromMe ?? false,
              ...(targetParticipant ? { participant: targetParticipant } : {}),
            },
          },
        }),
        10_000,
        'send reaction',
      )
    } catch (error) {
      this.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', remoteJid, messageId: key.id }, 'send reaction failed')
    }
  }

  async sendPresenceUpdate(
    remoteJid: string,
    type: 'composing' | 'recording' | 'paused',
  ): Promise<void> {
    const socket = this.socket
    if (!socket || !this.isConnected) return
    try {
      if (type !== 'paused' && typeof socket.presenceSubscribe === 'function' && !this.presenceSubscribedJids.has(remoteJid)) {
        this.presenceSubscribedJids.add(remoteJid)
        void socket.presenceSubscribe(remoteJid).catch(() => {})
      }
      await socket.sendPresenceUpdate(type, remoteJid)
    } catch (error) {
      this.logger.debug({ errorName: error instanceof Error ? error.name : 'UnknownError', remoteJid, type }, 'failed to send presence update')
    }
  }

  private async resolveGroupName(remoteJid: string): Promise<string | undefined> {
    if (!isGroupJid(remoteJid)) return undefined

    const cached = this.groupNameCache.get(remoteJid)
    if (cached && cached.expiresAt > Date.now()) return cached.name

    if (this.redis?.isEnabled) {
      const sharedName = await this.redis.cacheGet<string>('group-name', remoteJid)
      if (sharedName) {
        this.groupNameCache.set(remoteJid, { name: sharedName, expiresAt: Date.now() + 300_000 })
        return sharedName
      }
    }

    const socket = this.socket
    if (!socket) return undefined

    try {
      const metadata = await withTimeout(socket.groupMetadata(remoteJid), 10_000, 'group metadata lookup')
      const name = metadata.subject?.trim()
      if (name) {
        this.groupNameCache.set(remoteJid, { name, expiresAt: Date.now() + 300_000 })
        if (this.redis?.isEnabled) await this.redis.cacheSet('group-name', remoteJid, name, 300)
      }
      return name || undefined
    } catch (error) {
      this.logger.debug({ err: error, remoteJid }, 'group metadata lookup failed')
      return undefined
    }
  }

  async start(): Promise<void> {
    this.stopping = false
    if (!this.config.WHATSAPP_ENABLED) {
      this.status = 'idle'
      this.logger.warn('WhatsApp integration disabled; Allybot is running in maintenance mode')
      await this.emitConnectionState({ status: 'idle', reason: 'whatsapp_disabled', at: Date.now() })
      return
    }

    this.startWatchdog()
    await this.startSocket()
  }

  async close(): Promise<void> {
    this.stopping = true
    this.status = 'stopping'
    this.stopWatchdog()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }

    const socket = this.socket
    this.socket = undefined
    if (socket) {
      try {
        await socket.ws.close()
      } catch (error) {
        this.logger.warn({ err: error }, 'socket close returned an error')
      }
    }
    this.status = 'idle'
    await this.emitConnectionState({ status: 'idle', at: Date.now() })
  }

  private async startSocket(): Promise<void> {
    if (this.stopping || !this.config.WHATSAPP_ENABLED || this.starting || this.socket) return

    this.starting = true
    this.status = 'connecting'
    const generation = ++this.generation
    const childLogger = this.logger.child({ component: 'whatsapp', generation })

    try {
      const creds = this.storage.loadCreds()
      const integrity = this.storage.verifyIntegrity()
      if (!integrity.valid) {
        throw new AllybotError(
          `Authentication state integrity check failed: ${integrity.reason ?? 'unknown reason'}`,
          'authentication',
        )
      }
      childLogger.info({ keyCount: integrity.keyCount }, 'authentication state integrity verified')
      const keys = makeCacheableSignalKeyStore(this.storage.createKeyStore(), childLogger)
      const FALLBACK_WA_VERSION: [number, number, number] = [2, 3000, 1056665813]
      let waVersion: [number, number, number] = FALLBACK_WA_VERSION
      try {
        const latest = await fetchLatestWaWebVersion({})
        if (latest?.isLatest && Array.isArray(latest.version) && latest.version.length === 3) {
          waVersion = latest.version as [number, number, number]
        }
      } catch (err) {
        childLogger.warn({ err, fallback: FALLBACK_WA_VERSION }, 'failed fetching latest WA Web version, using fallback')
      }
      const socket = makeWASocket({
        version: waVersion,
        auth: { creds, keys },
        browser: companionBrowser(),
        markOnlineOnConnect: true,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => this.config.ENABLE_HISTORY_SYNC,
        logger: childLogger,
        msgRetryCounterCache: this.retryCounterCache,
        getMessage: (key) => this.storage.getMessage(key),
        // Baileys 7.2.0 shrank the in-memory retry cache to 256 messages with
        // no TTL (was 512 for 5 minutes); keep the previous sizing so retry
        // receipts behave as before.
        recentMessageCache: { maxMessages: 512, ttlMs: 300_000 },
      })

      this.socket = socket
      this.attachEventProcessor(socket, creds, generation, childLogger)
    } catch (error) {
      this.status = error instanceof AllybotError && error.category === 'authentication' ? 'needs_auth' : 'failed'
      childLogger.error({ err: error }, 'socket creation failed')
      if (!(error instanceof AllybotError) || error.retryable) {
        this.scheduleReconnect('socket_creation_failed')
      } else {
        childLogger.error('non-retryable core failure; automatic reconnect disabled')
      }
    } finally {
      this.starting = false
    }
  }

  private attachEventProcessor(
    socket: WASocket,
    creds: ReturnType<SqliteStorage['loadCreds']>,
    generation: number,
    logger: AppLogger,
  ): void {
    const ws = (socket as unknown as { ws?: { on?: (ev: string, fn: (node: any) => void) => void } }).ws
    ws?.on?.('CB:notification,type:companion_reg_refresh', (node: any) => {
      logger.info({ stanza: 'companion_reg_refresh', attrKeys: Object.keys(node?.attrs ?? {}) }, 'pairing stanza received')
    })
    ws?.on?.('CB:stream:error', (node: any) => {
      logger.warn({ stanza: 'stream:error', attrs: node?.attrs ?? {} }, 'pairing stanza received')
    })
    socket.ev.process(async (events: Partial<BaileysEventMap>) => {
      if (this.socket !== socket || generation !== this.generation) return
      this.lastActivityAt = Date.now()

      const connectionUpdate = events['connection.update']
      if (connectionUpdate) {
        await this.handleConnectionUpdate(socket, creds, connectionUpdate, logger, generation)
        if (connectionUpdate.connection) {
          await this.emitConnectionState({ status: this.status, at: Date.now() })
        }
      }

      const credsUpdate = events['creds.update']
      if (credsUpdate) {
        Object.assign(creds, credsUpdate)
        this.storage.saveCreds(creds)
      }

      const contactsUpdate = events['contacts.update']
      if (contactsUpdate) {
        for (const contact of contactsUpdate) {
          if (contact.id && contact.notify) {
            this.storage.saveContactName(contact.id, contact.notify)
          }
        }
      }

      const messageUpsert = events['messages.upsert']
      if (messageUpsert) {
        for (const msg of messageUpsert.messages) {
          if (msg.pushName) {
            const sender = msg.key.participant || msg.key.remoteJid
            if (sender && !msg.key.fromMe) {
              this.storage.saveContactName(sender, msg.pushName)
              if (msg.key.participantAlt) {
                this.storage.saveContactName(msg.key.participantAlt, msg.pushName)
              }
            }
          }
        }
        if (messageUpsert.type === 'notify') {
          void this.handleMessages(socket, messageUpsert, logger).catch((err) => {
            logger.warn({ err }, 'background handleMessages persistence failed')
          })
          await this.emitMessages(messageUpsert.messages)
        } else {
          await this.handleMessages(socket, messageUpsert, logger).catch((err) => {
            logger.warn({ err }, 'handleMessages persistence failed')
          })
        }
      }

      const groupsUpdate = events['groups.update']
      if (groupsUpdate) {
        for (const update of groupsUpdate) {
          if (update.id) {
            this.groupMetadataCache.delete(update.id)
            this.groupNameCache.delete(update.id)
          }
        }
      }

      const participantUpdate = events['group-participants.update']
      if (participantUpdate) await this.emitGroupParticipantUpdate(participantUpdate)
    })
  }

  private async handleConnectionUpdate(
    socket: WASocket,
    creds: ReturnType<SqliteStorage['loadCreds']>,
    update: BaileysEventMap['connection.update'],
    logger: AppLogger,
    generation: number,
  ): Promise<void> {
    const { connection, lastDisconnect, qr } = update

    if (qr && !creds.registered) {
      if (this.config.QR_ENABLED) {
        logger.info('QR received; scan it from WhatsApp Linked Devices')
        formatQr(qr)
      }

      if (this.config.PAIRING_ENABLED && this.config.PAIRING_PHONE_NUMBER && this.pairingCodeGuard.tryAcquire(generation)) {
        try {
          const code = await withTimeout(
            socket.requestPairingCode(this.config.PAIRING_PHONE_NUMBER),
            30000,
            'pairing code request',
          )
          logger.info({ pairingCode: code }, 'pairing code generated')
        } catch (error) {
          logger.error({ pairingError: describePairingError(error) }, 'pairing code request failed')
        }
      }
    }

    if (connection === 'connecting') {
      this.status = 'connecting'
      logger.info('connecting to WhatsApp')
      return
    }

    if (connection === 'open') {
      this.status = 'connected'
      this.failures = 0
      this.lastKeepAliveAt = Date.now()
      logger.info({ userJid: socket.user?.id }, 'WhatsApp connection opened')
      socket.sendPresenceUpdate('available').catch((err) => {
        logger.warn({ err }, 'failed to send initial presence keep-alive')
      })
      return
    }

    if (connection !== 'close') return

    this.socket = undefined
    const statusCode = statusCodeFromError(lastDisconnect?.error)
    logger.warn({ statusCode, pairingError: describePairingError(lastDisconnect?.error) }, 'WhatsApp connection closed')

    if (this.stopping) return

    if (statusCode === DisconnectReason.loggedOut) {
      this.status = 'needs_auth'
      logger.error('WhatsApp session is logged out; operator re-authentication is required')
      return
    }

    if (statusCode === 408 && !creds.registered) {
      this.status = 'failed'
      logger.error('WhatsApp QR/pairing timed out (408) before registration; pausing automatic reconnect')
      return
    }

    if (statusCode === DisconnectReason.connectionReplaced) {
      this.status = 'failed'
      logger.error('WhatsApp session was replaced by another connection; manual action is required')
      return
    }

    this.scheduleReconnect(`connection_closed_${statusCode ?? 'unknown'}`)
  }

  private async handleMessages(
    _socket: WASocket,
    upsert: BaileysEventMap['messages.upsert'],
    logger: AppLogger,
  ): Promise<void> {
    if (upsert.requestId) {
      logger.warn({ requestId: upsert.requestId }, 'dropping messages.upsert with requestId')
      return
    }

    if (upsert.type !== 'notify') return
    const messagesToSave = upsert.messages.filter((msg) => {
      const text = extractText(msg)?.trim()
      if (!text) return true
      const isFeedbackCmd = /^[!/.#](?:suggest|saran|report|lapor)(?:\s|$)/i.test(text)
      if (isFeedbackCmd) {
        // If it's pure text without direct media, skip persisting in message cache
        const hasMedia = Boolean(
          msg.message?.imageMessage ||
          msg.message?.videoMessage ||
          msg.message?.documentMessage,
        )
        if (!hasMedia) {
          return false
        }
      }
      return true
    })
    if (messagesToSave.length > 0) {
      this.storage.saveMessages(messagesToSave)
    }
  }

  private async emitMessages(messages: readonly WAMessage[]): Promise<void> {
    const normalized = (await Promise.all(messages.map(async (message): Promise<CoreMessage | undefined> => {
      const remoteJid = message.key.remoteJid
      const id = message.key.id
      if (!remoteJid || !id) return undefined
      const dedupKey = `${remoteJid}:${id}`
      if (await this.isDuplicate(dedupKey)) {
        this.logger.debug({ remoteJid }, 'duplicate message ignored')
        return undefined
      }
      const receivedAt = Date.now()
      const timestamp = normalizeMessageTimestamp(message.messageTimestamp)
      const contextInfo = extractContextInfo(message)
      // Pasangan LID <-> nomor yang dibawa kunci pesan dicatat sebelum
      // handler mana pun berjalan, supaya identitas pengirim dikenali di
      // kedua bentuknya (join grup vs DM bisa beda bentuk).
      this.noteIdentityPair(message.key.participant, message.key.participantAlt)
      this.noteIdentityPair(remoteJid, message.key.remoteJidAlt)
      const rawSenderJid = message.key.participantAlt ?? message.key.remoteJidAlt ?? message.key.participant ?? (message.key.fromMe ? undefined : remoteJid)
      const senderJid = rawSenderJid ? await normalizeContactJid(rawSenderJid, this.resolvePnForLid) : undefined
      const mentionedJids: readonly string[] = [...new Set(await Promise.all(
        extractMentionedJids(message).map((jid) => normalizeContactJid(jid, this.resolvePnForLid)),
      ))]
      const text = extractText(message)
      const moderationText = extractModerationText(message)
      const buttonId = extractButtonId(message)
      const quotedText = extractMessageText(contextInfo?.quotedMessage)
      const quotedMessageId = contextInfo?.stanzaId
      const media = mediaDescriptorFromContent(message.message)
      const quotedMedia = mediaDescriptorFromContent(contextInfo?.quotedMessage, true)
      const nonTextKind = nonTextKindFromContent(message.message)
      const isForwarded =
        contextInfo?.isForwarded === true ||
        (typeof contextInfo?.forwardingScore === 'number' && contextInfo.forwardingScore > 0)
      const rawQuotedSenderJid = contextInfo?.participant
      const quotedSenderJid = rawQuotedSenderJid
        ? await normalizeContactJid(rawQuotedSenderJid, this.resolvePnForLid)
        : undefined
      const cachedGroup = this.groupNameCache.get(remoteJid)
      const groupName = cachedGroup && cachedGroup.expiresAt > Date.now()
        ? cachedGroup.name
        : undefined
      if (!groupName && (mentionedJids.length > 0 || quotedSenderJid)) {
        void this.resolveGroupName(remoteJid)
      }
      const rawKey: CoreMessageKey = {
        id,
        remoteJid,
        fromMe: Boolean(message.key.fromMe),
        ...(message.key.participant ? { participant: message.key.participant } : {}),
      }
      return {
        id,
        remoteJid,
        rawKey,
        ...(rawQuotedSenderJid ? { rawQuotedSenderJid } : {}),
        ...(message.pushName ? { pushName: message.pushName } : {}),
        ...(senderJid ? { senderJid } : {}),
        ...(mentionedJids.length > 0 ? { mentionedJids } : {}),
        ...(text ? { text } : {}),
        ...(moderationText && moderationText !== text ? { moderationText } : {}),
        ...(buttonId ? { buttonId } : {}),
        ...(quotedText ? { quotedText } : {}),
        ...(typeof quotedMessageId === 'string' && quotedMessageId.length > 0 ? { quotedMessageId } : {}),
        ...(quotedSenderJid ? { quotedSenderJid } : {}),
        ...(media ? { media } : {}),
        ...(quotedMedia ? { quotedMedia } : {}),
        ...(nonTextKind ? { nonTextKind } : {}),
        ...(isForwarded ? { isForwarded: true } : {}),
        ...(groupName ? { groupName } : {}),
        timestamp,
        receivedAt,
        fromMe: Boolean(message.key.fromMe),
      } satisfies CoreMessage
    }))).filter((message): message is CoreMessage => Boolean(message))

    await dispatchByChat(normalized, async (message) => {
      const results = await Promise.allSettled([...this.messageListeners].map((listener) => listener(message)))
      for (const result of results) {
        if (result.status === 'rejected') {
          this.logger.error({ err: result.reason, messageId: message.id }, 'core message listener failed')
        }
      }
    })
  }

  private async emitGroupParticipantUpdate(
    update: BaileysEventMap['group-participants.update'],
  ): Promise<void> {
    const rawParticipantJids = update.participants
      .map((participant) => participant.phoneNumber ?? participant.id)
      .filter((jid): jid is string => Boolean(jid))

    if (!update.id || rawParticipantJids.length === 0) return
    this.groupMetadataCache.delete(update.id)

    const participantJids = (
      await Promise.all(rawParticipantJids.map((jid) => normalizeContactJid(jid, this.resolvePnForLid)))
    ).filter((jid): jid is string => Boolean(jid))
    if (participantJids.length === 0) return

    // Collect display names from Baileys Contact.notify / Contact.name
    const participantNames = new Map<string, string>()
    for (let i = 0; i < update.participants.length; i++) {
      const participant = update.participants[i]!
      const rawJid = participant.phoneNumber ?? participant.id
      const normalizedJid = (rawJid ? await normalizeContactJid(rawJid, this.resolvePnForLid) : undefined) ?? rawJid
      const displayName = (participant.notify ?? participant.name ?? '').trim()
      if (normalizedJid && displayName && !/^[+0-9@:._\s-]+$/.test(displayName)) {
        participantNames.set(normalizedJid, displayName.slice(0, 50))
        this.storage.saveContactName(normalizedJid, displayName.slice(0, 50))
      }
    }
    for (const jid of participantJids) {
      if (!participantNames.has(jid)) {
        const cached = this.storage.getContactName(jid)
        if (cached) participantNames.set(jid, cached)
      }
    }

    const groupName = await this.resolveGroupName(update.id)
    const event: CoreGroupParticipantUpdate = {
      groupJid: update.id,
      ...(groupName ? { groupName } : {}),
      action: update.action,
      participantJids,
      ...(participantNames.size > 0 ? { participantNames } : {}),
      at: Date.now(),
    }

    const results = await Promise.allSettled([...this.groupParticipantListeners].map((listener) => listener(event)))
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error({ err: result.reason, groupJid: update.id, action: update.action }, 'group participant listener failed')
      }
    }
  }

  private async emitConnectionState(event: CoreConnectionState): Promise<void> {
    const results = await Promise.allSettled([...this.connectionListeners].map((listener) => listener(event)))
    for (const result of results) {
      if (result.status === 'rejected') this.logger.error({ err: result.reason, status: event.status }, 'core connection listener failed')
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopping || !this.config.WHATSAPP_ENABLED || this.reconnectTimer) return

    this.failures += 1
    const exponential = Math.min(
      this.config.MAX_RECONNECT_DELAY_MS,
      2000 * 2 ** Math.min(this.failures - 1, 8),
    )
    const jitter = Math.floor(Math.random() * Math.max(250, exponential * 0.2))
    const delay = Math.min(this.config.MAX_RECONNECT_DELAY_MS, exponential + jitter)
    this.status = 'reconnecting'
    this.logger.warn({ reason, failures: this.failures, delayMs: delay }, 'reconnect scheduled')

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.startSocket()
    }, delay)
  }

  private startWatchdog(): void {
    if (this.watchdogTimer) return
    this.watchdogTimer = setInterval(() => {
      void this.watchdogTick()
    }, 30000)
    this.watchdogTimer.unref?.()
  }

  private stopWatchdog(): void {
    if (!this.watchdogTimer) return
    clearInterval(this.watchdogTimer)
    this.watchdogTimer = undefined
  }

  private async watchdogTick(): Promise<void> {
    const socket = this.socket
    if (this.stopping || !socket || this.status !== 'connected') return

    if (!socket.ws.isOpen) {
      this.logger.warn({ lastActivityAgeMs: Date.now() - this.lastActivityAt }, 'watchdog found a closed socket')
      this.socket = undefined
      try {
        await socket.ws.close()
      } catch (error) {
        this.logger.debug({ err: error }, 'watchdog socket close returned an error')
      }
      this.scheduleReconnect('watchdog_closed_socket')
      return
    }

    // Periodic presence keep-alive ping (every 4 hours)
    const now = Date.now()
    const KEEP_ALIVE_INTERVAL_MS = 4 * 60 * 60 * 1000
    if (now - this.lastKeepAliveAt >= KEEP_ALIVE_INTERVAL_MS) {
      this.lastKeepAliveAt = now
      socket.sendPresenceUpdate('available').catch((err) => {
        this.logger.warn({ err }, 'failed to send periodic presence keep-alive')
      })
      this.logger.info('WhatsApp presence keep-alive sent')
    }
  }

  private async isDuplicate(key: string): Promise<boolean> {
    const now = Date.now()
    if (now - this.lastDedupCleanupAt > 60_000) {
      this.lastDedupCleanupAt = now
      for (const [oldKey, seenAt] of this.seenMessages) {
        if (now - seenAt > 10 * 60 * 1000) this.seenMessages.delete(oldKey)
      }
    }
    if (this.seenMessages.has(key)) return true

    if (this.redis?.isEnabled) {
      const remembered = await this.redis.rememberOnce('message-dedupe', key, 600)
      if (remembered === true) {
        this.rememberLocally(key, now)
        return false
      }
      if (remembered === false) return true
    }

    this.rememberLocally(key, now)
    return false
  }

  private rememberLocally(key: string, now: number): void {
    this.seenMessages.set(key, now)
    if (this.seenMessages.size > 5000) {
      const oldest = this.seenMessages.keys().next().value
      if (oldest) this.seenMessages.delete(oldest)
    }
  }
}
