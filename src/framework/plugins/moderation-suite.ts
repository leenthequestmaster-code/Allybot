import { jidNormalizedUser } from '@whiskeysockets/baileys'
import { getSpackSession } from '../../services/spack-session.js'
import { permissionNames, isSameJid } from '../../permissions.js'
import {
  assertParticipantActionsSucceeded,
  type CommandContext,
  CoreMessage,
  Plugin,
  ServiceRegistryLike,
  WhatsAppGroupMetadata,
  WhatsAppPort,
  WhatsAppSendOptions,
} from '../contracts.js'
import { isGroupJid } from '../validation.js'
import { GroupModerationSuiteService, type BanStcMode } from '../../services/group-moderation-suite-service.js'
import { GroupConfigurationService } from '../../services/group-configuration-service.js'
import type { ProactiveReactionService } from '../../services/proactive-reaction-service.js'

import { replyStructured } from '../../services/output-formatter.js'
import {
  groupField,
  moderationField,
  moderationNote,
  moderationSinceLines as sinceLines,
  renderGroupFrame,
  renderModerationAlreadyMode as renderAlreadyMode,
  renderModerationAlreadySet as renderAlreadySet,
  renderModerationFrame,
} from '../../services/output-templates-group-moderation.js'
import { evaluateMessageLinks, hasWhatsAppInviteLink } from '../../utils/link-matcher.js'
import { isToxicText } from '../../utils/toxic-matcher.js'

function isSafetyDryRun(services: ServiceRegistryLike, groupJid: string): boolean {
  try {
    const safety = services.get<{ readonly name: string; isDryRun(group: string): boolean }>('group-safety')
    return Boolean(safety?.isDryRun(groupJid))
  } catch {
    return false
  }
}

function requireGroup(context: CommandContext): string | undefined {
  if (!isGroupJid(context.message.remoteJid)) {
    context.reply('Command ini cuma bisa dipakai di dalam grup ya~ 👥')
    return undefined
  }
  return context.message.remoteJid
}

function normalizePhone(jid: string): string {
  return jid.split('@')[0].split(':')[0]
}

function resolveTargetJid(context: CommandContext): string | undefined {
  if (context.message.mentionedJids && context.message.mentionedJids.length > 0) {
    return context.message.mentionedJids[0]
  }
  if (context.message.quotedSenderJid) {
    return context.message.quotedSenderJid
  }
  if (context.args[0]) {
    const raw = context.args[0].replace(/[^0-9]/g, '')
    if (raw.length >= 7) {
      return `${raw}@s.whatsapp.net`
    }
  }
  return undefined
}

function getParticipant(metadata: WhatsAppGroupMetadata, jid: string | undefined) {
  if (!jid) return undefined
  const bare = normalizePhone(jid)
  return metadata.participants.find((p) => normalizePhone(p.jid) === bare)
}

function isAdmin(metadata: WhatsAppGroupMetadata, jid: string | undefined): boolean {
  const p = getParticipant(metadata, jid)
  return p?.role === 'admin' || p?.role === 'superadmin'
}

function isGroupOwner(metadata: WhatsAppGroupMetadata, jid: string | undefined): boolean {
  if (!jid) return false
  const bare = normalizePhone(jid)
  if (metadata.ownerJid && normalizePhone(metadata.ownerJid) === bare) return true
  const p = getParticipant(metadata, jid)
  return p?.role === 'superadmin'
}

function checkActionGuards(
  metadata: WhatsAppGroupMetadata,
  target: string,
  actor: string,
  botJid?: string,
  botOwnerJid?: string,
): { allowed: boolean; reason?: string } {
  if (botJid && isSameJid(target, botJid)) {
    return { allowed: false, reason: 'Aksi ini tidak bisa dilakukan terhadap bot sendiri! 🤖' }
  }
  if (botOwnerJid && isSameJid(target, botOwnerJid)) {
    return { allowed: false, reason: 'Bot Owner tidak dapat ditindak! 👑🛡️' }
  }
  if (isGroupOwner(metadata, target)) {
    return { allowed: false, reason: 'Owner grup tidak dapat ditindak nih~ 👑😅' }
  }
  const isActorOwner = isGroupOwner(metadata, actor) || (botOwnerJid && isSameJid(actor, botOwnerJid))
  if (isAdmin(metadata, target) && !isActorOwner && !isSameJid(target, actor)) {
    return { allowed: false, reason: 'Sesama admin grup tidak dapat saling menindak via bot! 🛡️' }
  }
  return { allowed: true }
}

function parseDuration(input: string): { ms: number; text: string } | undefined {
  const match = input.trim().match(/^(\d+)\s*(s|m|h|d|detik|menit|jam|hari)?$/i)
  if (!match) return undefined
  const value = parseInt(match[1], 10)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const unit = (match[2] ?? 'm').toLowerCase()
  if (unit === 's' || unit === 'detik') return { ms: value * 1000, text: `${value} detik` }
  if (unit === 'm' || unit === 'menit') return { ms: value * 60 * 1000, text: `${value} menit` }
  if (unit === 'h' || unit === 'jam') return { ms: value * 3600 * 1000, text: `${value} jam` }
  if (unit === 'd' || unit === 'hari') return { ms: value * 86400 * 1000, text: `${value} hari` }
  return undefined
}

const WEREWOLF_EMERGENCY_STOP_RE = /^[!./?](?:ww|werewolf)\s+(?:stop|cancel|batal)\s*$/i

function isWerewolfEmergencyStopExempt(
  suite: GroupModerationSuiteService,
  groupJid: string,
  senderJid: string,
  message: CoreMessage,
): boolean {
  if (message.media || message.nonTextKind || message.isForwarded) return false
  const trimmed = message.text?.trim() ?? ''
  if (!trimmed || !WEREWOLF_EMERGENCY_STOP_RE.test(trimmed)) return false
  try {
    return Boolean(suite.getMute(groupJid, senderJid)?.mutedBy.startsWith('system:werewolf:'))
  } catch {
    return false
  }
}

function getSuiteService(services: ServiceRegistryLike): GroupModerationSuiteService {
  return services.get<GroupModerationSuiteService>('group-moderation-suite')
}

export function createModerationSuitePlugin(whatsapp: WhatsAppPort): Plugin {
  const tagCooldowns = new Map<string, number>()

  return {
    name: 'moderation-suite',
    version: '0.1.0',
    load(context) {
      // 0. Register Mute Gate: a muted member must not reach commands or AI.
      // application.ts evaluates message gates BEFORE the parallel
      // Promise.all of message.received listeners + command dispatch, so
      // rejecting here blocks !menu and every other command, the AI
      // mention listener and all other listeners at once. The legacy mute
      // listener below is kept as defense in depth.
      // No owner/admin exemption, mirroring the legacy listener.
      // Group scope only; DMs are unaffected. Fail-open on service/DB
      // errors: a moderation lookup failure must not silence the group.
      context.messageGates.register('mute-gate', async (message: CoreMessage) => {
        const group = message.remoteJid
        if (!isGroupJid(group) || message.fromMe || !message.senderJid) return { allowed: true }
        let suite: GroupModerationSuiteService
        try {
          suite = getSuiteService(context.services)
        } catch {
          return { allowed: true }
        }
        let muted = false
        try {
          muted = suite.isMuted(group, message.senderJid)
        } catch {
          return { allowed: true }
        }
        if (!muted) return { allowed: true }
        if (isWerewolfEmergencyStopExempt(suite, group, message.senderJid, message)) {
          return { allowed: true }
        }
        // Best-effort delete: !mute promises every muted message is
        // deleted automatically. Without this the muted message would
        // stay visible in the group even though the bot no longer
        // answers it.
        if (whatsapp.deleteMessage) {
          try {
            await whatsapp.deleteMessage(
              group,
              message.rawKey ?? {
                id: message.id,
                remoteJid: group,
                participant: message.senderJid,
                fromMe: false,
              },
            )
          } catch (err) {
            context.logger.warn({ err, groupJid: group }, 'mute gate: failed to delete muted message')
          }
        }
        return { allowed: false, reason: 'muted' }
      })

      // 0B. Automod Gate: filter antilink/antispam/antitoxic/banstc/antiraid
      // SEBELUM command dispatch + listener AI (application menjalankan gate
      // berurutan, lalu Promise.all events+dispatch). Listener lama
      // message.received balapan dengan AI/command sehingga pesan terlarang
      // tetap diproses dan delete telat. Gate ini wajib fail-open: registry
      // memblokir SEMUA pesan bila gate throw.
      const metadataInflight = new Map<string, Promise<WhatsAppGroupMetadata | undefined>>()
      const fetchMetadataBounded = (groupJid: string): Promise<WhatsAppGroupMetadata | undefined> => {
        const existing = metadataInflight.get(groupJid)
        if (existing) return existing
        const promise = Promise.race([
          whatsapp.getGroupMetadata(groupJid).catch(() => undefined),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
        ]).finally(() => metadataInflight.delete(groupJid))
        metadataInflight.set(groupJid, promise)
        return promise
      }

      context.messageGates.register('automod-gate', async (message: CoreMessage) => {
        try {
          const group = message.remoteJid
          if (!isGroupJid(group) || message.fromMe || !message.senderJid) return { allowed: true }
          const sender = message.senderJid
          if (whatsapp.userJid && isSameJid(sender, whatsapp.userJid)) return { allowed: true }
          let suite: GroupModerationSuiteService
          try {
            suite = getSuiteService(context.services)
          } catch {
            return { allowed: true }
          }
          const automod = suite.getAutomod(group)
          const security = suite.getSecuritySettings(group)
          const quarantined = security.antiraid && suite.isQuarantined(group, sender)
          if (!automod.antilink && !automod.antispam && !automod.antitoxic && security.banstc === 'off' && !quarantined) {
            return { allowed: true }
          }

          // Owner (semua JID config) + Moderator global bebas semua filter.
          let privileged = Boolean(context.config.botOwnerJid && isSameJid(sender, context.config.botOwnerJid))
          if (!privileged) {
            try {
              if (context.services.has('roles')) {
                const roles = context.services.get<{
                  readonly name: string
                  resolveSubject(jid: string, ctx?: unknown): { oocRank: number; isOwner: boolean }
                  isOwner(jid: string): boolean
                }>('roles')
                privileged = roles.isOwner(sender) || roles.resolveSubject(sender, { groupJid: group }).oocRank >= 80
              }
            } catch {
              // fail-soft: lanjut sebagai member biasa
            }
          }
          if (privileged) {
            if (quarantined) suite.removeQuarantine(group, sender)
            return { allowed: true }
          }

          const text = (message.moderationText ?? message.text ?? '').trim()
          const isSticker =
            message.media?.kind === 'sticker' ||
            (message.media?.kind === 'document' && message.media.mimeType === 'image/webp')
          const isMediaMsg = Boolean(
            message.media?.kind === 'image' || message.media?.kind === 'sticker' ||
            message.media?.kind === 'video' || message.media?.kind === 'audio' ||
            message.media?.kind === 'document',
          )

          // Evaluasi konten sinkron dulu; metadata admin hanya diambil bila
          // ada pelanggaran potensial (pesan bersih tidak pernah menunggu).
          type Violation = { filter: string; label: string; spamTier?: 1 | 2; quarantineKick?: boolean }
          let violation: Violation | undefined
          let adminExemptible = true

          if (isSticker && security.banstc !== 'off') {
            violation = { filter: 'banstc', label: 'stiker dilarang di grup ini' }
            adminExemptible = security.banstc === 'on'
          }

          if (!violation && quarantined && text && hasWhatsAppInviteLink(text)) {
            violation = { filter: 'antiraid', label: 'link selama masa karantina pendatang baru', quarantineKick: true }
          }

          if (!violation && automod.antispam) {
            const activeSpack = getSpackSession(group)
            const isSpackMedia = Boolean(
              isMediaMsg && activeSpack && (!activeSpack.actorJid || isSameJid(activeSpack.actorJid, sender)),
            )
            if (!isSpackMedia) {
              const spamEval = suite.evaluateDetailedSpam(group, sender, text, undefined, Date.now(), isMediaMsg)
              if (spamEval.violated) {
                violation = {
                  filter: 'antispam',
                  label: spamEval.reason === 'duplicate_hash' ? 'pesan berulang (spam)' : 'terlalu cepat mengirim pesan (spam)',
                  spamTier: spamEval.tier === 2 ? 2 : 1,
                }
              }
            }
          }

          if (!violation && automod.antilink && text) {
            let linkEval = evaluateMessageLinks(text, undefined)
            if (linkEval.hasForbiddenLinks && hasWhatsAppInviteLink(text)) {
              // Invite grup sendiri whitelist; fetch hanya saat invite
              // terdeteksi, timeout pendek agar gate tidak menggantung.
              const inviteLink = await Promise.race([
                suite.getCachedGroupInviteLink(group, async () =>
                  whatsapp.getGroupInviteLink ? whatsapp.getGroupInviteLink(group) : undefined,
                ).catch(() => undefined),
                new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 800)),
              ])
              if (inviteLink) linkEval = evaluateMessageLinks(text, inviteLink)
            }
            const channelInStrict =
              automod.antilinkMode === 'strict' && /whatsapp\.com\/channel\//i.test(text)
            if (linkEval.hasForbiddenLinks || channelInStrict) {
              violation = { filter: 'antilink', label: 'tautan/link dilarang di grup ini' }
              adminExemptible = automod.antilinkMode !== 'strict'
            }
          }

          if (!violation && automod.antitoxic && text && isToxicText(text)) {
            violation = { filter: 'antitoxic', label: 'kata kasar dilarang di grup ini' }
          }

          if (!violation) return { allowed: true }

          // Admin grup bebas kecuali mode strict (banstc/antilink).
          let uncertainAdmin = false
          let senderKnownAdmin = false
          if (!adminExemptible) {
            senderKnownAdmin = suite.isSenderAdminCached(group, sender) === true
          }
          if (adminExemptible) {
            let senderIsAdmin = suite.isSenderAdminCached(group, sender)
            if (senderIsAdmin === undefined) {
              const metadata = await fetchMetadataBounded(group)
              if (metadata) {
                const adminJids = metadata.participants
                  .filter((p) => p.role === 'admin' || p.role === 'superadmin')
                  .map((p) => p.jid)
                suite.cacheGroupAdmins(group, adminJids)
                const aliases = suite.resolveAliases(sender)
                senderIsAdmin =
                  aliases.some((a) => isAdmin(metadata, a)) ||
                  Boolean(metadata.ownerJid && aliases.some((a) => isSameJid(a, metadata.ownerJid!)))
              } else {
                // Metadata gagal/timeout: pesan tetap dihapus, tapi tanpa
                // warn/kick agar admin yang tak terdeteksi tidak dihukum.
                uncertainAdmin = true
                senderIsAdmin = false
              }
            }
            senderKnownAdmin = senderIsAdmin
            if (senderIsAdmin) {
              suite.clearSpamBucket(group, sender)
              return { allowed: true }
            }
          }

          // Hapus segera (dimulai sinkron, tidak di-await) lalu blokir
          // dispatch; warn/notice/kick berjalan async sesudahnya.
          if (whatsapp.deleteMessage) {
            void whatsapp
              .deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender, fromMe: false })
              .catch((err) => context.logger.warn({ err, groupJid: group }, 'automod gate: failed to delete message'))
          }

          const finalViolation = violation
          void (async () => {
            try {
              const phone = normalizePhone(sender)
              if (finalViolation.quarantineKick) {
                suite.recordAudit(group, 'system:automod', 'antiraid-kick', sender, finalViolation.label)
                if (whatsapp.groupParticipantsUpdate && !isSafetyDryRun(context.services, group)) {
                  assertParticipantActionsSucceeded(
                    await whatsapp.groupParticipantsUpdate(group, [jidNormalizedUser(sender)], 'remove'),
                    'remove',
                  )
                  suite.removeQuarantine(group, sender)
                  await whatsapp.sendText(
                    group,
                    `🛡️ [ANTIRAID] @${phone} dikeluarkan karena mengirim link selama masa karantina 24 jam.`,
                    { mentions: [sender] },
                  )
                }
                return
              }
              if (uncertainAdmin) {
                context.logger.info({ groupJid: group, senderJid: sender, filter: finalViolation.filter }, 'automod deleted without warn (admin status uncertain)')
                return
              }
              if (isSafetyDryRun(context.services, group)) {
                // Gate memblokir listener group-safety, jadi case dry-run
                // dicatat dari sini agar harmoni dry-run tetap utuh.
                try {
                  const safety = context.services.get<{
                    readonly name: string
                    reportCase(group: string, reporter: string, target: string, rule: string, reason: string, msgId?: string, text?: string, now?: number): unknown
                  }>('group-safety')
                  const ruleId = finalViolation.filter === 'antilink' ? 'anti-link'
                    : finalViolation.filter === 'antispam' ? 'anti-spam' : finalViolation.filter
                  safety.reportCase(group, sender, sender, ruleId, finalViolation.label, message.id, text, Date.now())
                } catch {
                  // best-effort
                }
              }
              const warn = suite.addAutomodWarn(group, sender, finalViolation.filter)
              suite.recordAudit(group, 'system:automod', `automod-${finalViolation.filter}`, sender, `warn ${warn.count}/${warn.limit}: ${finalViolation.label}`)
              if (finalViolation.spamTier === 2) {
                suite.mute(group, sender, whatsapp.userJid ?? 'system', 5 * 60 * 1000)
              }
              const dryRun = isSafetyDryRun(context.services, group)
              if (warn.reachedLimit && whatsapp.groupParticipantsUpdate) {
                if (dryRun) {
                  // Dry-run safety: delete+warn tetap jalan, kick diturunkan
                  // jadi log (bukan membungkam filter seperti sebelumnya).
                  context.logger.info({ groupJid: group, senderJid: sender, filter: finalViolation.filter }, 'automod would-kick suppressed by safety dry-run')
                } else if (senderKnownAdmin) {
                  // Admin tidak bisa di-kick bot secara andal; delete+warn saja.
                  context.logger.info({ groupJid: group, senderJid: sender }, 'automod kick skipped for group admin')
                } else {
                  const results = await whatsapp.groupParticipantsUpdate(group, [jidNormalizedUser(sender)], 'remove')
                  const kicked = !results || results.some((r) => r.status === 'ok' || r.status === '200')
                  if (!kicked) {
                    context.logger.warn({ groupJid: group, senderJid: sender, results }, 'automod kick not confirmed')
                    return
                  }
                  suite.clearAutomodWarns(group, sender)
                  suite.clearStickerStrikes(group, sender)
                  await whatsapp.sendText(
                    group,
                    `🔨 [AUTOMOD] @${phone} dikeluarkan dari grup: ${finalViolation.label} (peringatan ${warn.count}/${warn.limit}).`,
                    { mentions: [sender] },
                  )
                  return
                }
              }
              if (suite.shouldSendAutomodNotice(group, sender, finalViolation.filter)) {
                const muteNote = finalViolation.spamTier === 2 ? ' Kamu dibisukan 5 menit.' : ''
                await whatsapp.sendText(
                  group,
                  `⚠️ @${phone} pesanmu dihapus: ${finalViolation.label}. Peringatan ${warn.count}/${warn.limit}.${muteNote}`,
                  { mentions: [sender] },
                )
              }
            } catch (err) {
              context.logger.warn({ err, groupJid: group, senderJid: sender }, 'automod gate follow-up failed')
            }
          })()

          return { allowed: false, reason: `automod:${finalViolation.filter}` }
        } catch (err) {
          context.logger.warn({ err }, 'automod gate failed open')
          return { allowed: true }
        }
      })

      // 1. /kick @user
      context.commands.register({
        name: 'kick',
        aliases: ['tendang'],
        description: 'Keluarkan member dari grup',
        category: 'moderation',
        menuOrder: 1,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          if (!target) {
            await commandContext.reply(`Format: ${commandContext.prefix}kick @user atau reply pesan member.`)
            return
          }

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const botJid = commandContext.whatsapp.userJid
          if (!isAdmin(metadata, botJid)) {
            await commandContext.reply('Jadikan bot admin dulu ya biar bisa ngeluarin member~ 👑')
            return
          }

          const actor = commandContext.message.senderJid
          if (!isAdmin(metadata, actor)) {
            await commandContext.reply('Cuma admin grup yang boleh pakai perintah ini ya~ 🛡️')
            return
          }

          const guard = checkActionGuards(metadata, target, actor ?? 'unknown', botJid, commandContext.config.botOwnerJid)
          if (!guard.allowed) {
            await commandContext.reply(guard.reason!)
            return
          }

          const p = getParticipant(metadata, target)
          if (!p) {
            await commandContext.reply('Orangnya udah bukan anggota grup ini lagi kok~ 👀')
            return
          }

          try {
            assertParticipantActionsSucceeded(
              await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'remove'),
              'remove',
            )
            const suite = getSuiteService(commandContext.services)
            suite.recordAudit(group, actor ?? 'unknown', 'kick', target)
            await commandContext.reply(renderModerationFrame('Member Dikeluarkan', [
              `▪ @${normalizePhone(target)} telah dikeluarkan dari grup.`,
            ]), { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to kick member')
            await commandContext.reply('Waduh, belum berhasil ngeluarin dia nih. Coba lagi ya~ 🙏')
          }
        },
      })

      // 2. /ban @user [alasan]
      context.commands.register({
        name: 'ban',
        description: 'Keluarkan dan masukkan pengguna ke daftar hitam permanen grup',
        category: 'moderation',
        menuOrder: 2,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          if (!target) {
            await commandContext.reply(`Format: ${commandContext.prefix}ban @user [alasan]`)
            return
          }

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const botJid = commandContext.whatsapp.userJid
          if (!isAdmin(metadata, botJid)) {
            await commandContext.reply('Jadikan bot admin dulu ya biar bisa nge-ban member~ 👑')
            return
          }

          const actor = commandContext.message.senderJid ?? botJid ?? 'system'
          const guard = checkActionGuards(metadata, target, actor, botJid, commandContext.config.botOwnerJid)
          if (!guard.allowed) {
            await commandContext.reply(guard.reason!)
            return
          }

          const reason = commandContext.args.slice(1).join(' ').trim() || 'Melanggar aturan grup'
          const suite = getSuiteService(commandContext.services)

          suite.ban(group, target, actor, reason)
          suite.recordAudit(group, actor, 'ban', target, reason)

          try {
            const p = getParticipant(metadata, target)
            if (p) {
              assertParticipantActionsSucceeded(
                await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'remove'),
                'remove',
              )
            }
            await commandContext.reply(renderModerationFrame('Member Di-ban', [
              `▪ @${normalizePhone(target)} dikeluarkan dan masuk daftar hitam grup.`,
              moderationNote(`Alasan: ${reason}`),
            ]), { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'ban participant kick failed')
            await commandContext.reply(renderModerationFrame('Member Di-ban', [
              `▪ @${normalizePhone(target)} telah dicatat di daftar hitam grup.`,
              moderationNote(`Alasan: ${reason}`),
            ]), { mentions: [target] })
          }
        },
      })

      // 3. /unban [nomor]
      context.commands.register({
        name: 'unban',
        description: 'Hapus nomor dari daftar hitam grup',
        category: 'moderation',
        menuOrder: 3,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return
          const input = resolveTargetJid(commandContext) ?? commandContext.args[0]?.trim()
          if (!input) {
            await commandContext.reply(`Format: ${commandContext.prefix}unban <nomor|@user>`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          const removed = suite.unban(group, input)
          const display = input.includes('@') ? `@${normalizePhone(input)}` : input
          if (removed) {
            await commandContext.reply(renderModerationFrame('Daftar Hitam Dicabut', [
              `▪ Nomor ${display} berhasil dihapus dari daftar hitam grup.`,
            ]))
          } else {
            await commandContext.reply(`Nomor ${display} nggak ada di daftar hitam grup ini kok~ 👌`)
          }
        },
      })

      // 4. /mute @user [durasi]
      context.commands.register({
        name: 'mute',
        description: 'Bisukan member dalam durasi tertentu (pesan dihapus otomatis)',
        category: 'moderation',
        menuOrder: 4,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          const rawDuration = commandContext.args[1] ?? commandContext.args[0]
          const duration = rawDuration ? parseDuration(rawDuration) : undefined

          if (!target || !duration) {
            await commandContext.reply(`Format: ${commandContext.prefix}mute @user <durasi>\nContoh: ${commandContext.prefix}mute @user 10m (10 menit), 1h (1 jam), 1d (1 hari)`)
            return
          }

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const actor = commandContext.message.senderJid ?? commandContext.whatsapp.userJid ?? 'system'
          const guard = checkActionGuards(metadata, target, actor, commandContext.whatsapp.userJid, commandContext.config.botOwnerJid)
          if (!guard.allowed) {
            await commandContext.reply(guard.reason!)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.mute(group, target, actor, duration.ms)
          suite.recordAudit(group, actor, 'mute', target, duration.text)

          await commandContext.reply(renderModerationFrame('Member Dibisukan', [
            `▪ @${normalizePhone(target)} berhasil dibisukan selama ${duration.text}.`,
            moderationNote('Setiap pesannya akan dihapus otomatis.'),
          ]), { mentions: [target] })
        },
      })

      // 5. /unmute @user
      context.commands.register({
        name: 'unmute',
        description: 'Hapus status dibisukan sebelum waktunya habis',
        category: 'moderation',
        menuOrder: 5,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          if (!target) {
            await commandContext.reply(`Format: ${commandContext.prefix}unmute @user`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          const unmuted = suite.unmute(group, target)
          if (unmuted) {
            await commandContext.reply(renderModerationFrame('Bisukan Dicabut', [
              `▪ Status dibisukan untuk @${normalizePhone(target)} telah dicabut.`,
            ]), { mentions: [target] })
          } else {
            await commandContext.reply(`@${normalizePhone(target)} lagi nggak dibisukan kok~ 👌`, { mentions: [target] })
          }
        },
      })

      // 6. /promote @user
      context.commands.register({
        name: 'promote',
        description: 'Jadikan member sebagai admin grup',
        category: 'moderation',
        menuOrder: 6,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          if (!target) {
            await commandContext.reply(`Format: ${commandContext.prefix}promote @user`)
            return
          }

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const botJid = commandContext.whatsapp.userJid
          if (!isAdmin(metadata, botJid)) {
            await commandContext.reply('Jadikan bot admin dulu ya biar bisa naikin admin~ 👑')
            return
          }

          if (isAdmin(metadata, target)) {
            await commandContext.reply(`@${normalizePhone(target)} kan udah jadi admin grup~ ⭐`, { mentions: [target] })
            return
          }

          try {
            assertParticipantActionsSucceeded(
              await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'promote'),
              'promote',
            )
            await commandContext.reply(renderModerationFrame('Admin Dipromosikan', [
              `▪ @${normalizePhone(target)} berhasil dipromosikan menjadi admin grup.`,
            ]), { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to promote member')
            await commandContext.reply('Waduh, belum berhasil naikin jadi admin nih. Coba lagi ya~ 🙏')
          }
        },
      })

      // 7. /demote @user
      context.commands.register({
        name: 'demote',
        description: 'Cabut status admin dari member',
        category: 'moderation',
        menuOrder: 7,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const target = resolveTargetJid(commandContext)
          if (!target) {
            await commandContext.reply(`Format: ${commandContext.prefix}demote @user`)
            return
          }

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const botJid = commandContext.whatsapp.userJid
          if (!isAdmin(metadata, botJid)) {
            await commandContext.reply('Jadikan bot admin dulu ya biar bisa nurunin admin~ 👑')
            return
          }

          const actor = commandContext.message.senderJid ?? botJid ?? 'system'
          const guard = checkActionGuards(metadata, target, actor, botJid, commandContext.config.botOwnerJid)
          if (!guard.allowed) {
            await commandContext.reply(guard.reason!)
            return
          }

          if (!isAdmin(metadata, target)) {
            await commandContext.reply(`@${normalizePhone(target)} bukan admin grup kok~ 👌`, { mentions: [target] })
            return
          }

          try {
            assertParticipantActionsSucceeded(
              await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'demote'),
              'demote',
            )
            const suite = getSuiteService(commandContext.services)
            suite.recordAudit(group, actor, 'demote', target)
            await commandContext.reply(renderModerationFrame('Status Admin Dicabut', [
              `▪ Status admin @${normalizePhone(target)} telah dicabut.`,
            ]), { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to demote member')
            await commandContext.reply('Waduh, belum berhasil nurunin admin nih. Coba lagi ya~ 🙏')
          }
        },
      })

      // 8. /tagall [pesan]
      context.commands.register({
        name: 'tagall',
        description: 'Sebut semua member grup dalam satu pesan',
        category: 'moderation',
        hidden: true,
        menuOrder: 8,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const now = Date.now()
          const lastTag = tagCooldowns.get(group) ?? 0
          if (now - lastTag < 30_000) {
            await commandContext.reply('Sabar ya, tagall ada jeda 30 detik biar nggak spam~ ⏳')
            return
          }
          tagCooldowns.set(group, now)

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const custom = commandContext.args.join(' ').trim()
          const participants = metadata.participants.map((p) => p.jid)
          const chunkSize = 80

          for (let i = 0; i < participants.length; i += chunkSize) {
            const chunk = participants.slice(i, i + chunkSize)
            const mentionLines = chunk.map((jid) => `@${normalizePhone(jid)}`).join(' ')
            const body = renderModerationFrame('TAG ALL PANGGILAN ANGGOTA', [
              ...(custom ? [moderationNote(`Pesan: ${custom}`), ''] : []),
              mentionLines,
            ])

            await commandContext.reply(body, { mentions: chunk })
          }
        },
      })

      // 9. /hidetag [pesan]
      context.commands.register({
        name: 'hidetag',
        description: 'Kirim notifikasi mention ke semua member tanpa menampilkan daftar teks',
        category: 'moderation',
        menuOrder: 9,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const now = Date.now()
          const lastTag = tagCooldowns.get(group) ?? 0
          if (now - lastTag < 30_000) {
            await commandContext.reply('Sabar ya, hidetag ada jeda 30 detik biar nggak spam~ ⏳')
            return
          }
          tagCooldowns.set(group, now)

          let metadata: WhatsAppGroupMetadata
          try {
            metadata = await commandContext.whatsapp.getGroupMetadata(group)
          } catch {
            await commandContext.reply('Info grupnya lagi susah diambil nih, coba sebentar lagi ya~ 😅')
            return
          }

          const custom = commandContext.args.join(' ').trim() || 'Pemberitahuan untuk semua anggota grup.'
          const participants = metadata.participants.map((p) => p.jid)

          await commandContext.reply(custom, { mentions: participants })
        },
      })

      // 10. /del (reply)
      context.commands.register({
        name: 'del',
        aliases: ['delete'],
        description: 'Hapus pesan yang di-reply',
        category: 'moderation',
        menuOrder: 10,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          if (!commandContext.message.quotedMessageId) {
            await commandContext.reply(`Balas (reply) pesan yang ingin dihapus lalu ketik ${commandContext.prefix}del.`)
            return
          }

          if (!commandContext.whatsapp.deleteMessage) {
            await commandContext.reply('Belum bisa hapus pesan saat ini nih~ 😅')
            return
          }

          try {
            await commandContext.whatsapp.deleteMessage(commandContext.message.remoteJid, {
              id: commandContext.message.quotedMessageId,
              remoteJid: commandContext.message.remoteJid,
              participant: commandContext.message.quotedSenderJid,
              fromMe: commandContext.message.quotedSenderJid === commandContext.whatsapp.userJid,
            })
            // Hapus juga pesan command-nya
            await commandContext.whatsapp.deleteMessage(commandContext.message.remoteJid, {
              id: commandContext.message.id,
              remoteJid: commandContext.message.remoteJid,
              fromMe: commandContext.message.fromMe,
            })
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to delete quoted message')
            await commandContext.reply('Waduh, pesannya nggak bisa dihapus nih. Pastiin bot udah jadi admin ya~ 🙏')
          }
        },
      })

      // 11. /clear [jumlah]
      context.commands.register({
        name: 'clear',
        description: 'Hapus N pesan terakhir dari riwayat lokal bot',
        category: 'moderation',
        menuOrder: 11,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const count = Math.min(Math.max(parseInt(commandContext.args[0] || '5', 10), 1), 30)
          if (isNaN(count)) {
            await commandContext.reply(`Format: ${commandContext.prefix}clear [jumlah (1-30)]`)
            return
          }

          if (!commandContext.whatsapp.deleteMessage) {
            await commandContext.reply('Belum bisa hapus pesan saat ini nih~ 😅')
            return
          }

          let deleted = 0
          try {
            const suite = getSuiteService(commandContext.services)
            const messageIds = suite.getRecentGroupMessageIds(group, count)

            for (const msgId of messageIds) {
              try {
                await commandContext.whatsapp.deleteMessage(group, { id: msgId, remoteJid: group })
                deleted++
                await new Promise((resolve) => setTimeout(resolve, 300))
              } catch {}
            }
            await commandContext.reply(renderModerationFrame('Pesan Dihapus', [
              `▪ Berhasil menghapus ${deleted} pesan dari riwayat.`,
            ]))
          } catch (error) {
            commandContext.logger.warn({ error }, 'clear history messages failed')
            await commandContext.reply('Gagal membaca riwayat pesan untuk pembersihan.')
          }
        },
      })

      // 12. /lock & /unlock
      context.commands.register({
        name: 'lock',
        description: 'Kunci grup (hanya admin yang dapat mengirim pesan)',
        category: 'moderation',
        menuOrder: 12,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          if (!commandContext.whatsapp.groupSettingUpdate) {
            await commandContext.reply('Koneksi WhatsApp belum mendukung pengubahan setting grup.')
            return
          }

          try {
            const metadata = await commandContext.whatsapp.getGroupMetadata(group).catch(() => undefined)
            if (metadata?.announce) {
              await commandContext.reply(renderAlreadyMode('Grup Sudah Terkunci', 'Grup', 'TERKUNCI', undefined))
              return
            }
            await commandContext.whatsapp.groupSettingUpdate(group, 'announcement')
            await commandContext.reply(renderModerationFrame('Grup Dikunci', [
              '▪ Grup telah dikunci. Sekarang hanya admin yang dapat mengirim pesan.',
            ]))
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to lock group')
            await commandContext.reply('Gagal mengunci grup. Pastikan bot adalah admin.')
          }
        },
      })

      context.commands.register({
        name: 'unlock',
        description: 'Buka kunci grup (semua anggota dapat mengirim pesan)',
        category: 'moderation',
        menuOrder: 13,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          if (!commandContext.whatsapp.groupSettingUpdate) {
            await commandContext.reply('Koneksi WhatsApp belum mendukung pengubahan setting grup.')
            return
          }

          try {
            const metadata = await commandContext.whatsapp.getGroupMetadata(group).catch(() => undefined)
            if (metadata && metadata.announce === false) {
              await commandContext.reply(renderAlreadyMode('Grup Sudah Terbuka', 'Grup', 'TERBUKA', undefined))
              return
            }
            await commandContext.whatsapp.groupSettingUpdate(group, 'not_announcement')
            await commandContext.reply(renderModerationFrame('Grup Dibuka', [
              '▪ Kunci grup telah dibuka. Semua anggota dapat mengirim pesan.',
            ]))
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to unlock group')
            await commandContext.reply('Gagal membuka kunci grup. Pastikan bot adalah admin.')
          }
        },
      })

      // 13. /antilink on/off
      context.commands.register({
        name: 'antilink',
        description: 'Filter link otomatis: on (admin bebas), strict (admin ikut kena), off, status',
        category: 'moderation',
        menuOrder: 14,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (state === 'status' || !state) {
            const current = suite.getAutomod(group)
            await commandContext.reply(renderModerationFrame('Status Antilink', [
              moderationField('Antilink', `*${current.antilinkMode.toUpperCase()}*`),
              ...sinceLines(current.antilinkUpdatedAt),
              moderationNote('*on*: link member dihapus (admin bebas)'),
              moderationNote('*strict*: link semua orang dihapus (admin ikut kena, Owner/Moderator bebas)'),
              moderationNote('*off*: bebas'),
              moderationNote(`Format: ${commandContext.prefix}antilink <on|strict|off|status>`),
            ], { footer: true }))
            return
          }
          if (state !== 'on' && state !== 'strict' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antilink <on|strict|off|status>`)
            return
          }
          const result = suite.setAntilinkMode(group, state)
          if (!result.changed) {
            await commandContext.reply(renderAlreadyMode(
              state === 'off' ? 'Filter Antilink Sudah Nonaktif' : 'Filter Antilink Sudah Aktif',
              'Filter antilink',
              state.toUpperCase(),
              result.updatedAt,
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Filter Antilink Diubah', [
            `▪ Filter antilink sekarang: *${state.toUpperCase()}*.`,
            moderationField('Sebelumnya', `*${result.previous.toUpperCase()}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 14. /antispam on/off
      context.commands.register({
        name: 'antispam',
        description: 'Aktifkan atau nonaktifkan filter anti-spam otomatis',
        category: 'moderation',
        menuOrder: 15,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (state === 'status' || !state) {
            const current = suite.getAutomod(group)
            await commandContext.reply(renderModerationFrame('Status Antispam', [
              moderationField('Filter antispam', `*${current.antispam ? 'ON' : 'OFF'}*`),
              ...sinceLines(current.antispamUpdatedAt),
              moderationNote(`Format: ${commandContext.prefix}antispam <on|off|status>`),
            ], { footer: true }))
            return
          }
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antispam <on|off|status>`)
            return
          }
          const result = suite.setAutomod(group, 'antispam', state === 'on')
          if (!result.changed) {
            await commandContext.reply(renderAlreadySet(
              state === 'on' ? 'Filter Antispam Sudah Aktif' : 'Filter Antispam Sudah Nonaktif',
              'Filter antispam',
              state.toUpperCase(),
              result.updatedAt,
              state === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Filter Antispam Diubah', [
            `▪ Filter antispam sekarang: *${state.toUpperCase()}*.`,
            moderationField('Sebelumnya', `*${result.previous ? 'ON' : 'OFF'}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 15. /antitoxic on/off
      context.commands.register({
        name: 'antitoxic',
        description: 'Aktifkan atau nonaktifkan filter kata kasar otomatis',
        category: 'moderation',
        menuOrder: 16,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (state === 'status' || !state) {
            const current = suite.getAutomod(group)
            await commandContext.reply(renderModerationFrame('Status Antitoxic', [
              moderationField('Filter antitoxic', `*${current.antitoxic ? 'ON' : 'OFF'}*`),
              ...sinceLines(current.antitoxicUpdatedAt),
              moderationNote(`Format: ${commandContext.prefix}antitoxic <on|off|status>`),
            ], { footer: true }))
            return
          }
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antitoxic <on|off|status>`)
            return
          }
          const result = suite.setAutomod(group, 'antitoxic', state === 'on')
          if (!result.changed) {
            await commandContext.reply(renderAlreadySet(
              state === 'on' ? 'Filter Antitoxic Sudah Aktif' : 'Filter Antitoxic Sudah Nonaktif',
              'Filter antitoxic',
              state.toUpperCase(),
              result.updatedAt,
              state === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Filter Antitoxic Diubah', [
            `▪ Filter antitoxic sekarang: *${state.toUpperCase()}*.`,
            moderationField('Sebelumnya', `*${result.previous ? 'ON' : 'OFF'}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 15B. /automod status — ringkasan semua filter grup
      context.commands.register({
        name: 'automod',
        aliases: ['filter', 'filters'],
        description: 'Lihat ringkasan filter otomatis grup (antilink/antispam/antitoxic/banstc/antiraid)',
        category: 'moderation',
        menuOrder: 26,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return
          const arg = commandContext.args[0]?.toLowerCase()
          if (arg && arg !== 'status') {
            await commandContext.reply(`Format: ${commandContext.prefix}automod status`)
            return
          }
          const suite = getSuiteService(commandContext.services)
          const automod = suite.getAutomod(group)
          const security = suite.getSecuritySettings(group)
          const welcomeLeave = suite.getWelcomeLeaveSettings(group)
          const dryRun = isSafetyDryRun(commandContext.services, group)
          let safetyMode: string | undefined
          try {
            safetyMode = commandContext.services.get<{ readonly name: string; getMode(group: string): { mode: string } }>('group-safety').getMode(group).mode
          } catch {}
          let reactionLine: string | undefined
          try {
            const reactions = commandContext.services.has('proactive-reactions')
              ? commandContext.services.get<ProactiveReactionService>('proactive-reactions')
              : undefined
            if (reactions) {
              reactionLine = moderationField('Reaksi spontan', `*${reactions.isGroupOptedIn(group) ? 'ON' : 'OFF'}*`)
            }
          } catch {}
          await commandContext.reply(renderModerationFrame('Status Moderasi Grup', [
            moderationField('Antilink', `*${automod.antilinkMode.toUpperCase()}*`),
            moderationField('Antispam', `*${automod.antispam ? 'ON' : 'OFF'}*`),
            moderationField('Antitoxic', `*${automod.antitoxic ? 'ON' : 'OFF'}*`),
            moderationField('Banstc (stiker)', `*${security.banstc.toUpperCase()}*`),
            moderationField('Antiraid', `*${security.antiraid ? 'ON' : 'OFF'}*`),
            moderationField('Pesan welcome', `*${welcomeLeave.welcomeEnabled ? 'ON' : 'OFF'}*`),
            moderationField('Pesan leave', `*${welcomeLeave.leaveEnabled ? 'ON' : 'OFF'}*`),
            ...(reactionLine ? [reactionLine] : []),
            ...(safetyMode ? [moderationField('Group safety', `*${safetyMode.toUpperCase()}*`)] : []),
            moderationField('Batas peringatan sebelum kick', `*${suite.getWarnLimit(group)}*`),
            ...(dryRun ? [moderationNote('Mode uji keamanan grup tanpa tindakan aktif: pesan tetap dihapus + peringatan, pengeluaran ditahan.')] : []),
            moderationNote('Admin grup bebas kecuali mode strict; Owner/Moderator selalu bebas.'),
            moderationNote(`Detail per filter: ${commandContext.prefix}antilink status, ${commandContext.prefix}antispam status, ${commandContext.prefix}antitoxic status, ${commandContext.prefix}banstc status, ${commandContext.prefix}antiraid status.`),
          ], { footer: true }))
        },
      })

      // 15A. /reaksi on/off — opt-in reaksi emoji spontan Chlona
      // (Fase A "Allybot hidup"). Default mati di semua grup; hanya
      // admin grup/owner yang bisa mengubahnya. Command ini hanya
      // mengatur opt-in grup: kill switch + mode shadow global tetap
      // keputusan operator, tidak bisa diubah dari grup.
      context.commands.register({
        name: 'reaksi',
        description: 'Aktifkan/nonaktifkan reaksi emoji spontan Chlona di grup ini',
        category: 'moderation',
        menuOrder: 27,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          let reactions: ProactiveReactionService | undefined
          try {
            reactions = commandContext.services.has('proactive-reactions')
              ? commandContext.services.get<ProactiveReactionService>('proactive-reactions')
              : undefined
          } catch {
            reactions = undefined
          }
          if (!reactions) {
            await commandContext.reply('Reaksi spontan lagi tidak tersedia di sini~ 🌳')
            return
          }

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            const current = reactions.getGroupOptInSettings(group)
            await commandContext.reply(renderModerationFrame('Status Reaksi Spontan', [
              moderationField('Reaksi spontan Chlona', `*${current.enabled ? 'ON' : 'OFF'}*`),
              ...sinceLines(current.updatedAt),
              moderationNote(`Format: ${commandContext.prefix}reaksi <on|off|status>`),
            ], { footer: true }))
            return
          }

          const result = reactions.setGroupOptIn(
            group,
            state === 'on',
            commandContext.message.senderJid,
          )
          if (!result.changed) {
            await commandContext.reply(renderAlreadySet(
              state === 'on' ? 'Reaksi Spontan Sudah Aktif' : 'Reaksi Spontan Sudah Nonaktif',
              'Reaksi spontan Chlona di grup ini',
              state.toUpperCase(),
              result.updatedAt,
              state === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Reaksi Spontan Diubah', [
            `▪ Oke, reaksi spontan Chlona di grup ini sekarang *${state.toUpperCase()}*.`,
            moderationField('Sebelumnya', `*${result.previous ? 'ON' : 'OFF'}*`),
            ...sinceLines(result.updatedAt),
            ...(state === 'on' ? [moderationNote('Sesekali aja ya, biar tetap terasa spesial~ 🌳')] : []),
          ]))
        },
      })

      // 16. /banstc on/strict/off
      context.commands.register({
        name: 'banstc',
        aliases: ['antisticker', 'bansticker'],
        description: 'Atur kebijakan stiker di grup (on: non-admin dilarang, strict: semua dilarang, off: bebas)',
        category: 'moderation',
        menuOrder: 17,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const mode = commandContext.args[0]?.toLowerCase() as BanStcMode | 'status' | undefined
          if (mode !== 'on' && mode !== 'strict' && mode !== 'off') {
            const current = suite.getSecuritySettings(group)
            await commandContext.reply(renderModerationFrame('Status Banstc', [
              moderationField('Banstc (stiker)', `*${current.banstc.toUpperCase()}*`),
              ...sinceLines(current.banstcUpdatedAt),
              moderationNote('*on*: Blokir stiker member biasa (admin bebas)'),
              moderationNote('*strict*: Blokir stiker semua orang (termasuk admin)'),
              moderationNote('*off*: Stiker diizinkan'),
              moderationNote(`Format: ${commandContext.prefix}banstc <on|strict|off|status>`),
            ], { footer: true }))
            return
          }

          const result = suite.setBanstc(group, mode)
          if (!result.changed) {
            await commandContext.reply(renderAlreadyMode(
              mode === 'off' ? 'Banstc Sudah Nonaktif' : 'Banstc Sudah Aktif',
              'Banstc (stiker)',
              mode.toUpperCase(),
              result.updatedAt,
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Kebijakan Stiker Diubah', [
            `▪ Kebijakan stiker grup berhasil diubah ke: *${mode.toUpperCase()}*.`,
            moderationField('Sebelumnya', `*${result.previous.toUpperCase()}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 17. /antiraid on/off/status
      context.commands.register({
        name: 'antiraid',
        description: 'Aktifkan sistem pertahanan anti-serbuan link dan karantina media 24 jam',
        category: 'moderation',
        menuOrder: 18,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const arg = commandContext.args[0]?.toLowerCase()
          if (arg !== 'on' && arg !== 'off' && arg !== 'status') {
            const current = suite.getSecuritySettings(group)
            await commandContext.reply(renderModerationFrame('Status Antiraid', [
              moderationField('Antiraid', `*${current.antiraid ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*`),
              ...sinceLines(current.antiraidUpdatedAt),
              moderationNote(`Format: ${commandContext.prefix}antiraid <on|off|status>`),
            ], { footer: true }))
            return
          }

          if (arg === 'status') {
            const current = suite.getSecuritySettings(group)
            await commandContext.reply(renderModerationFrame('Status Antiraid', [
              moderationField('Antiraid', `*${current.antiraid ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*`),
              ...sinceLines(current.antiraidUpdatedAt),
              moderationNote('*Join Velocity Guard*: Kunci grup otomatis + reset link jika >= 3 join dalam 10 detik'),
              moderationNote('*Newcomer Quarantine*: Akun baru dilarang kirim media & link selama 24 jam pertama'),
              moderationNote('*Auto-Evict*: Penyerang raid langsung ditendang seketika'),
            ], { footer: true }))
            return
          }

          const result = suite.setAntiraid(group, arg === 'on')
          if (!result.changed) {
            await commandContext.reply(renderAlreadySet(
              arg === 'on' ? 'Antiraid Sudah Aktif' : 'Antiraid Sudah Nonaktif',
              'Antiraid',
              arg === 'on' ? 'AKTIF (ON)' : 'NONAKTIF (OFF)',
              result.updatedAt,
              arg === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame('Antiraid Diubah', [
            `▪ Fitur pertahanan grup sekarang: *${arg === 'on' ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*.`,
            moderationField('Sebelumnya', `*${result.previous ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 16. /setlimit [jumlah]
      context.commands.register({
        name: 'setlimit',
        description: 'Ubah ambang batas warning sebelum auto-kick',
        category: 'moderation',
        menuOrder: 17,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const arg = commandContext.args[0]?.toLowerCase()
          if (!arg || arg === 'status') {
            await commandContext.reply(renderModerationFrame('Status Batas Warning', [
              moderationField('Batas peringatan sebelum kick', `*${suite.getWarnLimit(group)}*`),
              ...sinceLines(suite.getWarnLimitUpdatedAt(group)),
              moderationNote(`Format: ${commandContext.prefix}setlimit <jumlah|status>`),
            ], { footer: true }))
            return
          }
          const limit = parseInt(arg, 10)
          if (!Number.isInteger(limit) || limit <= 0 || String(limit) !== arg) {
            await commandContext.reply(`Format: ${commandContext.prefix}setlimit <jumlah|status>\nJumlah harus angka positif lebih dari 0.`)
            return
          }

          const result = suite.setWarnLimit(group, limit)
          if (!result.changed) {
            await commandContext.reply(renderModerationFrame('Batas Warning Sudah Sama', [
              `▪ Batas warning sudah *${limit}* kali.`,
              moderationField('Status sekarang', `*${limit}*`),
              ...sinceLines(result.updatedAt),
              moderationNote('Perintah tidak diterapkan ulang karena batasnya memang sudah seperti itu.'),
            ], { footer: true }))
            return
          }
          await commandContext.reply(renderModerationFrame('Batas Warning Diubah', [
            `▪ Batas warning sebelum auto-kick diatur menjadi *${limit}* kali.`,
            moderationField('Sebelumnya', `*${result.previous}*`),
            ...sinceLines(result.updatedAt),
          ]))
        },
      })

      // 17. /welcome on/off [pesan]
      context.commands.register({
        name: 'welcome',
        description: 'Aktif/nonaktifkan pesan sambutan member masuk',
        category: 'moderation',
        menuOrder: 18,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (!state || state === 'status') {
            const current = suite.getWelcomeLeaveSettings(group)
            await commandContext.reply(renderModerationFrame('Status Pesan Welcome', [
              moderationField('Pesan welcome', `*${current.welcomeEnabled ? 'ON' : 'OFF'}*`),
              ...sinceLines(current.welcomeUpdatedAt),
              moderationNote(`Format: ${commandContext.prefix}welcome <on|off|status> [pesan kustom]`),
            ], { footer: true }))
            return
          }
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}welcome <on|off|status> [pesan kustom]`)
            return
          }

          const result = suite.setWelcomeToggle(group, state === 'on')
          const custom = commandContext.args.slice(1).join(' ').trim()
          if (state === 'on' && custom) {
            const config = commandContext.services.get<GroupConfigurationService>('group-configuration')
            config.setWelcome(group, custom, commandContext.message.senderJid ?? 'admin')
          }

          if (!result.changed && !custom) {
            await commandContext.reply(renderAlreadySet(
              state === 'on' ? 'Pesan Welcome Sudah Aktif' : 'Pesan Welcome Sudah Nonaktif',
              'Pesan welcome grup',
              state.toUpperCase(),
              result.updatedAt,
              state === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame(
            result.changed ? 'Pesan Welcome Diubah' : 'Pesan Welcome Sudah Aktif',
            [
              result.changed
                ? `▪ Pesan welcome grup sekarang: *${state.toUpperCase()}*${custom ? ' (template kustom tersimpan)' : ''}.`
                : `▪ Pesan welcome grup sudah aktif: *ON*. Template kustom baru tersimpan.`,
              moderationField('Status sekarang', `*${state.toUpperCase()}*`),
              ...sinceLines(result.updatedAt),
            ],
          ))
        },
      })

      // 18. /left on/off [pesan]
      context.commands.register({
        name: 'left',
        aliases: ['leavetoggle'],
        description: 'Aktif/nonaktifkan pesan perpisahan member keluar',
        category: 'moderation',
        menuOrder: 19,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const suite = getSuiteService(commandContext.services)
          const state = commandContext.args[0]?.toLowerCase()
          if (!state || state === 'status') {
            const current = suite.getWelcomeLeaveSettings(group)
            await commandContext.reply(renderModerationFrame('Status Pesan Leave', [
              moderationField('Pesan leave', `*${current.leaveEnabled ? 'ON' : 'OFF'}*`),
              ...sinceLines(current.leaveUpdatedAt),
              moderationNote(`Format: ${commandContext.prefix}left <on|off|status> [pesan kustom]`),
            ], { footer: true }))
            return
          }
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}left <on|off|status> [pesan kustom]`)
            return
          }

          const result = suite.setLeaveToggle(group, state === 'on')
          const custom = commandContext.args.slice(1).join(' ').trim()
          if (state === 'on' && custom) {
            const config = commandContext.services.get<GroupConfigurationService>('group-configuration')
            config.setLeave(group, custom, commandContext.message.senderJid ?? 'admin')
          }

          if (!result.changed && !custom) {
            await commandContext.reply(renderAlreadySet(
              state === 'on' ? 'Pesan Leave Sudah Aktif' : 'Pesan Leave Sudah Nonaktif',
              'Pesan leave grup',
              state.toUpperCase(),
              result.updatedAt,
              state === 'on',
            ))
            return
          }
          await commandContext.reply(renderModerationFrame(
            result.changed ? 'Pesan Leave Diubah' : 'Pesan Leave Sudah Aktif',
            [
              result.changed
                ? `▪ Pesan leave grup sekarang: *${state.toUpperCase()}*${custom ? ' (template kustom tersimpan)' : ''}.`
                : `▪ Pesan leave grup sudah aktif: *ON*. Template kustom baru tersimpan.`,
              moderationField('Status sekarang', `*${state.toUpperCase()}*`),
              ...sinceLines(result.updatedAt),
            ],
          ))
        },
      })

      // 18a. /leave (Klarifikasi semantik)
      context.commands.register({
        name: 'leave',
        description: 'Petunjuk command leave grup',
        category: 'moderation',
        menuOrder: 20,
        handler: async (commandContext) => {
          await commandContext.reply(renderModerationFrame('Petunjuk Perintah Leave', [
            `▪ Ketik *${commandContext.prefix}setleave <on|off>* untuk mengatur pesan perpisahan member.`,
            `▪ Ketik *${commandContext.prefix}botleave* (khusus Bot Owner) jika ingin mengeluarkan bot dari grup ini.`,
          ]))
        },
      })

      // 18b. /botleave (Khusus Bot Owner)
      context.commands.register({
        name: 'botleave',
        description: 'Perintahkan bot untuk keluar dari grup (Owner only)',
        category: 'moderation',
        menuOrder: 21,
        scope: 'both',
        permission: permissionNames.botOwner,
        handler: async (commandContext) => {
          let targetGroup: string | undefined
          const arg = commandContext.args[0]?.trim()

          if (arg && isGroupJid(arg)) {
            targetGroup = arg
          } else if (isGroupJid(commandContext.message.remoteJid)) {
            targetGroup = commandContext.message.remoteJid
          }

          if (!targetGroup) {
            await commandContext.reply('Format salah! Gunakan `!botleave` langsung di dalam grup, atau `!botleave <jid_grup>` dari private chat.')
            return
          }

          const isRemote = targetGroup !== commandContext.message.remoteJid
          if (isRemote) {
            try {
              await commandContext.whatsapp.sendText(
                targetGroup,
                renderModerationFrame('Bot Meninggalkan Grup', [
                  '▪ Sampai jumpa semua! Bot berpamitan keluar dari grup atas instruksi Owner~ 🌸',
                ]),
              )
            } catch {}
          } else {
            await commandContext.reply(renderModerationFrame('Bot Meninggalkan Grup', [
              '▪ Sampai jumpa semua! Bot berpamitan keluar dari grup atas instruksi Owner~ 🌸',
            ]))
          }

          if (commandContext.whatsapp.groupLeave) {
            try {
              await commandContext.whatsapp.groupLeave(targetGroup)
              if (isRemote) {
                await commandContext.reply(renderModerationFrame('Bot Keluar Grup', [
                  '▪ Berhasil keluar dari grup target.',
                ]))
              }
            } catch (err) {
              commandContext.logger.error({ err, targetGroup }, 'failed to leave group')
              if (isRemote) {
                await commandContext.reply(renderModerationFrame('Bot Gagal Keluar Grup', [
                  `▪ Gagal keluar dari grup target: ${err instanceof Error ? err.message : 'Unknown error'}`,
                ]))
              }
            }
          }
        },
      })

      // 18b. /auditverify
      context.commands.register({
        name: 'auditverify',
        description: 'Verifikasi keutuhan cryptographic hash chain log audit moderasi',
        category: 'moderation',
        menuOrder: 24,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return
          const suite = getSuiteService(commandContext.services)
          const result = suite.verifyAuditChain(group)
          if (result.valid) {
            await commandContext.reply(renderModerationFrame('Verifikasi Audit Moderasi', [
              '▪ [AUDIT CHAIN OK] Hash chain utuh, tidak ada rekaman yang diubah atau dihapus.',
              moderationField('Total event terverifikasi', `${result.totalEvents} entri`),
            ], { footer: true }))
          } else {
            await commandContext.reply(renderModerationFrame('Verifikasi Audit Moderasi', [
              `▪ [AUDIT CHAIN CORRUPT] Integritas audit terputus pada event ID: ${result.brokenAt}!`,
              moderationNote('Segera periksa log database!'),
            ]))
          }
        },
      })

      // 19. /info [@user]
      context.commands.register({
        name: 'info',
        description: 'Lihat info profil pengguna (nama, nomor, role)',
        category: 'group',
        menuOrder: 25,
        handler: async (commandContext) => {
          const target = resolveTargetJid(commandContext) ?? commandContext.message.senderJid
          if (!target) {
            await replyStructured(
              commandContext,
              { kind: 'error', message: 'Target pengguna tidak ditemukan.' },
              'Target pengguna tidak ditemukan.',
            )
            return
          }

          const phone = normalizePhone(target)
          let role = 'Member'

          if (isGroupJid(commandContext.message.remoteJid)) {
            try {
              const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
              const p = getParticipant(metadata, target)
              if (p?.role === 'superadmin') role = 'Owner Grup'
              else if (p?.role === 'admin') role = 'Admin Grup'
            } catch {}
          }

          await commandContext.reply(renderGroupFrame('Informasi Pengguna', [
            groupField('Nomor', `+${phone}`),
            groupField('Role', role),
          ], { footer: true }))
        },
      })

      // 20. /tagme
      context.commands.register({
        name: 'tagme',
        description: 'Sebut diri sendiri di chat grup',
        category: 'group',
        menuOrder: 26,
        handler: async (commandContext) => {
          const sender = commandContext.message.senderJid
          if (!sender) return
          const phone = normalizePhone(sender)
          await commandContext.reply(`▸ Halo @${phone}!`, { mentions: [sender] })
        },
      })

      // --- Inbound Event Listeners ---
      // 1. Blacklist auto-kick on join & Anti-Raid Join Velocity Guard
      context.events.on('group.participants.changed', async (event) => {
        const suite = getSuiteService(context.services)

        // Invalidate admin cache on promote/demote/remove
        if (event.action === 'promote' || event.action === 'demote' || event.action === 'remove') {
          suite.invalidateGroupAdmins(event.groupJid)
        }

        if (event.action !== 'add') return

        for (const jid of event.participantJids) {
          if (suite.isBanned(event.groupJid, jid)) {
            try {
              if (whatsapp.groupParticipantsUpdate) {
                assertParticipantActionsSucceeded(
                  await whatsapp.groupParticipantsUpdate(event.groupJid, [jid], 'remove'),
                  'remove',
                )
              }
              const phone = normalizePhone(jid)
              await whatsapp.sendText(
                event.groupJid,
                `🔨 [DAFTAR HITAM] @${phone} terdaftar di daftar hitam permanen grup ini dan otomatis dikeluarkan.`,
                { mentions: [jid] },
              )
            } catch (err) {
              context.logger.warn({ err, jid }, 'failed to auto-kick banned participant')
            }
          }
        }

        // 2. Anti-Raid Join Velocity Guard & Newcomer Quarantine
        const sec = suite.getSecuritySettings(event.groupJid)
        if (sec.antiraid) {
          const { recentJoins, triggerRaidLock } = suite.recordGroupJoins(
            event.groupJid,
            event.participantJids,
          )

          if (triggerRaidLock) {
            try {
              // R-J2-03: a join burst is only a watch signal now. Joiners are NOT
              // mass-kicked, the group is NOT locked, and the invite link is NOT
              // reset. Only already-suspicious joiners are removed, by the
              // blacklist auto-kick above; the burst joiners stay under the 24h
              // newcomer quarantine (recordGroupJoins) for admin review.
              let adminMentions: string[] = []
              try {
                const meta = await whatsapp.getGroupMetadata(event.groupJid)
                adminMentions = meta.participants
                  .filter((p) => p.role === 'admin' || p.role === 'superadmin')
                  .map((p) => p.jid)
              } catch {}

              await whatsapp.sendText(
                event.groupJid,
                `🚨 [RAID WATCH] Terdeteksi ${recentJoins} akun masuk serentak dalam 10 detik.\nTidak ada yang ditendang otomatis, grup tidak dikunci, dan link undangan tidak direset — pendatang baru masuk karantina 24 jam (link langsung ditindak) dan menunggu peninjauan admin.`,
                { mentions: adminMentions },
              )
            } catch (err) {
              context.logger.error({ err, groupJid: event.groupJid }, 'failed to send anti-raid watch notice')
            }
          }
        }
      })

    },
  }
}
