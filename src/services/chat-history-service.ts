import type { Logger } from 'pino'
import type { Service, ServiceContext, CoreMessage, EventBusLike } from '../framework/contracts.js'
import { isGroupJid } from '../framework/validation.js'
import type { RedisService } from '../redis.js'
import type { AllybotMemoryService } from './allybot-memory-service.js'

export interface ChatHistoryEntry {
  readonly messageId?: string
  readonly quotedMessageId?: string
  readonly senderJid: string
  readonly pushName: string
  readonly text: string
  readonly timestamp: number
}

export interface ChatHistoryServiceOptions {
  readonly events?: EventBusLike
  readonly redis?: RedisService
  readonly allybotMemory?: AllybotMemoryService
  readonly maxItems?: number
  readonly ttlSeconds?: number
}

const DEFAULT_MAX_ITEMS = 10_000
const DEFAULT_TTL_SECONDS = 86_400 // 24 hours

/** Katup pengaman: maksimal entri yang dikembalikan satu panggilan tool. */
export const HISTORY_TOOL_MAX_ENTRIES = 500
/** Jendela waktu maksimum bacaan riwayat: 24 jam (sama dengan TTL buffer). */
export const HISTORY_MAX_WINDOW_HOURS = 24
/** Jendela default bacaan riwayat tanpa tanggal: 1 jam terakhir. */
export const HISTORY_DEFAULT_WINDOW_HOURS = 1

/** Jepit jam jendela ke [1, 24]; input tak hingga / bukan angka -> default 1 jam. */
export function clampHistoryWindowHours(hours: number): number {
  if (!Number.isFinite(hours)) return HISTORY_DEFAULT_WINDOW_HOURS
  return Math.min(Math.max(hours, 1), HISTORY_MAX_WINDOW_HOURS)
}

export interface HistoryTimeWindow {
  /** Entri di dalam jendela, terurut kronologis, maksimal `maxReturn` terbaru. */
  readonly entries: readonly ChatHistoryEntry[]
  /** Jumlah entri yang dipindai dari ekor buffer (bukan hanya yang dikembalikan). */
  readonly scanned: number
  /** Timestamp entri terawal yang dipindai (jangkauan buffer) — untuk penilaian cakupan. */
  readonly bufferFromMs: number | null
  /** Timestamp entri terbaru yang dipindai. */
  readonly bufferToMs: number | null
  /** Awal jendela yang diminta (ms epoch). */
  readonly windowFromMs: number
  /** Akhir jendela yang diminta (ms epoch, = waktu panggilan). */
  readonly windowToMs: number
  /** True bila jendela mungkin memuat lebih banyak entri dari yang dikembalikan. */
  readonly partial: boolean
}

export interface GetMessagesSinceOptions {
  readonly maxReturn?: number
  readonly scanLimit?: number
  readonly nowMs?: number
}

export class ChatHistoryService implements Service {
  readonly name = 'chat-history'
  readonly id = 'chat-history'

  private logger?: Logger
  private readonly events?: EventBusLike
  private unsubscribe?: () => void
  private redis?: RedisService
  private allybotMemory?: AllybotMemoryService
  private readonly maxItems: number
  private readonly ttlSeconds: number
  private readonly memoryBuffer = new Map<string, ChatHistoryEntry[]>()

  constructor(logger?: Logger, options: ChatHistoryServiceOptions = {}) {
    this.logger = logger
    this.events = options.events
    this.redis = options.redis
    this.allybotMemory = options.allybotMemory
    this.maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS
  }

  async initialize(context: ServiceContext): Promise<void> {
    this.logger = context.logger
    if (!this.redis && context.services.has('redis')) {
      this.redis = context.services.get<RedisService>('redis')
    }
    if (!this.allybotMemory && context.services.has('allybot-memory')) {
      this.allybotMemory = context.services.get<AllybotMemoryService>('allybot-memory')
    }
    // The framework emits this event only after all message gates allow the message.
    this.unsubscribe ??= this.events?.on('message.received', (message) => this.recordMessage(message))
  }

  async shutdown(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.memoryBuffer.clear()
  }

  async recordMessage(message: CoreMessage): Promise<void> {
    if (!isGroupJid(message.remoteJid)) return
    if (message.fromMe) return

    const text = message.text?.trim()
    if (!text) return

    // Ignore command messages (prefixed with !, ., /, #)
    if (/^[!/.#]/.test(text)) return

    const senderJid = message.senderJid ?? message.remoteJid
    const pushName = (message.pushName || 'Member').trim().slice(0, 50)
    const timestamp = message.timestamp || Date.now()
    const entry: ChatHistoryEntry = {
      ...(message.id ? { messageId: message.id } : {}),
      ...(message.quotedMessageId ? { quotedMessageId: message.quotedMessageId } : {}),
      senderJid,
      pushName,
      text: text.slice(0, 2_000),
      timestamp,
    }

    const groupJid = message.remoteJid
    const redisKey = `chat:history:${groupJid}`

    const current = this.memoryBuffer.get(groupJid) ?? []
    current.push(entry)
    if (current.length > this.maxItems) {
      current.splice(0, current.length - this.maxItems)
    }
    this.memoryBuffer.set(groupJid, current)

    if (this.redis?.isEnabled) {
      try {
        await this.redis.enqueueBounded(redisKey, entry, this.maxItems, this.ttlSeconds)
      } catch (error) {
        this.logger?.warn(
          { err: error instanceof Error ? error.message : 'UnknownError', groupJid },
          'Failed to record chat history to Redis',
        )
      }
    }

    if (this.allybotMemory?.isEnabled && message.id) {
      void this.allybotMemory.recordGroupArchiveMessage({
        groupJid,
        messageId: message.id,
        senderJid,
        pushName,
        text: entry.text,
        ...(message.quotedMessageId ? { quotedMessageId: message.quotedMessageId } : {}),
        timestampMs: timestamp,
      })
    }
  }

  async getRecentMessages(groupJid: string, limit = 30): Promise<readonly ChatHistoryEntry[]> {
    const cappedLimit = Math.min(Math.max(limit, 1), this.maxItems)
    const redisKey = `chat:history:${groupJid}`

    if (this.redis?.isEnabled) {
      try {
        const fromRedis = await this.redis.getBoundedList<ChatHistoryEntry>(redisKey, cappedLimit)
        if (fromRedis && fromRedis.length > 0) {
          return fromRedis
        }
      } catch (error) {
        this.logger?.warn(
          { err: error instanceof Error ? error.message : 'UnknownError', groupJid },
          'Failed to fetch chat history from Redis, falling back to memory buffer',
        )
      }
    }

    const fromMemory = this.memoryBuffer.get(groupJid) ?? []
    return fromMemory.slice(-cappedLimit)
  }

  /**
   * Bacaan riwayat berbasis WAKTU (server-side): kembalikan hanya entri
   * dengan `timestamp >= sinceMs` dari ekor buffer, beserta amplop bukti.
   *
   * Entri disimpan kronologis (append), jadi ekor `scanLimit` entri sudah
   * memuat semua entri jendela yang berakhir "sekarang" — filter timestamp
   * dilakukan di service, bukan oleh model. Bila ekor yang dipindai
   * mencapai `scanLimit` DAN entri terawal yang dipindai masih di dalam
   * jendela, jendela mungkin memuat lebih banyak entri (`partial: true`).
   * `bufferFromMs` adalah jangkauan buffer yang benar-benar dipindai
   * (dipakai penilaian cakupan), BUKAN timestamp entri terawal yang
   * dikembalikan — keduanya berbeda bila jendela sepi di awal.
   */
  async getMessagesSince(
    groupJid: string,
    sinceMs: number,
    options: GetMessagesSinceOptions = {},
  ): Promise<HistoryTimeWindow> {
    const nowMs = options.nowMs ?? Date.now()
    const scanLimit = Math.min(Math.max(options.scanLimit ?? HISTORY_TOOL_MAX_ENTRIES, 1), this.maxItems)
    // Katup 500 entri ditegakkan di call-site tool (read_group_history
    // mengoper maxReturn 500); pindai internal who_mentioned boleh meminta
    // lebih karena yang sampai ke model hanya maks 20 match tersensor.
    const maxReturn = Math.min(Math.max(options.maxReturn ?? HISTORY_TOOL_MAX_ENTRIES, 1), this.maxItems)
    const redisKey = `chat:history:${groupJid}`

    let tail: readonly ChatHistoryEntry[] = []
    if (this.redis?.isEnabled) {
      try {
        const fromRedis = await this.redis.getBoundedList<ChatHistoryEntry>(redisKey, scanLimit)
        if (fromRedis && fromRedis.length > 0) {
          tail = fromRedis
        }
      } catch (error) {
        this.logger?.warn(
          { err: error instanceof Error ? error.message : 'UnknownError', groupJid },
          'Failed to fetch chat history from Redis, falling back to memory buffer',
        )
      }
    }
    if (tail.length === 0) {
      const fromMemory = this.memoryBuffer.get(groupJid) ?? []
      tail = fromMemory.slice(-scanLimit)
    }

    const scanned = tail.length
    const bufferFromMs = scanned > 0 ? tail[0]!.timestamp : null
    const bufferToMs = scanned > 0 ? tail[scanned - 1]!.timestamp : null
    const inWindow = tail.filter((e) => e.timestamp >= sinceMs)
    const partial =
      (scanned >= scanLimit && bufferFromMs !== null && bufferFromMs >= sinceMs) ||
      inWindow.length > maxReturn
    return {
      entries: inWindow.slice(-maxReturn),
      scanned,
      bufferFromMs,
      bufferToMs,
      windowFromMs: sinceMs,
      windowToMs: nowMs,
      partial,
    }
  }
}
