import type {
  CommandContext,
  Plugin,
  WhatsAppGroupMetadata,
  WhatsAppGroupParticipant,
} from '../contracts.js'
import { permissionNames, isSameJid } from '../../permissions.js'
import { isGroupJid } from '../validation.js'
import {
  GroupConfigurationService,
  MAX_GROUP_MESSAGE_LENGTH,
  MAX_GROUP_RULES_LENGTH,
  SUPPORTED_GROUP_LANGUAGES,
  isValidGroupTimezone,
} from '../../services/group-configuration-service.js'
import { replyStructured } from '../../services/output-formatter.js'
import {
  renderGroupInfoTemplate,
  renderGroupRulesTemplate,
  renderMemberCountTemplate,
  renderMemberInfoTemplate,
  renderParticipantListTemplate,
  renderUserPermissionTemplate,
} from '../../services/output-templates.js'
import {
  groupField,
  groupNote,
  moderationNote,
  renderGroupFrame,
  renderModerationFrame,
} from '../../services/output-templates-group-moderation.js'

const PAGE_SIZE = 25

function userLabel(jid: string): string {
  const user = jid.split('@')[0]?.split(':')[0] ?? jid
  return `@${user}`
}

function mentionOptions(jids: readonly string[]) {
  const mentions = [...new Set(jids)]
  return mentions.length > 0 ? { mentions } : undefined
}

function isGroup(context: CommandContext): boolean {
  return isGroupJid(context.message.remoteJid)
}

async function requireGroup(context: CommandContext): Promise<boolean> {
  if (isGroup(context)) return true
  await context.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
  return false
}

/** Varian terstruktur untuk command kategori group (formatter v0.1). */
async function requireGroupStructured(context: CommandContext): Promise<boolean> {
  if (isGroup(context)) return true
  await replyStructured(
    context,
    { kind: 'error', message: 'Command ini hanya dapat digunakan di dalam grup WhatsApp.' },
    'Command ini hanya dapat digunakan di dalam grup WhatsApp.',
  )
  return false
}

function participantRoleLabel(role: WhatsAppGroupParticipant['role']): string {
  if (role === 'superadmin') return 'Creator'
  if (role === 'admin') return 'Admin'
  return 'Member'
}

function isBotOwner(context: CommandContext, jid: string | undefined): boolean {
  if (!context.config.botOwnerJid || !jid) return false
  return isSameJid(context.config.botOwnerJid, jid)
}

function roleLabel(context: CommandContext, participant: WhatsAppGroupParticipant): string {
  return isBotOwner(context, participant.jid) ? 'Bot Owner' : participantRoleLabel(participant.role)
}

function findParticipant(metadata: WhatsAppGroupMetadata, jid: string | undefined): WhatsAppGroupParticipant | undefined {
  if (!jid) return undefined
  const normalized = jid.split(':')[0]
  return metadata.participants.find((participant) => participant.jid.split(':')[0] === normalized)
}

function groupConfiguration(context: CommandContext): GroupConfigurationService {
  return context.services.get<GroupConfigurationService>('group-configuration')
}

async function requireOocContext(_context: CommandContext): Promise<boolean> {
  return true
}

function updateActor(context: CommandContext): string {
  return context.message.senderJid ?? context.whatsapp.userJid ?? 'unknown'
}

function parseHistoryLimit(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) return 10
  return Math.min(Math.max(Number(value), 1), 10)
}

function historyPreview(value: string): string {
  return value.length > 300 ? `${value.slice(0, 297)}...` : value
}

function formatHistoryTime(timestamp: number, timezone: string, language: 'id' | 'en'): string {
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(timestamp))
}

function renderGroupInfo(metadata: WhatsAppGroupMetadata, botJid?: string): string {
  const adminCount = metadata.participants.filter((participant) => participant.role === 'admin' || participant.role === 'superadmin').length
  const bot = findParticipant(metadata, botJid)
  return renderGroupInfoTemplate({
    subject: metadata.subject,
    totalUser: metadata.participants.length,
    adminCount,
    botRole: bot ? participantRoleLabel(bot.role) : 'Tidak terdeteksi',
    description: metadata.description,
  })
}

function renderParticipantList(
  metadata: WhatsAppGroupMetadata,
  participants: readonly WhatsAppGroupParticipant[],
  nextCommand: 'admins' | 'members',
  page: number,
  prefix: string,
): { text: string; mentions: readonly string[] } {
  const totalPages = Math.max(1, Math.ceil(participants.length / PAGE_SIZE))
  const currentPage = Math.min(Math.max(page, 1), totalPages)
  const start = (currentPage - 1) * PAGE_SIZE
  const visible = participants.slice(start, start + PAGE_SIZE)
  return {
    text: renderParticipantListTemplate({
      kind: nextCommand,
      subject: metadata.subject,
      page: currentPage,
      totalPages,
      total: participants.length,
      entries: visible.map((participant) => ({
        userLabel: userLabel(participant.jid),
        roleLabel: participantRoleLabel(participant.role),
      })),
      startIndex: start + 1,
      prefix,
    }),
    mentions: visible.map((participant) => participant.jid),
  }
}

function parsePage(value: string | undefined): number {
  return value && /^\d+$/.test(value) ? Math.max(1, Number(value)) : 1
}

function memberTargetJid(context: CommandContext): string | undefined {
  return context.message.mentionedJids?.[0] ?? context.message.quotedSenderJid
}

function targetJid(context: CommandContext): string | undefined {
  return memberTargetJid(context) ?? context.message.senderJid
}

export const groupPlugin: Plugin = {
  name: 'group-foundation',
  version: '0.1.0',
  load(context) {
    context.commands.register({
      name: 'groupinfo',
      aliases: ['ginfo'],
      description: 'Show group metadata and bot status',
      category: 'group',
      menuOrder: 2,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        await commandContext.reply(renderGroupInfo(metadata, commandContext.whatsapp.userJid))
      },
    })

    context.commands.register({
      name: 'membercount',
      description: 'Show total members and administrators',
      category: 'group',
      menuOrder: 3,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const adminCount = metadata.participants.filter((participant) => participant.role === 'admin' || participant.role === 'superadmin').length
        await commandContext.reply(
          renderMemberCountTemplate(metadata.subject, metadata.participants.length, adminCount),
        )
      },
    })

    context.commands.register({
      name: 'admins',
      aliases: ['adminlist'],
      description: 'List group administrators with clickable mentions',
      category: 'group',
      menuOrder: 4,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const admins = metadata.participants.filter((participant) => participant.role === 'admin' || participant.role === 'superadmin')
        const result = renderParticipantList(metadata, admins, 'admins', parsePage(commandContext.args[0]), commandContext.prefix)
        await commandContext.reply(result.text, mentionOptions(result.mentions))
      },
    })

    context.commands.register({
      name: 'members',
      aliases: ['memberlist'],
      description: 'List group members with pagination',
      category: 'group',
      menuOrder: 5,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const result = renderParticipantList(metadata, metadata.participants, 'members', parsePage(commandContext.args[0]), commandContext.prefix)
        await commandContext.reply(result.text, mentionOptions(result.mentions))
      },
    })

    context.commands.register({
      name: 'memberinfo',
      description: 'Show role information for a mentioned member',
      category: 'group',
      menuOrder: 6,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const target = memberTargetJid(commandContext)
        if (!target) {
          await replyStructured(
            commandContext,
            {
              kind: 'usage',
              command: 'memberinfo',
              description: 'Reply atau mention satu member.',
              prefix: commandContext.prefix,
              args: '@user',
            },
            `Reply atau mention satu member. Contoh: ${commandContext.prefix}memberinfo @user`,
          )
          return
        }
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const participant = findParticipant(metadata, target)
        if (!participant) {
          await replyStructured(
            commandContext,
            { kind: 'error', message: 'Member tersebut tidak ditemukan di metadata grup.' },
            'Member tersebut tidak ditemukan di metadata grup.',
          )
          return
        }
        await commandContext.reply(
          renderMemberInfoTemplate(userLabel(participant.jid), roleLabel(commandContext, participant)),
          mentionOptions([participant.jid]),
        )
      },
    })

    context.commands.register({
      name: 'link',
      aliases: ['invite'],
      description: 'Show the group invite link for administrators',
      category: 'moderation',
      menuOrder: 7,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        const link = await commandContext.whatsapp.getGroupInviteLink(commandContext.message.remoteJid)
        await commandContext.reply(link
          ? renderModerationFrame('Invite Link Grup', [
              '▪ *Tautan:*',
              link,
              moderationNote('Jangan bagikan tautan ini ke pihak yang tidak berkepentingan.'),
            ], { footer: true })
          : 'Invite link grup tidak tersedia saat ini.')
      },
    })

    context.commands.register({
      name: 'rules',
      description: 'Show the current group rules',
      category: 'group',
      menuOrder: 8,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const record = groupConfiguration(commandContext).getRules(commandContext.message.remoteJid)
        await commandContext.reply(
          renderGroupRulesTemplate(metadata.subject, record?.rules, commandContext.prefix),
        )
      },
    })



    context.commands.register({
      name: 'setrules',
      description: 'Set the rules for the current group',
      category: 'moderation',
      menuOrder: 11,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        const rules = commandContext.args.join(' ').trim()
        if (!rules) {
          await commandContext.reply(`Format: ${commandContext.prefix}setrules <aturan grup>\nContoh: ${commandContext.prefix}setrules Saling menghormati sesama member.`)
          return
        }
        if (rules.length > MAX_GROUP_RULES_LENGTH) {
          await commandContext.reply(`Aturan grup terlalu panjang. Maksimal ${MAX_GROUP_RULES_LENGTH} karakter.`)
          return
        }
        const record = groupConfiguration(commandContext).setRules(
          commandContext.message.remoteJid,
          rules,
          updateActor(commandContext),
        )
        await commandContext.reply(renderModerationFrame('Aturan Grup Disimpan', [
          '▪ Aturan grup berhasil disimpan.',
          '',
          record.rules,
        ]))
      },
    })

    context.commands.register({
      name: 'clearrules',
      description: 'Clear the rules for the current group',
      category: 'moderation',
      menuOrder: 12,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        const removed = groupConfiguration(commandContext).clearRules(
          commandContext.message.remoteJid,
          updateActor(commandContext),
        )
        await commandContext.reply(renderModerationFrame('Aturan Grup Dihapus', [
          removed
            ? '▪ Aturan grup berhasil dihapus.'
            : '▪ Belum ada aturan grup yang tersimpan.',
        ]))
      },
    })

    context.commands.register({
      name: 'setwelcome',
      description: 'Set a custom welcome message for the current group',
      category: 'moderation',
      menuOrder: 13,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        if (!(await requireOocContext(commandContext))) return
        const text = commandContext.args.join(' ').trim()
        if (!text) {
          await commandContext.reply(`Format: ${commandContext.prefix}setwelcome <pesan>\nPenanda yang bisa dipakai: {{user}}, {{group}}, dan {{count}}.`)
          return
        }
        if (text.length > MAX_GROUP_MESSAGE_LENGTH) {
          await commandContext.reply(`Pesan welcome terlalu panjang. Maksimal ${MAX_GROUP_MESSAGE_LENGTH} karakter.`)
          return
        }
        groupConfiguration(commandContext).setWelcome(
          commandContext.message.remoteJid,
          text,
          updateActor(commandContext),
        )
        await commandContext.reply(renderModerationFrame('Pesan Welcome Disimpan', [
          '▪ Pesan welcome custom berhasil disimpan.',
        ]))
      },
    })

    context.commands.register({
      name: 'clearwelcome',
      description: 'Clear the custom welcome message for the current group',
      category: 'moderation',
      menuOrder: 14,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        if (!(await requireOocContext(commandContext))) return
        const removed = groupConfiguration(commandContext).clearWelcome(commandContext.message.remoteJid)
        await commandContext.reply(renderModerationFrame('Pesan Welcome Dihapus', [
          removed
            ? '▪ Pesan welcome custom berhasil dihapus. Allybot kembali memakai pesan default.'
            : '▪ Belum ada pesan welcome custom yang tersimpan.',
        ]))
      },
    })

    context.commands.register({
      name: 'setleave',
      description: 'Set a custom leave message for the current group',
      category: 'moderation',
      menuOrder: 15,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        if (!(await requireOocContext(commandContext))) return
        const text = commandContext.args.join(' ').trim()
        if (!text) {
          await commandContext.reply(`Format: ${commandContext.prefix}setleave <pesan>\nPenanda yang bisa dipakai: {{user}}, {{group}}, dan {{count}}.`)
          return
        }
        if (text.length > MAX_GROUP_MESSAGE_LENGTH) {
          await commandContext.reply(`Pesan leave terlalu panjang. Maksimal ${MAX_GROUP_MESSAGE_LENGTH} karakter.`)
          return
        }
        groupConfiguration(commandContext).setLeave(
          commandContext.message.remoteJid,
          text,
          updateActor(commandContext),
        )
        await commandContext.reply(renderModerationFrame('Pesan Leave Disimpan', [
          '▪ Pesan leave custom berhasil disimpan.',
        ]))
      },
    })

    context.commands.register({
      name: 'clearleave',
      description: 'Clear the custom leave message for the current group',
      category: 'moderation',
      menuOrder: 16,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        if (!(await requireOocContext(commandContext))) return
        const removed = groupConfiguration(commandContext).clearLeave(commandContext.message.remoteJid)
        await commandContext.reply(renderModerationFrame('Pesan Leave Dihapus', [
          removed
            ? '▪ Pesan leave custom berhasil dihapus. Allybot kembali memakai pesan default.'
            : '▪ Belum ada pesan leave custom yang tersimpan.',
        ]))
      },
    })



    context.commands.register({
      name: 'prefix',
      description: 'Lihat awalan perintah yang aktif di grup ini',
      category: 'group',
      hidden: true,
      menuOrder: 18,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const configuration = groupConfiguration(commandContext)
        const settings = configuration.getSettings(commandContext.message.remoteJid)
        const override = configuration.getPrefix(commandContext.message.remoteJid)
        await commandContext.reply(renderGroupFrame('Awalan Perintah', [
          groupField('Awalan aktif', `\`${commandContext.prefix}\``),
          groupField('Sumber', override ? 'Diatur khusus grup ini' : 'Awalan bawaan'),
          groupField('Awalan bawaan', `\`${commandContext.config.commandPrefix}\``),
          groupField('Bahasa', settings.language?.language === 'en' ? 'Inggris' : 'Indonesia'),
          groupNote(`Kembali ke bawaan: \`${commandContext.prefix}setprefix default\``),
        ], { footer: true }))
      },
    })

    context.commands.register({
      name: 'setprefix',
      description: 'Atur awalan perintah untuk grup ini',
      category: 'moderation',
      menuOrder: 19,
      permission: permissionNames.groupAdmin,
      handler: async (commandContext) => {
        if (!(await requireGroup(commandContext))) return
        const prefix = commandContext.args.join(' ').trim()
        if (!prefix) {
          await commandContext.reply(`Format: ${commandContext.prefix}setprefix <simbol>\nContoh: ${commandContext.prefix}setprefix ##`)
          return
        }
        if (prefix.toLowerCase() === 'default') {
          const removed = groupConfiguration(commandContext).clearPrefix(commandContext.message.remoteJid)
          await commandContext.reply(renderModerationFrame('Awalan Perintah Direset', [
            removed
              ? `▪ Awalan perintah grup dikembalikan ke awalan bawaan \`${commandContext.config.commandPrefix}\`.`
              : '▪ Awalan perintah grup sudah memakai awalan bawaan.',
          ]))
          return
        }
        if (!/^[!#$%&*+./?@~_\-]{1,4}$/.test(prefix)) {
          await commandContext.reply('Awalan perintah harus terdiri dari 1 sampai 4 simbol yang didukung, tanpa huruf atau spasi.')
          return
        }
        groupConfiguration(commandContext).setPrefix(
          commandContext.message.remoteJid,
          prefix,
          updateActor(commandContext),
        )
        await commandContext.reply(renderModerationFrame('Awalan Perintah Diubah', [
          `▪ Awalan perintah grup berhasil diubah menjadi \`${prefix}\`.`,
          moderationNote(`Gunakan \`${prefix}prefix\` untuk memeriksa statusnya.`),
          moderationNote(`Kembali ke bawaan dengan \`${prefix}setprefix default\`.`),
        ]))
      },
    })





    // !role kini milik sistem roles & moderation (plugins/roles.ts):
    // info role OOC/IC/capability menggantikan tampilan role WA lama.

    context.commands.register({
      name: 'permissions',
      description: 'Show the basic permissions associated with your group role',
      category: 'group',
      menuOrder: 10,
      handler: async (commandContext) => {
        if (!(await requireGroupStructured(commandContext))) return
        const metadata = await commandContext.whatsapp.getGroupMetadata(commandContext.message.remoteJid)
        const participant = findParticipant(metadata, commandContext.message.senderJid)
        const role = participant?.role ?? 'member'
        const botOwner = isBotOwner(commandContext, commandContext.message.senderJid)
        const permissions = botOwner
          ? ['Melihat metadata grup', 'Melihat daftar member', 'Menggunakan command bot owner']
          : role === 'admin' || role === 'superadmin'
            ? ['Melihat metadata grup', 'Melihat daftar member', 'Menggunakan command admin']
            : ['Melihat metadata grup', 'Melihat daftar member']
        await commandContext.reply(
          renderUserPermissionTemplate(
            botOwner ? 'Bot Owner' : participantRoleLabel(role),
            permissions,
          ),
        )
      },
    })
  },
}

export default groupPlugin
