// Session akun auto !amprem — persist JSON (survive restart).
// Satu user bisa punya banyak akun: Record<jid, StoredAccount[]>.
// Temp mail.tm (active:false) hidup 7 hari (retensi mail provider) untuk
// !am last/inbox; provider fallback temp 30 mnt. Verified (active:true)
// permanen untuk !am login/inbox/list.
// Kredensial (token + password mail.tm) dienkripsi AES-256-GCM di file;
// plaintext hanya di memori. Kunci: env AMPREM_MAIL_SECRET, atau file
// data/.amprem-mail.key (0600, dibuat otomatis). Password tidak pernah
// di-log / ditampilkan ke member.
// Migrasi otomatis dari format lama (single object per JID, v1.4) dan
// dari token plaintext lama (dienkripsi ulang saat persist berikutnya).

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'

const SESSIONS_PATH =
  process.env['AMPREM_SESSIONS_PATH'] ??
  resolve(process.cwd(), 'data/amprem_sessions.json')
const KEY_PATH =
  process.env['AMPREM_MAIL_KEY_PATH'] ??
  resolve(process.cwd(), 'data/.amprem-mail.key')
const TEMP_TTL_MS = 30 * 60 * 1000
export const MAILTM_TEMP_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function tempTtlMsFor(provider: string): number {
  return provider === 'mail.tm' ? MAILTM_TEMP_TTL_MS : TEMP_TTL_MS
}

// ── Enkripsi kredensial at-rest ─────────────────────────────────────────────
let cachedKey: Buffer | null = null
function encryptionKey(): Buffer {
  if (cachedKey) return cachedKey
  const envSecret = process.env['AMPREM_MAIL_SECRET']
  if (envSecret) {
    cachedKey = createHash('sha256').update(envSecret).digest()
    return cachedKey
  }
  try {
    if (existsSync(KEY_PATH)) {
      const hex = readFileSync(KEY_PATH, 'utf8').trim()
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedKey = Buffer.from(hex, 'hex')
        return cachedKey
      }
    }
  } catch {
    // jatuh ke generate di bawah
  }
  const key = randomBytes(32)
  try {
    mkdirSync(dirname(KEY_PATH), { recursive: true })
    writeFileSync(KEY_PATH, key.toString('hex'), { encoding: 'utf8', mode: 0o600 })
    chmodSync(KEY_PATH, 0o600)
  } catch {
    // best-effort: kunci sesi ini saja (restart = kredensial tak terbaca,
    // akun ditandai dari kegagalan dekripsi, bukan crash)
  }
  cachedKey = key
  return cachedKey
}

function encryptSecret(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('hex')).join(':')
}

function decryptSecret(payload: string): string | null {
  try {
    const parts = payload.split(':')
    if (parts.length !== 3) return null
    const [ivHex, tagHex, dataHex] = parts as [string, string, string]
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(ivHex, 'hex'),
    )
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
    return Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}

export interface StoredAccount {
  email: string
  token: string
  provider: string
  extra?: string
  // Password akun mail.tm (plaintext hanya di memori; di file terenkripsi
  // sebagai passwordEnc). Untuk login ulang inbox persisten.
  password?: string
  createdAt: number
  expiresAt?: number
  verifiedAt?: number
  active: boolean
  dead?: boolean
  deadAt?: number
  lastCheckedAt?: number
}

// Alias legacy — !am last pakai shape ini.
export type AutoSession = StoredAccount

const state: Record<string, StoredAccount[]> = {}
let dirty = false
let debounceTimer: NodeJS.Timeout | null = null

function schedulePersist(): void {
  if (debounceTimer) return
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    if (!dirty) return
    try {
      mkdirSync(dirname(SESSIONS_PATH), { recursive: true })
      writeFileSync(SESSIONS_PATH, JSON.stringify(serializeState(), null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      })
      try {
        chmodSync(SESSIONS_PATH, 0o600)
      } catch {
        // abaikan
      }
      dirty = false
    } catch {
      // best-effort
    }
  }, 500)
}

// Bentuk di file: token/password TIDAK plaintext.
function serializeState(): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {}
  for (const [jid, list] of Object.entries(state)) {
    out[jid] = list.map((a) => {
      const { token, password, ...rest } = a
      return {
        ...rest,
        tokenEnc: token ? encryptSecret(token) : undefined,
        passwordEnc: password ? encryptSecret(password) : undefined,
      }
    })
  }
  return out
}

function isValidAccount(a: unknown): a is StoredAccount {
  if (typeof a !== 'object' || a === null) return false
  const r = a as Record<string, unknown>
  return (
    typeof r['email'] === 'string' &&
    (typeof r['token'] === 'string' || typeof r['tokenEnc'] === 'string') &&
    typeof r['provider'] === 'string'
  )
}

// Dekripsi bentuk file -> bentuk memori. Token plaintext lama diterima
// (migrasi), lalu ditandai dirty agar persist berikutnya mengenkripsinya.
function hydrateAccount(raw: StoredAccount): StoredAccount {
  const r = raw as unknown as Record<string, unknown>
  const a: StoredAccount = { ...raw }
  const aRec = a as unknown as Record<string, unknown>
  if (typeof r['tokenEnc'] === 'string') {
    a.token = decryptSecret(r['tokenEnc']) ?? ''
    delete aRec['tokenEnc']
  } else if (typeof a.token === 'string' && a.token) {
    dirty = true // plaintext lama -> enkripsi ulang
  }
  if (typeof r['passwordEnc'] === 'string') {
    const pw = decryptSecret(r['passwordEnc'])
    if (pw) a.password = pw
    delete aRec['passwordEnc']
  }
  if (typeof a.token !== 'string') a.token = ''
  return a
}

// Hapus temp yang expired. Verified (active:true) permanen.
function prune(): void {
  const now = Date.now()
  for (const jid of Object.keys(state)) {
    const list = state[jid]
    if (!Array.isArray(list)) {
      delete state[jid]
      dirty = true
      continue
    }
    const kept = list.filter(
      (a) => a.active || !a.expiresAt || now <= a.expiresAt,
    )
    if (kept.length !== list.length) {
      dirty = true
      if (kept.length) state[jid] = kept
      else delete state[jid]
    }
  }
  if (dirty) schedulePersist()
}

export function restoreAutoSessions(): void {
  if (!existsSync(SESSIONS_PATH)) return
  try {
    const data = JSON.parse(readFileSync(SESSIONS_PATH, 'utf8')) as Record<
      string,
      unknown
    >
    for (const jid of Object.keys(data)) {
      const v = data[jid]
      if (Array.isArray(v)) {
        const valid = v.filter(isValidAccount).map((a) => ({
          ...hydrateAccount(a),
          active: a.active === true,
        }))
        if (valid.length) state[jid] = valid
      } else if (isValidAccount(v)) {
        // Migrasi format lama: single object → array, anggap temp.
        const now = Date.now()
        state[jid] = [
          {
            ...hydrateAccount(v),
            active: false,
            createdAt: typeof v.createdAt === 'number' ? v.createdAt : now,
            expiresAt:
              typeof v.expiresAt === 'number' ? v.expiresAt : now + TEMP_TTL_MS,
          },
        ]
      }
    }
  } catch {
    // corrupt — mulai fresh
  }
  prune()
}

// Simpan/update temp session untuk !am last. Upsert per email.
export function saveAutoSession(
  jid: string,
  s: {
    email: string
    token: string
    provider: string
    extra?: string
    password?: string
  },
): void {
  const now = Date.now()
  const list = state[jid] ?? []
  const idx = list.findIndex(
    (a) => a.email.toLowerCase() === s.email.toLowerCase() && !a.active,
  )
  const entry: StoredAccount = {
    ...s,
    createdAt: now,
    expiresAt: now + tempTtlMsFor(s.provider),
    active: false,
  }
  if (idx >= 0) list[idx] = entry
  else list.push(entry)
  state[jid] = list
  dirty = true
  schedulePersist()
}

// Session terbaru untuk !am last: temp non-expired, fallback ke verified.
export function getAutoSession(jid: string): AutoSession | null {
  const list = state[jid]
  if (!list || !list.length) return null
  const now = Date.now()
  const usable = list.filter((a) => a.active || !a.expiresAt || now <= a.expiresAt)
  if (!usable.length) {
    prune()
    return null
  }
  usable.sort((a, b) => b.createdAt - a.createdAt)
  return (usable[0] ?? null) as AutoSession | null
}

// Tandai verified — jadi permanen (hapus expiresAt).
export function markAccountVerified(jid: string, email: string): boolean {
  const list = state[jid]
  if (!list) return false
  const acc = list.find((a) => a.email.toLowerCase() === email.toLowerCase())
  if (!acc) return false
  acc.active = true
  acc.verifiedAt = Date.now()
  delete acc.expiresAt
  dirty = true
  schedulePersist()
  return true
}

// Hapus SATU temp entry (cleanup gagal/timeout). Verified tidak tersentuh.
export function removeTempSession(jid: string, email: string): void {
  const list = state[jid]
  if (!list) return
  const kept = list.filter(
    (a) => a.active || a.email.toLowerCase() !== email.toLowerCase(),
  )
  if (kept.length !== list.length) {
    dirty = true
    if (kept.length) state[jid] = kept
    else delete state[jid]
    schedulePersist()
  }
}

// Hapus semua temp milik user, verified tetap (legacy !am last cleanup).
export function clearAutoSession(jid: string): void {
  const list = state[jid]
  if (!list) return
  const kept = list.filter((a) => a.active)
  dirty = true
  if (kept.length) state[jid] = kept
  else delete state[jid]
  schedulePersist()
}

// Cari akun milik user (temp valid atau verified). Cross-user ditolak.
export function findAccount(jid: string, email: string): StoredAccount | null {
  const list = state[jid]
  if (!list) return null
  const now = Date.now()
  return (
    list.find(
      (a) =>
        a.email.toLowerCase() === email.toLowerCase() &&
        (a.active || !a.expiresAt || now <= a.expiresAt),
    ) ?? null
  )
}

export function listAccounts(jid: string): StoredAccount[] {
  const list = state[jid]
  if (!list) return []
  const now = Date.now()
  return list
    .filter((a) => a.active || !a.expiresAt || now <= a.expiresAt)
    .sort((a, b) => a.createdAt - b.createdAt)
}

// Hapus akun (temp maupun verified). Return true kalau ada yang dihapus.
// State "link login sudah dikirim" — anti re-extract pesan sama.
// Disimpan di memory saja (tidak persist): restart = reset, aman.
interface LoginSent {
  messageId: string
  sentAt: number
}

const loginSent: Record<string, Record<string, LoginSent>> = {}

const LOGIN_RESEND_MS = 5 * 60 * 1000

export function getLoginSent(jid: string, email: string): LoginSent | null {
  return loginSent[jid]?.[email.toLowerCase()] ?? null
}

// Return true kalau boleh kirim (belum pernah / sudah >5 mnt), sekaligus catat.
export function markLoginSent(jid: string, email: string, messageId: string): boolean {
  const now = Date.now()
  const prev = loginSent[jid]?.[email.toLowerCase()]
  if (prev && prev.messageId === messageId && now - prev.sentAt < LOGIN_RESEND_MS) {
    return false
  }
  if (!loginSent[jid]) loginSent[jid] = {}
  ;(loginSent[jid] as Record<string, LoginSent>)[email.toLowerCase()] = {
    messageId,
    sentAt: now,
  }
  return true
}

export function removeAccount(jid: string, email: string): boolean {
  const list = state[jid]
  if (!list) return false
  const kept = list.filter((a) => a.email.toLowerCase() !== email.toLowerCase())
  if (kept.length === list.length) return false
  dirty = true
  if (kept.length) state[jid] = kept
  else delete state[jid]
  schedulePersist()
  return true
}

// ── GC session mati ──────────────────────────────────────────────────────────
// Iterasi semua akun, cek hidup/mati via provider. Tandai dead, jangan hapus.

import { fetchJson, mailtmLogin } from './tempmail.js'

export interface GcResult {
  total: number
  alive: number
  dead: number
  skipped: number
  deadAccounts: Array<{ email: string; provider: string }>
}

async function checkAlive(a: StoredAccount): Promise<'alive' | 'dead' | 'skip'> {
  try {
    if (a.provider === 'mail.tm') {
      // JWT kedaluwarsa bukan berarti akun mati — login ulang dulu.
      if (a.password) {
        try {
          a.token = await mailtmLogin(a.email, a.password)
          dirty = true
          return 'alive'
        } catch (err) {
          const status = (err as { status?: number }).status
          return status === 401 || status === 404 ? 'dead' : 'skip'
        }
      }
      if (!a.token) return 'skip'
      const r = await fetchJson('https://api.mail.tm/messages', {
        headers: { Authorization: `Bearer ${a.token}` },
      })
      if (r.status === 200) return 'alive'
      return r.status === 401 || r.status === 404 ? 'dead' : 'skip'
    }
    if (a.provider === 'mailboxtemp') {
      if (!a.token) return 'skip'
      const enc = encodeURIComponent(a.token)
      const r = await fetchJson(`https://mailboxtemp.com/api/inbox/${enc}/emails`)
      if (r.status === 200) return 'alive'
      return r.status === 404 || r.status === 410 ? 'dead' : 'skip'
    }
    // tempmail.lol
    if (!a.token) return 'skip'
    const r = await fetchJson(
      `https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(a.token)}`,
      { headers: { 'User-Agent': 'TempMailJS/4.4.0' } },
    )
    if (r.status === 200) return 'alive'
    if (r.status === 404 || r.status === 401) return 'dead'
    const rec = r.json as { expired?: boolean } | null
    return rec?.expired ? 'dead' : 'skip'
  } catch {
    return 'skip'
  }
}

export async function runGc(): Promise<GcResult> {
  let total = 0
  let alive = 0
  let dead = 0
  let skipped = 0
  const deadAccounts: Array<{ email: string; provider: string }> = []

  for (const jid of Object.keys(state)) {
    const list = state[jid]
    if (!Array.isArray(list)) continue
    for (const a of list) {
      total++
      // Skip yang sudah ditandai mati — jangan probe ulang tiap hari.
      if (a.dead) {
        dead++
        deadAccounts.push({ email: a.email, provider: a.provider })
        continue
      }
      const verdict = await checkAlive(a)
      if (verdict === 'alive') {
        alive++
        a.lastCheckedAt = Date.now()
        dirty = true
      } else if (verdict === 'dead') {
        dead++
        a.dead = true
        a.deadAt = Date.now()
        deadAccounts.push({ email: a.email, provider: a.provider })
        dirty = true
      } else {
        skipped++
      }
    }
  }
  if (dirty) schedulePersist()
  return { total, alive, dead, skipped, deadAccounts }
}
