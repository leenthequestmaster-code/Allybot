// Perbaikan tagging via direktori (2026-12-04): resolve_group_mentions
// kini meresolusi nickname/alias/nama utama lewat staff-directory-service
// (4 digit akhir, unik di grup) dan mengembalikan token buram `@tagN`
// ke model — JID/nomor tidak pernah masuk hasil tool.
//
// Dijalankan: `npm test` (atau: node --test tests/resolve-group-mentions.test.js)
// Semua kasus murni — tanpa DB, tanpa model. JID di file ini SINTETIS
// (prefix 6280000000 / 628111111 / 628222222 + 4 digit akhir asli dari
// data publik) — JANGAN ganti dengan nomor asli.
//
// Catatan: `resolveDirectoryMentions` adalah seam SERVER-SIDE — hasilnya
// memang membawa JID (dipakai agent service untuk membangun mentions
// saat kirim). Yang diuji tanpa-JID di sini adalah hasil MODEL-FACING
// (match + token buram) yang disusun dari seam itu.
import assert from 'node:assert/strict'
import test from 'node:test'
import { getStaffDirectory } from '../dist/services/staff-directory-service.js'
import {
  createMentionTokenAssigner,
  resolveDirectoryMentions,
  rewriteMentionOpaqueTokens,
} from '../dist/services/allyssea-agent-service.js'

// Nomor sintetis — hanya 4 digit akhirnya yang menyamai data publik.
const KONAMI_JID = '6280000000496@s.whatsapp.net' // Konami, digit 0496
const IZUNA_JID = '6280000001678@s.whatsapp.net' // Tachibana Rei (alias Izuna), digit 1678
const VALLEN_JID = '6280000002392@s.whatsapp.net' // Vallen, digit 2392
const OTHER_JID = '6280000000001@s.whatsapp.net' // member non-staff
const COLLISION_A_JID = '6281111110496@s.whatsapp.net' // digit 0496 juga
const COLLISION_B_JID = '6282222220496@s.whatsapp.net' // digit 0496 juga
const LID_JID = '200000000000496@lid' // LID berdigit akhir 0496 — bukan nomor telepon

const GROUP_JIDS = [KONAMI_JID, IZUNA_JID, VALLEN_JID, OTHER_JID]

function noJidLeak(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.doesNotMatch(text, /@s\.whatsapp\.net|@lid|@g\.us/)
  assert.doesNotMatch(text, /\d{5,}/, 'rangkaian digit >= 5 (nomor lengkap) bocor')
  assert.ok(!('jid' in value) && !('senderJid' in value), 'hasil tool membawa JID')
}

function toModelMatches(directoryMatches) {
  const assigner = createMentionTokenAssigner()
  return directoryMatches.map((m) => ({
    query: m.query,
    name: m.name,
    mentionToken: assigner.tokenFor(m.jid),
  }))
}

test('tagging T1: Konami (alias direktori) -> 1 match ke JID grup', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Konami'], GROUP_JIDS)
  assert.equal(matches.length, 1)
  assert.equal(matches[0].query, 'Konami')
  assert.equal(matches[0].name, 'Konami')
  assert.equal(matches[0].jid, KONAMI_JID)
  assert.equal(matches[0].bare, '6280000000496')
  assert.equal(skipped.length, 0)
})

test('tagging T2: Izuna (alias Tachibana Rei) -> 1 match', () => {
  const { matches } = resolveDirectoryMentions(['Izuna'], GROUP_JIDS)
  assert.equal(matches.length, 1)
  assert.equal(matches[0].name, 'Tachibana Rei')
  assert.equal(matches[0].jid, IZUNA_JID)
})

test('tagging T3: Vallen (nama utama) -> 1 match; Valen (alias) -> orang yang sama', () => {
  const { matches } = resolveDirectoryMentions(['Vallen'], GROUP_JIDS)
  assert.equal(matches.length, 1)
  assert.equal(matches[0].jid, VALLEN_JID)
  const valen = resolveDirectoryMentions(['Valen'], GROUP_JIDS)
  assert.equal(valen.matches.length, 1)
  assert.equal(valen.matches[0].jid, VALLEN_JID)
})

test('tagging T4: Papa (contextOnly) -> 0 match, alasan context_only', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Papa'], GROUP_JIDS)
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'context_only')
})

test('tagging T5: Alaric (alias 2 orang) -> 0 match, alasan ambiguous', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Alaric'], GROUP_JIDS)
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'ambiguous')
})

test('tagging T6: Guider (jabatan, bukan orang) -> 0 match, alasan role', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Guider'], GROUP_JIDS)
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'role')
})

test('tagging T7: nama yang tidak ada -> 0 match, alasan not_found', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Zorblax'], GROUP_JIDS)
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'not_found')
})

test('tagging T8: kasus live 19:23 [Konami, Izuna, Guider, Vallen, Papa] -> 3 match + 2 alasan', () => {
  const { matches, skipped } = resolveDirectoryMentions(
    ['Konami', 'Izuna', 'Guider', 'Vallen', 'Papa'],
    GROUP_JIDS,
  )
  assert.equal(matches.length, 3)
  assert.deepEqual(
    matches.map((m) => m.name),
    ['Konami', 'Tachibana Rei', 'Vallen'],
  )
  assert.deepEqual(
    skipped.map((s) => [s.query, s.reason]),
    [['Guider', 'role'], ['Papa', 'context_only']],
  )
  // Hasil model-facing dari kasus ini: token buram saja, tanpa JID.
  noJidLeak(toModelMatches(matches))
})

test('tagging T9: digit tabrakan di grup -> 0 match, alasan digit_collision', () => {
  const { matches, skipped } = resolveDirectoryMentions(
    ['Konami'],
    [COLLISION_A_JID, COLLISION_B_JID, OTHER_JID],
  )
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'digit_collision')
})

test('tagging T10: LID tidak pernah diresolusi meski digit akhirnya sama', () => {
  const { matches, skipped } = resolveDirectoryMentions(['Konami'], [LID_JID, OTHER_JID])
  assert.equal(matches.length, 0)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'not_in_group')
})

test('tagging T11: resolveMentionTarget — aturan keras di service direktori', () => {
  const dir = getStaffDirectory()
  assert.deepEqual(
    { status: dir.resolveMentionTarget('Konami').status, digits: dir.resolveMentionTarget('Konami').digits },
    { status: 'unique', digits: '0496' },
  )
  assert.equal(dir.resolveMentionTarget('Alaric').status, 'ambiguous')
  assert.equal(dir.resolveMentionTarget('Papa').status, 'context_only')
  assert.equal(dir.resolveMentionTarget('Mama').status, 'context_only')
  assert.equal(dir.resolveMentionTarget('Guider').status, 'role')
  assert.equal(dir.resolveMentionTarget('CST').status, 'role')
  assert.equal(dir.resolveMentionTarget('Zorblax').status, 'not_found')
  // Substring longgar (min 3 karakter) tetap unik bila 1 orang.
  assert.equal(dir.resolveMentionTarget('Kona').status, 'unique')
  assert.equal(dir.resolveMentionTarget('Kona').digits, '0496')
})

test('tagging T12: token buram stabil per JID, berurutan per turn', () => {
  const assigner = createMentionTokenAssigner()
  assert.equal(assigner.tokenFor(KONAMI_JID), '@tag1')
  assert.equal(assigner.tokenFor(IZUNA_JID), '@tag2')
  assert.equal(assigner.tokenFor(KONAMI_JID), '@tag1')
  assert.equal(assigner.tokenFor(VALLEN_JID), '@tag3')
})

test('tagging T13: rewriteMentionOpaqueTokens mengubah @tagN jadi @<nomor> server-side', () => {
  const out = rewriteMentionOpaqueTokens('Halo @tag1 dan @tag2, cek @tag1 lagi!', [
    { token: '@tag1', bare: '6280000000496' },
    { token: '@tag2', bare: '6280000001678' },
  ])
  assert.equal(out, 'Halo @6280000000496 dan @6280000001678, cek @6280000000496 lagi!')
  // Token yang bukan hasil resolve tidak diubah.
  assert.equal(
    rewriteMentionOpaqueTokens('Hai @tag9!', [{ token: '@tag1', bare: '6280000000496' }]),
    'Hai @tag9!',
  )
})

test('tagging T14: query tak peduli kapitalisasi; duplikat tidak ganda', () => {
  const { matches, skipped } = resolveDirectoryMentions(['konami', 'KONAMI', 'Izuna'], GROUP_JIDS)
  assert.equal(matches.length, 2)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].reason, 'duplicate')
})
