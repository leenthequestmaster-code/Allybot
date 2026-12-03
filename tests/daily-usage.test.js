// Unit test akuntansi biaya harian (P1) + helper cek admin grup (G1).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AllysseaAgentService,
  isSenderGroupAdmin,
  wibDateString,
  DEFAULT_DAILY_USAGE_LIMIT_TOKENS,
} from '../dist/services/allyssea-agent-service.js'

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} }

test('daily usage: default limit is 8M tokens', () => {
  assert.equal(DEFAULT_DAILY_USAGE_LIMIT_TOKENS, 8_000_000)
  const svc = new AllysseaAgentService({ apiKey: 'test-key', logger: silentLogger })
  assert.equal(svc.getDailyUsage('2026-12-04').limitTokens, 8_000_000)
})

test('daily usage: in-memory accumulation without db path', () => {
  const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000_000, logger: silentLogger })
  const d = wibDateString()
  const s1 = svc.recordDailyUsage(100, 20, d)
  assert.equal(s1.inputTokens, 100)
  assert.equal(s1.outputTokens, 20)
  assert.equal(s1.turns, 1)
  assert.equal(s1.totalTokens, 120)
  assert.equal(s1.limitTokens, 1_000_000)
  const s2 = svc.recordDailyUsage(50, 10, d)
  assert.equal(s2.turns, 2)
  assert.equal(s2.totalTokens, 180)
  assert.equal(svc.getDailyUsage(d).totalTokens, 180)
  // another day is separate
  assert.equal(svc.getDailyUsage('2026-01-01').totalTokens, 0)
  assert.equal(svc.getRecentDailyUsage(7).length, 1)
})

test('daily usage: sqlite persistence across instances', () => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-usage-'))
  try {
    const dbPath = join(dir, 'allybot.sqlite')
    const a = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000_000, dailyUsageDbPath: dbPath, logger: silentLogger })
    const d = '2026-12-04'
    a.recordDailyUsage(1000, 100, d)
    a.recordDailyUsage(500, 50, d)
    a.shutdown()
    const b = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1_000_000, dailyUsageDbPath: dbPath, logger: silentLogger })
    const got = b.getDailyUsage(d)
    assert.equal(got.totalTokens, 1650)
    assert.equal(got.turns, 2)
    assert.equal(b.getRecentDailyUsage(7).length, 1)
    assert.equal(b.getRecentDailyUsage(7)[0].date, d)
    b.shutdown()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('daily usage: warn once at 80% and once at 100%', () => {
  const warns = []
  const logger = { info() {}, warn(_obj, msg) { warns.push(msg) }, error() {}, debug() {} }
  const svc = new AllysseaAgentService({ apiKey: 'test-key', dailyUsageLimitTokens: 1000, logger })
  const d = wibDateString()
  svc.recordDailyUsage(700, 0, d) // 70% — no warn
  assert.equal(warns.length, 0)
  svc.recordDailyUsage(100, 0, d) // 80% — warn once
  assert.equal(warns.length, 1)
  assert.match(warns[0], /80%/)
  svc.recordDailyUsage(100, 0, d) // 90% — no new warn
  assert.equal(warns.length, 1)
  svc.recordDailyUsage(100, 0, d) // 100% — warn
  assert.equal(warns.length, 2)
  assert.match(warns[1], /100%/)
  svc.recordDailyUsage(10, 0, d) // 101% — no new warn
  assert.equal(warns.length, 2)
})

test('isSenderGroupAdmin: admin/superadmin allowed, member denied', () => {
  const participants = [
    { jid: '628111000999@s.whatsapp.net', role: 'admin' },
    { jid: '6283197859955@s.whatsapp.net', role: 'superadmin' },
    { jid: '628111000333@s.whatsapp.net', role: 'member' },
  ]
  assert.equal(isSenderGroupAdmin(participants, ['628111000999@s.whatsapp.net']), true)
  assert.equal(isSenderGroupAdmin(participants, ['6283197859955@s.whatsapp.net']), true)
  assert.equal(isSenderGroupAdmin(participants, ['628111000333@s.whatsapp.net']), false)
  assert.equal(isSenderGroupAdmin(participants, ['628999999999@s.whatsapp.net']), false)
  // alias with :device suffix still matches
  assert.equal(isSenderGroupAdmin(participants, ['628111000999:14@s.whatsapp.net']), true)
  assert.equal(isSenderGroupAdmin([], ['628111000999@s.whatsapp.net']), false)
})
