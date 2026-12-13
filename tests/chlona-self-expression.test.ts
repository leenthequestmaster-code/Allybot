/**
 * Ekspresi diri AI Chlona (stiker chibi + potret) — hermetik, mock kirim.
 * Keputusan Vallen 13 Des 2026: alat persona, bukan fitur command.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  CHLONA_SELF_EXPRESSION_GUIDANCE,
  CHLONA_STICKER_SLUGS,
  CROSS_EXPRESSION_GAP_MS,
  PORTRAIT_COOLDOWN_MS,
  SelfExpressionCooldown,
  STICKER_COOLDOWN_MS,
  executeSendChlonaPortrait,
  executeSendChlonaSticker,
  sanitizePortraitCaption,
  type SelfExpressionDeps,
} from '../src/services/chlona-self-expression.js'
import {
  ALL_AGENT_TOOLS,
  CHAT_CORE_TOOLS,
  FAST_LANE_ESCALATION_TOOLS,
  selectToolsForTurn,
} from '../src/services/agent-tool-router.js'

const CHAT = '120363200000000301@g.us'

function harness(overrides: Partial<SelfExpressionDeps> = {}) {
  const sent: { remoteJid: string; payload: { kind: string; caption?: string } }[] = []
  let now = 1_000_000
  const cooldown = new SelfExpressionCooldown(() => now)
  const deps: SelfExpressionDeps = {
    chatJid: CHAT,
    contextPolicy: 'full',
    cooldown,
    sendMedia: async (remoteJid, payload) => {
      sent.push({ remoteJid, payload })
    },
    loadSticker: async () =>
      new Uint8Array(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(16)])),
    nextPortrait: async () => ({
      fileName: 'potret-001.jpg',
      filePath: '/rahasia/potret-001.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 10,
    }),
    loadPortrait: async () => ({ data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }),
    pickCaption: () => 'Ini aku hari ini.',
    ...overrides,
  }
  return { sent, deps, cooldown, advance: (ms: number) => { now += ms } }
}

describe('ekspresi diri: stiker', () => {
  test('slug valid terkirim sebagai stiker, hasil tanpa path/nama berkas/JID', async () => {
    const h = harness()
    const result = await executeSendChlonaSticker({ expression: 'tertawa_ngakak' }, h.deps)
    assert.equal(result.ok, true)
    assert.equal(result.sent, 'sticker')
    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0]!.payload.kind, 'sticker')
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes(CHAT))
    assert.ok(!serialized.includes('.webp'))
    assert.ok(!serialized.includes('/'))
  })

  test('slug tidak dikenal ditolak + katalog slug diberikan', async () => {
    const h = harness()
    const result = await executeSendChlonaSticker({ expression: 'ekspresi_ngawur_xyz' }, h.deps)
    assert.equal(result.ok, false)
    assert.equal(h.sent.length, 0)
    assert.ok(result.note.includes(CHLONA_STICKER_SLUGS[0]!))
  })

  test('cooldown stiker 1/10 menit per chat, chat lain bebas', async () => {
    const h = harness()
    assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, true)
    const second = await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)
    assert.equal(second.ok, false)
    assert.equal(second.error, 'cooldown-ekspresi')
    const otherChat = await executeSendChlonaSticker(
      { expression: 'minum_kopi' },
      { ...h.deps, chatJid: '6281200000000@s.whatsapp.net' },
    )
    assert.equal(otherChat.ok, true)
    h.advance(STICKER_COOLDOWN_MS + 1)
    assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, true)
  })

  test('kirim gagal tidak membakar cooldown', async () => {
    let fail = true
    const h = harness({
      sendMedia: async () => {
        if (fail) throw new Error('socket mati')
      },
    })
    assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, false)
    fail = false
    assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, true)
  })
})

describe('ekspresi diri: potret', () => {
  test('potret terkirim dengan caption mood ter-sanitasi, tanpa path/nama berkas', async () => {
    const h = harness()
    const result = await executeSendChlonaPortrait(
      { caption: '*Nih* aku https://contoh.invalid @628123456789' },
      h.deps,
    )
    assert.equal(result.ok, true)
    assert.equal(result.sent, 'portrait')
    assert.equal(h.sent[0]!.payload.kind, 'image')
    assert.equal(h.sent[0]!.payload.caption, 'Nih aku')
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes('potret-001'))
    assert.ok(!serialized.includes('/rahasia'))
    assert.ok(!serialized.includes(CHAT))
  })

  test('caption kosong memakai caption persona bawaan', async () => {
    const h = harness()
    const result = await executeSendChlonaPortrait({}, h.deps)
    assert.equal(result.caption, 'Ini aku hari ini.')
  })

  test('cooldown potret 1/60 menit + jeda silang anti dobel', async () => {
    const h = harness()
    assert.equal((await executeSendChlonaPortrait({}, h.deps)).ok, true)
    // Jeda silang: stiker langsung sesudah potret ditahan.
    const sticker = await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)
    assert.equal(sticker.ok, false)
    h.advance(CROSS_EXPRESSION_GAP_MS + 1)
    assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, true)
    // Potret kedua masih cooldown panjang.
    const portrait = await executeSendChlonaPortrait({}, h.deps)
    assert.equal(portrait.ok, false)
    h.advance(PORTRAIT_COOLDOWN_MS)
    assert.equal((await executeSendChlonaPortrait({}, h.deps)).ok, true)
  })

  test('perpustakaan kosong jujur, tidak membakar cooldown', async () => {
    let empty = true
    const h = harness({
      nextPortrait: async () =>
        empty
          ? undefined
          : { fileName: 'x.jpg', filePath: '/x.jpg', mimeType: 'image/jpeg', sizeBytes: 1 },
    })
    assert.equal((await executeSendChlonaPortrait({}, h.deps)).ok, false)
    empty = false
    assert.equal((await executeSendChlonaPortrait({}, h.deps)).ok, true)
  })
})

describe('ekspresi diri: guard konteks + router', () => {
  test('moderator_only dan silent tidak pernah menerima ekspresi', async () => {
    for (const contextPolicy of ['moderator_only', 'silent'] as const) {
      const h = harness({ contextPolicy })
      assert.equal((await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)).ok, false)
      assert.equal((await executeSendChlonaPortrait({}, h.deps)).ok, false)
      assert.equal(h.sent.length, 0)
    }
  })

  test('tanpa sendMedia jujur tidak tersedia', async () => {
    const h = harness({ sendMedia: undefined })
    const result = await executeSendChlonaSticker({ expression: 'minum_kopi' }, h.deps)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'media-tidak-tersedia')
  })

  test('dua tool ekspresi di chat_core (11), set penuh 31, eskalasi fast lane memuatnya', () => {
    assert.equal(CHAT_CORE_TOOLS.length, 11)
    assert.ok(CHAT_CORE_TOOLS.includes('send_chlona_sticker'))
    assert.ok(CHAT_CORE_TOOLS.includes('send_chlona_portrait'))
    assert.equal(ALL_AGENT_TOOLS.length, 31)
    assert.ok(FAST_LANE_ESCALATION_TOOLS.includes('send_chlona_sticker'))
    const selection = selectToolsForTurn({ messageText: 'halo apa kabar' })
    assert.ok(selection.tools.includes('send_chlona_sticker'))
    assert.ok(selection.tools.includes('send_chlona_portrait'))
  })

  test('panduan persona kecenderungan, bukan pola; caption sanitasi', () => {
    assert.ok(CHLONA_SELF_EXPRESSION_GUIDANCE.includes('kecenderungan, bukan kewajiban'))
    assert.ok(CHLONA_SELF_EXPRESSION_GUIDANCE.includes('jangan spam'))
    assert.equal(sanitizePortraitCaption('  '), undefined)
    assert.equal(sanitizePortraitCaption('halo   dunia'), 'halo dunia')
  })
})
