#!/usr/bin/env node
/**
 * Gate kebiasaan persona (R2, review playbook 2026-12-07).
 *
 * Memastikan paragraf KEBIASAAN di CHLONA_PERSONA_DIET tetap berupa
 * kecenderungan, bukan pola: tidak ada kata absolut, tidak ada pemicu
 * bernama untuk emoji pohon, tidak ada urutan tetap atau kata verbatim
 * few-shot tsundere.
 *
 * Dijalankan manual: node scripts/check-persona-habits.mjs
 * (belum diikat ke `npm test`; lihat PR fix/r1-r3-playbook-review).
 *
 * Catatan kejujuran: klaim PR #38 soal "script edit menolak kata
 * selalu/jika/maka" sebelumnya tidak punya script di repo — script
 * inilah yang membuatnya benar mulai sekarang.
 *
 * Catatan implementasi: kata tunggal dicek sebagai kata utuh
 * (bukan substring — "makanan" bukan "maka"); frasa dicek apa adanya.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src/services/ai-persona-engine.ts'), 'utf8');

const start = src.indexOf('KEBIASAAN (kecenderungan, bukan aturan):');
const end = src.indexOf('LARANGAN GAYA (Wajib):', start);
if (start === -1 || end === -1 || end <= start) {
  console.error('FAIL: paragraf KEBIASAAN tidak ditemukan di ai-persona-engine.ts');
  process.exit(1);
}
const section = src.slice(start, end);
const lower = section.toLowerCase();
const words = lower.split(/[^a-z]+/);

// Kata absolut — dicek sebagai kata utuh.
const FORBIDDEN_WORDS = ['selalu', 'jika', 'maka'];
// Frasa absolut / pemicu bernama — dicek apa adanya.
const FORBIDDEN_PHRASES = [
  'tidak pernah',
  'pulang setelah lama pergi',
  'menenangkan yang sedang diam',
  'menutup pembicaraan panjang',
  'baru kemudian melunak',
];
// Kata verbatim few-shot tsundere di seluruh file.
const FORBIDDEN_FILE = ['Hm. ...ya udah, sini cerita'];

let failed = false;
for (const word of FORBIDDEN_WORDS) {
  if (words.includes(word)) {
    console.error('FAIL: paragraf KEBIASAAN mengandung kata "' + word + '"');
    failed = true;
  }
}
for (const phrase of FORBIDDEN_PHRASES) {
  if (lower.includes(phrase)) {
    console.error('FAIL: paragraf KEBIASAAN mengandung "' + phrase + '"');
    failed = true;
  }
}
for (const phrase of FORBIDDEN_FILE) {
  if (src.includes(phrase)) {
    console.error('FAIL: ai-persona-engine.ts mengandung few-shot verbatim "' + phrase + '"');
    failed = true;
  }
}
if (failed) process.exit(1);
console.log('OK: paragraf KEBIASAAN bebas pola deterministik');
