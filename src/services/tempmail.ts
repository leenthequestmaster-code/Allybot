// Adapter inbox email sementara untuk mode auto !amprem.
// Chain pembuatan: mail.tm (persisten, akun+password, mail 7 hari)
// -> tempmail.lol (v2 API, token privat, retensi pendek).
// mailboxtemp TIDAK lagi dipakai membuat inbox baru: inbox-nya publik
// (siapa pun yang tahu alamat bisa membaca) — tidak aman untuk magic
// link. Baca akun lama mailboxtemp tetap didukung.
// Semua network call: timeout 15s + retry 1x untuk network error.
// Polling tempmail.lol: baca penuh via ?token= (tanpa /auth/), list sering
// kosong walau pesan ada (eventual consistency di sisi provider).

import { randomBytes } from 'crypto'

export interface TempInbox {
  email: string
  token: string
  provider: 'mail.tm' | 'mailboxtemp' | 'tempmail.lol'
  extra?: string
  // Hanya mail.tm: password akun, untuk login ulang saat JWT kedaluwarsa
  // (inbox persisten). JANGAN pernah di-log / ditampilkan ke member.
  password?: string
}

// Mail di mail.tm disimpan provider maks 7 hari sejak diterima.
export const MAILTM_RETENTION_DAYS = 7

export interface FoundLink {
  link: string
  subject: string
  rawPreview?: string
}

export interface WaitOpts {
  timeoutMs?: number
  pollIntervalMs?: number
  onPoll?: (info: PollInfo) => void
}

export interface PollInfo {
  provider: string
  poll: number
  httpStatus: number
  count: number
  firstSubject: string
  firstFrom: string
  bodyHead: string
  matched: boolean
}

export interface InboxMessage {
  msgId: string
  from: string
  subject: string
  body: string
  html: string
  date?: string
  ts: number
}

const FETCH_TIMEOUT_MS = 15000

export async function fetchJson(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      // non-JSON — biarin null
    }
    return { status: res.status, json: body }
  } finally {
    clearTimeout(timer)
  }
}

// Retry 1x untuk network error/timeout. HTTP 4xx/5xx return langsung.
async function fetchJsonRetry(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; json: unknown }> {
  try {
    return await fetchJson(url, init)
  } catch {
    return await fetchJson(url, init)
  }
}

// Cache link per message ID — !am login berkali-kali untuk inbox sama
// kirim cached, tidak re-extract dan tidak hit provider lagi.
const linkCache = new Map<string, string[]>()

export function getCachedLinks(msgId: string): string[] | null {
  const v = linkCache.get(msgId)
  return v ? [...v] : null
}

export function setCachedLinks(msgId: string, links: string[]): void {
  linkCache.set(msgId, [...links])
  // Batasi 200 entry biar tidak bocor memori.
  if (linkCache.size > 200) {
    const first = linkCache.keys().next()
    if (!first.done && first.value) linkCache.delete(first.value)
  }
}

// ── Ekstraksi link verifikasi ────────────────────────────────────────────────
// Pure regex, zero network call. Link RAW apa adanya — tanpa decode/encode
// ulang, tanpa fetch/HEAD/redirect-follow. oobCode single-use: JANGAN fetch.

const VERIFY_URL_RE =
  /https?:\/\/\S*(?:verify|auth|confirm|activate|login|firebaseapp\.com|continueUrl|oobCode)[^\s'"<>]*/i
export function extractVerificationLink(
  ...parts: Array<string | null | undefined>
): string | null {
  const texts = parts.filter(
    (p): p is string => typeof p === 'string' && p.length > 0,
  )
  // Link RAW apa adanya — tanpa decode/encode ulang, tanpa network call.
  // Firebase __/auth/links?link=... adalah wrapper; user klik → Firebase
  // yang handle redirect + validasi. oobCode single-use: JANGAN fetch.
  const cands: string[] = []
  for (const t of texts) {
    const all = t.match(
      new RegExp(VERIFY_URL_RE.source, VERIFY_URL_RE.flags + 'g'),
    )
    if (all) for (const u of all) cands.push(u)
  }
  if (!cands.length) return null
  // Outer Firebase wrapper dulu (paling lengkap param-nya).
  cands.sort((a, b) => {
    const af = a.includes('firebaseapp.com/__/auth/links') ? 0 : 1
    const bf = b.includes('firebaseapp.com/__/auth/links') ? 0 : 1
    if (af !== bf) return af - bf
    return b.length - a.length
  })
  return (cands[0] ?? null) as string | null
}


// Ekstrak kode verifikasi numerik (4-8 digit) dari isi email.
// Hanya pola berkonteks kata kode/otp/verifikasi atau baris digit tunggal
// 6 angka — angka acak (tahun, harga) tidak diambil.
export function extractVerificationCode(
  ...parts: Array<string | null | undefined>
): string | null {
  for (const t of parts) {
    if (typeof t !== 'string' || !t.length) continue
    const ctx = t.match(
      /(?:kode|code|otp|verifikasi|verification|pin)[^0-9]{0,40}(\d{4,8})\b/i,
    )
    if (ctx?.[1]) return ctx[1]
    const line = t.match(/^\s*(\d{6})\s*$/m)
    if (line?.[1]) return line[1]
  }
  return null
}

// ── Poll loop generik ────────────────────────────────────────────────────────

interface StepResult {
  done: FoundLink | null
  rateLimited: boolean
  stop: boolean
  httpStatus: number
  count: number
  firstSubject: string
  firstFrom: string
  bodyHead: string
  matched: boolean
}

async function pollLoop(
  provider: string,
  opts: WaitOpts,
  step: () => Promise<StepResult>,
): Promise<FoundLink | null> {
  const timeoutMs = opts.timeoutMs ?? 60000
  const base = opts.pollIntervalMs ?? 2000
  let interval = base
  let poll = 0
  const t0 = Date.now()

  while (Date.now() - t0 < timeoutMs) {
    poll++
    let s: StepResult
    try {
      s = await step()
    } catch {
      s = {
        done: null, rateLimited: false, stop: false,
        httpStatus: -1, count: -1, firstSubject: '', firstFrom: '',
        bodyHead: '', matched: false,
      }
    }
    if (opts.onPoll) {
      try {
        opts.onPoll({
          provider, poll,
          httpStatus: s.httpStatus, count: s.count,
          firstSubject: s.firstSubject, firstFrom: s.firstFrom,
          bodyHead: s.bodyHead.slice(0, 100), matched: s.matched,
        })
      } catch {
        // callback log jangan ganggu loop
      }
    }
    if (s.done) return s.done
    if (s.stop) return null
    interval = s.rateLimited ? Math.min(interval * 1.5, 15000) : base

    const remaining = timeoutMs - (Date.now() - t0)
    if (remaining <= 0) break
    await new Promise((r) => setTimeout(r, Math.min(interval, remaining)))
  }
  return null
}

// ── Provider 1: mail.tm ─────────────────────────────────────────────────────
// POST /accounts {address, password} -> POST /token -> Bearer JWT.
// Domain dibaca dari GET /domains (jangan hardcode).

async function mailtmCreate(): Promise<TempInbox> {
  const d = await fetchJsonRetry('https://api.mail.tm/domains')
  const rec = d.json as { 'hydra:member'?: Array<{ isActive?: boolean; domain?: string }> }
  const active = (rec?.['hydra:member'] ?? []).find((x) => x?.isActive && x?.domain)
  if (!active?.domain) throw new Error('mail.tm: no active domain')

  const email = `am${randomBytes(6).toString('hex')}@${active.domain}`
  const password = randomBytes(12).toString('hex')
  const payload = JSON.stringify({ address: email, password })

  const acc = await fetchJsonRetry('https://api.mail.tm/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  })
  if (acc.status !== 200 && acc.status !== 201) {
    throw new Error(`mail.tm create account: ${acc.status}`)
  }

  const tok = await fetchJsonRetry('https://api.mail.tm/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  })
  const tokRec = tok.json as { token?: string } | null
  if (!tokRec?.token) throw new Error('mail.tm: no token')

  const accRec = acc.json as { id?: string } | null
  return { email, token: tokRec.token, provider: 'mail.tm', extra: accRec?.id, password }
}

// Login ulang mail.tm dengan alamat+password -> JWT baru.
// Throw dengan .status HTTP bila ditolak (401/404 = akun mati).
export async function mailtmLogin(email: string, password: string): Promise<string> {
  const tok = await fetchJsonRetry('https://api.mail.tm/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address: email, password }),
  })
  const rec = tok.json as { token?: string } | null
  if (!rec?.token) {
    throw Object.assign(new Error(`mail.tm login: ${tok.status}`), {
      status: tok.status,
    })
  }
  return rec.token
}

async function mailtmWait(
  inbox: TempInbox,
  opts: WaitOpts,
): Promise<FoundLink | null> {
  let token = inbox.token
  let auth = { Authorization: `Bearer ${token}` }
  return pollLoop('mail.tm', opts, async () => {
    const blank = {
      done: null, rateLimited: false, stop: false,
      httpStatus: -1, count: 0, firstSubject: '', firstFrom: '',
      bodyHead: '', matched: false,
    }
    let r = await fetchJsonRetry('https://api.mail.tm/messages', { headers: auth })
    if (r.status === 401 && inbox.password) {
      try {
        token = await mailtmLogin(inbox.email, inbox.password)
        auth = { Authorization: `Bearer ${token}` }
        r = await fetchJsonRetry('https://api.mail.tm/messages', { headers: auth })
      } catch {
        return { ...blank, httpStatus: 401, stop: true }
      }
    }
    blank.httpStatus = r.status
    if (r.status === 429) return { ...blank, rateLimited: true }
    const rec = r.json as { 'hydra:member'?: Array<{ id?: string }> } | null
    const members = rec?.['hydra:member'] ?? []
    blank.count = members.length
    for (const m of members) {
      if (!m?.id) continue
      const d = await fetchJsonRetry(`https://api.mail.tm/messages/${m.id}`, {
        headers: auth,
      })
      const msg = d.json as {
        from?: { address?: string }
        subject?: string
        text?: string
        html?: string[] | string
      } | null
      const from = msg?.from?.address ?? ''
      const subject = msg?.subject ?? ''
      const html = Array.isArray(msg?.html) ? msg.html.join('\n') : (msg?.html ?? '')
      const text = msg?.text ?? ''
      if (!blank.firstSubject) {
        blank.firstSubject = subject
        blank.firstFrom = from
        blank.bodyHead = text || html
      }
      const link = extractVerificationLink(subject, from, text, html)
      if (link) {
        return {
          ...blank, matched: true,
          done: { link, subject, rawPreview: (subject + '\n' + (text || html)).slice(0, 500) },
        }
      }
    }
    return blank
  })
}

export async function mailtmReadAll(token: string): Promise<InboxMessage[]> {
  const auth = { Authorization: `Bearer ${token}` }
  const out: InboxMessage[] = []
  const r = await fetchJsonRetry('https://api.mail.tm/messages', { headers: auth })
  if (r.status === 401 || r.status === 404) {
    throw Object.assign(new Error(`mail.tm read: ${r.status}`), { status: r.status })
  }
  const rec = r.json as { 'hydra:member'?: Array<{ id?: string }> } | null
  for (const m of rec?.['hydra:member'] ?? []) {
    if (!m?.id) continue
    const d = await fetchJsonRetry(`https://api.mail.tm/messages/${m.id}`, {
      headers: auth,
    })
    const msg = d.json as {
      from?: { address?: string }
      subject?: string
      text?: string
      html?: string[] | string
      createdAt?: string
    } | null
    const html = Array.isArray(msg?.html) ? msg.html.join('\n') : (msg?.html ?? '')
    const ts = msg?.createdAt ? Date.parse(msg.createdAt) || 0 : 0
    out.push({
      msgId: `mailtm:${m.id ?? ts}`, ts,
      from: msg?.from?.address ?? '',
      subject: msg?.subject ?? '',
      body: msg?.text ?? '',
      html,
      date: msg?.createdAt,
    })
  }
  return out
}

// ── Provider 2: mailboxtemp ─────────────────────────────────────────────────
// POST /api/inbox/generate {tier:free} -> {address}.
// Poll: GET /api/inbox/{address}/emails. Inbox expire otomatis (+10 mnt).


interface MbtEmail {
  id?: string
  subject?: string
  from?: string
  sender?: string
  body?: string
  text?: string
  html?: string
  date?: string
  createdAt?: string
}

function mbtNormalize(e: Record<string, unknown>): MbtEmail {
  return {
    id: typeof e['id'] === 'string' ? (e['id'] as string) : undefined,
    subject: typeof e['subject'] === 'string' ? (e['subject'] as string) : '',
    from:
      typeof e['from'] === 'string'
        ? (e['from'] as string)
        : typeof e['sender'] === 'string'
          ? (e['sender'] as string)
          : '',
    body:
      typeof e['body'] === 'string'
        ? (e['body'] as string)
        : typeof e['text'] === 'string'
          ? (e['text'] as string)
          : '',
    html: typeof e['html'] === 'string' ? (e['html'] as string) : '',
    date:
      typeof e['date'] === 'string'
        ? (e['date'] as string)
        : typeof e['createdAt'] === 'string'
          ? (e['createdAt'] as string)
          : undefined,
  }
}

async function mbtWait(
  address: string,
  opts: WaitOpts,
): Promise<FoundLink | null> {
  const enc = encodeURIComponent(address)
  return pollLoop('mailboxtemp', opts, async () => {
    const blank = {
      done: null, rateLimited: false, stop: false,
      httpStatus: -1, count: 0, firstSubject: '', firstFrom: '',
      bodyHead: '', matched: false,
    }
    const r = await fetchJsonRetry(`https://mailboxtemp.com/api/inbox/${enc}/emails`)
    blank.httpStatus = r.status
    if (r.status === 429) return { ...blank, rateLimited: true }
    const rec = r.json as { emails?: Array<Record<string, unknown>> } | null
    const emails = (rec?.emails ?? []).map(mbtNormalize)
    blank.count = emails.length
    for (const e of emails) {
      let { subject, from, body, html } = e
      subject = subject ?? ''
      from = from ?? ''
      body = body ?? ''
      html = html ?? ''

      // List tidak bawa body — fetch detail per pesan.
      if (!body && !html && e.id) {
        const d = await fetchJsonRetry(
          `https://mailboxtemp.com/api/email/${enc}/${encodeURIComponent(e.id)}`,
        )
        const em = ((d.json as { email?: Record<string, unknown> } | null)?.email ??
          d.json ?? {}) as Record<string, unknown>
        const n = mbtNormalize(em)
        if (n.subject) subject = n.subject
        if (n.from) from = n.from
        if (n.body) body = n.body
        if (n.html) html = n.html
      }

      if (!blank.firstSubject) {
        blank.firstSubject = subject
        blank.firstFrom = from
        blank.bodyHead = body || html
      }
      const link = extractVerificationLink(subject, from, body, html)
      if (link) {
        return {
          ...blank, matched: true,
          done: { link, subject, rawPreview: (subject + '\n' + (body || html)).slice(0, 500) },
        }
      }
    }
    return blank
  })
}

export async function mbtReadAll(address: string): Promise<InboxMessage[]> {
  const enc = encodeURIComponent(address)
  const out: InboxMessage[] = []
  const r = await fetchJsonRetry(`https://mailboxtemp.com/api/inbox/${enc}/emails`)
  const rec = r.json as { emails?: Array<Record<string, unknown>> } | null
  for (const raw of rec?.emails ?? []) {
    const e = mbtNormalize(raw)
    let { subject, from, body, html } = e
    let date = e.date
    if (!body && !html && e.id) {
      const d = await fetchJsonRetry(
        `https://mailboxtemp.com/api/email/${enc}/${encodeURIComponent(e.id)}`,
      )
      const em = ((d.json as { email?: Record<string, unknown> } | null)?.email ??
        d.json ?? {}) as Record<string, unknown>
      const n = mbtNormalize(em)
      if (n.subject) subject = n.subject
      if (n.from) from = n.from
      if (n.body) body = n.body
      if (n.html) html = n.html
      if (n.date) date = n.date
    }
    const ts = date ? Date.parse(date) || 0 : 0
    out.push({ msgId: `mbt:${e.id ?? ts}`, ts, from: from ?? '', subject: subject ?? '', body: body ?? '', html: html ?? '', date })
  }
  return out
}

// ── Provider 3: tempmail.lol (v2) ───────────────────────────────────────────
// POST /v2/inbox/create {} -> {address, token}.
// Poll: GET /v2/inbox?token= (FULL read — list & auth endpoint beda data,
// list /auth/ sering kosong walau pesan sudah ada).

const TML_UA = { 'User-Agent': 'TempMailJS/4.4.0' }

interface TmlEmail {
  from?: string
  subject?: string
  body?: string
  html?: string
  date?: string
}

function tmlNormalize(e: Record<string, unknown>): TmlEmail {
  const from =
    typeof e['from'] === 'string'
      ? (e['from'] as string)
      : typeof (e['from'] as { address?: unknown } | null)?.address === 'string'
        ? ((e['from'] as { address: string }).address)
        : ''
  const html = Array.isArray(e['html'])
    ? (e['html'] as string[]).join('\n')
    : typeof e['html'] === 'string'
      ? (e['html'] as string)
      : ''
  const date =
    typeof e['createdAt'] === 'number'
      ? new Date(e['createdAt'] as number).toISOString()
      : typeof e['createdAt'] === 'string'
        ? (e['createdAt'] as string)
        : typeof e['date'] === 'string'
          ? (e['date'] as string)
          : undefined
  return {
    from,
    subject: typeof e['subject'] === 'string' ? (e['subject'] as string) : '',
    body: typeof e['body'] === 'string' ? (e['body'] as string) : '',
    html,
    date,
  }
}

async function tmlCreate(): Promise<TempInbox> {
  const r = await fetchJsonRetry('https://api.tempmail.lol/v2/inbox/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...TML_UA },
    body: JSON.stringify({}),
  })
  if (r.status !== 200 && r.status !== 201) {
    throw new Error(`tempmail.lol create: ${r.status}`)
  }
  const rec = r.json as { address?: string; token?: string } | null
  if (!rec?.address || !rec?.token) throw new Error('tempmail.lol: bad create response')
  return { email: rec.address, token: rec.token, provider: 'tempmail.lol' }
}

async function tmlWait(token: string, opts: WaitOpts): Promise<FoundLink | null> {
  const url = `https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(token)}`
  return pollLoop('tempmail.lol', opts, async () => {
    const blank = {
      done: null, rateLimited: false, stop: false,
      httpStatus: -1, count: 0, firstSubject: '', firstFrom: '',
      bodyHead: '', matched: false,
    }
    const r = await fetchJsonRetry(url, { headers: TML_UA })
    blank.httpStatus = r.status
    if (r.status === 429) return { ...blank, rateLimited: true }
    const rec = r.json as {
      expired?: boolean
      emails?: Array<Record<string, unknown>>
    } | null
    if (rec?.expired) return { ...blank, stop: true }
    const emails = (rec?.emails ?? []).map(tmlNormalize)
    blank.count = emails.length
    for (const e of emails) {
      if (!blank.firstSubject) {
        blank.firstSubject = e.subject ?? ''
        blank.firstFrom = e.from ?? ''
        blank.bodyHead = e.body || e.html || ''
      }
      const link = extractVerificationLink(e.subject, e.from, e.body, e.html)
      if (link) {
        return {
          ...blank, matched: true,
          done: {
            link, subject: e.subject ?? '',
            rawPreview: ((e.subject ?? '') + '\n' + (e.body || e.html || '')).slice(0, 500),
          },
        }
      }
    }
    return blank
  })
}

export async function tmlReadAll(token: string): Promise<InboxMessage[]> {
  const r = await fetchJsonRetry(
    `https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(token)}`,
    { headers: TML_UA },
  )
  const rec = r.json as { emails?: Array<Record<string, unknown>> } | null
  return (rec?.emails ?? []).map((raw) => {
    const e = tmlNormalize(raw)
    const mid = typeof raw['_id'] === 'string' ? (raw['_id'] as string) : ''
    const ts =
      typeof raw['createdAt'] === 'number'
        ? (raw['createdAt'] as number)
        : typeof raw['date'] === 'number'
          ? (raw['date'] as number)
          : e.date
            ? Date.parse(e.date) || 0
            : 0
    return { msgId: `tml:${mid || ts}`, ts, from: e.from ?? '', subject: e.subject ?? '', body: e.body ?? '', html: e.html ?? '', date: e.date }
  })
}

// Semua link Firebase-ish dalam satu pesan (untuk !am login — pola longgar).
const LOGIN_URL_RE =
  /https?:\/\/[^\s'"<>]*(?:firebaseapp\.com|continueUrl|oobCode)[^\s'"<>]*/gi

export function extractAllLinks(
  ...parts: Array<string | null | undefined>
): string[] {
  // RAW apa adanya — tanpa decode/encode, tanpa fetch. oobCode single-use.
  const out: string[] = []
  const seen = new Set<string>()
  for (const p of parts) {
    if (typeof p !== 'string' || !p.length) continue
    const all = p.match(LOGIN_URL_RE)
    if (!all) continue
    for (const u of all) {
      if (!seen.has(u)) {
        seen.add(u)
        out.push(u)
      }
    }
  }
  // Outer Firebase wrapper dulu (paling lengkap param-nya).
  out.sort((a, b) => {
    const af = a.includes('firebaseapp.com/__/auth/links') ? 0 : 1
    const bf = b.includes('firebaseapp.com/__/auth/links') ? 0 : 1
    if (af !== bf) return af - bf
    return b.length - a.length
  })
  return out
}

// Baca inbox mail.tm dengan login ulang dulu bila ada password — JWT lama
// boleh kedaluwarsa, akun+inbox tetap hidup. Login ditolak 401/404 =
// akun mati (expired). Error lain: coba token lama apa adanya.
async function readMailtmFresh(inbox: TempInbox): Promise<{
  messages: InboxMessage[]
  expired: boolean
}> {
  if (inbox.password) {
    try {
      const token = await mailtmLogin(inbox.email, inbox.password)
      return { messages: await mailtmReadAll(token), expired: false }
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 401 || status === 404) return { messages: [], expired: true }
      // error jaringan/5xx saat login — jatuh ke token lama di bawah
    }
  }
  try {
    return { messages: await mailtmReadAll(inbox.token), expired: false }
  } catch (err) {
    const status = (err as { status?: number }).status
    if (status === 401 || status === 404) return { messages: [], expired: true }
    throw err
  }
}

// Baca inbox untuk !am login — retry 2x delay 5s khusus 429.
export async function readInboxWithRetry(inbox: TempInbox): Promise<{
  messages: InboxMessage[]
  expired: boolean
} | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 5000))
    try {
      if (inbox.provider === 'mail.tm') {
        return await readMailtmFresh(inbox)
      }
      if (inbox.provider === 'mailboxtemp') {
        return { messages: await mbtReadAll(inbox.token), expired: false }
      }
      const r = await fetchJson(
        `https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(inbox.token)}`,
        { headers: TML_UA },
      )
      if (r.status === 429) continue
      if (r.status === 404) return { messages: [], expired: true }
      const rec = r.json as { expired?: boolean; emails?: Array<Record<string, unknown>> } | null
      if (rec?.expired) return { messages: [], expired: true }
      const messages = (rec?.emails ?? []).map((raw) => {
        const e = tmlNormalize(raw)
        return {
          from: e.from ?? '', subject: e.subject ?? '',
          body: e.body ?? '', html: e.html ?? '', date: e.date,
        } as InboxMessage
      })
      return { messages, expired: false }
    } catch {
      if (attempt === 2) return null
    }
  }
  return null
}

// ── API publik ───────────────────────────────────────────────────────────────

export async function createTempInbox(preferred?: string[]): Promise<TempInbox> {
  const order =
    preferred && preferred.length ? preferred : ['mail.tm', 'tempmail.lol']
  // mailboxtemp sengaja tidak ada di sini (inbox publik) — nama itu di
  // config lama akan dilewati diam-diam, bukan dipakai.
  const creators: Record<string, () => Promise<TempInbox>> = {
    'mail.tm': mailtmCreate,
    'tempmail.lol': tmlCreate,
  }

  let lastErr: unknown = null
  for (const name of order) {
    const fn = creators[name]
    if (!fn) continue
    try {
      return await fn()
    } catch (err) {
      lastErr = err
    }
  }
  throw Object.assign(
    new Error('Semua penyedia email sementara sedang tidak tersedia.'),
    { code: 'TEMPMAIL_ALL_DOWN', cause: lastErr },
  )
}

export async function waitForVerificationLink(
  inbox: TempInbox,
  opts?: WaitOpts,
): Promise<FoundLink | null> {
  const o = opts ?? {}
  if (inbox.provider === 'mail.tm') return mailtmWait(inbox, o)
  if (inbox.provider === 'mailboxtemp') return mbtWait(inbox.token, o)
  return tmlWait(inbox.token, o)
}

// Baca ulang inbox terakhir (untuk !amprem last) + extract link.
// Return null kalau inbox kosong/expire.
export async function readLastLink(inbox: TempInbox): Promise<{
  link: string | null
  messages: InboxMessage[]
} | null> {
  let messages: InboxMessage[] = []
  try {
    if (inbox.provider === 'mail.tm') {
      const fresh = await readMailtmFresh(inbox)
      if (fresh.expired) return null
      messages = fresh.messages
    }
    else if (inbox.provider === 'mailboxtemp') messages = await mbtReadAll(inbox.token)
    else messages = await tmlReadAll(inbox.token)
  } catch {
    return null
  }
  if (!messages.length) return { link: null, messages }
  for (const m of messages) {
    const link = extractVerificationLink(m.subject, m.from, m.body, m.html)
    if (link) return { link, messages }
  }
  return { link: null, messages }
}

// Best-effort. mailboxtemp + tempmail.lol expire otomatis (no-op).
export async function deleteTempInbox(inbox: TempInbox): Promise<void> {
  try {
    if (inbox.provider === 'mail.tm' && inbox.extra) {
      let token = inbox.token
      if (inbox.password) {
        try {
          token = await mailtmLogin(inbox.email, inbox.password)
        } catch {
          // akun mungkin sudah mati — tetap coba token lama
        }
      }
      await fetchJson(`https://api.mail.tm/accounts/${inbox.extra}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
    }
  } catch {
    // abaikan — inbox expire sendiri
  }
}
