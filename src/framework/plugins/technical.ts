import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandContext, Plugin } from '../contracts.js'
import { permissionNames } from '../../permissions.js'
import { isGroupJid } from '../validation.js'
import { frameTools } from '../../services/category-templates.js'
import {
  developerError,
  frameDeveloper,
  frameSystem,
  systemError,
} from '../../services/output-templates-fun-developer-system.js'

function formatUptime(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const remainingSeconds = totalSeconds % 60
  const parts: string[] = []
  if (days) parts.push(`${days}d`)
  if (hours || days) parts.push(`${hours}h`)
  if (minutes || hours || days) parts.push(`${minutes}m`)
  parts.push(`${remainingSeconds}s`)
  return parts.join(' ')
}

function connectionStatus(context: CommandContext): string {
  return context.whatsapp.currentStatus ?? (context.whatsapp.isConnected ? 'connected' : 'idle')
}

function chatMode(context: CommandContext): 'private' | 'group' {
  return isGroupJid(context.message.remoteJid) ? 'group' : 'private'
}

const MAX_GROUP_LIST_ITEMS = 500
const MAX_GROUP_SUBJECT_LENGTH = 80

function safeGroupSubject(subject: string): string {
  return subject.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_GROUP_SUBJECT_LENGTH) || 'Unnamed group'
}

function groupIdText(context: CommandContext): string {
  if (!isGroupJid(context.message.remoteJid)) {
    return developerError('Command `!groupid` hanya dapat digunakan di dalam grup.', 'Group ID')
  }
  return frameDeveloper('Group ID', [
    '*DEV // JID Grup Saat Ini*',
    '',
    `• Group JID: \`${context.message.remoteJid}\``,
  ].join('\n'))
}

async function allGroupIdsText(context: CommandContext): Promise<string> {
  const listParticipatingGroups = context.whatsapp.listParticipatingGroups
  if (!listParticipatingGroups) return developerError('Fitur daftar grup belum tersedia pada adapter WhatsApp ini.', 'Semua JID Grup')

  let gatekeeper: any
  try {
    if (context.services.has('gatekeeper')) {
      gatekeeper = context.services.get('gatekeeper')
    }
  } catch {}

  try {
    const groups = (await listParticipatingGroups.call(context.whatsapp)).filter((group) => isGroupJid(group.jid))
    const limitedGroups = groups.slice(0, MAX_GROUP_LIST_ITEMS)
    const lines = limitedGroups.map((group, index) => {
      let tag = ''
      if (gatekeeper) {
        const isOff = gatekeeper.isGroupOfficial(group.jid)
        const isSil = gatekeeper.isGroupSilenced(group.jid)
        tag = isOff ? (isSil ? ' [Official | Silenced]' : ' [Official]') : ' [Unofficial]'
      }
      return `${index + 1}. \`${group.jid}\` — ${safeGroupSubject(group.subject)}${tag}`
    })
    const truncationNote = groups.length > limitedGroups.length
      ? `\n\nCatatan: Daftar dibatasi hingga ${MAX_GROUP_LIST_ITEMS} grup untuk menjaga ukuran pesan.`
      : ''
    return frameDeveloper('Semua JID Grup', [
      '*DEV // Semua JID Grup Allybot*',
      `Total: ${groups.length} grup terdeteksi`,
      '',
      ...(lines.length > 0 ? lines : ['Tidak ada grup yang terdeteksi.']),
      truncationNote,
    ].filter(Boolean).join('\n'))
  } catch (error) {
    context.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'participating group lookup failed')
    return developerError('Daftar JID grup belum dapat diambil. Pastikan koneksi WhatsApp aktif lalu coba lagi.', 'Semua JID Grup')
  }
}

function formatLatency(context: CommandContext): number {
  const receivedAt = context.message.receivedAt ?? context.message.timestamp
  return Math.max(0, Date.now() - receivedAt)
}

function ownerProfileText(photoStatus: string): string {
  return frameTools('Profil Owner', [
    '*Allybot Owner Profile*',
    '',
    '• Nama: Vallen',
    '• Status: Owner',
    '• Kontak owner: tidak dipublikasikan di command umum',
    '• Control plane: protected',
    `• Foto profil: ${photoStatus}`,
    '',
    '_Profile ini dipublikasikan sesuai otorisasi Owner. Credential, database, session, dan JID internal tetap tidak ditampilkan._',
  ].join('\n'), { footer: true })
}

const BOTPROFILE_POSTER_ASSET = 'chlona/botprofile-poster.jpg'

const botProfilePosterCache = new Map<string, Buffer | null>()

export function resolveBotProfilePosterPath(): string | undefined {
  const candidates = [
    join(process.cwd(), 'dist', 'assets', BOTPROFILE_POSTER_ASSET),
    join(process.cwd(), 'assets', BOTPROFILE_POSTER_ASSET),
  ]
  for (const fullPath of candidates) {
    if (existsSync(fullPath)) return fullPath
  }
  return undefined
}

function loadBotProfilePoster(): Buffer | undefined {
  const cached = botProfilePosterCache.get(BOTPROFILE_POSTER_ASSET)
  if (cached !== undefined) return cached ?? undefined
  const posterPath = resolveBotProfilePosterPath()
  if (!posterPath) {
    botProfilePosterCache.set(BOTPROFILE_POSTER_ASSET, null)
    return undefined
  }
  const buf = readFileSync(posterPath)
  botProfilePosterCache.set(BOTPROFILE_POSTER_ASSET, buf)
  return buf
}

export function profileText(context: CommandContext): string {
  return frameTools('Profil Chlona', [
    '🌳 Halo, aku Chlona — teman cerita Allyssea.',
    '',
    'Hadir, mendengar, menemani. Aku bisa dipercaya, mengenalmu secara personal, dan tidak menghakimi apa pun yang kamu ceritakan.',
    '',
    '• Nama    : Chlona (Allybot)',
    '• Creator : Cyrus',
    `• Runtime : Node.js ${process.versions.node}`,
    '• Versi   : v0.1.0',
    `• Prefix  : ${context.prefix}`,
  ].join('\n'), { footer: true })
}

export const technicalPlugin: Plugin = {
  name: 'technical-commands',
  version: '0.1.0',
  load(context) {
    context.commands.register({
      name: 'ping',
      description: 'Check Allybot response latency and uptime',
      category: 'tools',
      menuOrder: 1,
      cooldownMs: 3000,
      handler: async (commandContext) => {
        await commandContext.reply(frameTools('System Ping', [
          `▹ Status: Pong — Allybot aktif`,
          `• Latency: ${formatLatency(commandContext)} ms`,
          `• Koneksi: ${connectionStatus(commandContext)}`,
          `· Uptime: ${formatUptime(process.uptime())}`,
        ].join('\n')))
      },
    })

    context.commands.register({
      name: 'owner',
      description: 'Show the safe public Owner profile and control-plane status',
      category: 'tools',
      hidden: true,
      menuOrder: 5,
      cooldownMs: 3000,
      handler: async (commandContext) => {
        const ownerJid = commandContext.config.botOwnerJid
        const getProfilePictureUrl = commandContext.whatsapp.getProfilePictureUrl
        const sendImage = commandContext.whatsapp.sendImage
        if (ownerJid && getProfilePictureUrl && sendImage) {
          try {
            // Both are class methods on the WhatsApp adapter that read
            // `this` (socket/cache); calling the detached references bare
            // loses `this`, throws, and silently fell back to text. Bind
            // the instance explicitly, same as listParticipatingGroups.
            const imageUrl = await getProfilePictureUrl.call(commandContext.whatsapp, ownerJid, 'image', 5_000)
            if (imageUrl) {
              await sendImage.call(commandContext.whatsapp, commandContext.message.remoteJid, imageUrl, ownerProfileText('terlampir'))
              return
            }
          } catch (error) {
            commandContext.logger.debug({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'owner profile image delivery unavailable')
          }
        }
        await commandContext.reply(ownerProfileText('tidak tersedia; text fallback digunakan'))
      },
    })

    context.commands.register({
      name: 'botprofile',
      aliases: ['bprofile'],
      description: 'Show the Chlona profile with GFX poster',
      category: 'tools',
      menuOrder: 4,
      cooldownMs: 3000,
      handler: async (commandContext) => {
        const text = profileText(commandContext)
        const poster = loadBotProfilePoster()
        if (poster && commandContext.whatsapp.sendMedia) {
          try {
            await commandContext.whatsapp.sendMedia(commandContext.message.remoteJid, {
              kind: 'image',
              data: new Uint8Array(poster),
              mimeType: 'image/jpeg',
              caption: text,
            })
            return
          } catch (error) {
            commandContext.logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'botprofile poster delivery failed, falling back to text')
          }
        }
        await commandContext.reply(text)
      },
    })

    context.commands.register({
      name: 'groupid',
      aliases: ['jid'],
      description: 'Show the current WhatsApp group JID for allowlist setup',
      category: 'developer',
      permission: permissionNames.developerModeGroupObserver,
      hidden: true,
      cooldownMs: 0,
      handler: async (commandContext) => {
        await commandContext.reply(groupIdText(commandContext))
      },
    })

    context.commands.register({
      name: 'alljid',
      description: 'List all WhatsApp group JIDs currently participating',
      category: 'developer',
      permission: permissionNames.developerModeObserver,
      hidden: true,
      cooldownMs: 10_000,
      handler: async (commandContext) => {
        await commandContext.reply(await allGroupIdsText(commandContext))
      },
    })

    context.commands.register({
      name: 'clearcache',
      aliases: ['cacheclear'],
      description: 'Clear ephemeral runtime caches without touching auth or databases',
      category: 'system',
      permission: permissionNames.botOwner,
      hidden: true,
      cooldownMs: 10_000,
      handler: async (commandContext) => {
        const result = commandContext.whatsapp.clearRuntimeCaches?.()
        if (!result) {
          await commandContext.reply(systemError('Runtime cache clear tidak tersedia pada adapter WhatsApp ini.', 'Clear Cache'))
          return
        }
        await commandContext.reply(frameSystem('Clear Cache', [
          '*DEV // RUNTIME CACHE PURGED*',
          '',
          `• Duplicate-message cache: ${result.duplicateMessages} entry`,
          `• Group-name cache: ${result.groupNames} entry`,
          `• Retry-counter cache: ${result.retryCounters} entry`,
          '• Auth/session/database: tidak disentuh',
        ].join('\n')))
      },
    })
  },
}
