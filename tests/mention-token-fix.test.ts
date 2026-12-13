import assert from 'node:assert/strict';
import { test } from 'vitest';
import { formatDonorLabel } from '../src/framework/plugins/utility.js';
import { playerTag } from '../src/framework/plugins/chess.js';
import {
  formatArcadeLeaderboardLine,
  formatWerewolfPlayerMentionLine,
} from '../src/framework/plugins/arcade.js';
import {
  formatIdleExpiryMessage,
  formatMentionTag,
} from '../src/services/minigames/minigames-service.js';

// Mention hanya jadi tag yang bisa diketuk bila teks berisi token `@<digit>`
// yang cocok dengan user-part JID (dan JID itu ada di array `mentions`).
// Tes-tes ini mengunci bahwa nama tampil DI SAMPING token, bukan
// menggantikannya — regresi dari audit mention 2026-12-10.

test('formatDonorLabel: token selalu ada, nama di samping token', () => {
  assert.equal(formatDonorLabel('6281234567890@s.whatsapp.net', 'Vallen'), '@6281234567890 (Vallen)');
  assert.equal(formatDonorLabel('6281234567890@s.whatsapp.net'), '@6281234567890');
  assert.equal(formatDonorLabel('6281234567890@s.whatsapp.net', '   '), '@6281234567890');
  assert.equal(formatDonorLabel('268848477552831@lid', 'Cyrus'), '@268848477552831 (Cyrus)');
});

test('playerTag: LID dan nomor telepon sama-sama token @digit + nama', () => {
  assert.equal(playerTag('628123456789@s.whatsapp.net', 'Budi'), '@628123456789 (Budi)');
  assert.equal(playerTag('628123456789@s.whatsapp.net'), '@628123456789');
  // LID: sebelumnya mengembalikan `@Nama` (bukan token valid) — sekarang digit LID.
  assert.equal(playerTag('268848477552831@lid', 'Cyrus'), '@268848477552831 (Cyrus)');
  assert.equal(playerTag('268848477552831@lid'), '@268848477552831');
  assert.ok(!playerTag('268848477552831@lid', 'Cyrus').includes('@lid'));
  assert.equal(playerTag('bot:stockfish:2'), 'Bot Lv.2 (Casual)');
});

test('formatArcadeLeaderboardLine: token + nama + skor', () => {
  const entry = {
    userJid: '6281110001@s.whatsapp.net',
    displayName: 'HostAndi',
    totalScore: 100,
    totalWins: 5,
    totalGames: 7,
  };
  assert.equal(
    formatArcadeLeaderboardLine(entry, 0),
    '🥇 @6281110001 (*HostAndi*) — *100* poin • 5 menang/7 main',
  );
  assert.equal(
    formatArcadeLeaderboardLine({ ...entry, displayName: 'Budi' }, 3),
    '4. @6281110001 (*Budi*) — *100* poin • 5 menang/7 main',
  );
  assert.equal(
    formatArcadeLeaderboardLine({ ...entry, userJid: '268848477552831@lid', displayName: 'Cyrus' }, 1),
    '🥈 @268848477552831 (*Cyrus*) — *100* poin • 5 menang/7 main',
  );
});

test('formatWerewolfPlayerMentionLine: satu token per pemain', () => {
  assert.equal(
    formatWerewolfPlayerMentionLine(['6281110001@s.whatsapp.net', '6281110002@s.whatsapp.net']),
    '@6281110001 @6281110002',
  );
  assert.equal(formatWerewolfPlayerMentionLine([]), '');
});

test('formatMentionTag dan formatIdleExpiryMessage minigames', () => {
  assert.equal(formatMentionTag('6281110001@s.whatsapp.net'), '@6281110001');
  assert.equal(formatMentionTag('268848477552831@lid'), '@268848477552831');
  assert.equal(
    formatIdleExpiryMessage('Tic Tac Toe', 5, '@6281110001 @6281110002'),
    '⌛ Permainan *Tic Tac Toe* berakhir otomatis karena tidak ada aktivitas selama 5 menit (AFK). Pemain: @6281110001 @6281110002',
  );
  assert.equal(
    formatIdleExpiryMessage('Tic Tac Toe', 5, ''),
    '⌛ Permainan *Tic Tac Toe* berakhir otomatis karena tidak ada aktivitas selama 5 menit (AFK).',
  );
});
