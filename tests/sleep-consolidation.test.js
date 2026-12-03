import assert from 'node:assert/strict'
import test from 'node:test'
import { SleepConsolidationService } from '../dist/services/sleep-consolidation-service.js'

function makeRows(groupJid, pushName, count, startMs) {
  return Array.from({ length: count }, (_, i) => ({
    groupJid,
    messageId: `msg-${pushName}-${i}`,
    senderJid: '6281234567890@s.whatsapp.net',
    pushName,
    text: `pesan ${i} dari ${pushName}`,
    timestampMs: startMs + i * 60_000,
  }))
}

function makeFakeLtm(groups) {
  const watermarks = new Map()
  const ltm = {
    isEnabled: true,
    watermarkCalls: [],
    listArchiveGroups: async () => groups.map((g) => g.jid),
    getConsolidationWatermark: async (scopeKey) => watermarks.get(scopeKey) ?? 0,
    getArchiveMessagesSince: async (groupJid) => {
      const g = groups.find((x) => x.jid === groupJid)
      return g ? g.rows : []
    },
    setConsolidationWatermark: async (scopeKey, _type, ms) => {
      watermarks.set(scopeKey, ms)
      ltm.watermarkCalls.push(scopeKey)
    },
    saveEpisodicMemory: async () => 'ep-1',
    setUserSlot: async () => true,
    saveFaqCandidate: async () => true,
  }
  return ltm
}

function makeRegistry(ltm) {
  return {
    has: (n) => n === 'allybot-memory',
    get: (n) => {
      if (n === 'allybot-memory') return ltm
      throw new Error('no service')
    },
  }
}

function captureLogger() {
  const logs = []
  return {
    logs,
    logger: {
      info: (o, m) => logs.push({ level: 'info', ...(typeof o === 'object' ? o : {}), msg: typeof m === 'string' ? m : String(o) }),
      warn: (o, m) => logs.push({ level: 'warn', ...(typeof o === 'object' ? o : {}), msg: typeof m === 'string' ? m : String(o) }),
      debug: () => {},
      error: () => {},
    },
  }
}

test('M1: satu grup gagal tidak menggugurkan grup lain; ringkasan pass di-log info', async () => {
  const { logs, logger } = captureLogger()
  const startMs = Date.now() - 60 * 60 * 1000
  const groups = [
    { jid: '111111111111111111@g.us', rows: makeRows('111111111111111111@g.us', 'GrupSatu', 20, startMs) },
    { jid: '222222222222222222@g.us', rows: makeRows('222222222222222222@g.us', 'GrupDua', 20, startMs) },
  ]
  const ltm = makeFakeLtm(groups)
  const evaluator = async ({ transcriptBlock }) => {
    if (transcriptBlock.includes('GrupSatu')) throw new Error('boom-model')
    return { shouldStore: true, summary: 'Ringkasan grup dua.', importance: 0.8, userFacts: [] }
  }
  const svc = new SleepConsolidationService({ evaluator, logger, pollIntervalMs: 0, minGroupMessages: 15 })
  const res = await svc.consolidateNow(makeRegistry(ltm))
  assert.equal(res.groupsProcessed, 1)
  assert.equal(res.groupsFailed, 1)
  assert.equal(res.groupsSkipped, 0)
  assert.equal(res.memoriesSaved, 1)
  const summary = logs.find((l) => l.msg === 'sleep consolidation pass finished')
  assert.ok(summary, 'ringkasan pass harus di-log di level info')
  assert.equal(summary.groupsProcessed, 1)
  assert.equal(summary.groupsFailed, 1)
  const groupWarn = logs.find(
    (l) => l.level === 'warn' && l.msg === 'sleep consolidation group failed; continuing with next group',
  )
  assert.ok(groupWarn, 'kegagalan per grup harus di-log warn')
})

test('M1: malam sepi (semua grup < 15 pesan baru) dicatat skipped, bukan stall', async () => {
  const { logs, logger } = captureLogger()
  const startMs = Date.now() - 60 * 60 * 1000
  const groups = [
    { jid: '111111111111111111@g.us', rows: makeRows('111111111111111111@g.us', 'GrupSatu', 8, startMs) },
    { jid: '222222222222222222@g.us', rows: makeRows('222222222222222222@g.us', 'GrupDua', 8, startMs) },
  ]
  const ltm = makeFakeLtm(groups)
  const evaluator = async () => ({ shouldStore: false, summary: '', importance: 0.1, userFacts: [] })
  const svc = new SleepConsolidationService({ evaluator, logger, pollIntervalMs: 0, minGroupMessages: 15 })
  const res = await svc.consolidateNow(makeRegistry(ltm))
  assert.equal(res.groupsProcessed, 0)
  assert.equal(res.groupsFailed, 0)
  assert.equal(res.groupsSkipped, 2)
  const summary = logs.find((l) => l.msg === 'sleep consolidation pass finished')
  assert.ok(summary, 'ringkasan pass harus tetap di-log walau tidak ada grup diproses')
  assert.equal(summary.maxPendingNew, 8)
  const noProgress = logs.filter((l) => l.msg === 'sleep consolidation made no progress despite pending group work')
  assert.equal(noProgress.length, 0, 'malam sepi tidak boleh memicu warn no-progress')
})

test('M1: kerjaan tertunda tapi tidak ada grup berhasil -> warn no-progress', async () => {
  const { logs, logger } = captureLogger()
  const startMs = Date.now() - 60 * 60 * 1000
  const groups = [
    { jid: '111111111111111111@g.us', rows: makeRows('111111111111111111@g.us', 'GrupSatu', 20, startMs) },
    { jid: '222222222222222222@g.us', rows: makeRows('222222222222222222@g.us', 'GrupDua', 20, startMs) },
  ]
  const ltm = makeFakeLtm(groups)
  const evaluator = async () => {
    throw new Error('boom-model')
  }
  const svc = new SleepConsolidationService({ evaluator, logger, pollIntervalMs: 0, minGroupMessages: 15 })
  const res = await svc.consolidateNow(makeRegistry(ltm))
  assert.equal(res.groupsProcessed, 0)
  assert.equal(res.groupsFailed, 2)
  const warn = logs.find((l) => l.msg === 'sleep consolidation made no progress despite pending group work')
  assert.ok(warn, 'warn no-progress harus muncul bila ada kerjaan tertunda tapi 0 grup berhasil')
  assert.equal(warn.pendingGroups, 2)
})
