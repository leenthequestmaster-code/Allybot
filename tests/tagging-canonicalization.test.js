// Tagging determinism (paket uji skala, 2026-12-05): kanonikalisasi LID
// + role di match. JID di file ini SINTETIS (prefix 6280000000 +
// 4 digit akhir asli dari data publik) — JANGAN ganti dengan nomor asli.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addCandidateTo,
  canonicalCandidateJid,
  resolveDirectoryMentions,
} from '../dist/services/allyssea-agent-service.js'
import { getStaffDirectory } from '../dist/services/staff-directory-service.js'

const fakeAliases = (jid) => {
  if (jid === '6285218201678:12@lid') {
    return ['6285218201678:12@lid', '6285218201678@lid', '6285218201678@s.whatsapp.net', '6285218201678']
  }
  if (jid === '6281234567890:5@lid') return ['6281234567890:5@lid', '6281234567890@lid'] // tanpa pemetaan
  return [jid]
}

test('canonicalCandidateJid: @lid terpeta -> bentuk @s.whatsapp.net', () => {
  assert.equal(canonicalCandidateJid(fakeAliases, '6285218201678:12@lid'), '6285218201678@s.whatsapp.net')
  assert.equal(canonicalCandidateJid(fakeAliases, '6285218201678@s.whatsapp.net'), '6285218201678@s.whatsapp.net')
  assert.equal(canonicalCandidateJid(fakeAliases, '6281234567890:5@lid'), '6281234567890:5@lid')
  assert.equal(canonicalCandidateJid(undefined, '6281234567890:5@lid'), '6281234567890:5@lid')
})

test('addCandidateTo: LID + nomor jadi satu kunci, nama direktori menang atas digit', () => {
  const map = new Map()
  addCandidateTo(map, fakeAliases, '6285218201678:12@lid', 'Rei', ['Izuna'])
  assert.equal(map.size, 1)
  assert.equal(map.get('6285218201678@s.whatsapp.net').name, 'Rei')
  // Metadata datang belakangan dengan nama digit mentah: nama asli dipertahankan, alias digabung.
  addCandidateTo(map, fakeAliases, '6285218201678@s.whatsapp.net', '6285218201678', [])
  assert.equal(map.size, 1)
  assert.equal(map.get('6285218201678@s.whatsapp.net').name, 'Rei')
  assert.deepEqual([...map.get('6285218201678@s.whatsapp.net').aliases], ['Izuna'])
  // Urutan sebaliknya (metadata dulu, direktori belakangan): nama direktori menggantikan digit.
  const map2 = new Map()
  addCandidateTo(map2, fakeAliases, '6285218201678@s.whatsapp.net', '6285218201678', [])
  addCandidateTo(map2, fakeAliases, '6285218201678:12@lid', 'Rei', ['Izuna'])
  assert.equal(map2.get('6285218201678@s.whatsapp.net').name, 'Rei')
})

test('resolveDirectoryMentions: match membawa role (Renzz vs Reyhan)', () => {
  const dir = getStaffDirectory()
  const res = resolveDirectoryMentions(
    ['Renzz', 'Reyhan'],
    ['6280000009076@s.whatsapp.net', '6280000002379@s.whatsapp.net'],
    dir,
  )
  assert.equal(res.matches.length, 2)
  assert.equal(res.matches.find((m) => m.name === 'Renzz')?.role, 'Gameplay Operations Team')
  assert.equal(res.matches.find((m) => m.name === 'Reyhan')?.role, 'Community Support Team')
  assert.equal(dir.resolveMentionTarget('Renzz').role, 'Gameplay Operations Team')
  assert.equal(dir.resolveMentionTarget('Reyhan').role, 'Community Support Team')
})
