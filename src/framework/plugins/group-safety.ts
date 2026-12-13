import type { CoreMessage, Plugin, ServiceRegistryLike, WhatsAppGroupMetadata, WhatsAppPort } from '../contracts.js'
import { permissionNames, isSameJid } from '../../permissions.js'
import { isGroupJid } from '../validation.js'
import { GroupSafetyService, type ModerationCaseRecord, type WarningRecord } from '../../services/group-safety-service.js'
import {
  moderationField,
  moderationNote,
  moderationSinceLines,
  renderModerationAlreadyMode,
  renderModerationFrame,
} from '../../services/output-templates-group-moderation.js'

const LINK_PATTERN = /(?:https?:\/\/|www\.)[^\s<>]+/i
const MAX_RENDERED_REASON = 160

function groupJid(message: CoreMessage): string | undefined {
  return isGroupJid(message.remoteJid) ? message.remoteJid : undefined
}

function actorJid(message: CoreMessage, whatsapp: WhatsAppPort): string | undefined {
  return message.senderJid ?? whatsapp.userJid
}

function targetJid(message: CoreMessage, whatsapp: WhatsAppPort): string | undefined {
  return message.mentionedJids?.[0] ?? message.quotedSenderJid ?? actorJid(message, whatsapp)
}

function requireGroup(message: CoreMessage): string | undefined {
  return groupJid(message)
}

function normalizeReason(args: readonly string[]): string {
  return args.join(' ').trim()
}

function shorten(value: string): string {
  return value.length > MAX_RENDERED_REASON ? `${value.slice(0, MAX_RENDERED_REASON - 3)}...` : value
}

function formatWarning(warning: WarningRecord): string {
  return `▪ [${warning.id.slice(0, 8)}] @${warning.targetJid.split('@')[0]} (${warning.status}) — ${shorten(warning.reason)}`
}

function formatCase(record: ModerationCaseRecord): string {
  return `▪ [${record.id.slice(0, 8)}] [${record.status.toUpperCase()}] ${record.ruleId} — @${record.targetJid.split('@')[0]} — ${shorten(record.reason)}`
}

function isAdmin(metadata: WhatsAppGroupMetadata, jid: string | undefined): boolean {
  if (!jid) return false
  const bare = jid.split(':')[0]
  return metadata.participants.some((participant) => {
    const participantBare = participant.jid.split(':')[0]
    return participantBare === bare && (participant.role === 'admin' || participant.role === 'superadmin')
  })
}

function safetyService(context: { services: ServiceRegistryLike }): GroupSafetyService {
  return context.services.get<GroupSafetyService>('group-safety')
}

function findCaseByPrefix(service: GroupSafetyService, group: string, prefix: string): ModerationCaseRecord | undefined {
  return service.listCases(group, undefined, 25).find((record) => record.id.startsWith(prefix))
}

function modeHelp(prefix: string): string {
  return `Format: ${prefix}setsafety <dry-run|off>\nDry-run hanya mencatat deteksi tanpa tindakan otomatis.`
}

export function createGroupSafetyPlugin(whatsapp: WhatsAppPort): Plugin {
  return {
    name: 'group-safety',
    version: '0.1.0',
    load(context) {
      context.commands.register({
        name: 'safety',
        description: 'Show group safety mode',
        category: 'moderation',
        menuOrder: 1,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const settings = safetyService(commandContext).getMode(group)
          await commandContext.reply(renderModerationFrame('Status Group Safety', [
            moderationField('Mode', `*${settings.mode}*`),
            ...moderationSinceLines(settings.updatedAt),
            moderationNote(`Aktifkan dry-run dengan: ${commandContext.prefix}setsafety dry-run`),
          ], { footer: true }))
        },
      })

      context.commands.register({
        name: 'setsafety',
        description: 'Enable or disable group safety dry-run',
        category: 'moderation',
        menuOrder: 2,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const mode = commandContext.args[0]?.toLowerCase()
          if (mode !== 'dry-run' && mode !== 'off') {
            await commandContext.reply(modeHelp(commandContext.prefix))
            return
          }
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!actor) {
            await commandContext.reply('Identitas actor tidak tersedia; perubahan safety ditolak.')
            return
          }
          const current = safetyService(commandContext).getMode(group)
          if (current.mode === mode) {
            await commandContext.reply(renderModerationAlreadyMode(
              'Mode Group Safety Sudah Sama',
              'Mode Group Safety',
              mode,
              current.updatedAt,
            ))
            return
          }
          const record = safetyService(commandContext).setMode(group, mode, actor)
          await commandContext.reply(renderModerationFrame('Mode Group Safety Diubah', [
            `▪ Mode Group Safety sekarang: *${record.mode}*.`,
            moderationField('Sebelumnya', `*${current.mode}*`),
            ...moderationSinceLines(record.updatedAt),
          ]))
        },
      })

      context.commands.register({
        name: 'warn',
        description: 'Issue an auditable warning to a group member',
        category: 'moderation',
        menuOrder: 3,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const target = targetJid(commandContext.message, commandContext.whatsapp)
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          const reason = normalizeReason(commandContext.args)
          if (!target || !actor || !reason) {
            await commandContext.reply(`Format: ${commandContext.prefix}warn @member <alasan> atau reply pesan member.`)
            return
          }

          const getAliases = (jid: string): string[] => {
            const out = new Set<string>([jid, jid.split(':')[0] ?? jid])
            if (commandContext.services.has('gatekeeper')) {
              try {
                const gk = commandContext.services.get<{ readonly name: string; getIdentityAliases?: (j?: string) => string[] }>('gatekeeper')
                for (const a of gk.getIdentityAliases?.(jid) ?? []) out.add(a)
              } catch {}
            }
            return [...out]
          }
          const bareSet = (jid: string) => new Set(getAliases(jid).map((a) => a.split('@')[0].split(':')[0]).filter(Boolean))
          const targetBares = bareSet(target)
          const actorBares = bareSet(actor)

          const botJid = commandContext.whatsapp.userJid
          const botLid = commandContext.whatsapp.userLid
          const botOwnerJid = commandContext.config.botOwnerJid
          if ((botJid && targetBares.has(botJid.split('@')[0].split(':')[0])) || (botLid && targetBares.has(botLid.split('@')[0].split(':')[0]))) {
            await commandContext.reply('Bot tidak dapat diberi peringatan! 🤖')
            return
          }
          if (botOwnerJid && getAliases(botOwnerJid).some((a) => targetBares.has(a.split('@')[0].split(':')[0]))) {
            await commandContext.reply('Bot Owner tidak dapat diberi peringatan! 👑🛡️')
            return
          }

          try {
            const metadata = await commandContext.whatsapp.getGroupMetadata(group)
            const ownerBare = metadata.ownerJid?.split('@')[0].split(':')[0]
            const targetParticipant = metadata.participants.find((p) => targetBares.has(p.jid.split('@')[0].split(':')[0]))
            const isTargetOwner = (ownerBare && targetBares.has(ownerBare)) || targetParticipant?.role === 'superadmin'

            if (isTargetOwner) {
              await commandContext.reply('Owner grup tidak dapat diberi peringatan! 👑')
              return
            }

            const isTargetAdmin = targetParticipant?.role === 'admin'
            const isActorOwner = (ownerBare && actorBares.has(ownerBare)) ||
              (botOwnerJid ? getAliases(botOwnerJid).some((a) => actorBares.has(a.split('@')[0].split(':')[0])) : false)

            if (isTargetAdmin && !isActorOwner) {
              await commandContext.reply('Sesama admin grup tidak dapat saling memberi peringatan via bot! 🛡️')
              return
            }
          } catch {}
          const safety = safetyService(commandContext)
          // R-J2-04: single enforcement path. The handler enforces the threshold
          // itself (awaited, below), so the service fire-and-forget auto-enforce
          // is skipped — otherwise the threshold executes twice per violation.
          const warning = safety.issueWarning(group, target, actor, reason, undefined, { skipAutoEnforce: true })
          const activeCount = safety.countActiveWarnings(group, target)

          let limit = 3
          try {
            const suite = commandContext.services.get<{ readonly name: string; getWarnLimit(g: string): number }>('group-moderation-suite')
            if (suite?.getWarnLimit) limit = suite.getWarnLimit(group)
          } catch {}

          if (activeCount >= limit) {
            try {
              const thresholdRes = await safety.enforceWarnThreshold({
                groupJid: group,
                targetJid: target,
                actorJid: actor,
                reason,
                limit,
                whatsapp: commandContext.whatsapp,
                announceInGroup: false,
              })
              if (thresholdRes.action === 'kicked_sp') {
                await commandContext.reply(
                  renderModerationFrame('Batas Peringatan Tercapai', [
                    `▪ @${target.split('@')[0]} mencapai batas ${activeCount}/${limit} peringatan dan dikeluarkan dari grup (SP ${thresholdRes.spLevel}, 7 hari → auto re-entry)!`,
                    moderationNote(`Alasan: ${reason}`),
                  ], { footer: true }),
                  { mentions: [target] },
                )
                return
              }
              if (thresholdRes.action === 'escalated_sp3') {
                await commandContext.reply(
                  renderModerationFrame('Batas Peringatan Tercapai', [
                    `▪ @${target.split('@')[0]} mencapai batas ${activeCount}/${limit} peringatan pada status SP 2 → masuk *SP ${thresholdRes.spLevel}* (di luar wewenang bot, di-mute 30 menit & dieskalasikan ke Staf).`,
                    moderationNote(`Alasan: ${reason}`),
                  ], { footer: true }),
                  { mentions: [target] },
                )
                return
              }
            } catch (kickError) {
              commandContext.logger.warn({ kickError }, 'failed to enforce SP threshold on warning limit')
            }
          }

          await commandContext.reply(
            renderModerationFrame('Peringatan Diberikan', [
              `▪ @${target.split('@')[0]} mendapat peringatan ke-${activeCount}/${limit}.`,
              moderationNote(`Alasan: ${reason} (ID: ${warning.id.slice(0, 8)})`),
            ]),
            { mentions: [target] },
          )
        },
      })

      context.commands.register({
        name: 'unwarn',
        description: 'Kurangi hitungan peringatan member',
        category: 'moderation',
        menuOrder: 5,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const target = targetJid(commandContext.message, commandContext.whatsapp)
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!target || !actor) {
            await commandContext.reply(`Format: ${commandContext.prefix}unwarn @member`)
            return
          }
          const warnings = safetyService(commandContext).listWarnings(group, target)
          const activeWarning = warnings.find((w) => w.status === 'active')
          if (!activeWarning) {
            await commandContext.reply(`@${target.split('@')[0]} tidak memiliki peringatan aktif.`, { mentions: [target] })
            return
          }
          safetyService(commandContext).revokeWarning(group, activeWarning.id, actor)
          const remaining = safetyService(commandContext).countActiveWarnings(group, target)
          await commandContext.reply(renderModerationFrame('Peringatan Dikurangi', [
            `▪ Peringatan untuk @${target.split('@')[0]} berhasil dikurangi.`,
            moderationNote(`Sisa peringatan aktif: ${remaining}.`),
          ]), { mentions: [target] })
        },
      })

      context.commands.register({
        name: 'warnings',
        aliases: ['warns'],
        description: 'List recent group warnings',
        category: 'moderation',
        menuOrder: 4,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
          const warnings = safetyService(commandContext).listWarnings(group, target)
          await commandContext.reply(renderModerationFrame(
            'Daftar Peringatan (Warnings)',
            warnings.length === 0 ? ['▪ Belum ada warning tercatat.'] : warnings.map(formatWarning),
            { footer: true },
          ))
        },
      })

      context.commands.register({
        name: 'clearwarn',
        description: 'Revoke warning by id prefix or clear all active warnings for a member',
        category: 'moderation',
        menuOrder: 5,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
          const arg = commandContext.args[0]
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!actor) return

          if (target) {
            const warnings = safetyService(commandContext).listWarnings(group, target)
            const activeWarnings = warnings.filter((w) => w.status === 'active')
            if (activeWarnings.length === 0) {
              await commandContext.reply(`@${target.split('@')[0]} tidak memiliki peringatan aktif.`, { mentions: [target] })
              return
            }
            for (const w of activeWarnings) {
              safetyService(commandContext).revokeWarning(group, w.id, actor)
            }
            await commandContext.reply(renderModerationFrame('Peringatan Dibersihkan', [
              `▪ Seluruh peringatan (${activeWarnings.length}) untuk @${target.split('@')[0]} telah dibersihkan.`,
            ]), { mentions: [target] })
            return
          }

          if (arg) {
            const warning = safetyService(commandContext).listWarnings(group, undefined, 25).find((item) => item.id.startsWith(arg))
            const warningId = warning?.id.slice(0, 8)
            const revoked = warning ? safetyService(commandContext).revokeWarning(group, warning.id, actor) : undefined
            await commandContext.reply(revoked && warningId
              ? renderModerationFrame('Peringatan Dicabut', [`▪ Warning ${warningId} dicabut.`])
              : 'Warning tidak ditemukan, sudah expired, atau sudah dicabut.')
            return
          }

          await commandContext.reply(`Format: ${commandContext.prefix}clearwarn @member atau ${commandContext.prefix}clearwarn <id>`)
        },
      })

      context.commands.register({
        name: 'cases',
        description: 'List recent group safety cases',
        category: 'moderation',
        hidden: true,
        menuOrder: 7,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const cases = safetyService(commandContext).listCases(group, ['open', 'claimed', 'appealed'])
          await commandContext.reply(renderModerationFrame(
            'Daftar Kasus Terbuka (Open Cases)',
            cases.length === 0 ? ['▪ Tidak ada case terbuka.'] : cases.map(formatCase),
            { footer: true },
          ))
        },
      })

      context.commands.register({
        name: 'case',
        description: 'Show one group safety case',
        category: 'moderation',
        hidden: true,
        menuOrder: 8,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const id = commandContext.args[0]
          if (!id) {
            await commandContext.reply(`Format: ${commandContext.prefix}case <id>`)
            return
          }
          const record = findCaseByPrefix(safetyService(commandContext), group, id)
          if (!record) {
            await commandContext.reply('Case tidak ditemukan di grup ini.')
            return
          }
          await commandContext.reply(renderModerationFrame(`Detail Kasus #${record.id.slice(0, 8)}`, [
            moderationField('Status', record.status),
            moderationField('Rule', record.ruleId),
            moderationField('Target', `@${record.targetJid.split('@')[0]}`),
            moderationField('Pelapor', `@${record.reporterJid.split('@')[0]}`),
            moderationField('Alasan', record.reason),
            moderationField('Bukti', record.evidenceMessageId ? 'ID pesan tersimpan' : 'Tidak ada'),
            moderationField('Revisi', record.revision),
          ], { footer: true }))
        },
      })

      context.commands.register({
        name: 'claimcase',
        aliases: ['takecase'],
        description: 'Claim an open safety case',
        category: 'moderation',
        hidden: true,
        menuOrder: 9,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const id = commandContext.args[0]
          const expectedRevision = Number(commandContext.args[1])
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!id || !Number.isInteger(expectedRevision) || !actor) {
            await commandContext.reply(`Format: ${commandContext.prefix}claimcase <id> <revision>`)
            return
          }
          const targetCase = findCaseByPrefix(safetyService(commandContext), group, id)
          const record = targetCase ? safetyService(commandContext).claimCase(group, targetCase.id, actor, expectedRevision) : undefined
          await commandContext.reply(record
            ? renderModerationFrame('Kasus Di-claim', [
                `▪ Case ${record.id.slice(0, 8)} di-claim.`,
                moderationNote(`Revisi: ${record.revision}.`),
              ])
            : 'Case tidak ditemukan, bukan status yang dapat di-claim, atau revision sudah berubah.')
        },
      })

      for (const [name, status, label] of [['resolvecase', 'resolved', 'diselesaikan'], ['dismisscase', 'dismissed', 'ditutup']] as const) {
        context.commands.register({
          name,
          description: `${label} a group safety case`,
          category: 'moderation',
          hidden: true,
          menuOrder: name === 'resolvecase' ? 10 : 11,
          permission: permissionNames.groupAdmin,
          handler: async (commandContext) => {
            const group = requireGroup(commandContext.message)
            if (!group) {
              await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
              return
            }
            const id = commandContext.args[0]
            const expectedRevision = Number(commandContext.args[1])
            const note = normalizeReason(commandContext.args.slice(2))
            const actor = actorJid(commandContext.message, commandContext.whatsapp)
            if (!id || !Number.isInteger(expectedRevision) || !note || !actor) {
              await commandContext.reply(`Format: ${commandContext.prefix}${name} <id> <revision> <catatan>`)
              return
            }
            const targetCase = findCaseByPrefix(safetyService(commandContext), group, id)
            const record = targetCase && (status === 'resolved'
              ? safetyService(commandContext).resolveCase(group, targetCase.id, actor, note, expectedRevision)
              : safetyService(commandContext).dismissCase(group, targetCase.id, actor, note, expectedRevision))
            await commandContext.reply(record
              ? renderModerationFrame(status === 'resolved' ? 'Kasus Diselesaikan' : 'Kasus Ditutup', [
                  `▪ Case ${record.id.slice(0, 8)} berhasil ${label}.`,
                ])
              : 'Case tidak ditemukan, status tidak sesuai, atau revision sudah berubah.')
          },
        })
      }

      context.commands.register({
        name: 'appeal',
        description: 'Appeal your own resolved or dismissed case',
        category: 'moderation',
        menuOrder: 12,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const id = commandContext.args[0]
          const reason = normalizeReason(commandContext.args.slice(1))
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!id || !reason || !actor) {
            await commandContext.reply(`Format: ${commandContext.prefix}appeal <id> <alasan>`)
            return
          }
          const targetCase = findCaseByPrefix(safetyService(commandContext), group, id)
          const result = targetCase ? safetyService(commandContext).appealCase(group, targetCase.id, actor, reason) : undefined
          await commandContext.reply(result
            ? result.created
              ? renderModerationFrame('Appeal Dibuat', [
                  `▪ Appeal dibuat untuk case ${result.record.id.slice(0, 8)}.`,
                ], { footer: true })
              : renderModerationFrame('Appeal Tercatat', [
                  `▪ Appeal untuk case ${result.record.id.slice(0, 8)} sudah tercatat.`,
                ])
            : 'Appeal ditolak: case tidak ditemukan, bukan milikmu, atau status belum dapat di-appeal.')
        },
      })

      context.commands.register({
        name: 'spstatus',
        description: 'Cek status SP (Pasal 34) & jadwal re-entry member',
        category: 'moderation',
        hidden: true,
        menuOrder: 13,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const safety = safetyService(commandContext)
          const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
          if (target) {
            const state = safety.getSpState(group, target)
            const active = safety.getActiveSpSchedule(group, target)
            const warns = safety.countActiveWarnings(group, target)
            await commandContext.reply(renderModerationFrame('Status SP Pasal 34', [
              moderationField('Member', `@${target.split('@')[0]}`),
              moderationField('Level SP', `*SP ${state.spLevel}*`),
              moderationField('Warn aktif', `*${warns}*`),
              moderationField('Jadwal re-entry', active
                ? `*${new Date(active.reentryAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB*`
                : 'Tidak ada'),
            ], { footer: true }), { mentions: [target] })
            return
          }
          const scheduled = safety.listSpSchedules(group, 'scheduled')
          if (scheduled.length === 0) {
            await commandContext.reply(renderModerationFrame('Antrean Re-Entry SP Pasal 34', [
              '▪ Belum ada jadwal re-entry SP 1/SP 2 aktif di grup ini.',
            ], { footer: true }))
            return
          }
          const rows = scheduled.map(
            (s) => `▪ @${s.targetBareJid.split('@')[0]} (SP ${s.spLevel}) → ${new Date(s.reentryAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`,
          )
          await commandContext.reply(renderModerationFrame('Antrean Re-Entry SP Pasal 34', rows, { footer: true }), {
            mentions: scheduled.map((s) => s.targetJid),
          })
        },
      })

      context.commands.register({
        name: 'cancelsp',
        aliases: ['batalsp'],
        description: 'Batalkan jadwal auto re-entry SP atau reset level SP member',
        category: 'moderation',
        hidden: true,
        menuOrder: 14,
        permission: permissionNames.groupAdmin,
        handler: async (commandContext) => {
          const group = requireGroup(commandContext.message)
          if (!group) {
            await commandContext.reply('Command ini hanya dapat digunakan di dalam grup WhatsApp.')
            return
          }
          const target = commandContext.message.mentionedJids?.[0] ?? commandContext.message.quotedSenderJid
          const actor = actorJid(commandContext.message, commandContext.whatsapp)
          if (!target || !actor) {
            await commandContext.reply(`Format: ${commandContext.prefix}cancelsp @member [reset]`)
            return
          }
          const resetLevel = commandContext.args.some((a) => a.toLowerCase() === 'reset')
          const res = safetyService(commandContext).cancelSpSchedule(group, target, actor, resetLevel)
          await commandContext.reply(
            renderModerationFrame('Jadwal SP Dibatalkan', [
              `▪ Penjadwalan SP untuk @${target.split('@')[0]} dibatalkan (${res.cancelledCount} jadwal).`,
              moderationNote(`Level SP saat ini: *SP ${res.spLevel}*.`),
            ]),
            { mentions: [target] },
          )
        },
      })

      context.events.on('message.received', async (message) => {
        await inspectMessage(context.logger, message, whatsapp, context.services)
      })
    },
  }
}

async function inspectMessage(logger: { info(fields: Record<string, unknown>, message: string): void; warn(fields: Record<string, unknown>, message: string): void }, message: CoreMessage, whatsapp: WhatsAppPort, services: ServiceRegistryLike): Promise<void> {
  const group = groupJid(message)
  const text = message.text?.trim()
  const sender = message.senderJid
  if (!group || !text || message.fromMe || !sender) return
  const safety = services.get<GroupSafetyService>('group-safety')
  if (!safety.isDryRun(group)) return

  const linkDetected = LINK_PATTERN.test(text)
  const spamAllowed = await safety.consumeAntiSpamDistributed(group, sender, message.receivedAt ?? message.timestamp)
  if (!linkDetected && spamAllowed) return

  let metadata: WhatsAppGroupMetadata
  try {
    metadata = await whatsapp.getGroupMetadata(group)
  } catch (error) {
    logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError', groupJid: group }, 'group safety metadata lookup failed')
    return
  }
  if (isAdmin(metadata, sender)) return

  const detectionNow = message.receivedAt ?? message.timestamp
  if (linkDetected && await safety.shouldCreateDryRunCaseDistributed(group, sender, 'anti-link', detectionNow)) {
    const result = safety.reportCase(group, sender, sender, 'anti-link', 'Link terdeteksi pada mode dry-run.', message.id, text, detectionNow)
    if (result.created) logger.info({ caseId: result.record.id, ruleId: 'anti-link' }, 'group safety dry-run case created')
  }
  if (!spamAllowed && await safety.shouldCreateDryRunCaseDistributed(group, sender, 'anti-spam', detectionNow)) {
    const result = safety.reportCase(group, sender, sender, 'anti-spam', 'Burst pesan terdeteksi pada mode dry-run.', message.id, text, detectionNow)
    if (result.created) logger.info({ caseId: result.record.id, ruleId: 'anti-spam' }, 'group safety dry-run case created')
  }
}
