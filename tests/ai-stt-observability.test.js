/**
 * Observabilitas STT (PR feat/stt-observability, 2026-12-08).
 *
 * - Penolakan guardrail VN (too-long / busy / daily-cap) tercatat lewat
 *   logger + balasan jujur tetap dikirim (tanpa download/transkrip).
 * - Turn [RUN_CMD:] yang di-dispatch tercatat di ai-mem sebagai marker,
 *   supaya balasan bisa dilacak (diagnosis 2026-12-08: turn-turn itu
 *   tidak meninggalkan jejak apa pun).
 *
 * Harness: ApplicationFramework + FakeWhatsApp + createAiPlugin, pola
 * yang sama dengan tests/ai-upgrade.test.js. Dijalankan terhadap dist/
 * (build worktree) — bukan src langsung.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createAiPlugin } from '../dist/framework/plugins/ai.js'
import { AiMemoryService } from '../dist/services/ai-memory-service.js'
import { tryAcquireSttSlot, isSttSlotHeld } from '../dist/services/stt-service.js'
import { DAILY_USAGE_LIMIT_MESSAGE } from '../dist/services/rate-limit-gate.js'

const BOT_JID = '628999999999@s.whatsapp.net'
const GROUP_JID = '120363000000000001@g.us'

function makeRecordingLogger() {
  const calls = []
  const logger = {
    level: 'silent',
    info: (...args) => calls.push({ level: 'info', args }),
    warn: (...args) => calls.push({ level: 'warn', args }),
    error: (...args) => calls.push({ level: 'error', args }),
    debug: (...args) => calls.push({ level: 'debug', args }),
    trace: (...args) => calls.push({ level: 'trace', args }),
    fatal: (...args) => calls.push({ level: 'fatal', args }),
    child: () => logger,
    isLevelEnabled: () => true,
  }
  return { logger, calls }
}

class FakeWhatsApp {
  isConnected = true
  userJid = BOT_JID
  userLid = '999888777@lid'
  sent = []
  presences = []
  messages = new Set()
  groupParticipantListeners = new Set()
  connections = new Set()
  downloadCalls = []

  onMessage(listener) {
    this.messages.add(listener)
    return () => this.messages.delete(listener)
  }
  onGroupParticipantUpdate(listener) {
    this.groupParticipantListeners.add(listener)
    return () => this.groupParticipantListeners.delete(listener)
  }
  onConnectionState(listener) {
    this.connections.add(listener)
    return () => this.connections.delete(listener)
  }
  async sendText(remoteJid, text, options) {
    this.sent.push({ remoteJid, text, options })
  }
  async sendPresenceUpdate(remoteJid, type) {
    this.presences.push({ remoteJid, type })
  }
  async downloadMedia(message, mode, options) {
    this.downloadCalls.push({ message, mode, options })
    throw new Error('downloadMedia must not be called in guardrail tests')
  }
  async start() {
    this.isConnected = true
  }
  async close() {
    this.isConnected = false
  }
  async emitMessage(message) {
    await Promise.all([...this.messages].map((listener) => listener(message)))
  }
}

function mockMenuCommandsPlugin(executedCommands) {
  return {
    name: 'mock-menu-commands',
    load(ctx) {
      ctx.commands.register({
        name: 'sticker',
        aliases: ['s'],
        description: 'Buat stiker dari gambar atau video',
        category: 'tools',
        handler: async (cmdCtx) => {
          executedCommands.push({ name: 'sticker', args: cmdCtx.args })
          await cmdCtx.reply('Stiker berhasil dibuat!')
        },
      })
      ctx.commands.register({
        name: 'play',
        description: 'Putar lagu dari pencarian judul',
        category: 'tools',
        handler: async (cmdCtx) => {
          executedCommands.push({ name: 'play', args: cmdCtx.args })
          await cmdCtx.reply(`Memutar lagu: ${cmdCtx.args.join(' ')}`)
        },
      })
      ctx.commands.register({
        name: 'pay',
        description: 'Transfer Vela ke member lain',
        category: 'your-character',
        handler: async () => {
          executedCommands.push({ name: 'pay' })
        },
      })
    },
  }
}

async function startApp({ transport, agentService, withMenuCommands = false } = {}) {
  const { logger, calls } = makeRecordingLogger()
  const wa = new FakeWhatsApp()
  const app = new ApplicationFramework({ commandPrefix: '!', defaultCooldownMs: 0 }, logger, wa)
  const memory = new AiMemoryService()
  const executedCommands = []
  app.registerService(memory)
  if (agentService) app.registerService(agentService)
  if (withMenuCommands) app.registerPlugin(mockMenuCommandsPlugin(executedCommands))
  app.registerPlugin(createAiPlugin({ whatsapp: wa, transport }))
  await app.start()
  return { app, wa, logger, calls, memory, executedCommands }
}

function findGuardrailWarn(calls) {
  return calls.find(
    (c) => c.level === 'warn' && String(c.args[1] ?? '').includes('stt guardrail rejected voice note'),
  )
}

function audioReplyMessage(id, durationSeconds, senderJid) {
  return {
    id,
    remoteJid: GROUP_JID,
    senderJid,
    pushName: 'Leen',
    quotedSenderJid: BOT_JID,
    quotedText: 'Chlona: Halo! Ada yang bisa kubantu?',
    media: { kind: 'audio', durationSeconds },
    timestamp: Date.now(),
    fromMe: false,
  }
}

// Cooldown mention 3 detik per (chat, sender) adalah Map module-level di
// ai.ts — tes mention yang berbagi sender yang sama dalam satu proses
// akan di-drop diam-diam oleh tes sebelumnya. Tiap tes pakai sender
// sendiri supaya independen.
const SENDER_TOO_LONG = '6281200000001@s.whatsapp.net'
const SENDER_BUSY = '6281200000002@s.whatsapp.net'
const SENDER_DAILY_CAP = '6281200000003@s.whatsapp.net'
const SENDER_MENTION = '6281200000004@s.whatsapp.net'
const SENDER_AI = '6281200000005@s.whatsapp.net'
const SENDER_BLOCKED = '6281200000006@s.whatsapp.net'

test('guardrail too-long: VN 61 detik ditolak + warn reason=too-long, tanpa download', async () => {
  const { app, wa, calls } = await startApp({
    transport: async () => ({ content: 'tidak boleh dipanggil' }),
  })
  try {
    await wa.emitMessage(audioReplyMessage('msg-vn-toolong-1', 61, SENDER_TOO_LONG))
    assert.equal(wa.downloadCalls.length, 0)
    assert.match(wa.sent.at(-1).text, /kepanjangan/)
    const warn = findGuardrailWarn(calls)
    assert.ok(warn, 'expected guardrail warn log')
    assert.equal(warn.args[0].reason, 'too-long')
    assert.equal(warn.args[0].chat, GROUP_JID)
    assert.equal(warn.args[0].sender, SENDER_TOO_LONG)
    assert.equal(warn.args[0].durationSeconds, 61)
  } finally {
    await app.stop()
  }
})

test('guardrail busy: slot STT dipegang → VN ditolak + warn reason=busy, tanpa download', async () => {
  const release = tryAcquireSttSlot()
  assert.notEqual(release, null)
  assert.equal(isSttSlotHeld(), true)
  const { app, wa, calls } = await startApp({
    transport: async () => ({ content: 'tidak boleh dipanggil' }),
  })
  try {
    await wa.emitMessage(audioReplyMessage('msg-vn-busy-1', 15, SENDER_BUSY))
    assert.equal(wa.downloadCalls.length, 0)
    assert.match(wa.sent.at(-1).text, /Lagi mendengarkan VN lain/)
    const warn = findGuardrailWarn(calls)
    assert.ok(warn, 'expected guardrail warn log')
    assert.equal(warn.args[0].reason, 'busy')
  } finally {
    await app.stop()
    release?.()
    assert.equal(isSttSlotHeld(), false)
  }
})

test('guardrail daily-cap: limit harian tercapai → VN ditolak + warn reason=daily-cap, tanpa download', async () => {
  // createAiPlugin TANPA transport supaya getAgentService() memakai
  // service palsu ini (dengan transport, gate nonaktif — lihat ai.ts).
  const fakeAgentService = {
    name: 'allyssea-agent',
    isReady: true,
    isDailyUsageLimitReached: () => true,
  }
  const { app, wa, calls } = await startApp({ agentService: fakeAgentService })
  try {
    await wa.emitMessage(audioReplyMessage('msg-vn-dailycap-1', 15, SENDER_DAILY_CAP))
    assert.equal(wa.downloadCalls.length, 0)
    assert.equal(wa.sent.at(-1).text, DAILY_USAGE_LIMIT_MESSAGE)
    const warn = findGuardrailWarn(calls)
    assert.ok(warn, 'expected guardrail warn log')
    assert.equal(warn.args[0].reason, 'daily-cap')
  } finally {
    await app.stop()
  }
})

test('[RUN_CMD:] mention: dispatch tercatat di ai-mem sebagai marker', async () => {
  const { app, wa, memory, executedCommands } = await startApp({
    transport: async () => ({ content: '[RUN_CMD: sticker]' }),
    withMenuCommands: true,
  })
  try {
    await wa.emitMessage({
      id: 'msg-runcmd-mention-1',
      remoteJid: GROUP_JID,
      senderJid: SENDER_MENTION,
      pushName: 'Leen',
      mentionedJids: [BOT_JID],
      text: '@628999999999 xyzzy plugh',
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.deepEqual(executedCommands, [{ name: 'sticker', args: [] }])
    const history = await memory.getHistory(GROUP_JID, SENDER_MENTION)
    assert.equal(history.length, 2)
    assert.equal(history[1].role, 'assistant')
    assert.equal(history[1].content, '[RUN_CMD: sticker]')
  } finally {
    await app.stop()
  }
})

test('[RUN_CMD:] !ai: dispatch tercatat di ai-mem sebagai marker', async () => {
  const { app, wa, memory, executedCommands } = await startApp({
    transport: async () => ({ content: '[RUN_CMD: play Duka]' }),
    withMenuCommands: true,
  })
  try {
    await wa.emitMessage({
      id: 'msg-runcmd-ai-1',
      remoteJid: GROUP_JID,
      senderJid: SENDER_AI,
      pushName: 'Leen',
      text: '!ai xyzzy plugh',
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.deepEqual(executedCommands, [{ name: 'play', args: ['Duka'] }])
    const history = await memory.getHistory(GROUP_JID, SENDER_AI)
    assert.equal(history.length, 2)
    assert.equal(history[1].role, 'assistant')
    assert.equal(history[1].content, '[RUN_CMD: play Duka]')
  } finally {
    await app.stop()
  }
})

test('[RUN_CMD:] manual-only: diblokir + marker (blocked: manual-only) tercatat, command TIDAK dieksekusi', async () => {
  const { app, wa, memory, executedCommands } = await startApp({
    transport: async () => ({ content: '[RUN_CMD: pay 100 @x]' }),
    withMenuCommands: true,
  })
  try {
    await wa.emitMessage({
      id: 'msg-runcmd-blocked-1',
      remoteJid: GROUP_JID,
      senderJid: SENDER_BLOCKED,
      pushName: 'Leen',
      text: '!ai xyzzy plugh',
      timestamp: Date.now(),
      fromMe: false,
    })
    assert.deepEqual(executedCommands, [])
    assert.match(wa.sent.at(-1).text, /tidak bisa kujalankan otomatis/)
    const history = await memory.getHistory(GROUP_JID, SENDER_BLOCKED)
    assert.equal(history.length, 2)
    assert.equal(history[1].role, 'assistant')
    assert.equal(history[1].content, '[RUN_CMD: pay 100 @x] (blocked: manual-only)')
  } finally {
    await app.stop()
  }
})
