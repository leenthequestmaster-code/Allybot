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
  if (days) parts.push(`${days}d`)
  if (hours || days) parts.push(`${hours}h`)
  if (minutes || hours || days) parts.push(`${minutes}m`)
  parts.push(`${remainingSeconds}s`)
  return parts.join(' ')
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

function status(context: CommandContext): string {
  return context.whatsapp.currentStatus ?? (context.whatsapp.isConnected ? 'connected' : 'idle')
}

function commonHealth(context: CommandContext): string {
  const services = context.services.list().join(',') || 'no-services'
  const lagP95Ms = (elHistogram.percentile(95) / 1e6).toFixed(1)
  const gate = context.whatsapp.getSendGateMetrics?.()
  const gateStr = gate
    ? `gate=media:${gate.activeMedia}/1,waiters:${gate.mediaWaiters}/${gate.maxWaiters},rej:${gate.rejections}`
    : ''
  return [
    'Allybot framework ready',
    `connected=${context.whatsapp.isConnected}`,
    `status=${status(context)}`,
    `lag_p95=${lagP95Ms}ms`,
    ...(gateStr ? [gateStr] : []),
    `uptime=${formatUptime(process.uptime())}`,
    `rss=${formatBytes(process.memoryUsage().rss)}`,
    `services=${services}`,
  ].join(' | ')
}

function detailedDiagnostics(context: CommandContext): string {
  return [
    commonHealth(context),
    `node=${process.versions.node}`,
    `arch=${process.arch}`,
    `platform=${process.platform}`,
    `mode=${isGroupJid(context.message.remoteJid) ? 'group' : 'private'}`,
  ].join(' | ')
}

export const diagnosticsPlugin: Plugin = {
  name: 'diagnostics',
  version: '0.2.0',
  load(context) {
    context.commands.register({
      name: 'health',
      description: 'Show a concise non-sensitive framework health snapshot',
      category: 'tools',
      menuOrder: 5,
      cooldownMs: 3000,
      hidden: true,
      handler: async (commandContext) => {
        await commandContext.reply(frameTools('Health', `▹ ${commonHealth(commandContext)}`))
      },
    })

    context.commands.register({
      name: 'diag',
      description: 'Show a detailed non-sensitive framework diagnostics snapshot',
      category: 'tools',
      menuOrder: 6,
      cooldownMs: 3000,
      handler: async (commandContext) => {
        await commandContext.reply(frameTools('Diagnostics', `▹ ${detailedDiagnostics(commandContext)}`))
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
