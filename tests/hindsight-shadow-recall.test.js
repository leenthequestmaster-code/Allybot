// R3 (review playbook 2026-12-07): shadow recall Hindsight berjalan
// detached — turn TIDAK menunggu recall lambat, tapi hasil recall tetap
// tercatat ke logRecallCompare saat recall selesai.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { AllysseaAgentService } from '../dist/services/allyssea-agent-service.js'
import { HINDSIGHT_PILOT_SCOPE_JID, hindsightPilot } from '../dist/services/hindsight-pilot-service.js'

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Stub model OpenAI-compatible (SSE) — pola tests/turn-deadline.test.js.
function startStubModel({ text = 'Halo, ini jawaban stub.' } = {}) {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    req.on('data', () => {})
    req.on('end', () => {
      const chunk1 = JSON.stringify({
        id: 'stub-1', object: 'chat.completion.chunk', created: 1730000000, model: 'stub-model',
        choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
      })
      const chunk2 = JSON.stringify({
        id: 'stub-1', object: 'chat.completion.chunk', created: 1730000000, model: 'stub-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
      })
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      res.write(`data: ${chunk1}\n\n`)
      res.write(`data: ${chunk2}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(r)) })
    })
  })
}

function makeTurnInput() {
  return {
    message: {
      id: 'm-shadow-1',
      remoteJid: HINDSIGHT_PILOT_SCOPE_JID,
      senderJid: '628111000777@s.whatsapp.net',
      pushName: 'Tester',
      text: 'halo',
      timestamp: Date.now(),
      fromMe: false,
    },
    instruction: 'halo, jawab singkat',
    prefix: '!',
    contextPolicy: 'full',
    history: [],
    services: { has: () => false, get: () => { throw new Error('no service') } },
    commands: { list: () => [] },
  }
}

test('R3: turn tidak menunggu recall bayangan yang lambat, hasil tetap tercatat', async () => {
  const stub = await startStubModel()
  const origRecall = hindsightPilot.recallShadow
  const origLog = hindsightPilot.logRecallCompare
  const captured = []
  try {
    hindsightPilot.recallShadow = async () => {
      await sleep(1500)
      return [{ id: 'hs-1', text: 'ingatan bayangan', type: 'episodic' }]
    }
    hindsightPilot.logRecallCompare = (entry) => { captured.push(entry) }
    const svc = new AllysseaAgentService({
      baseUrl: stub.baseUrl, apiKey: 'test-key',
      turnDeadlineMs: 5_000, logger: silentLogger,
    })
    const started = Date.now()
    const res = await svc.runMemberAgent(makeTurnInput())
    const elapsed = Date.now() - started
    assert.match(res.text, /jawaban stub/)
    assert.ok(elapsed < 1000, `turn harus selesai jauh sebelum recall 1500 ms (aktual ${elapsed} ms)`)
    assert.equal(svc.activeTurnCount, 0)
    // Recall detached: log menyusul setelah recall resolve.
    const deadline = Date.now() + 3000
    while (captured.length === 0 && Date.now() < deadline) await sleep(50)
    assert.equal(captured.length, 1, 'logRecallCompare harus dipanggil sekali setelah recall selesai')
    assert.equal(captured[0].scopeJid, HINDSIGHT_PILOT_SCOPE_JID)
    assert.deepEqual(
      captured[0].hindsightResults.map((r) => ({ id: r.id, text: r.text })),
      [{ id: 'hs-1', text: 'ingatan bayangan' }],
    )
    assert.ok(captured[0].hindsightLatencyMs >= 1400, `latensi recall tercatat ~1500 ms (aktual ${captured[0].hindsightLatencyMs} ms)`)
    assert.deepEqual(captured[0].ftsResults, [])
  } finally {
    hindsightPilot.recallShadow = origRecall
    hindsightPilot.logRecallCompare = origLog
    await stub.close()
  }
})
