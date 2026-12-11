import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WhatsAppConnection, SendGate, dispatchByChat } from '../dist/whatsapp.js'
import { RedisService } from '../dist/redis.js'
import { AllybotMemoryService } from '../dist/services/allybot-memory-service.js'
import { COMMAND_TYPING_DELAY_MS } from '../dist/framework/command-registry.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function logger() {
  return { debug() {}, warn() {}, info() {}, error() {} }
}

test('dispatchByChat: chat lain tidak tertahan chat lambat, urutan per chat dipertahankan', async () => {
  const events = []
  const messages = [
    { remoteJid: 'a@g.us', id: 'A1' },
    { remoteJid: 'a@g.us', id: 'A2' },
    { remoteJid: 'b@g.us', id: 'B1' },
  ]
  await dispatchByChat(messages, async (message) => {
    if (message.id === 'A1') await sleep(80)
    events.push(message.id)
  })
  // B1 selesai sebelum A1 yang lambat; A2 tetap sesudah A1.
  assert.deepEqual(events, ['B1', 'A1', 'A2'])
})

test('dispatchByChat: error satu pesan tidak menghentikan pesan berikutnya di chat sama', async () => {
  const events = []
  await assert.rejects(
    dispatchByChat(
      [
        { remoteJid: 'a@g.us', id: 'A1' },
        { remoteJid: 'a@g.us', id: 'A2' },
      ],
      async (message) => {
        events.push(message.id)
        if (message.id === 'A1') throw new Error('listener boom')
      },
    ),
    /listener boom/,
  )
  assert.deepEqual(events, ['A1', 'A2'])
})

test('SendGate: lane high mendahului low yang antre lebih dulu, FIFO dalam lane', async () => {
  const gate = new SendGate({ maxBurst: 1, refillIntervalMs: 50 })
  await gate.acquireSendPermit() // habiskan burst
  const order = []
  const low1 = gate.acquireSendPermit('low').then(() => order.push('low1'))
  const low2 = gate.acquireSendPermit('low').then(() => order.push('low2'))
  const normal = gate.acquireSendPermit('normal').then(() => order.push('normal'))
  const high = gate.acquireSendPermit('high').then(() => order.push('high'))
  await Promise.all([low1, low2, normal, high])
  assert.deepEqual(order, ['high', 'normal', 'low1', 'low2'])
})

test('SendGate: prioritas tidak mengubah total rate token bucket', async () => {
  const gate = new SendGate({ maxBurst: 2, refillIntervalMs: 50 })
  const start = Date.now()
  await Promise.all([
    gate.acquireSendPermit('low'),
    gate.acquireSendPermit('low'),
    gate.acquireSendPermit('high'),
    gate.acquireSendPermit('high'),
    gate.acquireSendPermit('high'),
  ])
  const elapsed = Date.now() - start
  // 2 burst + 3 refill x 50ms = permit terakhir tidak boleh jauh sebelum 150ms.
  assert.ok(elapsed >= 120, `rate berubah: 5 permit selesai dalam ${elapsed}ms`)
})

function fakeConnection(sent) {
  const connection = new WhatsAppConnection({}, {}, logger())
  connection.socket = {
    user: { id: 'bot@s.whatsapp.net' },
    sendMessage: async (remoteJid, content) => {
      sent.push({ remoteJid, content })
      return { key: { id: `msg-${sent.length}`, remoteJid, fromMe: true } }
    },
  }
  connection.status = 'connected'
  return connection
}

test('sendText mengembalikan key pesan terkirim', async () => {
  const sent = []
  const connection = fakeConnection(sent)
  const key = await connection.sendText('628123@s.whatsapp.net', 'halo')
  assert.deepEqual(key, { id: 'msg-1', remoteJid: '628123@s.whatsapp.net', fromMe: true })
})

test('editText lewat SendGate lane rendah: balasan normal mendahului edit yang antre lebih dulu', async () => {
  const sent = []
  const connection = fakeConnection(sent)
  connection.sendGate = new SendGate({ maxBurst: 1, refillIntervalMs: 60 })
  const key = await connection.sendText('a@g.us', 'jawaban awal') // habiskan burst
  const edit = connection.editText('a@g.us', key, 'jawaban suntingan')
  const reply = connection.sendText('b@g.us', 'balasan interaktif')
  await Promise.all([edit, reply])
  assert.equal(sent.length, 3)
  assert.equal(sent[1].content.text, 'balasan interaktif')
  assert.equal(sent[2].content.text, 'jawaban suntingan')
  assert.deepEqual(sent[2].content.edit, { id: key.id, remoteJid: 'a@g.us', fromMe: true })
})

test('editText throw saat transport gagal supaya caller bisa fallback', async () => {
  const connection = new WhatsAppConnection({}, {}, logger())
  connection.socket = {
    user: { id: 'bot@s.whatsapp.net' },
    sendMessage: async () => { throw new Error('edit rejected') },
  }
  connection.status = 'connected'
  await assert.rejects(
    connection.editText('a@g.us', { id: 'msg-1', remoteJid: 'a@g.us', fromMe: true }, 'baru'),
    /edit rejected/,
  )
})

test('Redis operationTimeoutMs: operasi hang jatuh ke fallback fail-soft, ingress tidak macet', async () => {
  const hang = () => new Promise(() => {})
  const client = {
    ping: async () => 'PONG',
    get: hang,
    set: hang,
    del: hang,
    eval: hang,
    rpush: hang,
    lpop: hang,
    incr: hang,
    expire: hang,
    quit: async () => 'OK',
  }
  const service = new RedisService({
    env: {
      REDIS_ENABLED: 'true',
      REDIS_URL: 'redis://localhost:6379',
      REDIS_OPERATION_TIMEOUT_MS: '30',
    },
    createClient: () => client,
  })
  await service.initialize({ logger: { ...logger(), child: () => logger() } })
  const start = Date.now()
  // rememberOnce timeout -> undefined ("Redis tidak bisa memutuskan"),
  // pola yang sama seperti error Redis lain; isDuplicate lalu memakai
  // dedup lokal.
  assert.equal(await service.rememberOnce('message-dedupe', 'a@g.us:1', 600), undefined)
  assert.equal(await service.get('k'), null)
  assert.equal(await service.consumeFixedWindow('spam', 'u', 5, 1000), undefined)
  assert.ok(Date.now() - start < 1000, 'timeout Redis tidak membatasi waktu operasi')
  await service.shutdown()
})

test('Redis healthCheck melaporkan error timeout saat ping hang', async () => {
  let pingImpl = async () => 'PONG'
  const client = {
    ping: () => pingImpl(),
    get: async () => null,
    set: async () => 'OK',
    del: async () => 0,
    eval: async () => 1,
    rpush: async () => 1,
    lpop: async () => null,
    incr: async () => 1,
    expire: async () => 1,
    quit: async () => 'OK',
  }
  const service = new RedisService({
    env: {
      REDIS_ENABLED: 'true',
      REDIS_URL: 'redis://localhost:6379',
      REDIS_OPERATION_TIMEOUT_MS: '30',
    },
    createClient: () => client,
  })
  await service.initialize({ logger: logger() })
  pingImpl = () => new Promise(() => {})
  const health = await service.healthCheck()
  assert.equal(health.status, 'unhealthy')
  assert.equal(health.error, 'timeout')
  await service.shutdown()
})

test('memory query timeout: query hang mengembalikan fallback kosong + log, bukan throw', async () => {
  const warnings = []
  const service = new AllybotMemoryService({
    queryTimeoutMs: 30,
    logger: { ...logger(), warn: (fields, message) => warnings.push({ fields, message }) },
  })
  service.sql = () => new Promise(() => {})
  const start = Date.now()
  assert.deepEqual(await service.getUserSlots('628123@s.whatsapp.net'), [])
  assert.deepEqual(await service.searchEpisodic('group', 'a@g.us', 'halo'), [])
  assert.equal(await service.setUserSlot('628123@s.whatsapp.net', 'nickname', 'Budi'), false)
  assert.ok(Date.now() - start < 1000, 'timeout query memori tidak membatasi waktu')
  assert.equal(warnings.length, 3)
  assert.equal(warnings[0].fields.operation, 'getUserSlots')
})

test('memory query cepat tetap mengembalikan hasil normal', async () => {
  const service = new AllybotMemoryService({ queryTimeoutMs: 1000, logger: logger() })
  service.sql = async () => [
    { slot_key: 'nickname', slot_value: 'Budi', slot_category: 'ooc', updated_at: new Date().toISOString() },
  ]
  const slots = await service.getUserSlots('628123@s.whatsapp.net')
  assert.equal(slots.length, 1)
  assert.equal(slots[0].slotValue, 'Budi')
})

test('ambang typing command jauh di bawah 800ms lama', () => {
  assert.ok(COMMAND_TYPING_DELAY_MS <= 250, `ambang typing ${COMMAND_TYPING_DELAY_MS}ms`)
  assert.ok(COMMAND_TYPING_DELAY_MS >= 100, 'ambang terlalu kecil: typing berkedip untuk command instan')
})
