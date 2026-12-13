import { permissionNames } from '../../permissions.js'
import type {
  CoreMessage,
  GroupModerationAction,
  GroupSettingValue,
  Plugin,
  ServiceRegistryLike,
  WhatsAppPort,
} from '../contracts.js'
import { GroupModerationService, type GroupModerationConfiguredMode } from '../../services/group-moderation-service.js'
import { isGroupJid } from '../validation.js'
import {
  moderationField,
  moderationNote,
  moderationSinceLines,
  renderModerationAlreadyMode,
  renderModerationFrame,
} from '../../services/output-templates-group-moderation.js'

const ACTIONS: readonly GroupModerationAction[] = ['add', 'remove', 'promote', 'demote']
const SETTINGS: readonly GroupSettingValue[] = ['announcement', 'not_announcement', 'locked', 'unlocked']

function groupJid(message: CoreMessage): string | undefined {
  return isGroupJid(message.remoteJid) ? message.remoteJid : undefined
}

function actorJid(message: CoreMessage, whatsapp: WhatsAppPort): string | undefined {
  return message.senderJid ?? whatsapp.userJid
}

function moderationService(context: { services: ServiceRegistryLike }): GroupModerationService {
  return context.services.get<GroupModerationService>('group-moderation')
}

function correlationId(message: CoreMessage, kind: string): string {
  const safeMessageId = message.id.replace(/[^a-zA-Z0-9._:-]/g, '-').slice(0, 96) || 'message'
  return `r2-${kind}-${safeMessageId.replace(/:/g, '-')}`
}

function groupOnlyReply(commandContext: { reply(text: string): Promise<void> }): Promise<void> {
  return commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
}

function renderDenied(code: string): string {
  switch (code) {
    case 'in_progress': return 'Operasi moderasi sedang berjalan. Mohon tunggu.'
    case 'feature_disabled': return 'Fitur aksi moderasi belum diaktifkan untuk grup ini.'
    case 'policy_denied': return 'Aksi moderasi ditolak oleh kebijakan grup.'
    case 'rate_limited': return 'Terlalu banyak aksi moderasi. Coba lagi sebentar lagi.'
    case 'actor_not_admin': return 'Hanya admin grup yang dapat menjalankan perintah ini.'
    case 'bot_not_admin': return 'Bot harus menjadi admin grup terlebih dahulu.'
    case 'role_check_unavailable': return 'Status admin belum dapat diverifikasi saat ini.'
    case 'capability_unavailable': return 'Fitur ini belum didukung oleh koneksi WhatsApp saat ini.'
    case 'transport_timeout': return 'Koneksi WhatsApp timeout. Operasi tidak diulang otomatis.'
    case 'transport_failed': return 'WhatsApp menolak atau gagal menjalankan aksi moderasi.'
    case 'partial': return 'Sebagian target berhasil diproses. Periksa status operasi sebelum mengulang.'
    case 'recovery_required': return 'Status operasi tidak stabil. Jangan ulangi otomatis.'
    default: return 'Aksi moderasi tidak dapat dijalankan dengan aman.'
  }
}

function help(prefix: string): string {
  return [
    `*Perintah Moderasi Grup*`,
    `Format: ${prefix}modaction <add|remove|promote|demote> @member`,
    `Format: ${prefix}groupmode <announcement|not_announcement|locked|unlocked>`,
    `Format: ${prefix}setmodmode <off|dry-run|live> (aktifkan fitur moderasi grup)`,
  ].join('\n')
}

function modModeLabel(mode: string): string {
  if (mode === 'dry-run') return 'mode uji tanpa tindakan'
  if (mode === 'live') return 'aktif'
  return 'mati'
}

export function createGroupModerationPlugin(_whatsapp: WhatsAppPort): Plugin {
  return {
    name: 'group-moderation',
    version: '0.1.0',
    load(context) {
      context.commands.register({
        name: 'modaction',
        aliases: ['moderate'],
        description: 'Run a guarded participant moderation action',
        category: 'moderation',
        hidden: true,
        menuOrder: 20,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = groupJid(commandContext.message)
          if (!group) return groupOnlyReply(commandContext)
          const action = commandContext.args[0]?.toLowerCase() as GroupModerationAction | undefined
          const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          const bot = commandContext.whatsapp.userJid
          if (!action || !ACTIONS.includes(action) || !target || !actor || !bot) {
            await commandContext.reply(help(commandContext.prefix))
            return
          }
          const service = moderationService(commandContext)
          const configuredMode = service.getMode(group).mode
          if (configuredMode === 'off') {
            await commandContext.reply('Fitur moderation actions belum diaktifkan untuk grup ini.')
            return
          }
          const planned = await service.planAction({
            groupJid: group,
            actorJid: actor,
            botJid: bot,
            correlationId: correlationId(commandContext.message, `participant-${action}`),
            mode: configuredMode,
            action,
            targetJids: [target],
          }, commandContext.whatsapp)
          if (planned.kind === 'denied') {
            await commandContext.reply(renderDenied(planned.code))
            return
          }
          if (planned.kind === 'duplicate') {
            await commandContext.reply(`Operasi ini sudah diproses atau sedang berjalan (ID: ${planned.record.operationId.slice(0, 8)}).`)
            return
          }
          const result = await service.executeAction(planned.record.operationId, commandContext.whatsapp)
          if (result.kind === 'denied') {
            await commandContext.reply(`${renderDenied(result.code)}\nID: ${result.record?.operationId.slice(0, 8) ?? planned.record.operationId.slice(0, 8)}`)
            return
          }
          const statuses = result.participantResults ?? []
          const okCount = statuses.filter((item) => item.status === 'ok').length
          await commandContext.reply(renderModerationFrame('Aksi Moderasi Selesai', [
            `▪ Aksi *${action}* selesai (${result.record.mode}).`,
            moderationNote(`Target diproses: ${okCount}/${planned.record.targetCount}`),
            moderationNote(`ID: ${result.record.operationId.slice(0, 8)}`),
          ], { footer: true }))
        },
      })

      // PENDING: collides with the `groupmode` alias of `setgroup` in group-context, which
      // registers first (src/index.ts). register() throws here and cleanup() rolls back
      // this plugin's earlier commands too, so `!modaction` disappears with it. Renaming
      // either side changes a user-visible command, so it waits on a product decision.
      context.commands.register({
        name: 'groupmode',
        description: 'Update guarded group settings',
        category: 'moderation',
        menuOrder: 21,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = groupJid(commandContext.message)
          if (!group) return groupOnlyReply(commandContext)
          const setting = commandContext.args[0]?.toLowerCase() as GroupSettingValue | undefined
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          const bot = commandContext.whatsapp.userJid
          if (!setting || !SETTINGS.includes(setting) || !actor || !bot) {
            await commandContext.reply(`Format: ${commandContext.prefix}groupmode <${SETTINGS.join('|')}>`)
            return
          }
          const service = moderationService(commandContext)
          const configuredMode = service.getMode(group).mode
          if (configuredMode === 'off') {
            await commandContext.reply('Fitur moderation actions belum diaktifkan untuk grup ini.')
            return
          }
          const planned = await service.planAction({
            groupJid: group,
            actorJid: actor,
            botJid: bot,
            correlationId: correlationId(commandContext.message, `setting-${setting}`),
            mode: configuredMode,
            setting,
          }, commandContext.whatsapp)
          if (planned.kind === 'denied') {
            await commandContext.reply(renderDenied(planned.code))
            return
          }
          if (planned.kind === 'duplicate') {
            await commandContext.reply(`Operasi ini sudah diproses atau sedang berjalan (ID: ${planned.record.operationId.slice(0, 8)}).`)
            return
          }
          const result = await service.executeAction(planned.record.operationId, commandContext.whatsapp)
          await commandContext.reply(result.kind === 'denied'
            ? `${renderDenied(result.code)}\nID: ${result.record?.operationId.slice(0, 8) ?? planned.record.operationId.slice(0, 8)}`
            : renderModerationFrame('Mode Grup Diubah', [
                `▪ Mode grup berhasil diubah menjadi *${setting}*.`,
                moderationNote(`ID: ${result.record.operationId.slice(0, 8)}`),
              ]))
        },
      })

      // R-J2-02: !modaction/!groupmode were dead because no caller ever set a mode
      // (getMode defaults to 'off'). This admin command wires setMode so the
      // guarded R2 actions can actually be enabled per group.
      context.commands.register({
        name: 'setmodmode',
        description: 'Atur mode moderasi grup (off, dry-run, live)',
        category: 'moderation',
        hidden: true,
        menuOrder: 23,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = groupJid(commandContext.message)
          if (!group) return groupOnlyReply(commandContext)
          const mode = commandContext.args[0]?.toLowerCase() as GroupModerationConfiguredMode | undefined
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          const service = moderationService(commandContext)
          if (!mode || !['off', 'dry-run', 'live'].includes(mode) || !actor) {
            await commandContext.reply(`Format: ${commandContext.prefix}setmodmode <off|dry-run|live>\nMode saat ini: ${modModeLabel(service.getMode(group).mode)}`)
            return
          }
          const current = service.getMode(group)
          if (current.mode === mode) {
            await commandContext.reply(renderModerationAlreadyMode(
              'Mode Moderasi Sudah Sama',
              'Mode moderasi grup',
              modModeLabel(mode),
              current.updatedAt,
            ))
            return
          }
          const updated = service.setMode(group, mode, actor)
          await commandContext.reply(renderModerationFrame('Mode Moderasi Diubah', [
            `▪ Mode moderasi grup diubah menjadi *${modModeLabel(updated.mode)}*.`,
            moderationField('Sebelumnya', `*${modModeLabel(current.mode)}*`),
            ...moderationSinceLines(updated.updatedAt),
            moderationNote(updated.mode === 'off'
              ? `${commandContext.prefix}modaction dan ${commandContext.prefix}groupmode nonaktif.`
              : `${commandContext.prefix}modaction dan ${commandContext.prefix}groupmode aktif.`),
          ]))
        },
      })

      context.commands.register({
        name: 'modstatus',
        description: 'Show guarded moderation action status',
        category: 'moderation',
        hidden: true,
        menuOrder: 22,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = groupJid(commandContext.message)
          if (!group) return groupOnlyReply(commandContext)
          const service = moderationService(commandContext)
          const settings = service.getMode(group)
          const recent = service.listOperations(group, undefined, 5)
          await commandContext.reply(renderModerationFrame('Status Moderasi Grup', [
            moderationField('Mode', `*${settings.mode}*`),
            ...moderationSinceLines(settings.updatedAt),
            moderationField('Riwayat operasi', recent.length),
          ], { footer: true }))
        },
      })
    },
  }
}
