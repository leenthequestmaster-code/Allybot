import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHLONA_CAPTIONS,
  CHLONA_PORTRAIT_MAX_BYTES,
  CHLONA_VISUAL_DIR,
  ChlonaPortraitPicker,
  filterPortraitEntries,
  listPortraits,
  mimeTypeForPortrait,
  pickChlonaCaption,
} from '../dist/services/chlona-visual-service.js'

const fakePortraits = (count) =>
  Array.from({ length: count }, (_, i) => ({
    fileName: `chlona-00${i + 1}.jpg`,
    filePath: `/x/chlona-00${i + 1}.jpg`,
    mimeType: 'image/jpeg',
    sizeBytes: 1024,
  }))

test('mimeTypeForPortrait mengenali jpg/png/webp dan menolak yang lain', () => {
  assert.equal(mimeTypeForPortrait('a.jpg'), 'image/jpeg')
  assert.equal(mimeTypeForPortrait('a.JPEG'), 'image/jpeg')
  assert.equal(mimeTypeForPortrait('a.PNG'), 'image/png')
  assert.equal(mimeTypeForPortrait('a.webp'), 'image/webp')
  assert.equal(mimeTypeForPortrait('a.txt'), undefined)
  assert.equal(mimeTypeForPortrait('a'), undefined)
})

test('filterPortraitEntries membuang non-gambar, kosong, dan di atas batas kirim', () => {
  const kept = filterPortraitEntries([
    { name: 'a.jpg', sizeBytes: 100 },
    { name: 'b.PNG', sizeBytes: 100 },
    { name: 'c.txt', sizeBytes: 100 },
    { name: 'd.jpg', sizeBytes: 0 },
    { name: 'e.jpg', sizeBytes: CHLONA_PORTRAIT_MAX_BYTES },
    { name: 'f.jpg', sizeBytes: CHLONA_PORTRAIT_MAX_BYTES + 1 },
  ])
  assert.deepEqual(
    kept.map((e) => e.name),
    ['a.jpg', 'b.PNG', 'e.jpg'],
  )
})

test('picker shuffle-bag: semua potret muncul sekali sebelum ada yang berulang', () => {
  const picker = new ChlonaPortraitPicker(fakePortraits(5), () => 0)
  const firstFive = Array.from({ length: 5 }, () => picker.next()?.fileName)
  assert.equal(new Set(firstFive).size, 5)
  assert.deepEqual([...firstFive].sort(), fakePortraits(5).map((p) => p.fileName).sort())
  // Tas ke-6 = reshuffle: tetap salah satu dari lima, bukan undefined.
  assert.ok(fakePortraits(5).some((p) => p.fileName === picker.next()?.fileName))
  assert.equal(new ChlonaPortraitPicker([]).next(), undefined)
})

test('caption tidak pernah sama dua kali berurutan, tanpa pohon, pendek', () => {
  assert.ok(CHLONA_CAPTIONS.length >= 5)
  let prev = ''
  for (let i = 0; i < 30; i++) {
    const caption = pickChlonaCaption()
    assert.ok(CHLONA_CAPTIONS.includes(caption))
    assert.notEqual(caption, prev, `caption berulang di pick ${i}`)
    assert.ok(!caption.includes('🌳'), 'caption tidak boleh membawa pohon')
    assert.ok(caption.length > 0 && caption.length <= 1000)
    prev = caption
  }
})

test('listPortraits pada direktori temp memfilter non-gambar', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chlona-visual-'))
  await writeFile(join(dir, 'a.jpg'), Buffer.alloc(10))
  await writeFile(join(dir, 'b.png'), Buffer.alloc(10))
  await writeFile(join(dir, 'c.txt'), Buffer.alloc(10))
  const found = await listPortraits(dir)
  assert.deepEqual(
    found.map((p) => p.fileName),
    ['a.jpg', 'b.png'],
  )
  assert.equal(found[0].mimeType, 'image/jpeg')
  assert.equal(found[1].mimeType, 'image/png')
})

test('perpustakaan nyata: 210 potret, semua dalam batas kirim', async (t) => {
  // Perpustakaan visual/ git-ignored: tidak ada di checkout bersih/worktree.
  // Di lingkungan deploy (visual/ ada) tes ini tetap wajib lolos.
  if (!existsSync(CHLONA_VISUAL_DIR)) t.skip('visual/Chlona tidak tersedia di checkout ini — kasus perpustakaan nyata dilewati')
  const portraits = await listPortraits()
  assert.equal(portraits.length, 210)
  assert.equal(portraits[0].fileName.startsWith('chlona-'), true)
  for (const p of portraits) {
    assert.ok(p.mimeType.startsWith('image/'))
    assert.ok(p.sizeBytes > 0 && p.sizeBytes <= CHLONA_PORTRAIT_MAX_BYTES)
  }
})
