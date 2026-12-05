import assert from 'node:assert/strict'
import pino from 'pino'
import { test } from 'node:test'
import { ApplicationFramework } from '../dist/framework/application.js'
import { createAiPlugin } from '../dist/framework/plugins/ai.js'
import {
  AiHandlerError,
  AI_SYSTEM_PROMPT,
  FALLBACK_MODEL,
  MAX_AI_INPUT_LENGTH,
  MAX_AI_OUTPUT_LENGTH,
  PRIMARY_MODEL,
  createAiHandler,
} from '../dist/ai-handler.js'
import { loadConfig } from '../dist/config.js'

const logger = pino({ level: 'silent' })

delete process.env.AI_MODEL
delete process.env.AI_FALLBACK_MODEL

class FakeCore {
  isConnected = false
  userJid = 'bot@s.whatsapp.net'
  sent = []
  messages = new Set()
  groupParticipantListeners = new Set()
  connections = new Set()

  onMessage(listener) { this.messages.add(listener); return () => this.messages.delete(listener) }
  onGroupParticipantUpdate(listener) { this.groupParticipantListeners.add(listener); return () => this.groupParticipantListeners.delete(listener) }
  onConnectionState(listener) { this.connections.add(listener); return () => this.connections.delete(listener) }
  async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) }
  async start() {
    this.isConnected = true
    await Promise.all([...this.connections].map((listener) => listener({ status: 'connected', at: Date.now() })))
  }
  async close() {
    this.isConnected = false
    await Promise.all([...this.connections].map((listener) => listener({ status: 'idle', at: Date.now() })))
  }
  async emitMessage(message) {
    await Promise.all([...this.messages].map((listener) => listener(message)))
  }
}

function request(model, userMessage) {
  return { model, userMessage }
}

test('AI handler uses the primary model first and returns bounded content', async () => {
  const calls = []
  const handler = createAiHandler({
    apiKey: 'test-only',
    transport: async (input) => {
      calls.push(input)
      return { content: 'jawaban primary' }
    },
  })

  assert.equal(await handler('  halo   Allybot  '), 'jawaban primary')
  assert.deepEqual(calls, [request(PRIMARY_MODEL, 'halo Allybot')])
})

test('AI handler switches to fallback after primary failure', async () => {
  const calls = []
  const handler = createAiHandler({
    apiKey: 'test-key',
    fallbackEnabled: true,
    primaryModel: PRIMARY_MODEL,
    fallbackModel: FALLBACK_MODEL,
    transport: async (input) => {
      calls.push(input)
      if (input.model === PRIMARY_MODEL) throw Object.assign(new Error('provider secret must not be logged'), { status: 429 })
      return { content: 'jawaban fallback' }
    },
  })

  assert.equal(await handler('coba fallback'), 'jawaban fallback')
  assert.deepEqual(calls, [request(PRIMARY_MODEL, 'coba fallback'), request(FALLBACK_MODEL, 'coba fallback')])
})

test('AI handler keeps fallback disabled by default', async () => {
  const calls = []
  const handler = createAiHandler({
    apiKey: 'test-only',
    transport: async (input) => {
      calls.push(input)
      throw new Error('primary unavailable')
    },
  })

  await assert.rejects(handler('Gemini only'), (error) => error.code === 'provider_unavailable')
  assert.deepEqual(calls, [request(PRIMARY_MODEL, 'Gemini only')])
})

test('AI handler fails safely after both models fail and redacts raw error', async () => {
  const logs = []
  const secretError = 'provider-secret-not-for-logs'
  const handler = createAiHandler({
    apiKey: 'test-only',
    fallbackEnabled: true,
    logger: { warn(metadata, message) { logs.push({ metadata, message }) } },
    transport: async () => { throw new Error(secretError) },
  })

  await assert.rejects(handler('double failure'), (error) => {
    assert.equal(error instanceof AiHandlerError, true)
    assert.equal(error.code, 'provider_unavailable')
    return true
  })
  assert.equal(JSON.stringify(logs).includes(secretError), false)
  assert.deepEqual(logs.map((entry) => entry.metadata.attempt), ['primary', 'fallback'])
})

test('AI handler fails closed for missing key and invalid input', async () => {
  const missingKeyHandler = createAiHandler({ apiKey: '   ' })
  await assert.rejects(missingKeyHandler('halo'), (error) => error.code === 'missing_api_key')

  const handler = createAiHandler({ transport: async () => ({ content: 'unused' }) })
  await assert.rejects(handler('   '), (error) => error.code === 'invalid_input')
  await assert.rejects(handler('x'.repeat(MAX_AI_INPUT_LENGTH + 1)), (error) => error.code === 'invalid_input')
})

test('AI handler bounds provider output', async () => {
  const handler = createAiHandler({ transport: async () => ({ content: 'x'.repeat(MAX_AI_OUTPUT_LENGTH + 100) }) })
  const output = await handler('bounded output')
  assert.equal(output.length, MAX_AI_OUTPUT_LENGTH)
  assert.equal(output.endsWith('…'), true)
})

test('AI config is default-off and can be explicitly enabled', () => {
  assert.equal(loadConfig({
    SUGGEST_SECRET: 'test-suggestion-secret-key',
    MENFESS_SECRET: 'test-menfess-secret-key',
  }).AI_ENABLED, false)
  assert.equal(loadConfig({
    AI_ENABLED: 'true',
    SUGGEST_SECRET: 'test-suggestion-secret-key',
    MENFESS_SECRET: 'test-menfess-secret-key',
  }).AI_ENABLED, true)
  assert.equal(loadConfig({
    SUGGEST_SECRET: 'test-suggestion-secret-key',
    MENFESS_SECRET: 'test-menfess-secret-key',
  }).AI_FALLBACK_ENABLED, false)
  assert.equal(loadConfig({
    AI_FALLBACK_ENABLED: 'true',
    SUGGEST_SECRET: 'test-suggestion-secret-key',
    MENFESS_SECRET: 'test-menfess-secret-key',
  }).AI_FALLBACK_ENABLED, true)
})

test('AI system instructions prefer concise answers by default', () => {
  assert.match(AI_SYSTEM_PROMPT, /jawaban ringkas/i)
  assert.match(AI_SYSTEM_PROMPT, /1-3 paragraf/i)
  assert.match(AI_SYSTEM_PROMPT, /daftar panjang/i)
})

test('AI plugin dispatches !ai and !ally through the ApplicationFramework', async () => {
  const core = new FakeCore()
  const app = new ApplicationFramework({ commandPrefix: '!', defaultCooldownMs: 0 }, logger, core)
  const calls = []
  app.registerPlugin(createAiPlugin({
    transport: async (input) => {
      calls.push(input)
      return { content: 'jawaban untuk WhatsApp' }
    },
  }))
  await app.start()

  await core.emitMessage({ id: 'ai', remoteJid: '120363000000000001@g.us', senderJid: '6281200000001@s.whatsapp.net', text: '!ai apa kabar?', timestamp: Date.now(), fromMe: false })
  assert.equal(core.sent[0].text.includes('🤖 *Allybot AI*'), false)
  assert.match(core.sent[0].text, /jawaban untuk WhatsApp/)
  assert.equal(calls[0].model, PRIMARY_MODEL)

  await app.stop()

  const dotCore = new FakeCore()
  const dotApp = new ApplicationFramework({ commandPrefix: '.', defaultCooldownMs: 0 }, logger, dotCore)
  dotApp.registerPlugin(createAiPlugin({
    transport: async () => ({ content: 'jawaban prefix titik' }),
  }))
  await dotApp.start()
  await dotCore.emitMessage({ id: 'ally', remoteJid: '120363000000000001@g.us', senderJid: '6281200000001@s.whatsapp.net', text: '.ally halo', timestamp: Date.now(), fromMe: false })
  assert.match(dotCore.sent[0].text, /jawaban prefix titik/)
  await dotApp.stop()
})

test('describeImageWithAi rejects when missing api key', async () => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  await assert.rejects(describeImageWithAi('data:image/png;base64,abc', 'tes', { apiKey: '' }), (err) => err.code === 'missing_api_key')
})
