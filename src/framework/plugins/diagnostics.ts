import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { CommandContext, Plugin } from '../contracts.js'
import { isGroupJid } from '../validation.js'
import { isSameJid } from '../../permissions.js'
import type { AllysseaAgentService } from '../../services/allyssea-agent-service.js'
import { frameTools, toolsError } from '../../services/category-templates.js'

const elHistogram = monitorEventLoopDelay({ resolution: 20 })
elHistogram.enable()

function formatUptime(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const remainingSeconds = totalSeconds % 60
  const parts: string[] = []
  if (days) parts.push(`${days} hari`)
  if (hours || days) parts.push(`${hours} jam`)
  if (minutes || hours || days) parts.push(`${minutes} menit`)
  parts.push(`${remainingSeconds} detik`)
  return parts.join(' ')
}

function connectionLabel(context: CommandContext): string {
  if (context.whatsapp.isConnected) return 'Terhubung ke WhatsApp'
  const raw = context.whatsapp.currentStatus
  if (raw === 'connected') return 'Terhubung ke WhatsApp'
  if (raw === 'connecting') return 'Sedang menyambung ke WhatsApp'
  return 'Belum terhubung ke WhatsApp'
}

function responseSpeedLabel(): string {
  const lagP95Ms = elHistogram.percentile(95) / 1e6
  if (!Number.isFinite(lagP95Ms) || lagP95Ms <= 50) return 'Sangat cepat'
  if (lagP95Ms <= 150) return 'Cepat'
  if (lagP95Ms <= 400) return 'Normal'
  return 'Sedang agak lambat'
}

function commonHealth(context: CommandContext): string {
  return [
    'Allybot aktif dan siap dipakai.',
    `Koneksi: ${connectionLabel(context)}`,
    `Aktif sejak: ${formatUptime(process.uptime())} lalu`,
    `Kecepatan respons: ${responseSpeedLabel()}`,
  ].join('\n')
}

function detailedDiagnostics(context: CommandContext): string {
  return [
    commonHealth(context),
    `Obrolan ini: ${isGroupJid(context.message.remoteJid) ? 'Grup' : 'Pribadi'}`,
  ].join('\n')
}

export const diagnosticsPlugin: Plugin = {
  name: 'diagnostics',
  version: '0.2.0',
  load(context) {
    context.commands.register({
      name: 'health',
      description: 'Cek Allybot aktif, koneksi, dan kecepatan respons',
      category: 'tools',
      menuOrder: 5,
      cooldownMs: 3000,
      hidden: true,
      handler: async (commandContext) => {
        await commandContext.reply(frameTools('Kondisi Allybot', commonHealth(commandContext)))
      },
    })

    context.commands.register({
      name: 'diag',
      description: 'Cek kondisi Allybot dan kecepatan responsnya',
      category: 'tools',
      menuOrder: 6,
      cooldownMs: 3000,
      handler: async (commandContext) => {
        await commandContext.reply(frameTools('Kondisi Allybot', detailedDiagnostics(commandContext)))
      },
    })

    context.commands.register({
      name: 'usage',
      description: 'Show daily AI token usage (owner only)',
      category: 'tools',
      menuOrder: 7,
      cooldownMs: 3000,
      hidden: true,
      handler: async (commandContext) => {
        if (!commandContext.config.botOwnerJid || !isSameJid(commandContext.message.senderJid, commandContext.config.botOwnerJid)) {
          await commandContext.reply(toolsError('Perintah ini hanya untuk Owner.'))
          return
        }
        if (!commandContext.services.has('allyssea-agent')) {
          await commandContext.reply('Agent service tidak tersedia.')
          return
        }
        const agent = commandContext.services.get<AllysseaAgentService>('allyssea-agent')
        const today = agent.getDailyUsage()
        const recent = agent.getRecentDailyUsage(7)
        const fmt = (n: number): string => n.toLocaleString('en-US')
        const lines = [
          `Pemakaian AI hari ini (${today.date} WIB)`,
          `turn: ${today.turns} | input: ${fmt(today.inputTokens)} | output: ${fmt(today.outputTokens)}`,
          `total: ${fmt(today.totalTokens)} token (${today.usagePct}% dari batas ${fmt(today.limitTokens)})`,
          '7 hari terakhir:',
          ...recent.map((d) => `${d.date}: ${fmt(d.totalTokens)} token (${d.turns} turn)`),
        ]
        await commandContext.reply(frameTools('Usage AI', lines.join('\n')))
      },
    })
  },
}
