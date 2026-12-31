import type { Logger } from 'pino'
import type { StructuredOutput } from '../services/output-formatter.js'

export type CoreConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'needs_auth'
  | 'reconnecting'
  | 'stopping'
  | 'failed'

export type CoreMediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker'
export type CoreNonTextKind = 'ptv' | 'poll' | 'contact' | 'location' | 'event' | 'album' | 'order' | 'interactive'
export interface CoreMediaDescriptor {
  readonly kind: CoreMediaKind
  readonly mimeType?: string
  readonly sizeBytes?: number
  readonly width?: number
  readonly height?: number
  readonly durationSeconds?: number
  readonly quoted?: boolean
  /**
   * Khusus audio: true = voice note (push-to-talk, jalur STT),
   * false = file audio (jalur multimodal). Undefined = tidak diketahui
   * (descriptor lama/mock) — perlakukan sebagai voice note.
   */
  readonly ptt?: boolean
  /** Nama file asli (dokumen/audio), untuk ekstensi/format saja. */
  readonly fileName?: string
}
export interface CoreMessageKey {
  readonly id: string
  readonly remoteJid?: string
  readonly fromMe?: boolean
  readonly participant?: string
}

export interface CoreMessage {
  readonly rawKey?: CoreMessageKey
  readonly rawQuotedSenderJid?: string
  readonly id: string
  readonly remoteJid: string
  readonly senderJid?: string
  readonly mentionedJids?: readonly string[]
  readonly text?: string
  /** Teks permukaan moderasi: caption/poll/contact/location/event/interaktif + hasil edit. Tidak dipakai dispatch command/AI. */
  readonly moderationText?: string
  readonly buttonId?: string
  readonly quotedText?: string
  readonly quotedMessageId?: string
  readonly quotedSenderJid?: string
  readonly media?: CoreMediaDescriptor
  readonly quotedMedia?: CoreMediaDescriptor
  readonly nonTextKind?: CoreNonTextKind
  readonly isForwarded?: boolean
  readonly groupName?: string
  readonly pushName?: string
  /** Epoch timestamp in milliseconds from the message payload. */
  readonly timestamp: number
  /** Local adapter arrival time in milliseconds, when available. */
  readonly receivedAt?: number
  readonly fromMe: boolean
}

export interface CoreConnectionState {
  readonly status: CoreConnectionStatus
  readonly reason?: string
  readonly at: number
}

export type GroupParticipantAction = 'add' | 'remove' | 'promote' | 'demote' | 'modify'
export type GroupModerationAction = 'add' | 'remove' | 'promote' | 'demote'
export type GroupSettingValue = 'announcement' | 'not_announcement' | 'locked' | 'unlocked'

export interface WhatsAppGroupParticipantActionResult {
  readonly participantJid: string
  readonly status: string
}

/** Status per-peserta yang berarti WhatsApp benar-benar menjalankan aksi. */
export function isParticipantActionSuccess(status: string): boolean {
  return status === 'ok' || status === '200'
}

/**
 * A3 (audit 2026-12-18): WhatsApp bisa menolak aksi peserta per target
 * (mis. 403 bot bukan admin) TANPA melempar exception — hasil per peserta
 * membawa statusnya. Pemanggil yang mengabaikan hasil akan mengklaim sukses
 * palsu. Helper ini mengubah penolakan (atau hasil kosong/tidak ada, yang
 * berarti tidak terkonfirmasi) menjadi exception agar jalur catch jujur
 * pemanggil yang berjalan. Pesan error hanya memuat aksi + status, tanpa JID.
 */
export function assertParticipantActionsSucceeded(
  results: readonly WhatsAppGroupParticipantActionResult[] | undefined,
  action: GroupModerationAction,
): void {
  const failed = (results ?? []).filter((r) => !isParticipantActionSuccess(r.status))
  if (!results || results.length === 0 || failed.length > 0) {
    const status = failed[0]?.status ?? 'no-result'
    const error = new Error(
      `group participant ${action} not confirmed by WhatsApp (status ${status})`,
    ) as Error & { statusCode?: number }
    const numericStatus = Number(status)
    if (Number.isInteger(numericStatus) && numericStatus > 0) {
      error.statusCode = numericStatus
    }
    throw error
  }
}

export interface CoreGroupParticipantUpdate {
  readonly groupJid: string
  readonly groupName?: string
  readonly action: GroupParticipantAction
  readonly participantJids: readonly string[]
  /** Display names (notify/pushName) keyed by normalised JID, when available from the transport */
  readonly participantNames?: ReadonlyMap<string, string>
  readonly at: number
}

export type WhatsAppSendPriority = 'high' | 'normal' | 'low'

export interface WhatsAppSendOptions {
  readonly mentions?: readonly string[]
  readonly mentionAll?: boolean
  /**
   * Lane antrean SendGate. Total rate tidak berubah (burst 10, refill
   * 1/120ms); prioritas hanya menentukan urutan saat token habis.
   * Default 'normal'. 'high' untuk balasan interaktif yang ditunggu user,
   * 'low' untuk broadcast/DM massal/edit streaming.
   */
  readonly priority?: WhatsAppSendPriority
  /**
   * Internal: teks sudah melewati keputusan formatter terpusat
   * (context.reply / sendStructuredText), jadi choke point sendText
   * tidak shadow-compare dua kali. Handler tidak perlu mengisinya.
   */
  readonly outputFormatterHandled?: boolean
}

/** Key pesan yang baru terkirim; cukup untuk edit/reaction berikutnya. */
export interface WhatsAppSentMessageKey {
  readonly id: string
  readonly remoteJid: string
  readonly fromMe: boolean
}
export type WhatsAppMediaSource = 'direct' | 'quoted'
export interface WhatsAppMediaLimits {
  readonly maxBytes: number
  readonly timeoutMs?: number
}
export interface WhatsAppMediaPayload {
  readonly kind: CoreMediaKind
  readonly data: Uint8Array
  readonly mimeType: string
  readonly caption?: string
  readonly fileName?: string
  readonly isAnimated?: boolean
  readonly durationSeconds?: number
  readonly gifPlayback?: boolean
  readonly ptt?: boolean
  readonly waveform?: Uint8Array
  readonly mentions?: readonly string[]
}

export interface WhatsAppPollOptions {
  readonly name: string
  readonly values: readonly string[]
  readonly selectableCount: number
}

export type GroupParticipantRole = 'member' | 'admin' | 'superadmin' | 'unknown'

export interface WhatsAppGroupParticipant {
  readonly jid: string
  readonly role: GroupParticipantRole
}

export interface WhatsAppGroupSummary {
  readonly jid: string
  readonly subject: string
}

export interface WhatsAppGroupMetadata {
  readonly jid: string
  readonly subject: string
  readonly ownerJid?: string
  readonly description?: string
  readonly announce?: boolean
  readonly participants: readonly WhatsAppGroupParticipant[]
}

export interface RuntimeCacheClearResult {
  readonly duplicateMessages: number
  readonly groupNames: number
  readonly retryCounters: number
}

export type WhatsAppPresenceType = 'composing' | 'recording' | 'paused'

export interface WhatsAppPort {
  readonly isConnected: boolean
  readonly currentStatus?: CoreConnectionStatus
  readonly userJid?: string
  readonly userLid?: string
  readonly socket?: unknown
  onMessage(listener: (message: CoreMessage) => Promise<void> | void): () => void
  onGroupParticipantUpdate(listener: (event: CoreGroupParticipantUpdate) => Promise<void> | void): () => void
  onConnectionState(listener: (event: CoreConnectionState) => Promise<void> | void): () => void
  sendText(remoteJid: string, text: string, options?: WhatsAppSendOptions): Promise<WhatsAppSentMessageKey | undefined>
  /**
   * Edit pesan yang sudah terkirim (mis. streaming jawaban AI). Melewati
   * SendGate dengan lane default 'low'. Throw saat gagal supaya caller
   * bisa fallback (mis. kirim pesan baru).
   */
  editText?(remoteJid: string, key: WhatsAppSentMessageKey, text: string, options?: WhatsAppSendOptions): Promise<void>
  sendSoundSticker?(remoteJid: string, payload: {
    readonly sticker: Uint8Array
    readonly audio: Uint8Array
    readonly isAnimated: boolean
    readonly durationSeconds: number
  }): Promise<void>
  sendStickerPack?(remoteJid: string, payload: {
    readonly packName: string
    readonly publisher: string
    readonly description?: string
    readonly caption?: string
    readonly stickerBuffers: readonly Buffer[]
    readonly stickerAnimatedFlags?: readonly boolean[]
  }): Promise<void>
  updateMemberLabel?(groupJid: string, label: string): Promise<void>
  sendNativePoll?(remoteJid: string, options: WhatsAppPollOptions): Promise<void>
  sendNativeQuickReplies?(remoteJid: string, payload: {
    readonly type: 'native_quick_reply'
    readonly body: string
    readonly footer?: string
    readonly buttons: readonly { readonly id: string; readonly title: string }[]
  }): Promise<void>
  sendLocation?(remoteJid: string, payload: {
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
  }): Promise<void>
  getGroupMetadata(groupJid: string, options?: { readonly bypassCache?: boolean }): Promise<WhatsAppGroupMetadata>
  listParticipatingGroups?(): Promise<readonly WhatsAppGroupSummary[]>
  groupParticipantsUpdate?(groupJid: string, participantJids: readonly string[], action: GroupModerationAction): Promise<readonly WhatsAppGroupParticipantActionResult[]>
  groupSettingUpdate?(groupJid: string, setting: GroupSettingValue): Promise<void>
  getGroupInviteLink(groupJid: string): Promise<string | undefined>
  groupRevokeInvite?(groupJid: string): Promise<string | undefined>
  groupLeave?(groupJid: string): Promise<void>
  clearRuntimeCaches?(): RuntimeCacheClearResult
  getSendGateMetrics?(): { activeMedia: number; mediaWaiters: number; maxWaiters: number; rejections: number }
  getDisplayName?(jid: string): string | undefined
  getProfilePictureUrl?(jid: string, type?: 'preview' | 'image', timeoutMs?: number): Promise<string | undefined>
  sendImage?(remoteJid: string, imageUrl: string, caption?: string): Promise<void>
  downloadMedia?(message: CoreMessage, source: WhatsAppMediaSource, limits: WhatsAppMediaLimits): Promise<WhatsAppMediaPayload>
  sendMedia?(remoteJid: string, payload: WhatsAppMediaPayload, options?: WhatsAppSendOptions): Promise<void>
  sendMediaAlbum?(
    remoteJid: string,
    items: readonly WhatsAppMediaPayload[],
    options?: WhatsAppSendOptions,
  ): Promise<void>
  deleteMessage?(remoteJid: string, key: { readonly id: string; readonly remoteJid?: string; readonly fromMe?: boolean; readonly participant?: string }): Promise<void>
  deleteStoredMessage?(remoteJid: string, id: string): boolean
  sendReaction?(
    remoteJid: string,
    key: { readonly id: string; readonly remoteJid?: string; readonly fromMe?: boolean; readonly participant?: string },
    emoji: string,
  ): Promise<void>
  sendPresenceUpdate?(remoteJid: string, type: WhatsAppPresenceType): Promise<void>
  start(): Promise<void>
  close(): Promise<void>
}

export interface FrameworkConfig {
  readonly commandPrefix: string
  readonly defaultCooldownMs: number
  readonly botOwnerJid?: string
  readonly databasePath?: string
  readonly codebaseExportEnabled?: boolean
  readonly codebaseExportPath?: string
  readonly codebaseExportMaxBytes?: number
  readonly characterGuideSessionTtlSeconds?: number
  readonly groupContextOocCooldownMs?: number
  readonly groupContextOocWindowMs?: number
  readonly groupContextOocMaxPerWindow?: number
  readonly officialOocGroupJid?: string
  readonly officialOocInviteLink?: string
  readonly officialGroupJids?: readonly string[]
  readonly rolePermissionMode?: string
}

// Rasio aspek native jalur gambar (tombol aspect ratio permukaan image).
export type ImageAspectRatio = '1:1' | '9:16' | '3:4' | '4:3' | '16:9'

// Opsi gambar terstruktur dari pemanggil agent (tool flow_studio).
// Kehadirannya menandai prompt sudah disusun agent (Inggris, hiper-
// spesifik), jadi handler img melewati wrapper/cleaner generik yang
// merusak hex/tanda kutip/tugas per referensi. aspectRatio kosong saat
// edit berarti ikut rasio gambar referensi.
export interface ImageDispatchOptions {
  readonly aspectRatio?: ImageAspectRatio
  readonly transparent?: boolean
}

// Opsi dispatch terstruktur di luar teks pesan: parameter yang tidak
// boleh disisipkan ke teks sintetis (parsing rapuh, bertabrakan dengan
// isi prompt). Diisi pemanggil internal; pesan user biasa tidak punya.
export interface CommandDispatchOptions {
  readonly image?: ImageDispatchOptions
}

export interface CommandContext {
  readonly message: CoreMessage
  readonly dispatchOptions?: CommandDispatchOptions
  readonly args: readonly string[]
  readonly commandName: string
  readonly prefix: string
  readonly config: FrameworkConfig
  readonly logger: Logger
  readonly services: ServiceRegistryLike
  readonly whatsapp: WhatsAppPort
  reply(text: string, options?: WhatsAppSendOptions): Promise<void>
  /**
   * Serahkan struktur formatter + teks legacy persis. Mode shadow/off
   * mengirim legacy; mode on hanya menerapkan struktur untuk kategori
   * termigrasi (spek format output v0.1). Opsional agar konteks
   * lama/mock tetap valid — pakai helper `replyStructured`.
   */
  replyStructured?(
    structured: StructuredOutput,
    legacyText: string,
    options?: WhatsAppSendOptions,
  ): Promise<void>
  react(emoji: string): Promise<void>
  sendPresence?(type: WhatsAppPresenceType): Promise<void>
}

export interface FreshnessPolicy {
  readonly maxAgeMs: number
}

export type CommandScope = 'group' | 'private' | 'both' | 'internal'

export interface CommandDefinition {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly description?: string
  readonly category?: string
  readonly menuOrder?: number
  readonly hidden?: boolean
  readonly permission?: string
  readonly cooldownMs?: number
  /** Opsional: batas command per jendela 60 detik khusus command ini (terpisah dari bucket global 15/menit). */
  readonly userRateLimitMax?: number
  readonly freshness?: FreshnessPolicy
  readonly scope?: CommandScope
  readonly validate?: (ctx: CommandContext) => string | undefined
  readonly handler: (ctx: CommandContext) => Promise<void> | void
}

export interface MiddlewareContext {
  readonly command: CommandDefinition
  readonly context: CommandContext
}

export type CommandMiddleware = (
  input: MiddlewareContext,
  next: () => Promise<void>,
) => Promise<void>

// Hasil nyata satu dispatch (A-M4, Fase 3 Wave 1). Sebelumnya `dispatch`
// mengembalikan `boolean` yang bernilai `true` di hampir semua jalur gagal
// (handler throw, penolakan permission/scope/kebijakan) sehingga pemanggil
// — terutama `dispatch_bot_tool` — melaporkan sukses palsu ke model.
// - 'ok': handler (atau balasan help) selesai tanpa throw.
// - 'denied': command dikenali tapi ditolak gerbang kebijakan (scope,
//   permission, validasi, cooldown, rate-limit, context policy, OOC gate).
// - 'failed': handler/middleware throw (fallback reply sudah dicoba).
// - 'not-found': token command tidak terdaftar.
// - 'ignored': pesan bukan pemanggilan command yang bisa di-dispatch
//   (fromMe, tanpa prefix/teks, freshness kedaluwarsa).
// `dispatchId` mengorelasikan hasil ini dengan event `command.before` /
// `command.executed` / `command.failed` dari dispatch yang sama.
export type CommandDispatchStatus = 'ok' | 'denied' | 'failed' | 'not-found' | 'ignored'

export interface CommandDispatchResult {
  readonly status: CommandDispatchStatus
  readonly command?: string
  readonly reason?: string
  readonly dispatchId: string
}

export interface CommandRegistryLike {
  register(command: CommandDefinition): () => void
  get(nameOrAlias: string): CommandDefinition | undefined
  dispatch(message: CoreMessage, options?: CommandDispatchOptions): Promise<CommandDispatchResult>
  list(): readonly CommandDefinition[]
}

export interface EventMap {
  'connection.changed': CoreConnectionState
  'message.received': CoreMessage
  'group.participants.changed': CoreGroupParticipantUpdate
  'command.before': { command: string; context: CommandContext; dispatchId: string }
  'command.executed': { command: string; context: CommandContext; dispatchId: string }
  'command.failed': { command: string; context: CommandContext; error: unknown; dispatchId: string }
  'plugin.loaded': { name: string }
  'plugin.failed': { name: string; error: unknown }
  'framework.error': { source: string; error: unknown }
  'framework.ready': { at: number }
}

export type EventName = keyof EventMap
export type EventListener<K extends EventName> = (
  event: EventMap[K],
) => Promise<void> | void

export interface EventBusLike {
  on<K extends EventName>(name: K, listener: EventListener<K>): () => void
  emit<K extends EventName>(name: K, event: EventMap[K]): Promise<void>
}

export interface ServiceContext {
  readonly logger: Logger
  readonly config: FrameworkConfig
  readonly services: ServiceRegistryLike
}

export interface Service {
  readonly name: string
  readonly dependencies?: readonly string[]
  initialize?(context: ServiceContext): Promise<void> | void
  shutdown?(context: ServiceContext): Promise<void> | void
}

export interface ServiceRegistryLike {
  register(service: Service): void
  get<T extends Service = Service>(name: string): T
  has(name: string): boolean
  initialize(context: Omit<ServiceContext, 'services'>): Promise<void>
  shutdown(context: Omit<ServiceContext, 'services'>): Promise<void>
  list(): readonly string[]
}

export type CommandPrefixResolver = (
  message: CoreMessage,
  services: ServiceRegistryLike,
  fallback: string,
) => string

export interface MessageGateResult {
  readonly allowed: boolean
  readonly reason?: string
}

export type MessageGate = (message: CoreMessage) => Promise<MessageGateResult> | MessageGateResult

export interface MessageGateRegistryLike {
  register(name: string, gate: MessageGate): () => void
  evaluate(message: CoreMessage): Promise<MessageGateResult>
  list(): readonly string[]
}

export interface PluginContext {
  readonly logger: Logger
  readonly config: FrameworkConfig
  readonly events: EventBusLike
  readonly commands: CommandRegistryLike
  readonly services: ServiceRegistryLike
  readonly messageGates: MessageGateRegistryLike
}

export interface Plugin {
  readonly name: string
  readonly version?: string
  readonly dependencies?: readonly string[]
  load?(context: PluginContext): Promise<void> | void
  initialize?(context: PluginContext): Promise<void> | void
  ready?(context: PluginContext): Promise<void> | void
  unload?(context: PluginContext): Promise<void> | void
}

export interface FrameworkState {
  readonly phase: 'created' | 'bootstrapping' | 'services' | 'plugins' | 'ready' | 'stopping' | 'stopped' | 'failed'
  readonly startedAt?: number
  readonly readyAt?: number
  readonly connected: boolean
}

export type FeatureScope = 'global' | 'user' | 'chat' | 'group'

export interface PlatformClock {
  now(): number
}

export interface PermissionRequest {
  readonly subjectJid: string
  readonly action: string
  readonly resourceJid?: string
  readonly scope: FeatureScope
}

export interface PermissionDecision {
  readonly allowed: boolean
  readonly reason: string
  readonly policy?: string
}

export interface PermissionPort {
  evaluate(request: PermissionRequest): PermissionDecision | Promise<PermissionDecision>
}

export type PlatformEventName =
  | 'feature.registered'
  | 'feature.loaded'
  | 'feature.ready'
  | 'feature.unloaded'
  | 'interaction.created'
  | 'interaction.selected'
  | 'interaction.expired'
  | 'permission.denied'
  | 'operation.started'
  | 'operation.succeeded'
  | 'operation.failed'
  | 'platform.error'

export interface PlatformEvent<TPayload extends object = Record<string, unknown>> {
  readonly name: PlatformEventName
  readonly at: number
  readonly payload: TPayload
}

export interface PlatformEventSink {
  emit(event: PlatformEvent): Promise<void> | void
}

export type InteractionKind = 'menu' | 'selection' | 'confirmation' | 'text_input'
export type InteractionItemAvailability = 'active' | 'coming_soon' | 'disabled'

export interface InteractionItem {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly availability: InteractionItemAvailability
}

export interface InteractionMenu {
  readonly id: string
  readonly version: number
  readonly kind: InteractionKind
  readonly title: string
  readonly body: string
  readonly items: readonly InteractionItem[]
  readonly fallbackText: string
  readonly expiresAt?: number
}

export interface InteractionContext {
  readonly interactionId: string
  readonly menuId: string
  readonly menuVersion: number
  readonly remoteJid: string
  readonly actorJid: string
  readonly createdAt: number
  readonly expiresAt?: number
}

export interface InteractionSelection {
  readonly context: InteractionContext
  readonly itemId: string
  readonly rawInput: string
}

export interface InteractionMessage {
  readonly text?: string
  readonly buttonId?: string
  readonly quotedText?: string
  readonly quotedSenderJid?: string
  readonly remoteJid: string
  readonly senderJid?: string
}

export interface InteractionPort {
  render(menu: InteractionMenu): Promise<string>
  parseSelection(message: InteractionMessage, menu: InteractionMenu): InteractionSelection | undefined
}

