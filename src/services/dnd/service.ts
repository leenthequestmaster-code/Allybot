import { randomUUID } from 'node:crypto'
import type { Logger } from 'pino'
import type { Service, ServiceContext, WhatsAppPort } from '../../framework/contracts.js'
import { isGroupJid } from '../../framework/validation.js'
import {
  DND_TAKEOVER_TIMEOUT_MS,
  applyDndAction,
  buildAiNarratorInput,
  buildAiParserInput,
  buildPublicHelp,
  buildPublicStatus,
  createInitialCampaignState,
} from './engine.js'
import { runDndNarrator, runDndParser } from './ai-adapter.js'
import { DndStorage, type DndOutboxRow } from './storage.js'
import type {
  DndActionInput,
  DndAiAdapters,
  DndCampaignState,
  DndEngineResult,
  DndMode,
  DndRng,
} from './types.js'

export interface DndServiceOptions {
  readonly databasePath: string
  readonly botAccountId?: string
  readonly logger: Logger
  readonly whatsapp?: WhatsAppPort
  readonly clock?: () => number
  readonly rng?: DndRng
  readonly aiAdapters?: DndAiAdapters
  readonly allowedGroupJids?: readonly string[]
  readonly abandonedTimeoutMs?: number
  readonly enableAutoTimers?: boolean
  readonly tickIntervalMs?: number
  readonly canInitiatePc?: boolean
  readonly maxOutboxAttempts?: number
  readonly beforeCommitHook?: () => void
  readonly resolveAliases?: (jid: string) => readonly string[]
  readonly isGroupAdmin?: (groupJid: string, userJid: string) => Promise<boolean>
  readonly isGroupMember?: (groupJid: string, userJid: string) => Promise<boolean>
}

export interface DndIncomingEnvelope {
  readonly messageId: string
  readonly chatJid: string
  readonly senderJid: string
  readonly text: string
  readonly receivedAt?: number
  readonly quotedMessageId?: string
  readonly quotedSenderJid?: string
  readonly isBotMentioned?: boolean
  readonly isFromMe?: boolean
}

const DEFAULT_RNG: DndRng = {
  rollD20: () => Math.floor(Math.random() * 20) + 1,
}

const DEFAULT_AI_ADAPTERS: DndAiAdapters = {
  parserEnabled: false,
  narratorEnabled: false,
}

export class DndService implements Service {
  readonly name = 'dnd'
  readonly storage: DndStorage

  private readonly botAccountId: string
  private readonly logger: Logger
  private whatsapp?: WhatsAppPort
  private readonly clock: () => number
  private readonly rng: DndRng
  private readonly aiAdapters: DndAiAdapters
  private readonly allowedGroupJids: ReadonlySet<string> | null
  private readonly abandonedTimeoutMs: number
  private readonly enableAutoTimers: boolean
  private readonly tickIntervalMs: number
  private readonly canInitiatePc: boolean
  private readonly maxOutboxAttempts: number
  private readonly beforeCommitHook?: () => void
  private readonly resolveAliasesFn?: (jid: string) => readonly string[]
  private readonly isGroupAdminFn?: (groupJid: string, userJid: string) => Promise<boolean>
  private readonly isGroupMemberFn?: (groupJid: string, userJid: string) => Promise<boolean>

  private readonly campaignChains = new Map<string, Promise<void>>()
  private tickTimer?: NodeJS.Timeout
  private ticking = false

  constructor(options: DndServiceOptions) {
    this.storage = new DndStorage(options.databasePath)
    this.botAccountId = options.botAccountId ?? 'primary'
    this.logger = options.logger.child({ component: 'dnd' })
    this.whatsapp = options.whatsapp
    this.clock = options.clock ?? (() => Date.now())
    this.rng = options.rng ?? DEFAULT_RNG
    this.aiAdapters = options.aiAdapters ?? DEFAULT_AI_ADAPTERS
    this.allowedGroupJids =
      options.allowedGroupJids && options.allowedGroupJids.length > 0
        ? new Set(options.allowedGroupJids)
        : null
    this.abandonedTimeoutMs = options.abandonedTimeoutMs && options.abandonedTimeoutMs > 0
      ? options.abandonedTimeoutMs
      : 0
    this.enableAutoTimers = options.enableAutoTimers ?? true
    this.tickIntervalMs = options.tickIntervalMs ?? 5_000
    this.canInitiatePc = options.canInitiatePc ?? true
    this.maxOutboxAttempts = options.maxOutboxAttempts ?? 3
    this.beforeCommitHook = options.beforeCommitHook
    this.resolveAliasesFn = options.resolveAliases
    this.isGroupAdminFn = options.isGroupAdmin
    this.isGroupMemberFn = options.isGroupMember
  }

  attachWhatsApp(whatsapp: WhatsAppPort): void {
    this.whatsapp = whatsapp
  }

  initialize(_context?: ServiceContext): void {
    this.storage.open()
    if (this.enableAutoTimers) {
      this.tickTimer = setInterval(() => {
        void this.tick().catch((err: unknown) => {
          this.logger.warn({ errorName: err instanceof Error ? err.name : 'UnknownError' }, 'dnd tick failed')
        })
      }, this.tickIntervalMs)
      this.tickTimer.unref?.()
    }
    this.logger.info(
      {
        parserEnabled: this.aiAdapters.parserEnabled,
        narratorEnabled: this.aiAdapters.narratorEnabled,
        groupRestricted: this.allowedGroupJids !== null,
      },
      'dnd service initialized',
    )
  }

  shutdown(_context?: ServiceContext): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = undefined
    }
    this.storage.close()
  }

  isGroupAllowed(groupJid: string): boolean {
    if (!this.allowedGroupJids) return true
    return this.allowedGroupJids.has(groupJid)
  }

  private normalizeUser(jid: string): string {
    return jid.split(':')[0] ?? jid
  }

  private userMatches(storedJid: string, candidateJid: string): boolean {
    const a = this.normalizeUser(storedJid)
    const b = this.normalizeUser(candidateJid)
    if (a === b) return true
    if (this.resolveAliasesFn) {
      const aliases = this.resolveAliasesFn(candidateJid).map((x) => this.normalizeUser(x))
      if (aliases.includes(a)) return true
    }
    return false
  }

  private async checkGroupAdmin(groupJid: string, userJid: string): Promise<boolean> {
    if (this.isGroupAdminFn) return this.isGroupAdminFn(groupJid, userJid)
    if (!this.whatsapp?.getGroupMetadata) return false
    try {
      const meta = await this.whatsapp.getGroupMetadata(groupJid, { bypassCache: true })
      const p = meta.participants.find((part) => this.userMatches(part.jid, userJid))
      return p?.role === 'admin' || p?.role === 'superadmin'
    } catch {
      return false
    }
  }

  private async checkGroupMember(groupJid: string, userJid: string): Promise<boolean> {
    if (this.isGroupMemberFn) return this.isGroupMemberFn(groupJid, userJid)
    if (!this.whatsapp?.getGroupMetadata) return false
    try {
      const meta = await this.whatsapp.getGroupMetadata(groupJid, { bypassCache: true })
      return meta.participants.some((part) => this.userMatches(part.jid, userJid))
    } catch {
      return false
    }
  }

  private async sendSafe(targetJid: string, text: string): Promise<{ ok: boolean; messageId?: string; errorCode?: string }> {
    if (!this.whatsapp) return { ok: false, errorCode: 'no_transport' }
    try {
      const key = await this.whatsapp.sendText(targetJid, text, { priority: 'high' })
      return { ok: true, messageId: key?.id }
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : 'send_failed'
      return { ok: false, errorCode: code }
    }
  }

  private enqueueCampaign<T>(campaignId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.campaignChains.get(campaignId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    this.campaignChains.set(
      campaignId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  private generateDisplayCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    for (let attempt = 0; attempt < 30; attempt++) {
      const code =
        alphabet[Math.floor(Math.random() * alphabet.length)]! +
        alphabet[Math.floor(Math.random() * alphabet.length)]! +
        alphabet[Math.floor(Math.random() * alphabet.length)]!
      if (!this.storage.findActiveCampaignByCode(this.botAccountId, code)) return code
    }
    return `LK${Math.floor(Math.random() * 90 + 10)}`
  }

  private resolveCanonicalActor(state: DndCampaignState, candidateJid: string): string {
    if (this.userMatches(state.ownerJid, candidateJid)) return state.ownerJid
    const player = state.players.find((p) => this.userMatches(p.accountJid, candidateJid))
    return player?.accountJid ?? this.normalizeUser(candidateJid)
  }

  private async executeSerialized(
    campaignId: string,
    buildInput: (state: DndCampaignState) => DndActionInput | null | Promise<DndActionInput | null>,
    options?: {
      readonly replyFallbackJid?: string
      readonly incomingTime?: number
      readonly allowStaleCheck?: boolean
      readonly extraSecretMarkers?: readonly string[]
    },
  ): Promise<DndEngineResult | null> {
    return this.enqueueCampaign(campaignId, async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const loaded = this.storage.loadCampaign(campaignId)
        if (!loaded) return null

        // Strict arrival-time ordering against active deadline (Uji E row 8):
        // valid input recorded BEFORE deadline wins even if worker runs late;
        // AT or AFTER deadline, timeout wins!
        const incomingAt = options?.incomingTime ?? this.clock()
        if (
          !options?.allowStaleCheck &&
          loaded.pauses.length === 0 &&
          loaded.clock.deadlineAt !== null &&
          loaded.clock.activeDecisionKey &&
          incomingAt >= loaded.clock.deadlineAt
        ) {
          const timeoutRes = await this.commitAndFlush(
            applyDndAction(loaded, { type: 'clock_timeout', decisionKey: loaded.clock.activeDecisionKey, expectedRevision: loaded.revision }, incomingAt, this.rng),
            incomingAt,
            undefined,
            loaded.revision,
          )
          if (!timeoutRes) continue
          const afterTimeout = this.storage.loadCampaign(campaignId)
          if (!afterTimeout) return null
          // Now re-evaluate input against post-timeout state (stale code will be safely rejected!)
          const postInput = await buildInput(afterTimeout)
          if (!postInput) return null
          const postResult = applyDndAction(afterTimeout, postInput, incomingAt, this.rng)
          const postCommitted = await this.commitAndFlush(postResult, incomingAt, options?.extraSecretMarkers, afterTimeout.revision)
          if (!postCommitted) continue
          return postResult
        }

        const input = await buildInput(loaded)
        if (!input) return null
        const result = applyDndAction(loaded, input, incomingAt, this.rng)
        const committed = await this.commitAndFlush(result, incomingAt, options?.extraSecretMarkers, loaded.revision)
        if (!committed) continue
        return result
      }
      return null
    })
  }

  private async commitAndFlush(
    result: DndEngineResult,
    now: number,
    extraSecretMarkers?: readonly string[],
    expectedRevision?: number,
  ): Promise<boolean> {
    if (!result.ok) {
      for (const msg of result.messages) {
        await this.sendSafe(msg.targetJid, msg.text)
      }
      return true
    }

    // Optional narrator refinement happens on committed public text BEFORE sending outbox
    // (never holds SQLite transaction during AI call; strictly falls back to templateText on violation/timeout).
    let messages = result.messages
    let nextState = result.state
    if (result.shouldScheduleNarratorForResultSeq !== undefined && nextState.dm.takeoverActive) {
      const publicFacts = result.events
        .map((e) => e.publicText ?? '')
        .filter(Boolean)
      const takeoverPending = {
        resultSeq: result.shouldScheduleNarratorForResultSeq,
        publicFacts: publicFacts.join('\n'),
        expiresAt: now + DND_TAKEOVER_TIMEOUT_MS,
        status: 'waiting' as const,
      }
      nextState = {
        ...nextState,
        dm: { ...nextState.dm, takeoverPending },
      }
      messages = [
        ...messages,
        {
          destinationKind: 'owner_pc',
          targetJid: nextState.ownerJid,
          text: `Takeover aktif untuk hasil #${takeoverPending.resultSeq}. Kirim teks publik dalam 15 detik dengan \`!dm takeover_kirim ${takeoverPending.resultSeq} <teks>\` atau abaikan untuk memakai templat.\nFakta publik:\n${takeoverPending.publicFacts}`,
          decisionKind: 'other',
        },
      ]
    } else if (
      this.aiAdapters.narratorEnabled &&
      result.consumedResultSeq !== undefined &&
      messages.length > 0 &&
      result.events.some((e) => e.publicText)
    ) {
      const firstGroupIdx = messages.findIndex((m) => m.destinationKind === 'group' && m.decisionKind === 'other')
      if (firstGroupIdx >= 0) {
        const orig = messages[firstGroupIdx]!
        const narratorInput = buildAiNarratorInput(
          nextState,
          result.consumedResultSeq,
          result.events.map((e) => e.publicText ?? '').filter(Boolean),
          orig.text,
          extraSecretMarkers,
        )
        const narrated = await runDndNarrator(this.aiAdapters, narratorInput)
        if (narrated !== orig.text) {
          messages = messages.map((m, idx) => (idx === firstGroupIdx ? { ...m, text: narrated } : m))
        }
      }
    }

    const commitRes = this.storage.commitResult({
      state: nextState,
      expectedRevision,
      events: result.events,
      messages,
      rewardGrants: result.rewardGrants,
      now,
      beforeCommitHook: this.beforeCommitHook,
    })

    if (commitRes.committed) {
      await this.flushOutbox(nextState.campaignId)
    }
    return commitRes.committed
  }

  /**
   * Sends pending outbox messages strictly in order (result BEFORE menu, never redirect PC to group).
   * Starts clocks strictly on the FIRST valid transport acknowledgment.
   */
  async flushOutbox(campaignId?: string): Promise<number> {
    const pending = this.storage.getPendingOutbox(campaignId)
    const blockedDestinations = new Set<string>()
    let sentCount = 0
    for (const row of pending) {
      const destKey = `${row.campaignId}::${row.destinationKind}::${row.targetJid}`
      if (blockedDestinations.has(destKey)) {
        continue
      }
      // Re-verify campaign state before sending stale decision menus (e.g. after crash/restart)
      const current = this.storage.loadCampaign(row.campaignId)
      if (!current) {
        this.storage.markOutboxFailed(row.outboxId, 'missing_campaign', this.clock(), true)
        continue
      }
      if (row.decisionCode && !this.isDecisionCodeStillValid(current, row)) {
        this.storage.markOutboxFailed(row.outboxId, 'superseded_decision', this.clock(), true)
        continue
      }
      if (row.attempts >= this.maxOutboxAttempts) {
        this.storage.markOutboxFailed(row.outboxId, 'max_attempts', this.clock(), true)
        continue
      }

      const sendRes = await this.sendSafe(row.targetJid, row.text)
      const ackAt = this.clock()
      if (!sendRes.ok) {
        const permanent = row.attempts + 1 >= this.maxOutboxAttempts
        this.storage.markOutboxFailed(row.outboxId, sendRes.errorCode ?? 'send_failed', ackAt, permanent)
        if (row.decisionKind === 'pause_release' && row.pauseId) {
          this.markPauseReleaseCardFailed(row.campaignId, row.pauseId)
        }
        if (!permanent) {
          // Preserve strict FIFO ordering per (campaign, destination) so a menu never overtakes an undelivered result.
          blockedDestinations.add(destKey)
        }
        // NEVER redirect failed PC message to group!
        this.logger.warn(
          { destinationKind: row.destinationKind, errorCode: sendRes.errorCode ?? 'send_failed' },
          'dnd outbox delivery failed',
        )
        continue
      }

      this.storage.markOutboxSent(row.outboxId, sendRes.messageId, ackAt)
      sentCount += 1

      // Start clock STRICTLY on first valid acknowledgment!
      if (row.startsClockKind && row.startsClockDecisionKey && row.clockDurationMs !== null) {
        this.startClockOnFirstAck(row.campaignId, row.startsClockDecisionKey, row.clockDurationMs, ackAt)
      }
    }
    return sentCount
  }

  private isDecisionCodeStillValid(state: DndCampaignState, row: DndOutboxRow): boolean {
    if (!row.decisionCode) return true
    if (state.phase === 'archived' && row.decisionKind !== 'other') return false
    if (row.decisionKind === 'menu') return state.activeMenuCode === row.decisionCode && !state.draft && !state.vote
    if (row.decisionKind === 'draft') return state.draft?.code === row.decisionCode
    if (row.decisionKind === 'vote') return state.vote?.code === row.decisionCode
    if (row.decisionKind === 'meeting') return state.phase === 'rapat' && state.activeMenuCode === row.decisionCode
    if (row.decisionKind === 'epilogue') return state.phase === 'epilog' && state.activeMenuCode === row.decisionCode
    if (row.decisionKind === 'pause_release') {
      return state.pauses.some((p) => p.pauseId === row.pauseId && p.releaseCardCode === row.decisionCode)
    }
    return true
  }

  private startClockOnFirstAck(campaignId: string, decisionKey: string, durationMs: number, ackAt: number): void {
    this.storage.runImmediate((db) => {
      const row = db.prepare(`SELECT state_json FROM dnd_campaigns WHERE campaign_id = ?`).get(campaignId) as { state_json: string } | undefined
      if (!row) return
      const s = JSON.parse(row.state_json) as DndCampaignState
      if (s.pauses.length > 0) return
      if (s.clock.activeDecisionKey !== decisionKey) return
      // ONLY first valid ack starts the clock; resends never reset or extend!
      if (s.clock.startedAt !== null && s.clock.deadlineAt !== null) return
      const updated: DndCampaignState = {
        ...s,
        clock: {
          ...s.clock,
          startedAt: ackAt,
          deadlineAt: ackAt + durationMs,
          remainingMs: durationMs,
        },
        ...(s.vote && `vote:${s.campaignId}:${s.vote.code}` === decisionKey
          ? { vote: { ...s.vote, startedAt: ackAt, deadlineAt: ackAt + durationMs } }
          : {}),
      }
      db.prepare(`UPDATE dnd_campaigns SET state_json = ?, updated_at = ? WHERE campaign_id = ?`).run(
        JSON.stringify(updated),
        ackAt,
        campaignId,
      )
    })
  }

  private markPauseReleaseCardFailed(campaignId: string, pauseId: string): void {
    this.storage.runImmediate((db) => {
      const row = db.prepare(`SELECT state_json FROM dnd_campaigns WHERE campaign_id = ?`).get(campaignId) as { state_json: string } | undefined
      if (!row) return
      const s = JSON.parse(row.state_json) as DndCampaignState
      const pauses = s.pauses.map((p) => (p.pauseId === pauseId ? { ...p, releaseCardFailed: true } : p))
      db.prepare(`UPDATE dnd_campaigns SET state_json = ?, updated_at = ? WHERE campaign_id = ?`).run(
        JSON.stringify({ ...s, pauses }),
        this.clock(),
        campaignId,
      )
    })
  }

  /**
   * Recovery procedure after restart/crash:
   * 1. Flushes any uncommitted-delivery outbox rows (NEVER re-rolls committed results).
   * 2. Processes at most the currently active expired decision per campaign (never fires frozen deadlines).
   */
  async recover(): Promise<void> {
    await this.flushOutbox()
    await this.tick()
  }

  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.clock()
      const campaigns = this.storage.listActiveCampaigns(this.botAccountId)
      for (const c of campaigns) {
        await this.enqueueCampaign(c.campaignId, async () => {
          const s = this.storage.loadCampaign(c.campaignId)
          if (!s || s.phase === 'archived') return

          // Form reminders (10m) and expirations (20m) — run even if PC greeting failed!
          if (s.phase === 'queue') {
            for (const p of s.players) {
              if (p.status !== 'reserved') continue
              if (p.formExpiresAt !== null && now >= p.formExpiresAt) {
                const res = applyDndAction(s, { type: 'form_expire', actorJid: p.accountJid }, now, this.rng)
                await this.commitAndFlush(res, now)
                return
              }
              if (!p.formReminderSent && p.formDeadlineAt !== null && now >= p.formDeadlineAt) {
                const res = applyDndAction(s, { type: 'form_remind', actorJid: p.accountJid }, now, this.rng)
                await this.commitAndFlush(res, now)
                return
              }
            }
          }

          // DM takeover 15s timeout
          if (s.dm.takeoverPending && s.dm.takeoverPending.status === 'waiting' && now >= s.dm.takeoverPending.expiresAt) {
            const res = applyDndAction(s, { type: 'dm_takeover_expire', resultSeq: s.dm.takeoverPending.resultSeq }, now, this.rng)
            await this.commitAndFlush(res, now)
            return
          }

          // Frozen clocks do NOT expire while paused!
          if (s.pauses.length > 0) return

          // Active turn/vote/meeting/epilogue clock
          if (s.clock.startedAt !== null && s.clock.deadlineAt !== null && s.clock.activeDecisionKey) {
            // Check if any valid inbound arrived BEFORE the deadline
            if (this.storage.hasEarlierPendingInbound(s.campaignId, s.clock.deadlineAt)) {
              return
            }
            // 60s reminder for turns
            if (s.clock.activeKind === 'turn' && !s.clock.turnReminderSent && now >= s.clock.startedAt + 60_000 && now < s.clock.deadlineAt) {
              const res = applyDndAction(s, { type: 'clock_reminder', decisionKey: s.clock.activeDecisionKey }, now, this.rng)
              await this.commitAndFlush(res, now)
              return
            }
            if (now >= s.clock.deadlineAt) {
              const res = applyDndAction(
                s,
                { type: 'clock_timeout', decisionKey: s.clock.activeDecisionKey, expectedRevision: s.revision },
                now,
                this.rng,
              )
              await this.commitAndFlush(res, now)
            }
          }
        })
      }
    } finally {
      this.ticking = false
    }
  }

  // --- Command Handlers ---

  async handleDndCommand(env: DndIncomingEnvelope, args: readonly string[], prefix = '!'): Promise<boolean> {
    if (env.isFromMe) return false
    // Gunakan jam server tunggal (this.clock()) agar penerimaan dan tenggat selalu konsisten (spec bagian C).
    const now = this.clock()
    const isGroup = isGroupJid(env.chatJid)
    if (isGroup && !this.isGroupAllowed(env.chatJid)) {
      return false
    }

    // Dedupe strictly on (botAccountId, chatJid, senderJid, messageId)
    const inbound = this.storage.recordInbound({
      botAccountId: this.botAccountId,
      chatJid: env.chatJid,
      senderJid: this.normalizeUser(env.senderJid),
      messageId: env.messageId,
      receivedAt: now,
    })
    if (!inbound.inserted) return true

    try {
      const sub = (args[0] ?? 'help').toLowerCase()

      if (sub === 'help' || sub === 'bantuan') {
        const role = isGroup
          ? 'group'
          : this.determinePcHelpRole(env.senderJid)
        await this.sendSafe(env.chatJid, buildPublicHelp(role, prefix))
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'dm') {
        const dmSub = args[1] ?? ''
        return await this.handleDmCommandInternal(env, dmSub, args.slice(2), inbound.seq, prefix)
      }

      if (sub === 'create') {
        if (isGroup) {
          await this.sendSafe(env.chatJid, `Pembuatan campaign dilakukan di chat pribadi (PC): kirim \`${prefix}dnd create\`.`)
          this.storage.markInboundStatus(inbound.seq, 'processed')
          return true
        }
        const campaignId = `cmp_${randomUUID().slice(0, 12)}`
        const displayCode = this.generateDisplayCode()
        // Allow optional inline quick creation: !dnd create <title> | <max> | <mode> | <bounds>
        const rest = args.slice(1).join(' ').trim()
        const parts = rest ? rest.split('|').map((s) => s.trim()) : []
        const title = parts[0] || undefined
        const maxVal = parts[1] && ['1', '2', '3'].includes(parts[1]) ? (Number(parts[1]) as 1 | 2 | 3) : undefined
        const modeVal = parts[2] && ['ketat', 'longgar'].includes(parts[2].toLowerCase()) ? (parts[2].toLowerCase() as DndMode) : undefined
        const bounds = parts[3] || undefined

        const init = createInitialCampaignState({
          campaignId,
          displayCode,
          botAccountId: this.botAccountId,
          ownerJid: this.normalizeUser(env.senderJid),
          now,
          title,
          maxPlayers: maxVal,
          mode: modeVal,
          comfortBounds: bounds,
        })
        const res = applyDndAction(
          init,
          {
            type: 'create_draft',
            ownerJid: this.normalizeUser(env.senderJid),
            displayCode,
            title,
            maxPlayers: maxVal,
            mode: modeVal,
            comfortBounds: bounds,
          },
          now,
          this.rng,
        )
        await this.commitAndFlush(res, now)
        this.storage.setSelectedContext(this.botAccountId, this.normalizeUser(env.senderJid), campaignId, now)
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'pilih') {
        if (isGroup) return false
        const code = args[1]
        if (!code) {
          await this.sendSafe(env.chatJid, `Format: \`${prefix}dnd pilih <kode>\`.`)
          return true
        }
        const c = this.storage.findActiveCampaignByCode(this.botAccountId, code)
        if (!c || !this.userCanAccessPcContext(c, env.senderJid)) {
          await this.sendSafe(env.chatJid, 'Permintaan tidak berlaku.')
          return true
        }
        this.storage.setSelectedContext(this.botAccountId, this.normalizeUser(env.senderJid), c.campaignId, now)
        await this.sendSafe(env.chatJid, `Konteks PC beralih ke ${c.displayCode}.`)
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'edit') {
        if (isGroup) return false
        const code = args[1]
        const fieldRaw = (args[2] ?? '').toLowerCase()
        const value = args.slice(3).join(' ').trim()
        const c = code ? this.storage.findActiveCampaignByCode(this.botAccountId, code) : undefined
        if (!c || !this.userMatches(c.ownerJid, env.senderJid)) {
          await this.sendSafe(env.chatJid, 'Permintaan tidak berlaku.')
          return true
        }
        const field =
          fieldRaw === 'limit' || fieldRaw === 'max' || fieldRaw === 'max_players'
            ? 'max_players'
            : fieldRaw === 'judul' || fieldRaw === 'title'
              ? 'title'
              : fieldRaw === 'mode'
                ? 'mode'
                : fieldRaw === 'batas' || fieldRaw === 'comfort_bounds'
                  ? 'comfort_bounds'
                  : fieldRaw === 'peran' || fieldRaw === 'role'
                    ? 'role'
                    : null
        if (!field || !value) {
          await this.sendSafe(env.chatJid, `Format: \`${prefix}dnd edit <kode> <title|limit|mode|comfort_bounds|role> <nilai>\`.`)
          return true
        }
        await this.executeSerialized(c.campaignId, (s) => ({
          type: 'edit_draft',
          ownerJid: s.ownerJid,
          field,
          value,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'start') {
        if (!isGroup) {
          await this.sendSafe(env.chatJid, 'Gunakan `!dnd start <kode>` di grup untuk membuka antrean.')
          return true
        }
        const requestedCode = args[1]
        let draft: DndCampaignState | undefined
        if (requestedCode) {
          const found = this.storage.findActiveCampaignByCode(this.botAccountId, requestedCode)
          if (!found || !this.userMatches(found.ownerJid, env.senderJid)) {
            await this.sendSafe(env.chatJid, 'Draf tidak ditemukan atau bukan milikmu.')
            return true
          }
          draft = found
        } else {
          const drafts = this.storage.listDraftsByOwner(this.botAccountId, this.normalizeUser(env.senderJid))
          if (drafts.length === 1) draft = drafts[0]
          else if (drafts.length > 1) {
            await this.sendSafe(env.chatJid, 'Kamu punya lebih dari satu draf. Sebutkan kode draf: `!dnd start <kode>`.')
            return true
          } else {
            await this.sendSafe(env.chatJid, 'Tidak ada draf aktif. Buat di PC dengan `!dnd create`.')
            return true
          }
        }
        const existingGroup = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (existingGroup && existingGroup.campaignId !== draft.campaignId) {
          await this.sendSafe(env.chatJid, 'Grup ini sudah memiliki campaign aktif.')
          return true
        }
        const isAdmin = await this.checkGroupAdmin(env.chatJid, env.senderJid)
        await this.executeSerialized(draft.campaignId, (s) => ({
          type: 'start_group',
          ownerJid: s.ownerJid,
          groupJid: env.chatJid,
          isGroupAdmin: isAdmin,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'list') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active || active.phase !== 'queue') {
          await this.sendSafe(env.chatJid, 'Tidak ada pendaftaran campaign terbuka di grup ini.')
          return true
        }
        const occupied = active.players.filter((p) => p.status === 'reserved' || p.status === 'ready').length
        const remaining = Math.max(0, active.setup.maxPlayers - occupied)
        await this.sendSafe(
          env.chatJid,
          `Antrean terbuka: *${active.setup.title}* (${active.displayCode}) · DM: pemilik · Sisa slot: ${remaining}/${active.setup.maxPlayers}.\nKetik \`!dnd join\` untuk memesan slot.`,
        )
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'join') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active || active.phase !== 'queue') {
          await this.sendSafe(env.chatJid, 'Tidak ada pendaftaran terbuka di grup ini.')
          return true
        }
        await this.executeSerialized(active.campaignId, () => ({
          type: 'join',
          actorJid: this.normalizeUser(env.senderJid),
          groupJid: env.chatJid,
          canInitiatePc: this.canInitiatePc,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'karakter') {
        if (isGroup) {
          await this.sendSafe(env.chatJid, 'Perintah karakter hanya berlaku di chat pribadi (PC).')
          return true
        }
        const code = args[1]
        const campaign = code
          ? this.storage.findActiveCampaignByCode(this.botAccountId, code)
          : this.resolvePcCampaign(env.senderJid)
        if (!campaign) {
          await this.sendSafe(env.chatJid, 'Konteks campaign tidak jelas. Gunakan `!dnd karakter <kode>`.')
          return true
        }
        const player = campaign.players.find((p) => this.userMatches(p.accountJid, env.senderJid))
        // Left permanently players CANNOT access character sheet! (F02)
        if (!player || player.status === 'left_permanently') {
          await this.sendSafe(env.chatJid, 'Permintaan tidak berlaku.')
          return true
        }
        this.storage.setSelectedContext(this.botAccountId, this.normalizeUser(env.senderJid), campaign.campaignId, now)
        const inlineText = args.slice(2).join(' ').trim()
        if (player.status === 'reserved' && !inlineText) {
          await this.sendSafe(
            env.chatJid,
            `Formulir karakter ${campaign.displayCode} (langkah: ${player.formStep}). Balas pesan ini atau kirim \`!dnd jawab ${campaign.displayCode} <isi>\`.`,
          )
          return true
        }
        await this.executeSerialized(campaign.campaignId, (s) => ({
          type: 'form_input',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          text: inlineText || 'lihat',
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'mulai') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) {
          await this.sendSafe(env.chatJid, 'Tidak ada campaign aktif di grup ini.')
          return true
        }
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'start_campaign',
          ownerJid: this.resolveCanonicalActor(s, env.senderJid),
          groupJid: env.chatJid,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'status') {
        if (!isGroup) {
          // Strict PC isolation: never expose status to permanently left player!
          const code = args[1]
          const c = code
            ? this.storage.findActiveCampaignByCode(this.botAccountId, code)
            : this.resolvePcCampaign(env.senderJid)
          if (!c || !this.userCanViewStatusInPc(c, env.senderJid)) {
            await this.sendSafe(env.chatJid, 'Permintaan tidak berlaku.')
            return true
          }
          await this.sendSafe(env.chatJid, buildPublicStatus(c))
          return true
        }
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) {
          await this.sendSafe(env.chatJid, 'Tidak ada campaign aktif di grup ini.')
          return true
        }
        await this.sendSafe(env.chatJid, buildPublicStatus(active))
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'aksi') {
        if (!isGroup) return false
        const code = args[1]
        const rest = args.slice(2).join(' ').trim()
        if (!code || !rest) {
          await this.sendSafe(env.chatJid, `Format: \`${prefix}dnd aksi <kode> <nomor|teks>\`.`)
          return true
        }
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        // Reject conflicting quoted code vs explicit code!
        if (env.quotedMessageId) {
          const quotedOut = this.storage.findOutboxBySentMessageId(env.quotedMessageId)
          if (quotedOut?.decisionCode && quotedOut.decisionCode.toUpperCase() !== code.toUpperCase()) {
            await this.sendSafe(env.chatJid, 'Kode dan kutipan pesan tidak cocok. Perintah ditolak.')
            return true
          }
        }
        await this.handleGroupActionInput(active.campaignId, env, code, rest, now)
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'jawab') {
        const code = args[1]
        const rest = args.slice(2).join(' ').trim()
        if (!code || !rest) {
          await this.sendSafe(env.chatJid, `Format: \`${prefix}dnd jawab <kode> <pilihan>\`.`)
          return true
        }
        await this.handleJawab(env, code, rest, now)
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'bantu') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        const code = args[1]
        const second = args[2]
        const optNum = second && /^\d+$/.test(second) ? Number(second) : undefined
        const desc = optNum !== undefined ? args.slice(3).join(' ').trim() : args.slice(2).join(' ').trim()
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'bantu_offer',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          chatJid: env.chatJid,
          code,
          optionNum: optNum,
          description: desc || undefined,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'lewat') {
        if (!isGroup) return false
        const code = args[1]
        if (!code) {
          await this.sendSafe(env.chatJid, `Sebutkan kode keputusan: \`${prefix}dnd lewat <kode>\`.`)
          return true
        }
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'pass_turn',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          chatJid: env.chatJid,
          code,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'pesan') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        const text = args.slice(1).join(' ').trim()
        if (!text) {
          await this.sendSafe(env.chatJid, `Format: \`${prefix}dnd pesan <isi pesan pribadi untuk tokoh>\`.`)
          return true
        }
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'personal_message_text',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          text,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'keluar') {
        const active = isGroup
          ? this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
          : (args[1] ? this.storage.findActiveCampaignByCode(this.botAccountId, args[1]) : this.resolvePcCampaign(env.senderJid))
        if (!active) return true
        await this.executeSerialized(active.campaignId, (s) => {
          const canonical = this.resolveCanonicalActor(s, env.senderJid)
          if (s.phase === 'queue') {
            return { type: 'leave_queue', actorJid: canonical }
          }
          return { type: 'leave_play_request', actorJid: canonical }
        }, { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'siap') {
        if (!isGroup) {
          const code = args[1]
          if (!code) {
            await this.sendSafe(env.chatJid, `Sebutkan kode campaign: \`${prefix}dnd siap <kode>\`.`)
            return true
          }
          const c = this.storage.findActiveCampaignByCode(this.botAccountId, code)
          if (!c) {
            await this.sendSafe(env.chatJid, 'Permintaan tidak berlaku.')
            return true
          }
          await this.executeSerialized(c.campaignId, (s) => ({
            type: 'pause_release_request',
            actorJid: this.resolveCanonicalActor(s, env.senderJid),
            inPc: true,
          }), { incomingTime: now })
          this.storage.markInboundStatus(inbound.seq, 'processed')
          return true
        }
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        const quotedOut = env.quotedMessageId ? this.storage.findOutboxBySentMessageId(env.quotedMessageId) : undefined
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'pause_release_request',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          inPc: false,
          quotedPauseId: quotedOut?.pauseId ?? undefined,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'kembali') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        const isMember = await this.checkGroupMember(env.chatJid, env.senderJid)
        await this.executeSerialized(active.campaignId, (s) => ({
          type: 'return_play',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          isGroupMember: isMember,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      if (sub === 'arsip') {
        if (!isGroup) return false
        const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        if (!active) return true
        const isAdmin = await this.checkGroupAdmin(env.chatJid, env.senderJid)
        await this.executeSerialized(active.campaignId, () => ({
          type: 'abandon_archive_request',
          actorJid: this.normalizeUser(env.senderJid),
          groupJid: env.chatJid,
          isGroupAdmin: isAdmin,
          abandonedTimeoutMs: this.abandonedTimeoutMs,
        }), { incomingTime: now, allowStaleCheck: true })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      await this.sendSafe(env.chatJid, buildPublicHelp(isGroup ? 'group' : this.determinePcHelpRole(env.senderJid), prefix))
      this.storage.markInboundStatus(inbound.seq, 'processed')
      return true
    } catch (err) {
      this.logger.error({ errorName: err instanceof Error ? err.name : 'UnknownError' }, 'dnd command handler failed')
      this.storage.markInboundStatus(inbound.seq, 'ignored')
      // Commit/transaction failures must surface (rollback publishes nothing, caller sees failure).
      if (this.beforeCommitHook) throw err
      return false
    }
  }

  async handleDmCommand(env: DndIncomingEnvelope, args: readonly string[], prefix = '!'): Promise<boolean> {
    if (env.isFromMe) return false
    // Strictly ignore !dm in groups: NEVER execute, quote, or forward to AI!
    if (isGroupJid(env.chatJid)) return false
    const now = this.clock()
    const inbound = this.storage.recordInbound({
      botAccountId: this.botAccountId,
      chatJid: env.chatJid,
      senderJid: this.normalizeUser(env.senderJid),
      messageId: env.messageId,
      receivedAt: now,
    })
    if (!inbound.inserted) return true
    const sub = args[0] ?? ''
    return this.handleDmCommandInternal(env, sub, args.slice(1), inbound.seq, prefix)
  }

  private async handleDmCommandInternal(
    env: DndIncomingEnvelope,
    sub: string,
    args: readonly string[],
    inboundSeq: number,
    _prefix: string,
  ): Promise<boolean> {
    // Never execute DM controls in groups even via `!dnd dm`
    if (isGroupJid(env.chatJid)) {
      this.storage.markInboundStatus(inboundSeq, 'ignored')
      return false
    }
    const now = this.clock()
    const campaign = this.resolveOwnerPcCampaign(env.senderJid)
    if (!campaign) {
      await this.sendSafe(env.chatJid, 'Pilih campaign milikmu terlebih dahulu dengan `!dnd pilih <kode>`.')
      this.storage.markInboundStatus(inboundSeq, 'processed')
      return true
    }
    const lower = sub.toLowerCase()
    if (lower === 'takeover_kirim') {
      const seqNum = Number(args[0])
      const text = args.slice(1).join(' ').trim()
      await this.executeSerialized(campaign.campaignId, (s) => ({
        type: 'dm_takeover_reply',
        ownerJid: this.resolveCanonicalActor(s, env.senderJid),
        resultSeq: seqNum,
        text,
      }), { incomingTime: now })
      this.storage.markInboundStatus(inboundSeq, 'processed')
      return true
    }
    await this.executeSerialized(campaign.campaignId, (s) => ({
      type: 'dm_command',
      ownerJid: this.resolveCanonicalActor(s, env.senderJid),
      subcommand: lower,
      args,
      rawText: [sub, ...args].join(' '),
    }), { incomingTime: now })
    this.storage.markInboundStatus(inboundSeq, 'processed')
    return true
  }

  /**
   * Handles non-command messages ONLY when they match:
   * - Exact safety phrases (`jeda meja`, `lewati bagian ini`)
   * - Replies quoting an active bot D&D menu/draft/vote/meeting/epilogue/pause card
   * - Waiting character/draft form steps in PC
   * Casual chat and loose numbers are NEVER consumed!
   */
  async handleAmbientMessage(env: DndIncomingEnvelope, prefix = '!'): Promise<boolean> {
    if (env.isFromMe) return false
    const raw = env.text.trim()
    if (!raw) return false
    const lower = raw.toLowerCase()
    const now = this.clock()
    const isGroup = isGroupJid(env.chatJid)

    if (isGroup && !this.isGroupAllowed(env.chatJid)) return false

    // 1. Exact safety phrases ("jeda meja" / "lewati bagian ini")
    if (lower === 'jeda meja') {
      const active = isGroup
        ? this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
        : this.resolvePcCampaign(env.senderJid)
      if (!active || active.phase === 'archived' || active.phase === 'draft') return false
      const inbound = this.storage.recordInbound({
        botAccountId: this.botAccountId,
        chatJid: env.chatJid,
        senderJid: this.normalizeUser(env.senderJid),
        messageId: env.messageId,
        campaignId: active.campaignId,
        receivedAt: now,
      })
      if (!inbound.inserted) return true
      await this.executeSerialized(active.campaignId, (s) => {
        const canonical = this.resolveCanonicalActor(s, env.senderJid)
        const isOwner = this.userMatches(s.ownerJid, env.senderJid)
        return {
          type: 'pause_request',
          actorJid: canonical,
          requesterRole: isOwner ? 'owner' : 'player',
        }
      }, { incomingTime: now })
      this.storage.markInboundStatus(inbound.seq, 'processed')
      return true
    }

    if (lower === 'lewati bagian ini' && isGroup) {
      const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
      if (!active || active.phase === 'archived') return false
      const inbound = this.storage.recordInbound({
        botAccountId: this.botAccountId,
        chatJid: env.chatJid,
        senderJid: this.normalizeUser(env.senderJid),
        messageId: env.messageId,
        campaignId: active.campaignId,
        receivedAt: now,
      })
      if (!inbound.inserted) return true
      await this.executeSerialized(active.campaignId, (s) => ({
        type: 'skip_narrative',
        actorJid: this.resolveCanonicalActor(s, env.senderJid),
      }), { incomingTime: now })
      this.storage.markInboundStatus(inbound.seq, 'processed')
      return true
    }

    // 2. Quoted replies to bot's D&D outbox messages
    if (env.quotedMessageId) {
      const quotedOut = this.storage.findOutboxBySentMessageId(env.quotedMessageId)
      if (quotedOut && quotedOut.targetJid === env.chatJid) {
        const inbound = this.storage.recordInbound({
          botAccountId: this.botAccountId,
          chatJid: env.chatJid,
          senderJid: this.normalizeUser(env.senderJid),
          messageId: env.messageId,
          campaignId: quotedOut.campaignId,
          receivedAt: now,
        })
        if (!inbound.inserted) return true

        if (quotedOut.decisionCode) {
          // Check "bantu 1 desc" reply to active menu!
          const bantuMatch = isGroup ? raw.match(/^bantu(?:\s+(\d+))?(?:\s+(.+))?$/i) : null
          if (bantuMatch) {
            const optNum = bantuMatch[1] ? Number(bantuMatch[1]) : undefined
            const desc = bantuMatch[2]?.trim()
            await this.executeSerialized(quotedOut.campaignId, (s) => ({
              type: 'bantu_offer',
              actorJid: this.resolveCanonicalActor(s, env.senderJid),
              chatJid: env.chatJid,
              code: quotedOut.decisionCode!,
              optionNum: optNum,
              description: desc,
            }), { incomingTime: now })
          } else if (quotedOut.decisionKind === 'menu') {
            await this.handleGroupActionInput(quotedOut.campaignId, env, quotedOut.decisionCode, raw, now)
          } else {
            await this.handleJawab(env, quotedOut.decisionCode, raw, now)
          }
          this.storage.markInboundStatus(inbound.seq, 'processed')
          return true
        }
      }
    }

    // 3. PC waiting form steps (owner draft creation OR player character creation)
    if (!isGroup) {
      const ownerCampaign = this.storage.listDraftsByOwner(this.botAccountId, this.normalizeUser(env.senderJid))
        .find((c) => c.setup.step !== 'done' && c.campaignId === this.storage.getSelectedContext(this.botAccountId, this.normalizeUser(env.senderJid)))
      if (ownerCampaign && !raw.startsWith(prefix)) {
        const inbound = this.storage.recordInbound({
          botAccountId: this.botAccountId,
          chatJid: env.chatJid,
          senderJid: this.normalizeUser(env.senderJid),
          messageId: env.messageId,
          campaignId: ownerCampaign.campaignId,
          receivedAt: now,
        })
        if (!inbound.inserted) return true
        await this.executeSerialized(ownerCampaign.campaignId, (s) => ({
          type: 'draft_step',
          ownerJid: s.ownerJid,
          text: raw,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }

      const selectedId = this.storage.getSelectedContext(this.botAccountId, this.normalizeUser(env.senderJid))
      const selected = selectedId ? this.storage.loadCampaign(selectedId) : this.resolvePcCampaign(env.senderJid)
      const waitingPlayer = selected && selected.phase === 'queue'
        ? selected.players.find((p) => this.userMatches(p.accountJid, env.senderJid) && p.status === 'reserved')
        : undefined
      if (waitingPlayer && selected) {
        const inbound = this.storage.recordInbound({
          botAccountId: this.botAccountId,
          chatJid: env.chatJid,
          senderJid: this.normalizeUser(env.senderJid),
          messageId: env.messageId,
          campaignId: selected.campaignId,
          receivedAt: now,
        })
        if (!inbound.inserted) return true
        await this.executeSerialized(selected.campaignId, (s) => ({
          type: 'form_input',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          text: raw,
        }), { incomingTime: now })
        this.storage.markInboundStatus(inbound.seq, 'processed')
        return true
      }
      return false
    }

    // 4. Group question directed at bot via @mention (free answer, NO turn consumed!)
    if (env.isBotMentioned && lower.endsWith('?')) {
      const active = this.storage.findActiveCampaignByGroup(this.botAccountId, env.chatJid)
      if (!active || active.phase === 'archived') return false
      await this.sendSafe(env.chatJid, `${buildPublicStatus(active)}\nPertanyaan ini tidak menghabiskan giliran atau melempar dadu.`)
      return true
    }

    return false
  }

  async handleParticipantLeave(groupJid: string, participantJids: readonly string[]): Promise<void> {
    if (!this.isGroupAllowed(groupJid)) return
    const active = this.storage.findActiveCampaignByGroup(this.botAccountId, groupJid)
    if (!active || active.phase === 'archived') return
    const now = this.clock()
    for (const jid of participantJids) {
      await this.executeSerialized(active.campaignId, (s) => ({
        type: 'member_left_group_verified',
        actorJid: this.resolveCanonicalActor(s, jid),
        groupJid,
      }), { incomingTime: now })
    }
  }

  private async handleGroupActionInput(
    campaignId: string,
    env: DndIncomingEnvelope,
    code: string,
    text: string,
    now: number,
  ): Promise<void> {
    const trimmed = text.trim()
    // Numeric choice or "lewat" goes directly to engine (zero AI!)
    if (/^\d+$/.test(trimmed) || trimmed.toLowerCase() === 'lewat') {
      await this.executeSerialized(campaignId, (s) => ({
        type: 'select_option',
        actorJid: this.resolveCanonicalActor(s, env.senderJid),
        chatJid: env.chatJid,
        code,
        choice: trimmed,
        isQuoted: Boolean(env.quotedMessageId),
        quotedMessageId: env.quotedMessageId,
      }), { incomingTime: now })
      return
    }

    // Free text: route through parser adapter (uses minimal local matcher when AI parser is OFF!)
    const snapshot = this.storage.loadCampaign(campaignId)
    if (!snapshot) return
    const parserInput = buildAiParserInput(snapshot, trimmed)
    const intent = await runDndParser(this.aiAdapters, parserInput)

    if (intent.jenis === 'pertanyaan') {
      await this.sendSafe(
        env.chatJid,
        `${buildPublicStatus(snapshot)}\nIni pertanyaan — tidak ada dadu dilempar dan giliran tidak terpakai.`,
      )
      return
    }
    if (intent.jenis === 'ambigu') {
      const choices = (intent.kandidat ?? []).map((id, i) => `${i + 1}. ${id}`).join('\n')
      await this.sendSafe(
        env.chatJid,
        `Maksudmu masih perlu diperjelas (giliran dan jatah tetap aman):\n${choices || 'Pilih salah satu nomor dari menu aktif.'}`,
      )
      return
    }
    if (intent.jenis === 'tidak_dikenali') {
      await this.sendSafe(
        env.chatJid,
        `Tindakan itu belum dikenali atau tidak tersedia di adegan ini. Tidak ada giliran yang dipakai. Pilih nomor pada menu aktif \`${snapshot.activeMenuCode ?? code}\`.`,
      )
      return
    }

    // Mapped legal proposal -> execute via exact same engine path!
    await this.executeSerialized(campaignId, (s) => {
      const match = s.activeMenuOptions.find(
        (o) => o.actionId === intent.aksi_id && (!intent.sasaran_id || o.targetId === intent.sasaran_id),
      )
      if (!match) {
        return {
          type: 'select_option',
          actorJid: this.resolveCanonicalActor(s, env.senderJid),
          chatJid: env.chatJid,
          code,
          choice: '__unmatched__',
        }
      }
      return {
        type: 'select_option',
        actorJid: this.resolveCanonicalActor(s, env.senderJid),
        chatJid: env.chatJid,
        code,
        choice: String(match.num),
        freeText: trimmed,
      }
    }, { incomingTime: now })
  }

  private async handleJawab(env: DndIncomingEnvelope, code: string, rest: string, now: number): Promise<void> {
    const upper = code.toUpperCase()
    const isGroup = isGroupJid(env.chatJid)
    const lower = rest.trim().toLowerCase()
    const approved = lower === '1' || lower === 'setuju' || lower === 'ya'
    const denied = lower === '2' || lower === 'tolak' || lower === 'tidak' || lower === 'batal'

    // 1. Check decision code binding FIRST so decision codes never collide with display codes!
    const target = this.storage.findCampaignByDecisionCode(this.botAccountId, env.chatJid, upper)
    if (!target) {
      // 2. Fall back to character/draft form code (displayCode match in PC)
      if (!isGroup) {
        const byDisplay = this.storage.findActiveCampaignByCode(this.botAccountId, upper)
        if (byDisplay) {
          await this.executeSerialized(byDisplay.campaignId, (s) => {
            if (s.phase === 'draft' && this.userMatches(s.ownerJid, env.senderJid)) {
              return { type: 'draft_step', ownerJid: s.ownerJid, text: rest }
            }
            const player = s.players.find((p) => this.userMatches(p.accountJid, env.senderJid) && p.status === 'reserved')
            if (player) {
              return { type: 'form_input', actorJid: player.accountJid, text: rest }
            }
            return null
          }, { incomingTime: now })
          return
        }
      }
      await this.sendSafe(env.chatJid, isGroup ? 'Kode keputusan tidak aktif atau tidak cocok.' : 'Permintaan tidak berlaku.')
      return
    }

    // Verify group admin once BEFORE executeSerialized (no spurious rejection message!)
    const needsGroupAdmin =
      isGroup && (target.setup.pendingStart?.code === upper || target.pendingAbandonArchiveConfirm?.code === upper)
    const isVerifiedGroupAdmin = needsGroupAdmin
      ? await this.checkGroupAdmin(env.chatJid, env.senderJid)
      : false

    await this.executeSerialized(target.campaignId, (s) => {
      const canonical = this.resolveCanonicalActor(s, env.senderJid)

      // Pause release card (J-code) in PC — allowed even after permanent leave for the exact requester!
      if (s.pauses.some((p) => p.kind === 'comfort' && p.releaseCardCode === upper)) {
        if (lower !== '1' && lower !== '2') return null
        return {
          type: 'pause_release_answer',
          actorJid: canonical,
          chatJid: env.chatJid,
          code: upper,
          choice: lower,
        }
      }

      // Leave permanent confirmation (K-code)
      if (Object.values(s.pendingLeaveConfirm ?? {}).some((entry) => entry.code === upper)) {
        if (!approved && !denied) return null
        return { type: 'leave_play_confirm', actorJid: canonical, code: upper, approved }
      }

      // Cancel queue confirm
      if (s.pendingCancelQueueConfirm?.code === upper) {
        if (!approved && !denied) return null
        return { type: 'cancel_queue_confirm', ownerJid: canonical, code: upper, approved }
      }

      // Start group approval confirm
      if (s.setup.pendingStart?.code === upper) {
        if (!approved && !denied) return null
        return {
          type: 'approve_start',
          actorJid: canonical,
          groupJid: env.chatJid,
          code: upper,
          approved,
          isGroupAdmin: isVerifiedGroupAdmin,
        }
      }

      // Early end confirm
      if (s.pendingEarlyEndConfirm?.code === upper) {
        if (!approved && !denied) return null
        return { type: 'early_end_confirm', ownerJid: canonical, code: upper, approved }
      }

      // Abandon archive confirm
      if (s.pendingAbandonArchiveConfirm?.code === upper) {
        if (!approved && !denied) return null
        return {
          type: 'abandon_archive_confirm',
          actorJid: canonical,
          groupJid: env.chatJid,
          code: upper,
          approved,
          isGroupAdmin: isVerifiedGroupAdmin,
          abandonedTimeoutMs: this.abandonedTimeoutMs,
        }
      }

      // DM action confirm / transition hold confirm
      if (s.pendingDmActionConfirm?.code === upper || s.pendingTransitionHoldConfirm?.code === upper) {
        if (!approved && !denied) return null
        return { type: 'dm_confirm', ownerJid: canonical, code: upper, approved }
      }

      // Meeting / epilogue statement
      if ((s.phase === 'rapat' || s.phase === 'epilog') && s.activeMenuCode === upper) {
        return { type: 'statement_reply', actorJid: canonical, chatJid: env.chatJid, code: upper, text: rest }
      }

      // Normal vote or draft confirmation
      return {
        type: 'select_option',
        actorJid: canonical,
        chatJid: env.chatJid,
        code: upper,
        choice: rest,
        isQuoted: Boolean(env.quotedMessageId),
        quotedMessageId: env.quotedMessageId,
      }
    }, { incomingTime: now })
  }

  private userCanAccessPcContext(c: DndCampaignState, userJid: string): boolean {
    if (this.userMatches(c.ownerJid, userJid)) return true
    const p = c.players.find((x) => this.userMatches(x.accountJid, userJid))
    if (!p) return false
    if (p.status !== 'left_permanently') return true
    // Left permanently: ONLY if holding an active comfort pause (and only for pause release!)
    return c.pauses.some((ps) => ps.kind === 'comfort' && ps.requesterJid && this.userMatches(ps.requesterJid, userJid))
  }

  private userCanViewStatusInPc(c: DndCampaignState, userJid: string): boolean {
    if (this.userMatches(c.ownerJid, userJid)) return true
    const p = c.players.find((x) => this.userMatches(x.accountJid, userJid))
    return Boolean(p && p.status !== 'left_permanently')
  }

  private determinePcHelpRole(userJid: string): 'owner_pc' | 'player_pc' | 'left_pc' {
    const mine = this.storage.listActiveCampaignsForUser(this.botAccountId, this.normalizeUser(userJid))
    if (mine.some((c) => this.userMatches(c.ownerJid, userJid))) return 'owner_pc'
    const onlyLeft =
      mine.length > 0 &&
      mine.every((c) => {
        const p = c.players.find((x) => this.userMatches(x.accountJid, userJid))
        return p?.status === 'left_permanently'
      })
    if (onlyLeft) return 'left_pc'
    return 'player_pc'
  }

  private resolvePcCampaign(userJid: string): DndCampaignState | undefined {
    const selectedId = this.storage.getSelectedContext(this.botAccountId, this.normalizeUser(userJid))
    if (selectedId) {
      const c = this.storage.loadCampaign(selectedId)
      if (c && c.phase !== 'archived' && this.userCanAccessPcContext(c, userJid)) return c
    }
    const mine = this.storage.listActiveCampaignsForUser(this.botAccountId, this.normalizeUser(userJid))
      .filter((c) => this.userCanAccessPcContext(c, userJid))
    return mine.length === 1 ? mine[0] : undefined
  }

  private resolveOwnerPcCampaign(userJid: string): DndCampaignState | undefined {
    const selectedId = this.storage.getSelectedContext(this.botAccountId, this.normalizeUser(userJid))
    if (selectedId) {
      const c = this.storage.loadCampaign(selectedId)
      if (c && c.phase !== 'archived' && this.userMatches(c.ownerJid, userJid)) return c
    }
    const owned = this.storage.listActiveCampaigns(this.botAccountId).filter((c) => this.userMatches(c.ownerJid, userJid))
    return owned.length === 1 ? owned[0] : undefined
  }
}
