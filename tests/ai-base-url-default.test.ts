/**
 * Default AI_BASE_URL: gateway (port 20131), bukan 9router (20128).
 * Audit 2026-12-09 §4.3 — bila AI_BASE_URL tidak di-set, ketiga service
 * ini fallback ke 9router; default harus gateway.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'vitest'
import { AllysseaAgentService } from '../src/services/allyssea-agent-service.js'
import { LivingModeratorService } from '../src/services/living-moderator-service.js'
import { SleepConsolidationService } from '../src/services/sleep-consolidation-service.js'

const GATEWAY_URL = 'http://127.0.0.1:20131/v1'

function readBaseUrl(service: unknown): string {
  return (service as { baseUrl: string }).baseUrl
}

describe('default AI_BASE_URL mengarah ke gateway', () => {
  let saved: string | undefined
  let hadEnv: boolean

  beforeEach(() => {
    hadEnv = Object.prototype.hasOwnProperty.call(process.env, 'AI_BASE_URL')
    saved = process.env.AI_BASE_URL
    delete process.env.AI_BASE_URL
  })

  afterEach(() => {
    if (hadEnv) process.env.AI_BASE_URL = saved
    else delete process.env.AI_BASE_URL
  })

  test('ketiga service default ke gateway bila AI_BASE_URL tidak di-set', () => {
    assert.equal(readBaseUrl(new AllysseaAgentService({})), GATEWAY_URL)
    assert.equal(
      readBaseUrl(new LivingModeratorService({ databasePath: ':memory:' })),
      GATEWAY_URL,
    )
    assert.equal(readBaseUrl(new SleepConsolidationService({})), GATEWAY_URL)
  })

  test('options.baseUrl eksplisit tetap menang atas default', () => {
    const custom = 'http://127.0.0.1:9999/v1'
    assert.equal(readBaseUrl(new AllysseaAgentService({ baseUrl: custom })), custom)
    assert.equal(
      readBaseUrl(new LivingModeratorService({ databasePath: ':memory:', baseUrl: custom })),
      custom,
    )
    assert.equal(readBaseUrl(new SleepConsolidationService({ baseUrl: custom })), custom)
  })

  test('AI_BASE_URL dari env tetap menang atas default', () => {
    const envUrl = 'http://127.0.0.1:20128/v1'
    process.env.AI_BASE_URL = envUrl
    assert.equal(readBaseUrl(new AllysseaAgentService({})), envUrl)
    assert.equal(
      readBaseUrl(new LivingModeratorService({ databasePath: ':memory:' })),
      envUrl,
    )
    assert.equal(readBaseUrl(new SleepConsolidationService({})), envUrl)
  })
})
