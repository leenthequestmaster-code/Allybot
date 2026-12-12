import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { Canvas } from 'skia-canvas';
import {
  ALL_WEREWOLF_AWARD_IDS,
  WEREWOLF_AWARD_DEFINITIONS,
  computeWerewolfAwards,
  createInitialWerewolfTelemetry,
  formatWerewolfRoleLabel,
  type WerewolfAwardPlayerInput,
  type WerewolfAwardResult,
} from '../src/services/arcade/werewolf-awards.js';
import { WEREWOLF_ROLE_LABELS } from '../src/services/arcade/werewolf.js';
import {
  WEREWOLF_AWARD_CARD_HEIGHT,
  WEREWOLF_AWARD_CARD_WIDTH,
  renderWerewolfAwardPng,
  resolveAwardArtworkPath,
} from '../src/services/arcade/werewolf-award-renderer.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePlayer(
  seat: number,
  name: string,
  role: WerewolfAwardPlayerInput['role'],
  overrides: Partial<WerewolfAwardPlayerInput> = {},
): WerewolfAwardPlayerInput {
  return {
    jid: `628000000${String(seat).padStart(2, '0')}@s.whatsapp.net`,
    name,
    seat,
    role,
    isEliminated: false,
    ...overrides,
  };
}

function assertValidAwardPng(buf: Buffer): void {
  assert.ok(Buffer.isBuffer(buf), 'Output must be a Buffer');
  assert.ok(buf.length > 10_240, `Expected PNG > 10KB, got ${buf.length} bytes`);
  assert.deepEqual(buf.subarray(0, 8), PNG_MAGIC, 'Buffer must start with PNG magic bytes');
  // Parse PNG IHDR width & height (bytes 16..23 big-endian)
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  assert.equal(width, WEREWOLF_AWARD_CARD_WIDTH);
  assert.equal(height, WEREWOLF_AWARD_CARD_HEIGHT);
}

test('Catalog defines all 19 distinct Werewolf awards', () => {
  assert.equal(ALL_WEREWOLF_AWARD_IDS.length, 19);
  assert.equal(Object.keys(WEREWOLF_AWARD_DEFINITIONS).length, 19);
});

test('Priority & caps: max 1 award per player, max 3 total for <=8 players, double-tap supersedes deadeye', () => {
  const players = [
    makePlayer(1, 'Andi', 'sheriff'),
    makePlayer(2, 'Budi', 'guardian'),
    makePlayer(3, 'Citra', 'seer'),
    makePlayer(4, 'Dina', 'mayor'),
    makePlayer(5, 'Eko', 'villager', { isEliminated: true, eliminatedOnDay: 1 }),
    makePlayer(6, 'Fajar', 'werewolf', { isEliminated: true }),
    makePlayer(7, 'Gina', 'villager'),
    makePlayer(8, 'Hadi', 'tracker'),
  ];

  const telemetry = createInitialWerewolfTelemetry(1);
  // Andi qualifies for double-tap (Mythic), deadeye (superseded), AND unbreakable (Bronze)
  telemetry.sheriffHitsByJid[players[0]!.jid] = 2;
  telemetry.sheriffShotsFiredByJid[players[0]!.jid] = 2;
  telemetry.closeCallJids.push(players[0]!.jid);
  // Budi qualifies for miracle-shield (Gold) AND master-detective (Silver)
  telemetry.guardianSavesByJid[players[1]!.jid] = 2;
  telemetry.correctEnemyVotesByJid[players[1]!.jid] = 3;
  // Citra qualifies for all-seeing-eye (Gold)
  telemetry.seerEnemyHitsByJid[players[2]!.jid] = 2;
  // Dina qualifies for iron-gavel (Silver)
  telemetry.mayorDecisiveVoteJids.push(players[3]!.jid);
  // Eko qualifies for first-blood (Bronze)
  telemetry.firstNightVictimJid = players[4]!.jid;
  // Hadi qualifies for bloodhound (Silver)
  telemetry.trackerKillerCatchesByJid[players[7]!.jid] = 1;

  const awards = computeWerewolfAwards({
    players,
    winnerFaction: 'villagers',
    winnerJids: players.filter((p) => p.role !== 'werewolf').map((p) => p.jid),
    telemetry,
  });

  // Cap: <= 8 players => max 3 awards
  assert.equal(awards.length, 3);

  // Max 1 award per player
  const recipients = new Set(awards.map((a) => a.recipientJid));
  assert.equal(recipients.size, awards.length);

  // Highest tier selected first: double-tap (Mythic), miracle-shield (Gold), all-seeing-eye (Gold)
  assert.equal(awards[0]!.awardId, 'double-tap');
  assert.equal(awards[0]!.tier, 'mythic');
  assert.equal(awards[0]!.recipientJid, players[0]!.jid);

  // Deadeye must NOT be emitted alongside double-tap
  assert.ok(!awards.some((a) => a.awardId === 'deadeye'));

  // Remaining 2 slots are the 2 Gold awards (miracle-shield & all-seeing-eye)
  const goldIds = awards.slice(1).map((a) => a.awardId).sort();
  assert.deepEqual(goldIds, ['all-seeing-eye', 'miracle-shield']);
});

test('Cap increases to max 4 awards for >= 9 players and preserves deterministic tie-break', () => {
  const players = [
    makePlayer(1, 'Alpha', 'alpha_wolf'),
    makePlayer(2, 'Infect', 'infected', { isTransformed: true }),
    makePlayer(3, 'WolfDead', 'werewolf', { isEliminated: true }),
    makePlayer(4, 'Sheriff', 'sheriff', { isEliminated: true }),
    makePlayer(5, 'Seer', 'seer', { isEliminated: true }),
    makePlayer(6, 'Guard', 'guardian', { isEliminated: true }),
    makePlayer(7, 'Mayor', 'mayor', { isEliminated: true }),
    makePlayer(8, 'Tracker', 'tracker', { isEliminated: true }),
    makePlayer(9, 'Victim', 'villager', { isEliminated: true, eliminatedOnDay: 1 }),
  ];

  const telemetry = createInitialWerewolfTelemetry(2);
  telemetry.votingRoundsCompleted = 3;
  telemetry.alphaDoubleKillSuccessJids.push(players[0]!.jid);
  telemetry.infectedTransformedJids.push(players[1]!.jid);
  telemetry.sheriffMisfiredJids.push(players[3]!.jid);
  telemetry.seerLynchedHitJids.push(players[4]!.jid);
  telemetry.guardianSavesByJid[players[5]!.jid] = 1;
  telemetry.firstNightVictimJid = players[8]!.jid;

  const firstRun = computeWerewolfAwards({
    players,
    winnerFaction: 'werewolves',
    winnerJids: [players[0]!.jid, players[1]!.jid, players[2]!.jid],
    telemetry,
  });

  const secondRun = computeWerewolfAwards({
    players,
    winnerFaction: 'werewolves',
    winnerJids: [players[0]!.jid, players[1]!.jid, players[2]!.jid],
    telemetry,
  });

  assert.equal(firstRun.length, 4);
  assert.deepEqual(firstRun, secondRun);
  // Mythic + 3 Golds: apex-predator, all-seeing-eye, miracle-shield, sleeper-agent
  assert.equal(firstRun[0]!.awardId, 'apex-predator');
  assert.deepEqual(
    firstRun.map((a) => a.tier),
    ['mythic', 'gold', 'gold', 'gold'],
  );
});

test('Plot Twist triggers for executioner-turned-jester win and excludes Master of Chaos', () => {
  const players = [
    makePlayer(1, 'Raka', 'jester', { transformedFromExecutioner: true, isEliminated: true }),
    makePlayer(2, 'Sari', 'sheriff', { isEliminated: true }),
    makePlayer(3, 'Tono', 'villager', { isEliminated: true }),
    makePlayer(4, 'Umar', 'werewolf'),
    makePlayer(5, 'Vina', 'villager'),
  ];

  const telemetry = createInitialWerewolfTelemetry(1);
  telemetry.executionerTurnedJesterJids.push(players[0]!.jid);
  telemetry.sheriffMisfiredJids.push(players[1]!.jid);
  telemetry.firstNightVictimJid = players[2]!.jid;

  const awards = computeWerewolfAwards({
    players,
    winnerFaction: 'neutral',
    winnerJids: [players[0]!.jid],
    telemetry,
  });

  const ids = awards.map((a) => a.awardId);
  assert.deepEqual(ids, ['plot-twist', 'friendly-fire', 'first-blood']);
  assert.ok(!ids.includes('master-of-chaos'));
  assert.equal(awards[0]!.tier, 'mythic');
  assert.equal(awards[1]!.tier, 'silver');
  assert.equal(awards[2]!.tier, 'bronze');
});

test('Master of Chaos includes "tuntas kilat Hari 1!" when Badut wins on Day 1', () => {
  const players = [
    makePlayer(1, 'Joko', 'jester', { isEliminated: true }),
    makePlayer(2, 'Wati', 'werewolf'),
    makePlayer(3, 'Yusuf', 'seer'),
    makePlayer(4, 'Zara', 'guardian'),
    makePlayer(5, 'Bima', 'villager'),
  ];

  const telemetry = createInitialWerewolfTelemetry(1);
  telemetry.jesterWinDay = 1;

  const awards = computeWerewolfAwards({
    players,
    winnerFaction: 'neutral',
    winnerJids: [players[0]!.jid],
    telemetry,
  });

  assert.equal(awards.length, 1);
  assert.equal(awards[0]!.awardId, 'master-of-chaos');
  assert.match(awards[0]!.statLine, /tuntas kilat Hari 1!/);
});

test('Covers remaining awards: lone-wolf, clean-paws, deadeye, puppet-master, midnight-butcher, master-detective, last-stand, unbreakable', () => {
  // 1. Lone Wolf + Clean Paws
  {
    const players = [
      makePlayer(1, 'SoloWolf', 'werewolf'),
      makePlayer(2, 'FallenWolf', 'werewolf', { isEliminated: true }),
      makePlayer(3, 'V1', 'villager', { isEliminated: true }),
      makePlayer(4, 'V2', 'villager', { isEliminated: true }),
      makePlayer(5, 'V3', 'villager'),
    ];
    const telemetry = createInitialWerewolfTelemetry(2);
    telemetry.votingRoundsCompleted = 2;
    const awards = computeWerewolfAwards({
      players,
      winnerFaction: 'werewolves',
      winnerJids: [players[0]!.jid, players[1]!.jid],
      telemetry,
    });
    // SoloWolf gets Gold lone-wolf (higher than Silver clean-paws), FallenWolf gets Silver clean-paws (0 votes received)
    assert.deepEqual(
      awards.map((a) => [a.awardId, a.recipientName]),
      [
        ['lone-wolf', 'SoloWolf'],
        ['clean-paws', 'FallenWolf'],
      ],
    );
  }

  // 2. Deadeye (1 hit, no misfire) + Master Detective + Last Stand + Unbreakable (9p -> 4 awards)
  {
    const players = [
      makePlayer(1, 'Sher', 'sheriff', { isEliminated: true }),
      makePlayer(2, 'Det', 'villager'),
      makePlayer(3, 'Surv', 'villager'),
      makePlayer(4, 'Close', 'mayor'),
      makePlayer(5, 'W1', 'werewolf', { isEliminated: true }),
      makePlayer(6, 'W2', 'werewolf', { isEliminated: true }),
      makePlayer(7, 'V4', 'villager', { isEliminated: true }),
      makePlayer(8, 'V5', 'villager', { isEliminated: true }),
      makePlayer(9, 'V6', 'villager', { isEliminated: true }),
    ];
    const telemetry = createInitialWerewolfTelemetry(2);
    telemetry.sheriffHitsByJid[players[0]!.jid] = 1;
    telemetry.sheriffShotsFiredByJid[players[0]!.jid] = 1;
    telemetry.correctEnemyVotesByJid[players[1]!.jid] = 2;
    telemetry.totalVotesCastByJid[players[1]!.jid] = 2;
    telemetry.closeCallJids.push(players[3]!.jid);

    const awards = computeWerewolfAwards({
      players,
      winnerFaction: 'villagers',
      winnerJids: players.filter((p) => p.role !== 'werewolf').map((p) => p.jid),
      telemetry,
    });

    assert.deepEqual(
      awards.map((a) => a.awardId),
      ['deadeye', 'master-detective', 'last-stand', 'unbreakable'],
    );
  }

  // 3. Puppet Master & Midnight Butcher
  {
    const execPlayers = [
      makePlayer(1, 'Exec', 'executioner'),
      makePlayer(2, 'Target', 'villager', { isEliminated: true }),
      makePlayer(3, 'W', 'werewolf'),
      makePlayer(4, 'S', 'seer'),
      makePlayer(5, 'G', 'guardian'),
    ];
    const execAwards = computeWerewolfAwards({
      players: execPlayers,
      winnerFaction: 'neutral',
      winnerJids: [execPlayers[0]!.jid],
      telemetry: createInitialWerewolfTelemetry(1),
    });
    assert.deepEqual(
      execAwards.map((a) => a.awardId),
      ['puppet-master'],
    );

    const skPlayers = [
      makePlayer(1, 'Butcher', 'serial_killer'),
      makePlayer(2, 'V1', 'villager', { isEliminated: true }),
      makePlayer(3, 'V2', 'villager', { isEliminated: true }),
      makePlayer(4, 'W1', 'werewolf', { isEliminated: true }),
      makePlayer(5, 'V3', 'villager', { isEliminated: true }),
    ];
    const skTelemetry = createInitialWerewolfTelemetry(1);
    skTelemetry.skKillsByJid[skPlayers[0]!.jid] = 3;
    const skAwards = computeWerewolfAwards({
      players: skPlayers,
      winnerFaction: 'neutral',
      winnerJids: [skPlayers[0]!.jid],
      telemetry: skTelemetry,
    });
    assert.deepEqual(
      skAwards.map((a) => a.awardId),
      ['midnight-butcher'],
    );
  }
});

test('Renderer produces valid 1024x576 PNG (>10KB) with shipped artwork for all tiers', async () => {
  const sampleAwards: WerewolfAwardResult[] = [
    {
      awardId: 'double-tap',
      title: 'Double Tap',
      tier: 'mythic',
      description: 'Dua peluru, dua ancaman tumbang, tanpa satu pun kesalahan fatal.',
      statLine: '2/2 tembakan tepat sasaran tanpa meleset',
      recipientJid: '62800000001@s.whatsapp.net',
      recipientName: 'Andi Pratama',
      roleLabel: '🔫 Sherif',
      artworkAsset: 'werewolf/awards/double-tap.jpg',
    },
    {
      awardId: 'miracle-shield',
      title: 'Miracle Shield',
      tier: 'gold',
      description: 'Perisai malam yang menyelamatkan nyawa warga tepat di ambang kematian.',
      statLine: '2x menggagalkan pembunuhan malam',
      recipientJid: '62800000002@s.whatsapp.net',
      recipientName: 'Budi Santoso',
      roleLabel: '🛡️ Penjaga',
      artworkAsset: 'werewolf/awards/miracle-shield.jpg',
    },
    {
      awardId: 'friendly-fire',
      title: 'Friendly Fire',
      tier: 'silver',
      description: 'Peluru penegak hukum yang justru merenggut nyawa warga tak bersalah di malam gelap.',
      statLine: 'Salah tembak warga sendiri di malam hari',
      recipientJid: '62800000003@s.whatsapp.net',
      recipientName: 'Citra',
      roleLabel: '🔫 Sherif',
      artworkAsset: 'werewolf/awards/friendly-fire.jpg',
    },
    {
      awardId: 'first-blood',
      title: 'First Blood',
      tier: 'bronze',
      description: 'Menjadi korban pertama pada Malam 1—pengorbanan awal yang memicu perburuan.',
      statLine: 'Korban pertama pada Malam 1',
      recipientJid: '62800000004@s.whatsapp.net',
      recipientName: 'Dina Kusuma Dengan Nama Sangat Panjang Sekali',
      roleLabel: '🏡 Warga Desa',
      artworkAsset: 'werewolf/awards/first-blood.jpg',
    },
  ];

  // P3 shipped the award artwork, so the resolver now returns the real file.
  const doubleTapArtwork = resolveAwardArtworkPath('double-tap');
  assert.ok(doubleTapArtwork, 'Expected shipped artwork for double-tap to resolve');
  assert.ok(
    doubleTapArtwork.endsWith(path.join('awards', 'double-tap.jpg')),
    `Expected artwork path to end with awards/double-tap.jpg, got ${doubleTapArtwork}`,
  );

  for (const award of sampleAwards) {
    const png = await renderWerewolfAwardPng(award);
    assertValidAwardPng(png);
  }
});

test('Resolver returns null for unknown award ids and renderer falls back to blank template without artwork', async () => {
  assert.equal(resolveAwardArtworkPath('not-a-real-award'), null);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-award-blank-'));
  try {
    // Empty custom dir: no artwork resolves, so the renderer must use the blank template.
    assert.equal(resolveAwardArtworkPath('double-tap', [tmpDir]), null);

    const png = await renderWerewolfAwardPng(
      {
        awardId: 'double-tap',
        title: 'Double Tap',
        tier: 'mythic',
        description: 'Dua mangsa tumbang dalam satu malam.',
        statLine: 'Bunuh ganda dalam 1 malam',
        recipientJid: '62800000001@s.whatsapp.net',
        recipientName: 'Andi',
        roleLabel: '👑 Serigala Alfa',
        artworkAsset: 'werewolf/awards/double-tap.jpg',
      },
      { artworkBaseDirs: [tmpDir] },
    );
    assertValidAwardPng(png);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Renderer loads custom artwork and custom avatar buffer when present', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-award-art-'));
  try {
    // Generate synthetic 256x256 artwork PNG + 128x128 avatar PNG
    const artCanvas = new Canvas(256, 256);
    const actx = artCanvas.getContext('2d');
    const grad = actx.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#7f1d1d');
    grad.addColorStop(1, '#1e1b4b');
    actx.fillStyle = grad;
    actx.fillRect(0, 0, 256, 256);
    actx.fillStyle = '#fbbf24';
    actx.beginPath();
    actx.arc(128, 128, 60, 0, Math.PI * 2);
    actx.fill();
    const artBuf = await artCanvas.toBuffer('png');
    const artFile = path.join(tmpDir, 'apex-predator.png');
    fs.writeFileSync(artFile, artBuf);

    const avatarCanvas = new Canvas(128, 128);
    const avCtx = avatarCanvas.getContext('2d');
    avCtx.fillStyle = '#0ea5e9';
    avCtx.fillRect(0, 0, 128, 128);
    const avatarBuffer = await avatarCanvas.toBuffer('png');

    assert.equal(resolveAwardArtworkPath('apex-predator', [tmpDir]), artFile);

    const png = await renderWerewolfAwardPng(
      {
        awardId: 'apex-predator',
        title: 'Apex Predator',
        tier: 'mythic',
        description: 'Menyelesaikan Amuk Darah (bunuh ganda) dengan dua mangsa tumbang dalam satu malam.',
        statLine: 'Bunuh ganda Amuk Darah sukses dalam 1 malam',
        recipientJid: '62800000010@s.whatsapp.net',
        recipientName: 'Serigala Alfa',
        roleLabel: '👑 Serigala Alfa',
        artworkAsset: 'werewolf/awards/apex-predator.jpg',
      },
      {
        artworkBaseDirs: [tmpDir],
        avatarBuffer,
      },
    );

    assertValidAwardPng(png);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W-L17 PR-4: label peran penghargaan satu sumber dengan engine (emoji + bahasa sama)', () => {
  for (const [role, label] of Object.entries(WEREWOLF_ROLE_LABELS)) {
    assert.equal(formatWerewolfRoleLabel(role), label, `label ${role}`);
  }
  assert.equal(formatWerewolfRoleLabel('sheriff'), '🔫 Sherif');
  assert.equal(formatWerewolfRoleLabel('alpha_wolf'), '👑 Serigala Alfa');
  assert.equal(formatWerewolfRoleLabel(undefined), '❓ Tidak Dikenal');
  assert.equal(formatWerewolfRoleLabel('peran-aneh'), '❓ Tidak Dikenal');
});
