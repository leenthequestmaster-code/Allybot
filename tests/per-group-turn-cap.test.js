// Batas turn AI bersamaan per chat (grup/DM) + visibilitas reaksi —
// cap per-chat 3 (global 8 tetap), penolakan jujur dengan pesan per-chat
// yang beda dari pesan global, reaksi ⏳/✅/❌ pada pesan pemicu.
//
// - Cap ditegakkan di runMemberAgent: cek global dulu (pesan global bila
//   global penuh duluan), lalu per-chat; keduanya bebas di finally yang sama.
// - Reaksi fire-and-forget di level service: ⏳ saat turn diterima,
//   ✅ sukses, ❌ gagal-setelah-diterima; tidak ada reaksi saat ditolak.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  AllysseaAgentService,
  MAX_CONCURRENT_TURNS,
  MAX_CONCURRENT_TURNS_PER_CHAT,
  PerChatTurnConcurrencyError,
  PER_CHAT_BUSY_MESSAGE,
  PerChatTurnCounter,
  TurnConcurrencyError,
  TURN_BUSY_MESSAGE,
} from '../dist/services/allyssea-agent-service.js'
import { safeFailureMessage } from '../dist/framework/plugins/ai.js'

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Tunggu sampai kondisi terpenuhi (polling) — rakitan konteks mendahului
// panggilan model pertama, jadi jumlah request stub tidak bisa diasumsikan
// tercapai setelah sleep() tetap.
async function waitFor(fn, timeoutMs = 5_000) {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout waiting for condition')
    await sleep(50)
  }
}

// Stub model OpenAI-compatible (SSE) — delay per request bisa diubah
// selama test (pola yang sama seperti turn-deadline.test.js).
function startStubModel({ delayMs = 0, text = 'Halo, ini jawaban stub.' } = {}) {
  let requests = 0
  let currentDelayMs = delayMs
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    requests += 1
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
      const send = () => {
        if (res.destroyed || res.writableEnded) return
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
        res.write(`data: ${chunk1}\n\n`)
        res.write(`data: ${chunk2}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
      if (currentDelayMs > 0) setTimeout(send, currentDelayMs)
      else send()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        get requests() { return requests },
        setDelay: (ms) => { currentDelayMs = ms },
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

const CHAT_A = '120363000001@g.us'
const CHAT_B = '120363000002@g.us'
const CHAT_DM = '628111000777@s.whatsapp.net'

function makeTurnInput(id = 'm-test-1', remoteJid = CHAT_A, whatsapp) {
  const input = {
    message: {
      id,
      remoteJid,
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
  if (whatsapp) input.whatsapp = whatsapp
  return input
}

// Fake WhatsAppPort minimal yang merekam reaksi.
function makeWhatsappRecorder() {
  const reactions = []
  return {
    reactions,
    whatsapp: {
      sendReaction: async (remoteJid, key, emoji) => {
        reactions.push({ remoteJid, emoji })
      },
    },
  }
}

test('per-chat cap: konstanta 3, global tetap 8', () => {
  assert.equal(MAX_CONCURRENT_TURNS_PER_CHAT, 3)
  assert.equal(MAX_CONCURRENT_TURNS, 8)
})

test('per-chat cap: pesan per-chat beda dari global, tanpa kata internal', () => {
  assert.notEqual(PER_CHAT_BUSY_MESSAGE, TURN_BUSY_MESSAGE)
  assert.match(PER_CHAT_BUSY_MESSAGE, /Di chat ini/)
  assert.match(PER_CHAT_BUSY_MESSAGE, /coba lagi sebentar/)
  assert.doesNotMatch(PER_CHAT_BUSY_MESSAGE, /token|model|router|semaphore|slot/i)
})

test('per-chat cap: safeFailureMessage memetakan error per-chat dulu', () => {
  assert.equal(safeFailureMessage(new PerChatTurnConcurrencyError()), PER_CHAT_BUSY_MESSAGE)
  assert.equal(safeFailureMessage(new TurnConcurrencyError()), TURN_BUSY_MESSAGE)
  // Error per-chat tetap instanceof error global (subclass) — tapi
  // pemetaan di atas membuktikan pesan per-chat yang keluar.
  assert.ok(new PerChatTurnConcurrencyError() instanceof TurnConcurrencyError)
})

test('per-chat cap: PerChatTurnCounter — 3 terima, ke-4 tolak, release membebaskan', () => {
  const counter = new PerChatTurnCounter(3)
  assert.equal(counter.activeCountForChat(CHAT_A), 0)
  assert.equal(counter.tryAcquire(CHAT_A), true)
  assert.equal(counter.tryAcquire(CHAT_A), true)
  assert.equal(counter.tryAcquire(CHAT_A), true)
  assert.equal(counter.tryAcquire(CHAT_A), false)
  assert.equal(counter.activeCountForChat(CHAT_A), 3)
  // Chat lain tidak terpengaruh.
  assert.equal(counter.tryAcquire(CHAT_B), true)
  assert.equal(counter.activeCountForChat(CHAT_B), 1)
  counter.release(CHAT_A)
  assert.equal(counter.activeCountForChat(CHAT_A), 2)
  assert.equal(counter.tryAcquire(CHAT_A), true)
  counter.release(CHAT_A)
  counter.release(CHAT_A)
  counter.release(CHAT_A)
  assert.equal(counter.activeCountForChat(CHAT_A), 0)
  counter.release(CHAT_A) // release berlebih tidak boleh negatif / membuat kunci
  assert.equal(counter.activeCountForChat(CHAT_A), 0)
  counter.release(CHAT_B)
  assert.equal(counter.activeCountForChat(CHAT_B), 0)
})

test('per-chat cap: 3 turn dari chat yang sama diterima, ke-4 ditolak, chat lain jalan', async () => {
  const stub = await startStubModel({ delayMs: 800 })
  const rec = makeWhatsappRecorder()
  try {
    const svc = new AllysseaAgentService({
      baseUrl: stub.baseUrl, apiKey: 'test-key',
      turnDeadlineMs: 10_000, logger: silentLogger,
    })
    const a1 = svc.runMemberAgent(makeTurnInput('m-a-1', CHAT_A, rec.whatsapp))
    const a2 = svc.runMemberAgent(makeTurnInput('m-a-2', CHAT_A, rec.whatsapp))
    const a3 = svc.runMemberAgent(makeTurnInput('m-a-3', CHAT_A, rec.whatsapp))
    // Slot diambil sinkron saat runMemberAgent dipanggil.
    assert.equal(svc.activeTurnCountForChat(CHAT_A), 3)
    assert.equal(svc.activeTurnCount, 3)
    // Tunggu ketiga turn benar-benar memanggil model sebelum menguji
    // penolakan — rakitan konteks mendahului panggilan pertama.
    await waitFor(() => stub.requests === 3)
    await assert.rejects(
      svc.runMemberAgent(makeTurnInput('m-a-4', CHAT_A, rec.whatsapp)),
      PerChatTurnConcurrencyError,
    )
    assert.equal(stub.requests, 3, 'turn yang ditolak per-chat tidak memanggil model')
    // Reaksi ⏳ sudah terkirim untuk 3 turn yang diterima; yang ditolak
    // tidak dapat reaksi (balasan teks penolakan jadi sinyalnya).
    assert.equal(rec.reactions.filter((r) => r.emoji === '⏳').length, 3)
    // Chat lain tidak terpengaruh.
    const b1 = svc.runMemberAgent(makeTurnInput('m-b-1', CHAT_B, rec.whatsapp))
    await sleep(100)
    assert.equal(svc.activeTurnCountForChat(CHAT_B), 1)
    const done = await Promise.all([a1, a2, a3, b1])
    for (const d of done) assert.match(d.text, /jawaban stub/)
    assert.equal(svc.activeTurnCountForChat(CHAT_A), 0)
    assert.equal(svc.activeTurnCountForChat(CHAT_B), 0)
    assert.equal(svc.activeTurnCount, 0)
    assert.equal(rec.reactions.filter((r) => r.emoji === '✅').length, 4)
    // Slot bebas: turn berikutnya dari chat A jalan.
    stub.setDelay(0)
    const turn5 = await svc.runMemberAgent(makeTurnInput('m-a-5', CHAT_A, rec.whatsapp))
    assert.match(turn5.text, /jawaban stub/)
    assert.equal(stub.requests, 5)
    assert.equal(svc.activeTurnCountForChat(CHAT_A), 0)
  } finally {
    await stub.close()
  }
})

test('per-chat cap: slot per-chat bebas setelah deadline + reaksi ❌ (jalur DM)', async () => {
  const stub = await startStubModel({ delayMs: 5_000 })
  const rec = makeWhatsappRecorder()
  try {
    const svc = new AllysseaAgentService({
      baseUrl: stub.baseUrl, apiKey: 'test-key',
      turnDeadlineMs: 500, logger: silentLogger,
    })
    await assert.rejects(
      svc.runMemberAgent(makeTurnInput('m-t-1', CHAT_DM, rec.whatsapp)),
      (err) => err.name === 'TimeoutError' || err.name === 'AbortError',
    )
    assert.equal(svc.activeTurnCountForChat(CHAT_DM), 0, 'slot per-chat bebas saat deadline')
    assert.equal(svc.activeTurnCount, 0)
    assert.deepEqual(rec.reactions.map((r) => r.emoji), ['⏳', '❌'])
    // Service tetap bisa dipakai setelah abort.
    stub.setDelay(0)
    const retry = await svc.runMemberAgent(makeTurnInput('m-t-2', CHAT_DM, rec.whatsapp))
    assert.match(retry.text, /jawaban stub/)
    assert.equal(svc.activeTurnCountForChat(CHAT_DM), 0)
  } finally {
    await stub.close()
  }
})

test('per-chat cap: cap global 1 → turn ke-2 melempar error global, bukan per-chat', async () => {
  const stub = await startStubModel({ delayMs: 800 })
  try {
    const svc = new AllysseaAgentService({
      baseUrl: stub.baseUrl, apiKey: 'test-key',
      turnDeadlineMs: 10_000, maxConcurrentTurns: 1, logger: silentLogger,
    })
    const turn1 = svc.runMemberAgent(makeTurnInput('m-g-1', CHAT_A))
    await sleep(100)
    assert.equal(svc.activeTurnCount, 1)
    await assert.rejects(
      svc.runMemberAgent(makeTurnInput('m-g-2', CHAT_A)),
      (err) => err instanceof TurnConcurrencyError && !(err instanceof PerChatTurnConcurrencyError),
    )
    assert.equal(svc.activeTurnCountForChat(CHAT_A), 1, 'slot per-chat turn 1 tetap dipegang')
    const done = await turn1
    assert.match(done.text, /jawaban stub/)
    assert.equal(svc.activeTurnCountForChat(CHAT_A), 0)
  } finally {
    await stub.close()
  }
})
