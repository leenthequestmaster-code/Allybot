// A-H4 (Fase 3 Wave 1): deadline total turn 300 detik (dinaikkan owner
// 2026-12-05 ~17:10 WIB untuk longtext 16k token/step, PR #29 —
// menggantikan provisional G8 90 dtk) +
// semaphore global (G2/G7) — kriteria penerimaan rencana §8.1.
//
// - Deadline ditegakkan (fake-timer via turnDeadlineMs kecil + stub model
//   lambat): turn di-abort, slot semaphore dibebaskan, tidak ada fallback
//   setelah deadline.
// - Semaphore membatasi konkurensi: slot ke-N+1 ditolak jujur
//   (TurnConcurrencyError), bukan antrean; slot bebas setelah turn selesai.
// - A-M5: Aegis dihapus + registrasi dicabut (dibuktikan build/typecheck/
//   boot smoke + grep 0 di PR, bukan di file test ini — file service +
//   test-nya sudah tidak ada).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  AllysseaAgentService,
  assertTurnNotExpired,
  MAX_CONCURRENT_TURNS,
  TurnConcurrencyError,
  TURN_BUSY_MESSAGE,
  TURN_DEADLINE_MS,
  TurnSemaphore,
} from '../dist/services/allyssea-agent-service.js'
import { classifyAiError } from '../dist/services/rate-limit-gate.js'
import { safeFailureMessage } from '../dist/framework/plugins/ai.js'

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Stub model OpenAI-compatible (SSE) — delay per request bisa diubah
// selama test (untuk membuktikan slot bebas setelah deadline).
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

function makeTurnInput(id = 'm-test-1') {
  return {
    message: {
      id,
      remoteJid: '628111000777@s.whatsapp.net',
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

test('A-H4: konstanta deadline 300 dtk (longtext, PR #29) + cap semaphore 8', () => {
  assert.equal(TURN_DEADLINE_MS, 300_000)
  assert.equal(MAX_CONCURRENT_TURNS, 8)
})

test('A-H4: TurnSemaphore — N slot, ke-N+1 gagal, release membebaskan slot', () => {
  const sem = new TurnSemaphore(2)
  assert.equal(sem.activeCount, 0)
  assert.equal(sem.tryAcquire(), true)
  assert.equal(sem.tryAcquire(), true)
  assert.equal(sem.tryAcquire(), false)
  assert.equal(sem.activeCount, 2)
  sem.release()
  assert.equal(sem.activeCount, 1)
  assert.equal(sem.tryAcquire(), true)
  sem.release()
  sem.release()
  assert.equal(sem.activeCount, 0)
  sem.release() // release berlebih tidak boleh negatif
  assert.equal(sem.activeCount, 0)
})

test('A-H4: assertTurnNotExpired melempar TimeoutError hanya bila aborted', () => {
  const ok = new AbortController()
  assertTurnNotExpired(ok.signal)
  const aborted = new AbortController()
  aborted.abort()
  assert.throws(() => assertTurnNotExpired(aborted.signal), (err) => err.name === 'TimeoutError')
})

test('A-H4: pesan sibuk = TURN_BUSY_MESSAGE via safeFailureMessage', () => {
  assert.equal(safeFailureMessage(new TurnConcurrencyError()), TURN_BUSY_MESSAGE)
  assert.match(TURN_BUSY_MESSAGE, /coba lagi sebentar/)
  assert.doesNotMatch(TURN_BUSY_MESSAGE, /token|model|router|semaphore|slot/i)
})

test('A-H4 §8.1: turn normal selesai di bawah deadline', async () => {
  const stub = await startStubModel()
  try {
    const svc = new AllysseaAgentService({
      apiKey: 'test-key', baseUrl: stub.baseUrl, modelId: 'stub-model',
      turnDeadlineMs: 5_000, logger: silentLogger,
    })
    const res = await svc.runMemberAgent(makeTurnInput())
    assert.match(res.text, /jawaban stub/)
    assert.equal(svc.activeTurnCount, 0)
  } finally {
    await stub.close()
  }
})

test('A-H4 §8.1: deadline meng-abort turn lambat + slot bebas + tanpa fallback', async () => {
  const stub = await startStubModel({ delayMs: 5_000 })
  try {
    const svc = new AllysseaAgentService({
      apiKey: 'test-key', baseUrl: stub.baseUrl, modelId: 'stub-model',
      turnDeadlineMs: 500, fallbackEnabled: true, fallbackModelId: 'stub-model',
      fallbackBaseUrl: stub.baseUrl, logger: silentLogger,
    })
    const started = Date.now()
    await assert.rejects(
      svc.runMemberAgent(makeTurnInput()),
      (err) => err.name === 'TimeoutError' || err.name === 'AbortError',
    )
    const elapsed = Date.now() - started
    assert.ok(elapsed < 3_000, `deadline 500 ms harus abort jauh sebelum 5 dtk (aktual ${elapsed} ms)`)
    assert.equal(stub.requests, 1, 'tidak ada attempt fallback setelah deadline')
    assert.equal(svc.activeTurnCount, 0, 'slot semaphore bebas saat deadline')
    // Service tetap bisa dipakai setelah abort (slot sudah bebas).
    stub.setDelay(0)
    const retry = await svc.runMemberAgent(makeTurnInput('m-test-2'))
    assert.match(retry.text, /jawaban stub/)
    assert.equal(stub.requests, 2)
    assert.equal(svc.activeTurnCount, 0)
  } finally {
    await stub.close()
  }
})

test('A-H4 §8.1: error deadline diklasifikasi timeout (pesan pemanggil)', async () => {
  const stub = await startStubModel({ delayMs: 5_000 })
  try {
    const svc = new AllysseaAgentService({
      apiKey: 'test-key', baseUrl: stub.baseUrl, modelId: 'stub-model',
      turnDeadlineMs: 300, logger: silentLogger,
    })
    let caught
    try {
      await svc.runMemberAgent(makeTurnInput())
    } catch (err) {
      caught = err
    }
    assert.ok(caught, 'turn harus gagal')
    assert.equal(classifyAiError(caught).kind, 'timeout')
    assert.equal(safeFailureMessage(caught), 'Koneksi AI lagi lambat atau terputus nih, coba tanya lagi sebentar ya~ 🙏')
  } finally {
    await stub.close()
  }
})

test('A-H4 §8.1/G2: semaphore penuh menolak jujur, slot bebas setelah turn selesai', async () => {
  const stub = await startStubModel({ delayMs: 800 })
  try {
    const svc = new AllysseaAgentService({
      apiKey: 'test-key', baseUrl: stub.baseUrl, modelId: 'stub-model',
      turnDeadlineMs: 10_000, maxConcurrentTurns: 1, logger: silentLogger,
    })
    const turn1 = svc.runMemberAgent(makeTurnInput('m-test-1'))
    await sleep(100) // turn 1 memegang satu-satunya slot
    assert.equal(svc.activeTurnCount, 1)
    await assert.rejects(svc.runMemberAgent(makeTurnInput('m-test-2')), TurnConcurrencyError)
    assert.equal(stub.requests, 1, 'turn yang ditolak semaphore tidak memanggil model')
    const done = await turn1
    assert.match(done.text, /jawaban stub/)
    assert.equal(svc.activeTurnCount, 0)
    // Slot bebas: turn berikutnya jalan.
    stub.setDelay(0)
    const turn3 = await svc.runMemberAgent(makeTurnInput('m-test-3'))
    assert.match(turn3.text, /jawaban stub/)
    assert.equal(stub.requests, 2)
    assert.equal(svc.activeTurnCount, 0)
  } finally {
    await stub.close()
  }
})
