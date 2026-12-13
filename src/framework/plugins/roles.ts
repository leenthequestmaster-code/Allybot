import { isGroupJid } from '../validation.js';
import { bareJid, isSameJid } from '../../permissions.js';
import { evaluateMessageLinks } from '../../utils/link-matcher.js';
import { isToxicText } from '../../utils/toxic-matcher.js';
import type { Plugin as FrameworkPlugin } from '../contracts.js';
import { renderUserRoleTemplate } from '../../services/output-templates.js';

type MaybePromise<T> = T | Promise<T>;

export interface OocRoleEntry {
  key: string;
  source?: string | null;
}

export interface IcRoleEntry {
  key: string;
  characterId?: string | number | null;
  expiresAt?: string | number | Date | null;
}

export interface CapabilityEntry {
  key: string;
  expiresAt?: string | number | Date | null;
}

export interface CustomRoleEntry {
  key: string;
  displayName?: string;
  emoji?: string | null;
  color?: string | null;
  realm?: string;
}

export interface RoleDefinitionEntry {
  roleKey: string;
  displayName?: string;
  description?: string | null;
  color?: string | null;
  emoji?: string | null;
  realm: string;
  oocRank: number | null;
  grantable: boolean;
  isMentionable: boolean;
  mentionMinOocRank: number;
  mentionCooldownSec: number;
  isCustom?: boolean;
}

export interface ResolvedSubject {
  canonicalId: string;
  verified: boolean;
  isOwner: boolean;
  oocRank: number;
  oocRoles: OocRoleEntry[];
  icRoles: IcRoleEntry[];
  customRoles?: CustomRoleEntry[];
  capabilities: CapabilityEntry[];
  realm?: string | null;
  groupKind?: string | null;
}

export interface RoleMutationOptions {
  groupJid?: string;
  groupKind?: string;
  isWaGroupAdmin?: boolean;
  reason?: string;
}

export interface RoleMutationResult {
  ok: boolean;
  code: string;
  message: string;
  roleKey?: string;
}

export interface RoleAuditRow {
  ts: string | number | Date;
  actorId: string;
  targetId: string | null;
  action: string;
  roleKey: string;
  reason?: string | null;
}

export interface DonorStatusObject {
  isDonor?: boolean;
  active?: boolean;
  tier?: string | null;
  label?: string | null;
  expiresAt?: string | number | Date | null;
  capabilities?: Array<CapabilityEntry | string>;
}

export type DonorStatusResult = boolean | DonorStatusObject | null | undefined;

export type IdentityResolutionResult =
  | string[]
  | {
      canonicalId?: string;
      primaryJid?: string;
      jid?: string;
      pn?: string;
      lid?: string;
      aliases?: string[];
      jids?: string[];
    }
  | null
  | undefined;

export interface RoleResolveContext {
  groupJid?: string;
  groupKind?: string;
  isWaGroupAdmin?: boolean;
}

export interface RoleServiceApi {
  resolveSubject(jid: string, options?: RoleResolveContext): MaybePromise<ResolvedSubject>;
  grant(
    actor: string,
    target: string,
    roleKey: string,
    options?: RoleMutationOptions,
  ): MaybePromise<RoleMutationResult>;
  revoke(
    actor: string,
    target: string,
    roleKey: string,
    options?: RoleMutationOptions,
  ): MaybePromise<RoleMutationResult>;
  listRoleMembers(roleKey: string): MaybePromise<string[]>;
  auditLog(limit: number, target?: string): MaybePromise<RoleAuditRow[]>;
  createCustomRole?(actor: string, input: Record<string, unknown>, options?: RoleMutationOptions): MaybePromise<RoleMutationResult>;
  deleteCustomRole?(actor: string, roleKey: string, options?: RoleMutationOptions): MaybePromise<RoleMutationResult>;
  getRoleDefinition?(roleKey: string): MaybePromise<RoleDefinitionEntry | undefined>;
  findRoleByNameOrSlug?(input: string): MaybePromise<RoleDefinitionEntry | undefined>;
  listRoleDefinitions?(): MaybePromise<RoleDefinitionEntry[]>;
  isMentionOptedOut?(jid: string): MaybePromise<boolean>;
  setMentionOptOut?(jid: string, optedOut: boolean): MaybePromise<boolean>;
  recordRoleAdminAudit?(actor: string, action: string, roleKey: string, options?: RoleMutationOptions, target?: string): MaybePromise<void>;
  getDonorStatus(jid: string): MaybePromise<DonorStatusResult>;
  resolveIdentity?: (jid: string) => MaybePromise<IdentityResolutionResult>;
}

export interface GatekeeperServiceApi {
  getGroupKind?: (groupJid: string) => MaybePromise<string | null | undefined>;
}

export interface ServiceRegistry {
  get<T = unknown>(name: string): T | undefined;
  has(name: string): boolean;
}

export interface GroupParticipant {
  jid: string;
  role?: string | null;
}

export interface GroupMetadata {
  participants: GroupParticipant[];
  ownerJid?: string | null;
}

export interface CommandLogger {
  info?(message: string, meta?: unknown): void;
  warn?(message: string, meta?: unknown): void;
  error?(message: string, meta?: unknown): void;
  debug?(message: string, meta?: unknown): void;
}

export interface CommandMessage {
  senderJid: string;
  remoteJid: string;
  mentionedJids?: string[];
  quotedSenderJid?: string | null;
}

export interface CommandContext {
  message: CommandMessage;
  args: string[];
  prefix: string;
  config: {
    botOwnerJid?: string;
  };
  logger?: CommandLogger;
  services: ServiceRegistry;
  whatsapp?: {
    getGroupMetadata(jid: string): MaybePromise<GroupMetadata | null | undefined>;
  };
  reply(text: string, options?: { mentions: string[] }): MaybePromise<unknown>;
}

export interface CommandDefinition {
  name: string;
  aliases?: string[];
  description: string;
  category: string;
  hidden?: boolean;
  permission?: string;
  cooldownMs: number;
  handler: (ctx: CommandContext) => Promise<void>;
}

export interface PluginContext {
  commands: {
    register(definition: CommandDefinition): void;
  };
  services: ServiceRegistry;
}

export interface Plugin {
  name: string;
  version: string;
  load(context: PluginContext): void;
}

interface AliasSet {
  raw: Set<string>;
  bare: Set<string>;
  digits: Set<string>;
}

interface MentionCollector {
  mentions: string[];
  formatUser(rawId: string): Promise<string>;
  sanitizeText(text: string): string;
}

interface ParsedMutationArgs {
  targetJid?: string;
  roleKey?: string;
  reason?: string;
  error?: string;
}

const FOOTER = '© Allyssea Roleplay Community';
const DEFAULT_AUDIT_LIMIT = 10;
const MAX_AUDIT_LIMIT = 50;
const INFO_OTHER_MIN_RANK = 60;
const LIST_ADMIN_MIN_RANK = 60;
const LIST_ROLE_MIN_RANK = 80;
const AUDIT_MIN_RANK = 80;

function formatFooterMessage(title: string, lines: string[]): string {
  const body = lines.filter((line) => line.length > 0).join('\n');
  return body.length > 0 ? `*${title}*\n\n${body}\n\n${FOOTER}` : `*${title}*\n\n${FOOTER}`;
}

function normalizeDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function normalizePhoneDigits(raw: string): string {
  const digits = normalizeDigits(raw);
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 15) {
    return `62${digits.slice(1)}`;
  }
  return digits;
}

function extractUserPart(jidOrId: string): string {
  const bare = bareJid(jidOrId.trim());
  const atIndex = bare.indexOf('@');
  return atIndex >= 0 ? bare.slice(0, atIndex) : bare;
}

function isLidJid(jidOrId: string): boolean {
  return bareJid(jidOrId.trim()).toLowerCase().endsWith('@lid');
}

function toSafeBareJid(rawId: string): string | undefined {
  const trimmed = rawId.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.includes('@')) {
    return bareJid(trimmed);
  }
  const digits = normalizePhoneDigits(trimmed);
  if (/^\d{6,16}$/.test(digits)) {
    return `${digits}@s.whatsapp.net`;
  }
  return undefined;
}

function formatDateId(value: string | number | Date | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'number') {
    const ms = value < 1e12 ? value * 1000 : value;
    date = new Date(ms);
  } else if (/^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    const ms = num < 1e12 ? num * 1000 : num;
    date = new Date(ms);
  } else {
    date = new Date(value);
  }

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  try {
    return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

async function resolveIdentityStrings(
  roleService: RoleServiceApi | undefined,
  jid: string,
): Promise<string[]> {
  const collected = new Set<string>([jid, bareJid(jid)]);
  if (!roleService?.resolveIdentity) {
    return [...collected];
  }

  try {
    const res = await roleService.resolveIdentity(jid);
    if (!res) {
      return [...collected];
    }
    if (Array.isArray(res)) {
      for (const item of res) {
        if (typeof item === 'string' && item.trim()) {
          collected.add(item.trim());
        }
      }
      return [...collected];
    }

    const candidates = [
      res.canonicalId,
      res.primaryJid,
      res.jid,
      res.pn,
      res.lid,
      ...(Array.isArray(res.aliases) ? res.aliases : []),
      ...(Array.isArray(res.jids) ? res.jids : []),
    ];
    for (const item of candidates) {
      if (typeof item === 'string' && item.trim()) {
        collected.add(item.trim());
      }
    }
  } catch {
    return [...collected];
  }

  return [...collected];
}

function buildAliasSet(entries: string[]): AliasSet {
  const raw = new Set<string>();
  const bare = new Set<string>();
  const digits = new Set<string>();

  for (const entry of entries) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    raw.add(trimmed);
    const bareValue = bareJid(trimmed).toLowerCase();
    bare.add(bareValue);

    const userPart = extractUserPart(trimmed);
    const numDigits = normalizeDigits(userPart);
    if (numDigits.length >= 6 && (!trimmed.includes('@') || !isLidJid(trimmed))) {
      digits.add(numDigits);
    }
  }

  return { raw, bare, digits };
}

function matchesAliasSet(candidate: string, aliases: AliasSet): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) {
    return false;
  }

  const candidateBare = bareJid(trimmed).toLowerCase();
  if (aliases.bare.has(candidateBare)) {
    return true;
  }

  for (const entry of aliases.raw) {
    if (isSameJid(entry, trimmed)) {
      return true;
    }
  }

  if (!trimmed.includes('@') || !isLidJid(trimmed)) {
    const candidateDigits = normalizeDigits(extractUserPart(trimmed));
    if (candidateDigits.length >= 6 && aliases.digits.has(candidateDigits)) {
      return true;
    }
  }

  return false;
}

function createMentionCollector(roleService?: RoleServiceApi): MentionCollector {
  const mentions: string[] = [];
  const seenMentions = new Set<string>();

  const addMention = (jid: string | undefined): void => {
    if (!jid) {
      return;
    }
    const bare = bareJid(jid);
    const key = bare.toLowerCase();
    if (!seenMentions.has(key)) {
      seenMentions.add(key);
      mentions.push(bare);
    }
  };

  const formatUser = async (rawId: string): Promise<string> => {
    const trimmed = rawId.trim();
    if (!trimmed) {
      return '-';
    }

    const identityStrings = await resolveIdentityStrings(roleService, trimmed);
    const preferredPn = identityStrings.find((item) =>
      bareJid(item).toLowerCase().endsWith('@s.whatsapp.net'),
    );
    const preferredLid = identityStrings.find((item) => isLidJid(item));

    if (preferredPn) {
      const barePn = bareJid(preferredPn);
      const digits = normalizeDigits(extractUserPart(barePn));
      if (digits.length > 0) {
        addMention(barePn);
        return `@${digits}`;
      }
    }

    if (trimmed.includes('@')) {
      const bare = bareJid(trimmed);
      const digits = normalizeDigits(extractUserPart(bare));
      if (digits.length > 0) {
        addMention(bare);
        return `@${digits}`;
      }
      return extractUserPart(bare) || 'pengguna';
    }

    if (/^\d{6,16}$/.test(trimmed)) {
      const mentionJid = preferredLid ? bareJid(preferredLid) : `${trimmed}@s.whatsapp.net`;
      addMention(mentionJid);
      return `@${trimmed}`;
    }

    if (preferredLid) {
      const bareLid = bareJid(preferredLid);
      const digits = normalizeDigits(extractUserPart(bareLid));
      if (digits.length > 0) {
        addMention(bareLid);
        return `@${digits}`;
      }
    }

    return trimmed;
  };

  const sanitizeText = (text: string): string => {
    return text
      .replace(/\*\*/g, '*')
      .replace(/(\d{5,})(?::\d+)?@g\.us\b/gi, '[grup]')
      .replace(/(\d{5,})(?::\d+)?@(s\.whatsapp\.net|lid|c\.us)\b/gi, (_full, digits: string, domain: string) => {
        addMention(`${digits}@${domain.toLowerCase()}`);
        return `@${digits}`;
      });
  };

  return { mentions, formatUser, sanitizeText };
}

function isTargetLikeToken(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith('@')) {
    return true;
  }
  if (/@(?:s\.whatsapp\.net|lid|c\.us)$/i.test(trimmed)) {
    return true;
  }
  const stripped = trimmed.replace(/[+\s()-]/g, '');
  return /^\d{7,16}$/.test(stripped);
}

function resolveTargetFromToken(
  token: string,
  mentionedJids: string[],
): string | undefined {
  const trimmed = token.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith('@')) {
    const tokenDigits = normalizeDigits(trimmed);
    if (tokenDigits && mentionedJids.length > 0) {
      const matched = mentionedJids.find(
        (jid) => normalizeDigits(extractUserPart(jid)) === tokenDigits,
      );
      if (matched) {
        return bareJid(matched);
      }
    }
    if (mentionedJids[0]) {
      return bareJid(mentionedJids[0]);
    }
    if (tokenDigits.length >= 6) {
      return `${normalizePhoneDigits(tokenDigits)}@s.whatsapp.net`;
    }
    return undefined;
  }

  if (trimmed.includes('@')) {
    return bareJid(trimmed);
  }

  const normalized = normalizePhoneDigits(trimmed);
  if (/^\d{7,16}$/.test(normalized)) {
    return `${normalized}@s.whatsapp.net`;
  }

  return undefined;
}

function resolveOptionalTarget(
  tokens: string[],
  message: CommandMessage,
): string | undefined {
  const mentionedJids = message.mentionedJids ?? [];
  for (const token of tokens) {
    if (isTargetLikeToken(token)) {
      const resolved = resolveTargetFromToken(token, mentionedJids);
      if (resolved) {
        return resolved;
      }
    }
  }
  if (mentionedJids[0]) {
    return bareJid(mentionedJids[0]);
  }
  if (message.quotedSenderJid) {
    return bareJid(message.quotedSenderJid);
  }
  return undefined;
}

function parseMutationArgs(restArgs: string[], message: CommandMessage): ParsedMutationArgs {
  const mentionedJids = message.mentionedJids ?? [];
  if (restArgs.length === 0) {
    return {
      error: 'Masukkan target pengguna dan nama peran yang ingin diproses.',
    };
  }

  let targetToken: string | undefined;
  let roleKey: string | undefined;
  let reason = '';

  const first = restArgs[0] ?? '';
  const second = restArgs[1] ?? '';

  if (isTargetLikeToken(first)) {
    targetToken = first;
    roleKey = restArgs[1]?.trim();
    reason = restArgs.slice(2).join(' ').trim();
  } else if (restArgs.length >= 2 && isTargetLikeToken(second)) {
    roleKey = first.trim();
    targetToken = second;
    reason = restArgs.slice(2).join(' ').trim();
  } else {
    roleKey = first.trim();
    reason = restArgs.slice(1).join(' ').trim();
  }

  const targetJid =
    (targetToken ? resolveTargetFromToken(targetToken, mentionedJids) : undefined) ??
    (mentionedJids[0] ? bareJid(mentionedJids[0]) : undefined) ??
    (message.quotedSenderJid ? bareJid(message.quotedSenderJid) : undefined);

  if (!targetJid) {
    return {
      error: 'Target pengguna tidak ditemukan. Mention, balas pesan, atau tulis nomor target.',
    };
  }

  if (!roleKey) {
    return {
      error: 'Nama peran wajib diisi.',
    };
  }

  return {
    targetJid,
    roleKey: roleKey.toLowerCase(),
    ...(reason ? { reason } : {}),
  };
}

function isParticipantWaAdmin(
  participant: GroupParticipant,
  ownerJid?: string | null,
): boolean {
  const role = (participant.role ?? '').toLowerCase();
  if (role === 'admin' || role === 'superadmin') {
    return true;
  }
  return Boolean(ownerJid && isSameJid(participant.jid, ownerJid));
}

function checkIsWaGroupAdmin(
  metadata: GroupMetadata | null | undefined,
  aliases: AliasSet,
): boolean {
  if (!metadata) {
    return false;
  }
  if (metadata.ownerJid && matchesAliasSet(metadata.ownerJid, aliases)) {
    return true;
  }
  for (const participant of metadata.participants ?? []) {
    if (
      isParticipantWaAdmin(participant, metadata.ownerJid) &&
      matchesAliasSet(participant.jid, aliases)
    ) {
      return true;
    }
  }
  return false;
}

async function fetchGroupMetadataSafe(
  ctx: CommandContext,
  remoteJid: string,
): Promise<GroupMetadata | undefined> {
  if (!isGroupJid(remoteJid) || !ctx.whatsapp?.getGroupMetadata) {
    return undefined;
  }
  try {
    const metadata = await ctx.whatsapp.getGroupMetadata(remoteJid);
    return metadata ?? undefined;
  } catch (err) {
    ctx.logger?.warn?.('Gagal mengambil metadata grup WhatsApp', err);
    return undefined;
  }
}

async function fetchGroupKindSafe(
  services: ServiceRegistry,
  remoteJid: string,
  logger?: CommandLogger,
): Promise<string | undefined> {
  if (!isGroupJid(remoteJid) || !services.has('gatekeeper')) {
    return undefined;
  }
  try {
    const gatekeeper = services.get<GatekeeperServiceApi>('gatekeeper');
    if (typeof gatekeeper?.getGroupKind === 'function') {
      const kind = await gatekeeper.getGroupKind(remoteJid);
      if (typeof kind === 'string' && kind.trim()) {
        return kind.trim();
      }
    }
  } catch (err) {
    logger?.warn?.('Gagal mengambil jenis grup dari gatekeeper', err);
  }
  return undefined;
}

const CORE_ROLE_LABELS: Readonly<Record<string, string>> = {
  owner: 'Owner',
  moderator: 'Moderator',
  administrator: 'Administrator',
  allystarian: 'Allystarian',
  citizens: 'Citizens',
  donatur: 'Donatur',
};

function roleLabel(key: string, displayName?: string): string {
  return displayName?.trim() || CORE_ROLE_LABELS[key] || key;
}

function roleSourceLabel(source?: string | null): string | undefined {
  if (!source) return undefined;
  if (source === 'grant') return 'pemberian peran';
  if (source === 'wa_admin') return 'admin WhatsApp';
  if (source === 'implicit') return 'otomatis';
  if (source === 'config') return 'pengaturan bot';
  return undefined;
}

function roleActionLabel(action: string): string {
  const labels: Readonly<Record<string, string>> = {
    grant: 'Pemberian peran',
    revoke: 'Pencabutan peran',
    expire_cleanup: 'Pembersihan kedaluwarsa',
    denied: 'Ditolak',
    create: 'Pembuatan peran',
    delete: 'Penghapusan peran',
    tag: 'Tag peran',
  };
  return labels[action] ?? 'Perubahan peran';
}

function buildHelpText(prefix: string): string {
  const cmd = `${prefix}role`;
  return formatFooterMessage('Bantuan Manajemen Peran', [
    `• ${cmd} info [@target] — Lihat info peran diri sendiri atau pengguna lain (rank >= 60 untuk orang lain)`,
    `• ${cmd} list <peran> — Lihat daftar anggota peran (moderator/citizens rank >= 80, administrator rank >= 60)`,
    `• ${cmd} grant <@target|nomor> <peran> [alasan] — Berikan peran kepada pengguna (atau balas pesan target)`,
    `• ${cmd} revoke <@target|nomor> <peran> [alasan] — Cabut peran dari pengguna (atau balas pesan target)`,
    `• ${cmd} audit [jumlah] [@target] — Lihat riwayat perubahan peran (rank >= 80)`,
    `• ${cmd} list — Semua peran terdaftar (bawaan + kustom)`,
    `• ${prefix}createrole <nama> [emoji=..] [warna=..] [mentionable=on|off] [realm=ooc|ic] [rank=0-59] — Buat peran kustom (Moderator+)`,
    `• ${prefix}deleterole <nama> — Hapus peran kustom (Moderator+)`,
    `• ${prefix}tag <peran> [pesan] — Mention anggota berperan itu di grup ini`,
    `• ${prefix}tagoptout <on|off|status> — Tolak/terima di-tag peran`,
    '',
    '• Alias perintah : roles, peran',
  ]);
}

function describeDonorStatus(donorStatus: DonorStatusResult): {
  statusLabel: string;
  extraCapabilities: CapabilityEntry[];
} {
  if (donorStatus === null || donorStatus === undefined || donorStatus === false) {
    return { statusLabel: 'Tidak aktif', extraCapabilities: [] };
  }
  if (donorStatus === true) {
    return { statusLabel: 'Aktif', extraCapabilities: [] };
  }

  const active = donorStatus.active ?? donorStatus.isDonor ?? Boolean(donorStatus.tier || donorStatus.label);
  const tier = donorStatus.label ?? donorStatus.tier;
  const expiry = formatDateId(donorStatus.expiresAt);

  let statusLabel = active ? 'Aktif' : 'Tidak aktif';
  if (active && tier) {
    statusLabel = `Aktif (${tier})`;
  }
  if (active && expiry) {
    statusLabel = `${statusLabel} • berlaku s.d. ${expiry}`;
  }

  const extraCapabilities: CapabilityEntry[] = [];
  for (const item of donorStatus.capabilities ?? []) {
    if (typeof item === 'string') {
      extraCapabilities.push({ key: item });
    } else if (item && typeof item.key === 'string') {
      extraCapabilities.push(item);
    }
  }

  return { statusLabel, extraCapabilities };
}

function mergeCapabilities(
  primary: CapabilityEntry[],
  extra: CapabilityEntry[],
): CapabilityEntry[] {
  const map = new Map<string, CapabilityEntry>();
  for (const item of [...primary, ...extra]) {
    if (!item?.key) {
      continue;
    }
    const existing = map.get(item.key);
    if (!existing || (!existing.expiresAt && item.expiresAt)) {
      map.set(item.key, item);
    }
  }
  return [...map.values()];
}

async function handleInfoCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
  actorAliases: AliasSet,
  metadata: GroupMetadata | undefined,
  groupKind: string | undefined,
): Promise<void> {
  const { senderJid, remoteJid } = ctx.message;
  const isGroup = isGroupJid(remoteJid);
  const targetJid = resolveOptionalTarget(ctx.args.slice(1), ctx.message) ?? senderJid;
  const collector = createMentionCollector(roleService);

  const actorResolveContext: RoleResolveContext = {
    ...(isGroup ? { groupJid: remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: checkIsWaGroupAdmin(metadata, actorAliases),
  };

  const targetAliases = buildAliasSet(await resolveIdentityStrings(roleService, targetJid));
  let isSelf = isSameJid(senderJid, targetJid) || matchesAliasSet(targetJid, actorAliases);

  if (!isSelf) {
    for (const candidate of targetAliases.raw) {
      if (matchesAliasSet(candidate, actorAliases)) {
        isSelf = true;
        break;
      }
    }
  }

  const actorSubject = await roleService.resolveSubject(senderJid, actorResolveContext);

  let targetSubject: ResolvedSubject;
  if (isSelf) {
    targetSubject = actorSubject;
  } else {
    const targetResolveContext: RoleResolveContext = {
      ...(isGroup ? { groupJid: remoteJid } : {}),
      ...(groupKind !== undefined ? { groupKind } : {}),
      isWaGroupAdmin: checkIsWaGroupAdmin(metadata, targetAliases),
    };
    targetSubject = await roleService.resolveSubject(targetJid, targetResolveContext);
    if (
      actorSubject.canonicalId &&
      targetSubject.canonicalId &&
      actorSubject.canonicalId === targetSubject.canonicalId
    ) {
      isSelf = true;
    }
  }

  if (!isSelf && !actorSubject.isOwner && actorSubject.oocRank < INFO_OTHER_MIN_RANK) {
    await ctx.reply(
      formatFooterMessage('Akses Ditolak', [
        `• Alasan : Melihat info peran pengguna lain membutuhkan rank OOC minimal ${INFO_OTHER_MIN_RANK} pada konteks ini.`,
        `• Rank Anda : ${actorSubject.oocRank}`,
      ]),
      { mentions: [] },
    );
    return;
  }

  const donorRaw = await roleService.getDonorStatus(targetJid);
  const donorInfo = describeDonorStatus(donorRaw);
  const capabilities = mergeCapabilities(
    targetSubject.capabilities ?? [],
    donorInfo.extraCapabilities,
  );

  const userMention = await collector.formatUser(targetSubject.canonicalId || targetJid);
  const effectiveKind = targetSubject.groupKind ?? groupKind;
  const contextLabel = isGroup
    ? effectiveKind
      ? `Grup (${effectiveKind})`
      : 'Grup'
    : 'Pesan Pribadi';

  const primaryRole = targetSubject.isOwner
    ? 'Bot Owner'
    : targetSubject.oocRoles[0]
      ? targetSubject.oocRoles[0].key.charAt(0).toUpperCase() +
        targetSubject.oocRoles[0].key.slice(1)
      : 'Allystarian';
  const lines: string[] = [
    `• Verifikasi : ${targetSubject.verified ? 'Terverifikasi' : 'Belum terverifikasi'}`,
    `• Owner Bot : ${targetSubject.isOwner ? 'Ya' : 'Tidak'}`,
    `• Rank OOC : ${targetSubject.oocRank}`,
    `• Realm : ${targetSubject.realm ?? '-'}`,
    `• Konteks : ${contextLabel}`,
    '',
    '*Peran OOC*',
  ];

  if (targetSubject.oocRoles.length === 0) {
    lines.push('• Belum memiliki peran OOC');
  } else {
    for (const role of targetSubject.oocRoles) {
      const sourceLabel = roleSourceLabel(role.source);
      const sourceText = sourceLabel ? ` (sumber: ${sourceLabel})` : '';
      lines.push(`• ${roleLabel(role.key)}${sourceText}`);
    }
  }

  lines.push('', '*Peran IC*');
  if (targetSubject.icRoles.length === 0) {
    lines.push('• Belum memiliki peran IC');
  } else {
    for (const role of targetSubject.icRoles) {
      const details: string[] = [];
      const exp = formatDateId(role.expiresAt);
      details.push(exp ? `berlaku s.d. ${exp}` : 'permanen');
      lines.push(`• ${roleLabel(role.key)} (${details.join(', ')})`);
    }
  }

  lines.push('', '*Peran Kustom*');
  const customRoles = targetSubject.customRoles ?? [];
  if (customRoles.length === 0) {
    lines.push('• Belum memiliki peran kustom');
  } else {
    for (const role of customRoles) {
      lines.push(`• ${role.emoji ? `${role.emoji} ` : ''}${roleLabel(role.key, role.displayName)}`);
    }
  }

  lines.push('', '*Donatur & Kapabilitas*');
  lines.push(`• Status Donatur : ${donorInfo.statusLabel}`);
  if (capabilities.length === 0) {
    lines.push('• Kapabilitas : Tidak ada kapabilitas aktif');
  } else {
    for (const cap of capabilities) {
      const exp = formatDateId(cap.expiresAt);
      lines.push(`• ${cap.key} (${exp ? `berlaku s.d. ${exp}` : 'permanen'})`);
    }
  }

  await ctx.reply(renderUserRoleTemplate(userMention, primaryRole, lines), {
    mentions: collector.mentions,
  });
}

async function handleListCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
  actorAliases: AliasSet,
  metadata: GroupMetadata | undefined,
  groupKind: string | undefined,
): Promise<void> {
  const rawRoleKey = ctx.args.slice(1).join(' ').trim().toLowerCase();
  if (!rawRoleKey) {
    const definitions = roleService.listRoleDefinitions ? await roleService.listRoleDefinitions() : [];
    const lines: string[] = [`• Total : ${definitions.length} peran terdaftar`, '', '*Daftar Peran*'];
    for (const def of definitions) {
      const label = def.displayName ?? def.roleKey;
      const kind = def.isCustom ? 'kustom' : 'bawaan';
      const rank = def.oocRank === null || def.oocRank === undefined ? '-' : String(def.oocRank);
      lines.push(
        `• ${def.emoji ? `${def.emoji} ` : ''}*${roleLabel(def.roleKey, label)}* — ${kind}, wilayah ${def.realm === 'ic' ? 'IC' : 'OOC'}, tingkat ${rank}, bisa di-tag ${def.isMentionable ? 'ya' : 'tidak'}`,
      );
    }
    lines.push('', `• Lihat anggota: ${ctx.prefix}role list <peran>`);
    await ctx.reply(formatFooterMessage('Daftar Peran Terdaftar', lines), { mentions: [] });
    return;
  }

  const { senderJid, remoteJid } = ctx.message;
  const isGroup = isGroupJid(remoteJid);
  const actorSubject = await roleService.resolveSubject(senderJid, {
    ...(isGroup ? { groupJid: remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: checkIsWaGroupAdmin(metadata, actorAliases),
  });

  const collector = createMentionCollector(roleService);

  if (rawRoleKey === 'administrator') {
    if (!actorSubject.isOwner && actorSubject.oocRank < LIST_ADMIN_MIN_RANK) {
      await ctx.reply(
        formatFooterMessage('Akses Ditolak', [
          `• Alasan : Melihat daftar administrator grup membutuhkan rank OOC minimal ${LIST_ADMIN_MIN_RANK}.`,
          `• Rank Anda : ${actorSubject.oocRank}`,
        ]),
        { mentions: [] },
      );
      return;
    }

    if (!isGroup) {
      await ctx.reply(
        formatFooterMessage('Konteks Tidak Sesuai', [
          '• Peran : Administrator',
          '• Keterangan : Daftar admin WA hanya dapat dilihat di dalam grup WhatsApp.',
        ]),
        { mentions: [] },
      );
      return;
    }

    if (!metadata) {
      await ctx.reply(
        formatFooterMessage('Gagal Memuat Admin Grup', [
          '• Keterangan : Metadata grup WhatsApp tidak tersedia saat ini.',
        ]),
        { mentions: [] },
      );
      return;
    }

    const adminJids: string[] = [];
    const seenAdmin = new Set<string>();
    for (const participant of metadata.participants ?? []) {
      if (isParticipantWaAdmin(participant, metadata.ownerJid)) {
        const bare = bareJid(participant.jid);
        const key = bare.toLowerCase();
        if (!seenAdmin.has(key)) {
          seenAdmin.add(key);
          adminJids.push(bare);
        }
      }
    }
    if (metadata.ownerJid) {
      const bareOwner = bareJid(metadata.ownerJid);
      const ownerKey = bareOwner.toLowerCase();
      if (!seenAdmin.has(ownerKey)) {
        seenAdmin.add(ownerKey);
        adminJids.push(bareOwner);
      }
    }

    const lines: string[] = [
      '• Peran : Administrator (Admin WhatsApp Grup)',
      `• Total : ${adminJids.length} pengguna`,
      '',
      '*Daftar Anggota*',
    ];

    if (adminJids.length === 0) {
      lines.push('• Tidak ada admin grup yang terdeteksi.');
    } else {
      for (const adminJid of adminJids) {
        const mention = await collector.formatUser(adminJid);
        lines.push(`• ${mention}`);
      }
    }

    await ctx.reply(formatFooterMessage('Daftar Admin Grup WhatsApp', lines), {
      mentions: collector.mentions,
    });
    return;
  }

  const definition = roleService.findRoleByNameOrSlug
    ? await roleService.findRoleByNameOrSlug(rawRoleKey)
    : undefined;
  const resolvedKey = definition?.roleKey ?? rawRoleKey;
  const isCustom = Boolean(definition?.isCustom);
  const minRank = isCustom ? 60 : LIST_ROLE_MIN_RANK;
  if (!actorSubject.isOwner && actorSubject.oocRank < minRank) {
    await ctx.reply(
      formatFooterMessage('Akses Ditolak', [
        `• Alasan : Melihat daftar anggota peran ${roleLabel(resolvedKey, definition?.displayName)} membutuhkan tingkat OOC minimal ${minRank}.`,
        `• Rank Anda : ${actorSubject.oocRank}`,
      ]),
      { mentions: [] },
    );
    return;
  }

  if (resolvedKey !== 'moderator' && resolvedKey !== 'citizens' && !isCustom) {
    await ctx.reply(
      formatFooterMessage('Peran Tidak Dikenal', [
        `• Peran diminta : ${rawRoleKey}`,
        `• Lihat semua peran: ${ctx.prefix}role list`,
      ]),
      { mentions: [] },
    );
    return;
  }

  const members = await roleService.listRoleMembers(resolvedKey);
  const lines: string[] = [
    `• Peran : ${roleLabel(resolvedKey, definition?.displayName)}`,
    `• Total : ${members.length} pengguna`,
    '',
    '*Daftar Anggota*',
  ];

  if (members.length === 0) {
    lines.push('• Belum ada anggota untuk peran ini.');
  } else {
    for (const memberId of members) {
      const mention = await collector.formatUser(memberId);
      lines.push(`• ${mention}`);
    }
  }

  await ctx.reply(formatFooterMessage(`Daftar Anggota Peran: ${roleLabel(resolvedKey, definition?.displayName)}`, lines), {
    mentions: collector.mentions,
  });
}

async function handleMutationCommand(
  ctx: CommandContext,
  mode: 'grant' | 'revoke',
  roleService: RoleServiceApi,
  actorAliases: AliasSet,
  metadata: GroupMetadata | undefined,
  groupKind: string | undefined,
): Promise<void> {
  const parsed = parseMutationArgs(ctx.args.slice(1), ctx.message);
  if (parsed.error || !parsed.targetJid || !parsed.roleKey) {
    const actionName = mode === 'grant' ? 'Pemberian' : 'Pencabutan';
    await ctx.reply(
      formatFooterMessage(`Format ${actionName} Peran`, [
        `• Keterangan : ${parsed.error ?? 'Argumen perintah tidak lengkap.'}`,
        `• Contoh : ${ctx.prefix}role ${mode} @target moderator alasan`,
      ]),
      { mentions: [] },
    );
    return;
  }

  const { senderJid, remoteJid } = ctx.message;
  const isGroup = isGroupJid(remoteJid);
  const options: RoleMutationOptions = {
    ...(isGroup ? { groupJid: remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: checkIsWaGroupAdmin(metadata, actorAliases),
    ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
  };

  const result =
    mode === 'grant'
      ? await roleService.grant(senderJid, parsed.targetJid, parsed.roleKey, options)
      : await roleService.revoke(senderJid, parsed.targetJid, parsed.roleKey, options);

  const collector = createMentionCollector(roleService);
  const targetMention = await collector.formatUser(parsed.targetJid);
  const cleanMessage = collector.sanitizeText(result.message || '-');

  const title =
    mode === 'grant'
      ? result.ok
        ? 'Pemberian Peran Berhasil'
        : 'Pemberian Peran Gagal'
      : result.ok
        ? 'Pencabutan Peran Berhasil'
        : 'Pencabutan Peran Gagal';

  const definition = roleService.findRoleByNameOrSlug
    ? await Promise.resolve(roleService.findRoleByNameOrSlug(parsed.roleKey)).catch(() => undefined)
    : undefined;
  const lines: string[] = [
    `• Pengguna : ${targetMention}`,
    `• Peran : ${roleLabel(parsed.roleKey, definition?.displayName)}`,
    `• Status : ${result.ok ? 'Berhasil' : 'Gagal'}`,
    `• Pesan : ${cleanMessage}`,
  ];
  if (parsed.reason) {
    lines.push(`• Alasan : ${collector.sanitizeText(parsed.reason)}`);
  }

  await ctx.reply(formatFooterMessage(title, lines), {
    mentions: collector.mentions,
  });
}

async function handleAuditCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
  actorAliases: AliasSet,
  metadata: GroupMetadata | undefined,
  groupKind: string | undefined,
): Promise<void> {
  const { senderJid, remoteJid } = ctx.message;
  const isGroup = isGroupJid(remoteJid);
  const actorSubject = await roleService.resolveSubject(senderJid, {
    ...(isGroup ? { groupJid: remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: checkIsWaGroupAdmin(metadata, actorAliases),
  });

  if (!actorSubject.isOwner && actorSubject.oocRank < AUDIT_MIN_RANK) {
    await ctx.reply(
      formatFooterMessage('Akses Ditolak', [
        `• Alasan : Melihat riwayat perubahan peran membutuhkan tingkat OOC minimal ${AUDIT_MIN_RANK}.`,
        `• Rank Anda : ${actorSubject.oocRank}`,
      ]),
      { mentions: [] },
    );
    return;
  }

  const restArgs = ctx.args.slice(1);
  let limit = DEFAULT_AUDIT_LIMIT;
  const targetTokens: string[] = [];

  for (const token of restArgs) {
    if (/^\d{1,3}$/.test(token.trim())) {
      const parsedNum = Number(token.trim());
      if (parsedNum >= 1) {
        limit = Math.min(parsedNum, MAX_AUDIT_LIMIT);
      }
      continue;
    }
    targetTokens.push(token);
  }

  const targetJid = resolveOptionalTarget(targetTokens, ctx.message);
  const rows =
    targetJid !== undefined
      ? await roleService.auditLog(limit, targetJid)
      : await roleService.auditLog(limit);

  const collector = createMentionCollector(roleService);
  const lines: string[] = [`• Batas Entri : ${limit}`];

  if (targetJid) {
    const filterMention = await collector.formatUser(targetJid);
    lines.push(`• Filter Target : ${filterMention}`);
  }

  lines.push('', '*Riwayat Aktivitas*');

  if (rows.length === 0) {
    lines.push('• Belum ada catatan audit yang ditemukan.');
  } else {
    for (const row of rows) {
      const timeLabel = formatDateId(row.ts) ?? '-';
      const actorMention = await collector.formatUser(row.actorId);
      const targetMention = await collector.formatUser(row.targetId ?? '');
      const reasonSuffix = row.reason
        ? ` | Alasan: ${collector.sanitizeText(row.reason)}`
        : '';
      lines.push(
        `• [${timeLabel}] ${roleActionLabel(row.action)} ${roleLabel(row.roleKey)} | Oleh: ${actorMention} -> Pengguna: ${targetMention}${reasonSuffix}`,
      );
    }
  }

  await ctx.reply(formatFooterMessage('Riwayat Perubahan Peran', lines), {
    mentions: collector.mentions,
  });
}


// ── Role kustom + tag ──────────────────────────────────────────────────────

const tagCooldownUntil = new Map<string, number>();
const tagUserCooldownUntil = new Map<string, number>();

async function resolveActorContext(
  ctx: CommandContext,
  roleService: RoleServiceApi,
): Promise<{
  metadata: GroupMetadata | undefined;
  groupKind: string | undefined;
  actorAliases: AliasSet;
  actorSubject: ResolvedSubject;
  isWaAdmin: boolean;
}> {
  const { senderJid, remoteJid } = ctx.message;
  const [metadata, groupKind, actorIdentity] = await Promise.all([
    fetchGroupMetadataSafe(ctx, remoteJid),
    fetchGroupKindSafe(ctx.services, remoteJid, ctx.logger),
    resolveIdentityStrings(roleService, senderJid),
  ]);
  const actorAliases = buildAliasSet(actorIdentity);
  const isWaAdmin = checkIsWaGroupAdmin(metadata, actorAliases);
  const actorSubject = await roleService.resolveSubject(senderJid, {
    ...(isGroupJid(remoteJid) ? { groupJid: remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: isWaAdmin,
  });
  return { metadata, groupKind, actorAliases, actorSubject, isWaAdmin };
}

function parseCreateRoleArgs(args: string[]): { name: string; input: Record<string, unknown> } {
  const nameParts: string[] = [];
  const input: Record<string, unknown> = {};
  for (const token of args) {
    const match = /^([a-zA-Z]+)=(.+)$/.exec(token);
    if (match && nameParts.length > 0) {
      const key = match[1]!.toLowerCase();
      const value = match[2]!;
      if (key === 'emoji') input.emoji = value;
      else if (key === 'warna' || key === 'color') input.color = value;
      else if (key === 'mentionable') input.mentionable = ['on', 'ya', 'true', '1'].includes(value.toLowerCase());
      else if (key === 'realm') input.realm = value.toLowerCase() === 'ic' ? 'ic' : 'ooc';
      else if (key === 'rank') input.rank = Number(value);
      else if (key === 'desc' || key === 'deskripsi') input.description = value;
      continue;
    }
    nameParts.push(token);
  }
  return { name: nameParts.join(' ').trim(), input };
}

async function handleCreateRoleCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
  fallbackServices: ServiceRegistry,
): Promise<void> {
  const { name, input } = parseCreateRoleArgs(ctx.args);
  if (!name) {
    await ctx.reply(
      formatFooterMessage('Format Buat Peran', [
        `• Penggunaan : ${ctx.prefix}createrole <nama> [emoji=..] [warna=..] [mentionable=on|off] [realm=ooc|ic] [rank=0-59]`,
        `• Contoh : ${ctx.prefix}createrole Penjaga Gerbang emoji=🛡️ mentionable=on rank=40`,
        '• Hanya Moderator atau Owner. Rank kustom tidak pernah setara staff (<60).',
      ]),
      { mentions: [] },
    );
    return;
  }
  if (!roleService.createCustomRole) {
    await ctx.reply(formatFooterMessage('Layanan Tidak Tersedia', ['• Layanan peran kustom belum aktif.']), { mentions: [] });
    return;
  }
  const { metadata, groupKind, isWaAdmin } = await resolveActorContext(ctx, roleService);
  void metadata;
  const result = await roleService.createCustomRole(
    ctx.message.senderJid,
    { name, ...input },
    {
      ...(isGroupJid(ctx.message.remoteJid) ? { groupJid: ctx.message.remoteJid } : {}),
      ...(groupKind !== undefined ? { groupKind } : {}),
      isWaGroupAdmin: isWaAdmin,
    },
  );
  void fallbackServices;
  await ctx.reply(
    formatFooterMessage(result.ok ? 'Peran Kustom Dibuat' : 'Gagal Membuat Peran', [
      `• Nama peran : ${name}`,
      `• Status : ${result.ok ? 'Berhasil' : 'Gagal'}`,
      `• Pesan : ${result.message}`,
      ...(result.ok ? [`• Pemberian peran ke member: ${ctx.prefix}role grant @target ${name}`, `• Tag: ${ctx.prefix}tag ${name} [pesan]`] : []),
    ]),
    { mentions: [] },
  );
}

async function handleDeleteRoleCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
): Promise<void> {
  const name = ctx.args.join(' ').trim();
  if (!name) {
    await ctx.reply(
      formatFooterMessage('Format Hapus Peran', [
        `• Penggunaan : ${ctx.prefix}deleterole <nama peran>`,
        '• Hanya Moderator atau Owner; peran bawaan tidak dapat dihapus.',
      ]),
      { mentions: [] },
    );
    return;
  }
  if (!roleService.deleteCustomRole) {
    await ctx.reply(formatFooterMessage('Layanan Tidak Tersedia', ['• Layanan peran kustom belum aktif.']), { mentions: [] });
    return;
  }
  const { groupKind, isWaAdmin } = await resolveActorContext(ctx, roleService);
  const result = await roleService.deleteCustomRole(ctx.message.senderJid, name, {
    ...(isGroupJid(ctx.message.remoteJid) ? { groupJid: ctx.message.remoteJid } : {}),
    ...(groupKind !== undefined ? { groupKind } : {}),
    isWaGroupAdmin: isWaAdmin,
  });
  await ctx.reply(
    formatFooterMessage(result.ok ? 'Peran Kustom Dihapus' : 'Gagal Menghapus Peran', [
      `• Peran : ${name}`,
      `• Status : ${result.ok ? 'Berhasil' : 'Gagal'}`,
      `• Pesan : ${result.message}`,
    ]),
    { mentions: [] },
  );
}

async function handleTagOptOutCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
): Promise<void> {
  const state = ctx.args[0]?.trim().toLowerCase();
  if (!roleService.isMentionOptedOut || !roleService.setMentionOptOut) {
    await ctx.reply(formatFooterMessage('Layanan Tidak Tersedia', ['• Layanan opt-out tag belum aktif.']), { mentions: [] });
    return;
  }
  if (state === 'status' || !state) {
    const optedOut = await roleService.isMentionOptedOut(ctx.message.senderJid);
    await ctx.reply(
      formatFooterMessage('Status Tag Peran', [
        `• Kamu ${optedOut ? '*menolak*' : '*menerima*'} mention dari ${ctx.prefix}tag peran.`,
        `• Ubah: ${ctx.prefix}tagoptout <on|off> (on = menolak di-tag)`,
      ]),
      { mentions: [] },
    );
    return;
  }
  if (state !== 'on' && state !== 'off') {
    await ctx.reply(formatFooterMessage('Format Tag Opt-Out', [`• Penggunaan : ${ctx.prefix}tagoptout <on|off|status>`]), { mentions: [] });
    return;
  }
  await roleService.setMentionOptOut(ctx.message.senderJid, state === 'on');
  await ctx.reply(
    formatFooterMessage('Status Tag Peran', [
      state === 'on'
        ? '• Oke, kamu tidak akan di-mention lagi oleh tag peran.'
        : '• Oke, kamu bisa di-mention lagi oleh tag peran.',
    ]),
    { mentions: [] },
  );
}

async function handleTagCommand(
  ctx: CommandContext,
  roleService: RoleServiceApi,
): Promise<void> {
  const group = ctx.message.remoteJid;
  if (!isGroupJid(group)) {
    await ctx.reply(formatFooterMessage('Konteks Tidak Sesuai', ['• Tag peran hanya dapat dipakai di dalam grup.']), { mentions: [] });
    return;
  }
  // Nama peran bisa multi-kata: coba slug terpanjang yang cocok dari awal.
  let definition: RoleDefinitionEntry | undefined;
  let consumed = 0;
  if (roleService.findRoleByNameOrSlug) {
    for (let take = Math.min(ctx.args.length, 4); take >= 1; take--) {
      const candidate = ctx.args.slice(0, take).join(' ');
      const found = await roleService.findRoleByNameOrSlug(candidate);
      if (found) {
        definition = found;
        consumed = take;
        break;
      }
    }
  }
  if (!definition) {
    await ctx.reply(
      formatFooterMessage('Peran Tidak Dikenal', [
        `• Penggunaan : ${ctx.prefix}tag <peran> [pesan]`,
        `• Lihat peran: ${ctx.prefix}role list`,
      ]),
      { mentions: [] },
    );
    return;
  }
  const roleKey = definition.roleKey;
  const rawMessage = ctx.args.slice(consumed).join(' ').trim().slice(0, 500);
  const cleanMessage = rawMessage.replace(/@\d{5,}/g, '').replace(/\s+/g, ' ').trim();
  // Tag dikirim atas nama bot: jangan jadi relay link/toxic lolos automod.
  if (cleanMessage && (evaluateMessageLinks(cleanMessage).hasForbiddenLinks || isToxicText(cleanMessage))) {
    await ctx.reply(
      formatFooterMessage('Pesan Tag Ditolak', ['• Pesan tag tidak boleh mengandung link atau kata kasar.']),
      { mentions: [] },
    );
    return;
  }

  const { metadata, groupKind, actorSubject, isWaAdmin } = await resolveActorContext(ctx, roleService);
  if (!metadata) {
    await ctx.reply(formatFooterMessage('Gagal Memuat Grup', ['• Metadata grup tidak tersedia saat ini.']), { mentions: [] });
    return;
  }
  const isStaff = actorSubject.isOwner || actorSubject.oocRank >= 60 || isWaAdmin;

  // Realm: role IC hanya di grup RP; role OOC tidak di grup RP murni bila
  // jenis grup diketahui. Grup tak terdaftar: OOC boleh, IC ditolak.
  const kind = (groupKind ?? '').toLowerCase();
  if (definition.realm === 'ic' && kind !== 'rp') {
    await ctx.reply(formatFooterMessage('Realm Tidak Sesuai', [`• Peran ${roleLabel(roleKey, definition.displayName)} adalah peran IC, hanya dapat di-tag di grup RP.`]), { mentions: [] });
    return;
  }
  if (definition.realm === 'ooc' && kind === 'rp' && definition.isCustom) {
    await ctx.reply(formatFooterMessage('Realm Tidak Sesuai', [`• Peran ${roleLabel(roleKey, definition.displayName)} adalah peran OOC, tidak dapat di-tag di grup RP.`]), { mentions: [] });
    return;
  }

  // Kumpulkan member ber-role yang ada di grup ini.
  const participants = metadata.participants ?? [];
  let memberJids: string[] = [];
  if (roleKey === 'allystarian') {
    memberJids = participants.map((p) => bareJid(p.jid));
  } else if (roleKey === 'administrator') {
    memberJids = participants.filter((p) => isParticipantWaAdmin(p, metadata.ownerJid)).map((p) => bareJid(p.jid));
    if (metadata.ownerJid) memberJids.push(bareJid(metadata.ownerJid));
  } else if (roleKey === 'owner') {
    const owners = new Set<string>();
    for (const p of participants) {
      const subject = await roleService.resolveSubject(p.jid, { groupJid: group });
      if (subject.isOwner) owners.add(bareJid(p.jid));
    }
    memberJids = [...owners];
  } else {
    const granted = await roleService.listRoleMembers(roleKey);
    const grantedAliasSets: AliasSet[] = [];
    for (const memberId of granted) {
      grantedAliasSets.push(buildAliasSet(await resolveIdentityStrings(roleService, memberId)));
    }
    for (const p of participants) {
      if (grantedAliasSets.some((aliases) => matchesAliasSet(p.jid, aliases))) {
        memberJids.push(bareJid(p.jid));
      }
    }
  }
  // Dedupe, keluarkan pengirim.
  const seen = new Set<string>();
  memberJids = memberJids.filter((jid) => {
    const key = jid.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return !isSameJid(jid, ctx.message.senderJid);
  });

  // Opt-out selalu dihormati.
  let skippedOptOut = 0;
  if (roleService.isMentionOptedOut && memberJids.length > 0) {
    const kept: string[] = [];
    for (const jid of memberJids) {
      if (await roleService.isMentionOptedOut(jid)) skippedOptOut++;
      else kept.push(jid);
    }
    memberJids = kept;
  }

  if (memberJids.length === 0) {
    await ctx.reply(
      formatFooterMessage('Tidak Ada Anggota', [
        `• Tidak ada anggota berperan ${definition.displayName ?? roleKey} di grup ini${skippedOptOut ? ` (${skippedOptOut} menolak di-tag)` : ''}.`,
      ]),
      { mentions: [] },
    );
    return;
  }

  const largeRole = memberJids.length > 25;
  if ((!definition.isMentionable || largeRole) && !isStaff) {
    await ctx.reply(
      formatFooterMessage('Akses Ditolak', [
        largeRole
          ? `• Peran ${roleKey} besar (${memberJids.length} anggota di grup ini); hanya staff yang dapat men-tag.`
          : `• Peran ${roleLabel(roleKey, definition.displayName)} tidak bisa di-tag member; hanya pengurus yang dapat men-tag.`,
      ]),
      { mentions: [] },
    );
    return;
  }
  if (definition.isMentionable && !isStaff && actorSubject.oocRank < (definition.mentionMinOocRank ?? 20)) {
    await ctx.reply(formatFooterMessage('Akses Ditolak', [`• Rank kamu belum cukup untuk men-tag peran ${roleKey}.`]), { mentions: [] });
    return;
  }

  // Cooldown atomik sebelum kirim; rollback bila kirim gagal.
  const now = Date.now();
  const cooldownKey = `${group}:${roleKey}`;
  const cooldownMs = Math.max(60, definition.mentionCooldownSec ?? 600) * 1000;
  const until = tagCooldownUntil.get(cooldownKey) ?? 0;
  const userUntil = tagUserCooldownUntil.get(ctx.message.senderJid) ?? 0;
  if (now < until || now < userUntil) {
    const waitSec = Math.ceil((Math.max(until, userUntil) - now) / 1000);
    await ctx.reply(formatFooterMessage('Tag Terlalu Cepat', [`• Sabar ya, tag peran ${roleKey} bisa lagi dalam ${waitSec} detik.`]), { mentions: [] });
    return;
  }
  tagCooldownUntil.set(cooldownKey, now + cooldownMs);
  tagUserCooldownUntil.set(ctx.message.senderJid, now + 60_000);

  const label = `${definition.emoji ? `${definition.emoji} ` : ''}${definition.displayName ?? roleKey}`;
  try {
    const chunks: string[][] = [];
    for (let i = 0; i < memberJids.length; i += 100) chunks.push(memberJids.slice(i, i + 100));
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const header = i === 0
        ? `📣 *${label}*${cleanMessage ? `\n${cleanMessage}` : ''}`
        : `📣 *${label}* (lanjutan)`;
      const body = largeRole
        ? `${header}\n(${memberJids.length} anggota di-tag${skippedOptOut ? `, ${skippedOptOut} menolak` : ''})`
        : `${header}\n${chunk.map((jid) => `@${normalizeDigits(extractUserPart(jid))}`).join(' ')}`;
      await ctx.reply(body, { mentions: chunk });
    }
  } catch (err) {
    tagCooldownUntil.delete(cooldownKey);
    tagUserCooldownUntil.delete(ctx.message.senderJid);
    throw err;
  }
  try {
    await roleService.recordRoleAdminAudit?.(ctx.message.senderJid, 'tag', roleKey, {
      groupJid: group,
      ...(groupKind !== undefined ? { groupKind } : {}),
      reason: `${memberJids.length} mentions`,
    });
  } catch {
    // audit best-effort
  }
}

function getRoleService(
  ctx: CommandContext,
  fallbackServices: ServiceRegistry,
): RoleServiceApi | undefined {
  if (ctx.services.has('roles')) {
    return ctx.services.get<RoleServiceApi>('roles');
  }
  if (fallbackServices.has('roles')) {
    return fallbackServices.get<RoleServiceApi>('roles');
  }
  return undefined;
}

const rolesPluginImpl: Plugin = {
  name: 'roles',
  version: '1.0.0',
  load(context: PluginContext): void {
    const withRoleService = (
      handler: (ctx: CommandContext, roleService: RoleServiceApi) => Promise<void>,
    ) => async (ctx: CommandContext): Promise<void> => {
      const roleService = getRoleService(ctx, context.services);
      if (!roleService || !ctx.message.senderJid) {
        await ctx.reply(
          formatFooterMessage('Layanan Tidak Tersedia', ['• Layanan peran sedang tidak aktif.']),
          { mentions: [] },
        );
        return;
      }
      await handler(ctx, roleService);
    };

    context.commands.register({
      name: 'createrole',
      aliases: ['buatrole', 'addrole'],
      description: 'Buat peran kustom (Moderator/Owner): !createrole <nama> [emoji=..] [mentionable=on|off] [realm=ooc|ic] [rank=0-59]',
      category: 'community',
      cooldownMs: 3000,
      handler: withRoleService((ctx, roleService) => handleCreateRoleCommand(ctx, roleService, context.services)),
    });
    context.commands.register({
      name: 'deleterole',
      aliases: ['hapusrole', 'delrole'],
      description: 'Hapus peran kustom (Moderator/Owner)',
      category: 'community',
      cooldownMs: 3000,
      handler: withRoleService((ctx, roleService) => handleDeleteRoleCommand(ctx, roleService)),
    });
    context.commands.register({
      name: 'tag',
      aliases: ['tagrole'],
      description: 'Mention anggota berperan tertentu di grup ini: !tag <peran> [pesan]',
      category: 'community',
      cooldownMs: 5000,
      handler: withRoleService((ctx, roleService) => handleTagCommand(ctx, roleService)),
    });
    context.commands.register({
      name: 'tagoptout',
      description: 'Tolak/terima mention dari tag peran: !tagoptout <on|off|status>',
      category: 'community',
      cooldownMs: 3000,
      handler: withRoleService((ctx, roleService) => handleTagOptOutCommand(ctx, roleService)),
    });

    context.commands.register({
      name: 'role',
      aliases: ['roles', 'peran'],
      description: 'Melihat dan mengelola peran OOC, IC, serta hak akses komunitas',
      category: 'community',
      cooldownMs: 3000,
      handler: async (ctx: CommandContext): Promise<void> => {
        const subcommand = ctx.args[0]?.trim().toLowerCase() ?? '';
        if (
          !subcommand ||
          subcommand === 'help' ||
          subcommand === 'bantuan' ||
          subcommand === '?'
        ) {
          await ctx.reply(buildHelpText(ctx.prefix), { mentions: [] });
          return;
        }

        const roleService = getRoleService(ctx, context.services);
        if (!roleService) {
          await ctx.reply(
            formatFooterMessage('Layanan Tidak Tersedia', [
              '• Layanan peran sedang tidak aktif. Silakan coba beberapa saat lagi.',
            ]),
            { mentions: [] },
          );
          return;
        }

        const { senderJid, remoteJid } = ctx.message;
        if (!senderJid) return;
        const [metadata, groupKind, actorIdentity] = await Promise.all([
          fetchGroupMetadataSafe(ctx, remoteJid),
          fetchGroupKindSafe(ctx.services, remoteJid, ctx.logger),
          resolveIdentityStrings(roleService, senderJid),
        ]);

        const actorAliases = buildAliasSet(actorIdentity);

        switch (subcommand) {
          case 'info':
            await handleInfoCommand(ctx, roleService, actorAliases, metadata, groupKind);
            return;
          case 'list':
            await handleListCommand(ctx, roleService, actorAliases, metadata, groupKind);
            return;
          case 'grant':
            await handleMutationCommand(
              ctx,
              'grant',
              roleService,
              actorAliases,
              metadata,
              groupKind,
            );
            return;
          case 'revoke':
            await handleMutationCommand(
              ctx,
              'revoke',
              roleService,
              actorAliases,
              metadata,
              groupKind,
            );
            return;
          case 'audit':
            await handleAuditCommand(ctx, roleService, actorAliases, metadata, groupKind);
            return;
          case 'create':
            await handleCreateRoleCommand({ ...ctx, args: ctx.args.slice(1) }, roleService, context.services);
            return;
          case 'delete':
            await handleDeleteRoleCommand({ ...ctx, args: ctx.args.slice(1) }, roleService);
            return;
          case 'tag':
            await handleTagCommand({ ...ctx, args: ctx.args.slice(1) }, roleService);
            return;
          default:
            await ctx.reply(
              formatFooterMessage('Subperintah Tidak Dikenal', [
                `• Subperintah "${subcommand}" tidak tersedia.`,
                `• Ketik ${ctx.prefix}role untuk melihat daftar perintah.`,
              ]),
              { mentions: [] },
            );
        }
      },
    });
  },
};

export const rolesPlugin = rolesPluginImpl as unknown as FrameworkPlugin;
export default rolesPlugin;
