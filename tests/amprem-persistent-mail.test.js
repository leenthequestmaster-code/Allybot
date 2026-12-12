// Tes hermetik inbox persisten !am auto (mock Mail.tm, tanpa jaringan).
// Env sesi/kunci diarahkan ke tmp SEBELUM import modul dist.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'amprem-mail-'))
process.env.AMPREM_SESSIONS_PATH = join(tmp, 'sessions.json')
process.env.AMPREM_MAIL_SECRET = 'test-secret-amprem-mail'

const tempmail = await import('../dist/services/tempmail.js')
const session = await import('../dist/services/amprem-auto-session.js')

const realFetch = globalThis.fetch
function mockFetch(handler) {
  globalThis.fetch = async (url, init) => {
    const r = handler(String(url), init ?? {})
    return {
      status: r.status,
      json: async () => r.json,
    }
  }
}
function restoreFetch() {
  globalThis.fetch = realFetch
}

test('mail.tm create: akun+password+token, password tidak kosong', async () => {
  const calls = []
  mockFetch((url, init) => {
    calls.push(url)
    if (url.endsWith('/domains')) {
      return { status: 200, json: { 'hydra:member': [{ isActive: true, domain: 'example.tm' }] } }
    }
    if (url.endsWith('/accounts')) {
      const body = JSON.parse(init.body)
      assert.match(body.address, /^am[0-9a-f]+@example\.tm$/)
      assert.ok(body.password.length >= 16)
      return { status: 201, json: { id: 'acc-1', address: body.address } }
    }
    if (url.endsWith('/token')) return { status: 200, json: { token: 'jwt-awal' } }
    throw new Error(`unexpected ${url}`)
  })
  try {
    const inbox = await tempmail.createTempInbox(['mail.tm'])
    assert.equal(inbox.provider, 'mail.tm')
    assert.equal(inbox.token, 'jwt-awal')
    assert.ok(inbox.password && inbox.password.length >= 16)
    assert.equal(inbox.extra, 'acc-1')
  } finally {
    restoreFetch()
  }
})

test('login ulang + baca inbox: JWT lama kedaluwarsa tetap bisa baca via password', async () => {
  mockFetch((url, init) => {
    if (url.endsWith('/token')) {
      const body = JSON.parse(init.body)
      assert.equal(body.address, 'amabc@example.tm')
      assert.equal(body.password, 'pw-rahasia')
      return { status: 200, json: { token: 'jwt-baru' } }
    }
    if (url.endsWith('/messages')) {
      assert.equal(init.headers.Authorization, 'Bearer jwt-baru')
      return { status: 200, json: { 'hydra:member': [{ id: 'm1' }] } }
    }
    if (url.endsWith('/messages/m1')) {
      return {
        status: 200,
        json: {
          from: { address: 'noreply@alight-creative.firebaseapp.com' },
          subject: 'Verifikasi ganti email',
          text: 'Kode verifikasi kamu: 482913\nhttps://alight-creative.firebaseapp.com/__/auth/links?link=x&oobCode=y',
          html: [],
          createdAt: new Date().toISOString(),
        },
      }
    }
    throw new Error(`unexpected ${url}`)
  })
  try {
    const res = await tempmail.readInboxWithRetry({
      email: 'amabc@example.tm',
      token: 'jwt-kedaluwarsa',
      provider: 'mail.tm',
      password: 'pw-rahasia',
    })
    assert.equal(res.expired, false)
    assert.equal(res.messages.length, 1)
    assert.equal(
      tempmail.extractVerificationCode(res.messages[0].subject, res.messages[0].body),
      '482913',
    )
    assert.ok(tempmail.extractAllLinks(res.messages[0].body).length >= 1)
  } finally {
    restoreFetch()
  }
})

test('login ditolak 401 = akun mati (expired jujur)', async () => {
  mockFetch((url) => {
    if (url.endsWith('/token')) return { status: 401, json: { message: 'Invalid credentials' } }
    throw new Error(`unexpected ${url}`)
  })
  try {
    const res = await tempmail.readInboxWithRetry({
      email: 'amabc@example.tm',
      token: 'jwt-lama',
      provider: 'mail.tm',
      password: 'pw-salah',
    })
    assert.deepEqual(res, { messages: [], expired: true })
  } finally {
    restoreFetch()
  }
})

test('fallback: mail.tm gagal -> tempmail.lol; mailboxtemp (publik) tidak pernah dibuat', async () => {
  const seen = []
  mockFetch((url) => {
    seen.push(url)
    if (url.includes('api.mail.tm')) return { status: 500, json: {} }
    if (url.includes('mailboxtemp')) throw new Error('mailboxtemp tidak boleh dipanggil')
    if (url.includes('tempmail.lol')) {
      return { status: 201, json: { address: 'x@tempmail.lol', token: 'tml-token' } }
    }
    throw new Error(`unexpected ${url}`)
  })
  try {
    // config lama yang masih memuat mailboxtemp harus dilewati
    const inbox = await tempmail.createTempInbox(['mail.tm', 'mailboxtemp', 'tempmail.lol'])
    assert.equal(inbox.provider, 'tempmail.lol')
    assert.ok(!seen.some((u) => u.includes('mailboxtemp')))
  } finally {
    restoreFetch()
  }
})

test('extractVerificationCode: konteks kode saja, bukan angka acak', () => {
  assert.equal(tempmail.extractVerificationCode('Kode OTP: 1234'), '1234')
  assert.equal(tempmail.extractVerificationCode('your verification code is 998877'), '998877')
  assert.equal(tempmail.extractVerificationCode('Premium aktif sampai 2027, harga 1000'), null)
  assert.equal(tempmail.extractVerificationCode('halo\n123456\nterima kasih'), '123456')
})

test('sesi: password+token terenkripsi di file, TTL mail.tm 7 hari, restore dekripsi', async () => {
  session.saveAutoSession('628111@s.whatsapp.net', {
    email: 'amabc@example.tm',
    token: 'jwt-awal',
    provider: 'mail.tm',
    extra: 'acc-1',
    password: 'pw-rahasia',
  })
  const acc = session.getAutoSession('628111@s.whatsapp.net')
  assert.equal(acc.password, 'pw-rahasia')
  assert.equal(acc.expiresAt - acc.createdAt, 7 * 24 * 60 * 60 * 1000)

  // tunggu debounce persist 500ms
  await new Promise((r) => setTimeout(r, 800))
  const raw = readFileSync(process.env.AMPREM_SESSIONS_PATH, 'utf8')
  assert.ok(!raw.includes('pw-rahasia'), 'password plaintext di file!')
  assert.ok(!raw.includes('jwt-awal'), 'token plaintext di file!')
  assert.ok(raw.includes('passwordEnc'))
  assert.ok(raw.includes('tokenEnc'))

  session.restoreAutoSessions()
  const restored = session.findAccount('628111@s.whatsapp.net', 'amabc@example.tm')
  assert.equal(restored.password, 'pw-rahasia')
  assert.equal(restored.token, 'jwt-awal')
})

test('sesi fallback provider: TTL temp pendek 30 menit', () => {
  session.saveAutoSession('628222@s.whatsapp.net', {
    email: 'x@tempmail.lol',
    token: 'tml-token',
    provider: 'tempmail.lol',
  })
  const acc = session.getAutoSession('628222@s.whatsapp.net')
  assert.equal(acc.expiresAt - acc.createdAt, 30 * 60 * 1000)
})
