import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { registerLookupCommands } from '../dist/framework/plugins/lookups.js'
import { registerMediaToolCommands } from '../dist/framework/plugins/media-tools.js'
import { quranPlugin } from '../dist/framework/plugins/quran.js'
import { sholatPlugin } from '../dist/framework/plugins/sholat.js'
import { todaysPrayers } from '../dist/services/islamic-lookups.js'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const handlers = new Map()
const context = { commands: { register(command) { handlers.set(command.name, command.handler) } } }
registerLookupCommands(context)
registerMediaToolCommands(context, {}, { onMessage() {} })
quranPlugin.load(context)
sholatPlugin.load(context)

function harness(t, respond) {
  const store = new Map()
  const redis = {
    async cacheGet(ns, key) { return store.get(ns + key) },
    async cacheSet(ns, key, value, ttl) { return this.set(ns + key, value, ttl) },
    async get(key) { return store.get(key) },
    async set(key, value, ttl) {
      assert.ok(ttl > 0)
      store.set(key, structuredClone(value))
      return true
    },
    async del(key) { return store.delete(key) },
    async rememberOnce(ns, key) {
      if (store.has(ns + key)) return false
      store.set(ns + key, true)
      return true
    },
    async acquireLock(key) {
      if (store.has(key)) return { acquired: false }
      store.set(key, true)
      return { acquired: true, token: 'lease' }
    },
    async releaseLock(key) { return store.delete(key) },
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: new URL(url), init })
    const result = await respond(new URL(url), init)
    if (result instanceof Response) return result
    return Buffer.isBuffer(result) ? new Response(result) : Response.json(result)
  })
  async function run(command, message = {}) {
    let reply
    const [name, ...args] = command.split(' ')
    await handlers.get(name)({
      prefix: '!', args, message: { remoteJid: 'room@g.us', senderJid: 'player', ...message },
      logger: { warn() {} },
      services: { has: () => true, get: () => redis },
      whatsapp: {
        async sendMedia(_, payload) { reply = payload },
        async downloadMedia(_, source, limits) {
          assert.equal(source, message.quotedMedia ? 'quoted' : 'direct')
          assert.equal(limits.maxBytes, 1024 * 1024 - 1)
          return { kind: 'image', data: image }
        },
      },
      async reply(text) { reply = text },
    })
    return reply
  }
  return { run, calls, redis }
}

function schedule(url, zone = 'Asia/Jakarta') {
  return { code: 200, data: {
    date: { gregorian: { date: url.pathname.split('/').at(-1) } },
    meta: { method: { id: 20 }, timezone: zone },
    timings: { Imsak: '04:01', Fajr: '04:11', Dhuhr: '12:00', Asr: '15:00', Maghrib: '18:00', Isha: '19:00' },
  } }
}

function verse(number = 262) {
  const common = { number, numberInSurah: 255, surah: { number: 2, englishName: 'Al-Baqara' } }
  return { code: 200, data: [
    { ...common, edition: { identifier: 'quran-uthmani' }, text: 'Arabic fixture' },
    { ...common, edition: { identifier: 'id.indonesian' }, text: 'Terjemahan uji' },
  ] }
}

const batch = { response_code: 0, results: ['First', 'Next'].map(word => ({
  question: word + '%20question%3F', correct_answer: 'Blue', incorrect_answers: ['Red', 'Green', 'Orange'],
})) }
const pikachu = {
  id: 25, name: 'pikachu', types: [{ type: { name: 'electric' } }],
  abilities: [{ ability: { name: 'static' } }], stats: [{ stat: { name: 'hp' }, base_stat: 35 }],
}
const cases = [
  ['sholat Jakarta', url => schedule(url), /04:11[\s\S]*19:00[\s\S]*Kemenag/, /belum ketemu/, /belum bisa/, /method=20/],
  ['ayat 2:255', () => verse(), /Terjemahan uji[\s\S]*id.indonesian/, /nggak ketemu/, /belum bisa/, /editions\/quran-uthmani,id.indonesian/],
  ['kuis', () => batch, /First question\?/, /kosong/, /belum bisa/, /amount=20/],
  ['pokemon pikachu', () => pikachu, /electric[\s\S]*static[\s\S]*hp 35/, /nggak ketemu/, /belum bisa/, /pokeapi.co/],
  ['series Girls', () => ({ id: 139, name: 'Girls', genres: ['Drama'], status: 'Ended', summary: '<b>Story</b>' }),
    /Story\n.*TVmaze.*tvmaze.com\/shows\/139/, /nggak ketemu/, /belum bisa/, /tvmaze.com/],
  ['arti hello', () => [{ meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A greeting' }] }] }],
    /A greeting/, /nggak ketemu/, /belum bisa/, /dictionaryapi.dev/],
  ['avatar Sari | initials', () => image, /DiceBear.*initials/, /nggak ketemu/, /belum bisa/, /initials\/png\?seed=Sari/],
  ['qr https://example.org/?a=1&b=2', () => image, /berhasil dibuat/, /Gagal/, /Gagal/, /create-qr-code/],
]

for (const [command, respond, success, missing, failure, endpoint] of cases) {
  test(command + ' returns a validated response and reuses Redis', async t => {
    const { run, calls } = harness(t, respond)
    const result = await run(command)
    assert.match(result.caption ?? result, success)
    if (result.caption) assert.deepEqual(result.data, image)
    assert.deepEqual(await run(command), result)
    assert.equal(calls.length, 1)
    assert.match(calls[0].url.href, endpoint)
    assert.ok(calls[0].init.signal instanceof AbortSignal)
    if (command.startsWith('qr ')) assert.equal(calls[0].url.searchParams.get('data'), command.slice(3))
  })
  test(command + ' reports missing data', async t => {
    const { run } = harness(t, () => command === 'kuis' ? { response_code: 1 } : new Response(null, { status: 404 }))
    assert.match(await run(command), missing)
  })
  test(command + ' handles a timeout', async t => {
    const { run } = harness(t, () => { throw new DOMException('timeout', 'TimeoutError') })
    assert.match(await run(command), failure)
  })
}

test('sholat corrects the day at midnight in eastern Indonesia', async t => {
  const { redis, calls } = harness(t, url => schedule(url, 'Asia/Jayapura'))
  const result = await todaysPrayers(redis, 'Jayapura', new Date('2026-12-31T15:30:00Z'))
  assert.equal(result.date, '01-01-2027')
  assert.equal(calls.length, 2)
})

test('sholat rejects incomplete times', async t => {
  const { run } = harness(t, url => {
    const response = schedule(url)
    delete response.data.timings.Maghrib
    return response
  })
  assert.match(await run('sholat Jakarta'), /belum bisa/)
})

test('ayat rejects mismatched editions and supports a random global reference', async t => {
  const { run, calls } = harness(t, url => verse(Number(url.pathname.split('/')[3])))
  assert.match(await run('ayat 2:255'), /belum bisa/)
  assert.match(await run('ayat'), /Kemenag/)
  const id = Number(calls[1].url.pathname.split('/')[3])
  assert.ok(id >= 1 && id <= 6236)
})

test('kuis protects answers by player, consumes stock and throttles refill', async t => {
  const { run, calls } = harness(t, () => batch)
  const question = await run('kuis')
  assert.doesNotMatch(question, /jawabannya|benar/i)
  const answer = question.match(/([A-D])\. Blue/)[1]
  assert.match(await run('kuis ' + answer, { senderJid: 'other' }), /Belum ada/)
  assert.match(await run('kuis ' + answer), /Betul/)
  assert.match(await run('kuis'), /Next question/)
  await run('kuis A')
  assert.match(await run('kuis'), /belum bisa/)
  assert.equal(calls.length, 1)
})

for (const code of [3, 4, 5]) {
  test('kuis backs off after OpenTDB response ' + code, async t => {
    const { run, calls } = harness(t, () => ({ response_code: code }))
    assert.match(await run('kuis'), /belum bisa/)
    assert.match(await run('kuis'), /belum bisa/)
    assert.equal(calls.length, 1)
  })
}

test('pokemon caches the official sprite separately', async t => {
  const sprite = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/25.png'
  const { run, calls } = harness(t, url => url.href === sprite ? image : { ...pikachu, sprites: { front_default: sprite } })
  for (let i = 0; i < 2; i++) assert.deepEqual((await run('pokemon 25')).data, image)
  assert.equal(calls.length, 2)
})

test('qr read posts direct and quoted images, caching by contents', async t => {
  const { run, calls } = harness(t, () => [{ symbol: [{ data: 'decoded', error: null }] }])
  for (const field of ['media', 'quotedMedia']) {
    assert.match(await run('qr read', { [field]: { kind: 'image' }, quotedSenderJid: 'player' }), /decoded/)
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.body.get('file').size, image.length)
})

test('qr read downloads a public image via the bounded HTTP transport', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }])
  t.mock.method(https, 'request', (_, callback) => {
    const req = new EventEmitter()
    req.end = () => {
      const response = new PassThrough()
      Object.assign(response, { statusCode: 200, headers: {}, rawHeaders: [] })
      callback(response)
      response.end(image)
    }
    return req
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const { run } = harness(t, () => [{ symbol: [{ data: 'public scan', error: null }] }])
  assert.match(await run('qr read https://example.org/qr.png'), /public scan/)
})

test('qr read reports an image with no symbol', async t => {
  const { run } = harness(t, () => [{ symbol: [{ data: null, error: 'could not find QR-Code' }] }])
  assert.match(await run('qr read', { media: { kind: 'image' } }), /nggak ketemu/)
})

test('invalid inputs and oversized images never reach providers', async t => {
  const { run, calls } = harness(t, () => null)
  for (const command of ['ayat 115:1', 'sholat 123', 'kuis E', 'pokemon ../25', 'avatar A | unknown',
    'arti a/b', 'series', 'qr ' + 'x'.repeat(501), 'qr read file:///example', 'qr read www.example.org/qr.png', 'qr read http://127.0.0.1/a']) {
    assert.ok(await run(command))
  }
  assert.match(await run('qr read www.example.org/qr.png'), /URL gambar HTTP/)
  assert.match(await run('qr read', { media: { kind: 'image', sizeBytes: 1024 * 1024 } }), /1 MiB/)
  assert.equal(calls.length, 0)
})

test('sholat resolves Jogja and shares the canonical Yogyakarta cache entry', async t => {
  const { run, calls } = harness(t, url => schedule(url))
  assert.match(await run('sholat Jogja'), /Kemenag/)
  assert.match(await run('sholat Yogyakarta'), /Kemenag/)
  assert.equal(calls[0].url.searchParams.get('city'), 'yogyakarta')
  assert.equal(calls.length, 1)
})

test('qr read keeps other or unattributed quoted photos off goQR', async t => {
  const { run, calls } = harness(t, () => null)
  for (const quotedSenderJid of ['someone-else', undefined]) {
    const result = await run('qr read', { quotedMedia: { kind: 'image' }, quotedSenderJid })
    assert.match(result, /!scanqr/)
  }
  assert.equal(calls.length, 0)
})

test('qr preserves prose starting with scan verbs and allows literal keywords', async t => {
  const { run, calls } = harness(t, () => image)
  for (const text of ['Baca panduan ini', 'read the guide', 'create a file', '--text read']) {
    assert.deepEqual((await run('qr ' + text)).data, image)
  }
  assert.deepEqual(calls.map(call => call.url.searchParams.get('data')), ['Baca panduan ini', 'read the guide', 'create a file', 'read'])
})

test('qr read preserves decoded whitespace and bullet markers verbatim', async t => {
  const data = '  - Item\n• Next\n '
  const { run } = harness(t, () => [{ symbol: [{ data, error: null }] }])
  assert.equal(await run('qr read', { media: { kind: 'image' } }), data)
})
