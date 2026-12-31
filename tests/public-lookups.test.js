import assert from 'node:assert/strict'
import test from 'node:test'
import { createToolsSearchPlugin } from '../dist/framework/plugins/tools-search.js'
import { createUserToolsPlugin } from '../dist/framework/plugins/user-tools.js'
import { FfmpegMediaTransformer } from '../dist/media.js'

const screenshot = { kind: 'image', mimeType: 'image/jpeg', data: Uint8Array.of(1, 2, 3) }
const gifUrl = 'https://nekos.best/api/v2/hug/example.gif'
const gif = Buffer.from('GIF89a')
const flags = { nsfw: false, religious: false, political: false, racist: false, sexist: false, explicit: false }
const joke = { error: false, safe: true, flags, type: 'twopart', setup: 'Knock knock', delivery: 'Who is there?' }
const match = { similarity: 0.98, episode: 3, anilist: { title: { romaji: 'Frieren' }, isAdult: false } }

function harness(t, ...responses) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url: new URL(url), options })
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next)
  })
  const cache = new Map()
  const redis = {
    isEnabled: true,
    async get(key) { return cache.get(key)?.value ?? null },
    async set(key, value, ttl) { cache.set(key, { value, ttl }); return true },
  }
  const commands = new Map()
  const registry = { register(def) { commands.set(def.name, def.handler) } }
  const transformer = new FfmpegMediaTransformer(async (_, bytes) => bytes)
  createToolsSearchPlugin({ transformer }).load({ commands: registry })
  createUserToolsPlugin().load({ commands: registry })
  const media = []
  const downloads = []
  async function run(input, message = {}) {
    const [name, ...args] = input.split(' ')
    const replies = []
    await commands.get(name)({
      args, message, prefix: '!', logger: { warn() {} },
      services: { has: key => key === 'redis', get: () => redis },
      whatsapp: {
        async downloadMedia(_, source) { downloads.push(source); return screenshot },
        async sendMedia(_, payload) { media.push(payload) },
      },
      async reply(text) { replies.push(text) },
    })
    for (const { options } of requests) assert.ok(options.signal instanceof AbortSignal)
    return replies.join('\n')
  }
  return { run, requests, media, cache, downloads, redis }
}

const cases = [
  ['cuaca Jakarta', 'geocoding-api.open-meteo.com', [
    { results: [{ name: 'Jakarta', country: 'Indonesia', latitude: -6, longitude: 106 }] },
    { current_weather: { temperature: 29, weathercode: 0, windspeed: 6, time: '2026-01-01T12:00' } },
  ], /29°C/, [86400, 600]],
  ['anime Frieren', 'api.jikan.moe', [{ data: [{ title: 'Frieren', episodes: 28 }] }], /Episode: 28/, [3600]],
  ['kurs 2 USD AED', 'api.frankfurter.dev', [[{ base: 'USD', quote: 'AED', rate: 3.67 }]], /7,34 AED/, [3600]],
  ['libur 2026', 'date.nager.at', [[{ date: '2026-01-01', countryCode: 'ID', localName: 'Tahun Baru', types: ['Public'] }]], /Tahun Baru/, [86400]],
  ['deal Portal', 'www.cheapshark.com', [[{ title: 'Portal', salePrice: '1.99', dealID: 'id%2B' }]], /Portal · USD 1\.99/, [900]],
]

for (const [input, host, fixtures, expected, ttls] of cases) {
  test('!' + input + ' uses validated Redis results', async t => {
    const { run, requests, cache } = harness(t, ...fixtures)
    assert.match(await run(input), expected)
    assert.match(await run(input), expected)
    assert.equal(requests[0].url.hostname, host)
    assert.equal(requests.length, fixtures.length)
    assert.deepEqual([...cache.values()].map(entry => entry.ttl), ttls)
    if (host === 'www.cheapshark.com') assert.match(requests[0].options.headers['User-Agent'], /^Allybot\//)
    if (host === 'date.nager.at') assert.equal(requests[0].url.pathname, '/api/v3/PublicHolidays/2026/ID')
    if (host === 'api.jikan.moe') assert.equal(requests[0].url.searchParams.get('sfw'), 'true')
  })
}

test('!reaction rejects unlisted categories and sends a WhatsApp GIF', async t => {
  const { run, requests, media } = harness(t, { results: [{ url: gifUrl }] }, new Response(gif))
  assert.match(await run('reaction nsfw'), /kategori/)
  assert.equal(requests.length, 0)
  await run('reaction hug')
  assert.equal(requests[0].url.href, 'https://nekos.best/api/v2/hug')
  assert.equal(requests[1].url.href, gifUrl)
  assert.equal(media[0].gifPlayback, true)
  assert.equal(media[0].mimeType, 'video/mp4')
})

test('!reaction refuses a GIF outside the requested category', async t => {
  const { run, requests } = harness(t, { results: [{ url: gifUrl.replace('/hug/', '/other/') }] })
  assert.match(await run('reaction hug'), /tidak tersedia/)
  assert.equal(requests.length, 1)
})

test('!joke forces safe mode and rejects unsafe or flagged results', async t => {
  const { run, requests } = harness(t, joke, { ...joke, safe: false }, { ...joke, flags: { nsfw: true } })
  assert.match(await run('joke'), /Knock knock\nWho is there/)
  assert.match(await run('joke'), /tidak tersedia/)
  assert.match(await run('joke'), /tidak tersedia/)
  for (const { url } of requests) {
    assert.ok(url.searchParams.has('safe-mode'))
    assert.deepEqual(url.searchParams.get('blacklistFlags').split(','), Object.keys(flags))
  }
})

test('!trace submits direct and quoted screenshots and suppresses weak matches', async t => {
  const { run, requests, downloads, cache } = harness(t, { result: [match] }, { result: [{ ...match, similarity: 0.6 }] })
  assert.match(await run('trace'), /tangkapan layar/)
  assert.match(await run('trace', { quotedMedia: screenshot }), /Frieren.*Episode: 3/s)
  assert.match(await run('trace', { media: screenshot }), /Tidak ada kecocokan/)
  assert.deepEqual(downloads, ['quoted', 'direct'])
  assert.equal(requests[0].options.method, 'POST')
  assert.deepEqual(requests[0].options.body, screenshot.data)
  assert.equal(cache.size, 0)
})

for (const input of [...cases.map(([input]) => input), 'reaction hug', 'trace', 'joke']) {
  test('!' + input + ' reports HTTP and timeout failures without caching', async t => {
    const { run, cache, requests } = harness(t, new Response('{}', { status: 503 }), new DOMException('timeout', 'TimeoutError'))
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.match(await run(input, { media: screenshot }), /sedang tidak tersedia/)
    }
    assert.equal(requests.length, 2)
    assert.equal(cache.size, 0)
  })
}

test('!anime distinguishes empty results from provider errors when Redis fails', async t => {
  const { run, redis } = harness(t, { error: 'down' }, { data: [] })
  redis.get = redis.set = async () => { throw new Error('Redis offline') }
  assert.match(await run('anime Frieren'), /tidak tersedia/)
  assert.match(await run('anime Frieren'), /tidak ditemukan/)
})

test('!kurs retains significant digits for tiny rates and amounts', async t => {
  const { run } = harness(t, [{ base: 'IDR', quote: 'BTC', rate: 0.0000000011113 }])
  const reply = await run('kurs 10k IDR BTC')
  assert.match(reply, /0,000011113 BTC/)
  assert.match(reply, /1 IDR = 0,0000000011113 BTC/)
})
