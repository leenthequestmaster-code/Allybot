import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolsSearchPlugin } from '../dist/framework/plugins/tools-search.js'
import { createChessPlugin } from '../dist/framework/plugins/chess.js'
import { createDeck, shuffleDeck, drawCards } from '../dist/services/card-deck.js'

const fen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1'
const puzzle = {
  title: 'Back rank', fen, pgn: `[FEN "${fen}"]\n\n1. Re8# 1-0`,
  url: 'https://www.chess.com/daily-chess-puzzle/test',
}
const country = {
  name: { common: 'Indonesia', official: 'Republic of Indonesia' },
  cca2: 'ID', cca3: 'IDN', capital: ['Jakarta'], population: 284438782, region: 'Asia',
}
const cases = [
  {
    name: 'gempa', args: [], ttl: 60, host: 'earthquake.usgs.gov',
    data: { features: [{
      properties: { mag: 4.3, place: 'Flores', time: 1700000000000 },
      geometry: { coordinates: [122, -8, 20] },
    }] },
    empty: { features: [] },
    expected: ['M4.3', 'Flores', 'WIB', '20 km', 'USGS', 'bukan informasi resmi BMKG', 'tsunami'],
  },
  {
    name: 'buku', args: ['A & B'], ttl: 3600, host: 'openlibrary.org',
    data: { docs: [{ title: 'A & B', author_name: ['Ana', 'Budi'], first_publish_year: 2001, key: '/works/OL1W', cover_i: 12 }] },
    empty: { docs: [] },
    expected: ['A & B', 'Ana, Budi', '2001', 'openlibrary.org/works/OL1W', '12-M.jpg'],
  },
  {
    name: 'lagu', args: ['A & B'], ttl: 900, host: 'itunes.apple.com',
    data: { results: [{ trackName: 'A & B', artistName: 'Duo', previewUrl: 'https://audio.example/test.m4a' }] },
    empty: { results: [] }, expected: ['Duo', 'A & B', '30 detik', 'https://audio.example/test.m4a'],
  },
  {
    name: 'nasihat', args: [], ttl: 10, host: 'api.adviceslip.com',
    data: { slip: { advice: 'Take a walk.' } }, empty: { slip: { advice: '' } }, expected: ['Take a walk.'],
  },
  {
    name: 'negara', args: ['id'], ttl: 86400, host: 'gitlab.com',
    data: [country], empty: [], expected: ['Indonesia', 'Jakarta', 'Asia', '284.438.782'],
  },
  {
    name: 'catur', args: ['Hikaru'], ttl: 600, host: 'api.chess.com',
    data: { username: 'Hikaru' }, empty: {}, expected: ['Hikaru', 'Blitz: 2500'],
  },
  {
    name: 'puzzle', args: [], ttl: 3600, host: 'api.chess.com',
    data: puzzle, empty: { ...puzzle, pgn: '' }, expected: ['Back rank', fen, puzzle.url],
  },
]

async function setup(t, respond) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url: new URL(url), init })
    return respond(url)
  })
  const cache = new Map()
  const ttls = []
  const redis = {
    get: async key => cache.get(key),
    set: async (key, value, ttl) => {
      cache.set(key, value)
      ttls.push(ttl)
      return true
    },
  }
  const chess = {
    setTimeoutCallback() {},
    getActiveGame: () => undefined,
    renderPuzzleBoardPng: t.mock.fn(async () => Buffer.from('board')),
  }
  const commands = new Map()
  const container = {
    commands: { register: command => commands.set(command.name, command) },
    services: { has: name => ['chess', 'redis'].includes(name), get: name => name === 'chess' ? chess : redis },
    events: { on() {} },
  }
  await createToolsSearchPlugin().load(container)
  await createChessPlugin({}).load(container)
  async function run(name, args) {
    const replies = []
    await commands.get(name).handler({
      args, prefix: '!', commandName: name, services: container.services,
      message: { remoteJid: 'group@g.us', senderJid: '123@s.whatsapp.net' },
      whatsapp: { sendMedia: async (_, media) => replies.push(media.caption) },
      reply: async text => replies.push(text),
    })
    assert.equal(replies.length, 1)
    return replies[0]
  }
  return { run, requests, ttls, chess }
}

for (const { name, args, ttl, host, data, empty, expected } of cases) {
  test(`!${name} returns provider data and reuses Redis`, async t => {
    const { run, requests, ttls, chess } = await setup(t, url =>
      Response.json(url.endsWith('/stats') ? { chess_blitz: { last: { rating: 2500 } } } : data))
    const result = await run(name, args)
    for (const part of expected) assert.ok(result.includes(part), result)
    assert.equal(await run(name, args), result)
    assert.deepEqual(ttls, name === 'catur' ? [ttl, ttl] : [ttl])
    assert.equal(requests.length, ttls.length)
    for (const { url, init } of requests) {
      assert.equal(url.hostname, host)
      assert.ok(init.signal instanceof AbortSignal)
      if (host === 'api.chess.com') assert.match(init.headers['User-Agent'], /Allybot.*github/)
    }
    const params = requests[0].url.searchParams
    if (name === 'gempa') {
      assert.equal(params.get('orderby'), 'time')
      assert.equal(params.get('limit'), '1')
      for (const key of ['minlatitude', 'maxlatitude', 'minlongitude', 'maxlongitude']) assert.ok(params.has(key))
    }
    if (name === 'buku') assert.equal(params.get('q'), args[0])
    if (name === 'lagu') assert.equal(params.get('term'), args[0])
    if (name === 'puzzle') {
      const spec = chess.renderPuzzleBoardPng.mock.calls[0].arguments[0]
      assert.equal(spec.pgn, puzzle.pgn)
      assert.equal(spec.solutionSan, 'Re8#')
      assert.equal(spec.solutionUci, 'e1e8')
    }
  })

  test(`!${name} handles empty, malformed, HTTP error and timeout without caching failures`, async t => {
    const outcomes = [Response.json(empty), Response.json({ bad: true }), new Response(null, { status: 404 })]
    const { run, requests, ttls } = await setup(t, () => {
      if (outcomes.length) return outcomes.shift()
      throw new DOMException('timed out', 'TimeoutError')
    })
    for (let i = 0; i < 4; i++) {
      const reply = await run(name, args)
      assert.match(reply, /tidak ditemukan|belum bisa diambil/i)
      if (name === 'gempa') assert.match(reply, /USGS.*BMKG.*tsunami/)
    }
    assert.equal(requests.length, 4)
    assert.deepEqual(ttls, [])
  })
}

test('active chess game controls and move notation stay local', async t => {
  const { run, requests, chess } = await setup(t, () => Response.error())
  chess.getActiveGame = () => ({ turn: 'w', whiteJid: '123@s.whatsapp.net', whiteName: 'Player' })
  chess.executeMove = (_, move) => ({ error: 'Checked ' + move })
  for (const move of ['e4', 'e2e4', 'kuda ke f3', 'rokade pendek']) {
    assert.ok((await run('catur', move.split(' '))).includes('Checked ' + move))
  }
  chess.getActiveGame = () => undefined
  assert.match(await run('catur', ['board']), /Belum ada pertandingan/)
  assert.equal(requests.length, 0)
})

test('invalid searches and usernames do not reach providers', async t => {
  const { run, requests } = await setup(t, () => Response.error())
  for (const name of ['buku', 'lagu', 'negara']) {
    for (const args of [[], ['a'.repeat(101)], ['a\u0000b']]) assert.match(await run(name, args), /Format/)
  }
  assert.match(await run('catur', ['../stats']), /Format/)
  assert.equal(requests.length, 0)
})

test('missing country and empty Chess.com ratings are explicit', async t => {
  const { run } = await setup(t, url => {
    if (url.includes('gitlab.com')) return Response.json([country])
    return Response.json(url.endsWith('/stats') ? {} : { username: 'hikaru' })
  })
  assert.match(await run('negara', ['Atlantis']), /tidak ditemukan/)
  const profile = await run('catur', ['hikaru'])
  assert.match(profile, /chess.com\/member\/hikaru/)
  assert.match(profile, /Rating .*tidak ditemukan/)
})

const deck = { success: true, shuffled: true, deck_id: 'abc', remaining: 52 }
const card = { code: 'AS', suit: 'SPADES', value: 'ACE' }

test('deck creates, shuffles and draws without replaying responses', async t => {
  const responses = [deck, deck, { ...deck, remaining: 51, cards: [card] },
    { ...deck, remaining: 50, cards: [{ ...card, code: 'AH', suit: 'HEARTS' }] }]
  const { requests } = await setup(t, () => Response.json(responses.shift()))
  const { deck_id } = await createDeck()
  assert.equal((await shuffleDeck(deck_id)).remaining, 52)
  assert.equal((await drawCards(deck_id)).cards[0].code, 'AS')
  assert.equal((await drawCards(deck_id)).cards[0].code, 'AH')
  assert.deepEqual(requests.map(r => r.url.pathname), [
    '/api/deck/new/shuffle/', '/api/deck/abc/shuffle/', '/api/deck/abc/draw/', '/api/deck/abc/draw/',
  ])
  assert.ok(requests.every(r => r.init.signal instanceof AbortSignal))
})

test('deck rejects invalid input, empty or failed operations and timeouts without retry', async t => {
  const { requests } = await setup(t, url => {
    if (url.includes('/draw/')) return Response.json({ ...deck, remaining: 0, cards: [] })
    if (url.includes('/new/')) return Response.json({ success: false })
    throw new DOMException('timed out', 'TimeoutError')
  })
  await assert.rejects(drawCards('../', 1))
  await assert.rejects(drawCards('abc', 53))
  await assert.rejects(createDeck())
  await assert.rejects(shuffleDeck('abc'))
  await assert.rejects(drawCards('abc'))
  assert.equal(requests.length, 3)
})

test('overdraw preserves the partial hand and reports failure', async t => {
  const partial = { success: false, remaining: 0, deck_id: 'abc', cards: [card] }
  const { requests } = await setup(t, () => Response.json(partial))
  assert.deepEqual(await drawCards('abc', 2), partial)
  assert.equal(requests.length, 1)
})
