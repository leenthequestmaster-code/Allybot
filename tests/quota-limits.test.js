import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pino from 'pino'
import { QuotaService } from '../dist/services/quota-service.js'
import { checkQuota, consumeQuota } from '../dist/services/music-limiter.js'

const logger = pino({ level: 'silent' })

// Deliberately stale-looking config values: the enforced quotas must win
// over data/config.json overrides (see music-limiter quotaFor).
function musicConfig() {
  return {
    deezer_arl: 'test',
    default_quota: 3,
    premium_quota: 7,
    cooldown_group_ms: 15000,
    cooldown_dm_ms: 5000,
    max_concurrent: 3,
    cache_ttl_meta_ms: 86400000,
    cache_ttl_neg_ms: 600000,
    cache_ttl_audio_ms: 172800000,
    cache_max_bytes: 5368709120,
    owners: [],
    premium_users: [],
    premium_groups: [],
    timezone_offset: 7,
  }
}

test('quota-service defaults: matriks baru downloader 10 / music 5, donatur+owner unlimited; shadow ceiling lama music 10', () => {
  const root = mkdtempSync(join(tmpdir(), 'allybot-quota-limits-test-'))
  const dbPath = join(root, 'quota-limits.sqlite')
  const ownerJid = '6281000000001@s.whatsapp.net'
  const donatorJid = '6281000000002@s.whatsapp.net'
  const freeJid = '6281000000003@s.whatsapp.net'
  try {
    const quota = new QuotaService(dbPath, logger, { botOwnerJid: ownerJid })
    quota.initialize()
    quota.setDonator(donatorJid, true, 'Test Donator')

    assert.equal(quota.getLimit('free', 'downloader'), 10)
    assert.equal(quota.getLimit('free', 'music'), 5)
    for (const key of ['downloader', 'music']) {
      assert.equal(quota.getLimit('donator', key), Infinity)
      assert.equal(quota.getLimit('owner', key), Infinity)
    }
    // Mode default shadow: yang menolak ceiling lama (music 10),
    // matriks baru 5 hanya dicatat + would-reject.
    assert.equal(quota.mode, 'shadow')
    assert.equal(quota.getEffectiveLimit('free', 'music'), 10)
    assert.equal(quota.getEffectiveLimit('free', 'downloader'), 10)

    // Free: 10 reservations succeed, the 11th is rejected with limit 10.
    for (let i = 0; i < 10; i++) {
      const res = quota.reserveQuota(freeJid, 'downloader')
      assert.equal(res.ok, true)
      assert.equal(res.limit, 10)
    }
    const exhausted = quota.reserveQuota(freeJid, 'downloader')
    assert.equal(exhausted.ok, false)
    assert.equal(exhausted.limit, 10)
    assert.equal(exhausted.remaining, 0)

    // Donator: unlimited - 60 consecutive reservations all succeed.
    for (let i = 0; i < 60; i++) {
      const res = quota.reserveQuota(donatorJid, 'downloader')
      assert.equal(res.ok, true)
      assert.equal(res.limit, Infinity)
    }
    const donatorCheck = quota.checkQuota(donatorJid, 'downloader')
    assert.equal(donatorCheck.limit, Infinity)
    assert.equal(donatorCheck.remaining, Infinity)

    // Owner: unlimited sentinel as before.
    const ownerRes = quota.reserveQuota(ownerJid, 'downloader')
    assert.equal(ownerRes.ok, true)
    assert.equal(ownerRes.remaining, 999999)

    quota.shutdown()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('music-limiter: free 10/day, premium and owner unlimited even when config says otherwise', () => {
  const config = musicConfig()
  const freeJid = '6281000000011@s.whatsapp.net'
  const premiumJid = '6281000000012@s.whatsapp.net'
  const ownerJid = '6281000000013@s.whatsapp.net'

  // Free tier reports quota 10 despite config default_quota 3.
  const freeStart = checkQuota(freeJid, 'free', config)
  assert.equal(freeStart.quota, 10)
  assert.equal(freeStart.ok, true)
  for (let i = 0; i < 10; i++) consumeQuota(freeJid, config)
  const freeDone = checkQuota(freeJid, 'free', config)
  assert.equal(freeDone.used, 10)
  assert.equal(freeDone.quota, 10)
  assert.equal(freeDone.ok, false)
  assert.equal(freeDone.remaining, 0)

  // Premium reports unlimited (999999 sentinel) despite config premium_quota 7.
  const premiumStart = checkQuota(premiumJid, 'premium', config)
  assert.equal(premiumStart.quota, 999999)
  assert.equal(premiumStart.ok, true)
  for (let i = 0; i < 25; i++) consumeQuota(premiumJid, config)
  const premiumAfter = checkQuota(premiumJid, 'premium', config)
  assert.equal(premiumAfter.used, 25)
  assert.equal(premiumAfter.ok, true)
  assert.equal(premiumAfter.remaining, 999999)

  // Owner stays unlimited.
  const owner = checkQuota(ownerJid, 'owner', config)
  assert.equal(owner.quota, 999999)
  assert.equal(owner.ok, true)
})
