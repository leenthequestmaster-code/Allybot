// Matriks urutan lookup (paket uji skala, 2026-12-05): nama/alias staff
// persis mengalahkan jabatan; substring jabatan hanya awalan kata.
// Dijalankan: `npm test` (atau: node --test tests/lookup-order.test.js)
import assert from 'node:assert/strict'
import test from 'node:test'
import { getStaffDirectory } from '../dist/services/staff-directory-service.js'

test('lookup: nama/alias staff persis mengalahkan jabatan (Raka -> Aratta)', () => {
  const svc = getStaffDirectory()
  const res = svc.lookup('Raka')
  assert.equal(res.found, true)
  assert.equal(res.kind, 'person')
  assert.equal(res.primaryName, 'Aratta')
  assert.deepEqual(svc.resolveMentionTarget('Raka'), { status: 'unique', digits: '0599', displayName: 'Aratta', role: 'Community Support Team' })
})

test('lookup: jabatan persis + awalan kata tetap jadi role', () => {
  const svc = getStaffDirectory()
  const cases = [
    ['Sarakan', 'Archon of Sarakan'],
    ['sara', 'Archon of Sarakan'],
    ['astre', 'Director of Magi Astrentia'],
    ['black', 'Director of Blacksmith'],
    ['orstel', 'Archon of Orstelch'],
    ['Head of Artificer', 'Head of Artificer'],
  ]
  for (const [q, role] of cases) {
    const res = svc.lookup(q)
    assert.equal(res.found, true, q)
    assert.equal(res.kind, 'role', q)
    assert.equal(res.role, role, q)
  }
})

test('lookup: "kana" bukan jabatan (bukan awalan kata "sarakan")', () => {
  const svc = getStaffDirectory()
  const res = svc.lookup('kana')
  assert.equal(res.found, false)
  assert.notEqual(res.kind, 'role')
})

test('lookup: awalan kata yang ambigu / bukan awalan -> jujur (magi, astra, smith)', () => {
  const svc = getStaffDirectory()
  // "magi" awalan dari DUA kata jabatan (Magi Astrentia + Magistrate)
  // -> ambigu, bukan menebak satu.
  const magi = svc.lookup('magi')
  assert.equal(magi.kind, 'ambiguous')
  assert.deepEqual([...magi.candidates].sort(), ['Director of Magi Astrentia', 'Head of Magistrate'])
  // "astra" BUKAN awalan "astrentia" (huruf ke-5 'e' vs 'a') -> tidak ketemu.
  assert.equal(svc.lookup('astra').kind, 'not_found')
  // "smith" bukan kata dan bukan awalan kata "blacksmith" -> tidak ketemu.
  assert.equal(svc.lookup('smith').kind, 'not_found')
})

test('lookup: "cst"/"guider" -> role CST; "archon"/"director" ambigu', () => {
  const svc = getStaffDirectory()
  for (const q of ['cst', 'guider']) {
    const res = svc.lookup(q)
    assert.equal(res.kind, 'role', q)
    assert.equal(res.role, 'Community Support Team', q)
  }
  const archon = svc.lookup('archon')
  assert.equal(archon.kind, 'ambiguous')
  assert.equal(archon.candidates?.length, 7)
  assert.equal(svc.lookup('director').kind, 'ambiguous')
})

test('lookup: Renzz vs Reyhan tidak pernah tertukar', () => {
  const svc = getStaffDirectory()
  assert.equal(svc.lookup('renzz').primaryName, 'Renzz')
  assert.equal(svc.lookup('reyhan').primaryName, 'Reyhan')
  assert.deepEqual(svc.resolveMentionTarget('renz'), { status: 'unique', digits: '9076', displayName: 'Renzz', role: 'Gameplay Operations Team' })
  assert.deepEqual(svc.resolveMentionTarget('rey'), { status: 'unique', digits: '2379', displayName: 'Reyhan', role: 'Community Support Team' })
  assert.deepEqual(svc.resolveMentionTarget('r.'), { status: 'unique', digits: '9076', displayName: 'Renzz', role: 'Gameplay Operations Team' })
  assert.deepEqual(svc.resolveMentionTarget('leonhard'), { status: 'unique', digits: '2379', displayName: 'Reyhan', role: 'Community Support Team' })
  // "ren" ambigu: Renzz ("renzz") + Kurenai Reiru ("kurenai") sama-sama
  // mengandung "ren" — resolver wajib mengaku ambigu, bukan menebak.
  const ren = svc.resolveMentionTarget('ren')
  assert.equal(ren.status, 'ambiguous')
})
