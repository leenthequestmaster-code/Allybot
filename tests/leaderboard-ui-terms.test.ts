import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import Database from 'better-sqlite3';
import pino from 'pino';
import { formatArcadeLeaderboard } from '../src/framework/plugins/arcade.js';
import { formatChessLeaderboardCaption } from '../src/framework/plugins/chess.js';
import {
  CASH_GUNS_ARCADE_POINTS_CAP,
  cashGunsLootToArcadePoints,
} from '../src/services/arcade/arcade-service.js';
import { ChessService } from '../src/services/chess-service.js';
import { applyGroupPrefix, formatCommandHelp } from '../src/framework/command-help-registry.js';
import { videoFailureUserMessage } from '../src/framework/plugins/video.js';
import {
  safetyModeLabel,
  safetyRuleLabel,
  safetyStatusLabel,
} from '../src/framework/plugins/group-safety.js';
import { roleDisplayName } from '../src/services/role-service.js';

const logger = pino({ level: 'silent' });

test('arcadelb: motif fun, divider, tanpa judul ganda, ribuan id-ID, footer + hint', () => {
  const text = formatArcadeLeaderboard([
    { userJid: '6281110001@s.whatsapp.net', displayName: 'Andi', totalScore: 12345, totalWins: 5, totalGames: 7 },
    { userJid: '6281110002@s.whatsapp.net', displayName: 'Budi', totalScore: 900, totalWins: 2, totalGames: 4 },
  ]);
  assert.ok(text.startsWith('꧁⋆ *Arcade Leaderboard* ⋆꧂'));
  assert.ok(text.includes('★'.repeat(18)));
  assert.ok(!text.includes('ARCADE LEADERBOARD TOP 10'));
  assert.equal(text.match(/Arcade Leaderboard/g)?.length, 1);
  assert.ok(text.includes('🥇 @6281110001 (*Andi*) — *12.345* poin • 5 menang/7 main'));
  assert.ok(text.includes('🥈 @6281110002 (*Budi*) — *900* poin • 2 menang/4 main'));
  assert.ok(text.includes('Main lagi yuk'));
  assert.ok(text.includes('* !wordle*'.replace(' ', '')) || text.includes('*!wordle*'));
  assert.ok(text.includes('©'));
});

test('arcadelb kosong tetap rapi + prefix grup dipakai di hint', () => {
  const text = formatArcadeLeaderboard([], '#');
  assert.ok(text.includes('Belum ada poin tercatat'));
  assert.ok(text.includes('*#wordle*'));
  assert.ok(text.includes('©'));
});

test('chesslb caption: kategori, ELO ribuan, M/K/S, [CAL] <5, hint kategori lain', () => {
  const text = formatChessLeaderboardCaption(
    [
      { userJid: '6281110001@s.whatsapp.net', displayName: 'Andi', elo: 1234, wins: 5, losses: 2, draws: 1, gamesPlayed: 8 },
      { userJid: '6281110002@s.whatsapp.net', displayName: 'Budi', elo: 450, wins: 1, losses: 1, draws: 0, gamesPlayed: 2 },
    ],
    'blitz',
  );
  assert.ok(text.includes('*Klasemen Top 10'));
  assert.ok(text.includes('Blitz'));
  assert.ok(text.includes('*1.234 ELO* • 5M/2K/1S'));
  assert.ok(!text.includes('5M/2K/1S [CAL]'));
  assert.ok(text.includes('*450 ELO* • 1M/1K/0S [CAL]'));
  assert.ok(text.includes('Kategori lain: *!chesslb rapid* • *!chesslb bullet*'));
  assert.ok(text.includes('©'));
});

test('chesslb kosong: ajakan main + hint kategori lain', () => {
  const text = formatChessLeaderboardCaption([], 'rapid', '#');
  assert.ok(text.includes('Belum ada pemain'));
  assert.ok(text.includes('*#catur @lawan rapid*'));
  assert.ok(text.includes('*#chesslb blitz*'));
});

test('chess getLeaderboard: baris 400 ELO / 0 game tidak masuk Top 10', () => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-chess-lb-'));
  try {
    const dbPath = join(dir, 'allybot-chess.sqlite');
    const chess = new ChessService(dbPath, logger);
    chess.getLeaderboard(10, 'blitz'); // buat skema
    const db = new Database(dbPath);
    const insert = db.prepare(
      `INSERT INTO chess_elo_ratings (user_jid, display_name, blitz_elo, blitz_wins, blitz_losses, blitz_draws, blitz_games_played, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    insert.run('6281110001@s.whatsapp.net', 'BelumMain', 400, 0, 0, 0, 0);
    insert.run('6281110002@s.whatsapp.net', 'SudahMain', 350, 1, 2, 0, 3);
    db.close();
    const top = chess.getLeaderboard(10, 'blitz');
    assert.equal(top.length, 1);
    assert.equal(top[0]?.displayName, 'SudahMain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalisasi Cash & Guns: loot dolar tidak jadi poin mentah', () => {
  assert.equal(CASH_GUNS_ARCADE_POINTS_CAP, 120);
  assert.equal(cashGunsLootToArcadePoints(0), 0);
  assert.equal(cashGunsLootToArcadePoints(-5000), 0);
  assert.equal(cashGunsLootToArcadePoints(Number.NaN), 0);
  assert.equal(cashGunsLootToArcadePoints(499), 0);
  assert.equal(cashGunsLootToArcadePoints(500), 1);
  assert.equal(cashGunsLootToArcadePoints(85_000), 85);
  assert.equal(cashGunsLootToArcadePoints(999_999), 120);
});

test('istilah kunci: video tidak meneruskan error mentah', () => {
  const fallback = 'Video belum berhasil dibuat. Coba lagi ya.';
  assert.equal(videoFailureUserMessage(new Error('AUTH_ERROR: token expired at provider'), fallback), fallback);
  assert.equal(videoFailureUserMessage(new Error('fetch failed ECONNRESET'), fallback), fallback);
  const jatah = '⚠️ Jatah video AI hari ini sudah habis.';
  assert.equal(videoFailureUserMessage(new Error(jatah), fallback), jatah);
});

test('istilah kunci: label keamanan grup bahasa Indonesia', () => {
  assert.equal(safetyStatusLabel('active'), 'aktif');
  assert.equal(safetyStatusLabel('claimed'), 'diambil alih');
  assert.equal(safetyStatusLabel('appealed'), 'banding');
  assert.equal(safetyRuleLabel('anti-link'), 'tautan terlarang');
  assert.equal(safetyModeLabel('dry-run'), 'mode uji tanpa tindakan');
});

test('istilah kunci: nama peran tampil, bukan slug', () => {
  assert.equal(roleDisplayName({ roleKey: 'moderator' } as never), 'Moderator');
  assert.equal(
    roleDisplayName({ roleKey: 'tim-kopi', displayName: 'Tim Kopi' } as never),
    'Tim Kopi',
  );
});

test('bantuan perintah: substitusi prefix grup, tanda seru kalimat aman', () => {
  assert.equal(applyGroupPrefix('Format: !pin <kata kunci>', '!'), 'Format: !pin <kata kunci>');
  assert.equal(applyGroupPrefix('Format: !pin <kata kunci> | !pixiv x', '#'), 'Format: #pin <kata kunci> | #pixiv x');
  assert.equal(applyGroupPrefix('Seru banget! Coba !arcadelb ya!', '#'), 'Seru banget! Coba #arcadelb ya!');
  const help = formatCommandHelp('leaderboardchess', ['chesslb', 'caturlb'], '#');
  assert.ok(help?.includes('#chesslb'));
  assert.ok(!help?.includes('!chesslb'));
  assert.ok(!help?.includes('query'));
});
