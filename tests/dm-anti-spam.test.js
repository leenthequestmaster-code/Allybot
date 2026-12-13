import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { SendGate, isDmJid } from '../dist/whatsapp.js'

test('isDmJid only matches private chats', () => {
  assert.equal(isDmJid('628123@s.whatsapp.net'), true)
  assert.equal(isDmJid('123456@lid'), true)
  assert.equal(isDmJid('120363@g.us'), false)
  assert.equal(isDmJid('status@broadcast'), false)
})

test('DM permits are spaced serially, high priority bypasses', async () => {
  const gate = new SendGate({ dmSpacingMinMs: 60, dmSpacingMaxMs: 60, dmCapPerMinute: 100 })
  const start = Date.now()
  const order = []
  const jobs = [0, 1, 2].map((i) =>
    gate.acquireDmPermit('low').then(() => order.push([i, Date.now() - start])),
  )
  // Interaktif tidak menunggu antrean DM massal.
  await gate.acquireDmPermit('high')
  assert.ok(Date.now() - start < 50, 'high priority should not wait')
  await Promise.all(jobs)
  assert.deepEqual(order.map(([i]) => i), [0, 1, 2])
  assert.ok(order[1][1] >= 50, `second DM too fast: ${order[1][1]}ms`)
  assert.ok(order[2][1] >= 110, `third DM too fast: ${order[2][1]}ms`)
})

test('DM cap per minute holds excess permits', async () => {
  const gate = new SendGate({ dmSpacingMinMs: 0, dmSpacingMaxMs: 0, dmCapPerMinute: 2, dmCapWindowMs: 250 })
  const start = Date.now()
  await gate.acquireDmPermit('normal')
  await gate.acquireDmPermit('normal')
  let thirdGranted = false
  const third = gate.acquireDmPermit('normal').then(() => { thirdGranted = true })
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(thirdGranted, false, 'third DM within cap window must wait')
  assert.equal(gate.getDmWaiterCount(), 1)
  await third
  assert.ok(Date.now() - start >= 220, 'third DM granted only after cap window slides')
})

test('DM dedupeKey coalesces retries and full queue rejects', async () => {
  const gate = new SendGate({ dmSpacingMinMs: 80, dmSpacingMaxMs: 80, dmCapPerMinute: 100, dmMaxWaiters: 2 })
  const a = gate.acquireDmPermit('low', 'ww-card:1')
  const b = gate.acquireDmPermit('low', 'ww-card:1')
  assert.equal(a, b, 'same dedupeKey returns the same pending permit')
  const c = gate.acquireDmPermit('low', 'ww-card:2')
  await assert.rejects(gate.acquireDmPermit('low', 'ww-card:3'), /DM queue full/)
  await Promise.all([a, c])
  assert.equal(gate.getDmWaiterCount(), 0)
})

test('Werewolf spectator gate never DMs non-players', () => {
  const src = readFileSync(new URL('../src/framework/plugins/arcade.ts', import.meta.url), 'utf8')
  assert.ok(!src.includes('Sesi *Werewolf* sedang berlangsung di grup. Penonton'), 'spectator warning DM must be gone')
  assert.ok(src.includes('Pengingat Arena Werewolf'), 'collective group reminder stays')
  assert.ok(src.includes("priority: 'low'"), 'player DMs go through low-priority DM queue')
})
