import { jidNormalizedUser } from '@whiskeysockets/baileys'
import { getSpackSession } from '../../services/spack-session.js'
import { permissionNames, isSameJid } from '../../permissions.js'
import type {
  CommandContext,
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

import { normalizeForToxicDetection } from '../../utils/text-normalizer.js'
import { replyStructured } from '../../services/output-formatter.js'
import { evaluateMessageLinks } from '../../utils/link-matcher.js'

const TOXIC_PATTERN = /\b(?:kontol|memek|jembut|anjing|bangsat|babi|pantek|itil|ngentot|bajingan|pepek|tolol|goblok|fuck|bitch|asshole|pussy)\b/i

const SAFE_PHRASES: readonly RegExp[] = [
  /\banjing\s+laut\b/gi,
  /\bbabi\s+hutan\b/gi,
  /\bbabi\s+panggang\b/gi,
  /\bbabi\s+guling\b/gi,
  /\bpussycat\b/gi,
  /\bbitchin\b/gi,
]

function isToxic(text: string): boolean {
  if (!text) return false
  const normalized = normalizeForToxicDetection(text)
  if (!normalized) return false

  let filtered = normalized
  for (const safe of SAFE_PHRASES) {
    filtered = filtered.replace(safe, ' ')
  }

  return TOXIC_PATTERN.test(filtered)
}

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
            await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'remove')
            const suite = getSuiteService(commandContext.services)
            suite.recordAudit(group, actor ?? 'unknown', 'kick', target)
            await commandContext.reply(`👋 @${normalizePhone(target)} telah dikeluarkan dari grup.`, { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to kick member')
            await commandContext.reply('Waduh, belum berhasil ngeluarin dia nih. Coba lagi ya~ 🙏')
          }
        },
      })

      // 2. /ban @user [alasan]
      context.commands.register({
        name: 'ban',
        description: 'Kick dan masukkan user ke daftar blacklist permanen grup',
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
              await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'remove')
            }
            await commandContext.reply(`🔨 [BAN] @${normalizePhone(target)} dikeluarkan dan masuk daftar blacklist grup.\nAlasan: ${reason}`, { mentions: [target] })
          } catch (error) {
            commandContext.logger.warn({ error }, 'ban participant kick failed')
            await commandContext.reply(`🔨 [BAN] @${normalizePhone(target)} telah dicatat di blacklist grup.\nAlasan: ${reason}`, { mentions: [target] })
          }
        },
      })

      // 3. /unban [nomor]
      context.commands.register({
        name: 'unban',
        description: 'Hapus nomor dari daftar blacklist grup',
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
          if (removed) {
            await commandContext.reply(`✅ Nomor ${input} berhasil dihapus dari blacklist grup.`)
          } else {
            await commandContext.reply(`Nomor ${input} nggak ada di daftar blacklist grup ini kok~ 👌`)
          }
        },
      })

      // 4. /mute @user [durasi]
      context.commands.register({
        name: 'mute',
        description: 'Mute member dalam durasi tertentu (pesan dihapus otomatis)',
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

          await commandContext.reply(`🔇 @${normalizePhone(target)} berhasil di-mute selama ${duration.text}. Setiap pesannya akan dihapus otomatis.`, { mentions: [target] })
        },
      })

      // 5. /unmute @user
      context.commands.register({
        name: 'unmute',
        description: 'Hapus status mute sebelum waktunya habis',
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
            await commandContext.reply(`🔊 Status mute untuk @${normalizePhone(target)} telah dicabut.`, { mentions: [target] })
          } else {
            await commandContext.reply(`@${normalizePhone(target)} lagi nggak di-mute kok~ 👌`, { mentions: [target] })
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
            await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'promote')
            await commandContext.reply(`⭐ @${normalizePhone(target)} berhasil dipromosikan menjadi admin grup.`, { mentions: [target] })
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
            await commandContext.whatsapp.groupParticipantsUpdate!(group, [target], 'demote')
            const suite = getSuiteService(commandContext.services)
            suite.recordAudit(group, actor, 'demote', target)
            await commandContext.reply(`🔻 Status admin @${normalizePhone(target)} telah dicabut.`, { mentions: [target] })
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
            const body = [
              '📢 *TAG ALL PANGGILAN ANGGOTA*',
              custom ? `Pesan: ${custom}\n` : '',
              mentionLines,
            ].filter(Boolean).join('\n')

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
            await commandContext.reply(`🧹 Berhasil menghapus ${deleted} pesan dari riwayat.`)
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
            await commandContext.whatsapp.groupSettingUpdate(group, 'announcement')
            await commandContext.reply('🔒 Grup telah dikunci. Sekarang hanya admin yang dapat mengirim pesan.')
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
            await commandContext.whatsapp.groupSettingUpdate(group, 'not_announcement')
            await commandContext.reply('🔓 Kunci grup telah dibuka. Semua anggota dapat mengirim pesan.')
          } catch (error) {
            commandContext.logger.warn({ error }, 'failed to unlock group')
            await commandContext.reply('Gagal membuka kunci grup. Pastikan bot adalah admin.')
          }
        },
      })

      // 13. /antilink on/off
      context.commands.register({
        name: 'antilink',
        description: 'Aktifkan atau nonaktifkan filter link otomatis',
        category: 'moderation',
        menuOrder: 14,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext)
          if (!group) return

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antilink <on|off>`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setAutomod(group, 'antilink', state === 'on')
          await commandContext.reply(`🛡️ Filter antilink sekarang: *${state.toUpperCase()}*.`)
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

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antispam <on|off>`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setAutomod(group, 'antispam', state === 'on')
          await commandContext.reply(`🛡️ Filter antispam sekarang: *${state.toUpperCase()}*.`)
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

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}antitoxic <on|off>`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setAutomod(group, 'antitoxic', state === 'on')
          await commandContext.reply(`🛡️ Filter antitoxic sekarang: *${state.toUpperCase()}*.`)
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
            const current = reactions.isGroupOptedIn(group) ? 'ON' : 'OFF'
            await commandContext.reply(
              `Format: ${commandContext.prefix}reaksi <on|off>\nStatus reaksi spontan Chlona di grup ini: *${current}*.`,
            )
            return
          }

          reactions.setGroupOptIn(
            group,
            state === 'on',
            commandContext.message.senderJid,
          )
          await commandContext.reply(
            state === 'on'
              ? '🌳 Oke, reaksi spontan Chlona di grup ini sekarang *ON*. Sesekali aja ya, biar tetap terasa spesial~'
              : '🌳 Oke, reaksi spontan Chlona di grup ini sekarang *OFF*.',
          )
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
          const mode = commandContext.args[0]?.toLowerCase() as BanStcMode | undefined
          if (mode !== 'on' && mode !== 'strict' && mode !== 'off') {
            const current = suite.getSecuritySettings(group)
            await commandContext.reply(
              `Format: ${commandContext.prefix}banstc <on|strict|off>\n• *on*: Blokir stiker member biasa (admin bebas)\n• *strict*: Blokir stiker semua orang (termasuk admin)\n• *off*: Stiker diizinkan\n\nStatus saat ini: *${current.banstc.toUpperCase()}*`,
            )
            return
          }

          suite.setBanstc(group, mode)
          await commandContext.reply(`🛡️ [BANSTC] Kebijakan stiker grup berhasil diubah ke: *${mode.toUpperCase()}*.`)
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
            await commandContext.reply(
              `Format: ${commandContext.prefix}antiraid <on|off|status>\nStatus antiraid saat ini: *${current.antiraid ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*`,
            )
            return
          }

          if (arg === 'status') {
            const current = suite.getSecuritySettings(group)
            await commandContext.reply(
              `🛡️ [ANTIRAID STATUS] ${current.antiraid ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}\n` +
              `• *Join Velocity Guard*: Kunci grup otomatis + reset link jika >= 3 join dalam 10 detik\n` +
              `• *Newcomer Quarantine*: Akun baru dilarang kirim media & link selama 24 jam pertama\n` +
              `• *Auto-Evict*: Penyerang raid langsung ditendang seketika`,
            )
            return
          }

          suite.setAntiraid(group, arg === 'on')
          await commandContext.reply(`🛡️ [ANTIRAID] Fitur pertahanan grup sekarang: *${arg === 'on' ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}*.`)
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

          const limit = parseInt(commandContext.args[0] ?? '', 10)
          if (!Number.isInteger(limit) || limit <= 0) {
            await commandContext.reply(`Format: ${commandContext.prefix}setlimit <jumlah>\nJumlah harus angka positif lebih dari 0.`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setWarnLimit(group, limit)
          await commandContext.reply(`⚙️ Batas warning sebelum auto-kick diatur menjadi *${limit}* kali.`)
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

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}welcome <on|off> [pesan kustom]`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setWelcomeToggle(group, state === 'on')

          const custom = commandContext.args.slice(1).join(' ').trim()
          if (state === 'on' && custom) {
            const config = commandContext.services.get<GroupConfigurationService>('group-configuration')
            config.setWelcome(group, custom, commandContext.message.senderJid ?? 'admin')
          }

          await commandContext.reply(`🌸 Pesan welcome grup sekarang: *${state.toUpperCase()}*${custom ? ' (template kustom tersimpan)' : ''}.`)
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

          const state = commandContext.args[0]?.toLowerCase()
          if (state !== 'on' && state !== 'off') {
            await commandContext.reply(`Format: ${commandContext.prefix}left <on|off> [pesan kustom]`)
            return
          }

          const suite = getSuiteService(commandContext.services)
          suite.setLeaveToggle(group, state === 'on')

          const custom = commandContext.args.slice(1).join(' ').trim()
          if (state === 'on' && custom) {
            const config = commandContext.services.get<GroupConfigurationService>('group-configuration')
            config.setLeave(group, custom, commandContext.message.senderJid ?? 'admin')
          }

          await commandContext.reply(`🍂 Pesan leave grup sekarang: *${state.toUpperCase()}*${custom ? ' (template kustom tersimpan)' : ''}.`)
        },
      })

      // 18a. /leave (Klarifikasi semantik)
      context.commands.register({
        name: 'leave',
        description: 'Petunjuk command leave grup',
        category: 'moderation',
        menuOrder: 20,
        handler: async (commandContext) => {
          await commandContext.reply(
            `ℹ️ *Petunjuk Perintah Leave:*\n• Ketik *${commandContext.prefix}setleave <on|off>* untuk mengatur pesan perpisahan member.\n• Ketik *${commandContext.prefix}botleave* (khusus Bot Owner) jika ingin mengeluarkan bot dari grup ini.`,
          )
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
                '👋 Sampai jumpa semua! Bot berpamitan keluar dari grup atas instruksi Owner~ 🌸',
              )
            } catch {}
          } else {
            await commandContext.reply('👋 Sampai jumpa semua! Bot berpamitan keluar dari grup atas instruksi Owner~ 🌸')
          }

          if (commandContext.whatsapp.groupLeave) {
            try {
              await commandContext.whatsapp.groupLeave(targetGroup)
              if (isRemote) {
                await commandContext.reply(`✅ Berhasil keluar dari grup \`${targetGroup}\`.`)
              }
            } catch (err) {
              commandContext.logger.error({ err, targetGroup }, 'failed to leave group')
              if (isRemote) {
                await commandContext.reply(`⚠️ Gagal keluar dari grup \`${targetGroup}\`: ${err instanceof Error ? err.message : 'Unknown error'}`)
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
            await commandContext.reply(`🔒 [AUDIT CHAIN OK]\nTotal event terverifikasi: ${result.totalEvents} entri.\nStatus: Hash chain utuh, tidak ada rekaman yang diubah atau dihapus.`)
          } else {
            await commandContext.reply(`⚠️ [AUDIT CHAIN CORRUPT]\nIntegritas audit terputus pada event ID: ${result.brokenAt}!\nSegera periksa log database!`)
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

          await replyStructured(
            commandContext,
            {
              kind: 'info',
              title: 'Informasi Pengguna',
              fields: [
                { label: 'Nomor', value: `+${phone}` },
                { label: 'Role', value: role },
                // Field JID legacy sengaja tidak dibawa: bumbu dapur
                // tidak boleh tampil ke member (spek v0.1 §1.4).
              ],
            },
            [
              '*Informasi Pengguna*',
              `• *Nomor* : +${phone}`,
              `• *Role*  : ${role}`,
              `• *JID*   : ${target}`,
              '*© Allyssea Roleplay Community*',
            ].join('\n'),
          )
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
          await replyStructured(
            commandContext,
            { kind: 'text', text: `Halo @${phone}!` },
            `Halo @${phone}!`,
            { mentions: [sender] },
          )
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
                await whatsapp.groupParticipantsUpdate(event.groupJid, [jid], 'remove')
              }
              const phone = normalizePhone(jid)
              await whatsapp.sendText(
                event.groupJid,
                `🔨 [BLACKLIST] @${phone} terdaftar di blacklist permanen grup ini dan otomatis dikeluarkan.`,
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

      // 2. Inbound Message Filters: Mute, Antilink, Antispam, Antitoxic
      context.events.on('message.received', async (message: CoreMessage) => {
        const group = message.remoteJid
        if (!isGroupJid(group) || message.fromMe || !message.senderJid) return

        const suite = getSuiteService(context.services)
        const sender = message.senderJid
        const text = message.text?.trim()

        // Cek Mute
        if (suite.isMuted(group, sender)) {
          if (isWerewolfEmergencyStopExempt(suite, group, sender, message)) {
            return
          }
          if (whatsapp.deleteMessage) {
            try {
              await whatsapp.deleteMessage(
                group,
                message.rawKey ?? {
                  id: message.id,
                  remoteJid: group,
                  participant: sender,
                  fromMe: false,
                },
              )
            } catch {}
          }
          return
        }

        // Cek Security Settings (banstc & antiraid quarantine)
        const security = suite.getSecuritySettings(group)

        // 1. banstc (Sticker Policy Enforcement)
        const isSticker =
          message.media?.kind === 'sticker' ||
          (message.media?.kind === 'document' && message.media.mimeType === 'image/webp')

        if (isSticker && security.banstc !== 'off') {
          // Fast-Path: In strict mode, NOBODY is exempt (not even admins). Instant deletion!
          if (security.banstc === 'strict') {
            if (whatsapp.deleteMessage) {
              void whatsapp
                .deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
                .catch((err) => {
                  context.logger.warn({ err, groupJid: group }, 'failed to delete banned sticker in strict mode')
                })
            }

            const strikes = suite.addStickerStrike(group, sender, 3_600_000)
            const phone = normalizePhone(sender)
            if (strikes >= 3) {
              if (whatsapp.groupParticipantsUpdate) {
                void whatsapp
                  .groupParticipantsUpdate(group, [jidNormalizedUser(sender)], 'remove')
                  .then(async () => {
                    suite.clearStickerStrikes(group, sender)
                    await whatsapp.sendText(
                      group,
                      `🔨 [BANSTC] @${phone} dikeluarkan dari grup karena melanggar larangan stiker (3/3).`,
                      { mentions: [sender] },
                    )
                  })
                  .catch((err) => {
                    context.logger.warn({ err, sender }, 'failed to kick sticker violator in strict mode')
                  })
              }
            }
            return
          }

          // In 'on' mode: Admins are exempt. Use fast in-memory cache!
          let senderIsAdmin = suite.isSenderAdminCached(group, sender)
          if (senderIsAdmin === undefined) {
            try {
              const metadata = await whatsapp.getGroupMetadata(group)
              const adminJids = metadata.participants
                .filter((p) => p.role === 'admin' || p.role === 'superadmin')
                .map((p) => p.jid)
              suite.cacheGroupAdmins(group, adminJids)
              senderIsAdmin = suite.isSenderAdminCached(group, sender) ?? false
            } catch {
              senderIsAdmin = false
            }
          }

          if (!senderIsAdmin) {
            if (whatsapp.deleteMessage) {
              void whatsapp
                .deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
                .catch((err) => {
                  context.logger.warn({ err, groupJid: group }, 'failed to delete banned sticker')
                })
            }

            const strikes = suite.addStickerStrike(group, sender, 3_600_000)
            const phone = normalizePhone(sender)
            if (strikes >= 3) {
              if (whatsapp.groupParticipantsUpdate) {
                void whatsapp
                  .groupParticipantsUpdate(group, [jidNormalizedUser(sender)], 'remove')
                  .then(async () => {
                    suite.clearStickerStrikes(group, sender)
                    await whatsapp.sendText(
                      group,
                      `🔨 [BANSTC] @${phone} dikeluarkan dari grup karena melanggar larangan stiker (3/3).`,
                      { mentions: [sender] },
                    )
                  })
                  .catch((err) => {
                    context.logger.warn({ err, sender }, 'failed to kick sticker violator')
                  })
              }
            }
            return
          }
        }

        // 2. antiraid: Newcomer Media & Link Quarantine (24h Window)
        if (security.antiraid && suite.isQuarantined(group, sender)) {
          const isOwnerNewcomer = Boolean(context.config.botOwnerJid && isSameJid(sender, context.config.botOwnerJid))
          if (isOwnerNewcomer) {
            suite.removeQuarantine(group, sender)
          } else {
            let senderIsAdmin = suite.isSenderAdminCached(group, sender) ?? false
            if (!senderIsAdmin) {
              try {
                const metadata = await whatsapp.getGroupMetadata(group)
                const aliases = suite.resolveAliases(sender)
                senderIsAdmin = aliases.some((a) => isAdmin(metadata, a))
              } catch {}
            }

            if (!senderIsAdmin) {
              const hasLink = /(?:https?:\/\/|chat\.whatsapp\.com)[^\s<>]+/i.test(text || '')

              if (hasLink) {
                if (whatsapp.deleteMessage) {
                  try {
                    await whatsapp.deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
                  } catch {}
                }
                const phone = normalizePhone(sender)
                if (whatsapp.groupParticipantsUpdate) {
                  try {
                    await whatsapp.groupParticipantsUpdate(group, [jidNormalizedUser(sender)], 'remove')
                    suite.removeQuarantine(group, sender)
                    await whatsapp.sendText(
                      group,
                      `🛡️ [ANTIRAID] Akun @${phone} dikeluarkan otomatis karena mengirim link selama masa karantina 24 jam.`,
                      { mentions: [sender] },
                    )
                  } catch (err) {
                    context.logger.warn({ err, sender }, 'failed to kick quarantined newcomer')
                  }
                }
                return
              }
            }
          }
        }

        // Cek automod settings dulu (SQLite lookup cepat)
        const automod = suite.getAutomod(group)
        if (!automod.antispam && !automod.antilink && !automod.antitoxic) return

        // Bypass cepat untuk Owner & Admin grup (menggunakan cache + alias LID) SEBELUM evaluasi spam agar admin/owner tidak pernah terkena mute otomatis
        const isBotOwnerSender = Boolean(context.config.botOwnerJid && isSameJid(sender, context.config.botOwnerJid))
        if (isBotOwnerSender) return

        let senderIsAdmin = suite.isSenderAdminCached(group, sender)
        if (senderIsAdmin === undefined) {
          try {
            const metadata = await whatsapp.getGroupMetadata(group)
            const adminJids = metadata.participants
              .filter((p) => p.role === 'admin' || p.role === 'superadmin')
              .map((p) => p.jid)
            suite.cacheGroupAdmins(group, adminJids)
            const aliases = suite.resolveAliases(sender)
            senderIsAdmin = aliases.some((a) => isAdmin(metadata, a))
          } catch {
            senderIsAdmin = false
          }
        }
        if (senderIsAdmin) return

        const isMediaMsg = Boolean(
          message.media?.kind === 'image' ||
          message.media?.kind === 'sticker' ||
          message.media?.kind === 'video',
        )
        const activeSpack = getSpackSession(group)
        const isSpackMedia = Boolean(
          isMediaMsg &&
          activeSpack &&
          (!activeSpack.actorJid || isSameJid(activeSpack.actorJid, sender)),
        )

        const spamEval = automod.antispam && !isSpackMedia
          ? suite.evaluateDetailedSpam(group, sender, text || '', undefined, undefined, isMediaMsg)
          : { violated: false, tier: 0 as const, shouldWarn: false }
        const isSpam = spamEval.violated

        let linkEval: ReturnType<typeof evaluateMessageLinks> | undefined
        if (automod.antilink && text) {
          const inviteLink = await suite.getCachedGroupInviteLink(group, async () => {
            if (whatsapp.getGroupInviteLink) {
              return await whatsapp.getGroupInviteLink(group)
            }
            return undefined
          })
          linkEval = evaluateMessageLinks(text, inviteLink)
        }

        const isLinkForbidden = Boolean(linkEval?.hasForbiddenLinks)
        const isToxicContent = automod.antitoxic && text ? isToxic(text) : false

        if (!isSpam && !isLinkForbidden && !isToxicContent) return

        // Dry-run gate: jika group safety mode adalah dry-run, serahkan ke logger case dan jangan lakukan aksi destruktif automod
        if (isSafetyDryRun(context.services, group)) {
          context.logger.info(
            { groupJid: group, senderJid: sender, isSpam, isLinkForbidden, isToxicContent },
            'automod action suppressed by active safety dry-run',
          )
          return
        }

        // Cek Antispam
        if (isSpam) {
          if (whatsapp.deleteMessage) {
            try {
              await whatsapp.deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
            } catch (err) {
              context.logger.warn({ err, groupJid: group }, 'failed to delete spam message')
            }
          }
          const phone = normalizePhone(sender)
          if (spamEval.tier === 1 && spamEval.shouldWarn) {
            await whatsapp.sendText(
              group,
              `⚠️ @${phone} Tenang dulu! Terdeteksi spam / pesan berulang terlalu cepat.`,
              { mentions: [sender] },
            )
          } else if (spamEval.tier === 2) {
            suite.mute(group, sender, whatsapp.userJid ?? 'system', 5 * 60 * 1000)
            await whatsapp.sendText(
              group,
              `⚠️ @${phone} terdeteksi spam terus menerus dan di-mute otomatis selama 5 menit.`,
              { mentions: [sender] },
            )
          }
          return
        }

        // Cek Antilink
        if (isLinkForbidden) {
          if (whatsapp.deleteMessage) {
            try {
              await whatsapp.deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
            } catch (err) {
              context.logger.warn({ err, groupJid: group }, 'failed to delete link message')
            }
          }
          const phone = normalizePhone(sender)
          await whatsapp.sendText(
            group,
            `⚠️ Dilarang mengirim tautan/link di grup ini, @${phone}. Pesanmu telah dihapus.`,
            { mentions: [sender] },
          )
          return
        }

        // Cek Antitoxic
        if (isToxicContent) {
          context.logger.info({ groupJid: group, senderJid: sender }, 'toxic message deleted silently by automod')
          try {
            if (whatsapp.deleteMessage) {
              await whatsapp.deleteMessage(group, message.rawKey ?? { id: message.id, remoteJid: group, participant: sender })
            }
          } catch (err) {
            context.logger.warn({ err, groupJid: group }, 'failed to delete toxic message')
          }
          return
        }
      })
    },
  }
}
