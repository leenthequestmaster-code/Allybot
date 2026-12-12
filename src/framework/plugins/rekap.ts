import type { CommandContext, Plugin } from '../contracts.js'
import { isGroupJid } from '../validation.js'
import {
  AiHandlerError,
  createAiHandler,
  type AiTransport,
} from '../../ai-handler.js'
import type { ChatHistoryService } from '../../services/chat-history-service.js'
import { classifyAiError, DailyUsageLimitError, DAILY_USAGE_LIMIT_MESSAGE, formatRateLimitWait } from '../../services/rate-limit-gate.js'
import { sanitizeAiOutput } from '../../services/output-sanitizer.js'
import { parseRecapDateRange } from '../../services/natural-time.js'

const REKAP_COMMAND_COOLDOWN_MS = 20_000

const REKAP_SYSTEM_PROMPT = [
  'Kamu adalah asisten perangkum obrolan WhatsApp yang objektif, ringkas, dan cerdas.',
  'Tugasmu: Menganalisis transkrip obrolan grup dan menghasilkan ringkasan yang padat, akurat, dan mudah dibaca.',
  'PEDOMAN PENTING:',
  '1. HINDARI AI SLOP: Dilarang menggunakan kalimat pembuka atau penutup basa-basi (seperti "Halo semuanya", "Tentu, ini rekapnya", "Semoga bermanfaat", "Grup terlihat sangat aktif"). Langsung tuliskan isi rekap.',
  '2. MINIMAL EMOJI: Gunakan format teks rapi dengan bullet (•) atau nomor. Jangan gunakan banyak emoji hiasan berlebihan.',
  '3. BAHASA: Gunakan bahasa Indonesia yang wajar, komunikatif, dan ringkas. Pahami singkatan dan bahasa gaul obrolan Indonesia (misal: otw, ywdh, bntr, mabar, gajelas, dll).',
  '4. AKURAT & BEBAS HALUSINASI: Hanya rangkum apa yang benar-benar tertulis dalam transkrip. Jangan mengarang topik atau orang yang tidak ada.',
  '5. FORMAT KELUARAN YANG WAJIB DIIKUTI:',
  '*Topik Utama:*',
  '1. [Nama Topik]: [Ringkasan 1-2 kalimat]',
  '2. [Nama Topik]: [Ringkasan 1-2 kalimat]',
  '',
  '*Poin Penting:*',
  '• [Kesepakatan, rencana, atau info penting jika ada; jika tidak ada, tulis "Tidak ada keputusan khusus."]',
  '',
  '*Sorotan:*',
  '• [Kutipan atau momen percakapan menarik jika ada]',
].join(' ')

function safeFailureMessage(error: unknown): string {
  // A-H2 §9.2: penolakan limit harian — teks final yang disetujui owner.
  if (error instanceof DailyUsageLimitError) return DAILY_USAGE_LIMIT_MESSAGE
  if (error instanceof AiHandlerError) {
    // Anti-bocor: jangan kembalikan error.message mentah (bisa memuat detail
    // internal seperti batas konteks/token dari transport).
    if (error.code === 'invalid_input') {
      if (/^Pesan AI kosong/.test(error.message)) return 'Pesan AI kosong.'
      return 'Pesan atau konteksnya kepanjangan nih, coba dipersingkat ya~'
    }
    if (error.code === 'missing_api_key') {
      return 'Fitur AI belum dikonfigurasi, hubungi pengurus bot ya.'
    }
    if (error.code === 'rate_limited' || error.code === 'timeout' || error.code === 'empty_response') {
      return error.message
    }
  }
  const classified = classifyAiError(error)
  if (classified.kind === 'rate_limit') return 'Kuota AI lagi habis, coba lagi ' + formatRateLimitWait(classified.resetMs ?? 60_000) + ' ya~ 🙏'
  if (classified.kind === 'timeout') return 'Koneksi AI timeout nih, coba beberapa saat lagi ya~ 🙏'
  if (classified.kind === 'empty') return 'AI mengembalikan jawaban kosong, coba beberapa saat lagi ya~ 🙏'
  if (classified.kind === 'provider_down') return 'AI lagi tidak bisa dijangkau sama sekali — semua jalur sudah dicoba dan gagal. Coba lagi beberapa menit ya~ 🙏'
  return 'Lagi pusing nih, coba beberapa saat lagi ya~ 🤖🙏'
}

export interface RekapPluginOptions {
  readonly transport?: AiTransport
  readonly fallbackEnabled?: boolean
}

export function createRekapPlugin(whatsapp: any, options: RekapPluginOptions = {}): Plugin {
  return {
    name: 'rekap-commands',
    version: '0.1.0',
    load(context) {
      const getChatHistory = (): ChatHistoryService =>
        context.services.get<ChatHistoryService>('chat-history')

      // A-H2/G1: !rekap memakai ai-handler (bukan runMemberAgent) — ikut
      // limit harian yang sama. Service tidak ada (mode test) = gate nonaktif.
      const getDailyUsageGate = (): { assertDailyUsageAvailable(dateWib?: string, senderJid?: string): void; recordExternalUsage(inputTokens: number, outputTokens: number, dateWib?: string, senderJid?: string): void } | undefined => {
        try {
          if (typeof context.services?.has === 'function' && !context.services.has('allyssea-agent')) return undefined
          return context.services.get('allyssea-agent') as unknown as { assertDailyUsageAvailable(dateWib?: string, senderJid?: string): void; recordExternalUsage(inputTokens: number, outputTokens: number, dateWib?: string, senderJid?: string): void }
        } catch {
          return undefined
        }
      }

      const aiHandler = createAiHandler({
        transport: options.transport,
        logger: context.logger,
        fallbackEnabled: options.fallbackEnabled,
        systemPrompt: REKAP_SYSTEM_PROMPT,
        maxInputLength: 25_000,
        preserveNewlines: true,
        checkDailyUsageLimit: (senderJid) => getDailyUsageGate()?.assertDailyUsageAvailable(undefined, senderJid),
        onUsage: (inputTokens, outputTokens, senderJid) =>
          getDailyUsageGate()?.recordExternalUsage(inputTokens, outputTokens, undefined, senderJid),
      })

      context.commands.register({
        name: 'rekap',
        aliases: ['summary', 'rangkum', 'tldr'],
        description: 'Rangkum obrolan grup dengan AI (bisa tanggal tertentu: !rekap 50 30-11)',
        category: 'tools',
        menuOrder: 2,
        cooldownMs: REKAP_COMMAND_COOLDOWN_MS,
        handler: async (commandContext: CommandContext) => {
          if (!isGroupJid(commandContext.message.remoteJid)) {
            await commandContext.reply('Perintah rekap hanya dapat digunakan di dalam obrolan grup.')
            return
          }

          // D3: `!rekap [n] [tanggal]` — angka pertama (10-100) adalah jumlah,
          // sisanya adalah tanggal (mis. `!rekap 50 30-11`, `!rekap tanggal 30`).
          const args = commandContext.args
          let count = 30
          let dateStart = 0
          const firstNum = args.length > 0 ? parseInt(args[0]!, 10) : NaN
          if (args.length > 0 && /^\d+$/.test(args[0]!) && Number.isInteger(firstNum)) {
            count = Math.min(Math.max(firstNum, 10), 100)
            dateStart = 1
          }
          const dateArg = args.slice(dateStart).join(' ').trim() || undefined
          const dateRange = dateArg ? parseRecapDateRange(dateArg) : undefined
          if (dateArg && !dateRange) {
            await commandContext.reply(
              `Tanggal "${dateArg}" tidak dapat dipahami, coba format seperti 30-11, 30 Nov, atau kemarin ya.`,
            )
            return
          }

          const chatHistoryService = getChatHistory()
          // D3: bila tanggal diminta, JANGAN ambil pesan terbaru dari Redis —
          // langsung ambil pesan DALAM tanggal itu dari arsip PG.
          let messages = dateRange
            ? []
            : await chatHistoryService.getRecentMessages(commandContext.message.remoteJid, count)
          if (dateRange) {
            try {
              if (context.services.has('allybot-memory')) {
                const ltm = context.services.get('allybot-memory') as unknown as {
                  isEnabled?: boolean
                  getArchiveMessages?: (jid: string, limit: number, beforeTimestampMs?: number) => Promise<readonly { senderJid: string; pushName: string; text: string; timestampMs: number }[]>
                }
                if (ltm?.isEnabled && ltm.getArchiveMessages) {
                  const archived = await ltm.getArchiveMessages(commandContext.message.remoteJid, count, dateRange.endMs)
                  messages = archived
                    .filter((r) => r.timestampMs >= dateRange.startMs)
                    .map((r) => ({ senderJid: r.senderJid, pushName: r.pushName, text: r.text, timestamp: r.timestampMs }))
                }
              }
            } catch {
              // Di bawah: balasan jujur bila arsip tidak dapat diakses.
            }
            if (messages.length < 5) {
              await commandContext.reply(
                messages.length === 0
                  ? `Tidak ada pesan pada ${dateRange.label} di grup ini (arsip tersedia sejak 26 Nov 2026).`
                  : `Hanya ada ${messages.length} pesan pada ${dateRange.label} di grup ini, minimal butuh 5 pesan untuk dirangkum.`,
              )
              return
            }
          } else if (messages.length < 5) {
            // F4: bila Redis <5 pesan (mis. rapat >24 jam lalu), fallback ke
            // arsip PG grup ini (tier-aware: tabel Pillar untuk room staff).
            try {
              if (context.services.has('allybot-memory')) {
                const ltm = context.services.get('allybot-memory') as unknown as {
                  isEnabled?: boolean
                  getArchiveMessages?: (jid: string, limit: number) => Promise<readonly { senderJid: string; pushName: string; text: string; timestampMs: number }[]>
                }
                if (ltm?.isEnabled && ltm.getArchiveMessages) {
                  const archived = await ltm.getArchiveMessages(commandContext.message.remoteJid, count)
                  if (archived.length > messages.length) {
                    messages = archived.map((r) => ({ senderJid: r.senderJid, pushName: r.pushName, text: r.text, timestamp: r.timestampMs }))
                  }
                }
              }
            } catch {
              // Tetap pakai hasil Redis bila arsip PG tidak tersedia.
            }
          }
          // P3.7: jangan gagal di grup aktif — potong transkrip tertua
          // sampai muat di batas input AI (25.000 karakter), bukan ditolak.
          // D3: tiap baris transkrip membawa tanggal penuh WIB.
          const fmtDateTime = (ts: number): string => {
            const d = new Date(ts)
            const date = d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })
            const time = d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
            return `${date}, ${time}`
          }
          const fmtLineDate = (ts: number): string => {
            const d = new Date(ts)
            const date = d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' })
            const time = d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
            return `[${date} ${time}]`
          }
          const transcriptChars = (msgs: readonly { pushName: string; text: string; timestamp: number }[]): number =>
            msgs.map((m) => `${fmtLineDate(m.timestamp)} ${m.pushName}: ${m.text}`).join('\n').length
          while (messages.length > 5 && transcriptChars(messages) > 24_000) messages = messages.slice(1)

          if (messages.length < 5) {
            await commandContext.reply(
              `Obrolan belum cukup untuk dirangkum (saat ini baru ${messages.length} pesan, minimal butuh 5 pesan teks). Mengobrol dulu yuk!`,
            )
            return
          }

          const firstMsg = messages[0]!
          const lastMsg = messages[messages.length - 1]!


          const participants = [...new Set(messages.map((m) => m.pushName))]

          const transcript = messages
            .map((m) => `${fmtLineDate(m.timestamp)} ${m.pushName}: ${m.text}`)
            .join('\n')

          const promptDateLabel = dateRange ? ` dari tanggal ${dateRange.label}` : ''
          const prompt = `Berikut adalah transkrip ${messages.length} pesan obrolan grup WhatsApp${promptDateLabel}:\n\n${transcript}\n\nBuat ringkasan sesuai panduan sistem.`

          try {
            const summary = await aiHandler(prompt, { senderJid: commandContext.message.senderJid ?? commandContext.message.remoteJid })
            const sanitizedSummary = sanitizeAiOutput(summary)
            if (sanitizedSummary.redactedCount > 0) {
              commandContext.logger.warn(
                { redacted: sanitizedSummary.redactedCount, kinds: sanitizedSummary.redactedKinds },
                'output sanitizer redacted internal patterns from rekap summary',
              )
            }

            const formatted = [
              '*Allybot Rekap*',
              '────────────────────────',
              `• Periode    : ${messages.length} pesan (${fmtDateTime(firstMsg.timestamp)} - ${fmtDateTime(lastMsg.timestamp)} WIB)`,
              `• Partisipan : ${participants.length} anggota (${participants.slice(0, 4).join(', ')}${participants.length > 4 ? '...' : ''})`,
              '────────────────────────',
              sanitizedSummary.text.trim(),
              '────────────────────────',
              '*© Allyssea Roleplay Community*',
            ].join('\n')

            await commandContext.reply(formatted)
          } catch (error) {
            commandContext.logger.warn(
              { errorName: error instanceof Error ? error.name : 'UnknownError' },
              'rekap summarization failed',
            )
            await commandContext.reply(safeFailureMessage(error))
          }
        },
      })
    },
  }
}
