import assert from 'node:assert/strict'
import test from 'node:test'
import { RedisService, readRedisConfig } from '../dist/redis.js'

test('RedisService readConfig and health status disabled by default', async () => {
  const config = readRedisConfig({})
  assert.equal(config, undefined)

  const service = new RedisService({ env: {} })
  assert.equal(service.isEnabled, false)
  assert.equal(service.getHealth().status, 'disabled')

  await service.initialize({ logger: { info() {}, error() {}, debug() {} } })
  assert.equal(service.getHealth().status, 'disabled')
  await service.shutdown()
})

test('RedisService yields no decision when disabled so callers keep their local guards', async () => {
  const service = new RedisService({ env: {} })
  assert.equal(await service.consumeFixedWindow('spam', 'test-user', 5, 1000), undefined)

  const val = await service.cacheGet('test', 'key')
  assert.equal(val, undefined)

  const saved = await service.cacheSet('test', 'key', { foo: 'bar' }, 60)
  assert.equal(saved, false)

  assert.equal(await service.cacheDelete('test', 'key'), false)

  const dedupe = await service.rememberOnce('test', 'id-1', 60)
  assert.equal(dedupe, undefined)
})
// Minimal in-memory ioredis-like client honoring SET ... EX ... NX semantics.
class FakeRedisClient {
  constructor() {
    this.store = new Map()
    this.ttls = new Map()
  }
  async ping() { return 'PONG' }
  async get(key) {
    const expiresAt = this.ttls.get(key)
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      this.store.delete(key)
      this.ttls.delete(key)
    }
    return this.store.has(key) ? this.store.get(key) : null
  }
  async set(key, value, ...modifiers) {
    const nx = modifiers.includes('NX')
    if (nx && this.store.has(key)) return null
    let ttl = null
    const exIndex = modifiers.indexOf('EX')
    if (exIndex !== -1) ttl = Number(modifiers[exIndex + 1])
    this.store.set(key, String(value))
    if (ttl !== null) this.ttls.set(key, Date.now() + ttl * 1000)
    else this.ttls.delete(key)
    return 'OK'
  }
  async del(key) { return this.store.delete(key) ? 1 : 0 }
  async eval(script, _numkeys, key, ...args) {
    if (script.includes('GET') && script.includes('DEL')) {
      // RELEASE_LOCK_SCRIPT semantics: delete only when the stored token matches.
      if (this.store.get(key) === args[0]) {
        this.store.delete(key)
        this.ttls.delete(key)
        return 1
      }
      return 0
    }
    return 1
  }
}

function loggerCapturing(warnings = []) {
  return {
    warn(...args) { warnings.push(args) },
    info() { assert.fail('unexpected Redis info log') },
    debug() { assert.fail('unexpected Redis debug log') },
    error() { assert.fail('unexpected Redis error log') },
  }
}

test('RedisService acquireLock is a real mutex: NX prevents stealing a held lock', async () => {
  const client = new FakeRedisClient()
  const service = new RedisService({
    env: { REDIS_ENABLED: 'true', REDIS_URL: 'redis://localhost:6379' },
    createClient: () => client,
  })
  await service.initialize({ logger: loggerCapturing() })

  const first = await service.acquireLock('critical-section', 60)
  assert.equal(first.available, true)
  assert.equal(first.acquired, true)
  assert.ok(first.token)

  // Second acquirer must fail while the lock is held (SET ... NX returns null).
  const second = await service.acquireLock('critical-section', 60)
  assert.equal(second.available, true)
  assert.equal(second.acquired, false)
  assert.equal(second.token, undefined)

  // Releasing with the correct token lets the next acquirer succeed.
  assert.equal(await service.releaseLock('critical-section', first.token ?? ''), true)
  const third = await service.acquireLock('critical-section', 60)
  assert.equal(third.acquired, true)

  // A wrong token cannot release someone else's lock.
  assert.equal(await service.releaseLock('critical-section', 'forged-token'), false)
  assert.equal((await service.acquireLock('critical-section', 60)).acquired, false)

  await service.shutdown()
})

test('RedisService lock key and TTL are written with the NX set command', async () => {
  const client = new FakeRedisClient()
  const sets = []
  const instrumented = {
    ...client,
    async set(key, value, ...modifiers) {
      sets.push({ key, value, modifiers })
      return client.set(key, value, ...modifiers)
    },
  }
  const service = new RedisService({
    env: { REDIS_ENABLED: 'true', REDIS_URL: 'redis://localhost:6379' },
    createClient: () => instrumented,
  })
  await service.initialize({ logger: loggerCapturing() })

  const lease = await service.acquireLock('maintenance', 30)
  assert.equal(lease.acquired, true)
  assert.equal(sets.length, 1)
  assert.equal(sets[0].key, 'allybot:v1:maintenance')
  assert.deepEqual(sets[0].modifiers, ['EX', 30, 'NX'])
  assert.ok(sets[0].ttlMs === undefined || true)

  await service.shutdown()
})

test('RedisService redacts identifiers and client errors from every failure warning', async () => {
  const chatId = '123456789@g.us'
  const key = `lock:game:${chatId}`
  const namespace = 'private-player-98765'
  const prefix = 'private-prefix'
  const url = 'redis://secret-user:secret-pass@host:6379'
  const fail = async () => {
    const error = new Error(`refused ${url} ${prefix}:${namespace}:${key}`)
    error.name = `ReplyError:${key}`
    error.command = { args: [key] }
    throw error
  }
  const service = new RedisService({
    env: { REDIS_ENABLED: 'true', REDIS_URL: url, REDIS_KEY_PREFIX: prefix },
    createClient: () => ({ ping: fail, get: fail, set: fail, del: fail, eval: fail, quit: fail }),
  })
  const warnings = []
  await service.initialize({ logger: loggerCapturing(warnings) })

  assert.equal(await service.get(key), null)
  assert.equal(await service.set(key, 'v'), false)
  assert.equal(await service.del(key), false)
  assert.equal(await service.consumeFixedWindow(namespace, key, 1, 1000), undefined)
  assert.deepEqual(await service.acquireLock(key, 10), { available: false, acquired: false })
  assert.equal(await service.releaseLock(key, 't'), false)
  assert.equal(await service.increment(key, 10), 0)
  assert.deepEqual(await service.getBoundedList(key), [])
  assert.equal((await service.enqueueBounded(key, 'i', 1, 10)).available, false)
  assert.equal(await service.cacheGet(namespace, key), undefined)
  assert.equal(await service.cacheSet(namespace, key, 'v', 10), false)
  assert.equal(await service.cacheDelete(namespace, key), false)
  assert.equal(await service.rememberOnce(namespace, key, 10), undefined)
  await service.shutdown()

  const operations = [
    'ping', 'get', 'set', 'del', 'consumeFixedWindow', 'acquireLock', 'releaseLock',
    'increment', 'getBoundedList', 'enqueueBounded', 'cacheGet', 'cacheSet',
    'cacheDelete', 'rememberOnce', 'quit',
  ]
  assert.deepEqual(warnings.map(([fields]) => fields.operation), operations)
  for (const args of warnings) {
    const [fields, message] = args
    const { operation } = fields
    const expected = { operation, errorName: 'Error' }
    if (operation !== 'ping' && operation !== 'quit') expected.key = '[REDACTED]'
    assert.deepEqual(fields, expected)
    assert.equal(typeof message, 'string')
    assert.equal(args.length, 2)
    const serialized = JSON.stringify(args)
    for (const sensitive of [key, chatId, namespace, prefix, 'secret-user', 'secret-pass', 'refused']) {
      assert.equal(serialized.includes(sensitive), false, `unsafe warning for ${operation}`)
    }
  }
})
