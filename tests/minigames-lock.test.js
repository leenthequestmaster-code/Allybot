import assert from 'node:assert/strict'
import test from 'node:test'
import { RedisService } from '../dist/redis.js'
import { MinigamesService } from '../dist/services/minigames/minigames-service.js'

const chat = '123@g.us'

class LockOnlyService extends MinigamesService {
  initDatabase() {} // Lock tests never persist match history.
}

function createService(t, redis) {
  const service = new LockOnlyService({ redis })
  t.after(() => service.shutdown())
  return service
}

test('disabled Redis falls back to a per-chat mutex and permits reacquisition', async (t) => {
  const service = createService(t, new RedisService({ env: { REDIS_ENABLED: 'false' } }))
  const release = await service.acquireGameLock(chat)
  assert.equal(typeof release, 'function')
  assert.equal(await service.acquireGameLock(chat), null)
  await release()
  const next = await service.acquireGameLock(chat)
  assert.equal(typeof next, 'function')
  await next()
})

test('contending moves respect the Redis lease and release only its token', async (t) => {
  let held = false
  const releases = []
  const service = createService(t, {
    async acquireLock(key, seconds) {
      assert.equal(key, `lock:game:${chat}`)
      assert.equal(seconds, 2)
      if (held) return { available: true, acquired: false }
      held = true
      return { available: true, acquired: true, token: 'first' }
    },
    async releaseLock(key, token) {
      releases.push([key, token])
      return true
    },
  })
  const [release, denied] = await Promise.all([
    service.acquireGameLock(chat, 1500),
    service.acquireGameLock(chat, 1500),
  ])
  assert.equal(denied, null)
  await release()
  assert.deepEqual(releases, [[`lock:game:${chat}`, 'first']])
})
