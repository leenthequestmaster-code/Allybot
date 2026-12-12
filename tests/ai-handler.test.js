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
  // Persona padat P1 (token diet) mengganti frasa lama "jawaban ringkas /
  // 1-3 paragraf" dengan instruksi seperlunya yang setara.
  assert.match(AI_SYSTEM_PROMPT, /Jawab seperlunya: singkat bila cukup/i)
  assert.match(AI_SYSTEM_PROMPT, /tidak bertele-tele/i)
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
  await assert.rejects(describeImageWithAi('data:image/png;base64,abc', 'tes', { apiKey: '', geminiApiKey: '' }), (err) => err.code === 'missing_api_key')
})

// --- Vision Gemini Flash-Lite primary, gateway nemotron fallback ---
// Semua mock: fetchImpl suntikan untuk Gemini, server HTTP lokal
// sebagai gateway OpenAI-compatible. Tanpa jaringan/key asli.

import http from 'node:http'

const VISION_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

function geminiOkResponse(text = 'deskripsi dari gemini') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 321, candidatesTokenCount: 45 },
    }),
  }
}

async function startFakeGateway(t, handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      requests.push({ url: req.url, body: JSON.parse(body || '{}') })
      handler(req, res)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }
}

function gatewayOk(res, text = 'deskripsi dari gateway') {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 111, completion_tokens: 22 },
  }))
}

test('vision: Gemini Flash-Lite primary sukses, gateway tidak dipanggil, onUsage dari usageMetadata', async () => {
  const { describeImageWithAi, VISION_GEMINI_API_URL } = await import('../dist/ai-handler.js')
  const calls = []
  const usage = []
  const text = await describeImageWithAi(VISION_DATA_URL, 'gambar apa ini?', {
    apiKey: '',
    geminiApiKey: 'test-gemini-key',
    onUsage: (input, output) => usage.push([input, output]),
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return geminiOkResponse()
    },
  })
  assert.equal(text, 'deskripsi dari gemini')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, VISION_GEMINI_API_URL)
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-gemini-key')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.contents[0].parts[0].text, 'gambar apa ini?')
  assert.deepEqual(body.contents[0].parts[1].inline_data, { mime_type: 'image/jpeg', data: '/9j/4AAQSkZJRg==' })
  assert.equal(typeof body.systemInstruction.parts[0].text, 'string')
  assert.ok(body.systemInstruction.parts[0].text.length > 0)
  assert.equal(body.generationConfig.maxOutputTokens, 1_200)
  assert.deepEqual(usage, [[321, 45]])
})

for (const status of [429, 503]) {
  test(`vision: Gemini ${status} jatuh ke fallback gateway nemotron`, async (t) => {
    const { describeImageWithAi } = await import('../dist/ai-handler.js')
    const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
    const usage = []
    const text = await describeImageWithAi(VISION_DATA_URL, undefined, {
      apiKey: 'test-gateway-key',
      baseUrl: gateway.baseUrl,
      model: 'oc/nemotron-3.5-super-vl-free',
      geminiApiKey: 'test-gemini-key',
      onUsage: (input, output) => usage.push([input, output]),
      fetchImpl: async () => ({ ok: false, status, json: async () => ({}) }),
    })
    assert.equal(text, 'deskripsi dari gateway')
    assert.equal(gateway.requests.length, 1)
    assert.equal(gateway.requests[0].body.model, 'oc/nemotron-3.5-super-vl-free')
    assert.deepEqual(usage, [[111, 22]])
  })
}

test('vision: Gemini timeout jatuh ke fallback gateway', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
  const text = await describeImageWithAi(VISION_DATA_URL, undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: 'test-gemini-key',
    fetchImpl: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) },
  })
  assert.equal(text, 'deskripsi dari gateway')
  assert.equal(gateway.requests.length, 1)
})

test('vision: Gemini respons tanpa teks jatuh ke fallback gateway', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
  const text = await describeImageWithAi(VISION_DATA_URL, undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: 'test-gemini-key',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) }),
  })
  assert.equal(text, 'deskripsi dari gateway')
})

test('vision: keduanya gagal → error jujur dari fallback', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'rate limited' } }))
  })
  await assert.rejects(describeImageWithAi(VISION_DATA_URL, undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: 'test-gemini-key',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  }))
  assert.equal(gateway.requests.length, 1)
})

test('vision: tanpa GEMINI_API_KEY perilaku lama persis (gateway saja)', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
  let fetchCalls = 0
  const text = await describeImageWithAi(VISION_DATA_URL, undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: '',
    fetchImpl: async () => { fetchCalls += 1; return geminiOkResponse() },
  })
  assert.equal(text, 'deskripsi dari gateway')
  assert.equal(fetchCalls, 0)
  assert.equal(gateway.requests.length, 1)
})

test('vision: kill switch VISION_GEMINI_PRIMARY=0 melewati Gemini', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
  const previous = process.env.VISION_GEMINI_PRIMARY
  process.env.VISION_GEMINI_PRIMARY = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.VISION_GEMINI_PRIMARY
    else process.env.VISION_GEMINI_PRIMARY = previous
  })
  let fetchCalls = 0
  const text = await describeImageWithAi(VISION_DATA_URL, undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: 'test-gemini-key',
    fetchImpl: async () => { fetchCalls += 1; return geminiOkResponse() },
  })
  assert.equal(text, 'deskripsi dari gateway')
  assert.equal(fetchCalls, 0)
})

test('vision: dataUrl bukan base64 (URL http) dilewati Gemini, gateway menangani', async (t) => {
  const { describeImageWithAi } = await import('../dist/ai-handler.js')
  const gateway = await startFakeGateway(t, (req, res) => gatewayOk(res))
  let fetchCalls = 0
  const text = await describeImageWithAi('https://example.com/gambar.jpg', undefined, {
    apiKey: 'test-gateway-key',
    baseUrl: gateway.baseUrl,
    geminiApiKey: 'test-gemini-key',
    fetchImpl: async () => { fetchCalls += 1; return geminiOkResponse() },
  })
  assert.equal(text, 'deskripsi dari gateway')
  assert.equal(fetchCalls, 0)
  assert.equal(gateway.requests.length, 1)
})
