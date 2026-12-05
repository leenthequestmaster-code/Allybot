import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { GatekeeperService } from '../dist/services/gatekeeper-service.js'
import { loadConfig, parseAdditionalOwnerJids } from '../dist/config.js'

// R-J2-01: owner identities come only from config/env (BOT_OWNER_JID plus the
// BOT_ADDITIONAL_OWNER_JIDS allowlist). No identity may be hard-coded in code:
// the identities below are synthetic test fixtures, never production values.
const logger = pino({ level: 'silent' })
const ownerJid = '628120000001@s.whatsapp.net'
const extraOwnerPhone = '628120000002@s.whatsapp.net'
const extraOwnerLid = '100000000000003@lid'
const strangerJid = '628120000009@s.whatsapp.net'

function tempGatekeeper(owner, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'gk-owner-test-'))
  const dbPath = join(dir, 'test.sqlite')
  const gk = new GatekeeperService(dbPath, logger, owner, {
    additionalOwnerJids: extra,
  })
  gk.initialize({ logger })
  return { dir, gk }
}

test('R-J2-01: primary owner from config is owner (digits, JID, device suffix)', async () => {
  const { dir, gk } = tempGatekeeper(ownerJid)
  try {
    assert.equal(gk.isOwner('628120000001@s.whatsapp.net'), true)
    assert.equal(gk.isOwner('628120000001'), true)
    assert.equal(gk.isOwner('628120000001:42@s.whatsapp.net'), true)
  } finally {
    gk.shutdown({ logger })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('R-J2-01: additional owners from the allowlist are owners', async () => {
  const { dir, gk } = tempGatekeeper(ownerJid, [extraOwnerPhone, extraOwnerLid])
  try {
    assert.equal(gk.isOwner(extraOwnerPhone), true)
    assert.equal(gk.isOwner('628120000002'), true)
    assert.equal(gk.isOwner(extraOwnerLid), true)
    assert.equal(gk.isOwner('100000000000003'), true)
  } finally {
    gk.shutdown({ logger })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('R-J2-01: additional owner is reachable through the LID<->phone identity map', async () => {
  const { dir, gk } = tempGatekeeper(ownerJid, ['628120000002@s.whatsapp.net'])
  try {
    gk.recordIdentity('100000000000004@lid', '628120000002@s.whatsapp.net')
    assert.equal(gk.isOwner('100000000000004@lid'), true)
  } finally {
    gk.shutdown({ logger })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('R-J2-01: identities NOT in config are not owners, with or without an allowlist', async () => {
  for (const extra of [undefined, [extraOwnerPhone, extraOwnerLid]]) {
    const { dir, gk } = tempGatekeeper(ownerJid, extra)
    try {
      assert.equal(gk.isOwner(strangerJid), false)
      assert.equal(gk.isOwner('628120000009'), false)
      assert.equal(gk.isOwner(undefined), false)
      assert.equal(gk.isOwner(''), false)
    } finally {
      gk.shutdown({ logger })
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('R-J2-01: parseAdditionalOwnerJids parses the env allowlist', () => {
  assert.deepEqual(parseAdditionalOwnerJids(undefined), [])
  assert.deepEqual(parseAdditionalOwnerJids(''), [])
  assert.deepEqual(
    parseAdditionalOwnerJids('628120000002@s.whatsapp.net, 100000000000003@lid,628120000004'),
    ['628120000002', '100000000000003', '628120000004'],
  )
})

test('R-J2-01: loadConfig accepts a valid allowlist and rejects a malformed one', () => {
  const ok = loadConfig({ BOT_ADDITIONAL_OWNER_JIDS: '628120000002@s.whatsapp.net,100000000000003@lid', SUGGEST_SECRET: 'test-suggestion-secret-key', MENFESS_SECRET: 'test-menfess-secret-key' })
  assert.equal(ok.BOT_ADDITIONAL_OWNER_JIDS, '628120000002@s.whatsapp.net,100000000000003@lid')
  assert.throws(
    () => loadConfig({ BOT_ADDITIONAL_OWNER_JIDS: 'not-an-identity', SUGGEST_SECRET: 'test-suggestion-secret-key', MENFESS_SECRET: 'test-menfess-secret-key' }),
    /BOT_ADDITIONAL_OWNER_JIDS/,
  )
})
