import type { CoreMessage, Plugin, WhatsAppPort } from '../contracts.js'
import { isGroupJid } from '../validation.js'
import { DndService } from '../../services/dnd/service.js'
import { GroupConfigurationService } from '../../services/group-configuration-service.js'

export interface DndPluginOptions {
  readonly service?: DndService
}

function toEnvelope(message: CoreMessage, botJid?: string) {
  const senderJid = message.senderJid ?? message.remoteJid
  const isBotMentioned = Boolean(
    botJid &&
      message.mentionedJids?.some((m) => (m.split(':')[0] ?? m) === (botJid.split(':')[0] ?? botJid)),
  )
  return {
    messageId: message.id,
    chatJid: message.remoteJid,
    senderJid,
    text: message.text ?? message.buttonId ?? '',
    receivedAt: message.receivedAt ?? message.timestamp,
    quotedMessageId: message.quotedMessageId,
    quotedSenderJid: message.quotedSenderJid,
    isBotMentioned,
    isFromMe: message.fromMe,
  }
}

export function createDndPlugin(whatsapp: WhatsAppPort, options: DndPluginOptions = {}): Plugin {
  return {
    name: 'dnd',
    version: '0.3.2',
    dependencies: ['menu'],
    load(context) {
      const service = options.service ?? context.services.get<DndService>('dnd')
      service.attachWhatsApp(whatsapp)

      const resolvePrefix = (remoteJid: string): string => {
        if (isGroupJid(remoteJid) && context.services.has('group-configuration')) {
          try {
            return context.services
              .get<GroupConfigurationService>('group-configuration')
              .resolvePrefix(remoteJid, context.config.commandPrefix)
          } catch {
            return context.config.commandPrefix
          }
        }
        return context.config.commandPrefix
      }

      // Main !dnd command (group & PC)
      context.commands.register({
        name: 'dnd',
        description: 'Main petualangan D&D Lonceng Kabut (Chlona sebagai pengelola meja)',
        category: 'fun',
        menuOrder: 4,
        scope: 'both',
        cooldownMs: 0,
        userRateLimitMax: 60,
        handler: async (ctx) => {
          const env = toEnvelope(ctx.message, whatsapp.userJid)
          await service.handleDndCommand(env, ctx.args, ctx.prefix)
        },
      })

      // !dm command (PC-only owner directive; silently ignored in groups — never executes, quotes, or forwards to AI)
      context.commands.register({
        name: 'dm',
        description: 'Arahan DM pemilik campaign melalui chat pribadi (PC) untuk D&D Lonceng Kabut',
        category: 'fun',
        menuOrder: 5,
        scope: 'both',
        cooldownMs: 0,
        userRateLimitMax: 60,
        handler: async (ctx) => {
          if (isGroupJid(ctx.message.remoteJid)) return
          const env = toEnvelope(ctx.message, whatsapp.userJid)
          await service.handleDmCommand(env, ctx.args, ctx.prefix)
        },
      })

      // Non-command intake: exact safety phrases, quoted replies to active bot cards/menus, waiting PC forms
      context.events.on('message.received', async (message) => {
        if (message.fromMe) return
        const text = (message.text ?? message.buttonId)?.trim()
        if (!text) return
        const prefix = resolvePrefix(message.remoteJid)
        // Skip command messages — already dispatched via CommandRegistry
        if (text.startsWith(prefix) || text.startsWith(context.config.commandPrefix)) return
        await service.handleAmbientMessage(toEnvelope(message, whatsapp.userJid), prefix)
      })

      // Verified group participant leave handling
      context.events.on('group.participants.changed', async (event) => {
        if (event.action !== 'remove') return
        await service.handleParticipantLeave(event.groupJid, event.participantJids)
      })
    },
  }
}
