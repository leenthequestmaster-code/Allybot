import type { Logger } from 'pino';
import type { Service, ServiceContext } from '../framework/contracts.js';
import { initSqliteDatabase, type DatabaseInstance } from '../storage-helpers.js';
import { bareJid, isSameJid } from '../permissions.js';

export type RoleRealm = 'ooc' | 'ic';
export type ContextRealm = 'ooc' | 'ic' | 'unmanaged';
export type RoleKey = 'owner' | 'moderator' | 'administrator' | 'allystarian' | 'citizens';
export type RoleScope = 'global' | 'group';
export type RoleSource = 'config' | 'wa_admin' | 'implicit' | 'grant';
export type GroupKind =
  | 'announcement'
  | 'ooc'
  | 'bot_room'
  | 'guide'
  | 'database_update'
  | 'rp'
  | 'general';

export interface CustomRoleDefinition {
  readonly roleKey: string;
  readonly displayName: string;
  readonly description: string | null;
  readonly color: string | null;
  readonly emoji: string | null;
  readonly realm: RoleRealm;
  readonly scope: 'global';
  readonly source: 'grant';
  readonly oocRank: number;
  readonly grantable: true;
  readonly manageMinOocRank: 80;
  readonly allowsCharacter: false;
  readonly isMentionable: boolean;
  readonly mentionMinOocRank: number;
  readonly mentionCooldownSec: number;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly deletedAt: number | null;
  readonly isCustom: true;
}

export type AnyRoleDefinition = RoleDefinition | CustomRoleDefinition;

export interface CreateCustomRoleInput {
  readonly name: string;
  readonly emoji?: string | null;
  readonly color?: string | null;
  readonly description?: string | null;
  readonly mentionable?: boolean;
  readonly realm?: RoleRealm;
  readonly rank?: number;
}

export const RESERVED_ROLE_KEYS: ReadonlySet<string> = new Set([
  'owner', 'mod', 'moderator', 'admin', 'administrator', 'allystarian',
  'citizens', 'citizen', 'donatur', 'donator', 'everyone', 'all', 'here',
  'tag', 'tagall', 'hidetag', 'createrole', 'deleterole', 'role', 'roles',
  'peran', 'tagoptout',
]);

export function slugifyRoleName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32)
    .replace(/-$/g, '');
}

export interface RoleDefinition {
  readonly roleKey: RoleKey;
  readonly realm: RoleRealm;
  readonly scope: RoleScope;
  readonly source: RoleSource;
  readonly oocRank: number | null;
  readonly grantable: boolean;
  readonly manageMinOocRank: number;
  readonly allowsCharacter: boolean;
  readonly isMentionable: boolean;
  readonly mentionMinOocRank: number;
  readonly mentionCooldownSec: number;
}

/**
 * Konstanta role inti (fase 1-2).
 * Di-upsert ke `role_definitions` setiap boot tanpa menimpa kolom mention.
 */
export const CORE_ROLES: Readonly<Record<RoleKey, RoleDefinition>> = {
  owner: {
    roleKey: 'owner',
    realm: 'ooc',
    scope: 'global',
    source: 'config',
    oocRank: 100,
    grantable: false,
    manageMinOocRank: 100,
    allowsCharacter: false,
    isMentionable: false,
    mentionMinOocRank: 60,
    mentionCooldownSec: 600,
  },
  moderator: {
    roleKey: 'moderator',
    realm: 'ooc',
    scope: 'global',
    source: 'grant',
    oocRank: 80,
    grantable: true,
    manageMinOocRank: 100,
    allowsCharacter: false,
    isMentionable: false,
    mentionMinOocRank: 60,
    mentionCooldownSec: 600,
  },
  administrator: {
    roleKey: 'administrator',
    realm: 'ooc',
    scope: 'group',
    source: 'wa_admin',
    oocRank: 60,
    grantable: false,
    manageMinOocRank: 100,
    allowsCharacter: false,
    isMentionable: false,
    mentionMinOocRank: 60,
    mentionCooldownSec: 600,
  },
  allystarian: {
    roleKey: 'allystarian',
    realm: 'ooc',
    scope: 'global',
    source: 'implicit',
    oocRank: 20,
    grantable: false,
    manageMinOocRank: 100,
    allowsCharacter: false,
    isMentionable: false,
    mentionMinOocRank: 60,
    mentionCooldownSec: 600,
  },
  citizens: {
    roleKey: 'citizens',
    realm: 'ic',
    scope: 'global',
    source: 'grant',
    oocRank: null,
    grantable: true,
    manageMinOocRank: 80,
    allowsCharacter: true,
    isMentionable: false,
    mentionMinOocRank: 60,
    mentionCooldownSec: 600,
  },
} as const;

/**
 * Tabel pemetaan `group_kind` -> realm terkelola (pusat kebenaran `realmResolver`).
 */
const GROUP_KIND_REALM_MAP: Readonly<Record<GroupKind, RoleRealm>> = {
  rp: 'ic',
  ooc: 'ooc',
  general: 'ooc',
  bot_room: 'ooc',
  guide: 'ooc',
  announcement: 'ooc',
  database_update: 'ooc',
};

function isKnownGroupKind(value: string): value is GroupKind {
  return Object.prototype.hasOwnProperty.call(GROUP_KIND_REALM_MAP, value);
}

/**
 * Memetakan `group_kind` dan flag grup ke realm konteks (`ooc` | `ic` | `unmanaged`).
 */
export function realmForGroupKind(
  kind: string | null | undefined,
  isGroup: boolean,
): ContextRealm {
  if (!isGroup) {
    return 'ooc';
  }
  if (!kind) {
    return 'unmanaged';
  }
  const normalized = kind.trim().toLowerCase();
  if (!isKnownGroupKind(normalized)) {
    return 'unmanaged';
  }
  return GROUP_KIND_REALM_MAP[normalized];
}

export interface RoleServiceOptions {
  botOwnerJid?: string;
  additionalOwnerJids?: string[];
  now?: () => number;
}

export interface ResolvedIdentity {
  canonicalId: string | null;
  verified: boolean;
  isOwner: boolean;
  aliases: string[];
}

export interface DonorStatus {
  active: boolean;
  expiresAt: number | null;
}

export interface SubjectContextInput {
  groupJid?: string | null;
  groupKind?: string | null;
  isWaGroupAdmin?: boolean;
}

export interface ResolvedOocRole {
  key: RoleKey;
  source: RoleSource;
  scopeGroupId: string;
}

export interface ResolvedIcRole {
  key: RoleKey;
  characterId: string | null;
  expiresAt: number | null;
}

export interface ResolvedCapability {
  key: 'donator';
  expiresAt: number | null;
}

export interface ResolvedCustomRole {
  key: string;
  displayName: string;
  emoji: string | null;
  color: string | null;
  realm: RoleRealm;
}

export interface ResolvedSubject {
  canonicalId: string | null;
  verified: boolean;
  isOwner: boolean;
  oocRank: number;
  oocRoles: ResolvedOocRole[];
  icRoles: ResolvedIcRole[];
  customRoles: ResolvedCustomRole[];
  capabilities: ResolvedCapability[];
  realm: ContextRealm;
  groupKind: string | null;
}

export interface RoleMutationContext extends SubjectContextInput {
  expiresAt?: number | null;
  reason?: string | null;
}

export interface RoleMutationResult {
  ok: boolean;
  code: string;
  message: string;
  roleKey?: string;
}

export type RoleAuditAction = 'grant' | 'revoke' | 'expire_cleanup' | 'denied' | 'create' | 'delete' | 'tag';

export interface RoleAuditEntry {
  id: number;
  ts: number;
  actorId: string;
  targetId: string | null;
  action: RoleAuditAction;
  roleKey: string;
  scopeGroupId: string;
  characterId: string | null;
  contextGroupId: string | null;
  reason: string | null;
}

export interface RecordShadowStatInput {
  day?: string;
  command: string;
  legacyRule: string;
  legacyAllow: boolean | number;
  shadowAllow: boolean | number;
  reason: string;
  sampleActor?: string | null;
  sampleGroup?: string | null;
  ts?: number;
}

export interface ShadowStatEntry {
  day: string;
  command: string;
  legacyRule: string;
  legacyAllow: number;
  shadowAllow: number;
  reason: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  sampleActor: string | null;
  sampleGroup: string | null;
}

export interface ShadowEvaluationResult {
  allow: boolean;
  reason: string;
}

interface IdentityMapRow {
  lid_jid: string;
  phone_jid: string | null;
}

interface CommunityGroupKindRow {
  group_kind: string | null;
}

interface UserDonationRow {
  tier: string | null;
  created_at: number | null;
}

interface RoleGrantRow {
  id: number;
  user_id: string;
  role_key: string;
  scope_group_id: string;
  character_id: string | null;
  granted_by: string;
  granted_at: number;
  expires_at: number | null;
}

interface RoleAuditRow {
  id: number;
  ts: number;
  actor_id: string;
  target_id: string | null;
  action: RoleAuditAction;
  role_key: string;
  scope_group_id: string;
  character_id: string | null;
  context_group_id: string | null;
  reason: string | null;
}

interface ShadowStatRow {
  day: string;
  command: string;
  legacy_rule: string;
  legacy_allow: number;
  shadow_allow: number;
  reason: string;
  count: number;
  first_seen: number;
  last_seen: number;
  sample_actor: string | null;
  sample_group: string | null;
}

/** Nama peran yang ditampilkan ke pengguna (bukan slug/role_key mentah). */
export const CORE_ROLE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  owner: 'Owner',
  moderator: 'Moderator',
  administrator: 'Administrator',
  allystarian: 'Allystarian',
  citizens: 'Citizens',
  donatur: 'Donatur',
};

export function roleDisplayName(def: AnyRoleDefinition): string {
  if ('displayName' in def && def.displayName) return def.displayName;
  return CORE_ROLE_DISPLAY_NAMES[def.roleKey] ?? def.roleKey;
}

function mentionToken(id: string): string {
  const digits = id.split('@')[0]?.split(':')[0]?.replace(/[^0-9]/g, '') ?? '';
  return digits ? `@${digits}` : 'pengguna tersebut';
}

const NON_GRANTABLE_MESSAGES: Readonly<Record<string, string>> = {
  owner: 'Peran Owner tidak dapat diubah melalui perintah.',
  administrator: 'Peran Administrator mengikuti admin WhatsApp di grup; jadikan admin WA di grup.',
  allystarian: 'Peran Allystarian diberikan secara otomatis dan tidak dapat diubah manual.',
  donatur: 'Status Donatur dikelola lewat donasi.',
};

const INACTIVE_DONATION_TIERS = new Set(['', 'none', 'free', 'inactive', 'expired']);

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS identity_map (
  lid_jid TEXT PRIMARY KEY,
  phone_jid TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS role_definitions (
  role_key TEXT PRIMARY KEY,
  realm TEXT NOT NULL CHECK (realm IN ('ooc','ic')),
  scope TEXT NOT NULL CHECK (scope IN ('global','group')),
  source TEXT NOT NULL CHECK (source IN ('config','wa_admin','implicit','grant')),
  ooc_rank INTEGER NULL,
  grantable INTEGER NOT NULL DEFAULT 0 CHECK (grantable IN (0,1)),
  manage_min_ooc_rank INTEGER NOT NULL DEFAULT 100,
  allows_character INTEGER NOT NULL DEFAULT 0 CHECK (allows_character IN (0,1)),
  is_mentionable INTEGER NOT NULL DEFAULT 0 CHECK (is_mentionable IN (0,1)),
  mention_min_ooc_rank INTEGER NOT NULL DEFAULT 60,
  mention_cooldown_sec INTEGER NOT NULL DEFAULT 600,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS role_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  role_key TEXT NOT NULL REFERENCES role_definitions(role_key),
  scope_group_id TEXT NOT NULL DEFAULT '',
  character_id TEXT NULL CHECK (character_id IS NULL OR character_id <> ''),
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NULL CHECK (expires_at IS NULL OR expires_at > granted_at),
  revoked_at INTEGER NULL,
  revoked_by TEXT NULL,
  revoke_reason TEXT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_role_grants_active
  ON role_grants(user_id, role_key, scope_group_id, COALESCE(character_id,''))
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_role_grants_user
  ON role_grants(user_id, expires_at) WHERE revoked_at IS NULL;

CREATE TRIGGER IF NOT EXISTS trg_role_grants_grantable
BEFORE INSERT ON role_grants
WHEN (SELECT grantable FROM role_definitions WHERE role_key = NEW.role_key) IS NOT 1
BEGIN SELECT RAISE(ABORT, 'role not grantable'); END;

CREATE TABLE IF NOT EXISTS role_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  target_id TEXT NULL,
  action TEXT NOT NULL CHECK (action IN ('grant','revoke','expire_cleanup','denied')),
  role_key TEXT NOT NULL,
  scope_group_id TEXT NOT NULL DEFAULT '',
  character_id TEXT NULL,
  context_group_id TEXT NULL,
  reason TEXT NULL
);

CREATE TABLE IF NOT EXISTS permission_shadow_stats (
  day TEXT NOT NULL,
  command TEXT NOT NULL,
  legacy_rule TEXT NOT NULL,
  legacy_allow INTEGER NOT NULL,
  shadow_allow INTEGER NOT NULL,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  sample_actor TEXT NULL,
  sample_group TEXT NULL,
  PRIMARY KEY (day, command, legacy_rule, legacy_allow, shadow_allow, reason)
);
`;

function normalizeJid(jid: string | null | undefined): string {
  if (!jid) {
    return '';
  }
  const trimmed = jid.trim();
  if (!trimmed) {
    return '';
  }
  return bareJid(trimmed);
}

function isCoreRoleKey(value: string): value is RoleKey {
  return Object.prototype.hasOwnProperty.call(CORE_ROLES, value);
}

function toSqlFlag(value: boolean | number): number {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  return value;
}

function utcDayFromEpochMs(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Service manajemen role OOC/IC, resolusi identitas/subjek, audit, dan shadow permission.
 */
export class RoleService implements Service {
  readonly name = 'roles';

  private readonly databasePath: string;
  private readonly logger: Logger;
  private readonly ownerJids: string[];
  private readonly now: () => number;
  private db: DatabaseInstance | null = null;
  private customRoleCache: Map<string, CustomRoleDefinition> | null = null;

  constructor(databasePath: string, logger: Logger, options: RoleServiceOptions = {}) {
    this.databasePath = databasePath;
    this.logger = logger;
    this.now = options.now ?? (() => Date.now());

    const rawOwners = [
      options.botOwnerJid,
      ...(options.additionalOwnerJids ?? []),
    ];
    const dedupOwners = new Set<string>();
    for (const candidate of rawOwners) {
      const normalized = normalizeJid(candidate);
      if (normalized) {
        dedupOwners.add(normalized);
      }
    }
    this.ownerJids = Array.from(dedupOwners);
  }

  /**
   * Menginisialisasi koneksi SQLite, menjalankan skema idempoten, dan seed `CORE_ROLES`.
   */
  initialize(_ctx?: ServiceContext): void {
    if (this.db) {
      return;
    }

    const db = initSqliteDatabase(this.databasePath, { foreignKeys: true });
    db.exec(SCHEMA_SQL);
    this.migrateCustomRoles(db);
    this.seedCoreRoles(db);
    this.db = db;
  }

  /**
   * Menutup koneksi database secara aman.
   */
  shutdown(_ctx?: ServiceContext): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private requireDb(): DatabaseInstance {
    if (!this.db) {
      this.initialize();
    }
    return this.db!;
  }

  /** Migrasi guarded aditif untuk role kustom; tidak rebuild tabel lama. */
  private migrateCustomRoles(db: DatabaseInstance): void {
    const cols = db.prepare('PRAGMA table_info(role_definitions)').all() as Array<{ name: string }>;
    const have = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ['display_name', 'TEXT'],
      ['description', 'TEXT'],
      ['color', 'TEXT'],
      ['emoji', 'TEXT'],
      ['is_custom', 'INTEGER NOT NULL DEFAULT 0'],
      ['created_by', 'TEXT'],
      ['deleted_at', 'INTEGER'],
    ];
    for (const [name, type] of additions) {
      if (!have.has(name)) db.exec(`ALTER TABLE role_definitions ADD COLUMN ${name} ${type}`);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS role_admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        target_id TEXT NULL,
        action TEXT NOT NULL,
        role_key TEXT NOT NULL,
        scope_group_id TEXT NOT NULL DEFAULT '',
        character_id TEXT NULL,
        context_group_id TEXT NULL,
        reason TEXT NULL
      );
      CREATE TABLE IF NOT EXISTS role_mention_optout (
        user_id TEXT PRIMARY KEY,
        opted_out INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private seedCoreRoles(db: DatabaseInstance): void {
    const now = this.now();
    const upsertStmt = db.prepare(`
      INSERT INTO role_definitions (
        role_key, realm, scope, source, ooc_rank, grantable,
        manage_min_ooc_rank, allows_character, is_mentionable,
        mention_min_ooc_rank, mention_cooldown_sec, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(role_key) DO UPDATE SET
        realm = excluded.realm,
        scope = excluded.scope,
        source = excluded.source,
        ooc_rank = excluded.ooc_rank,
        grantable = excluded.grantable,
        manage_min_ooc_rank = excluded.manage_min_ooc_rank,
        allows_character = excluded.allows_character
    `);

    // Kolom mention tidak dimasukkan ke DO UPDATE agar setelan owner tetap terjaga.
    const tx = db.transaction(() => {
      for (const def of Object.values(CORE_ROLES)) {
        upsertStmt.run(
          def.roleKey,
          def.realm,
          def.scope,
          def.source,
          def.oocRank,
          def.grantable ? 1 : 0,
          def.manageMinOocRank,
          def.allowsCharacter ? 1 : 0,
          def.isMentionable ? 1 : 0,
          def.mentionMinOocRank,
          def.mentionCooldownSec,
          now,
        );
      }
    });
    tx();
  }

  private matchesConfiguredOwner(candidates: readonly string[]): boolean {
    if (this.ownerJids.length === 0 || candidates.length === 0) {
      return false;
    }
    for (const candidate of candidates) {
      for (const ownerJid of this.ownerJids) {
        if (isSameJid(candidate, ownerJid)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Memeriksa apakah JID (atau identitas kanonik/alias-nya) adalah Owner dari config.
   */
  isOwner(jid: string): boolean {
    return this.resolveIdentity(jid).isOwner;
  }

  /**
   * Me-resolve JID (LID atau PN) secara read-only terhadap `identity_map` dan daftar owner.
   */
  resolveIdentity(jid: string): ResolvedIdentity {
    const normalized = normalizeJid(jid);
    if (!normalized || normalized.endsWith('@g.us')) {
      return {
        canonicalId: null,
        verified: false,
        isOwner: false,
        aliases: [],
      };
    }

    const db = this.requireDb();
    const aliases = new Set<string>([normalized]);
    let canonicalId: string | null = null;
    let verified = false;

    if (normalized.endsWith('@lid')) {
      try {
        const row = db
          .prepare('SELECT lid_jid, phone_jid FROM identity_map WHERE lid_jid = ?')
          .get(normalized) as IdentityMapRow | undefined;

        const mappedPhone = normalizeJid(row?.phone_jid);
        if (mappedPhone && !mappedPhone.endsWith('@lid') && !mappedPhone.endsWith('@g.us')) {
          canonicalId = mappedPhone;
          verified = true;
          aliases.add(mappedPhone);
        }
      } catch (err) {
        this.logger.warn({ err, jid: normalized }, 'Gagal membaca identity_map untuk LID');
      }
    } else if (normalized.includes('@')) {
      canonicalId = normalized;
      verified = true;

      try {
        const rows = db
          .prepare('SELECT lid_jid, phone_jid FROM identity_map WHERE phone_jid = ?')
          .all(normalized) as IdentityMapRow[];
        for (const row of rows) {
          const lidAlias = normalizeJid(row.lid_jid);
          if (lidAlias) {
            aliases.add(lidAlias);
          }
        }
      } catch (err) {
        this.logger.warn({ err, jid: normalized }, 'Gagal membaca alias LID dari identity_map');
      }
    }

    const aliasList = Array.from(aliases);
    const ownerFlag = this.matchesConfiguredOwner(aliasList);

    return {
      canonicalId,
      verified,
      isOwner: ownerFlag,
      aliases: aliasList,
    };
  }

  /**
   * Membaca status capability `donatur` secara fail-soft dan read-only dari `user_donations`.
   */
  getDonorStatus(jid: string): DonorStatus {
    const identity = this.resolveIdentity(jid);
    const keys = new Set<string>();
    if (identity.canonicalId) {
      keys.add(identity.canonicalId);
    }
    for (const alias of identity.aliases) {
      keys.add(alias);
    }
    const normalized = normalizeJid(jid);
    if (normalized) {
      keys.add(normalized);
    }

    if (keys.size === 0) {
      return { active: false, expiresAt: null };
    }

    const db = this.requireDb();
    try {
      const stmt = db.prepare('SELECT tier, created_at FROM user_donations WHERE user_jid = ?');
      for (const userKey of keys) {
        const row = stmt.get(userKey) as UserDonationRow | undefined;
        if (!row || row.tier == null) {
          continue;
        }
        const normalizedTier = row.tier.trim().toLowerCase();
        if (!INACTIVE_DONATION_TIERS.has(normalizedTier)) {
          return { active: true, expiresAt: null };
        }
      }
    } catch {
      // Fail-soft bila tabel user_donations belum ada (mis. di DB tes terisolasi).
      return { active: false, expiresAt: null };
    }

    return { active: false, expiresAt: null };
  }

  private lookupCommunityGroupKind(groupJid: string): string | null {
    const db = this.requireDb();
    try {
      const row = db
        .prepare('SELECT group_kind FROM community_groups WHERE jid = ?')
        .get(groupJid) as CommunityGroupKindRow | undefined;
      return row?.group_kind ?? null;
    } catch {
      // Fail-soft: community_groups milik gatekeeper mungkin belum ada di DB tes.
      return null;
    }
  }

  /**
   * Menghitung seluruh role efektif, rank OOC, realm konteks, dan capability subjek.
   */
  resolveSubject(jid: string, ctx: SubjectContextInput = {}): ResolvedSubject {
    const identity = this.resolveIdentity(jid);
    const now = this.now();

    const groupJid = normalizeJid(ctx.groupJid);
    const isGroup = groupJid.length > 0;

    let groupKind: string | null = null;
    if (isGroup) {
      groupKind =
        ctx.groupKind !== undefined
          ? (ctx.groupKind ?? null)
          : this.lookupCommunityGroupKind(groupJid);
    }

    const realm = realmForGroupKind(groupKind, isGroup);
    if (isGroup && groupKind && !isKnownGroupKind(groupKind.trim().toLowerCase())) {
      this.logger.warn(
        { groupJid, groupKind },
        'Nilai group_kind tidak dikenal; konteks diperlakukan sebagai unmanaged',
      );
    }

    const oocRoles: ResolvedOocRole[] = [];
    const icRoles: ResolvedIcRole[] = [];
    const customRoles: ResolvedCustomRole[] = [];

    if (identity.isOwner) {
      oocRoles.push({ key: 'owner', source: 'config', scopeGroupId: '' });
    }

    if (identity.verified && identity.canonicalId) {
      const db = this.requireDb();
      const grants = db
        .prepare(
          `SELECT id, user_id, role_key, scope_group_id, character_id, granted_by, granted_at, expires_at
           FROM role_grants
           WHERE user_id = ?
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)
             AND (scope_group_id = '' OR scope_group_id = ?)`,
        )
        .all(identity.canonicalId, now, groupJid) as RoleGrantRow[];

      for (const grant of grants) {
        if (!isCoreRoleKey(grant.role_key)) {
          // Role kustom: label/mention saja, TIDAK menyumbang oocRank
          // (anti-eskalasi: rank kustom dibatasi <60 dan tak pernah staff).
          const custom = this.getCustomRole(grant.role_key);
          if (custom && !customRoles.some((r) => r.key === custom.roleKey)) {
            customRoles.push({
              key: custom.roleKey,
              displayName: custom.displayName,
              emoji: custom.emoji,
              color: custom.color,
              realm: custom.realm,
            });
          }
          continue;
        }
        const def = CORE_ROLES[grant.role_key];
        if (def.realm === 'ooc') {
          oocRoles.push({
            key: grant.role_key,
            source: 'grant',
            scopeGroupId: grant.scope_group_id,
          });
        } else {
          icRoles.push({
            key: grant.role_key,
            characterId: grant.character_id,
            expiresAt: grant.expires_at,
          });
        }
      }
    }

    // Administrator virtual dari status admin WA hanya berlaku di grup terkelola.
    if (isGroup && realm !== 'unmanaged' && ctx.isWaGroupAdmin === true) {
      oocRoles.push({
        key: 'administrator',
        source: 'wa_admin',
        scopeGroupId: groupJid,
      });
    }

    // Allystarian implisit: siapa saja di grup terkelola, atau di DM bila identitas terverifikasi.
    const eligibleAllystarian = isGroup
      ? realm !== 'unmanaged'
      : identity.verified;
    if (eligibleAllystarian) {
      oocRoles.push({
        key: 'allystarian',
        source: 'implicit',
        scopeGroupId: '',
      });
    }

    let oocRank = 0;
    for (const role of oocRoles) {
      const rank = CORE_ROLES[role.key].oocRank ?? 0;
      if (rank > oocRank) {
        oocRank = rank;
      }
    }

    const capabilities: ResolvedCapability[] = [];
    const donor = this.getDonorStatus(jid);
    if (donor.active) {
      capabilities.push({ key: 'donator', expiresAt: donor.expiresAt });
    }

    return {
      canonicalId: identity.canonicalId,
      verified: identity.verified,
      isOwner: identity.isOwner,
      oocRank,
      oocRoles,
      icRoles,
      customRoles,
      capabilities,
      realm,
      groupKind,
    };
  }

  private writeAuditLog(
    db: DatabaseInstance,
    entry: {
      ts: number;
      actorId: string;
      targetId: string | null;
      action: RoleAuditAction;
      roleKey: string;
      scopeGroupId: string;
      characterId: string | null;
      contextGroupId: string | null;
      reason: string | null;
    },
  ): void {
    db.prepare(
      `INSERT INTO role_audit_log (
        ts, actor_id, target_id, action, role_key,
        scope_group_id, character_id, context_group_id, reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.ts,
      entry.actorId,
      entry.targetId,
      entry.action,
      entry.roleKey,
      entry.scopeGroupId,
      entry.characterId,
      entry.contextGroupId,
      entry.reason,
    );
  }

  private cleanupExpiredInDb(
    db: DatabaseInstance,
    now: number,
    filter?: { userId: string; roleKey: string; scopeGroupId: string },
  ): number {
    const expiredRows = filter
      ? (db
          .prepare(
            `SELECT id, user_id, role_key, scope_group_id, character_id, granted_by, granted_at, expires_at
             FROM role_grants
             WHERE user_id = ?
               AND role_key = ?
               AND scope_group_id = ?
               AND revoked_at IS NULL
               AND expires_at IS NOT NULL
               AND expires_at <= ?`,
          )
          .all(filter.userId, filter.roleKey, filter.scopeGroupId, now) as RoleGrantRow[])
      : (db
          .prepare(
            `SELECT id, user_id, role_key, scope_group_id, character_id, granted_by, granted_at, expires_at
             FROM role_grants
             WHERE revoked_at IS NULL
               AND expires_at IS NOT NULL
               AND expires_at <= ?`,
          )
          .all(now) as RoleGrantRow[]);

    if (expiredRows.length === 0) {
      return 0;
    }

    const revokeStmt = db.prepare(
      `UPDATE role_grants
       SET revoked_at = ?, revoked_by = 'system:expired', revoke_reason = 'expired'
       WHERE id = ? AND revoked_at IS NULL`,
    );

    for (const row of expiredRows) {
      const res = revokeStmt.run(now, row.id);
      if (res.changes > 0) {
        this.writeAuditLog(db, {
          ts: now,
          actorId: 'system:expired',
          targetId: row.user_id,
          action: 'expire_cleanup',
          roleKey: row.role_key,
          scopeGroupId: row.scope_group_id,
          characterId: row.character_id,
          contextGroupId: null,
          reason: 'expired',
        });
      }
    }

    return expiredRows.length;
  }

  /**
   * Membersihkan seluruh grant aktif yang telah melewati `expires_at` dan mencatat audit `expire_cleanup`.
   */
  cleanupExpired(): number {
    const db = this.requireDb();
    const now = this.now();
    const tx = db.transaction(() => this.cleanupExpiredInDb(db, now));
    return tx();
  }

  private validateMutationGate(
    db: DatabaseInstance,
    actorJid: string,
    targetJid: string,
    roleKey: string,
    ctx: RoleMutationContext,
    now: number,
  ):
    | {
        ok: true;
        roleDef: AnyRoleDefinition;
        actorId: string;
        targetId: string;
        contextGroupId: string | null;
      }
    | { ok: false; result: RoleMutationResult } {
    const actor = this.resolveSubject(actorJid, ctx);
    const target = this.resolveIdentity(targetJid);
    const actorId = actor.canonicalId ?? (normalizeJid(actorJid) || actorJid);
    const targetAuditId = target.canonicalId ?? (normalizeJid(targetJid) || null);
    const contextGroupId = normalizeJid(ctx.groupJid) || null;

    const deny = (code: string, message: string, auditReason: string): { ok: false; result: RoleMutationResult } => {
      this.writeAuditLog(db, {
        ts: now,
        actorId,
        targetId: targetAuditId,
        action: 'denied',
        roleKey,
        scopeGroupId: '',
        characterId: null,
        contextGroupId,
        reason: auditReason,
      });
      return { ok: false, result: { ok: false, code, message } };
    };

    // 1. Role harus grantable=1: core (moderator/citizens) atau kustom aktif.
    let roleDef: AnyRoleDefinition;
    if (isCoreRoleKey(roleKey)) {
      roleDef = CORE_ROLES[roleKey];
    } else {
      const custom = this.getCustomRole(roleKey);
      if (!custom) {
        const nonGrantableMsg = NON_GRANTABLE_MESSAGES[roleKey];
        if (nonGrantableMsg) {
          return deny('not_grantable', nonGrantableMsg, 'role_not_grantable');
        }
        return deny('unknown_role', 'Peran itu tidak dikenal.', 'unknown_role');
      }
      roleDef = custom;
    }
    if (!roleDef.grantable) {
      const message =
        NON_GRANTABLE_MESSAGES[roleDef.roleKey] ??
        `Peran ${roleDisplayName(roleDef)} tidak dapat diberikan atau dicabut secara langsung.`;
      return deny('not_grantable', message, 'role_not_grantable');
    }

    // 2. Rank OOC aktor >= manage_min_ooc_rank milik role.
    if (actor.oocRank < roleDef.manageMinOocRank) {
      return deny(
        'insufficient_rank',
        `Tingkat peran Anda (${actor.oocRank}) tidak mencukupi untuk mengelola peran ${roleDisplayName(roleDef)} (minimal ${roleDef.manageMinOocRank}).`,
        'insufficient_rank',
      );
    }

    // 2b. Anti-eskalasi role kustom: rank aktor harus > rank role.
    if ('isCustom' in roleDef && roleDef.isCustom && !actor.isOwner && actor.oocRank <= roleDef.oocRank) {
      return deny(
        'insufficient_rank',
        `Tingkat peran Anda (${actor.oocRank}) harus lebih tinggi dari tingkat peran ${roleDisplayName(roleDef)} (${roleDef.oocRank}).`,
        'anti_escalation',
      );
    }

    // 3. Aktor tidak boleh mengelola role dirinya sendiri.
    const isSelf =
      isSameJid(actorJid, targetJid) ||
      (actor.canonicalId !== null &&
        target.canonicalId !== null &&
        isSameJid(actor.canonicalId, target.canonicalId));
    if (isSelf) {
      return deny(
        'self_mutation',
        'Tidak diperbolehkan memberi atau mencabut peran pada diri sendiri.',
        'self_mutation_forbidden',
      );
    }

    // 4. Target harus verified; target Owner dilindungi dari mutasi OOC (IC boleh).
    if (!target.verified || !target.canonicalId) {
      return deny(
        'target_unverified',
        'Identitas pengguna tersebut belum terverifikasi.',
        'target_unverified',
      );
    }

    if (target.isOwner && roleDef.realm === 'ooc') {
      return deny(
        'target_owner_protected',
        'Peran OOC milik Owner tidak dapat diubah melalui pemberian peran.',
        'target_is_owner',
      );
    }

    return {
      ok: true,
      roleDef,
      actorId,
      targetId: target.canonicalId,
      contextGroupId,
    };
  }

  /**
   * Memberikan role DB (`moderator` atau `citizens`) sesuai matriks otorisasi §5.
   */
  grant(
    actorJid: string,
    targetJid: string,
    roleKey: RoleKey | string,
    ctx: RoleMutationContext = {},
  ): RoleMutationResult {
    const db = this.requireDb();
    const now = this.now();
    const normalizedRoleKey = roleKey.trim().toLowerCase();

    const tx = db.transaction((): RoleMutationResult => {
      const gate = this.validateMutationGate(
        db,
        actorJid,
        targetJid,
        normalizedRoleKey,
        ctx,
        now,
      );
      if (!gate.ok) {
        return gate.result;
      }

      // 5. Scope fase 1-2 selalu global ('') dan character_id selalu NULL.
      const scopeGroupId = '';
      const characterId: string | null = null;
      const expiresAt = ctx.expiresAt ?? null;

      if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) {
        this.writeAuditLog(db, {
          ts: now,
          actorId: gate.actorId,
          targetId: gate.targetId,
          action: 'denied',
          roleKey: gate.roleDef.roleKey,
          scopeGroupId,
          characterId,
          contextGroupId: gate.contextGroupId,
          reason: 'invalid_expiry',
        });
        return {
          ok: false,
          code: 'invalid_expiry',
          message: 'Waktu kedaluwarsa harus lebih besar dari waktu saat ini.',
        };
      }

      // Bersihkan grant yang sudah kedaluwarsa sebelum memeriksa/insert agar unique index aman.
      this.cleanupExpiredInDb(db, now, {
        userId: gate.targetId,
        roleKey: gate.roleDef.roleKey,
        scopeGroupId,
      });

      const existing = db
        .prepare(
          `SELECT id FROM role_grants
           WHERE user_id = ?
             AND role_key = ?
             AND scope_group_id = ?
             AND character_id IS NULL
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .get(gate.targetId, gate.roleDef.roleKey, scopeGroupId, now) as { id: number } | undefined;

      if (existing) {
        return {
          ok: true,
          code: 'already_granted',
          message: `${mentionToken(gate.targetId)} sudah memiliki peran ${roleDisplayName(gate.roleDef)}.`,
        };
      }

      db.prepare(
        `INSERT INTO role_grants (
          user_id, role_key, scope_group_id, character_id,
          granted_by, granted_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        gate.targetId,
        gate.roleDef.roleKey,
        scopeGroupId,
        characterId,
        gate.actorId,
        now,
        expiresAt,
      );

      this.writeAuditLog(db, {
        ts: now,
        actorId: gate.actorId,
        targetId: gate.targetId,
        action: 'grant',
        roleKey: gate.roleDef.roleKey,
        scopeGroupId,
        characterId,
        contextGroupId: gate.contextGroupId,
        reason: ctx.reason ?? null,
      });

      return {
        ok: true,
        code: 'granted',
        message: `Peran ${roleDisplayName(gate.roleDef)} berhasil diberikan kepada ${mentionToken(gate.targetId)}.`,
      };
    });

    return tx();
  }

  /**
   * Mencabut role DB (`moderator` atau `citizens`) secara soft-revoke sesuai matriks §5.
   */
  revoke(
    actorJid: string,
    targetJid: string,
    roleKey: RoleKey | string,
    ctx: RoleMutationContext = {},
    reason?: string,
  ): RoleMutationResult {
    const db = this.requireDb();
    const now = this.now();
    const normalizedRoleKey = roleKey.trim().toLowerCase();
    const effectiveReason = reason ?? ctx.reason ?? null;

    const tx = db.transaction((): RoleMutationResult => {
      const gate = this.validateMutationGate(
        db,
        actorJid,
        targetJid,
        normalizedRoleKey,
        ctx,
        now,
      );
      if (!gate.ok) {
        return gate.result;
      }

      const scopeGroupId = '';
      const characterId: string | null = null;

      this.cleanupExpiredInDb(db, now, {
        userId: gate.targetId,
        roleKey: gate.roleDef.roleKey,
        scopeGroupId,
      });

      const active = db
        .prepare(
          `SELECT id FROM role_grants
           WHERE user_id = ?
             AND role_key = ?
             AND scope_group_id = ?
             AND character_id IS NULL
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .get(gate.targetId, gate.roleDef.roleKey, scopeGroupId, now) as { id: number } | undefined;

      if (!active) {
        return {
          ok: false,
          code: 'not_held',
          message: `${mentionToken(gate.targetId)} tidak memiliki peran aktif ${roleDisplayName(gate.roleDef)}.`,
        };
      }

      db.prepare(
        `UPDATE role_grants
         SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
         WHERE id = ? AND revoked_at IS NULL`,
      ).run(now, gate.actorId, effectiveReason, active.id);

      this.writeAuditLog(db, {
        ts: now,
        actorId: gate.actorId,
        targetId: gate.targetId,
        action: 'revoke',
        roleKey: gate.roleDef.roleKey,
        scopeGroupId,
        characterId,
        contextGroupId: gate.contextGroupId,
        reason: effectiveReason,
      });

      return {
        ok: true,
        code: 'revoked',
        message: `Peran ${roleDisplayName(gate.roleDef)} milik ${mentionToken(gate.targetId)} berhasil dicabut.`,
      };
    });

    return tx();
  }

  // ── Role kustom ──────────────────────────────────────────────────────────

  private rowToCustomRole(row: Record<string, unknown>): CustomRoleDefinition {
    return {
      roleKey: String(row.role_key),
      displayName: String(row.display_name ?? row.role_key),
      description: (row.description as string | null) ?? null,
      color: (row.color as string | null) ?? null,
      emoji: (row.emoji as string | null) ?? null,
      realm: row.realm === 'ic' ? 'ic' : 'ooc',
      scope: 'global',
      source: 'grant',
      oocRank: Math.max(0, Math.min(59, Number(row.ooc_rank ?? 30))),
      grantable: true,
      manageMinOocRank: 80,
      allowsCharacter: false,
      isMentionable: Number(row.is_mentionable ?? 0) === 1,
      mentionMinOocRank: Number(row.mention_min_ooc_rank ?? 60),
      mentionCooldownSec: Number(row.mention_cooldown_sec ?? 600),
      createdBy: String(row.created_by ?? ''),
      createdAt: Number(row.created_at ?? 0),
      deletedAt: (row.deleted_at as number | null) ?? null,
      isCustom: true,
    };
  }

  private loadCustomRoles(): Map<string, CustomRoleDefinition> {
    if (this.customRoleCache) return this.customRoleCache;
    const db = this.requireDb();
    const map = new Map<string, CustomRoleDefinition>();
    try {
      const rows = db
        .prepare('SELECT * FROM role_definitions WHERE is_custom = 1 AND deleted_at IS NULL')
        .all() as Array<Record<string, unknown>>;
      for (const row of rows) {
        const def = this.rowToCustomRole(row);
        map.set(def.roleKey, def);
      }
    } catch (err) {
      this.logger.warn({ err }, 'Gagal memuat role kustom');
    }
    this.customRoleCache = map;
    return map;
  }

  getCustomRole(roleKey: string): CustomRoleDefinition | undefined {
    return this.loadCustomRoles().get(roleKey.trim().toLowerCase());
  }

  getRoleDefinition(roleKey: string): AnyRoleDefinition | undefined {
    const key = roleKey.trim().toLowerCase();
    if (isCoreRoleKey(key)) return CORE_ROLES[key];
    return this.getCustomRole(key);
  }

  findRoleByNameOrSlug(input: string): AnyRoleDefinition | undefined {
    const slug = slugifyRoleName(input);
    const direct = this.getRoleDefinition(slug) ?? this.getRoleDefinition(input.trim().toLowerCase());
    if (direct) return direct;
    for (const def of this.loadCustomRoles().values()) {
      if (def.displayName.toLowerCase() === input.trim().toLowerCase()) return def;
    }
    return undefined;
  }

  listRoleDefinitions(): AnyRoleDefinition[] {
    const core = Object.values(CORE_ROLES) as AnyRoleDefinition[];
    const custom = [...this.loadCustomRoles().values()].sort((a, b) => b.oocRank - a.oocRank);
    return [...core, ...custom];
  }

  private writeAdminAudit(entry: {
    ts: number; actorId: string; targetId: string | null; action: string;
    roleKey: string; contextGroupId: string | null; reason: string | null;
  }): void {
    try {
      this.requireDb()
        .prepare(
          `INSERT INTO role_admin_audit (ts, actor_id, target_id, action, role_key, scope_group_id, character_id, context_group_id, reason)
           VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?)`,
        )
        .run(entry.ts, entry.actorId, entry.targetId, entry.action, entry.roleKey, entry.contextGroupId, entry.reason);
    } catch (err) {
      this.logger.warn({ err }, 'Gagal menulis audit admin role');
    }
  }

  recordRoleAdminAudit(actorJid: string, action: string, roleKey: string, ctx: RoleMutationContext = {}, targetJid?: string): void {
    const actor = this.resolveIdentity(actorJid);
    this.writeAdminAudit({
      ts: this.now(),
      actorId: actor.canonicalId ?? normalizeJid(actorJid) ?? actorJid,
      targetId: targetJid ? (this.resolveIdentity(targetJid).canonicalId ?? normalizeJid(targetJid)) : null,
      action,
      roleKey,
      contextGroupId: normalizeJid(ctx.groupJid) || null,
      reason: ctx.reason ?? null,
    });
  }

  createCustomRole(actorJid: string, input: CreateCustomRoleInput, ctx: RoleMutationContext = {}): RoleMutationResult {
    const db = this.requireDb();
    const now = this.now();
    const actor = this.resolveSubject(actorJid, ctx);
    const actorId = actor.canonicalId ?? normalizeJid(actorJid) ?? actorJid;
    const contextGroupId = normalizeJid(ctx.groupJid) || null;
    const name = (input.name ?? '').trim().replace(/\s+/g, ' ');
    const slug = slugifyRoleName(name);
    const deny = (code: string, message: string): RoleMutationResult => {
      this.writeAdminAudit({ ts: now, actorId, targetId: null, action: 'denied', roleKey: slug || name, contextGroupId, reason: code });
      return { ok: false, code, message };
    };
    if (!actor.isOwner && actor.oocRank < 80) {
      return deny('insufficient_rank', 'Hanya Moderator atau Owner yang dapat membuat peran kustom.');
    }
    if (name.length < 2 || name.length > 40) return deny('invalid_name', 'Nama peran harus 2-40 karakter.');
    if (slug.length < 2 || slug.length > 32 || !/^[a-z0-9-]+$/.test(slug)) {
      return deny('invalid_name', 'Nama peran harus mengandung huruf atau angka.');
    }
    if (RESERVED_ROLE_KEYS.has(slug) || isCoreRoleKey(slug)) {
      return deny('reserved_name', `Nama peran '${name}' dicadangkan untuk peran bawaan.`);
    }
    const rank = input.rank ?? 30;
    if (!Number.isInteger(rank) || rank < 0 || rank > 59) {
      return deny('invalid_rank', 'Tingkat peran kustom harus bilangan bulat 0-59 (tidak pernah setara pengurus).');
    }
    if (!actor.isOwner && rank >= actor.oocRank) {
      return deny('anti_escalation', `Tingkat peran (${rank}) harus di bawah tingkat peran Anda (${actor.oocRank}).`);
    }
    const realm: RoleRealm = input.realm === 'ic' ? 'ic' : 'ooc';
    const mentionable = input.mentionable === true;
    const existing = db
      .prepare('SELECT role_key, is_custom, deleted_at FROM role_definitions WHERE role_key = ?')
      .get(slug) as { role_key: string; is_custom: number; deleted_at: number | null } | undefined;
    if (existing && existing.deleted_at === null) {
      return deny('already_exists', `Peran '${name}' sudah terdaftar.`);
    }
    const emoji = input.emoji?.trim().slice(0, 8) || null;
    const color = input.color?.trim().slice(0, 32) || null;
    const description = input.description?.trim().slice(0, 200) || null;
    const tx = db.transaction(() => {
      if (existing) {
        // Hidupkan kembali role yang pernah dihapus (key sama, grant lama
        // sudah di-revoke saat delete).
        db.prepare(
          `UPDATE role_definitions SET realm = ?, scope = 'global', source = 'grant', ooc_rank = ?,
             grantable = 1, manage_min_ooc_rank = 80, allows_character = 0, is_mentionable = ?,
             mention_min_ooc_rank = ?, mention_cooldown_sec = 600, display_name = ?, description = ?,
             color = ?, emoji = ?, is_custom = 1, created_by = ?, deleted_at = NULL, created_at = ?
           WHERE role_key = ?`,
        ).run(realm, rank, mentionable ? 1 : 0, mentionable ? 20 : 60, name, description, color, emoji, actorId, now, slug);
      } else {
        db.prepare(
          `INSERT INTO role_definitions (
             role_key, realm, scope, source, ooc_rank, grantable, manage_min_ooc_rank,
             allows_character, is_mentionable, mention_min_ooc_rank, mention_cooldown_sec,
             created_at, display_name, description, color, emoji, is_custom, created_by, deleted_at
           ) VALUES (?, ?, 'global', 'grant', ?, 1, 80, 0, ?, ?, 600, ?, ?, ?, ?, ?, 1, ?, NULL)`,
        ).run(slug, realm, rank, mentionable ? 1 : 0, mentionable ? 20 : 60, now, name, description, color, emoji, actorId);
      }
    });
    tx();
    this.customRoleCache = null;
    this.writeAdminAudit({ ts: now, actorId, targetId: null, action: 'create', roleKey: slug, contextGroupId, reason: ctx.reason ?? null });
    return { ok: true, code: 'created', message: `Peran kustom '${name}' berhasil dibuat.`, roleKey: slug };
  }

  deleteCustomRole(actorJid: string, roleKeyInput: string, ctx: RoleMutationContext = {}): RoleMutationResult {
    const db = this.requireDb();
    const now = this.now();
    const actor = this.resolveSubject(actorJid, ctx);
    const actorId = actor.canonicalId ?? normalizeJid(actorJid) ?? actorJid;
    const contextGroupId = normalizeJid(ctx.groupJid) || null;
    const def = this.findRoleByNameOrSlug(roleKeyInput);
    const deny = (code: string, message: string): RoleMutationResult => {
      this.writeAdminAudit({ ts: now, actorId, targetId: null, action: 'denied', roleKey: def?.roleKey ?? slugifyRoleName(roleKeyInput), contextGroupId, reason: code });
      return { ok: false, code, message };
    };
    if (!actor.isOwner && actor.oocRank < 80) {
      return deny('insufficient_rank', 'Hanya Moderator atau Owner yang dapat menghapus peran kustom.');
    }
    if (!def) return deny('unknown_role', 'Peran itu tidak dikenal.');
    if (!('isCustom' in def && def.isCustom)) {
      return deny('not_custom', `Peran bawaan ${roleDisplayName(def)} tidak dapat dihapus.`);
    }
    const tx = db.transaction(() => {
      db.prepare('UPDATE role_definitions SET deleted_at = ? WHERE role_key = ?').run(now, def.roleKey);
      db.prepare(
        `UPDATE role_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = 'role_deleted'
         WHERE role_key = ? AND revoked_at IS NULL`,
      ).run(now, actorId, def.roleKey);
    });
    tx();
    this.customRoleCache = null;
    this.writeAdminAudit({ ts: now, actorId, targetId: null, action: 'delete', roleKey: def.roleKey, contextGroupId, reason: ctx.reason ?? null });
    return { ok: true, code: 'deleted', message: `Peran kustom '${def.displayName}' dihapus dan semua pemberian perannya dicabut.`, roleKey: def.roleKey };
  }

  isMentionOptedOut(jid: string): boolean {
    const identity = this.resolveIdentity(jid);
    const keys = [identity.canonicalId, ...identity.aliases, normalizeJid(jid)].filter(Boolean) as string[];
    if (keys.length === 0) return false;
    try {
      const placeholders = keys.map(() => '?').join(',');
      const row = this.requireDb()
        .prepare(`SELECT opted_out FROM role_mention_optout WHERE user_id IN (${placeholders}) AND opted_out = 1 LIMIT 1`)
        .get(...keys) as { opted_out: number } | undefined;
      return Boolean(row);
    } catch {
      return false;
    }
  }

  setMentionOptOut(jid: string, optedOut: boolean): boolean {
    const identity = this.resolveIdentity(jid);
    const userId = identity.canonicalId ?? normalizeJid(jid);
    if (!userId) return false;
    this.requireDb()
      .prepare(
        `INSERT INTO role_mention_optout (user_id, opted_out, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET opted_out = excluded.opted_out, updated_at = excluded.updated_at`,
      )
      .run(userId, optedOut ? 1 : 0, this.now());
    return true;
  }

  /**
   * Mengembalikan daftar canonical ID yang memiliki grant aktif untuk `roleKey`.
   */
  listRoleMembers(roleKey: RoleKey | string): string[] {
    const db = this.requireDb();
    const now = this.now();
    const rows = db
      .prepare(
        `SELECT DISTINCT user_id
         FROM role_grants
         WHERE role_key = ?
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY granted_at ASC, id ASC`,
      )
      .all(roleKey.trim().toLowerCase(), now) as Array<{ user_id: string }>;

    return rows.map((row) => row.user_id);
  }

  /**
   * Membaca entri audit log role terbaru, opsional difilter berdasarkan target JID.
   */
  auditLog(limit = 20, targetJid?: string): RoleAuditEntry[] {
    const db = this.requireDb();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));

    let rows: RoleAuditRow[];
    const auditUnion = `SELECT id, ts, actor_id, target_id, action, role_key,
                  scope_group_id, character_id, context_group_id, reason FROM role_audit_log
           UNION ALL
           SELECT id, ts, actor_id, target_id, action, role_key,
                  scope_group_id, character_id, context_group_id, reason FROM role_admin_audit`;
    if (targetJid) {
      const identity = this.resolveIdentity(targetJid);
      const candidates = new Set<string>(identity.aliases);
      if (identity.canonicalId) {
        candidates.add(identity.canonicalId);
      }
      const normalized = normalizeJid(targetJid);
      if (normalized) {
        candidates.add(normalized);
      }
      const list = Array.from(candidates);
      if (list.length === 0) {
        return [];
      }
      const placeholders = list.map(() => '?').join(', ');
      rows = db
        .prepare(
          `SELECT * FROM (${auditUnion}) WHERE target_id IN (${placeholders})
           ORDER BY ts DESC, id DESC
           LIMIT ?`,
        )
        .all(...list, safeLimit) as RoleAuditRow[];
    } else {
      rows = db
        .prepare(
          `SELECT * FROM (${auditUnion})
           ORDER BY ts DESC, id DESC
           LIMIT ?`,
        )
        .all(safeLimit) as RoleAuditRow[];
    }

    return rows.map((row) => ({
      id: row.id,
      ts: row.ts,
      actorId: row.actor_id,
      targetId: row.target_id,
      action: row.action,
      roleKey: row.role_key,
      scopeGroupId: row.scope_group_id,
      characterId: row.character_id,
      contextGroupId: row.context_group_id,
      reason: row.reason,
    }));
  }

  /**
   * Mengevaluasi policy shadow turunan dari permission legacy terhadap `ResolvedSubject`.
   */
  evaluateShadowPermission(
    permission: string,
    subject: ResolvedSubject,
  ): ShadowEvaluationResult {
    switch (permission) {
      case 'bot.owner': {
        if (subject.oocRank >= 100 || subject.isOwner) {
          return { allow: true, reason: 'allowed' };
        }
        if (!subject.verified) {
          return { allow: false, reason: 'identity_unmapped' };
        }
        return { allow: false, reason: 'insufficient_ooc_rank' };
      }

      case 'group.admin':
      case 'group.admin.or.bot.owner':
      case 'group.owner': {
        const hasWaAdminRole = subject.oocRoles.some(
          (role) => role.key === 'administrator',
        );

        // Rank >= 80 (Owner 100 / Moderator 80) tetap lolos di DM maupun grup unmanaged.
        if (subject.oocRank >= 80) {
          if (subject.isOwner || hasWaAdminRole) {
            return { allow: true, reason: 'allowed' };
          }
          return { allow: true, reason: 'moderator_not_wa_admin' };
        }

        if (subject.realm === 'unmanaged') {
          return { allow: false, reason: 'unmanaged_group' };
        }

        if (subject.oocRank >= 60) {
          return { allow: true, reason: 'allowed' };
        }

        if (!subject.verified) {
          return { allow: false, reason: 'identity_unmapped' };
        }

        if (subject.groupKind === null) {
          return { allow: false, reason: 'dm_group_required' };
        }

        return { allow: false, reason: 'insufficient_ooc_rank' };
      }

      default:
        return { allow: false, reason: 'unknown_permission' };
    }
  }

  /**
   * Mencatat statistik evaluasi permission shadow ke `permission_shadow_stats` (upsert harian).
   */
  recordShadowStat(input: RecordShadowStatInput): void {
    const db = this.requireDb();
    const ts = input.ts ?? this.now();
    const day = input.day ?? utcDayFromEpochMs(ts);
    const legacyAllow = toSqlFlag(input.legacyAllow);
    const shadowAllow = toSqlFlag(input.shadowAllow);

    db.prepare(
      `INSERT INTO permission_shadow_stats (
        day, command, legacy_rule, legacy_allow, shadow_allow, reason,
        count, first_seen, last_seen, sample_actor, sample_group
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT(day, command, legacy_rule, legacy_allow, shadow_allow, reason)
      DO UPDATE SET
        count = count + 1,
        last_seen = MAX(last_seen, excluded.last_seen),
        sample_actor = COALESCE(sample_actor, excluded.sample_actor),
        sample_group = COALESCE(sample_group, excluded.sample_group)`,
    ).run(
      day,
      input.command,
      input.legacyRule,
      legacyAllow,
      shadowAllow,
      input.reason,
      ts,
      ts,
      input.sampleActor ?? null,
      input.sampleGroup ?? null,
    );
  }

  /**
   * Mengambil agregasi statistik permission shadow dari `permission_shadow_stats`.
   */
  shadowStats(filter?: { day?: string; command?: string }): ShadowStatEntry[] {
    const db = this.requireDb();
    const conditions: string[] = [];
    const params: string[] = [];

    if (filter?.day) {
      conditions.push('day = ?');
      params.push(filter.day);
    }
    if (filter?.command) {
      conditions.push('command = ?');
      params.push(filter.command);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT day, command, legacy_rule, legacy_allow, shadow_allow, reason,
                count, first_seen, last_seen, sample_actor, sample_group
         FROM permission_shadow_stats
         ${whereClause}
         ORDER BY day DESC, count DESC, command ASC`,
      )
      .all(...params) as ShadowStatRow[];

    return rows.map((row) => ({
      day: row.day,
      command: row.command,
      legacyRule: row.legacy_rule,
      legacyAllow: row.legacy_allow,
      shadowAllow: row.shadow_allow,
      reason: row.reason,
      count: row.count,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      sampleActor: row.sample_actor,
      sampleGroup: row.sample_group,
    }));
  }
}
