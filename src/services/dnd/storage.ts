import type Database from 'better-sqlite3'
import { initSqliteDatabase, requireDatabase, type DatabaseInstance } from '../../storage-helpers.js'
import type {
  DndCampaignState,
  DndDiceRollRecord,
  DndEngineEvent,
  DndOutboxCommand,
} from './types.js'

export interface DndOutboxRow {
  readonly outboxId: number
  readonly campaignId: string
  readonly resultSeq: number
  readonly destinationKind: DndOutboxCommand['destinationKind']
  readonly targetJid: string
  readonly text: string
  readonly decisionCode: string | null
  readonly decisionKind: string | null
  readonly startsClockKind: 'turn' | 'vote' | 'meeting' | 'epilogue' | null
  readonly startsClockDecisionKey: string | null
  readonly clockDurationMs: number | null
  readonly pauseId: string | null
  readonly deliveryStatus: 'pending' | 'sent' | 'failed'
  readonly sentMessageId: string | null
  readonly ackAt: number | null
  readonly attempts: number
  readonly lastErrorCode: string | null
  readonly createdAt: number
}

export interface DndInboundRecord {
  readonly seq: number
  readonly botAccountId: string
  readonly chatJid: string
  readonly senderJid: string
  readonly messageId: string
  readonly campaignId: string | null
  readonly receivedAt: number
  readonly status: 'pending' | 'processed' | 'ignored'
}

export class DndStorage {
  private db: DatabaseInstance | undefined

  constructor(private readonly databasePath: string) {}

  open(): void {
    if (this.db?.open) return
    this.db = initSqliteDatabase(this.databasePath, { foreignKeys: true })
    this.migrate()
  }

  close(): void {
    if (this.db?.open) this.db.close()
    this.db = undefined
  }

  private database(): DatabaseInstance {
    return requireDatabase(this.db, 'dnd')
  }

  private migrate(): void {
    const db = this.database()
    db.exec(`
      CREATE TABLE IF NOT EXISTS dnd_schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dnd_campaigns (
        campaign_id TEXT PRIMARY KEY,
        bot_account_id TEXT NOT NULL,
        display_code TEXT NOT NULL,
        owner_jid TEXT NOT NULL,
        bound_group_jid TEXT,
        status TEXT NOT NULL,
        template_id TEXT NOT NULL,
        template_version TEXT NOT NULL,
        rules_version TEXT NOT NULL,
        revision INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        last_activity_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived_at INTEGER
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_dnd_active_group
        ON dnd_campaigns (bot_account_id, bound_group_jid)
        WHERE bound_group_jid IS NOT NULL AND status != 'archived';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_dnd_active_code
        ON dnd_campaigns (bot_account_id, display_code)
        WHERE status != 'archived';

      CREATE TABLE IF NOT EXISTS dnd_memberships (
        campaign_id TEXT NOT NULL,
        account_jid TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        character_ready INTEGER NOT NULL DEFAULT 0,
        joined_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (campaign_id, account_jid),
        FOREIGN KEY (campaign_id) REFERENCES dnd_campaigns(campaign_id)
      );

      CREATE TABLE IF NOT EXISTS dnd_rewards (
        campaign_id TEXT NOT NULL,
        act_number INTEGER NOT NULL,
        character_id TEXT NOT NULL,
        awarded_at INTEGER NOT NULL,
        PRIMARY KEY (campaign_id, act_number, character_id),
        FOREIGN KEY (campaign_id) REFERENCES dnd_campaigns(campaign_id)
      );

      CREATE TABLE IF NOT EXISTS dnd_inbound_queue (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_account_id TEXT NOT NULL,
        chat_jid TEXT NOT NULL,
        sender_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        campaign_id TEXT,
        received_at INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        UNIQUE (bot_account_id, chat_jid, sender_jid, message_id)
      );

      CREATE INDEX IF NOT EXISTS idx_dnd_inbound_campaign_seq
        ON dnd_inbound_queue (campaign_id, status, seq);

      CREATE TABLE IF NOT EXISTS dnd_events (
        campaign_id TEXT NOT NULL,
        event_seq INTEGER NOT NULL,
        decision_key TEXT NOT NULL,
        event_type TEXT NOT NULL,
        public_text TEXT,
        public_data_json TEXT,
        dice_json TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (campaign_id, event_seq),
        UNIQUE (campaign_id, decision_key),
        FOREIGN KEY (campaign_id) REFERENCES dnd_campaigns(campaign_id)
      );

      CREATE TABLE IF NOT EXISTS dnd_outbox (
        outbox_id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id TEXT NOT NULL,
        result_seq INTEGER NOT NULL,
        destination_kind TEXT NOT NULL,
        target_jid TEXT NOT NULL,
        text TEXT NOT NULL,
        decision_code TEXT,
        decision_kind TEXT,
        starts_clock_kind TEXT,
        starts_clock_decision_key TEXT,
        clock_duration_ms INTEGER,
        pause_id TEXT,
        delivery_status TEXT NOT NULL DEFAULT 'pending',
        sent_message_id TEXT,
        ack_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error_code TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (campaign_id) REFERENCES dnd_campaigns(campaign_id)
      );

      CREATE INDEX IF NOT EXISTS idx_dnd_outbox_pending
        ON dnd_outbox (delivery_status, campaign_id, outbox_id);

      CREATE INDEX IF NOT EXISTS idx_dnd_outbox_msg_id
        ON dnd_outbox (sent_message_id)
        WHERE sent_message_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS dnd_decision_codes (
        bot_account_id TEXT NOT NULL,
        chat_jid TEXT NOT NULL,
        code TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        campaign_revision INTEGER NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (bot_account_id, chat_jid, code)
      );

      CREATE TABLE IF NOT EXISTS dnd_user_contexts (
        bot_account_id TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        selected_campaign_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot_account_id, user_jid)
      );
    `)

    db.prepare(
      `INSERT OR IGNORE INTO dnd_schema_migrations (id, applied_at) VALUES (?, ?)`,
    ).run('0001_dnd_core', new Date().toISOString())
  }

  /**
   * Executes a callback inside a SQLite BEGIN IMMEDIATE transaction for true cross-process serialization.
   */
  runImmediate<T>(fn: (db: Database.Database) => T): T {
    const db = this.database()
    const tx = db.transaction(() => fn(db))
    return tx.immediate()
  }

  recordInbound(params: {
    readonly botAccountId: string
    readonly chatJid: string
    readonly senderJid: string
    readonly messageId: string
    readonly campaignId?: string
    readonly receivedAt: number
    readonly payloadJson?: string
  }): { inserted: boolean; seq: number } {
    const db = this.database()
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO dnd_inbound_queue
         (bot_account_id, chat_jid, sender_jid, message_id, campaign_id, received_at, payload_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(
        params.botAccountId,
        params.chatJid,
        params.senderJid,
        params.messageId,
        params.campaignId ?? null,
        params.receivedAt,
        params.payloadJson ?? '{}',
      )
    if (res.changes > 0) {
      return { inserted: true, seq: Number(res.lastInsertRowid) }
    }
    const row = db
      .prepare(
        `SELECT seq FROM dnd_inbound_queue
         WHERE bot_account_id = ? AND chat_jid = ? AND sender_jid = ? AND message_id = ?`,
      )
      .get(params.botAccountId, params.chatJid, params.senderJid, params.messageId) as { seq: number } | undefined
    return { inserted: false, seq: row?.seq ?? 0 }
  }

  markInboundStatus(seq: number, status: 'processed' | 'ignored'): void {
    this.database()
      .prepare(`UPDATE dnd_inbound_queue SET status = ? WHERE seq = ?`)
      .run(status, seq)
  }

  hasEarlierPendingInbound(campaignId: string, beforeTimestamp: number): boolean {
    const row = this.database()
      .prepare(
        `SELECT 1 FROM dnd_inbound_queue
         WHERE campaign_id = ? AND status = 'pending' AND received_at < ?
         LIMIT 1`,
      )
      .get(campaignId, beforeTimestamp)
    return Boolean(row)
  }

  loadCampaign(campaignId: string): DndCampaignState | undefined {
    const row = this.database()
      .prepare(`SELECT state_json FROM dnd_campaigns WHERE campaign_id = ?`)
      .get(campaignId) as { state_json: string } | undefined
    return row ? (JSON.parse(row.state_json) as DndCampaignState) : undefined
  }

  findActiveCampaignByGroup(botAccountId: string, groupJid: string): DndCampaignState | undefined {
    const row = this.database()
      .prepare(
        `SELECT state_json FROM dnd_campaigns
         WHERE bot_account_id = ? AND bound_group_jid = ? AND status != 'archived'
         LIMIT 1`,
      )
      .get(botAccountId, groupJid) as { state_json: string } | undefined
    return row ? (JSON.parse(row.state_json) as DndCampaignState) : undefined
  }

  findActiveCampaignByCode(botAccountId: string, displayCode: string): DndCampaignState | undefined {
    const row = this.database()
      .prepare(
        `SELECT state_json FROM dnd_campaigns
         WHERE bot_account_id = ? AND UPPER(display_code) = UPPER(?) AND status != 'archived'
         LIMIT 1`,
      )
      .get(botAccountId, displayCode) as { state_json: string } | undefined
    return row ? (JSON.parse(row.state_json) as DndCampaignState) : undefined
  }

  listActiveCampaigns(botAccountId: string): DndCampaignState[] {
    const rows = this.database()
      .prepare(
        `SELECT state_json FROM dnd_campaigns
         WHERE bot_account_id = ? AND status != 'archived'
         ORDER BY created_at ASC`,
      )
      .all(botAccountId) as Array<{ state_json: string }>
    return rows.map((r) => JSON.parse(r.state_json) as DndCampaignState)
  }

  listDraftsByOwner(botAccountId: string, ownerJid: string): DndCampaignState[] {
    const rows = this.database()
      .prepare(
        `SELECT state_json FROM dnd_campaigns
         WHERE bot_account_id = ? AND owner_jid = ? AND status = 'draft'
         ORDER BY created_at ASC`,
      )
      .all(botAccountId, ownerJid) as Array<{ state_json: string }>
    return rows.map((r) => JSON.parse(r.state_json) as DndCampaignState)
  }

  listActiveCampaignsForUser(botAccountId: string, userJid: string): DndCampaignState[] {
    const rows = this.database()
      .prepare(
        `SELECT DISTINCT c.state_json FROM dnd_campaigns c
         LEFT JOIN dnd_memberships m ON m.campaign_id = c.campaign_id
         WHERE c.bot_account_id = ? AND c.status != 'archived'
           AND (c.owner_jid = ? OR m.account_jid = ?)`,
      )
      .all(botAccountId, userJid, userJid) as Array<{ state_json: string }>
    return rows.map((r) => JSON.parse(r.state_json) as DndCampaignState)
  }

  findCampaignByDecisionCode(
    botAccountId: string,
    chatJid: string,
    code: string,
  ): DndCampaignState | undefined {
    const row = this.database()
      .prepare(
        `SELECT c.state_json FROM dnd_decision_codes d
         JOIN dnd_campaigns c ON c.campaign_id = d.campaign_id
         WHERE d.bot_account_id = ? AND d.chat_jid = ? AND UPPER(d.code) = UPPER(?)
         LIMIT 1`,
      )
      .get(botAccountId, chatJid, code) as { state_json: string } | undefined
    return row ? (JSON.parse(row.state_json) as DndCampaignState) : undefined
  }

  findOutboxBySentMessageId(sentMessageId: string): DndOutboxRow | undefined {
    const row = this.database()
      .prepare(
        `SELECT outbox_id, campaign_id, result_seq, destination_kind, target_jid, text,
                decision_code, decision_kind, starts_clock_kind, starts_clock_decision_key,
                clock_duration_ms, pause_id, delivery_status, sent_message_id, ack_at,
                attempts, last_error_code, created_at
         FROM dnd_outbox
         WHERE sent_message_id = ?
         LIMIT 1`,
      )
      .get(sentMessageId) as Record<string, unknown> | undefined
    return row ? mapOutboxRow(row) : undefined
  }

  getSelectedContext(botAccountId: string, userJid: string): string | undefined {
    const row = this.database()
      .prepare(
        `SELECT selected_campaign_id FROM dnd_user_contexts
         WHERE bot_account_id = ? AND user_jid = ?`,
      )
      .get(botAccountId, userJid) as { selected_campaign_id: string } | undefined
    return row?.selected_campaign_id
  }

  setSelectedContext(botAccountId: string, userJid: string, campaignId: string, now: number): void {
    this.database()
      .prepare(
        `INSERT INTO dnd_user_contexts (bot_account_id, user_jid, selected_campaign_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bot_account_id, user_jid) DO UPDATE SET
           selected_campaign_id = excluded.selected_campaign_id,
           updated_at = excluded.updated_at`,
      )
      .run(botAccountId, userJid, campaignId, now)
  }

  /**
   * Atomically persists campaign state, memberships, unique rewards, events, and outbox commands.
   * Rejects stale event replay by unique (campaign_id, decision_key).
   */
  commitResult(params: {
    readonly state: DndCampaignState
    readonly expectedRevision?: number
    readonly events: readonly DndEngineEvent[]
    readonly messages: readonly DndOutboxCommand[]
    readonly rewardGrants?: readonly { readonly actNumber: number; readonly characterId: string }[]
    readonly now: number
    readonly beforeCommitHook?: () => void
  }): { committed: boolean; outboxIds: number[] } {
    return this.runImmediate((db) => {
      const s = params.state
      if (params.expectedRevision !== undefined) {
        const existing = db
          .prepare(`SELECT revision FROM dnd_campaigns WHERE campaign_id = ?`)
          .get(s.campaignId) as { revision: number } | undefined
        if (existing && Number(existing.revision) !== params.expectedRevision) {
          return { committed: false, outboxIds: [] }
        }
      }
      const boundGroup = s.phase === 'archived' ? null : (s.groupJid ?? null)

      db.prepare(
        `INSERT INTO dnd_campaigns
         (campaign_id, bot_account_id, display_code, owner_jid, bound_group_jid, status,
          template_id, template_version, rules_version, revision, state_json,
          last_activity_at, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(campaign_id) DO UPDATE SET
           display_code = excluded.display_code,
           bound_group_jid = excluded.bound_group_jid,
           status = excluded.status,
           revision = excluded.revision,
           state_json = excluded.state_json,
           last_activity_at = excluded.last_activity_at,
           updated_at = excluded.updated_at,
           archived_at = excluded.archived_at`,
      ).run(
        s.campaignId,
        s.botAccountId,
        s.displayCode,
        s.ownerJid,
        boundGroup,
        s.phase,
        s.templateId,
        s.templateVersion,
        s.rulesVersion,
        s.revision,
        JSON.stringify(s),
        s.lastActivityAt,
        params.now,
        params.now,
        s.phase === 'archived' ? params.now : null,
      )

      // Sync memberships
      db.prepare(`DELETE FROM dnd_memberships WHERE campaign_id = ?`).run(s.campaignId)
      const insertMem = db.prepare(
        `INSERT INTO dnd_memberships (campaign_id, account_jid, role, status, character_ready, joined_at, updated_at)
         VALUES (?, ?, 'player', ?, ?, ?, ?)`,
      )
      for (const p of s.players) {
        insertMem.run(
          s.campaignId,
          p.accountJid,
          p.status,
          p.status !== 'reserved' ? 1 : 0,
          p.reservedAt,
          params.now,
        )
      }

      // Unique reward grants (PK prevents duplicate level grants per campaign/act/character)
      if (params.rewardGrants && params.rewardGrants.length > 0) {
        const insertReward = db.prepare(
          `INSERT OR IGNORE INTO dnd_rewards (campaign_id, act_number, character_id, awarded_at)
           VALUES (?, ?, ?, ?)`,
        )
        for (const g of params.rewardGrants) {
          insertReward.run(s.campaignId, g.actNumber, g.characterId, params.now)
        }
      }

      // Events
      const maxSeqRow = db
        .prepare(`SELECT COALESCE(MAX(event_seq), 0) AS max_seq FROM dnd_events WHERE campaign_id = ?`)
        .get(s.campaignId) as { max_seq: number }
      let nextSeq = Number(maxSeqRow.max_seq) + 1
      const insertEv = db.prepare(
        `INSERT OR IGNORE INTO dnd_events
         (campaign_id, event_seq, decision_key, event_type, public_text, public_data_json, dice_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const ev of params.events) {
        const res = insertEv.run(
          s.campaignId,
          nextSeq,
          ev.decisionKey,
          ev.type,
          ev.publicText ?? null,
          ev.publicData ? JSON.stringify(ev.publicData) : null,
          ev.diceRolls ? JSON.stringify(ev.diceRolls) : null,
          params.now,
        )
        if (res.changes > 0) nextSeq += 1
      }

      // Decision code bindings
      const insertCode = db.prepare(
        `INSERT OR REPLACE INTO dnd_decision_codes
         (bot_account_id, chat_jid, code, campaign_id, campaign_revision, kind, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      )
      const insertOutbox = db.prepare(
        `INSERT INTO dnd_outbox
         (campaign_id, result_seq, destination_kind, target_jid, text, decision_code, decision_kind,
          starts_clock_kind, starts_clock_decision_key, clock_duration_ms, pause_id,
          delivery_status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
      )
      const outboxIds: number[] = []
      for (const msg of params.messages) {
        const res = insertOutbox.run(
          s.campaignId,
          s.resultSeq,
          msg.destinationKind,
          msg.targetJid,
          msg.text,
          msg.decisionCode ?? null,
          msg.decisionKind ?? null,
          msg.startsClockKind ?? null,
          msg.startsClockDecisionKey ?? null,
          msg.clockDurationMs ?? null,
          msg.pauseId ?? null,
          params.now,
          params.now,
        )
        outboxIds.push(Number(res.lastInsertRowid))
        if (msg.decisionCode) {
          insertCode.run(
            s.botAccountId,
            msg.targetJid,
            msg.decisionCode.toUpperCase(),
            s.campaignId,
            s.revision,
            msg.decisionKind ?? 'other',
            params.now,
          )
        }
      }

      if (params.beforeCommitHook) {
        params.beforeCommitHook()
      }

      return { committed: true, outboxIds }
    })
  }

  getPendingOutbox(campaignId?: string): DndOutboxRow[] {
    const rows = campaignId
      ? (this.database()
          .prepare(
            `SELECT outbox_id, campaign_id, result_seq, destination_kind, target_jid, text,
                    decision_code, decision_kind, starts_clock_kind, starts_clock_decision_key,
                    clock_duration_ms, pause_id, delivery_status, sent_message_id, ack_at,
                    attempts, last_error_code, created_at
             FROM dnd_outbox
             WHERE delivery_status = 'pending' AND campaign_id = ?
             ORDER BY outbox_id ASC`,
          )
          .all(campaignId) as Record<string, unknown>[])
      : (this.database()
          .prepare(
            `SELECT outbox_id, campaign_id, result_seq, destination_kind, target_jid, text,
                    decision_code, decision_kind, starts_clock_kind, starts_clock_decision_key,
                    clock_duration_ms, pause_id, delivery_status, sent_message_id, ack_at,
                    attempts, last_error_code, created_at
             FROM dnd_outbox
             WHERE delivery_status = 'pending'
             ORDER BY campaign_id ASC, outbox_id ASC`,
          )
          .all() as Record<string, unknown>[])
    return rows.map(mapOutboxRow)
  }

  markOutboxSent(outboxId: number, sentMessageId: string | undefined, ackAt: number): void {
    this.database()
      .prepare(
        `UPDATE dnd_outbox
         SET delivery_status = 'sent',
             sent_message_id = COALESCE(sent_message_id, ?),
             ack_at = COALESCE(ack_at, ?),
             attempts = attempts + 1,
             updated_at = ?
         WHERE outbox_id = ?`,
      )
      .run(sentMessageId ?? null, ackAt, ackAt, outboxId)
  }

  markOutboxFailed(outboxId: number, errorCode: string, now: number, permanent = false): void {
    this.database()
      .prepare(
        `UPDATE dnd_outbox
         SET delivery_status = ?,
             attempts = attempts + 1,
             last_error_code = ?,
             updated_at = ?
         WHERE outbox_id = ?`,
      )
      .run(permanent ? 'failed' : 'pending', errorCode.slice(0, 64), now, outboxId)
  }

  hasAnyEventWithKey(campaignId: string, decisionKey: string): boolean {
    const row = this.database()
      .prepare(`SELECT 1 FROM dnd_events WHERE campaign_id = ? AND decision_key = ? LIMIT 1`)
      .get(campaignId, decisionKey)
    return Boolean(row)
  }

  getDiceHistory(campaignId: string): DndDiceRollRecord[] {
    const rows = this.database()
      .prepare(
        `SELECT dice_json FROM dnd_events
         WHERE campaign_id = ? AND dice_json IS NOT NULL
         ORDER BY event_seq ASC`,
      )
      .all(campaignId) as Array<{ dice_json: string }>
    const out: DndDiceRollRecord[] = []
    for (const r of rows) {
      const parsed = JSON.parse(r.dice_json) as DndDiceRollRecord[]
      out.push(...parsed)
    }
    return out
  }

  getRewardGrants(campaignId: string): Array<{ actNumber: number; characterId: string }> {
    const rows = this.database()
      .prepare(
        `SELECT act_number, character_id FROM dnd_rewards
         WHERE campaign_id = ?
         ORDER BY act_number ASC, character_id ASC`,
      )
      .all(campaignId) as Array<{ act_number: number; character_id: string }>
    return rows.map((r) => ({ actNumber: Number(r.act_number), characterId: r.character_id }))
  }

  /** Helper for tests inspecting persisted outbox/messages safely */
  listOutboxForCampaign(campaignId: string): DndOutboxRow[] {
    const rows = this.database()
      .prepare(
        `SELECT outbox_id, campaign_id, result_seq, destination_kind, target_jid, text,
                decision_code, decision_kind, starts_clock_kind, starts_clock_decision_key,
                clock_duration_ms, pause_id, delivery_status, sent_message_id, ack_at,
                attempts, last_error_code, created_at
         FROM dnd_outbox
         WHERE campaign_id = ?
         ORDER BY outbox_id ASC`,
      )
      .all(campaignId) as Record<string, unknown>[]
    return rows.map(mapOutboxRow)
  }
}

function mapOutboxRow(row: Record<string, unknown>): DndOutboxRow {
  return {
    outboxId: Number(row.outbox_id),
    campaignId: String(row.campaign_id),
    resultSeq: Number(row.result_seq),
    destinationKind: row.destination_kind as DndOutboxCommand['destinationKind'],
    targetJid: String(row.target_jid),
    text: String(row.text),
    decisionCode: row.decision_code ? String(row.decision_code) : null,
    decisionKind: row.decision_kind ? String(row.decision_kind) : null,
    startsClockKind: (row.starts_clock_kind as DndOutboxRow['startsClockKind']) ?? null,
    startsClockDecisionKey: row.starts_clock_decision_key ? String(row.starts_clock_decision_key) : null,
    clockDurationMs: row.clock_duration_ms !== null && row.clock_duration_ms !== undefined ? Number(row.clock_duration_ms) : null,
    pauseId: row.pause_id ? String(row.pause_id) : null,
    deliveryStatus: row.delivery_status as DndOutboxRow['deliveryStatus'],
    sentMessageId: row.sent_message_id ? String(row.sent_message_id) : null,
    ackAt: row.ack_at !== null && row.ack_at !== undefined ? Number(row.ack_at) : null,
    attempts: Number(row.attempts),
    lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    createdAt: Number(row.created_at),
  }
}
