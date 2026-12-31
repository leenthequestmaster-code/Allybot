import { randomUUID } from 'node:crypto'
import type { Logger } from 'pino'
import type {
  CommandContext,
  CommandDefinition,
  CommandMiddleware,
  CommandDispatchOptions,
  CommandDispatchResult,
  CommandRegistryLike,
  CommandPrefixResolver,
  CommandScope,
  CoreMessage,
  EventBusLike,
  FrameworkConfig,
  ServiceRegistryLike,
  WhatsAppPort,
  WhatsAppSendOptions,
} from './contracts.js'
import { isGroupJid } from './validation.js'
import { isSameJid } from '../permissions.js'
import { TypoGuard } from './typo-guard.js'
import {
  decideOutputText,
  type StructuredOutput,
} from '../services/output-formatter.js'
import {
  CommandDispatchDenied,
  composeMiddleware,
  createCooldownMiddleware,
  createPermissionMiddleware,
  createUserRateLimitMiddleware,
  type PermissionResolver,
  validationMiddleware,
} from './middleware.js'

/**
 * Ambang typing indicator command. 200ms: command lokal instan (<200ms)
 * tetap tanpa typing berkedip, sedangkan handler yang menyentuh
 * jaringan/DB/AI hampir selalu melewati ambang ini sehingga user cepat
 * melihat tanda bot bekerja (sebelumnya 800ms diam).
 */
export const COMMAND_TYPING_DELAY_MS = 200

function normalizeName(value: string): string {
  return value.trim().toLowerCase()
}

const MODERATION_CONTEXT_EXTRA_COMMANDS = new Set([
  'rules', 'ruleshistory', 'groupinfo', 'ginfo', 'admins', 'adminlist',
  'membercount', 'members', 'memberlist', 'memberinfo', 'info', 'role', 'permissions',
  'botleave', 'auth',
])
const OOC_LIMITED_ALLOWED_COMMANDS = new Set([
  'ai', 'ask', 'chlona', 'chat', 'menu', 'help', 'ping', 'about', 'botprofile', 'support',
  'report', 'suggest', 'afk', 'away',
  // Command harian dasar (keputusan Vallen 17 Des 2026): musik & suara,
  // stiker/media ringan, info harian. Game & downloader tetap di Bot Room.
  // Nama terdaftar, bukan alias (!play = spotify).
  'spotify', 'lagu', 'vn', 'tts',
  'sticker', 'saudio', 'smeme', 'potret', 'stikerchlona',
  'cuaca', 'sholat', 'doa', 'quran', 'kurs', 'time', 'date',
  'remind', 'reminder', 'remindlist', 'reminddel',
  'wiki', 'translate', 'google',
])

export class CommandRegistry implements CommandRegistryLike {
  private readonly commands = new Map<string, CommandDefinition>()
  private readonly middleware: CommandMiddleware
  private readonly typoGuard = new TypoGuard({ prefixes: ['!', '/', '.', '#'] })
  private cachedSuggestionCandidates: string[] | null = null
  private readonly typoRateLimit = new Map<string, number>()

  constructor(
    private readonly config: FrameworkConfig,
    private readonly logger: Logger,
    private readonly whatsapp: WhatsAppPort,
    private readonly services: ServiceRegistryLike,
    private readonly events: EventBusLike,
    permissionResolver: PermissionResolver = () => false,
    extraMiddleware: readonly CommandMiddleware[] = [],
    private readonly prefixResolver: CommandPrefixResolver = (message, _services, fallback) => fallback,
  ) {
    this.middleware = composeMiddleware([
      createPermissionMiddleware(permissionResolver),
      async ({ command, context }, next) => {
        // Explicit help is still subject to permissions, but not argument validation or cooldown.
        const isHelpFlag = context.args.length === 1 && ['help', '--help'].includes(context.args[0].toLowerCase())
        if (isHelpFlag) {
          const { formatCommandHelp } = await import('./command-help-registry.js')
          const helpMsg = formatCommandHelp(command.name, command.aliases, context.prefix)
          if (helpMsg) {
            await context.reply(helpMsg)
            return
          }
        }
        await next()
      },
      createUserRateLimitMiddleware(15, 60_000),
      validationMiddleware,
      createCooldownMiddleware(),
      ...extraMiddleware,
    ])
  }

  /**
   * Kirim teks framework (penolakan scope/OOC/typo) lewat keputusan
   * formatter: shadow-compare saja, teks legacy terkirim persis.
   * Tanpa struktur, mode `on` pun tidak mengubah teks ini.
   */
  private async sendFrameworkText(
    message: CoreMessage,
    text: string,
    meta: { category?: string; command?: string; prefix?: string } = {},
  ): Promise<void> {
    const decision = decideOutputText({
      legacyText: text,
      category: meta.category,
      command: meta.command,
      prefix: meta.prefix,
      source: 'sendText',
      logger: this.logger,
    })
    await this.whatsapp.sendText(message.remoteJid, decision.text, {
      outputFormatterHandled: true,
    })
  }

  register(command: CommandDefinition): () => void {
    this.cachedSuggestionCandidates = null
    const name = normalizeName(command.name)
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) {
      throw new Error(`Invalid command name: ${command.name}`)
    }
    const aliases = (command.aliases ?? []).map(normalizeName)
    const names = [name, ...aliases]
    if (new Set(names).size !== names.length) throw new Error(`Duplicate command alias: ${name}`)
    for (const candidate of names) {
      if (this.commands.has(candidate)) throw new Error(`Command name already registered: ${candidate}`)
    }
    const normalized = { ...command, name, aliases } satisfies CommandDefinition
    for (const candidate of names) this.commands.set(candidate, normalized)
    return () => {
      this.cachedSuggestionCandidates = null
      for (const candidate of names) {
        if (this.commands.get(candidate) === normalized) this.commands.delete(candidate)
      }
    }
  }

  get(nameOrAlias: string): CommandDefinition | undefined {
    return this.commands.get(normalizeName(nameOrAlias))
  }

  list(): readonly CommandDefinition[] {
    return [...new Set(this.commands.values())]
  }

  private isBotOwner(jid: string | undefined): boolean {
    if (!jid || !this.config.botOwnerJid) return false
    return isSameJid(jid, this.config.botOwnerJid)
  }

  private async isOocMember(oocJid: string, actorJid: string): Promise<boolean> {
    const gk = this.services.has('gatekeeper')
      ? (this.services.get('gatekeeper') as {
          getIdentityAliases?: (jid?: string) => string[]
          isOfficialMember?: (jid?: string) => boolean
        })
      : undefined

    // Fast path: check cached/synced official community members first (avoids hammering WA getGroupMetadata)
    if (typeof gk?.isOfficialMember === 'function' && gk.isOfficialMember(actorJid)) {
      return true
    }

    if (!this.whatsapp.getGroupMetadata) return true
    const aliases = gk?.getIdentityAliases?.(actorJid) ?? [actorJid]
    try {
      const meta = await this.whatsapp.getGroupMetadata(oocJid)
      if (!meta || !meta.participants) return false
      return meta.participants.some((p) => aliases.some((alias) => isSameJid(p.jid, alias)))
    } catch (err) {
      this.logger.warn({ err, oocJid, actorJid }, 'failed checking OOC group membership')
      if (typeof gk?.isOfficialMember === 'function' && gk.isOfficialMember(actorJid)) {
        return true
      }
      // Fail-open on transient WA metadata query errors so existing members aren't locked out
      return true
    }
  }

  async dispatch(message: CoreMessage, dispatchOptions?: CommandDispatchOptions): Promise<CommandDispatchResult> {
    // Satu ID per pemanggilan: hasil + event before/executed/failed dari
    // dispatch yang sama memakai dispatchId ini (korelasi per-dispatch).
    const dispatchId = randomUUID()
    if (message.fromMe) return { status: 'ignored', reason: 'from-me', dispatchId }
    const text = (message.text ?? message.buttonId)?.trim()
    const prefix = this.prefixResolver(message, this.services, this.config.commandPrefix)
    const inputPrefix = [prefix, this.config.commandPrefix].find((candidate, index, candidates) =>
      candidates.indexOf(candidate) === index && Boolean(text?.startsWith(candidate)),
    )
    if (!text || !inputPrefix) {
      return { status: 'ignored', reason: !text ? 'no-text' : 'no-prefix', dispatchId }
    }
    const body = text.slice(inputPrefix.length).trim()
    if (!body) return { status: 'ignored', reason: 'no-text', dispatchId }

    const [token, ...args] = body.split(/\s+/)
    const isGroup = isGroupJid(message.remoteJid)
    const isOwner = this.isBotOwner(message.senderJid ?? message.remoteJid)
    const contextPolicy = (isGroup && !isOwner && typeof this.services?.has === 'function' && this.services.has('gatekeeper'))
      ? (this.services.get('gatekeeper') as { getContextPolicy?: (jid: string) => string }).getContextPolicy?.(message.remoteJid)
      : undefined

    const command = this.get(token ?? '')
    if (!command) {
      if (contextPolicy === 'silent' || contextPolicy === 'moderator_only') {
        return { status: 'not-found', reason: 'unknown-command', dispatchId }
      }
      if (token && token.length >= 2 && token.length <= 32) {
        await this.handleTypoSuggestion(message, token, inputPrefix)
      }
      return { status: 'not-found', reason: 'unknown-command', dispatchId }
    }

    if (command.freshness?.maxAgeMs !== undefined && command.freshness.maxAgeMs > 0) {
      const now = Date.now()
      const messageAge = now - message.timestamp
      if (messageAge > command.freshness.maxAgeMs) {
        this.logger.warn(
          { command: command.name, messageId: message.id, messageAge, maxAgeMs: command.freshness.maxAgeMs },
          'dropping stale command message by freshness policy',
        )
        return { status: 'ignored', reason: 'stale', dispatchId }
      }
    }

    const effectiveScope: CommandScope = command.scope ?? (
      command.category === 'your-character'
        ? 'both'
        : command.category
          ? 'group'
          : 'both'
    )

    if (!isOwner) {
      if (effectiveScope === 'group' && !isGroup) {
        await this.sendFrameworkText(message, 'Perintah ini cuma bisa dijalankan di dalam grup ya~ 🙏', { category: command.category, command: command.name, prefix })
        return { status: 'denied', command: command.name, reason: 'scope-group', dispatchId }
      }

      if (effectiveScope === 'private' && isGroup) {
        await this.sendFrameworkText(message, 'Perintah ini cuma bisa dijalankan di private chat ya~ 🙏', { category: command.category, command: command.name, prefix })
        return { status: 'denied', command: command.name, reason: 'scope-private', dispatchId }
      }

      if (effectiveScope === 'internal') {
        return { status: 'denied', command: command.name, reason: 'scope-internal', dispatchId }
      }

      if (contextPolicy === 'silent') {
        return { status: 'denied', command: command.name, reason: 'context-silent', dispatchId }
      }

      if (contextPolicy === 'moderator_only') {
        const isModerationCmd = command.category === 'moderation' || MODERATION_CONTEXT_EXTRA_COMMANDS.has(command.name.toLowerCase())
        if (!isModerationCmd) {
          return { status: 'denied', command: command.name, reason: 'context-moderator-only', dispatchId }
        }
      }

      if (contextPolicy === 'ooc_limited') {
        const isAllowedOoc = command.category === 'moderation'
          || command.category === 'group'
          || OOC_LIMITED_ALLOWED_COMMANDS.has(command.name.toLowerCase())
        if (!isAllowedOoc) {
          await this.sendFrameworkText(
            message,
            `⚠️ Grup *OOC* mengizinkan AI Chlona, command harian (mis. *${inputPrefix}play*, *${inputPrefix}vn*, *${inputPrefix}sticker*, *${inputPrefix}cuaca*, *${inputPrefix}sholat*), *${inputPrefix}menu*, *${inputPrefix}report/${inputPrefix}suggest*, *${inputPrefix}afk*, & moderasi. Untuk Game & Downloader, silakan gunakan *Voice & Bot Room*.`,
            { category: command.category, command: command.name, prefix },
          )
          return { status: 'denied', command: command.name, reason: 'context-ooc-limited', dispatchId }
        }
      }

      if (this.config.officialOocGroupJid) {
        const oocJid = this.config.officialOocGroupJid
        const officialGroups = new Set([oocJid, ...(this.config.officialGroupJids ?? [])])
        const isOfficialGroup = isGroup && officialGroups.has(message.remoteJid)
        const hasActiveGatekeeper = this.services.has('gatekeeper') &&
          (this.services.get('gatekeeper') as { getGateMode?: () => string }).getGateMode?.() !== 'permissive'

        // When Gatekeeper is active on private DMs, 12h Guest Trial + funnel is managed by GatekeeperService
        const skipDmForGatekeeperTrial = !isGroup && hasActiveGatekeeper

        // F5: room bot (staff + Voice & Bot Room) tidak perlu keanggotaan OOC — member staff memakai command di room-nya sendiri.
        const isBotRoom = isGroup && this.services.has('gatekeeper') &&
          (this.services.get('gatekeeper') as { getGroupKind?: (jid: string) => string }).getGroupKind?.(message.remoteJid) === 'bot_room'

        if (!isOfficialGroup && !skipDmForGatekeeperTrial && !isBotRoom) {
          const actorJid = message.senderJid ?? message.remoteJid
          const isMember = await this.isOocMember(oocJid, actorJid)
          if (!isMember) {
            const invite = this.config.officialOocInviteLink
              ? `\n\nGabung di sini: ${this.config.officialOocInviteLink}`
              : ''
            await this.sendFrameworkText(
              message,
              `Kamu harus bergabung ke grup resmi OOC Allyssea dulu untuk menggunakan fitur Allybot.${invite}`,
              { category: command.category, command: command.name, prefix },
            )
            return { status: 'denied', command: command.name, reason: 'not-ooc-member', dispatchId }
          }
        }
      }
    }

    let replyDelivered = false
    let typingStartTimer: NodeJS.Timeout | null = null
    let heartbeatTimer: NodeJS.Timeout | null = null
    let isTyping = false

    const cleanupTyping = () => {
      if (typingStartTimer) {
        clearTimeout(typingStartTimer)
        typingStartTimer = null
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer)
        heartbeatTimer = null
      }
      if (isTyping && this.whatsapp.sendPresenceUpdate) {
        isTyping = false
        void this.whatsapp.sendPresenceUpdate(message.remoteJid, 'paused')
      }
    }

    // Deferred Auto-Typing: only emit composing if handler takes >200ms
    if (this.whatsapp.sendPresenceUpdate && process.env.NODE_ENV !== 'test') {
      typingStartTimer = setTimeout(() => {
        typingStartTimer = null
        if (replyDelivered) return
        isTyping = true
        void this.whatsapp.sendPresenceUpdate?.(message.remoteJid, 'composing')
        heartbeatTimer = setInterval(() => {
          void this.whatsapp.sendPresenceUpdate?.(message.remoteJid, 'composing')
        }, 8_000)
        heartbeatTimer.unref?.()
      }, COMMAND_TYPING_DELAY_MS)
      typingStartTimer.unref?.()
    }

    const replyLogger = this.logger.child({ command: command.name, messageId: message.id })
    // Choke point formatter (spek v0.1): default shadow — render baru
    // dihitung + selisih di-log (hash/panjang/kategori, tanpa isi/JID),
    // teks legacy terkirim persis. Mode on hanya menerapkan struktur
    // kategori termigrasi.
    const deliverReply = async (
      legacyText: string,
      structured: StructuredOutput | undefined,
      options?: WhatsAppSendOptions,
    ): Promise<void> => {
      cleanupTyping()
      const decision = decideOutputText({
        legacyText,
        structured,
        category: command.category,
        command: command.name,
        prefix,
        source: 'reply',
        logger: replyLogger,
      })
      await this.whatsapp.sendText(message.remoteJid, decision.text, {
        ...options,
        outputFormatterHandled: true,
      })
      replyDelivered = true
    }
    const context: CommandContext = {
      message,
      ...(dispatchOptions ? { dispatchOptions } : {}),
      args,
      commandName: command.name,
      prefix,
      config: this.config,
      logger: replyLogger,
      services: this.services,
      whatsapp: this.whatsapp,
      reply: async (replyText, options?: WhatsAppSendOptions) => {
        await deliverReply(replyText, undefined, options)
      },
      replyStructured: async (
        structured: StructuredOutput,
        legacyText: string,
        options?: WhatsAppSendOptions,
      ) => {
        await deliverReply(legacyText, structured, options)
      },
      react: async (emoji: string) => {
        if (this.whatsapp.sendReaction) {
          const isGroup = isGroupJid(message.remoteJid)
          const key = message.rawKey ?? {
            id: message.id,
            remoteJid: message.remoteJid,
            fromMe: message.fromMe,
            ...(isGroup && message.senderJid ? { participant: message.senderJid } : {}),
          }
          await this.whatsapp.sendReaction(
            message.remoteJid,
            key,
            emoji,
          )
        }
      },
      sendPresence: async (type) => {
        if (typingStartTimer) {
          clearTimeout(typingStartTimer)
          typingStartTimer = null
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
        if (this.whatsapp.sendPresenceUpdate) {
          isTyping = type !== 'paused'
          await this.whatsapp.sendPresenceUpdate(message.remoteJid, type)
          if (type !== 'paused') {
            heartbeatTimer = setInterval(() => {
              void this.whatsapp.sendPresenceUpdate?.(message.remoteJid, type)
            }, 8_000)
            heartbeatTimer.unref?.()
          }
        }
      },
    }

    await this.events.emit('command.before', { command: command.name, context, dispatchId })
    // `handlerRan` membedakan sukses handler dari short-circuit help:
    // middleware help membalas lalu return tanpa next() — itu pemenuhan
    // permintaan ('ok', reason 'help'), bukan kegagalan.
    let handlerRan = false
    try {
      await this.middleware({ command, context }, async () => {
        handlerRan = true
        await command.handler(context)
      })
      await this.events.emit('command.executed', { command: command.name, context, dispatchId })
      return {
        status: 'ok',
        command: command.name,
        ...(handlerRan ? {} : { reason: 'help' }),
        dispatchId,
      }
    } catch (error) {
      if (error instanceof CommandDispatchDenied) {
        // Balasan penolakan sudah dikirim middleware; JANGAN kirim fallback
        // generik kedua. 'command.failed' tetap di-emit agar tiap dispatch
        // berakhir di tepat satu terminal event dengan dispatchId yang sama
        // (bedakan dari handler-error lewat `error instanceof
        // CommandDispatchDenied`).
        await this.events.emit('command.failed', { command: command.name, context, error, dispatchId })
        return { status: 'denied', command: command.name, reason: error.reason, dispatchId }
      }
      if (error instanceof Error && error.message === 'TX_ABORTED') throw error
      context.logger.error({ err: error }, 'command execution failed')
      if (!replyDelivered) {
        try {
          await context.reply('Maaf, perintah tidak dapat diproses saat ini. Silakan coba lagi.')
        } catch (fallbackError) {
          context.logger.warn({ err: fallbackError }, 'command failure fallback reply failed')
        }
      }
      await this.events.emit('command.failed', { command: command.name, context, error, dispatchId })
      await this.events.emit('framework.error', { source: `command:${command.name}`, error })
      return { status: 'failed', command: command.name, reason: 'handler-error', dispatchId }
    } finally {
      cleanupTyping()
    }
  }

  private getSuggestionCandidates(): readonly string[] {
    if (!this.cachedSuggestionCandidates) {
      const candidates = new Set<string>()
      for (const [nameOrAlias, def] of this.commands.entries()) {
        if (def.hidden || def.scope === 'internal') continue
        candidates.add(nameOrAlias)
      }
      this.cachedSuggestionCandidates = [...candidates]
    }
    return this.cachedSuggestionCandidates
  }

  private async handleTypoSuggestion(
    message: CoreMessage,
    token: string,
    inputPrefix: string,
  ): Promise<boolean> {
    const actorJid = message.senderJid ?? message.remoteJid
    const now = Date.now()
    const lastNotice = this.typoRateLimit.get(actorJid) ?? 0

    // Anti-spam: max 1 suggestion per user per 10 seconds
    if (now - lastNotice < 10_000) return false
    this.typoRateLimit.set(actorJid, now)

    // Bounded cleanup to avoid memory growth
    if (this.typoRateLimit.size > 500) {
      for (const [jid, timestamp] of this.typoRateLimit.entries()) {
        if (now - timestamp > 60_000) this.typoRateLimit.delete(jid)
      }
    }

    const candidates = this.getSuggestionCandidates()
    const suggestions = this.typoGuard.suggest(token, candidates, {
      maxDistance: 2,
      minSimilarity: 0.7,
      limit: 3,
    })

    if (suggestions.length === 0) return false

    const formattedList = suggestions.map((s) => `*${inputPrefix}${s.candidate}*`).join(', ')
    const replyText = `Perintah *${inputPrefix}${token}* tidak ditemukan.\nMungkin maksud kamu: ${formattedList}?`

    try {
      await this.sendFrameworkText(message, replyText, { prefix: inputPrefix })
      return true
    } catch (err) {
      this.logger.debug({ err, token }, 'failed sending typo suggestion message')
      return false
    }
  }
}
