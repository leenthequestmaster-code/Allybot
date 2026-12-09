import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { loadConfig } from '../dist/config.js'
import { SqliteStorage } from '../dist/storage.js'

const logger = pino({ level: 'silent' })

function configFor(databasePath, overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_PATH: databasePath,
    AUTH_ACCOUNT_ID: 'storage-test',
    SUGGEST_SECRET: 'test-suggestion-secret-key',
    MENFESS_SECRET: 'test-menfess-secret-key',
    LOCAL_MESSAGE_CACHE_TTL_MS: '60000',
    LOCAL_MESSAGE_CACHE_MAX_ROWS: '2',
    LOCAL_MESSAGE_CACHE_MAX_BYTES: '4096',
    WHATSAPP_ENABLED: 'false',
    QR_ENABLED: 'false',
    PAIRING_ENABLED: 'false',
    ENABLE_HISTORY_SYNC: 'false',
    ...overrides,
  })
}

function createStorage(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'allybot-storage-test-'))
  const databasePath = join(directory, 'storage.sqlite')
  const config = configFor(databasePath, overrides)
  return { storage: new SqliteStorage(config, logger), directory }
}

function message(id, text, fromMe = false) {
  return {
    key: { remoteJid: 'synthetic@s.whatsapp.net', id, fromMe },
    message: { conversation: text },
    messageTimestamp: 1,
  }
}

test('local message cache enforces row and byte bounds without affecting auth state', async () => {
  const { storage, directory } = createStorage()
  try {
    storage.loadCreds()
    storage.saveMessages([
      message('one', 'one'),
      message('two', 'two'),
      message('three', 'three'),
    ])
    const stats = storage.getMessageCacheStats()
    assert.equal(stats.rows, 2)
    assert.equal(await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'one' }), undefined)
    assert.ok(await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'three' }))

    storage.saveMessages([message('oversized', 'x'.repeat(8_000))])
    assert.equal(await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'oversized' }), undefined)
    assert.ok(storage.getMessageCacheStats().bytes <= 4096)
    assert.equal(storage.verifyIntegrity().valid, true)
  } finally {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('local message cache removes expired rows on prune and stale read', async () => {
  const { storage, directory } = createStorage({ LOCAL_MESSAGE_CACHE_TTL_MS: '60000' })
  try {
    storage.saveMessages([message('expired', 'expired')])
    const prune = storage.pruneMessageCache(Date.now() + 60_001)
    assert.equal(prune.expiredRows, 1)
    assert.equal(await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'expired' }), undefined)
  } finally {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('local message cache keeps incoming and outgoing messages with the same id apart', async () => {
  const { storage, directory } = createStorage()
  try {
    storage.saveMessages([message('same', 'incoming'), message('same', 'outgoing', true)])
    assert.equal(storage.getMessageCacheStats().rows, 2)
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same', fromMe: false }))?.conversation,
      'incoming',
    )
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same', fromMe: true }))?.conversation,
      'outgoing',
    )
    // A key without fromMe reads the incoming row, as before the upgrade.
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same' }))?.conversation,
      'incoming',
    )
    assert.equal(
      storage.deleteStoredMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same', fromMe: true }),
      true,
    )
    assert.equal(storage.getMessageCacheStats().rows, 1)
    assert.ok(await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same', fromMe: false }))
    assert.equal(
      await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'same', fromMe: true }),
      undefined,
    )
  } finally {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('auth key store lists ids per type, including the Baileys 7.2.0 message-secret type', async () => {
  const { storage, directory } = createStorage()
  try {
    const keys = storage.createKeyStore()
    keys.set({
      session: { 'alice@s.whatsapp.net': { registrationId: 1 } },
      'message-secret': { 'msg-1': { secret: new Uint8Array(32).fill(7), timestampS: 123 } },
    })
    const sessionIds = []
    for await (const id of keys.listIds('session')) sessionIds.push(id)
    assert.deepEqual(sessionIds, ['alice@s.whatsapp.net'])
    const secretIds = []
    for await (const id of keys.listIds('message-secret')) secretIds.push(id)
    assert.deepEqual(secretIds, ['msg-1'])
    const stored = await keys.get('message-secret', ['msg-1'])
    assert.equal(stored['msg-1'].timestampS, 123)
    assert.equal(stored['msg-1'].secret.length, 32)
    keys.set({ session: { 'alice@s.whatsapp.net': null } })
    const afterDelete = []
    for await (const id of keys.listIds('session')) afterDelete.push(id)
    assert.deepEqual(afterDelete, [])
  } finally {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('legacy message cache without from_me migrates in place and stays readable', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'allybot-storage-legacy-test-'))
  const databasePath = join(directory, 'storage.sqlite')
  const legacy = new Database(databasePath)
  legacy.exec(`
    CREATE TABLE messages (
      account_id TEXT NOT NULL,
      remote_jid TEXT NOT NULL,
      message_id TEXT NOT NULL,
      value TEXT NOT NULL,
      timestamp INTEGER,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (account_id, remote_jid, message_id)
    );
  `)
  legacy
    .prepare(
      'INSERT INTO messages (account_id, remote_jid, message_id, value, timestamp, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      'storage-test',
      'synthetic@s.whatsapp.net',
      'legacy-one',
      JSON.stringify({ conversation: 'legacy' }),
      1,
      new Date().toISOString(),
    )
  legacy.close()
  const storage = new SqliteStorage(configFor(databasePath), logger)
  try {
    // The old row survives the rebuild and reads back as incoming.
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'legacy-one' }))?.conversation,
      'legacy',
    )
    // New saves in both directions coexist with the migrated row.
    storage.saveMessages([message('legacy-one', 'outgoing', true)])
    assert.equal(storage.getMessageCacheStats().rows, 2)
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'legacy-one', fromMe: true }))
        ?.conversation,
      'outgoing',
    )
    assert.equal(
      (await storage.getMessage({ remoteJid: 'synthetic@s.whatsapp.net', id: 'legacy-one', fromMe: false }))
        ?.conversation,
      'legacy',
    )
    assert.equal(storage.verifyIntegrity().valid, true)
  } finally {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
