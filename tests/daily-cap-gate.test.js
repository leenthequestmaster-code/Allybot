// A-H2 (Fase 3 Wave 1): gate penolakan turn baru saat limit token harian
// tercapai — kriteria penerimaan rencana §9.3.
//
// - Gate di awal runMemberAgent; 99% jalan, 100% ditolak, 100%+1 ditolak.
// - Turn in-flight selesai normal walau usage melewati 100% di tengah jalan.
// - Pesan penolakan = draf §9.2 (tanpa angka internal); pesan dibuat lokal
//   oleh Allybot (bukan oleh model) sehingga tidak pernah melewati
//   Refusal Shield / combo LLM — dibuktikan di sini lewat
//   safeFailureMessage + sanitizeAiOutput.
// - 0 antrean + 0 fallback model murah: turn yang ditolak tidak memanggil
//   model sama sekali (stub menghitung request).
// - Gate terbuka kembali setelah reset harian (mock Date.now).
// - G1: jalur non-agent (ai-handler, sleep-consolidation) ikut gate +
//   ikut dicatat dalam akuntansi yang sama.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  AllysseaAgentService,
  DAILY_USAGE_IN_FLIGHT_RESERVE_TOKENS_PER_TURN,
  projectDailyUsage,
  wibDateString,
} from '../dist/services/allyssea-agent-service.js'
import { createAiHandler } from '../dist/ai-handler.js'
import { DailyUsageLimitError, DAILY_USAGE_LIMIT_MESSAGE } from '../dist/services/rate-limit-gate.js'
import { safeFailureMessage } from '../dist/framework/plugins/ai.js'
import { sanitizeAiOutput } from '../dist/services/output-sanitizer.js'
import { SleepConsolidationService } from '../dist/services/sleep-consolidation-service.js'

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Stub model OpenAI-compatible (SSE) untuk runMemberAgent — menggantikan
// xrouter tanpa jaringan. Menghitung tiap request chat completions.
function startStubModel({ delayMs = 0, text = 'Halo, ini jawaban stub.' } = {}) {
  let requests = 0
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
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
        res.write(`data: ${chunk1}\n\n`)
        res.write(`data: ${chunk2}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
      if (delayMs > 0) setTimeout(send, delayMs)
      else send()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        get requests() { return requests },
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

function makeAgentService(stub, limitTokens = 100_000) {
  return new AllysseaAgentService({
    apiKey: 'test-key',
    baseUrl: stub.baseUrl,
    modelId: 'stub-model',
    dailyUsageLimitTokens: limitTokens,
    logger: silentLogger,
  })
}

function makeTurnInput() {
  return {
    message: {
      id: 'm-test-1',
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

test('A-H2 §9.3.1: proyeksi gate — 99% lolos, 100% ditolak, 100%+1 ditolak', () => {
  const summaryAt = (totalTokens, limitTokens = 100_000) => ({
    date: '2026-12-05', inputTokens: totalTokens, outputTokens: 0, turns: 1,
    totalTokens, limitTokens, usagePct: Math.round((totalTokens / limitTokens) * 100),
  })
  assert.equal(projectDailyUsage(summaryAt(99_000), 0).capped, false)
  assert.equal(projectDailyUsage(summaryAt(100_000), 0).capped, true)
  assert.equal(projectDailyUsage(summaryAt(100_001), 0).capped, true)
  // Cadangan per turn in-flight terukur: 40.000 token.
  assert.equal(DAILY_USAGE_IN_FLIGHT_RESERVE_TOKENS_PER_TURN, 40_000)
  // Proyeksi in-flight: 99.000 + 1 turn (40.000) = 139.000 >= 105.000
  // (limit + toleransi 5%) -> turn baru ditolak walau tercatat masih 99%.
  assert.equal(projectDailyUsage(summaryAt(99_000), 1).capped, true)
  // Tanpa turn in-flight, 99% tetap lolos.
  assert.equal(projectDailyUsage(summaryAt(99_000), 0).capped, false)
  // limit <= 0 = tidak ada gate (fail-open).
  assert.equal(projectDailyUsage(summaryAt(99_000, 0), 0).capped, false)
})

test('A-H2 §9.3.1: assertDailyUsageAvailable memakai angka yang sama dengan recordDailyUsage', () => {
  const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000, logger: silentLogger })
  svc.recordDailyUsage(990, 0)
  assert.equal(svc.isDailyUsageLimitReached(), false)
  svc.assertDailyUsageAvailable()
  svc.recordDailyUsage(10, 0) // tepat 100% (token mentah, bukan usagePct)
  assert.equal(svc.isDailyUsageLimitReached(), true)
  assert.throws(() => svc.assertDailyUsageAvailable(), DailyUsageLimitError)
  svc.recordDailyUsage(1, 0) // 100% + 1 token
  assert.equal(svc.isDailyUsageLimitReached(), true)
  // getDailyUsageProjected membawa angka yang sama + hitungan in-flight.
  const projected = svc.getDailyUsageProjected()
  assert.equal(projected.totalTokens, 1_001)
  assert.equal(projected.inFlightTurns, 0)
})

test('A-H2/G1: recordExternalUsage mencatat jalur non-agent tanpa menghitung turn', () => {
  const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000, logger: silentLogger })
  svc.recordExternalUsage(400, 60)
  const usage = svc.getDailyUsage()
  assert.equal(usage.totalTokens, 460)
  assert.equal(usage.turns, 0)
  svc.recordExternalUsage(540, 0)
  assert.equal(svc.isDailyUsageLimitReached(), true)
})

test('A-H2 §9.3.1/4: turn jalan di 99%, ditolak di 100% tanpa memanggil model', async () => {
  const stub = await startStubModel()
  try {
    const svc = makeAgentService(stub)
    svc.recordDailyUsage(99_000, 0)
    const ok = await svc.runMemberAgent(makeTurnInput())
    assert.match(ok.text, /jawaban stub/)
    assert.equal(stub.requests, 1)

    svc.recordDailyUsage(1_000, 0) // 99.000 + 132 (turn tadi) + 1.000 > 100.000
    assert.ok(svc.getDailyUsage().totalTokens >= 100_000)
    await assert.rejects(svc.runMemberAgent(makeTurnInput()), DailyUsageLimitError)
    assert.equal(stub.requests, 1, 'turn yang ditolak tidak boleh memanggil model (0 fallback/antrean)')
  } finally {
    await stub.close()
  }
})

test('A-H2 §9.3.2: turn in-flight selesai normal walau usage melewati 100% di tengah jalan', async () => {
  const stub = await startStubModel({ delayMs: 500 })
  try {
    const svc = makeAgentService(stub)
    svc.recordDailyUsage(99_000, 0)
    const turn1 = svc.runMemberAgent(makeTurnInput())
    await sleep(100) // turn 1 sedang berjalan (stub tertunda 500 ms)
    svc.recordDailyUsage(5_000, 0) // simulasi turn lain: usage kini > 100%
    assert.ok(svc.getDailyUsage().totalTokens > 100_000)
    const done = await turn1
    assert.match(done.text, /jawaban stub/)
    assert.equal(stub.requests, 1)
    // Turn BERIKUTNYA ditolak.
    await assert.rejects(svc.runMemberAgent(makeTurnInput()), DailyUsageLimitError)
    assert.equal(stub.requests, 1)
  } finally {
    await stub.close()
  }
})

test('A-H2 §9.3.5: gate terbuka kembali setelah reset harian (mock waktu)', () => {
  const realNow = Date.now
  try {
    const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000, logger: silentLogger })
    svc.recordDailyUsage(1_000, 0) // 100% hari ini
    assert.equal(svc.isDailyUsageLimitReached(), true)
    Date.now = () => realNow() + 26 * 60 * 60 * 1000 // besok (tanggal WIB baru)
    assert.notEqual(wibDateString(), wibDateString(realNow()))
    assert.equal(svc.isDailyUsageLimitReached(), false)
    svc.assertDailyUsageAvailable()
  } finally {
    Date.now = realNow
  }
})

test('A-H2 §9.3.3: pesan penolakan = draf §9.2, tanpa angka internal, tidak disensor', () => {
  assert.equal(safeFailureMessage(new DailyUsageLimitError()), DAILY_USAGE_LIMIT_MESSAGE)
  assert.match(DAILY_USAGE_LIMIT_MESSAGE, /00:00 WIB/)
  assert.doesNotMatch(DAILY_USAGE_LIMIT_MESSAGE, /token|model|router|8\.?000|8 juta/i)
  // Bukti bypass Refusal Shield: pesan dibuat lokal (bukan oleh model) dan
  // lolos sanitasi output apa adanya — tidak ada pola internal yang
  // di-redact, tidak ada yang bisa disensor sebagai "refusal" model.
  const sanitized = sanitizeAiOutput(DAILY_USAGE_LIMIT_MESSAGE)
  assert.equal(sanitized.text, DAILY_USAGE_LIMIT_MESSAGE)
  assert.equal(sanitized.redactedCount, 0)
})

test('A-H2/G1: ai-handler menolak saat cap tercapai dan mencatat usage saat lolos', async () => {
  const transport = async () => ({ content: 'jawaban mock', usage: { inputTokens: 500, outputTokens: 50 } })
  const seen = []
  const okHandler = createAiHandler({
    transport,
    checkDailyUsageLimit: () => {},
    onUsage: (inputTokens, outputTokens) => seen.push([inputTokens, outputTokens]),
  })
  assert.equal(await okHandler('halo'), 'jawaban mock')
  assert.deepEqual(seen, [[500, 50]])

  let checks = 0
  const cappedHandler = createAiHandler({
    transport,
    checkDailyUsageLimit: () => { checks += 1; throw new DailyUsageLimitError() },
    onUsage: () => { throw new Error('usage tidak boleh dicatat saat cap') },
  })
  // Error cap dilempar apa adanya (tidak dikonversi ke AiHandlerError).
  await assert.rejects(cappedHandler('halo'), (err) => err instanceof DailyUsageLimitError)
  assert.equal(checks, 1)
  assert.equal(safeFailureMessage(new DailyUsageLimitError()), DAILY_USAGE_LIMIT_MESSAGE)
})

test('A-H2/G1: ai-handler mengecek ulang cap sebelum fallback', async () => {
  let calls = 0
  let checks = 0
  const transport = async () => {
    calls += 1
    if (calls === 1) throw new Error('provider down')
    return { content: 'jawaban fallback', usage: { inputTokens: 10, outputTokens: 5 } }
  }
  const handler = createAiHandler({
    transport,
    fallbackEnabled: true,
    checkDailyUsageLimit: () => { checks += 1 },
  })
  assert.equal(await handler('halo'), 'jawaban fallback')
  assert.equal(calls, 2)
  assert.equal(checks, 2, 'cek cap dilakukan sebelum primer DAN sebelum fallback')
})

test('A-H2/G1: sleep-consolidation dilewati diam-diam saat limit tercapai', async () => {
  const groupJid = '120363421406209536@g.us'
  const ltm = {
    isEnabled: true,
    listArchiveGroups: async () => [groupJid],
    getConsolidationWatermark: async () => 0,
    setConsolidationWatermark: async () => {},
    getArchiveMessagesSince: async () => [
      { groupJid, messageId: 'm1', senderJid: '628111000111@s.whatsapp.net', pushName: 'Raka', text: 'halo', timestampMs: 1000 },
    ],
    saveEpisodicMemory: async () => 'ep-1',
    setUserSlot: async () => true,
    saveFaqCandidate: async () => true,
  }
  const agent = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000, logger: silentLogger })
  agent.recordDailyUsage(1_000, 0) // 100% — cap tercapai
  let evaluated = 0
  const sleeper = new SleepConsolidationService({
    evaluator: async () => { evaluated += 1; return { shouldStore: false, summary: '', importance: 0.1, userFacts: [] } },
    logger: silentLogger,
    pollIntervalMs: 0,
    minGroupMessages: 1,
  })
  const registry = {
    has: (n) => n === 'allybot-memory' || n === 'allyssea-agent',
    get: (n) => {
      if (n === 'allybot-memory') return ltm
      if (n === 'allyssea-agent') return agent
      throw new Error('no service')
    },
  }
  const res = await sleeper.consolidateNow(registry)
  assert.equal(evaluated, 0, 'pass konsolidasi tidak boleh memanggil model saat cap')
  assert.deepEqual(res, {
    groupsProcessed: 0, groupsFailed: 0, groupsSkipped: 0, dmsProcessed: 0,
    dmsFailed: 0, memoriesSaved: 0, factsSaved: 0, faqCandidatesSaved: 0,
  })

  // Kontrol positif: tanpa cap, pass berjalan normal.
  const agent2 = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000, logger: silentLogger })
  let evaluated2 = 0
  const sleeper2 = new SleepConsolidationService({
    evaluator: async () => { evaluated2 += 1; return { shouldStore: false, summary: '', importance: 0.1, userFacts: [] } },
    logger: silentLogger,
    pollIntervalMs: 0,
    minGroupMessages: 1,
  })
  const registry2 = {
    has: (n) => n === 'allybot-memory' || n === 'allyssea-agent',
    get: (n) => {
      if (n === 'allybot-memory') return ltm
      if (n === 'allyssea-agent') return agent2
      throw new Error('no service')
    },
  }
  const res2 = await sleeper2.consolidateNow(registry2)
  assert.equal(evaluated2, 1)
  assert.equal(res2.groupsProcessed, 1)
})
