import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fetchBuffer } from '../dist/services/pinterest.js'
import { fetchImage } from '../dist/services/pixiv.js'
import { MAX_MEDIA_BYTES } from '../dist/services/downloader/safe-fetch.js'

const require = createRequire(import.meta.url)
const dns = require('node:dns/promises')
const http = require('node:http')
const https = require('node:https')

// R-J3-03: !pin / !pixiv image downloads must go through safeFetch, never
// raw fetch. A crafted imageUrl (direct, or via redirect) pointing at a
// private/metadata address must be rejected, and oversized bodies capped.
// No live network is used: direct cases are rejected before any socket, and
// the redirect/cap cases run against a stubbed transport (same pattern as
// tests/safe-fetch.test.js). No Pixiv credential is touched or exercised.

test('fetchBuffer rejects private, metadata, localhost and credentialed URLs', async () => {
  for (const url of [
    'http://127.0.0.1:8080/x.png',
    'http://10.0.0.5/x.png',
    'http://192.168.1.1/x.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    'http://[::1]/x.png',
    'http://localhost:3000/x.png',
    'http://user:secret@i.pinimg.com/x.png',
    'ftp://i.pinimg.com/x.png',
  ]) {
    assert.equal(await fetchBuffer(url, 5_000), null, url)
  }
})

test('fetchImage rejects private, metadata and credentialed URLs on both attempts', async () => {
  for (const url of [
    'http://127.0.0.1/x.jpg',
    'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    'http://localhost/x.jpg',
    'https://i.pximg.net@127.0.0.1/x.jpg',
    'http://user:secret@i.pximg.net/x.jpg',
  ]) {
    assert.equal(await fetchImage(url), null, url)
  }
})

// Minimal stubbed transport: public.example resolves to a public IP, and
// http/https requests serve canned replies. Mirrors tests/safe-fetch.test.js.
async function withStubTransport(run, { answers = ['93.184.216.34'], replies = [{ body: 'ok' }] } = {}) {
  const originals = { lookup: dns.lookup, http: http.request, https: https.request }
  const state = { dns: 0, requests: [] }
  dns.lookup = async () => {
    const answer = answers[Math.min(state.dns++, answers.length - 1)]
    return (Array.isArray(answer) ? answer : [answer]).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  }
  function transport(protocol, options, callback) {
    const req = new EventEmitter()
    req.destroyed = false
    req.setTimeout = () => req
    req.destroy = (error) => {
      if (req.destroyed) return req
      req.destroyed = true
      if (error) queueMicrotask(() => req.emit('error', error))
      return req
    }
    req.end = () => {
      queueMicrotask(() => {
        if (req.destroyed) return
        const connected = (error, address, family) => {
          if (error) return req.emit('error', error)
          state.requests.push({ protocol, options, address, family })
          const reply = replies[Math.min(state.requests.length - 1, replies.length - 1)]
          const res = new PassThrough()
          res.statusCode = reply.status || 200
          res.statusMessage = 'OK'
          res.headers = reply.headers || {}
          res.rawHeaders = Object.entries(res.headers).flatMap(([key, value]) =>
            (Array.isArray(value) ? value : [value]).flatMap((item) => [key, String(item)]))
          callback(res)
          if (reply.body != null) res.write(reply.body)
          res.end()
        }
        if (options.lookup) options.lookup(options.hostname, { all: false }, connected)
        else dns.lookup(options.hostname, { all: true }).then(([entry]) => connected(null, entry.address, entry.family))
      })
    }
    return req
  }
  http.request = (options, callback) => transport('http:', options, callback)
  https.request = (options, callback) => transport('https:', options, callback)
  syncBuiltinESMExports()
  try { await run(state) } finally {
    dns.lookup = originals.lookup
    http.request = originals.http
    https.request = originals.https
    syncBuiltinESMExports()
  }
}

test('fetchBuffer rejects a redirect to a private address', async () => {
  await withStubTransport(async (state) => {
    assert.equal(await fetchBuffer('http://public.example/start.png', 5_000), null)
    assert.equal(state.requests.length, 1, 'redirect target must never be connected to')
  }, { replies: [{ status: 302, headers: { location: 'http://127.0.0.1/secret' } }] })
})

test('fetchImage rejects a redirect to a private address', async () => {
  await withStubTransport(async () => {
    assert.equal(await fetchImage('http://public.example/x.jpg'), null)
  }, { replies: [{ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }] })
})

test('fetchBuffer enforces the byte cap and still returns small bodies', async () => {
  await withStubTransport(async () => {
    assert.equal(await fetchBuffer('http://public.example/huge.bin', 5_000), null)
  }, { replies: [{ headers: { 'content-length': String(MAX_MEDIA_BYTES + 1) }, body: 'x' }] })
  await withStubTransport(async () => {
    const buf = await fetchBuffer('http://public.example/small.png', 5_000)
    assert.ok(Buffer.isBuffer(buf))
    assert.deepEqual([...buf], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  }, { replies: [{ body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) }] })
})

test('fetchImage enforces the byte cap and still returns small bodies', async () => {
  await withStubTransport(async () => {
    assert.equal(await fetchImage('http://public.example/huge.jpg'), null)
  }, { replies: [{ headers: { 'content-length': String(MAX_MEDIA_BYTES + 1) }, body: 'x' }] })
  await withStubTransport(async () => {
    const buf = await fetchImage('http://public.example/small.jpg')
    assert.ok(Buffer.isBuffer(buf))
    assert.deepEqual([...buf], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  }, { replies: [{ body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) }] })
})
