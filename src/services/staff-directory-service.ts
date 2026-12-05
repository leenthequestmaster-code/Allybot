// staff-directory-service.ts — Direktori staff Allyssea + nama panggilan
// member terkonfirmasi (integrasi direktori staff, 2026-12-04).
//
// Data: src/data/staff-directory.public.json (38 staff, digenerate dari
// CSV bagan kanon) + src/data/member-nicknames.public.json (8 tinggi
// Guide + 10 Pillar publikasi_aman di output; sumber Pillar 11).
// TIDAK ADA JID di file data —
// hanya 4 digit akhir (publik, dari bagan) sebagai kunci.
//
// Resolusi JID -> orang terjadi DI SERVER (resolveGroupMembers):
// cocokkan digit akhir JID telepon lewat group_members; 4 digit HARUS
// unik di grup itu, bila tabrakan jangan dipetakan + catat. JID tidak
// pernah masuk hasil tool.
// Nama/alias -> orang untuk tagging (resolveMentionTarget): kembalikan
// 4 digit akhir bila unik; pemetaan digit -> JID terjadi di agent
// service atas anggota grup itu, hasil tool hanya membawa token buram
// @tagN — JID/nomor tidak pernah masuk konteks model.
//
// ATURAN KERAS (di kode, bukan hanya prompt):
// 1. Istilah contextOnly (papa/mama/mom — sapaan kontekstual peran
//    keluarga RP) TIDAK PERNAH diresolusi jadi orang.
// 2. Alias yang dipakai >1 orang (mis. Alaric — Kaiser dan Charlie)
//    TIDAK PERNAH diresolusi unik — kembalikan "perlu klarifikasi".
// 3. LID (@lid) tidak punya digit telepon — tidak pernah diresolusi.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface StaffPerson {
  readonly digits: string
  readonly primaryName: string
  readonly aliases: readonly string[]
  readonly roles: readonly string[]
  readonly contextOnly: boolean
  readonly confidence: string
  readonly source: string
}

export interface NicknameEntry {
  readonly digits: string
  readonly group: string
  readonly nickname: string
  readonly confidence: string
  readonly source: string
}

export interface StaffDirectoryData {
  readonly contextOnlyTerms: readonly string[]
  readonly people: readonly StaffPerson[]
}

export interface NicknameDirectoryData {
  readonly entries: readonly NicknameEntry[]
}

export type LookupKind =
  | 'person'
  | 'role'
  | 'nickname'
  | 'ambiguous'
  | 'context_only'
  | 'not_found'

export interface PersonLookup {
  readonly found: true
  readonly kind: 'person'
  readonly primaryName: string
  readonly aliases: readonly string[]
  readonly roles: readonly string[]
  readonly confidence: string
  readonly source: string
}

export interface RoleLookup {
  readonly found: true
  readonly kind: 'role'
  readonly role: string
  readonly people: readonly {
    readonly primaryName: string
    readonly aliases: readonly string[]
    readonly roles: readonly string[]
    readonly confidence: string
    readonly source: string
  }[]
  readonly note?: string
}

export interface NicknameLookup {
  readonly found: true
  readonly kind: 'nickname'
  readonly nickname: string
  readonly group: string
  readonly confidence: string
  readonly source: string
}

export interface FailedLookup {
  readonly found: false
  readonly kind: 'ambiguous' | 'context_only' | 'not_found'
  readonly query: string
  readonly message: string
  readonly candidates?: readonly string[]
  readonly suggestions?: readonly string[]
}

export type LookupResult = PersonLookup | RoleLookup | NicknameLookup | FailedLookup

export type MentionTargetStatus =
  | 'unique'
  | 'ambiguous'
  | 'context_only'
  | 'role'
  | 'not_found'

export interface MentionTargetResolution {
  readonly status: MentionTargetStatus
  /** 4 digit akhir — hanya bila status 'unique'. */
  readonly digits?: string
  /** Nama tampilan untuk hasil tool — hanya bila status 'unique'. */
  readonly displayName?: string
  /** Jabatan pertama dari direktori — hanya bila status 'unique' dan orangnya staff. */
  readonly role?: string
}

export interface GroupMemberInput {
  readonly senderJid: string
  readonly pushName: string
}

export interface ResolvedGroupMember {
  readonly displayName: string
  readonly source: 'staff' | 'nickname' | 'push_name'
}

export interface ResolveGroupMembersResult {
  readonly members: readonly ResolvedGroupMember[]
  /** Digit 4 angka yang tabrakan di grup ini (tidak dipetakan). */
  readonly collisions: readonly string[]
}

type LoggerLike = { warn?: (obj: unknown, msg?: string) => void; info?: (obj: unknown, msg?: string) => void }

const DEFAULT_CONTEXT_ONLY_TERMS = ['papa', 'mama', 'mom'] as const

/** Alias peran yang umum dipakai member (bukan jabatan resmi). */
const ROLE_ALIASES: Readonly<Record<string, string>> = {
  cst: 'Community Support Team',
  guider: 'Community Support Team',
  'community support team': 'Community Support Team',
}

const CST_NOTE = 'Jadwal piket belum dipasang — ini daftar seluruh CST (9 orang).'

export function normalizePersonQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function phoneDigitsOfJid(jid: string): string | null {
  // Hanya JID telepon (@s.whatsapp.net) yang punya digit akhir nomor.
  // LID (@lid) adalah pengenal acak — digit akhirnya bukan nomor telepon.
  if (!jid.endsWith('@s.whatsapp.net')) return null
  const bare = jid.split('@')[0] ?? ''
  if (!/^\d+$/.test(bare) || bare.length < 4) return null
  return bare.slice(-4)
}

function groupMatches(entryGroup: string, groupName: string | undefined): boolean {
  if (!groupName) return true
  const needle = normalizePersonQuery(groupName)
  const group = entryGroup.toLowerCase()
  return group.includes(needle) || needle.includes(group)
}

function isStaffData(value: unknown): value is StaffDirectoryData {
  if (typeof value !== 'object' || value === null) return false
  const v = value as { people?: unknown; contextOnlyTerms?: unknown }
  return Array.isArray(v.people)
    && v.people.every((p) => typeof p === 'object' && p !== null
      && typeof (p as StaffPerson).digits === 'string'
      && typeof (p as StaffPerson).primaryName === 'string'
      && Array.isArray((p as StaffPerson).aliases)
      && Array.isArray((p as StaffPerson).roles))
    && (v.contextOnlyTerms === undefined || Array.isArray(v.contextOnlyTerms))
}

function isNicknameData(value: unknown): value is NicknameDirectoryData {
  if (typeof value !== 'object' || value === null) return false
  const v = value as { entries?: unknown }
  return Array.isArray(v.entries)
    && v.entries.every((e) => typeof e === 'object' && e !== null
      && typeof (e as NicknameEntry).digits === 'string'
      && typeof (e as NicknameEntry).group === 'string'
      && typeof (e as NicknameEntry).nickname === 'string')
}

function loadJsonFile<T>(path: string, guard: (v: unknown) => v is T, fallback: T, logger?: LoggerLike): T {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!guard(parsed)) {
      logger?.warn?.({ path }, 'staff directory: format JSON tidak valid, pakai data kosong')
      return fallback
    }
    return parsed
  } catch {
    logger?.warn?.({ path }, 'staff directory: JSON tidak bisa dimuat, pakai data kosong')
    return fallback
  }
}

export function loadDefaultStaffDirectory(logger?: LoggerLike): {
  staff: StaffDirectoryData
  nicknames: NicknameDirectoryData
} {
  const dir = dirname(fileURLToPath(import.meta.url))
  const staff = loadJsonFile(
    join(dir, '..', 'data', 'staff-directory.public.json'),
    isStaffData,
    { contextOnlyTerms: [...DEFAULT_CONTEXT_ONLY_TERMS], people: [] },
    logger,
  )
  const nicknames = loadJsonFile(
    join(dir, '..', 'data', 'member-nicknames.public.json'),
    isNicknameData,
    { entries: [] },
    logger,
  )
  return { staff, nicknames }
}

/**
 * Direktori staff + nickname. Logika murni atas data yang disuntik
 * (default: JSON publik di src/data) — bisa diuji tanpa DB/model.
 */
export class StaffDirectoryService {
  private readonly people: readonly StaffPerson[]
  private readonly contextOnlyTerms: ReadonlySet<string>
  private readonly nicknames: readonly NicknameEntry[]
  private readonly byDigits = new Map<string, StaffPerson>()
  /** alias ternormalisasi -> orang-orang yang memakainya. */
  private readonly byAlias = new Map<string, StaffPerson[]>()
  private readonly logger?: LoggerLike

  constructor(
    data: { staff?: StaffDirectoryData; nicknames?: NicknameDirectoryData } = {},
    logger?: LoggerLike,
  ) {
    const needsDefault = data.staff === undefined || data.nicknames === undefined
    const defaults = needsDefault ? loadDefaultStaffDirectory(logger) : null
    const staff = data.staff ?? defaults!.staff
    const nicks = data.nicknames ?? defaults!.nicknames
    this.logger = logger
    this.people = staff.people
    this.contextOnlyTerms = new Set(
      (staff.contextOnlyTerms.length > 0 ? staff.contextOnlyTerms : [...DEFAULT_CONTEXT_ONLY_TERMS])
        .map((t) => normalizePersonQuery(t)),
    )
    this.nicknames = nicks.entries
    for (const p of this.people) {
      if (!this.byDigits.has(p.digits)) this.byDigits.set(p.digits, p)
      const names = [p.primaryName, ...p.aliases]
      for (const n of names) {
        const key = normalizePersonQuery(n)
        if (!key) continue
        const list = this.byAlias.get(key) ?? []
        if (!list.includes(p)) list.push(p)
        this.byAlias.set(key, list)
      }
    }
  }

  get staffCount(): number {
    return this.people.length
  }

  get nicknameCount(): number {
    return this.nicknames.length
  }

  /** Semua orang di direktori (untuk tabel virtual `staff` query_database). */
  allPeople(): readonly StaffPerson[] {
    return this.people
  }

  listByRole(role: string): readonly StaffPerson[] {
    const needle = normalizePersonQuery(role)
    return this.people.filter((p) => p.roles.some((r) => normalizePersonQuery(r) === needle))
  }

  /** Alias yang dipakai >1 orang — tidak boleh diresolusi unik. */
  ambiguousAliases(): ReadonlyMap<string, readonly StaffPerson[]> {
    const out = new Map<string, readonly StaffPerson[]>()
    for (const [alias, persons] of this.byAlias.entries()) {
      if (persons.length > 1) out.set(alias, persons)
    }
    return out
  }

  /**
   * lookup_person (D4): cari orang dari nama / alias / 4 digit / jabatan.
   * Urutan: istilah contextOnly -> digit -> nama/alias staff persis ->
   * jabatan persis -> nickname terkonfirmasi -> jabatan awalan kata.
   * TIDAK PERNAH mengembalikan JID/nomor.
   */
  lookup(query: string, groupName?: string): LookupResult {
    const q = normalizePersonQuery(query)
    if (!q) {
      return { found: false, kind: 'not_found', query, message: 'Nama kosong — sebutkan nama, alias, 4 digit akhir, atau jabatan yang dicari.' }
    }
    // Aturan keras 1: sapaan kontekstual bukan nama orang.
    if (this.contextOnlyTerms.has(q)) {
      return {
        found: false,
        kind: 'context_only',
        query,
        message: `"${query.trim()}" bukan nama orang — itu sapaan kontekstual peran keluarga di RP. Tanyakan nama orangnya bila perlu.`,
      }
    }
    // Digit 4 angka: cocokkan ke staff dulu, lalu nickname grup itu.
    if (/^\d{4}$/.test(q)) {
      const person = this.byDigits.get(q)
      if (person) return toPersonLookup(person)
      const nick = this.nicknames.find((e) => e.digits === q && groupMatches(e.group, groupName))
      if (nick) {
        return { found: true, kind: 'nickname', nickname: nick.nickname, group: nick.group, confidence: nick.confidence, source: nick.source }
      }
      return {
        found: false, kind: 'not_found', query,
        message: `Tidak ditemukan orang dengan 4 digit akhir "${q}" di direktori. Cek ejaannya atau tanya Vallen.`,
      }
    }
    // Nama / alias staff DULU (cocok persis, tak peduli kapitalisasi):
    // nama orang lebih spesifik daripada jabatan. Dulu jabatan dicek
    // lebih dulu sehingga "Raka" tertelan menjadi "Archon of Sarakan"
    // sebelum alias Aratta sempat diperiksa (5 Des 2026).
    const staffMatches = this.byAlias.get(q) ?? []
    if (staffMatches.length === 1) return toPersonLookup(staffMatches[0]!)
    if (staffMatches.length > 1) {
      return {
        found: false,
        kind: 'ambiguous',
        query,
        message: `"${query.trim()}" dipakai lebih dari satu orang — perlu klarifikasi, jangan tebak.`,
        candidates: staffMatches.map((p) => p.primaryName),
      }
    }
    // Jabatan: cocok persis, atau alias peran (cst/guider).
    const roleHit = this.lookupRoleExact(q)
    if (roleHit) return roleHit
    // Fallback: nickname member terkonfirmasi (grup disaring bila disebut).
    const nickMatches = this.nicknames.filter(
      (e) => normalizePersonQuery(e.nickname) === q && groupMatches(e.group, groupName),
    )
    if (nickMatches.length === 1) {
      const nick = nickMatches[0]!
      return { found: true, kind: 'nickname', nickname: nick.nickname, group: nick.group, confidence: nick.confidence, source: nick.source }
    }
    if (nickMatches.length > 1) {
      return {
        found: false,
        kind: 'ambiguous',
        query,
        message: `"${query.trim()}" dipakai di lebih dari satu grup — sebutkan grupnya.`,
        candidates: nickMatches.map((e) => `${e.nickname} (${e.group})`),
      }
    }
    // Jabatan longgar: awalan kata saja (mis. "sara" -> Sarakan,
    // "astra" -> Astrentia). "raka"/"kana" BUKAN awalan kata
    // "sarakan" sehingga tidak lagi tertelan menjadi jabatan.
    const rolePrefixHit = this.lookupRoleWordPrefix(q)
    if (rolePrefixHit) return rolePrefixHit
    return {
      found: false,
      kind: 'not_found',
      query,
      message: `Tidak ditemukan "${query.trim()}" di direktori staff maupun mapping nama terkonfirmasi. Cek ejaannya atau tanya Vallen.`,
      suggestions: this.suggestNames(q),
    }
  }

  /**
   * Resolusi nama/alias/jabatan -> target mention (dipakai
   * resolve_group_mentions). Mengembalikan 4 digit akhir bila query
   * menunjuk SATU orang; bila tidak, status penolakan supaya tool bisa
   * menjelaskan tanpa menebak. Aturan keras yang sama seperti lookup():
   * contextOnly tidak pernah diresolusi, alias >1 orang tidak pernah
   * unik, jabatan (role) bukan orang. TIDAK PERNAH mengembalikan
   * JID/nomor — pemetaan digit -> JID terjadi di agent service atas
   * daftar anggota grup itu.
   */
  resolveMentionTarget(query: string, groupName?: string): MentionTargetResolution {
    const q = normalizePersonQuery(query)
    if (!q) return { status: 'not_found' }
    if (this.contextOnlyTerms.has(q)) return { status: 'context_only' }
    const found = this.lookup(query, groupName)
    if (found.found) {
      if (found.kind === 'person') {
        const person = this.people.find((p) => p.primaryName === found.primaryName)
        if (person) return { status: 'unique', digits: person.digits, displayName: person.primaryName, ...(person.roles[0] ? { role: person.roles[0] } : {}) }
        return { status: 'not_found' }
      }
      if (found.kind === 'nickname') {
        const nick = this.nicknames.find(
          (e) => normalizePersonQuery(e.nickname) === normalizePersonQuery(found.nickname)
            && groupMatches(e.group, groupName),
        )
        if (nick) {
          const person = this.people.find((p) => p.digits === nick.digits)
          return { status: 'unique', digits: nick.digits, displayName: nick.nickname, ...(person?.roles[0] ? { role: person.roles[0] } : {}) }
        }
        return { status: 'not_found' }
      }
      // kind 'role': jabatan menunjuk banyak orang — bukan target mention.
      return { status: 'role' }
    }
    if (found.kind === 'ambiguous') return { status: 'ambiguous' }
    if (found.kind === 'context_only') return { status: 'context_only' }
    // Pencocokan persis gagal: coba substring longgar atas nama/alias
    // staff (min 3 karakter). Tepat 1 orang -> unik, >1 -> ambigu,
    // 0 -> coba substring nickname terkonfirmasi.
    if (q.length >= 3) {
      const loosePersons: StaffPerson[] = []
      for (const p of this.people) {
        const names = [p.primaryName, ...p.aliases]
        if (names.some((n) => normalizePersonQuery(n).includes(q))) loosePersons.push(p)
      }
      const uniquePersons = [...new Set(loosePersons)]
      if (uniquePersons.length === 1) {
        const person = uniquePersons[0]!
        return { status: 'unique', digits: person.digits, displayName: person.primaryName, ...(person.roles[0] ? { role: person.roles[0] } : {}) }
      }
      if (uniquePersons.length > 1) return { status: 'ambiguous' }
      const looseNicks = this.nicknames.filter(
        (e) => normalizePersonQuery(e.nickname).includes(q) && groupMatches(e.group, groupName),
      )
      const looseDigits = [...new Set(looseNicks.map((e) => e.digits))]
      if (looseDigits.length === 1) {
        const nick = looseNicks[0]!
        return { status: 'unique', digits: nick.digits, displayName: nick.nickname }
      }
      if (looseDigits.length > 1) return { status: 'ambiguous' }
    }
    return { status: 'not_found' }
  }

  /** Semua nama jabatan: bentuk ternormalisasi -> nama tampil aslinya. */
  private allRoles(): { normalized: string; display: string }[] {
    const seen = new Map<string, string>()
    for (const p of this.people) {
      for (const r of p.roles) {
        const n = normalizePersonQuery(r)
        if (!seen.has(n)) seen.set(n, r)
      }
    }
    return [...seen.entries()].map(([normalized, display]) => ({ normalized, display }))
  }

  /** Bangun hasil RoleLookup untuk satu nama jabatan (tampil). */
  private roleLookupFor(roleName: string): RoleLookup | null {
    const people = this.listByRole(roleName)
    if (people.length === 0) return null
    return {
      found: true,
      kind: 'role',
      role: roleName,
      people: people.map((p) => ({
        primaryName: p.primaryName,
        aliases: p.aliases,
        roles: p.roles,
        confidence: p.confidence,
        source: p.source,
      })),
      ...(normalizePersonQuery(roleName) === 'community support team' ? { note: CST_NOTE } : {}),
    }
  }

  /** Jabatan cocok persis, atau alias peran (cst/guider). Tanpa substring. */
  private lookupRoleExact(q: string): RoleLookup | FailedLookup | null {
    const canonical = ROLE_ALIASES[q]
    if (canonical) return this.roleLookupFor(canonical)
    const hit = this.allRoles().find((r) => r.normalized === q)
    if (!hit) return null
    return this.roleLookupFor(hit.display)
  }

  /**
   * Jabatan longgar: q harus SAMA DENGAN satu kata jabatan atau AWALAN
   * dari satu kata (min 4 karakter). "sara" -> Sarakan, "astra" ->
   * Astrentia, "magi" -> Magi Astrentia. "raka"/"kana" bukan awalan kata
   * "sarakan" sehingga tidak lagi tertelan menjadi jabatan (5 Des 2026).
   */
  private lookupRoleWordPrefix(q: string): RoleLookup | FailedLookup | null {
    if (q.length < 4) return null
    const matched = this.allRoles().filter((r) =>
      r.normalized.split(/\s+/).some((word) => word === q || word.startsWith(q)),
    )
    if (matched.length === 0) return null
    if (matched.length === 1) return this.roleLookupFor(matched[0]!.display)
    return {
      found: false,
      kind: 'ambiguous',
      query: q,
      message: `"${q}" cocok dengan beberapa jabatan — sebutkan jabatan lengkapnya.`,
      candidates: matched.map((r) => r.display),
    }
  }

  private suggestNames(q: string): readonly string[] {
    const stem = q.slice(0, 3)
    if (stem.length < 3) return []
    const out: string[] = []
    for (const p of this.people) {
      const names = [p.primaryName, ...p.aliases]
      if (names.some((n) => normalizePersonQuery(n).startsWith(stem) || normalizePersonQuery(n).includes(q))) {
        out.push(p.primaryName)
      }
      if (out.length >= 3) break
    }
    return out
  }

  /**
   * Resolusi JID -> displayName untuk SATU grup (dipakai D3).
   * Staff dulu (nama utama), lalu nickname terkonfirmasi grup itu,
   * lalu push_name apa adanya. Digit harus unik di grup; tabrakan
   * tidak dipetakan dan dicatat. JID tidak pernah keluar dari sini.
   */
  resolveGroupMembers(
    members: readonly GroupMemberInput[],
    groupLabel?: string,
  ): ResolveGroupMembersResult {
    const digitCounts = new Map<string, number>()
    const digitsByIndex: (string | null)[] = members.map((m) => {
      const d = phoneDigitsOfJid(m.senderJid)
      if (d) digitCounts.set(d, (digitCounts.get(d) ?? 0) + 1)
      return d
    })
    const collisions = [...digitCounts.entries()]
      .filter(([, n]) => n > 1)
      .map(([d]) => d)
      .sort()
    if (collisions.length > 0) {
      this.logger?.warn?.(
        { tool: 'list_directory', collisions, group: groupLabel ?? null },
        'digit akhir tabrakan di grup — member terkait tidak dipetakan ke direktori',
      )
    }
    const resolved = members.map((m, i) => {
      const d = digitsByIndex[i]
      if (d && (digitCounts.get(d) ?? 0) === 1) {
        const person = this.byDigits.get(d)
        if (person) return { displayName: person.primaryName, source: 'staff' as const }
        const nick = this.nicknames.find((e) => e.digits === d && groupMatches(e.group, groupLabel))
        if (nick) return { displayName: nick.nickname, source: 'nickname' as const }
      }
      return { displayName: m.pushName, source: 'push_name' as const }
    })
    return { members: resolved, collisions }
  }
}

function toPersonLookup(p: StaffPerson): PersonLookup {
  return {
    found: true,
    kind: 'person',
    primaryName: p.primaryName,
    aliases: p.aliases,
    roles: p.roles,
    confidence: p.confidence,
    source: p.source,
  }
}

let defaultInstance: StaffDirectoryService | null = null

/** Singleton malas atas JSON publik (dipakai tool agent). */
export function getStaffDirectory(logger?: LoggerLike): StaffDirectoryService {
  if (!defaultInstance) defaultInstance = new StaffDirectoryService(undefined, logger)
  return defaultInstance
}
