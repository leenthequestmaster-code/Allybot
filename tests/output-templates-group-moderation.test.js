import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  GROUP_DIVIDER,
  MODERATION_DIVIDER,
  groupField,
  groupNote,
  moderationField,
  moderationNote,
  renderGroupFrame,
  renderModerationFrame,
} from '../dist/services/output-templates-group-moderation.js'
import { decideOutputText } from '../dist/services/output-formatter.js'

const FOOTER = '*© Allyssea Roleplay Community*'

test('motif group persis: header, divider 18, bullet, footer info resmi', () => {
  assert.equal([...GROUP_DIVIDER].length, 18)
  assert.equal(
    renderGroupFrame('Group Prefix', [
      groupField('Prefix Aktif', '`##`'),
      groupField('Sumber', 'Override grup'),
      groupField('Prefix Global', '`!`'),
      groupField('Bahasa', 'id'),
      groupNote('Reset ke global: `##setprefix default`'),
    ], { footer: true }),
    [
      '「 ✦ *Group Prefix* ✦ 」',
      '┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '▸ *Prefix Aktif:* `##`',
      '▸ *Sumber:* Override grup',
      '▸ *Prefix Global:* `!`',
      '▸ *Bahasa:* id',
      '◦ Reset ke global: `##setprefix default`',
      FOOTER,
    ].join('\n'),
  )
})

test('motif moderation persis: konfirmasi singkat tanpa footer, maks 4 baris', () => {
  assert.equal([...MODERATION_DIVIDER].length, 18)
  const text = renderModerationFrame('Member Di-mute', [
    '▪ @628123 berhasil di-mute selama 10 menit.',
    moderationNote('Setiap pesannya akan dihapus otomatis.'),
  ])
  assert.equal(
    text,
    [
      '【 ❖ *Member Di-mute* ❖ 】',
      '━━━━━━━━━━━━━━━━━━',
      '▪ @628123 berhasil di-mute selama 10 menit.',
      '▫ Setiap pesannya akan dihapus otomatis.',
    ].join('\n'),
  )
  assert.ok(text.split('\n').length <= 4)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('info moderation ber-footer, field dan catatan beda bullet', () => {
  assert.equal(
    renderModerationFrame('Filter Otomatis Grup', [
      moderationField('Antilink', '*ON*'),
      moderationField('Antispam', '*OFF*'),
      moderationNote('Admin grup bebas kecuali mode strict; Owner/Moderator selalu bebas.'),
    ], { footer: true }),
    [
      '【 ❖ *Filter Otomatis Grup* ❖ 】',
      '━━━━━━━━━━━━━━━━━━',
      '▪ *Antilink:* *ON*',
      '▪ *Antispam:* *OFF*',
      '▫ Admin grup bebas kecuali mode strict; Owner/Moderator selalu bebas.',
      FOOTER,
    ].join('\n'),
  )
})

test('daftar panjang: bingkai saja, isi daftar apa adanya', () => {
  const items = [
    '▪ [abcd1234] @628123 (active) — spam link',
    '▪ [efgh5678] @628456 (active) — kata kasar',
  ]
  const text = renderModerationFrame('Daftar Peringatan (Warnings)', items, { footer: true })
  assert.equal(
    text,
    [
      '【 ❖ *Daftar Peringatan (Warnings)* ❖ 】',
      '━━━━━━━━━━━━━━━━━━',
      ...items,
      FOOTER,
    ].join('\n'),
  )
})

test('mention, prefix dinamis, dan teks kustom utuh di dalam bingkai', () => {
  const custom = 'Pengumuman *penting* @628999\nBaris kedua {{user}} tetap utuh.'
  const text = renderModerationFrame('TAG ALL PANGGILAN ANGGOTA', [
    moderationNote(`Pesan: ${custom}`),
    '',
    '@628123 @628456',
  ])
  assert.match(text, /Pengumuman \*penting\* @628999\nBaris kedua \{\{user\}\} tetap utuh\./)
  assert.match(text, /\n@628123 @628456$/)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)

  const rules = renderModerationFrame('Aturan Grup Disimpan', [
    '▪ Aturan grup berhasil disimpan.',
    '',
    '1. Saling menghormati.\n2. Dilarang spam.',
  ])
  assert.match(rules, /1\. Saling menghormati\.\n2\. Dilarang spam\.$/)
})

test('error formal singkat tanpa footer (audit corrupt)', () => {
  const text = renderModerationFrame('Verifikasi Audit Moderasi', [
    '▪ [AUDIT CHAIN CORRUPT] Integritas audit terputus pada event ID: 42!',
    moderationNote('Segera periksa log database!'),
  ])
  assert.equal(text.split('\n').length, 4)
  assert.doesNotMatch(text, /Allyssea Roleplay Community/)
})

test('formatter mode on tidak merender ulang ornamen group/moderation', () => {
  const group = renderGroupFrame('Informasi Pengguna', [
    groupField('Nomor', '+628123'),
    groupField('Role', 'Admin Grup'),
  ], { footer: true })
  const moderation = renderModerationFrame('Peringatan Diberikan', [
    '▪ @628123 mendapat peringatan ke-1/3.',
    moderationNote('Alasan: spam (ID: abcd1234)'),
  ])
  for (const mode of ['off', 'shadow', 'on']) {
    for (const [text, category, command] of [
      [group, 'group', 'info'],
      [moderation, 'moderation', 'warn'],
    ]) {
      const decision = decideOutputText({ legacyText: text, category, command, mode })
      assert.equal(decision.text, text)
      assert.equal(decision.applied, false)
    }
  }
})
