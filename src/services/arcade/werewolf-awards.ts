// ============================================================================
// WEREWOLF V2 — MATCH TELEMETRY & DETERMINISTIC 19-AWARD ENGINE
// Pure TypeScript ESM (zero runtime dependencies, 100% deterministic)
// ============================================================================

export interface WerewolfMatchTelemetry {
  totalVotesReceivedByJid: Record<string, number>;
  correctEnemyVotesByJid: Record<string, number>;
  totalVotesCastByJid: Record<string, number>;
  guardianSavesByJid: Record<string, number>;
  seerEnemyHitsByJid: Record<string, number>;
  seerLynchedHitJids: string[];
  trackerKillerCatchesByJid: Record<string, number>;
  sheriffHitsByJid: Record<string, number>;
  sheriffShotsFiredByJid: Record<string, number>;
  sheriffMisfiredJids: string[];
  alphaDoubleKillSuccessJids: string[];
  firstNightVictimJid?: string;
  infectedTransformedJids: string[];
  executionerTurnedJesterJids: string[];
  mayorDecisiveVoteJids: string[];
  skKillsByJid: Record<string, number>;
  closeCallJids: string[];
  jesterWinDay?: number;
  initialWolfCount: number;
  votingRoundsCompleted: number;
}

export type WerewolfAwardTier = 'mythic' | 'gold' | 'silver' | 'bronze';

export type WerewolfAwardId =
  | 'lone-wolf'
  | 'apex-predator'
  | 'sleeper-agent'
  | 'clean-paws'
  | 'double-tap'
  | 'deadeye'
  | 'friendly-fire'
  | 'miracle-shield'
  | 'all-seeing-eye'
  | 'iron-gavel'
  | 'bloodhound'
  | 'master-of-chaos'
  | 'puppet-master'
  | 'plot-twist'
  | 'midnight-butcher'
  | 'master-detective'
  | 'last-stand'
  | 'unbreakable'
  | 'first-blood';

export type WerewolfAwardPlayerRole =
  | 'villager'
  | 'seer'
  | 'guardian'
  | 'sheriff'
  | 'mayor'
  | 'tracker'
  | 'werewolf'
  | 'alpha_wolf'
  | 'infected'
  | 'mad_wolf'
  | 'jester'
  | 'executioner'
  | 'serial_killer'
  | 'hunter'
  | 'apprentice_seer'
  | 'jailer'
  | 'judge'
  | 'survivor'
  | 'knight'
  | 'servant'
  | 'trapper'
  | 'bait'
  | 'fisherman'
  | 'gambler'
  | 'lone_wolf';

export type WerewolfAwardWinnerFaction = 'villagers' | 'werewolves' | 'neutral' | 'none';

export interface WerewolfAwardPlayerInput {
  readonly jid: string;
  readonly name: string;
  readonly seat?: number;
  readonly role?: WerewolfAwardPlayerRole | string;
  readonly isEliminated: boolean;
  readonly isTransformed?: boolean;
  readonly transformedFromExecutioner?: boolean;
  readonly eliminatedOnDay?: number;
  readonly eliminatedBy?: string;
}

export interface ComputeWerewolfAwardsInput {
  readonly players: readonly WerewolfAwardPlayerInput[];
  readonly winnerFaction?: WerewolfAwardWinnerFaction | string;
  readonly winnerJids?: readonly string[];
  readonly telemetry: WerewolfMatchTelemetry;
  readonly day?: number;
}

export interface WerewolfAwardResult {
  readonly awardId: WerewolfAwardId;
  readonly title: string;
  readonly tier: WerewolfAwardTier;
  readonly description: string;
  readonly statLine: string;
  readonly recipientJid: string;
  readonly recipientName: string;
  readonly roleLabel: string;
  readonly artworkAsset: string;
}

export interface WerewolfAwardDefinition {
  readonly awardId: WerewolfAwardId;
  readonly title: string;
  readonly tier: WerewolfAwardTier;
  readonly description: string;
  readonly artworkAsset: string;
  readonly priority: number;
}

export const WEREWOLF_AWARD_TIER_RANK: Record<WerewolfAwardTier, number> = {
  mythic: 4,
  gold: 3,
  silver: 2,
  bronze: 1,
};

export const WEREWOLF_AWARD_DEFINITIONS: Record<WerewolfAwardId, WerewolfAwardDefinition> = {
  'apex-predator': {
    awardId: 'apex-predator',
    title: 'Apex Predator',
    tier: 'mythic',
    description: 'Menyelesaikan ritual Bloodlust dengan dua mangsa tumbang dalam satu malam.',
    artworkAsset: 'werewolf/awards/apex-predator.jpg',
    priority: 1,
  },
  'double-tap': {
    awardId: 'double-tap',
    title: 'Double Tap',
    tier: 'mythic',
    description: 'Dua peluru, dua ancaman tumbang, tanpa satu pun kesalahan fatal.',
    artworkAsset: 'werewolf/awards/double-tap.jpg',
    priority: 2,
  },
  'plot-twist': {
    awardId: 'plot-twist',
    title: 'Plot Twist',
    tier: 'mythic',
    description: 'Target gugur sebelum sidang, bangkit sebagai Jester dan membalikkan seluruh desa.',
    artworkAsset: 'werewolf/awards/plot-twist.jpg',
    priority: 3,
  },
  'master-of-chaos': {
    awardId: 'master-of-chaos',
    title: 'Master of Chaos',
    tier: 'mythic',
    description: 'Memperdaya sidang desa hingga warga menggantungnya dengan tangan mereka sendiri.',
    artworkAsset: 'werewolf/awards/master-of-chaos.jpg',
    priority: 4,
  },
  'puppet-master': {
    awardId: 'puppet-master',
    title: 'Puppet Master',
    tier: 'mythic',
    description: 'Mengendalikan arah sidang dari balik bayangan hingga target rahasianya dieksekusi.',
    artworkAsset: 'werewolf/awards/puppet-master.jpg',
    priority: 5,
  },
  'midnight-butcher': {
    awardId: 'midnight-butcher',
    title: 'Midnight Butcher',
    tier: 'mythic',
    description: 'Menyapu bersih malam sendirian tanpa sekutu hingga tak ada yang tersisa.',
    artworkAsset: 'werewolf/awards/midnight-butcher.jpg',
    priority: 6,
  },
  'lone-wolf': {
    awardId: 'lone-wolf',
    title: 'Lone Wolf',
    tier: 'gold',
    description: 'Satu-satunya serigala yang selamat dan membawa kawanan menuju kemenangan.',
    artworkAsset: 'werewolf/awards/lone-wolf.jpg',
    priority: 7,
  },
  'sleeper-agent': {
    awardId: 'sleeper-agent',
    title: 'Sleeper Agent',
    tier: 'gold',
    description: 'Menyamar sempurna di antara warga hingga bangkit sebagai serigala dan menang.',
    artworkAsset: 'werewolf/awards/sleeper-agent.jpg',
    priority: 8,
  },
  deadeye: {
    awardId: 'deadeye',
    title: 'Deadeye',
    tier: 'gold',
    description: 'Menarik pelatuk dengan dingin dan menumbangkan musuh desa tanpa salah sasaran.',
    artworkAsset: 'werewolf/awards/deadeye.jpg',
    priority: 9,
  },
  'miracle-shield': {
    awardId: 'miracle-shield',
    title: 'Miracle Shield',
    tier: 'gold',
    description: 'Perisai malam yang menyelamatkan nyawa warga tepat di ambang kematian.',
    artworkAsset: 'werewolf/awards/miracle-shield.jpg',
    priority: 10,
  },
  'all-seeing-eye': {
    awardId: 'all-seeing-eye',
    title: 'All-Seeing Eye',
    tier: 'gold',
    description: 'Menyingkap topeng musuh dari kegelapan lewat terawangan tajam tanpa ragu.',
    artworkAsset: 'werewolf/awards/all-seeing-eye.jpg',
    priority: 11,
  },
  'clean-paws': {
    awardId: 'clean-paws',
    title: 'Clean Paws',
    tier: 'silver',
    description: 'Memenangkan perburuan sebagai serigala tanpa pernah tersentuh satu pun suara tuduhan.',
    artworkAsset: 'werewolf/awards/clean-paws.jpg',
    priority: 12,
  },
  'master-detective': {
    awardId: 'master-detective',
    title: 'Master Detective',
    tier: 'silver',
    description: 'Membaca gerak-gerik pelaku dengan tajam dan konsisten mengarahkan suara ke musuh.',
    artworkAsset: 'werewolf/awards/master-detective.jpg',
    priority: 13,
  },
  'iron-gavel': {
    awardId: 'iron-gavel',
    title: 'Iron Gavel',
    tier: 'silver',
    description: 'Menggetok palu penentu dengan suara ganda Mayor yang mengubah nasib sidang.',
    artworkAsset: 'werewolf/awards/iron-gavel.jpg',
    priority: 14,
  },
  bloodhound: {
    awardId: 'bloodhound',
    title: 'Bloodhound',
    tier: 'silver',
    description: 'Mengikuti jejak kaki di gelap malam dan memergoki pelaku tepat di lokasi korban.',
    artworkAsset: 'werewolf/awards/bloodhound.jpg',
    priority: 15,
  },
  'last-stand': {
    awardId: 'last-stand',
    title: 'Last Stand',
    tier: 'silver',
    description: 'Tetap tegak di tengah desa yang hampir runtuh hingga kemenangan warga tercapai.',
    artworkAsset: 'werewolf/awards/last-stand.jpg',
    priority: 16,
  },
  'friendly-fire': {
    awardId: 'friendly-fire',
    title: 'Friendly Fire',
    tier: 'silver',
    description: 'Peluru penegak hukum yang justru merenggut nyawa warga tak bersalah di malam gelap.',
    artworkAsset: 'werewolf/awards/friendly-fire.jpg',
    priority: 17,
  },
  unbreakable: {
    awardId: 'unbreakable',
    title: 'Unbreakable',
    tier: 'bronze',
    description: 'Nyaris tersingkir di ujung tanduk, namun bertahan hidup sampai akhir kemenangan.',
    artworkAsset: 'werewolf/awards/unbreakable.jpg',
    priority: 18,
  },
  'first-blood': {
    awardId: 'first-blood',
    title: 'First Blood',
    tier: 'bronze',
    description: 'Menjadi korban pertama pada Malam 1—pengorbanan awal yang memicu perburuan.',
    artworkAsset: 'werewolf/awards/first-blood.jpg',
    priority: 19,
  },
};

export const ALL_WEREWOLF_AWARD_IDS: readonly WerewolfAwardId[] = Object.keys(
  WEREWOLF_AWARD_DEFINITIONS,
) as WerewolfAwardId[];

const ROLE_LABELS: Record<string, string> = {
  villager: '🏡 Villager',
  seer: '🔮 Seer',
  guardian: '🛡️ Guardian',
  sheriff: '🤠 Sheriff',
  mayor: '🎩 Mayor',
  tracker: '🧭 Tracker',
  werewolf: '🐺 Werewolf',
  alpha_wolf: '🩸 Alpha Wolf',
  infected: '🦠 Infected',
  mad_wolf: '🌕 Serigala Gila',
  jester: '🃏 Jester',
  executioner: '🪓 Executioner',
  serial_killer: '🔪 Serial Killer',
  hunter: '🏹 Pemburu',
  apprentice_seer: '🔮 Murid Seer',
  jailer: '🔒 Sipir',
  judge: '⚖️ Hakim',
  survivor: '🌿 Penyintas',
  knight: '⚔️ Ksatria',
  servant: '🧹 Pelayan',
  trapper: '🪤 Penjebak',
  bait: '🪱 Umpan',
  fisherman: '🎣 Nelayan',
  gambler: '🎲 Penjudi',
  lone_wolf: '🌑 Serigala Tunggal',
};

const VILLAGER_BASE_ROLES = new Set<string>([
  'villager',
  'seer',
  'guardian',
  'sheriff',
  'mayor',
  'tracker',
  'hunter',
  'apprentice_seer',
  'jailer',
  'judge',
  'knight',
  'trapper',
  'bait',
  'fisherman',
]);

export function createInitialWerewolfTelemetry(initialWolfCount = 0): WerewolfMatchTelemetry {
  return {
    totalVotesReceivedByJid: {},
    correctEnemyVotesByJid: {},
    totalVotesCastByJid: {},
    guardianSavesByJid: {},
    seerEnemyHitsByJid: {},
    seerLynchedHitJids: [],
    trackerKillerCatchesByJid: {},
    sheriffHitsByJid: {},
    sheriffShotsFiredByJid: {},
    sheriffMisfiredJids: [],
    alphaDoubleKillSuccessJids: [],
    infectedTransformedJids: [],
    executionerTurnedJesterJids: [],
    mayorDecisiveVoteJids: [],
    skKillsByJid: {},
    closeCallJids: [],
    initialWolfCount,
    votingRoundsCompleted: 0,
  };
}

export function formatWerewolfRoleLabel(role?: string): string {
  if (!role) return '❓ Unknown';
  return ROLE_LABELS[role] ?? role;
}

function isWerewolfFaction(
  player: WerewolfAwardPlayerInput,
  telemetry: WerewolfMatchTelemetry,
): boolean {
  // Mad Wolf adalah anggota kawanan penuh; Lone Wolf adalah faksi solo
  // (netral) dan TIDAK pernah masuk faksi serigala untuk award — meski
  // id award 'lone-wolf' (serigala kawanan terakhir) memakai nama yang sama.
  if (player.role === 'werewolf' || player.role === 'alpha_wolf' || player.role === 'mad_wolf') {
    return true;
  }
  if (player.role === 'infected') {
    return (
      player.isTransformed === true ||
      telemetry.infectedTransformedJids.includes(player.jid)
    );
  }
  return false;
}

function isVillagerFaction(
  player: WerewolfAwardPlayerInput,
  telemetry: WerewolfMatchTelemetry,
): boolean {
  if (!player.role) return false;
  if (VILLAGER_BASE_ROLES.has(player.role)) return true;
  if (player.role === 'infected') {
    return !isWerewolfFaction(player, telemetry);
  }
  return false;
}

function isPlayerWinner(
  player: WerewolfAwardPlayerInput,
  winnerFaction: string | undefined,
  winnerSet: ReadonlySet<string>,
  telemetry: WerewolfMatchTelemetry,
): boolean {
  if (winnerSet.size > 0) {
    return winnerSet.has(player.jid);
  }
  if (winnerFaction === 'villagers') return isVillagerFaction(player, telemetry);
  if (winnerFaction === 'werewolves') return isWerewolfFaction(player, telemetry);
  return false;
}

interface AwardCandidate {
  readonly result: WerewolfAwardResult;
  readonly tierRank: number;
  readonly score: number;
  readonly priority: number;
  readonly isAlive: boolean;
  readonly seat: number;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildCandidate(
  awardId: WerewolfAwardId,
  player: WerewolfAwardPlayerInput,
  statLine: string,
  score: number,
  descriptionOverride?: string,
): AwardCandidate {
  const def = WEREWOLF_AWARD_DEFINITIONS[awardId];
  return {
    result: {
      awardId: def.awardId,
      title: def.title,
      tier: def.tier,
      description: descriptionOverride ?? def.description,
      statLine,
      recipientJid: player.jid,
      recipientName: player.name,
      roleLabel: formatWerewolfRoleLabel(player.role),
      artworkAsset: def.artworkAsset,
    },
    tierRank: WEREWOLF_AWARD_TIER_RANK[def.tier],
    score,
    priority: def.priority,
    isAlive: !player.isEliminated,
    seat: player.seat ?? Number.MAX_SAFE_INTEGER,
  };
}

export function computeWerewolfAwards(
  input: ComputeWerewolfAwardsInput,
): WerewolfAwardResult[] {
  const { players, winnerFaction, telemetry } = input;
  if (players.length === 0) return [];

  const winnerSet = new Set<string>(input.winnerJids ?? []);
  const maxAwards = players.length <= 8 ? 3 : 4;
  const candidates: AwardCandidate[] = [];

  const alivePlayers = players.filter((p) => !p.isEliminated);
  const aliveCount = alivePlayers.length;
  const wolfPlayers = players.filter((p) => isWerewolfFaction(p, telemetry));
  const aliveWolves = wolfPlayers.filter((p) => !p.isEliminated);
  const deadWolves = wolfPlayers.filter((p) => p.isEliminated);

  const seerLynchedSet = new Set(telemetry.seerLynchedHitJids);
  const sheriffMisfiredSet = new Set(telemetry.sheriffMisfiredJids);
  const alphaDoubleKillSet = new Set(telemetry.alphaDoubleKillSuccessJids);
  const infectedTransformedSet = new Set(telemetry.infectedTransformedJids);
  const execTurnedJesterSet = new Set(telemetry.executionerTurnedJesterJids);
  const mayorDecisiveSet = new Set(telemetry.mayorDecisiveVoteJids);
  const closeCallSet = new Set(telemetry.closeCallJids);

  // Precompute Master Detective maximum among villager-faction players (>= 2)
  let maxVillagerCorrectVotes = 0;
  for (const player of players) {
    if (!isVillagerFaction(player, telemetry)) continue;
    const correct = telemetry.correctEnemyVotesByJid[player.jid] ?? 0;
    if (correct > maxVillagerCorrectVotes) {
      maxVillagerCorrectVotes = correct;
    }
  }

  for (const player of players) {
    const jid = player.jid;
    const isWolf = isWerewolfFaction(player, telemetry);
    const isVillager = isVillagerFaction(player, telemetry);
    const won = isPlayerWinner(player, winnerFaction, winnerSet, telemetry);

    // 1. lone-wolf (Gold): sole surviving werewolf when werewolves wins & (initialWolfCount >= 2 or >= 1 died)
    if (
      winnerFaction === 'werewolves' &&
      isWolf &&
      !player.isEliminated &&
      aliveWolves.length === 1 &&
      (telemetry.initialWolfCount >= 2 || deadWolves.length >= 1) &&
      won
    ) {
      const statLine =
        deadWolves.length > 0
          ? `Satu-satunya serigala bertahan hingga akhir (${deadWolves.length} gugur)`
          : `Bertahan sendirian membawa kawanan menang`;
      candidates.push(buildCandidate('lone-wolf', player, statLine, 10 + deadWolves.length));
    }

    // 2. apex-predator (Mythic): alphaDoubleKillSuccessJids.includes(jid)
    if (alphaDoubleKillSet.has(jid)) {
      candidates.push(
        buildCandidate(
          'apex-predator',
          player,
          'Double-kill Bloodlust sukses dalam 1 malam',
          20,
        ),
      );
    }

    // 3. sleeper-agent (Gold): infectedTransformedJids.includes(jid) + survived & won with werewolves
    if (
      infectedTransformedSet.has(jid) &&
      !player.isEliminated &&
      winnerFaction === 'werewolves' &&
      won
    ) {
      candidates.push(
        buildCandidate(
          'sleeper-agent',
          player,
          'Bangkit sebagai serigala & menang tanpa tersingkir',
          12,
        ),
      );
    }

    // 4. clean-paws (Silver): won as werewolf with 0 votes received across votingRoundsCompleted >= 2
    if (
      isWolf &&
      winnerFaction === 'werewolves' &&
      won &&
      telemetry.votingRoundsCompleted >= 2 &&
      (telemetry.totalVotesReceivedByJid[jid] ?? 0) === 0
    ) {
      candidates.push(
        buildCandidate(
          'clean-paws',
          player,
          `0 suara tuduhan dalam ${telemetry.votingRoundsCompleted} ronde voting`,
          telemetry.votingRoundsCompleted,
        ),
      );
    }

    // 5. double-tap (Mythic) & 6. deadeye (Gold): Sheriff precision awards
    const sheriffHits = telemetry.sheriffHitsByJid[jid] ?? 0;
    const sheriffShots = telemetry.sheriffShotsFiredByJid[jid] ?? 0;
    const sheriffMisfired = sheriffMisfiredSet.has(jid);
    const qualifiesDoubleTap =
      player.role === 'sheriff' &&
      sheriffHits >= 2 &&
      sheriffShots === 2 &&
      !sheriffMisfired;

    if (qualifiesDoubleTap) {
      candidates.push(
        buildCandidate(
          'double-tap',
          player,
          '2/2 tembakan tepat sasaran tanpa meleset',
          25,
        ),
      );
    } else if (player.role === 'sheriff' && sheriffHits >= 1 && !sheriffMisfired) {
      const shotText = sheriffShots > 0 ? ` dari ${sheriffShots} peluru` : '';
      candidates.push(
        buildCandidate(
          'deadeye',
          player,
          `${sheriffHits} tembakan akurat${shotText} tanpa misfire`,
          10 + sheriffHits,
        ),
      );
    }

    // 7. friendly-fire (Silver): sheriffMisfiredJids.includes(jid)
    if (sheriffMisfired) {
      candidates.push(
        buildCandidate(
          'friendly-fire',
          player,
          'Salah tembak warga sendiri di malam hari',
          5,
        ),
      );
    }

    // 8. miracle-shield (Gold): guardianSavesByJid >= 1
    const guardianSaves = telemetry.guardianSavesByJid[jid] ?? 0;
    if (guardianSaves >= 1) {
      candidates.push(
        buildCandidate(
          'miracle-shield',
          player,
          `${guardianSaves}x menggagalkan pembunuhan malam`,
          10 + guardianSaves * 3,
        ),
      );
    }

    // 9. all-seeing-eye (Gold): Seer with seerEnemyHitsByJid >= 2 or seerLynchedHitJids.includes(jid)
    const seerHits = telemetry.seerEnemyHitsByJid[jid] ?? 0;
    const seerLynchedHit = seerLynchedSet.has(jid);
    if (player.role === 'seer' && (seerHits >= 2 || seerLynchedHit)) {
      let statLine: string;
      if (seerHits >= 2 && seerLynchedHit) {
        statLine = `${seerHits} musuh terdeteksi & berhasil dieksekusi`;
      } else if (seerHits >= 2) {
        statLine = `${seerHits} musuh terdeteksi lewat terawangan`;
      } else {
        statLine = 'Terawangan akurat mengantar musuh ke tiang gantung';
      }
      candidates.push(
        buildCandidate(
          'all-seeing-eye',
          player,
          statLine,
          10 + seerHits * 2 + (seerLynchedHit ? 3 : 0),
        ),
      );
    }

    // 10. iron-gavel (Silver): mayorDecisiveVoteJids.includes(jid)
    if (mayorDecisiveSet.has(jid)) {
      candidates.push(
        buildCandidate(
          'iron-gavel',
          player,
          'Suara ganda (2x) penentu hasil sidang desa',
          8,
        ),
      );
    }

    // 11. bloodhound (Silver): trackerKillerCatchesByJid >= 1
    const trackerCatches = telemetry.trackerKillerCatchesByJid[jid] ?? 0;
    if (trackerCatches >= 1) {
      candidates.push(
        buildCandidate(
          'bloodhound',
          player,
          `${trackerCatches}x memergoki pelaku di lokasi kejadian`,
          6 + trackerCatches * 2,
        ),
      );
    }

    // 12. master-of-chaos (Mythic): Jester win (neutral & winnerJids & role jester & not transformedFromExecutioner)
    const isTransformedExec =
      player.transformedFromExecutioner === true || execTurnedJesterSet.has(jid);
    if (
      winnerFaction === 'neutral' &&
      winnerSet.has(jid) &&
      player.role === 'jester' &&
      !isTransformedExec
    ) {
      const isDay1Speedrun = telemetry.jesterWinDay === 1;
      const statLine = isDay1Speedrun
        ? 'Tergantung di Hari 1 — Speedrun Hari 1!'
        : telemetry.jesterWinDay
          ? `Berhasil memancing eksekusi desa di Hari ${telemetry.jesterWinDay}`
          : 'Berhasil memancing desa untuk mengeksekusinya';
      candidates.push(
        buildCandidate(
          'master-of-chaos',
          player,
          statLine,
          isDay1Speedrun ? 30 : 22,
        ),
      );
    }

    // 13. puppet-master (Mythic): Executioner win (still 'executioner' & winnerJids.includes(jid))
    if (
      player.role === 'executioner' &&
      winnerSet.has(jid) &&
      !isTransformedExec
    ) {
      candidates.push(
        buildCandidate(
          'puppet-master',
          player,
          'Target rahasia berhasil digantung oleh sidang desa',
          22,
        ),
      );
    }

    // 14. plot-twist (Mythic): executionerTurnedJesterJids.includes(jid) & winnerJids.includes(jid)
    if (execTurnedJesterSet.has(jid) && winnerSet.has(jid)) {
      candidates.push(
        buildCandidate(
          'plot-twist',
          player,
          'Target gugur di malam hari, bangkit jadi Jester & menang!',
          26,
        ),
      );
    }

    // 15. midnight-butcher (Mythic): Serial Killer win (skKillsByJid >= 2)
    const skKills = telemetry.skKillsByJid[jid] ?? 0;
    if (
      player.role === 'serial_killer' &&
      winnerSet.has(jid) &&
      skKills >= 2
    ) {
      candidates.push(
        buildCandidate(
          'midnight-butcher',
          player,
          `${skKills} korban dihabisi sendirian hingga menang`,
          20 + skKills * 2,
        ),
      );
    }

    // 16. master-detective (Silver): Villager-faction player with highest correctEnemyVotesByJid >= 2
    const correctVotes = telemetry.correctEnemyVotesByJid[jid] ?? 0;
    if (
      isVillager &&
      maxVillagerCorrectVotes >= 2 &&
      correctVotes === maxVillagerCorrectVotes
    ) {
      const totalCast = Math.max(correctVotes, telemetry.totalVotesCastByJid[jid] ?? correctVotes);
      const accuracyPct = Math.round((correctVotes / Math.max(1, totalCast)) * 100);
      candidates.push(
        buildCandidate(
          'master-detective',
          player,
          `${correctVotes}/${totalCast} vote tepat ke musuh (${accuracyPct}%)`,
          correctVotes * 100 + accuracyPct,
        ),
      );
    }

    // 17. last-stand (Silver): Villager-faction survivor when aliveCount <= 3 & villagers won
    if (
      winnerFaction === 'villagers' &&
      isVillager &&
      !player.isEliminated &&
      aliveCount <= 3 &&
      won
    ) {
      candidates.push(
        buildCandidate(
          'last-stand',
          player,
          `Bertahan hingga detik akhir (${aliveCount} penyintas tersisa)`,
          10 - aliveCount,
        ),
      );
    }

    // 18. unbreakable (Bronze): closeCallJids.includes(jid) & survived & won
    if (closeCallSet.has(jid) && !player.isEliminated && won) {
      candidates.push(
        buildCandidate(
          'unbreakable',
          player,
          'Lolos dari maut & bertahan hidup sampai kemenangan',
          5,
        ),
      );
    }

    // 19. first-blood (Bronze): firstNightVictimJid === jid
    if (telemetry.firstNightVictimJid === jid) {
      candidates.push(
        buildCandidate(
          'first-blood',
          player,
          'Korban pertama pada Malam 1',
          4,
        ),
      );
    }
  }

  candidates.sort((a, b) => {
    if (b.tierRank !== a.tierRank) return b.tierRank - a.tierRank;
    if (b.score !== a.score) return b.score - a.score;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.isAlive !== b.isAlive) return a.isAlive ? -1 : 1;
    if (a.seat !== b.seat) return a.seat - b.seat;
    return compareAscii(a.result.recipientJid, b.result.recipientJid);
  });

  const selected: WerewolfAwardResult[] = [];
  const usedPlayers = new Set<string>();
  const usedAwards = new Set<WerewolfAwardId>();

  for (const candidate of candidates) {
    if (selected.length >= maxAwards) break;
    if (usedPlayers.has(candidate.result.recipientJid)) continue;
    if (usedAwards.has(candidate.result.awardId)) continue;

    selected.push(candidate.result);
    usedPlayers.add(candidate.result.recipientJid);
    usedAwards.add(candidate.result.awardId);
  }

  return selected;
}
