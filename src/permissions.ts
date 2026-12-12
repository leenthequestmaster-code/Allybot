import { jidNormalizedUser } from '@whiskeysockets/baileys'
import type { CommandContext, WhatsAppPort } from './framework/contracts.js'
import { isGroupJid } from './framework/validation.js'
import type { DeveloperModeService } from './services/developer-mode-service.js'
import type { RoleService } from './services/role-service.js'

export const permissionNames = {
  botOwner: 'bot.owner',
  groupAdmin: 'group.admin',
  groupAdminOrBotOwner: 'group.admin.or.bot.owner',
  groupOwner: 'group.owner',
  developerModeObserver: 'developer.mode.observer',
  developerModeGroupObserver: 'developer.mode.group.observer',
} as const

export function bareJid(jid: string): string {
  if (!jid) return ''
  const withDomain = jid.includes('@') ? jid : `${jid}@s.whatsapp.net`
  return jidNormalizedUser(withDomain)
}

export function normalizePhoneJid(value?: string): string | undefined {
  if (!value) return undefined
  return bareJid(value.includes('@') ? value : `${value}@s.whatsapp.net`)
}

export function isSameJid(left?: string, right?: string): boolean {
  if (!left || !right) return false
  return bareJid(left) === bareJid(right)
}

export function createPermissionResolver(
  whatsapp: WhatsAppPort,
  botOwnerJid?: string,
): (permission: string, context: CommandContext) => Promise<boolean> {
  const normalizedBotOwnerJid = normalizePhoneJid(botOwnerJid)

  const checkIsOwner = (jid?: string, context?: CommandContext): boolean => {
    if (!jid || !normalizedBotOwnerJid) return false
    if (isSameJid(jid, normalizedBotOwnerJid)) return true
    if (context?.services.has('gatekeeper')) {
      try {
        const gk = context.services.get<any>('gatekeeper')
        if (typeof gk.isOwner === 'function' && gk.isOwner(jid)) return true
      } catch {}
    }
    return false
  }

  const evaluateLegacy = async (permission: string, context: CommandContext): Promise<{ allow: boolean; isWaGroupAdmin?: boolean }> => {
    const senderJid = context.message.senderJid
    if (!senderJid) return { allow: false }

    if (permission === permissionNames.botOwner) {
      return { allow: checkIsOwner(senderJid, context) }
    }

    if (permission === permissionNames.developerModeObserver || permission === permissionNames.developerModeGroupObserver) {
      const isGroupChat = isGroupJid(context.message.remoteJid)
      if (permission === permissionNames.developerModeObserver && isGroupChat) {
        if (context.services.has('developer-mode')) {
          context.services.get<DeveloperModeService>('developer-mode').recordBoundaryDenied(senderJid, 'private-chat-only')
        }
        return { allow: false }
      }
      if (permission === permissionNames.developerModeGroupObserver && !isGroupChat) return { allow: false }
      if (checkIsOwner(senderJid, context)) return { allow: true }
      if (!context.services.has('developer-mode')) return { allow: false }
      const developerMode = context.services.get<DeveloperModeService>('developer-mode')
      try {
        return { allow: developerMode.evaluate(senderJid, 'observer').allowed }
      } catch {
        return { allow: false }
      }
    }

    if (!isGroupJid(context.message.remoteJid)) return { allow: false }

    let metadata: Awaited<ReturnType<WhatsAppPort['getGroupMetadata']>>
    try {
      metadata = await whatsapp.getGroupMetadata(context.message.remoteJid)
    } catch {
      // Legacy lama: owner lolos group.admin tanpa metadata; selain itu deny.
      if ((permission === permissionNames.groupAdmin || permission === permissionNames.groupAdminOrBotOwner) && checkIsOwner(senderJid, context)) {
        return { allow: true, isWaGroupAdmin: false }
      }
      return { allow: false, isWaGroupAdmin: false }
    }
    // Administrator virtual: peserta admin WA, dicocokkan juga via alias
    // LID/PN gatekeeper supaya admin ber-LID tidak hilang dari resolver.
    const aliases = context.services.has('gatekeeper')
      ? (context.services.get<any>('gatekeeper').getIdentityAliases?.(senderJid) ?? [senderJid])
      : [senderJid]
    const sender = metadata.participants.find((participant) =>
      aliases.some((alias: string) => isSameJid(participant.jid, alias)),
    )
    const isWaGroupAdmin = sender?.role === 'admin' || sender?.role === 'superadmin'

    if ((permission === permissionNames.groupAdmin || permission === permissionNames.groupAdminOrBotOwner) && checkIsOwner(senderJid, context)) {
      return { allow: true, isWaGroupAdmin }
    }
    if (!sender) return { allow: false, isWaGroupAdmin: false }

    if (permission === permissionNames.groupAdmin || permission === permissionNames.groupAdminOrBotOwner) {
      return { allow: isWaGroupAdmin, isWaGroupAdmin }
    }

    if (permission === permissionNames.groupOwner) {
      return { allow: sender.role === 'superadmin' || isSameJid(metadata.ownerJid, senderJid), isWaGroupAdmin }
    }

    return { allow: false, isWaGroupAdmin }
  }

  const shadowLogSeen = new Map<string, number>()

  return async (permission, context) => {
    const legacy = await evaluateLegacy(permission, context)
    const mode = context.config.rolePermissionMode ?? 'shadow'
    const senderJid = context.message.senderJid
    if (mode === 'legacy' || !senderJid || !context.services.has('roles')) return legacy.allow
    if (permission.startsWith('developer.mode.')) return legacy.allow
    try {
      const roles = context.services.get<RoleService>('roles')
      const groupJid = isGroupJid(context.message.remoteJid) ? context.message.remoteJid : undefined
      const groupKind = groupJid && context.services.has('gatekeeper')
        ? context.services.get<any>('gatekeeper').getGroupKind?.(groupJid)
        : undefined
      const subject = roles.resolveSubject(senderJid, {
        groupJid,
        groupKind,
        isWaGroupAdmin: legacy.isWaGroupAdmin,
      })
      const shadow = roles.evaluateShadowPermission(permission, subject)
      const reason = shadow.allow === legacy.allow ? 'match' : shadow.reason
      roles.recordShadowStat({
        command: context.commandName,
        legacyRule: permission,
        legacyAllow: legacy.allow,
        shadowAllow: shadow.allow,
        reason,
        sampleActor: subject.canonicalId ?? bareJid(senderJid),
        sampleGroup: groupJid,
      })
      if (shadow.allow !== legacy.allow) {
        const key = `${context.commandName}:${permission}:${reason}:${subject.canonicalId ?? senderJid}`
        const now = Date.now()
        if (now - (shadowLogSeen.get(key) ?? 0) > 600_000) {
          shadowLogSeen.set(key, now)
          context.logger.warn(
            { command: context.commandName, permission, legacyAllow: legacy.allow, shadowAllow: shadow.allow, reason, realm: subject.realm },
            'role permission shadow mismatch',
          )
        }
      }
      if (mode === 'enforce' && (permission === permissionNames.botOwner || permission === permissionNames.groupAdmin || permission === permissionNames.groupAdminOrBotOwner)) {
        return shadow.allow
      }
    } catch (err) {
      context.logger.warn({ err, command: context.commandName, permission }, 'role permission shadow evaluator error')
      // Enforce fail-closed untuk permission yang ditegakkan role engine;
      // shadow tetap mengembalikan keputusan legacy.
      if (mode === 'enforce' && (permission === permissionNames.botOwner || permission === permissionNames.groupAdmin || permission === permissionNames.groupAdminOrBotOwner)) {
        return false
      }
    }
    return legacy.allow
  }
}
