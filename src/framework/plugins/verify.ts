import { readFileSync } from 'fs'
import { resolve } from 'path'
import type { Plugin, PluginContext, CommandContext, CoreMessage, WhatsAppPort } from '../contracts.js'
import { frameTools } from '../../services/category-templates.js'
import { sendLink, verifyLink, ampremRateLimitTrips } from '../../services/verify-api.js'
import { setSession, getSession, clearSession } from '../../services/verify-session.js'
import {
  createTempInbox,
  waitForVerificationLink,
  deleteTempInbox,
  readLastLink,
  readInboxWithRetry,
  extractAllLinks,
  extractVerificationCode,
  MAILTM_RETENTION_DAYS,
  getCachedLinks,
  setCachedLinks,
} from '../../services/tempmail.js'
import type { TempInbox, PollInfo } from '../../services/tempmail.js'
import {
  restoreAutoLimits,
  checkAutoLimit,
  consumeAutoLimit,
} from '../../services/amprem-auto-limiter.js'
import {
  restoreAutoSessions,
  saveAutoSession,
  getAutoSession,
  clearAutoSession,
  markAccountVerified,
  findAccount,
  listAccounts,
  removeAccount,
  getLoginSent,
  markLoginSent,
  runGc,
} from '../../services/amprem-auto-session.js'
import {
  restoreSchedulerState,
  shouldRunBackup,
  shouldRunGc,
} from '../../services/amprem-scheduler.js'
import { isSameJid } from '../../permissions.js'
import { isGroupJid } from '../validation.js'
import type { QuotaService } from '../../services/quota-service.js'

const EMAIL_REGEX = /^\S+@\S+\.\S+$/
const URL_REGEX = /^https?:\/\/\S+$/
const CONFIG_PATH = resolve(process.cwd(), 'data/config.json')

interface BotConfig {
  owners: string[]
  premium_users: string[]
  premium_groups: string[]
  tempmail_providers: string[]
  tempmail_poll_interval_ms: number
  tempmail_timeout_ms: number
  amprem_auto_cooldown_ms: number
  amprem_auto_quota_default: number
  amprem_auto_quota_premium: number
  amprem_backup_hour: number
  amprem_gc_hour: number
  amprem_gc_enabled: boolean
  amprem_rate_limit_notify_owner: boolean
}

function loadConfig(): BotConfig {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Record<string, unknown>
  } catch {
    // default semua
  }
  const strArr = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : [])
  const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : d)
  return {
    owners: strArr(raw['owners']),
    premium_users: strArr(raw['premium_users']),
    premium_groups: strArr(raw['premium_groups']),
    tempmail_providers: strArr(raw['tempmail_providers']).length
      ? strArr(raw['tempmail_providers'])
      : ['mail.tm', 'tempmail.lol'],
    tempmail_poll_interval_ms: num(raw['tempmail_poll_interval_ms'], 2000),
    tempmail_timeout_ms: num(raw['tempmail_timeout_ms'], 60000),
    amprem_auto_cooldown_ms: num(raw['amprem_auto_cooldown_ms'], 300000),
    amprem_auto_quota_default: num(raw['amprem_auto_quota_default'], 3),
    amprem_auto_quota_premium: num(raw['amprem_auto_quota_premium'], 20),
    amprem_backup_hour: num(raw['amprem_backup_hour'], 3),
    amprem_gc_hour: num(raw['amprem_gc_hour'], 4),
    amprem_gc_enabled: raw['amprem_gc_enabled'] !== false,
    amprem_rate_limit_notify_owner: raw['amprem_rate_limit_notify_owner'] !== false,
  }
}

function tierOf(jid: string, cfg: BotConfig): 'owner' | 'premium' | 'free' {
  if (cfg.owners.includes(jid)) return 'owner'
  if (cfg.premium_users.includes(jid)) return 'premium'
  return 'free'
}

// Catatan retensi/privasi inbox untuk output member (jujur per provider).
function inboxRetentionNote(provider: string, email: string): string {
  if (provider === 'mail.tm') {
    return `Kotak masuk tersimpan: email disimpan layanan email sementara (mail.tm) maks ${MAILTM_RETENTION_DAYS} hari sejak diterima. Buka lagi kapan pun dalam masa itu: !am inbox ${email}`
  }
  return 'Layanan email sementara utama (mail.tm) sedang tidak tersedia, jadi kotak masuk ini sementara dan bisa kedaluwarsa cepat. Segera selesaikan login lalu ganti ke email pribadi.'
}

function emailFromLink(link: string): string | null {
  try {
    const u = new URL(link)
    const e = u.searchParams.get('email')
    return e ? decodeURIComponent(e) : null
  } catch {
    return null
  }
}

export function createVerifyPlugin(whatsapp: WhatsAppPort): Plugin {
  // Lock per user JID untuk auto run yang sedang jalan.
  const autoRunning = new Set<string>()

  return {
    name: 'amprem',
    version: '1.7.0',

    load(context: PluginContext): void {
      const logger = context.logger
      restoreAutoLimits()
      restoreAutoSessions()
      restoreSchedulerState()

      // ── Cron harian: backup 03:00 WIB, GC 04:00 WIB ───────────────────
      // Cek tiap menit; state file bikin idempotent (tidak double-run).
      const cronTimer = setInterval(() => {
        try {
          const cfgNow = loadConfig()
          if (cfgNow.amprem_gc_enabled && shouldRunGc(cfgNow.amprem_gc_hour)) {
            void runGcCron(whatsapp, cfgNow.owners, logger)
          }
          if (shouldRunBackup(cfgNow.amprem_backup_hour)) {
            void runBackupCron(whatsapp, cfgNow.owners, logger)
          }
        } catch (err) {
          logger.error({ err }, 'amprem cron tick error')
        }
      }, 60_000)
      ;(cronTimer as unknown as { unref?: () => void }).unref?.()

      context.commands.register({
        name: 'amprem',
        aliases: ['am'],
        description: 'Alight Motion premium activator.',
        category: 'tools',
        hidden: true,
        scope: 'private',

        handler: async (ctx: CommandContext) => {
          const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid

          // R-J2-05: magic/login links and inbox contents go only via DM —
          // never to a group. (Registry scope 'private' already blocks
          // non-owners in groups; this also covers the registry owner bypass.)
          if (isGroupJid(ctx.message.remoteJid)) {
            await ctx.reply('Fitur !am hanya bisa dipakai di DM (private chat). Link aktivasi tidak pernah dikirim ke grup — chat bot secara pribadi lalu kirim !am di sana.')
            return
          }

          // Akses aktivator !am khusus untuk Owner atau Donator Seumur Hidup
          const cfg = loadConfig()
          const quotaService = ctx.services.has('quota')
            ? ctx.services.get<QuotaService>('quota')
            : undefined
          const isOwner = cfg.owners.includes(senderJid) || (Boolean(ctx.config.botOwnerJid) && isSameJid(senderJid, ctx.config.botOwnerJid!))
          const isDonator = quotaService?.isDonator(senderJid) ?? false

          if (!isOwner && !isDonator) {
            await ctx.reply('Fitur aktivator !am khusus untuk Donator Seumur Hidup. Ketik !donasi untuk informasi donasi.')
            return
          }

          // ── Dispatch ─────────────────────────────────────────────────────
          const first = (ctx.args[0] ?? '').toLowerCase()

          if (ctx.args.length === 0) {
            await ctx.reply('Kirim email AlightMotion kamu. Contoh: !am email@gmail.com')
            return
          }

          if (first === 'auto') {
            await handleAuto(ctx)
            return
          }

          if (first === 'last') {
            await handleLast(ctx)
            return
          }

          if (first === 'login') {
            await handleLogin(ctx)
            return
          }

          if (first === 'inbox') {
            await handleInbox(ctx)
            return
          }

          if (first === 'list') {
            await handleList(ctx)
            return
          }

          if (first === 'forget') {
            await handleForget(ctx)
            return
          }

          if (first === 'raw') {
            await handleRaw(ctx)
            return
          }

          if (first === 'status') {
            await handleStatus(ctx)
            return
          }

          if (first === 'backup') {
            await handleBackup(ctx)
            return
          }

          // Command lain dengan args bukan subcommand → manual.
          await handleManual(ctx)
        },
      })

      // ── Mode 1 manual (existing, tidak diubah) ────────────────────────────
      async function handleManual(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const email = ctx.args.join(' ').trim()

        if (!email) {
          await ctx.reply('Kirim email AlightMotion kamu. Contoh: !am email@gmail.com')
          return
        }

        if (!EMAIL_REGEX.test(email)) {
          await ctx.reply('Format email tidak valid.')
          return
        }

        try {
          const result = await sendLink(email)
          await maybeNotifyRateLimit()

          if (result.status) {
            setSession(senderJid, email)
            const data = result.data as Record<string, unknown> | null
            const link =
              typeof data?.link === 'string' && data.link.trim() ? data.link.trim() : null
            const reply = link
              ? `Tautan masuk terkirim. Tempel tautan ini ke chat:\n${link}`
              : 'Tautan masuk terkirim. Cek kotak masuk / spam, lalu tempel tautannya ke sini.'
            await ctx.reply(frameTools('Alight Motion', reply))
          } else {
            await ctx.reply(result.message)
          }
        } catch (err: unknown) {
          const code = (err as { code?: string }).code
          if (code === 'TIMEOUT') {
            await ctx.reply('Layanan tidak merespons, coba lagi ya.')
          } else {
            logger.error({ err }, 'amprem sendLink error')
            await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          }
        }
      }

      // ── Mode 2 auto ───────────────────────────────────────────────────────
      async function handleAuto(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const cfg = loadConfig()
        const tier = tierOf(senderJid, cfg)

        if (autoRunning.has(senderJid)) {
          await ctx.reply('Kamu sedang menjalankan verifikasi lain. Tunggu selesai.')
          return
        }

        const limit = checkAutoLimit(senderJid, tier, {
          cooldownMs: cfg.amprem_auto_cooldown_ms,
          quotaDefault: cfg.amprem_auto_quota_default,
          quotaPremium: cfg.amprem_auto_quota_premium,
        })
        if (!limit.ok) {
          if (limit.reason === 'COOLDOWN') {
            const mins = Math.ceil((limit.waitMs ?? 0) / 60000)
            await ctx.reply(`Tunggu ${mins} menit sebelum auto lagi.`)
          } else {
            await ctx.reply('Jatah auto hari ini habis (3x). Pakai !am <email> manual.')
          }
          return
        }

        autoRunning.add(senderJid)
        const t0 = Date.now()
        let inbox: TempInbox | null = null
        let timedOut = false
        let verifiedOk = false

        try {
          await ctx.reply('Membuat email sementara...')

          try {
            inbox = await createTempInbox(cfg.tempmail_providers)
          } catch {
            await ctx.reply('Semua layanan email sementara sedang tidak tersedia. Pakai !am <email> manual.')
            return
          }
          const box = inbox

          // Simpan session untuk recovery via !amprem last.
          saveAutoSession(senderJid, {
            email: box.email,
            token: box.token,
            provider: box.provider,
            extra: box.extra,
            password: box.password,
          })

          await ctx.reply(
            `${box.email}\n${inboxRetentionNote(box.provider, box.email)}\nMengirim ke layanan...`,
          )

          const sent = await sendLink(box.email)
          await maybeNotifyRateLimit()
          if (!sent.status) {
            await ctx.reply(sent.message)
            return
          }

          await ctx.reply('Menunggu email verifikasi...')

          const onPoll = (p: PollInfo): void => {
            // Log per poll — tanpa token, tanpa body penuh.
            logger.info(
              {
                provider: p.provider, poll: p.poll, http: p.httpStatus,
                count: p.count, subj: p.firstSubject.slice(0, 80),
                from: p.firstFrom.slice(0, 60), head: p.bodyHead.slice(0, 100),
                matched: p.matched,
              } as unknown as Record<string, unknown>,
              'amprem poll',
            )
          }

          const found = await waitForVerificationLink(box, {
            timeoutMs: cfg.tempmail_timeout_ms,
            pollIntervalMs: cfg.tempmail_poll_interval_ms,
            onPoll,
          })

          if (!found) {
            timedOut = true
            await ctx.reply(
              box.provider === 'mail.tm'
                ? `Email verifikasi belum masuk dalam 60 detik. Kotak masuk TIDAK dihapus — cek lagi nanti dengan !am inbox ${box.email} atau !am last (email disimpan layanan email sementara maks ${MAILTM_RETENTION_DAYS} hari).`
                : 'Email verifikasi tidak masuk dalam 60 detik. Coba !am last untuk ambil manual, atau pakai mode manual.',
            )
            return
          }

          const verified = await verifyLink(box.email, found.link)
          await maybeNotifyRateLimit()
          consumeAutoLimit(senderJid)
          logger.info(
            { provider: box.provider, waitMs: Date.now() - t0, ok: verified.status },
            'amprem auto run',
          )
          if (verified.status) {
            verifiedOk = true
            markAccountVerified(senderJid, box.email)
            await ctx.reply(frameTools('Alight Motion',
              `Verifikasi berhasil. Akun aktif.\n\nAkun: ${box.email}\n\nBuat login ke aplikasi:\n1. Buka Alight Motion di HP\n2. Ketuk Sign In / Masuk\n3. Masukkan email ini: ${box.email}\n4. Balik ke sini, jalankan:\n!am login ${box.email}\n\nPENTING: jangan jalankan !am login sebelum Sign In di app — link lama sudah tidak berlaku.

${inboxRetentionNote(box.provider, box.email)}
Setelah login, segera ganti email akun ke email pribadimu (Settings -> Account -> Change Email); kode/link verifikasi ganti email bisa diambil dari !am inbox ${box.email} selama masa simpan.`,
            ))
          } else {
            await ctx.reply(verified.message)
          }
        } catch (err: unknown) {
          const code = (err as { code?: string }).code
          if (code === 'TIMEOUT') {
            await ctx.reply('Layanan tidak merespons, coba lagi ya.')
          } else {
            logger.error({ err }, 'amprem auto error')
            await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          }
        } finally {
          autoRunning.delete(senderJid)
          // Inbox persisten: TIDAK pernah dihapus fisik di sini. Sukses →
          // verified permanen. Timeout/gagal → session temp tetap hidup
          // (mail.tm 7 hari) supaya !am inbox/!am last bisa ambil kode
          // yang datang belakangan. Hapus hanya lewat !am forget.
          void timedOut
          if (inbox && verifiedOk) {
            markAccountVerified(senderJid, inbox.email)
          }
        }
      }

      // ── Mode 3 last (recovery manual) ─────────────────────────────────────
      async function handleLast(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid

        if (autoRunning.has(senderJid)) {
          await ctx.reply('Tunggu auto yang sedang jalan selesai dulu.')
          return
        }

        const sess = getAutoSession(senderJid)
        if (!sess) {
          await ctx.reply('Kotak masuk terakhir sudah kedaluwarsa atau kosong. Jalankan !am auto lagi.')
          return
        }

        await ctx.reply(`Mengecek kotak masuk ${sess.email}...`)

        const inbox: TempInbox = {
          email: sess.email,
          token: sess.token,
          provider: (['mail.tm', 'mailboxtemp', 'tempmail.lol'] as string[]).includes(sess.provider)
            ? (sess.provider as TempInbox['provider'])
            : 'tempmail.lol',
          extra: sess.extra,
          password: sess.password,
        }

        const res = await readLastLink(inbox)
        if (!res || !res.messages.length) {
          await ctx.reply('Kotak masuk terakhir sudah kedaluwarsa atau kosong. Jalankan !am auto lagi.')
          return
        }

        if (res.link) {
          try {
            const verified = await verifyLink(inbox.email, res.link)
            await maybeNotifyRateLimit()
            consumeAutoLimit(senderJid)
            if (verified.status) markAccountVerified(senderJid, inbox.email)
            logger.info(
              { provider: inbox.provider, via: 'last', ok: verified.status },
              'amprem last run',
            )
            await ctx.reply(verified.message)
          } catch (err: unknown) {
            const code = (err as { code?: string }).code
            if (code === 'TIMEOUT') {
              await ctx.reply('Layanan tidak merespons, coba lagi ya.')
            } else {
              logger.error({ err }, 'amprem last verify error')
              await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
            }
          }
          return
        }

        // Ada pesan tapi matcher gagal — kirim mentah biar user bisa lihat manual.
        const m = res.messages[res.messages.length - 1]
        if (!m) {
          await ctx.reply('Kotak masuk terakhir sudah kedaluwarsa atau kosong. Jalankan !am auto lagi.')
          return
        }
        const raw = `Dari: ${m.from}\nSubjek: ${m.subject}\n\n${(m.body || m.html).slice(0, 500)}`
        await ctx.reply(`Link tidak terdeteksi otomatis. Isi pesan terakhir:\n\n${raw}`)
      }

      // ── !am login <email> [wait] — hanya pesan BARU, bukan burned ─────────
      // Verification email dari !am auto sudah burned (dipakai am-reverse).
      // Login link valid hanya datang dari pesan BARU setelah user Sign In
      // di app. Filter by timestamp + subject, jangan pernah kirim link lama.

      function loginSubjectOk(subject: string): boolean {
        const s = subject.toLowerCase()
        if (/verify|verification|activate/.test(s)) return false
        return /sign\s*in|login|masuk/.test(s)
      }

      function filterLoginMessages(
        messages: import('../../services/tempmail.js').InboxMessage[],
        t0: number,
      ): import('../../services/tempmail.js').InboxMessage[] {
        const lo = t0 - 30000
        return messages
          .filter((m) => (m.ts || 0) >= lo && loginSubjectOk(m.subject))
          .sort((a, b) => b.ts - a.ts)
      }

      async function doLoginFetch(
        ctx: CommandContext,
        senderJid: string,
        email: string,
        acc: { email: string; token: string; provider: string; extra?: string; password?: string },
        t0: number,
      ): Promise<boolean> {
        const inbox: TempInbox = {
          email: acc.email,
          token: acc.token,
          provider: acc.provider as TempInbox['provider'],
          extra: acc.extra,
          password: acc.password,
        }

        const res = await readInboxWithRetry(inbox)
        if (!res) {
          await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          return true
        }
        if (res.expired) {
          await ctx.reply('Kotak masuk sudah tidak tersedia. Jalankan !am auto untuk akun baru.')
          return true
        }

        logger.info(
          { provider: acc.provider, inbox: res.messages.length, via: 'login' },
          'amprem login fetch',
        )
        const fresh = filterLoginMessages(res.messages, t0)
        logger.debug({ fresh: fresh.length, via: 'login' }, 'amprem login filter')

        if (!fresh.length) {
          await ctx.reply(
            `Belum ada email login baru untuk ${email}.\n\n1. Buka Alight Motion di HP\n2. Ketuk Sign In / Masuk\n3. Masukkan: ${email}\n4. Tunggu <5 detik, lalu jalankan:\n!am login ${email}`,
          )
          return true
        }

        // Anti re-extract: pesan yang link-nya sudah dikirim <5 mnt di-skip.
        const unsent = fresh.filter((m) => {
          const s = getLoginSent(senderJid, email)
          if (!s) return true
          if (s.messageId !== m.msgId) return true
          return Date.now() - s.sentAt >= 5 * 60 * 1000
        })

        if (!unsent.length) {
          await ctx.reply(
            `Tautan masuk terakhir untuk ${email} sudah dikirim di atas. Kalau kedaluwarsa, buka aplikasi AM lagi untuk meminta email baru.`,
          )
          return true
        }

        const links: string[] = []
        let usedId = ''
        for (const m of unsent.slice(0, 3)) {
          const msgKey = `${m.from}|${m.subject}|${m.date ?? ''}`
          const cached = getCachedLinks(msgKey)
          const found = cached ?? extractAllLinks(m.subject, m.from, m.body, m.html)
          if (cached === null && found.length) setCachedLinks(msgKey, found)
          if (found.length && !usedId) usedId = m.msgId
          for (const u of found) if (!links.includes(u)) links.push(u)
          if (links.length >= 5) break
        }

        if (!links.length) {
          await ctx.reply('Link tidak terdeteksi. Coba !am raw untuk lihat manual.')
          return true
        }

        if (!markLoginSent(senderJid, email, usedId || 'unknown')) {
          await ctx.reply(
            `Tautan masuk terakhir untuk ${email} sudah dikirim di atas. Kalau kedaluwarsa, buka aplikasi AM lagi untuk meminta email baru.`,
          )
          return true
        }

        logger.info(
          { provider: acc.provider, n: links.length, via: 'login' },
          'amprem login run',
        )
        await ctx.reply(frameTools('Alight Motion',
          `Link login Alight Motion:\n${links.join('\n\n')}\n\nBuka link ini di device yang mau login.\n\nSetelah login di app: Settings -> Account -> Change Email, ganti ke email pribadimu. Akun jadi permanen tanpa butuh bot lagi.`,
        ))
        return true
      }

      async function handleLogin(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const rest = ctx.args.slice(1).join(' ').trim().split(/\s+/)
        const email = (rest[0] ?? '').toLowerCase()
        const wantWait = (rest[1] ?? '').toLowerCase() === 'wait'

        if (!email || !EMAIL_REGEX.test(email)) {
          await ctx.reply('Contoh: !am login email@domain.com')
          return
        }

        const acc = findAccount(senderJid, email)
        if (!acc) {
          await ctx.reply('Email tidak ditemukan di akun kamu.')
          return
        }

        if (!wantWait) {
          await doLoginFetch(ctx, senderJid, email, acc, Date.now())
          return
        }

        // Mode wait: poll 60 detik tiap 2 detik.
        const t0 = Date.now()
        const deadline = t0 + 60000
        let elapsed = 0
        await ctx.reply('Menunggu email login... (60s)')
        while (Date.now() < deadline) {
          const ok = await doLoginFetchOnce(ctx, senderJid, email, acc, t0, true)
          if (ok) return
          const left = deadline - Date.now()
          if (left <= 0) break
          await new Promise((r) => setTimeout(r, Math.min(2000, left)))
          elapsed = Math.floor((Date.now() - t0) / 1000)
          if (elapsed >= 10 && (elapsed % 10 === 0 || left < 3000)) {
            await ctx.reply(`Menunggu email login... (${elapsed}s)`)
          }
        }
        await ctx.reply(
          `Belum ada email login masuk dalam 60 detik. Pastikan kamu sudah masukkan ${email} di layar Sign In AM.`,
        )
      }

      // Versi sekali-fetch untuk mode wait. Return true kalau sudah selesai
      // (link terkirim / expired / error fatal), false kalau lanjut poll.
      async function doLoginFetchOnce(
        ctx: CommandContext,
        senderJid: string,
        email: string,
        acc: { email: string; token: string; provider: string; extra?: string; password?: string },
        t0: number,
        quietEmpty: boolean,
      ): Promise<boolean> {
        const inbox: TempInbox = {
          email: acc.email,
          token: acc.token,
          provider: acc.provider as TempInbox['provider'],
          extra: acc.extra,
          password: acc.password,
        }

        const res = await readInboxWithRetry(inbox)
        if (!res) {
          await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          return true
        }
        if (res.expired) {
          await ctx.reply('Kotak masuk sudah tidak tersedia. Jalankan !am auto untuk akun baru.')
          return true
        }

        const fresh = filterLoginMessages(res.messages, t0)
        if (!fresh.length) return false

        const unsent = fresh.filter((m) => {
          const s = getLoginSent(senderJid, email)
          if (!s) return true
          if (s.messageId !== m.msgId) return true
          return Date.now() - s.sentAt >= 5 * 60 * 1000
        })
        if (!unsent.length) {
          await ctx.reply(
            `Tautan masuk terakhir untuk ${email} sudah dikirim di atas. Kalau kedaluwarsa, buka aplikasi AM lagi untuk meminta email baru.`,
          )
          return true
        }

        const links: string[] = []
        let usedId = ''
        for (const m of unsent.slice(0, 3)) {
          const found = extractAllLinks(m.subject, m.from, m.body, m.html)
          if (found.length && !usedId) usedId = m.msgId
          for (const u of found) if (!links.includes(u)) links.push(u)
          if (links.length >= 5) break
        }

        if (!links.length) {
          await ctx.reply('Link tidak terdeteksi. Coba !am raw untuk lihat manual.')
          return true
        }

        if (!markLoginSent(senderJid, email, usedId || 'unknown')) return true
        logger.info(
          { provider: acc.provider, n: links.length, via: 'login-wait' },
          'amprem login run',
        )
        await ctx.reply(frameTools('Alight Motion',
          `Link login Alight Motion:\n${links.join('\n\n')}\n\nBuka link ini di device yang mau login.\n\nSetelah login di app: Settings -> Account -> Change Email, ganti ke email pribadimu. Akun jadi permanen tanpa butuh bot lagi.`,
        ))
        return true
      }

      // ── !am status <email> — preview tanpa extract ─────────────────────────
      async function handleStatus(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const email = ctx.args.slice(1).join(' ').trim().toLowerCase()

        if (!email || !EMAIL_REGEX.test(email)) {
          await ctx.reply('Contoh: !am status email@domain.com')
          return
        }

        const acc = findAccount(senderJid, email)
        if (!acc) {
          await ctx.reply('Email tidak ditemukan di akun kamu.')
          return
        }

        const inbox: TempInbox = {
          email: acc.email,
          token: acc.token,
          provider: acc.provider as TempInbox['provider'],
          extra: acc.extra,
          password: acc.password,
        }

        const res = await readInboxWithRetry(inbox)
        if (!res) {
          await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          return
        }
        if (res.expired) {
          acc.dead = true
          acc.deadAt = Date.now()
        } else {
          acc.lastCheckedAt = Date.now()
        }

        const madeAt = new Date(acc.createdAt).toLocaleString('id-ID', {
          timeZone: 'Asia/Jakarta',
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
        })
        const lines = [
          `Status akun: ${acc.email}`,
          `Layanan: ${acc.provider}`,
          `Dibuat: ${madeAt}`,
          `Kotak masuk: ${res.expired ? 'kedaluwarsa (tidak tersedia di layanan email sementara)' : 'aktif'}`,
        ]
        if (res.expired) {
          lines.push('', 'Akun ini tidak bisa login lagi. Jalankan !am auto untuk akun baru.')
          await ctx.reply(lines.join('\n'))
          return
        }
        lines.push(`Pesan: ${res.messages.length} pesan`)
        lines.push('Terakhir dicek: baru saja')
        lines.push('')
        const sent = getLoginSent(senderJid, email)
        const latest = [...res.messages].sort((a, b) => b.ts - a.ts).slice(0, 5)
        lines.push('Pesan terbaru:')
        for (const m of latest) {
          let when = m.date ?? ''
          try {
            if (when) when = new Date(when).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
          } catch {
            // tampilkan mentah
          }
          const isSent = sent?.messageId === m.msgId
          lines.push(
            `- ${when} — ${m.subject}`,
            `  Status: ${isSent ? 'SUDAH DIKIRIM' : 'BELUM DIKIRIM'}`,
          )
        }
        lines.push('', 'Langkah berikutnya: jalankan !am login <email> untuk mengambil tautan masuk')
        await ctx.reply(lines.join('\n'))
      }

      // ── !am inbox <email> — 5 pesan terbaru, plain ─────────────────────────
      async function handleInbox(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const emailArg = ctx.args.slice(1).join(' ').trim().toLowerCase()

        // Tanpa argumen: inbox akun terakhir (paling baru).
        let acc = null as ReturnType<typeof findAccount>
        if (!emailArg) {
          const all = listAccounts(senderJid)
          acc = all.length ? (all[all.length - 1] ?? null) : null
          if (!acc) {
            await ctx.reply('Belum ada akun. Buat dengan !am auto.')
            return
          }
        } else {
          if (!EMAIL_REGEX.test(emailArg)) {
            await ctx.reply('Contoh: !am inbox email@domain.com (atau !am inbox saja untuk akun terakhir)')
            return
          }
          acc = findAccount(senderJid, emailArg)
          if (!acc) {
            await ctx.reply('Email tidak ditemukan di akun kamu.')
            return
          }
        }
        const email = acc.email

        const inbox: TempInbox = {
          email: acc.email,
          token: acc.token,
          provider: acc.provider as TempInbox['provider'],
          extra: acc.extra,
          password: acc.password,
        }

        const res = await readInboxWithRetry(inbox)
        if (!res) {
          await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          return
        }
        if (res.expired) {
          await ctx.reply('Kotak masuk sudah tidak tersedia di layanan email sementara. Akun ini tidak bisa masuk lagi.')
          return
        }
        if (!res.messages.length) {
          await ctx.reply(
            `Belum ada email di kotak masuk ${acc.email}.\n${inboxRetentionNote(acc.provider, acc.email)}`,
          )
          return
        }

        const latest = [...res.messages].sort((a, b) => b.ts - a.ts).slice(0, 5)
        const lines = [
          `Kotak masuk: ${acc.email}`,
          inboxRetentionNote(acc.provider, acc.email),
          '',
        ]
        latest.forEach((m, i) => {
          let when = m.date ?? ''
          try {
            if (when) {
              const d = new Date(when)
              when = d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
            }
          } catch {
            // tampilkan mentah
          }
          const code = extractVerificationCode(m.subject, m.body, m.html)
          const links = extractAllLinks(m.subject, m.body, m.html)
          lines.push(
            `[${i + 1}] ${when}`,
            `Dari: ${m.from}`,
            `Judul: ${m.subject}`,
          )
          if (code) lines.push(`Kode: ${code}`)
          if (links.length) lines.push(`Tautan: ${links[0]}`)
          lines.push(`Isi: ${(m.body || '(kosong)').slice(0, 500)}`, '')
        })
        await ctx.reply(lines.join('\n').slice(0, 3000))
      }

      // ── !am list — semua akun user ─────────────────────────────────────────
      async function handleList(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const accs = listAccounts(senderJid)
        if (!accs.length) {
          await ctx.reply('Belum ada akun. Buat dengan !am auto.')
          return
        }
        const lines = ['Daftar akun kamu:', '']
        accs.forEach((a, i) => {
          const status = a.dead
            ? 'kedaluwarsa (kotak masuk tidak tersedia)'
            : a.active
              ? 'aktif'
              : 'sementara'
          lines.push(`${i + 1}. ${a.email} (Layanan: ${a.provider})`)
          lines.push(`   Status: ${status}`)
          if (a.provider === 'mail.tm') {
            const until = new Date(
              a.createdAt + MAILTM_RETENTION_DAYS * 24 * 60 * 60 * 1000,
            ).toLocaleString('id-ID', {
              timeZone: 'Asia/Jakarta',
              day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
            })
            lines.push(`   Email awal tersimpan maks s.d. ${until} WIB — !am inbox ${a.email}`)
          }
        })
        await ctx.reply(lines.join('\n'))
      }

      // ── !am forget <email> — hapus session ─────────────────────────────────
      async function handleForget(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const email = ctx.args.slice(1).join(' ').trim().toLowerCase()

        if (!email) {
          await ctx.reply('Contoh: !am forget email@domain.com')
          return
        }

        const sess = findAccount(senderJid, email)
        if (!removeAccount(senderJid, email)) {
          await ctx.reply('Email tidak ditemukan di akun kamu.')
          return
        }
        // Hapus fisik di provider juga (login ulang bila perlu) — forget
        // berarti inbox benar-benar ditutup, bukan cuma session lokal.
        if (sess) {
          await deleteTempInbox({
            email: sess.email,
            token: sess.token,
            provider: sess.provider as TempInbox['provider'],
            extra: sess.extra,
            password: sess.password,
          })
        }
        await ctx.reply(`Sesi ${email} dihapus dan kotak masuk ditutup di layanan email sementara.`)
      }

      // ── !am raw <email> — body mentah, tanpa parse ──────────────────────────
      async function handleRaw(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const email = ctx.args.slice(1).join(' ').trim().toLowerCase()

        if (!email || !EMAIL_REGEX.test(email)) {
          await ctx.reply('Contoh: !am raw email@domain.com')
          return
        }

        const acc = findAccount(senderJid, email)
        if (!acc) {
          await ctx.reply('Email tidak ditemukan di akun kamu.')
          return
        }

        const inbox: TempInbox = {
          email: acc.email,
          token: acc.token,
          provider: acc.provider as TempInbox['provider'],
          extra: acc.extra,
          password: acc.password,
        }

        const res = await readInboxWithRetry(inbox)
        if (!res) {
          await ctx.reply('Layanan tidak merespons, coba lagi nanti ya.')
          return
        }
        if (res.expired || !res.messages.length) {
          await ctx.reply('Kotak masuk terakhir sudah kedaluwarsa atau kosong. Jalankan !am auto lagi.')
          return
        }

        const m = res.messages[res.messages.length - 1]
        if (!m) {
          await ctx.reply('Kotak masuk terakhir sudah kedaluwarsa atau kosong. Jalankan !am auto lagi.')
          return
        }
        // Mentah apa adanya — tidak di-parse, tidak di-decode.
        const raw = `From: ${m.from}\nSubject: ${m.subject}\n\n${m.body || m.html || '(kosong)'}`
        await ctx.reply(`Raw message:\n\n${raw}`.slice(0, 3000))
      }

      // ── Cron backup ─────────────────────────────────────────────────────
      async function runBackupCron(
        port: WhatsAppPort,
        owners: string[],
        l: { error(o: unknown, m?: string): void; info(o: unknown, m?: string): void },
      ): Promise<void> {
        const t0 = Date.now()
        try {
          const fsMod = await import('fs')
          const pathMod = await import('path')
          const filePath = pathMod.resolve(process.cwd(), 'data/amprem_sessions.json')
          if (!fsMod.existsSync(filePath)) {
            l.error({}, 'backup cron: session file tidak ada')
            return
          }
          const buf = fsMod.readFileSync(filePath)
          const date = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)
          const fileName = `amprem_sessions_backup_${date}.json`
          // Kirim via sendMedia (document) ke DM owner pertama.
          const owner = owners[0]
          if (!owner) {
            l.error({}, 'backup cron: no owner configured')
            return
          }
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await port.sendMedia?.(owner, {
                kind: 'document',
                data: new Uint8Array(buf),
                mimeType: 'application/json',
                fileName,
              })
              l.info({ durMs: Date.now() - t0, bytes: buf.length, fileName }, 'backup cron sent')
              return
            } catch (err) {
              l.error({ err, attempt }, 'backup cron send gagal')
              if (attempt < 2) await new Promise((r) => setTimeout(r, 30000))
            }
          }
        } catch (err) {
          l.error({ err }, 'backup cron error')
        }
      }

      // ── Cron GC ──────────────────────────────────────────────────────────
      async function runGcCron(
        port: WhatsAppPort,
        owners: string[],
        l: { error(o: unknown, m?: string): void; info(o: unknown, m?: string): void },
      ): Promise<void> {
        const t0 = Date.now()
        try {
          const res = await runGc()
          l.info(
            { durMs: Date.now() - t0, total: res.total, alive: res.alive, dead: res.dead, skipped: res.skipped },
            'amprem gc run',
          )
          if (res.dead > 0) {
            const deadLines = res.deadAccounts
              .slice(0, 10)
              .map((d) => `${d.email} (${d.provider})`)
              .join('\n')
            const owner = owners[0]
            if (owner) {
              await port.sendText?.(
                owner,
                `GC !am: ${res.dead} akun mati ditemukan.\n${deadLines}\n\nCek dengan !am status, hapus dengan !am forget.`,
              )
            }
          }
        } catch (err) {
          l.error({ err }, 'amprem gc error')
        }
      }

      // ── !am backup (owner-only, DM) ──────────────────────────────────────
      async function handleBackup(ctx: CommandContext): Promise<void> {
        const senderJid = ctx.message.senderJid ?? ctx.message.remoteJid
        const cfg = loadConfig()

        // Non-owner: diam — jangan bocorkan command owner.
        if (!cfg.owners.includes(senderJid)) return

        try {
          const fsMod = await import('fs')
          const pathMod = await import('path')
          const filePath = pathMod.resolve(process.cwd(), 'data/amprem_sessions.json')
          if (!fsMod.existsSync(filePath)) {
            await ctx.reply('Berkas sesi belum ada.')
            return
          }
          const buf = fsMod.readFileSync(filePath)
          const date = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)
          const fileName = `amprem_sessions_backup_${date}.json`
          await ctx.whatsapp.sendMedia?.(senderJid, {
            kind: 'document',
            data: new Uint8Array(buf),
            mimeType: 'application/json',
            fileName,
          })
        } catch (err) {
          logger.error({ err }, 'amprem backup manual error')
          await ctx.reply('Gagal kirim backup.')
        }
      }

      // ── Notif owner rate-limit trip >3x/jam ──────────────────────────────
      // Dipanggil tiap selesai send/verify — cek counter global.
      async function maybeNotifyRateLimit(): Promise<void> {
        try {
          const cfg = loadConfig()
          if (!cfg.amprem_rate_limit_notify_owner) return
          const trips = ampremRateLimitTrips()
          if (trips > 3) {
            // Kirim sekali: flag in-memory.
            if ((maybeNotifyRateLimit as unknown as { notified?: boolean }).notified) return
            ;(maybeNotifyRateLimit as unknown as { notified?: boolean }).notified = true
            const owner = cfg.owners[0]
            if (owner) {
              await whatsapp.sendText(
                owner,
                `[rate-limit] am-reverse kena 429 ${trips}x dalam 1 jam terakhir. Cek service / usage.`,
              )
            }
          }
        } catch {
          // notif best-effort
        }
      }

      // ── URL interceptor (existing, tidak diubah) ──────────────────────────
      context.events.on('message.received', async (message: CoreMessage) => {
        // P1.3 (c) defense-in-depth: pesan dari bot sendiri tidak pernah diproses.
        if (message.fromMe) return
        const text = message.text?.trim()
        if (!text) return
        if (!URL_REGEX.test(text)) return

        const senderJid = message.senderJid ?? message.remoteJid
        const sessionEmail = getSession(senderJid)
        if (sessionEmail === null) return

        const cfg = loadConfig()
        const quotaService = context.services.has('quota')
          ? context.services.get<QuotaService>('quota')
          : undefined
        const isOwner =
          cfg.owners.includes(senderJid) ||
          (Boolean(context.config.botOwnerJid) && isSameJid(senderJid, context.config.botOwnerJid!))
        const isDonator = quotaService?.isDonator(senderJid) ?? false
        if (!isOwner && !isDonator) return

        const linkEmail = emailFromLink(text)
        if (linkEmail !== null && linkEmail !== sessionEmail) {
          await whatsapp.sendText(
            message.remoteJid,
            'Link ini untuk email yang berbeda dari sesi aktifmu. Ulangi dengan !am <email>.',
          )
          return
        }

        try {
          const result = await verifyLink(sessionEmail, text)
          await maybeNotifyRateLimit()
          clearSession(senderJid)
          await whatsapp.sendText(message.remoteJid, result.message)
        } catch (err: unknown) {
          const code = (err as { code?: string }).code
          clearSession(senderJid)
          if (code === 'TIMEOUT') {
            await whatsapp.sendText(message.remoteJid, 'Layanan tidak merespons, coba lagi ya.')
          } else {
            logger.error({ err }, 'amprem verifyLink error')
            await whatsapp.sendText(message.remoteJid, 'Layanan tidak merespons, coba lagi nanti ya.')
          }
        }
      })
    },
  }
}
