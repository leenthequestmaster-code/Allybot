import type Database from 'better-sqlite3'
import type { Logger } from 'pino'
import type { Service, ServiceContext, CoreMessage, WhatsAppPort, MessageGateResult } from '../framework/contracts.js'
import { initSqliteDatabase, requireDatabase, type DatabaseInstance } from '../storage-helpers.js'
import { isGroupJid } from '../framework/validation.js'
import type { RedisService } from '../redis.js'

export type GateMode = 'strict' | 'permissive' | 'strict_walled_garden'
export type GroupKind = 'announcement' | 'ooc' | 'bot_room' | 'guide' | 'database_update' | 'rp' | 'general'
export type AllybotContextPolicy = 'silent' | 'moderator_only' | 'ooc_limited' | 'full'

export interface OfficialGroupRecord {
  readonly jid: string
  readonly name: string
  readonly groupKind: GroupKind
  readonly isOocHub: boolean
  readonly remoteSilenced: boolean
  readonly sniffOnce: boolean
  readonly memberCount: number
  readonly addedAt: number
  readonly addedBy: string
}

export interface GuestTrialRecord {
  readonly canonicalId: string
  readonly phoneJid?: string
  readonly lidJid?: string
  readonly startedAt: number
  readonly expiresAt: number
  readonly commandCount: number
  readonly lastCommand?: string
  readonly lastSeenAt: number
}

export interface ShadowbanRecord {
  readonly targetJid: string
  readonly reason: string
  readonly bannedAt: number
}

export interface GatekeeperServiceOptions {
  readonly whatsapp?: WhatsAppPort
  /** Additional owner identities from config/env (BOT_ADDITIONAL_OWNER_JIDS). R-J2-01. */
  readonly additionalOwnerJids?: readonly string[]
  readonly defaultTrialDurationSec?: number
  readonly redis?: RedisService
}

/** Strip device suffix (':n') and '@domain' from a JID/digits identity. */
function cleanIdentityDigits(value: string): string {
  const noDevice = value.split(':')[0] ?? value
  const atIndex = noDevice.indexOf('@')
  return atIndex >= 0 ? noDevice.slice(0, atIndex) : noDevice
}

const EXEMPT_DM_COMMANDS = new Set<string>(['menfess', 'confess'])
const STRICT_MEMBER_DM_COMMANDS = new Set<string>(['suggest', 'report', 'saran', 'lapor'])

export class GatekeeperService implements Service {
  readonly name = 'gatekeeper'
  private db?: DatabaseInstance

  private readonly officialGroupsSet = new Set<string>()
  private readonly silencedGroupsSet = new Set<string>()
  private readonly officialMembersSet = new Set<string>()
  private readonly groupKindsMap = new Map<string, GroupKind>()
  private readonly shadowbanSet = new Set<string>()
  private readonly lidToPhoneMap = new Map<string, string>()
  private readonly additionalOwnerJids = new Set<string>()
  private readonly phoneToLidMap = new Map<string, string>()

  private gateMode: GateMode = 'strict'
  private oocGroupJid: string = ''
  private oocStaticLink: string = 'https://chat.whatsapp.com/AllysseaOfficialPlaceholder'
  private trialDurationSec: number = 43_200 // 12 hours

  constructor(
    private readonly databasePath: string,
    private readonly logger: Logger,
    private readonly ownerJid?: string,
    private readonly options: GatekeeperServiceOptions = {},
  ) {
    if (options.defaultTrialDurationSec) {
      this.trialDurationSec = options.defaultTrialDurationSec
    }
    for (const entry of options.additionalOwnerJids ?? []) {
      const cleaned = cleanIdentityDigits(entry)
      if (cleaned) this.additionalOwnerJids.add(cleaned)
    }
  }

  initialize(_context: ServiceContext): void {
    this.db = initSqliteDatabase(this.databasePath, { foreignKeys: true })
    this.migrate()
    this.hydrateCaches()
    this.logger.info({ component: 'gatekeeper', gateMode: this.gateMode }, 'GatekeeperService initialized')
  }

  shutdown(_context: ServiceContext): void {
    if (this.db?.open) {
      this.db.close()
    }
    this.db = undefined
    this.officialGroupsSet.clear()
    this.silencedGroupsSet.clear()
    this.officialMembersSet.clear()
    this.shadowbanSet.clear()
  }

  private database(): DatabaseInstance {
    return requireDatabase(this.db, 'gatekeeper')
  }

  private migrate(): void {
    const db = this.database()
    db.exec(`
      CREATE TABLE IF NOT EXISTS community_groups (
        jid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        added_by TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS community_blacklist (
        jid TEXT PRIMARY KEY,
        reason TEXT NOT NULL,
        banned_at INTEGER NOT NULL,
        banned_by TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trial_guests (
        canonical_id TEXT PRIMARY KEY,
        phone_jid TEXT,
        lid_jid TEXT,
        started_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        command_count INTEGER NOT NULL DEFAULT 1,
        last_command TEXT,
        last_seen_at INTEGER NOT NULL,
        notified_expiry INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS remote_inspect_sessions (
        group_jid TEXT PRIMARY KEY,
        group_name TEXT NOT NULL,
        filter_mode TEXT NOT NULL DEFAULT 'all',
        owner_jid TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        forwarded_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS dev_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS identity_map (
        lid_jid TEXT PRIMARY KEY,
        phone_jid TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shadowbanned_users (
        target_id TEXT PRIMARY KEY,
        reason TEXT NOT NULL DEFAULT 'Disruptive behavior',
        created_at INTEGER NOT NULL
      );
    `)

    // Upgrade community_groups columns if needed
    const cols = db.prepare('PRAGMA table_info(community_groups)').all() as Array<{ name: string }>
    const colNames = new Set(cols.map((c) => c.name))
    if (!colNames.has('is_ooc_hub')) db.exec('ALTER TABLE community_groups ADD COLUMN is_ooc_hub INTEGER NOT NULL DEFAULT 0')
    if (!colNames.has('remote_silenced')) db.exec('ALTER TABLE community_groups ADD COLUMN remote_silenced INTEGER NOT NULL DEFAULT 0')
    if (!colNames.has('sniff_once')) db.exec('ALTER TABLE community_groups ADD COLUMN sniff_once INTEGER NOT NULL DEFAULT 0')
    if (!colNames.has('member_count')) db.exec('ALTER TABLE community_groups ADD COLUMN member_count INTEGER NOT NULL DEFAULT 0')
    if (!colNames.has('updated_at')) db.exec('ALTER TABLE community_groups ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0')
    if (!colNames.has('group_kind')) db.exec("ALTER TABLE community_groups ADD COLUMN group_kind TEXT NOT NULL DEFAULT 'general'")

    // Indexes
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_trial_guests_phone ON trial_guests(phone_jid) WHERE phone_jid IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_trial_guests_lid ON trial_guests(lid_jid) WHERE lid_jid IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_trial_guests_expires ON trial_guests(expires_at);
      CREATE INDEX IF NOT EXISTS idx_identity_map_phone ON identity_map(phone_jid);

      INSERT OR IGNORE INTO dev_settings (key, value, updated_at) VALUES
        ('gate_mode', 'strict', unixepoch()),
        ('ooc_group_jid', '', unixepoch()),
        ('ooc_static_link', 'https://chat.whatsapp.com/AllysseaOfficialPlaceholder', unixepoch()),
        ('anticall_enabled', '1', unixepoch()),
        ('trial_duration_sec', '43200', unixepoch());
    `)
  }

  public hydrateCaches(): void {
    const db = this.database()
    this.officialGroupsSet.clear()
    this.silencedGroupsSet.clear()
    this.groupKindsMap.clear()
    this.shadowbanSet.clear()

    const groups = db.prepare('SELECT jid, is_ooc_hub, remote_silenced, group_kind FROM community_groups').all() as Array<{
      jid: string
      is_ooc_hub: number
      remote_silenced: number
      group_kind: string | null
    }>
    for (const g of groups) {
      this.officialGroupsSet.add(g.jid)
      if (g.remote_silenced === 1) this.silencedGroupsSet.add(g.jid)
      if (g.is_ooc_hub === 1) this.oocGroupJid = g.jid
      this.groupKindsMap.set(g.jid, (g.group_kind as GroupKind) || 'general')
    }

    const bans = db.prepare('SELECT target_id FROM shadowbanned_users').all() as Array<{ target_id: string }>
    for (const b of bans) this.shadowbanSet.add(b.target_id)

    const identities = db.prepare('SELECT lid_jid, phone_jid FROM identity_map').all() as Array<{
      lid_jid: string
      phone_jid: string
    }>
    for (const id of identities) {
      this.lidToPhoneMap.set(id.lid_jid, id.phone_jid)
      this.phoneToLidMap.set(id.phone_jid, id.lid_jid)
    }

    const settings = db.prepare('SELECT key, value FROM dev_settings').all() as Array<{ key: string; value: string }>
    for (const s of settings) {
      if (s.key === 'gate_mode') this.gateMode = s.value as GateMode
      if (s.key === 'ooc_group_jid' && s.value) this.oocGroupJid = s.value
      if (s.key === 'ooc_static_link') this.oocStaticLink = s.value
      if (s.key === 'trial_duration_sec') this.trialDurationSec = Number(s.value) || 43_200
    }
  }

  private lookupIdentityMapping(jid: string): string | undefined {
    const bare = jid.split(':')[0] ?? jid
    const cached = this.lidToPhoneMap.get(jid) ?? this.phoneToLidMap.get(jid)
      ?? this.lidToPhoneMap.get(bare) ?? this.phoneToLidMap.get(bare)
    if (cached) return cached
    if (!this.db?.open) return undefined
    try {
      const row = this.db.prepare(
        'SELECT lid_jid, phone_jid FROM identity_map WHERE lid_jid = ? OR phone_jid = ? LIMIT 1',
      ).get(bare, bare) as { lid_jid: string; phone_jid: string } | undefined
      if (row) {
        this.lidToPhoneMap.set(row.lid_jid, row.phone_jid)
        this.phoneToLidMap.set(row.phone_jid, row.lid_jid)
        return row.lid_jid === bare ? row.phone_jid : row.lid_jid
      }
    } catch {}
    return undefined
  }

  public getIdentityAliases(jid?: string): string[] {
    if (!jid) return []
    const bare = jid.split(':')[0] ?? jid
    const out = new Set<string>([jid, bare])
    const mapped = this.lookupIdentityMapping(jid)
    if (mapped) {
      out.add(mapped)
      out.add(mapped.split(':')[0] ?? mapped)
    }
    return [...out]
  }

  /**
   * T7: penulis identity_map — dipanggil setiap kali transport berhasil
   * memetakan LID -> nomor telepon, supaya peserta LID bisa dicocokkan
   * lewat nomor. Skip bila pasangan sudah dikenal (murah: cek Map dulu).
   */
  public recordIdentity(lidJid: string, phoneJid: string): void {
    const lid = lidJid.trim().toLowerCase()
    const phone = phoneJid.trim().toLowerCase()
    if (!lid.endsWith('@lid') || !phone.endsWith('@s.whatsapp.net')) return
    if (this.lidToPhoneMap.get(lid) === phone) return
    this.lidToPhoneMap.set(lid, phone)
    this.phoneToLidMap.set(phone, lid)
    if (!this.db?.open) return
    try {
      this.db
        .prepare('INSERT OR REPLACE INTO identity_map (lid_jid, phone_jid, updated_at) VALUES (?, ?, unixepoch())')
        .run(lid, phone)
    } catch {
      // fail-soft: peta in-memory tetap berlaku untuk proses ini
    }
  }

  public isOwner(jid?: string): boolean {
    if (!jid || !this.ownerJid) return false

    const cleanOwner = cleanIdentityDigits(this.ownerJid)
    const cleanSender = cleanIdentityDigits(jid)
    // Owner identities come only from config/env: BOT_OWNER_JID plus the
    // BOT_ADDITIONAL_OWNER_JIDS allowlist (R-J2-01). No hard-coded identities.
    if (cleanOwner === cleanSender || this.additionalOwnerJids.has(cleanSender)) return true

    // Normalize JID lookups in identity maps (including live SQLite fallback)
    const candidates = [
      jid,
      jid.split(':')[0],
      `${cleanSender}@lid`,
      `${cleanSender}@s.whatsapp.net`,
    ].filter((c): c is string => Boolean(c))

    for (const cand of candidates) {
      const mapped = this.lookupIdentityMapping(cand)
      if (mapped && cleanIdentityDigits(mapped) === cleanOwner) return true
      if (mapped && this.additionalOwnerJids.has(cleanIdentityDigits(mapped))) return true
    }

    return false
  }

  public isShadowbanned(jid?: string): boolean {
    if (!jid) return false
    for (const alias of this.getIdentityAliases(jid)) {
      if (this.shadowbanSet.has(alias)) return true
    }
    return false
  }

  public shadowban(target: string, reason: string): void {
    const bare = target.split(':')[0]
    const db = this.database()
    db.prepare(`
      INSERT INTO shadowbanned_users (target_id, reason, created_at)
      VALUES (?, ?, unixepoch())
      ON CONFLICT(target_id) DO UPDATE SET reason = excluded.reason
    `).run(bare, reason)
    this.shadowbanSet.add(bare)
  }

  public addShadowban(target: string, reason: string, _actor?: string): void {
    this.shadowban(target, reason)
  }

  public unshadowban(target: string): boolean {
    const bare = target.split(':')[0]
    const db = this.database()
    const result = db.prepare('DELETE FROM shadowbanned_users WHERE target_id = ?').run(bare)
    this.shadowbanSet.delete(bare)
    return result.changes > 0
  }

  public removeShadowban(target: string): boolean {
    return this.unshadowban(target)
  }

  public listShadowbans(): ShadowbanRecord[] {
    const db = this.database()
    const rows = db.prepare('SELECT target_id, reason, created_at FROM shadowbanned_users ORDER BY created_at DESC').all() as Array<{
      target_id: string
      reason: string
      created_at: number
    }>
    return rows.map((r) => ({
      targetJid: r.target_id,
      reason: r.reason,
      bannedAt: r.created_at,
    }))
  }

  public isGroupOfficial(groupJid: string): boolean {
    return this.officialGroupsSet.has(groupJid)
  }

  public isGroupSilenced(groupJid: string): boolean {
    return this.silencedGroupsSet.has(groupJid)
  }

  public setGroupSilenced(groupJid: string, silenced: boolean): void {
    const db = this.database()
    const val = silenced ? 1 : 0
    db.prepare('UPDATE community_groups SET remote_silenced = ?, updated_at = unixepoch() WHERE jid = ?').run(val, groupJid)
    if (silenced) {
      this.silencedGroupsSet.add(groupJid)
    } else {
      this.silencedGroupsSet.delete(groupJid)
    }
  }

  public silenceGroup(groupJid: string, silenced: boolean): void {
    this.setGroupSilenced(groupJid, silenced)
  }

  public isOfficialMember(jid?: string): boolean {
    if (!jid) return false
    for (const alias of this.getIdentityAliases(jid)) {
      if (this.officialMembersSet.has(alias)) return true
    }
    return false
  }

  public addOfficialMembers(jids: readonly string[]): void {
    for (const jid of jids) {
      if (!jid) continue
      const bare = jid.split(':')[0]
      this.officialMembersSet.add(jid)
      this.officialMembersSet.add(bare)
      const mapped = this.lidToPhoneMap.get(jid) ?? this.phoneToLidMap.get(jid)
      if (mapped) {
        this.officialMembersSet.add(mapped)
        this.officialMembersSet.add(mapped.split(':')[0])
      }
    }
  }

  public removeOfficialMember(jid: string): void {
    const bare = jid.split(':')[0]
    this.officialMembersSet.delete(jid)
    this.officialMembersSet.delete(bare)
  }

  public getGateMode(): GateMode {
    return this.gateMode
  }

  public getWhatsApp(): WhatsAppPort | undefined {
    return this.options.whatsapp
  }

  public setGateMode(mode: GateMode): void {
    this.gateMode = mode
    const db = this.database()
    db.prepare(`
      INSERT INTO dev_settings (key, value, updated_at) VALUES ('gate_mode', ?, unixepoch())
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()
    `).run(mode)
  }

  public setOocGroup(groupJid: string): void {
    this.oocGroupJid = groupJid
    const db = this.database()
    db.prepare(`
      INSERT INTO dev_settings (key, value, updated_at) VALUES ('ooc_group_jid', ?, unixepoch())
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()
    `).run(groupJid)
    db.prepare('UPDATE community_groups SET is_ooc_hub = 0 WHERE is_ooc_hub = 1').run()
    db.prepare('UPDATE community_groups SET is_ooc_hub = 1 WHERE jid = ?').run(groupJid)
  }

  public setOocStaticLink(link: string): void {
    this.oocStaticLink = link
    const db = this.database()
    db.prepare(`
      INSERT INTO dev_settings (key, value, updated_at) VALUES ('ooc_static_link', ?, unixepoch())
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()
    `).run(link)
  }

  public registerGroup(jid: string, name: string, addedBy: string, groupKind: GroupKind = 'general'): void {
    const db = this.database()
    const now = Math.floor(Date.now() / 1000)
    db.prepare(`
      INSERT INTO community_groups (jid, name, added_at, added_by, updated_at, group_kind)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        name = excluded.name,
        updated_at = excluded.updated_at
    `).run(jid, name, now, addedBy, now, groupKind)
    this.officialGroupsSet.add(jid)
    if (!this.groupKindsMap.has(jid)) this.groupKindsMap.set(jid, groupKind)
  }

  public setGroupKind(jid: string, kind: GroupKind): boolean {
    const db = this.database()
    const res = db.prepare('UPDATE community_groups SET group_kind = ?, updated_at = unixepoch() WHERE jid = ?').run(kind, jid)
    if (res.changes > 0) this.groupKindsMap.set(jid, kind)
    return res.changes > 0
  }

  public getGroupKind(jid: string): GroupKind {
    if (this.groupKindsMap.has(jid)) return this.groupKindsMap.get(jid)!
    if (jid === this.oocGroupJid) return 'ooc'
    return 'general'
  }

  public getContextPolicy(jid: string): AllybotContextPolicy {
    if (this.silencedGroupsSet.has(jid)) return 'silent'
    const kind = this.getGroupKind(jid)
    if (kind === 'announcement') return 'silent'
    if (kind === 'rp' || kind === 'guide' || kind === 'database_update') return 'moderator_only'
    if (kind === 'ooc') return 'ooc_limited'
    return 'full'
  }

  public removeGroup(jid: string): boolean {
    const db = this.database()
    const result = db.prepare('DELETE FROM community_groups WHERE jid = ?').run(jid)
    this.officialGroupsSet.delete(jid)
    this.silencedGroupsSet.delete(jid)
    this.groupKindsMap.delete(jid)
    return result.changes > 0
  }

  public banGroup(jid: string, reason: string, bannedBy: string): void {
    const db = this.database()
    const now = Math.floor(Date.now() / 1000)
    db.transaction(() => {
      db.prepare('DELETE FROM community_groups WHERE jid = ?').run(jid)
      db.prepare(`
        INSERT INTO community_blacklist (jid, reason, banned_at, banned_by)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(jid) DO UPDATE SET reason = excluded.reason, banned_at = excluded.banned_at
      `).run(jid, reason, now, bannedBy)
    })()
    this.officialGroupsSet.delete(jid)
    this.silencedGroupsSet.delete(jid)
  }

  public listOfficialGroups(): OfficialGroupRecord[] {
    const db = this.database()
    const rows = db.prepare(`
      SELECT jid, name, group_kind, is_ooc_hub, remote_silenced, sniff_once, member_count, added_at, added_by
      FROM community_groups ORDER BY group_kind ASC, name ASC
    `).all() as Array<{
      jid: string
      name: string
      group_kind: string | null
      is_ooc_hub: number
      remote_silenced: number
      sniff_once: number
      member_count: number
      added_at: number
      added_by: string
    }>
    return rows.map((r) => ({
      jid: r.jid,
      name: r.name,
      groupKind: (r.group_kind as GroupKind) || 'general',
      isOocHub: r.is_ooc_hub === 1,
      remoteSilenced: r.remote_silenced === 1,
      sniffOnce: r.sniff_once === 1,
      memberCount: r.member_count,
      addedAt: r.added_at,
      addedBy: r.added_by,
    }))
  }

  public getOocGroupJid(): string {
    return this.oocGroupJid
  }

  public async syncGroupMembers(whatsapp: WhatsAppPort): Promise<number> {
    const oocMembers = new Set<string>()
    const allCommunityMembers = new Set<string>()
    let oocSynced = false

    const groupsToScan = new Set(this.officialGroupsSet)
    if (this.oocGroupJid) groupsToScan.add(this.oocGroupJid)

    for (const groupJid of groupsToScan) {
      try {
        const metadata = await whatsapp.getGroupMetadata(groupJid)
        if (metadata && metadata.participants) {
          const isHub = Boolean(this.oocGroupJid && groupJid === this.oocGroupJid)
          if (isHub) oocSynced = true
          for (const p of metadata.participants) {
            if (p.jid) {
              const bare = p.jid.split(':')[0]
              allCommunityMembers.add(p.jid)
              allCommunityMembers.add(bare)
              if (isHub) {
                oocMembers.add(p.jid)
                oocMembers.add(bare)
              }
            }
          }
          if (this.officialGroupsSet.has(groupJid)) {
            this.database().prepare(
              'UPDATE community_groups SET name = ?, member_count = ?, updated_at = unixepoch() WHERE jid = ?',
            ).run(metadata.subject, metadata.participants.length, groupJid)
          }
        }
      } catch (err) {
        this.logger.debug({ groupJid, err }, 'unable to sync group metadata for official group')
      }
    }

    const authoritativeMembers = oocSynced ? oocMembers : allCommunityMembers
    this.officialMembersSet.clear()
    for (const m of authoritativeMembers) {
      this.officialMembersSet.add(m)
    }
    return this.officialMembersSet.size
  }

  public async resolveLiveOocLink(whatsapp?: WhatsAppPort): Promise<string> {
    const wa = whatsapp ?? this.options.whatsapp
    if (this.options.redis) {
      try {
        const cached = await this.options.redis.cacheGet<string>('gate', 'ooc_link')
        if (cached) return cached
      } catch {}
    }

    if (this.oocGroupJid && isGroupJid(this.oocGroupJid)) {
      try {
        const liveLink = await wa?.getGroupInviteLink(this.oocGroupJid)
        if (liveLink && liveLink.startsWith('http')) {
          if (this.options.redis) {
            try {
              await this.options.redis.cacheSet<string>('gate', 'ooc_link', liveLink, 1800)
            } catch {}
          }
          return liveLink
        }
      } catch {}
    }

    return this.oocStaticLink
  }

  public async evaluateMessage(message: CoreMessage, whatsapp?: WhatsAppPort): Promise<MessageGateResult> {
    const wa = whatsapp ?? this.options.whatsapp
    const sender = message.senderJid ?? ''
    const remote = message.remoteJid
    const isGroup = isGroupJid(remote)

    // 0. Owner always allowed
    if (this.isOwner(sender)) {
      return { allowed: true }
    }

    // 1. Shadowban filter
    if (this.isShadowbanned(sender)) {
      return { allowed: false, reason: 'shadowbanned' }
    }

    // 2. Permissive mode
    if (this.gateMode === 'permissive') {
      if (isGroup && this.isGroupSilenced(remote)) {
        return { allowed: false, reason: 'remote_silenced' }
      }
      return { allowed: true }
    }

    // 3. Group messages (@g.us)
    if (isGroup) {
      if (!this.isGroupOfficial(remote)) {
        // Unofficial group -> Silent drop (Deaf Brick)
        return { allowed: false, reason: 'unauthorized_group' }
      }
      if (this.isGroupSilenced(remote)) {
        return { allowed: false, reason: 'remote_silenced' }
      }
      return { allowed: true }
    }

    // 4. DM messages (@s.whatsapp.net / @lid)
    if (this.isOfficialMember(sender)) {
      return { allowed: true }
    }

    // Sender is not in official member set
    const text = (message.text ?? message.buttonId)?.trim() ?? ''
    const commandName = this.extractCommandName(text)

    // Regular DM chatter from non-member without command -> silent drop
    if (!commandName) {
      return { allowed: false, reason: 'dm_chatter_non_member' }
    }

    // Exemption: !menfess allowed without membership
    if (EXEMPT_DM_COMMANDS.has(commandName)) {
      return { allowed: true }
    }

    // Strict member commands (!suggest / !report) rejected immediately
    if (STRICT_MEMBER_DM_COMMANDS.has(commandName)) {
      await this.sendOocFunnel(wa, remote)
      return { allowed: false, reason: 'member_only_cmd' }
    }

    // 5. Evaluate 12-Hour Guest Trial in SQLite
    const now = Math.floor(Date.now() / 1000)
    const db = this.database()
    const trial = db.prepare(`
      SELECT canonical_id, phone_jid, lid_jid, started_at, expires_at, command_count
      FROM trial_guests
      WHERE canonical_id = ? OR phone_jid = ? OR lid_jid = ?
      LIMIT 1
    `).get(sender, sender, sender) as GuestTrialRecord | undefined

    if (!trial) {
      // First command -> activate 12-hour trial
      const expiresAt = now + this.trialDurationSec
      db.prepare(`
        INSERT INTO trial_guests (canonical_id, phone_jid, started_at, expires_at, command_count, last_command, last_seen_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
      `).run(sender, sender, now, expiresAt, commandName, now)
      return { allowed: true }
    }

    if (now < trial.expiresAt) {
      // Active trial
      db.prepare(`
        UPDATE trial_guests
        SET command_count = command_count + 1, last_command = ?, last_seen_at = ?
        WHERE canonical_id = ?
      `).run(commandName, now, trial.canonicalId)
      return { allowed: true }
    }

    // Trial expired -> reject with OOC funnel message
    await this.sendOocFunnel(wa, remote)
    return { allowed: false, reason: 'trial_expired' }
  }

  private async sendOocFunnel(whatsapp: WhatsAppPort | undefined, targetJid: string): Promise<void> {
    const wa = whatsapp ?? this.options.whatsapp
    if (!wa) return
    if (this.options.redis) {
      try {
        const acquired = await this.options.redis.rememberOnce('gate', `reject_cd:${targetJid}`, 60)
        if (acquired === false) return // In 60s cooldown, silent drop
      } catch {}
    }

    const oocLink = await this.resolveLiveOocLink(whatsapp)
    const funnelText = [
      'Akses fitur privat bot ini khusus untuk anggota resmi Komunitas Allyssea. ✨',
      'Yuk bergabung di grup OOC resmi kami untuk membuka akses penuh tanpa batas:',
      oocLink,
    ].join('\n\n')

    try {
      await wa.sendText(targetJid, funnelText)
    } catch (err) {
      this.logger.debug({ targetJid, err }, 'failed sending OOC funnel message')
    }
  }

  private extractCommandName(text: string): string | undefined {
    if (!text.startsWith('!') && !text.startsWith('.')) return undefined
    const parts = text.slice(1).trim().split(/\s+/)
    const cmd = parts[0]?.toLowerCase()
    return cmd && /^[a-z0-9_-]+$/.test(cmd) ? cmd : undefined
  }
}
