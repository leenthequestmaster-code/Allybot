// ============================================================================
// WEREWOLF V2 (25-ROLE SOCIAL DEDUCTION) — PURE DETERMINISTIC ENGINE
// Runtime: Node.js 22 LTS (Pure TypeScript ESM, Zero External Dependencies)
// 25 Roles, 3 Factions, 12-Phase State Machine, True Sleeper Infected,
// Strictly Anonymous DM Voting & Full Match Telemetry.
// Rebalance 2026-12-10: 6-phase weighted allocator (core + rotation slots),
// 13 new roles (Hunter, Apprentice Seer, Jailer, Judge, Survivor, Knight,
// Servant, Trapper, Mad Wolf, Bait, Fisherman, Gambler, Lone Wolf).
// ============================================================================

import {
  type BaseGameAction,
  type GameActionResult,
  type GameEngine,
  type GamePlayer,
  cloneState,
  formatPlayerTag,
  nextRandom,
  resolveInitialSeed,
  shuffleWithSeed,
} from './types.js';

// ============================================================================
// ROLES, FACTIONS, PHASES & TELEMETRY CONTRACT
// ============================================================================

export type WerewolfRole =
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

export type WerewolfFaction = 'villagers' | 'werewolves' | 'neutral';

export type WerewolfWinnerFaction = WerewolfFaction | 'none';

export type WerewolfPhase =
  | 'lobby'
  | 'prologue'
  | 'role_distribution'
  | 'night'
  | 'dawn_transition'
  | 'day_investigation'
  | 'day_vote_dm'
  | 'vote_resolution'
  | 'hunter_shot'
  | 'epilogue_win'
  | 'award_ceremony'
  | 'finished';

export type WerewolfEliminationCause =
  | 'werewolf'
  | 'alpha_wolf'
  | 'sheriff'
  | 'sheriff_misfire'
  | 'serial_killer'
  | 'vote'
  | 'afk'
  | 'moderation'
  | 'hunter'
  | 'mad_wolf'
  | 'gambler'
  | 'lone_wolf'
  | 'knight'
  | 'trapper'
  | 'bait'
  | 'left';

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

export interface WerewolfDirectMessage {
  readonly recipientJid: string;
  readonly text: string;
  readonly imageAsset?: string;
}

export interface WerewolfPlayer extends GamePlayer {
  seat: number;
  role?: WerewolfRole;
  originalRole?: WerewolfRole;
  isEliminated: boolean;
  eliminatedOnDay?: number;
  eliminatedBy?: WerewolfEliminationCause;
  isTransformed?: boolean;
  transformedFromExecutioner?: boolean;
  executionerTargetJid?: string;
  isRevealedMayor?: boolean;
  voteWeight?: number;
  bulletsLeft?: number;
  consecutiveAfkRounds?: number;
  // Rebalance roles (2026-12-10)
  jailerLastUsedDay?: number;
  jailerLastTargetJid?: string;
  jailerLastTargetStreak?: number;
  jailerMustChangeFromJid?: string;
  baitTriggered?: boolean;
  servantMasterJid?: string;
  judgeUsed?: boolean;
  fishermanAskedDays?: number[];
}

export interface WerewolfNightActions {
  werewolfTargets: Record<string, string | 'SKIP'>;
  alphaSecondTargetJid?: string;
  seerTargetJid?: string | 'SKIP';
  guardianTargetJid?: string | 'SKIP';
  sheriffTargetJid?: string | 'SKIP';
  trackerTargetJid?: string | 'SKIP';
  skTargetJid?: string | 'SKIP';
  jailerTargetJid?: string | 'SKIP';
  trapperTargetJid?: string | 'SKIP';
  gamblerTargetJid?: string | 'SKIP';
  gamblerGuessedRole?: WerewolfRole;
  loneWolfTargetJid?: string | 'SKIP';
  apprenticeSeerTargetJid?: string | 'SKIP';
  actedJids: string[];
}

export interface WerewolfState {
  readonly gameId: string;
  readonly groupJid: string;
  hostJid: string;
  readonly wagerAmount: number;
  status: WerewolfPhase;
  day: number;
  seed: number;
  phaseTimeoutMs: number;
  phaseStartedAt: number;
  minDiscussionMs: number;
  useDawnTransition?: boolean;
  players: WerewolfPlayer[];
  nightActions: WerewolfNightActions;
  lastProtectedJid?: string;
  alphaBloodlustLastUsedDay?: number;
  readyToVoteJids: string[];
  dayVotes: Record<string, string | 'SKIP'>;
  judgeTargetJid?: string;
  // Hunter post-death shot queue (phase 'hunter_shot')
  pendingHunterJids?: string[];
  hunterShotContext?: 'night' | 'vote';
  hunterShotLead?: string;
  hunterShotDeaths?: string[];
  hunterShotExecutedJid?: string;
  // Fase F allocator audit (§20): seed awal alokasi peran game ini
  allocationSeed?: number;
  seerDiscoveredEnemyJids: Record<string, string[]>;
  telemetry: WerewolfMatchTelemetry;
  chronology: string[];
  winnerFaction?: WerewolfWinnerFaction;
  winnerRole?: WerewolfRole;
  winnerJids?: string[];
  lastSummary?: string;
}

export type WerewolfActionType =
  | 'JOIN'
  | 'START'
  | 'ADVANCE_PROLOGUE'
  | 'START_NIGHT'
  | 'NIGHT_ACTION'
  | 'RESOLVE_NIGHT'
  | 'ADVANCE_DAWN'
  | 'REVEAL_MAYOR'
  | 'READY_TO_VOTE'
  | 'OPEN_VOTE'
  | 'VOTE'
  | 'RESOLVE_VOTES'
  | 'MODERATE_ELIMINATE'
  | 'PLAYER_LEFT'
  | 'SHOW_ROLE_CARD'
  | 'START_AWARDS'
  | 'FINISH_CEREMONY'
  | 'STATUS'
  | 'HUNTER_SHOT'
  | 'RESOLVE_HUNTER_SHOT'
  | 'JUDGE_DESIGNATE'
  | 'FISHERMAN_ASK'
  | 'SERVANT_CHOOSE'
  | 'RESOLVE_SERVANT_CHOICE';

export interface WerewolfActionPayload {
  readonly playerName?: string;
  readonly targetNumber?: number;
  readonly targetJid?: string;
  readonly secondTargetNumber?: number;
  readonly secondTargetJid?: string;
  readonly bloodlust?: boolean;
  readonly skip?: boolean;
  readonly choice?: string;
  readonly force?: boolean;
  readonly reason?: string;
  readonly now?: number;
  readonly guessedRole?: string;
  readonly questionTargetNumber?: number;
  readonly questionTargetJid?: string;
  readonly questionClaim?: string;
}

export interface WerewolfAction extends BaseGameAction {
  readonly type: WerewolfActionType;
  readonly payload?: WerewolfActionPayload;
}

export interface WerewolfAwardSnapshotPlayer {
  readonly jid: string;
  readonly name: string;
  readonly seat: number;
  readonly role: WerewolfRole;
  readonly originalRole: WerewolfRole;
  readonly roleLabel: string;
  readonly faction: WerewolfFaction;
  readonly isEliminated: boolean;
  readonly isTransformed: boolean;
  readonly transformedFromExecutioner: boolean;
  readonly eliminatedOnDay?: number;
  readonly eliminatedBy?: WerewolfEliminationCause;
}

export interface WerewolfAwardInputSnapshot {
  readonly players: WerewolfAwardSnapshotPlayer[];
  readonly winnerFaction: WerewolfWinnerFaction;
  readonly winnerRole?: WerewolfRole;
  readonly winnerJids: string[];
  readonly telemetry: WerewolfMatchTelemetry;
  readonly day: number;
}

// ============================================================================
// CONSTANTS & METADATA
// ============================================================================

export const WEREWOLF_BANNERS = {
  start: 'werewolf/banner-start.jpg',
  night: 'werewolf/phase-night.jpg',
  dawn: 'werewolf/phase-dawn.jpg',
  kill: 'werewolf/event-kill.jpg',
  vote: 'werewolf/phase-vote.jpg',
  winVillagers: 'werewolf/win-villagers.jpg',
  winWerewolves: 'werewolf/win-werewolves.jpg',
  winNeutral: 'werewolf/win-neutral.jpg',
  roles: {
    villager: 'werewolf/role-villager.jpg',
    seer: 'werewolf/role-seer.jpg',
    guardian: 'werewolf/role-guardian.jpg',
    sheriff: 'werewolf/role-sheriff.jpg',
    mayor: 'werewolf/role-mayor.jpg',
    tracker: 'werewolf/role-tracker.jpg',
    werewolf: 'werewolf/role-werewolf.jpg',
    alpha_wolf: 'werewolf/role-alpha-wolf.jpg',
    infected: 'werewolf/role-infected.jpg',
    mad_wolf: 'werewolf/role-mad-wolf.jpg',
    jester: 'werewolf/role-jester.jpg',
    executioner: 'werewolf/role-executioner.jpg',
    serial_killer: 'werewolf/role-serial-killer.jpg',
    hunter: 'werewolf/role-hunter.jpg',
    apprentice_seer: 'werewolf/role-apprentice-seer.jpg',
    jailer: 'werewolf/role-jailer.jpg',
    judge: 'werewolf/role-judge.jpg',
    survivor: 'werewolf/role-survivor.jpg',
    knight: 'werewolf/role-knight.jpg',
    servant: 'werewolf/role-servant.jpg',
    trapper: 'werewolf/role-trapper.jpg',
    bait: 'werewolf/role-bait.jpg',
    fisherman: 'werewolf/role-fisherman.jpg',
    gambler: 'werewolf/role-gambler.jpg',
    lone_wolf: 'werewolf/role-lone-wolf.jpg',
  },
} as const;

export const WEREWOLF_PHASE_TIMEOUTS_MS = {
  lobby: 300_000,
  prologue: 8_000,
  role_distribution: 10_000,
  night: 60_000,
  dawn_transition: 5_000,
  day_investigation: 120_000,
  min_discussion: 30_000,
  day_vote_dm: 45_000,
  vote_resolution: 8_000,
  hunter_shot: 45_000,
  epilogue_win: 8_000,
  award_ceremony: 12_000,
} as const;

export const WEREWOLF_ROLE_LABELS: Record<WerewolfRole, string> = {
  villager: '🏡 Warga Desa',
  seer: '🔮 Penerawang',
  guardian: '🛡️ Penjaga',
  sheriff: '🔫 Sherif',
  mayor: '🎖️ Wali Kota',
  tracker: '🔍 Pelacak',
  werewolf: '🐺 Serigala Biasa',
  alpha_wolf: '👑 Serigala Alfa',
  infected: '🧬 Terinfeksi',
  mad_wolf: '🌕 Serigala Gila',
  jester: '🃏 Badut',
  executioner: '🪓 Algojo',
  serial_killer: '🔪 Pembunuh Berantai',
  hunter: '🏹 Pemburu',
  apprentice_seer: '🔮 Murid Penerawang',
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

export const WEREWOLF_ROLE_BASE_FACTION: Record<WerewolfRole, WerewolfFaction> = {
  villager: 'villagers',
  seer: 'villagers',
  guardian: 'villagers',
  sheriff: 'villagers',
  mayor: 'villagers',
  tracker: 'villagers',
  werewolf: 'werewolves',
  alpha_wolf: 'werewolves',
  infected: 'werewolves',
  mad_wolf: 'werewolves',
  jester: 'neutral',
  executioner: 'neutral',
  serial_killer: 'neutral',
  hunter: 'villagers',
  apprentice_seer: 'villagers',
  jailer: 'villagers',
  judge: 'villagers',
  survivor: 'neutral',
  knight: 'villagers',
  servant: 'neutral',
  trapper: 'villagers',
  bait: 'villagers',
  fisherman: 'villagers',
  gambler: 'neutral',
  lone_wolf: 'neutral',
};

const FACTION_DISPLAY: Record<WerewolfFaction, string> = {
  villagers: 'Warga Desa',
  werewolves: 'Serigala',
  neutral: 'Netral',
};

// W-H6: label fase Bahasa Indonesia untuk teks pemain (!ww status) —
// enum fase mentah (mis. DAY_VOTE_DM) tidak boleh tampil ke pemain.
export const WEREWOLF_PHASE_LABELS: Record<WerewolfPhase, string> = {
  lobby: 'Lobi',
  prologue: 'Prolog',
  role_distribution: 'Pembagian Peran',
  night: 'Malam',
  dawn_transition: 'Fajar',
  day_investigation: 'Diskusi Siang',
  day_vote_dm: 'Voting Siang',
  vote_resolution: 'Penghitungan Suara',
  hunter_shot: 'Tembakan Pemburu',
  epilogue_win: 'Akhir Permainan',
  award_ceremony: 'Upacara Penghargaan',
  finished: 'Selesai',
};

// W-H6: frasa sebab gugur Bahasa Indonesia untuk kronologi yang dilihat
// pemain — kode eliminatedBy mentah (mis. serial_killer) tidak boleh tampil.
export const WEREWOLF_ELIMINATION_CAUSE_LABELS: Record<WerewolfEliminationCause, string> = {
  werewolf: 'dibunuh kawanan Serigala',
  alpha_wolf: 'dibunuh Serigala Alfa',
  sheriff: 'ditembak Sheriff',
  sheriff_misfire: 'salah tembak Sheriff',
  serial_killer: 'dibunuh Serial Killer',
  vote: 'digantung hasil voting',
  afk: 'gugur karena AFK',
  moderation: 'dieliminasi moderasi',
  hunter: 'ditembak Pemburu',
  mad_wolf: 'diseret Serigala Gila',
  gambler: 'gugur karena salah tebak Penjudi',
  lone_wolf: 'dibunuh Serigala Tunggal',
  knight: 'dibunuh balik Ksatria',
  trapper: 'terkena perangkap Penjebak',
  bait: 'terkena jebakan Umpan',
  left: 'keluar dari grup',
};

const VILLAGER_ONLY_ROLES: ReadonlySet<WerewolfRole> = new Set([
  'villager',
  'seer',
  'guardian',
  'sheriff',
  'mayor',
  'tracker',
]);

// ============================================================================
// REBALANCE 2026-12-10 — ROTATION POOL (§18–§20) & CLAIM ALIASES (§23)
// ============================================================================

export type WerewolfRotationTier = 'common' | 'rare' | 'very_rare';

export interface WerewolfRotationEntry {
  readonly role: WerewolfRole;
  readonly faction: WerewolfFaction;
  readonly tier: WerewolfRotationTier;
  readonly weight: number;
}

/** Pool rotasi (§18–§19): Umum bobot 3, Langka bobot 2, Sangat Langka bobot 1. */
export const WEREWOLF_ROTATION_POOL: readonly WerewolfRotationEntry[] = [
  { role: 'sheriff', faction: 'villagers', tier: 'common', weight: 3 },
  { role: 'tracker', faction: 'villagers', tier: 'common', weight: 3 },
  { role: 'apprentice_seer', faction: 'villagers', tier: 'common', weight: 3 },
  { role: 'jester', faction: 'neutral', tier: 'common', weight: 3 },
  { role: 'executioner', faction: 'neutral', tier: 'common', weight: 3 },
  { role: 'survivor', faction: 'neutral', tier: 'common', weight: 3 },
  { role: 'servant', faction: 'neutral', tier: 'common', weight: 3 },
  { role: 'mayor', faction: 'villagers', tier: 'common', weight: 3 },
  { role: 'hunter', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'jailer', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'knight', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'trapper', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'bait', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'fisherman', faction: 'villagers', tier: 'rare', weight: 2 },
  { role: 'infected', faction: 'werewolves', tier: 'rare', weight: 2 },
  { role: 'mad_wolf', faction: 'werewolves', tier: 'rare', weight: 2 },
  { role: 'judge', faction: 'villagers', tier: 'very_rare', weight: 1 },
  { role: 'lone_wolf', faction: 'neutral', tier: 'very_rare', weight: 1 },
  { role: 'serial_killer', faction: 'neutral', tier: 'very_rare', weight: 1 },
  { role: 'gambler', faction: 'neutral', tier: 'very_rare', weight: 1 },
];

/** Peran serigala yang berasal dari pool rotasi (maks 1 per game, §18). */
const ROTATION_WOLF_ROLES: ReadonlySet<WerewolfRole> = new Set([
  'infected',
  'mad_wolf',
  'lone_wolf',
]);

/** Villager = sisa kursi (§18): 5→2, 6→2, 7→3, 8→3, 9→4, 10→4, 11→4, 12→5, 13→6, 14→6, 15→7, 16→8. */
export const WEREWOLF_VILLAGER_COUNT: Record<number, number> = {
  5: 2, 6: 2, 7: 3, 8: 3, 9: 4, 10: 4, 11: 4, 12: 5, 13: 6, 14: 6, 15: 7, 16: 8,
};

/**
 * Alias klaim peran/faksi untuk tebakan Gambler & pertanyaan Fisherman.
 * Kunci dinormalisasi: huruf kecil, tanpa spasi/underscore.
 * "serigala"/"warga"/"netral" adalah klaim FAKSI (bukan peran); peran
 * serigala biasa diklaim lewat "serigala biasa"/"werewolf". Nama Inggris
 * lama tetap diterima sebagai alias input agar kebiasaan pemain tidak pecah;
 * label yang ditampilkan ke pemain berbahasa Indonesia (W-M7/W-M10).
 */
const ROLE_ALIAS_MAP: Record<string, WerewolfRole> = {
  villager: 'villager',
  wargadesa: 'villager',
  pendudukdesa: 'villager',
  seer: 'seer',
  penerawang: 'seer',
  guardian: 'guardian',
  penjaga: 'guardian',
  pelindung: 'guardian',
  sheriff: 'sheriff',
  sherif: 'sheriff',
  mayor: 'mayor',
  walikota: 'mayor',
  tracker: 'tracker',
  pelacak: 'tracker',
  werewolf: 'werewolf',
  wolf: 'werewolf',
  serigalabiasa: 'werewolf',
  alpha: 'alpha_wolf',
  alphawolf: 'alpha_wolf',
  alfa: 'alpha_wolf',
  serigalaalfa: 'alpha_wolf',
  infected: 'infected',
  terinfeksi: 'infected',
  tertular: 'infected',
  madwolf: 'mad_wolf',
  serigalagila: 'mad_wolf',
  jester: 'jester',
  badut: 'jester',
  executioner: 'executioner',
  algojo: 'executioner',
  serialkiller: 'serial_killer',
  serial: 'serial_killer',
  pembunuhberantai: 'serial_killer',
  hunter: 'hunter',
  pemburu: 'hunter',
  apprenticeseer: 'apprentice_seer',
  muridseer: 'apprentice_seer',
  muridpenerawang: 'apprentice_seer',
  jailer: 'jailer',
  sipir: 'jailer',
  judge: 'judge',
  hakim: 'judge',
  survivor: 'survivor',
  penyintas: 'survivor',
  knight: 'knight',
  ksatria: 'knight',
  servant: 'servant',
  pelayan: 'servant',
  trapper: 'trapper',
  penjebak: 'trapper',
  bait: 'bait',
  umpan: 'bait',
  fisherman: 'fisherman',
  nelayan: 'fisherman',
  gambler: 'gambler',
  penjudi: 'gambler',
  lonewolf: 'lone_wolf',
  serigalatunggal: 'lone_wolf',
};

const FACTION_ALIAS_MAP: Record<string, WerewolfFaction> = {
  serigala: 'werewolves',
  werewolves: 'werewolves',
  warga: 'villagers',
  villagers: 'villagers',
  desa: 'villagers',
  netral: 'neutral',
  neutral: 'neutral',
};

export function normalizeWerewolfRoleAlias(raw: string): WerewolfRole | undefined {
  const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
  return ROLE_ALIAS_MAP[key];
}

export type WerewolfClaim =
  | { readonly kind: 'role'; readonly role: WerewolfRole }
  | { readonly kind: 'faction'; readonly faction: WerewolfFaction };

/** Parse klaim Fisherman/Gambler: peran dulu, lalu faksi; null bila tak dikenal. */
export function parseWerewolfClaim(raw: string): WerewolfClaim | null {
  const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
  const role = ROLE_ALIAS_MAP[key];
  if (role) return { kind: 'role', role };
  const faction = FACTION_ALIAS_MAP[key];
  if (faction) return { kind: 'faction', faction };
  return null;
}

/**
 * Peran EFEKTIF untuk pertanyaan Fisherman (§23): Infected sebelum berubah
 * tampil sebagai villager (sama seperti yang dilihat Seer).
 */
export function getWerewolfPlayerEffectiveRole(player: WerewolfPlayer): WerewolfRole {
  const role = player.role ?? 'villager';
  if (role === 'infected' && !player.isTransformed) return 'villager';
  return role;
}

// ============================================================================
// EXPORTED PURE HELPERS
// ============================================================================

export function createEmptyWerewolfTelemetry(initialWolfCount = 0): WerewolfMatchTelemetry {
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

export function getWerewolfRoleLabel(role: WerewolfRole): string {
  return WEREWOLF_ROLE_LABELS[role];
}

/**
 * Anggota kawanan serigala (paritas menang, tally mangsa, chat kawanan).
 * Mad Wolf adalah anggota kawanan penuh; Lone Wolf BUKAN (faksi solo).
 */
export function isActiveWolf(player: WerewolfPlayer): boolean {
  if (player.role === 'werewolf' || player.role === 'alpha_wolf' || player.role === 'mad_wolf') {
    return true;
  }
  if (player.role === 'infected' && player.isTransformed === true) return true;
  return false;
}

/**
 * Aura serigala menurut Seer (§23): kawanan + Lone Wolf. Dipakai HANYA untuk
 * terawangan Seer — bukan untuk paritas/tally (di sana pakai isActiveWolf).
 */
export function isWolfAura(player: WerewolfPlayer): boolean {
  return isActiveWolf(player) || player.role === 'lone_wolf';
}

export function isHostileKillerRole(player: WerewolfPlayer): boolean {
  return (
    isActiveWolf(player) || player.role === 'serial_killer' || player.role === 'lone_wolf'
  );
}

export function getWerewolfPlayerEffectiveFaction(player: WerewolfPlayer): WerewolfFaction {
  const role = player.role ?? 'villager';
  if (role === 'infected') {
    return player.isTransformed ? 'werewolves' : 'villagers';
  }
  return WEREWOLF_ROLE_BASE_FACTION[role];
}

export function getAliveWerewolfPlayers(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter((p) => !p.isEliminated);
}

export function getDeadWerewolfPlayers(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter((p) => p.isEliminated);
}

export function canPlayerActAtNight(
  player: WerewolfPlayer,
  day: number,
  state?: WerewolfState,
): boolean {
  if (player.isEliminated) return false;
  switch (player.role) {
    case 'werewolf':
    case 'alpha_wolf':
    case 'mad_wolf':
    case 'seer':
    case 'guardian':
    case 'tracker':
    case 'serial_killer':
    case 'trapper':
    case 'gambler':
    case 'lone_wolf':
      return true;
    case 'infected':
      return player.isTransformed === true;
    case 'sheriff':
      return day >= 2 && (player.bulletsLeft ?? 0) > 0;
    case 'apprentice_seer':
      // Mewarisi cek Seer hanya bila tidak ada Seer hidup (butuh state).
      if (!state) return false;
      return !state.players.some((p) => !p.isEliminated && p.role === 'seer');
    case 'jailer': {
      // Cooldown 1 malam: boleh di malam N, baru lagi di N+2.
      const last = player.jailerLastUsedDay;
      return last === undefined || day - last >= 2;
    }
    default:
      return false;
  }
}

export function getAliveNightActors(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter((p) => canPlayerActAtNight(p, state.day, state));
}

export function getPendingNightActors(state: WerewolfState): WerewolfPlayer[] {
  const acted = new Set(state.nightActions.actedJids);
  return getAliveNightActors(state).filter((p) => !acted.has(p.jid));
}

export function getPendingVoters(state: WerewolfState): WerewolfPlayer[] {
  return getAliveWerewolfPlayers(state).filter((p) => state.dayVotes[p.jid] === undefined);
}

/**
 * Alokasi peran 6 fase (§20 draf) — deterministik dari seed.
 *
 * Fase A — inti tetap: serigala skala N (5–8: 1 Werewolf; 9–10: 1 Alpha;
 * 11–13: Alpha + 1 Werewolf; 14–16: Alpha + 2 Werewolf), Seer + Guardian
 * selalu, Mayor tetap bila N ≥ 10.
 * Fase B — slot rotasi: 0 di N=5, 1 di 6–7, 2 di N≥8.
 * Fase C — pool rotasi (§18); Mayor masuk pool hanya bila 8 ≤ N ≤ 9.
 * Fase D — undian berurutan berbobot tanpa pengembalian, dari peran yang
 * MASIH ELIGIBLE: (a) maks 1 netral/game; (b) maks 1 peran serigala
 * rotasi/game; (c) Lone Wolf tidak pernah satu game dengan Serial Killer.
 * Fase E — sisa kursi diisi Villager (tabel §18).
 * Fase F — seed + hasil alokasi dicatat ke kronologi game di START.
 */
function drawWeightedRotationRole(
  eligible: readonly WerewolfRotationEntry[],
  seed: number,
): { role: WerewolfRole; nextSeed: number } {
  const totalWeight = eligible.reduce((sum, e) => sum + e.weight, 0);
  const step = nextRandom(seed);
  let cursor = Math.floor(step.value * totalWeight);
  for (const entry of eligible) {
    cursor -= entry.weight;
    if (cursor < 0) return { role: entry.role, nextSeed: step.nextSeed };
  }
  const last = eligible[eligible.length - 1];
  return { role: last.role, nextSeed: step.nextSeed };
}

export function allocateWerewolfRoles(
  playerCount: number,
  seed: number,
): { roles: WerewolfRole[]; nextSeed: number } {
  const n = Math.max(0, playerCount);

  // Fase A — inti tetap
  const core: WerewolfRole[] = [];
  if (n <= 8) {
    core.push('werewolf');
  } else if (n <= 10) {
    core.push('alpha_wolf');
  } else if (n <= 13) {
    core.push('alpha_wolf', 'werewolf');
  } else {
    core.push('alpha_wolf', 'werewolf', 'werewolf');
  }
  core.push('seer', 'guardian');
  if (n >= 10) core.push('mayor');

  // Fase B — slot rotasi
  const slots = n <= 5 ? 0 : n <= 7 ? 1 : 2;

  // Fase C — pool untuk game ini (Mayor hanya 8–9)
  const pool = WEREWOLF_ROTATION_POOL.filter(
    (e) => e.role !== 'mayor' || (n >= 8 && n <= 9),
  );

  // Fase D — undian berurutan berbobot tanpa pengembalian
  const drawn: WerewolfRole[] = [];
  let curSeed = seed >>> 0;
  for (let s = 0; s < slots; s++) {
    const drawnSet = new Set(drawn);
    const hasNeutral = drawn.some(
      (r) => WEREWOLF_ROLE_BASE_FACTION[r] === 'neutral',
    );
    const hasRotationWolf = drawn.some((r) => ROTATION_WOLF_ROLES.has(r));
    const hasSk = drawn.includes('serial_killer');
    const hasLoneWolf = drawn.includes('lone_wolf');
    const eligible = pool.filter(
      (e) =>
        !drawnSet.has(e.role) &&
        !(hasNeutral && e.faction === 'neutral') &&
        !(hasRotationWolf && ROTATION_WOLF_ROLES.has(e.role)) &&
        !(hasSk && e.role === 'lone_wolf') &&
        !(hasLoneWolf && e.role === 'serial_killer'),
    );
    if (eligible.length === 0) break;
    const pick = drawWeightedRotationRole(eligible, curSeed);
    curSeed = pick.nextSeed;
    drawn.push(pick.role);
  }

  // Fase E — isi sisa kursi dengan Villager
  const roles: WerewolfRole[] = [...core, ...drawn];
  while (roles.length < n) {
    roles.push('villager');
  }
  if (roles.length > n) {
    roles.length = n;
  }

  const shuffled = shuffleWithSeed(roles, curSeed);
  return { roles: shuffled.items, nextSeed: shuffled.nextSeed };
}

export function buildWerewolfRoleRosterSummary(state: WerewolfState): string {
  const counts = new Map<WerewolfRole, number>();
  for (const p of state.players) {
    const r = p.originalRole ?? p.role ?? 'villager';
    counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  const order: WerewolfRole[] = [
    'alpha_wolf',
    'werewolf',
    'mad_wolf',
    'infected',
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
    'villager',
    'jester',
    'executioner',
    'serial_killer',
    'survivor',
    'servant',
    'gambler',
    'lone_wolf',
  ];
  return order
    .filter((r) => (counts.get(r) ?? 0) > 0)
    .map((r) => `${counts.get(r)}× ${WEREWOLF_ROLE_LABELS[r]}`)
    .join(', ');
}

/**
 * W-H3: ringkasan prolog yang aman diumumkan ke grup. HANYA jumlah pemain
 * + kategori umum — komposisi peran persis (termasuk ada/tidaknya Infected,
 * peran netral, atau peran khusus tertentu) TIDAK diumumkan sebelum
 * permainan berjalan. Teks ini invarian terhadap komposisi: game dengan
 * peran apa pun menghasilkan kalimat yang sama untuk jumlah pemain sama.
 * Komposisi lengkap baru terungkap di kronologi upacara akhir.
 */
export function buildWerewolfPrologueSummary(state: WerewolfState): string {
  return (
    `👥 *${state.players.length} pemain* ikut serta. ` +
    'Di antara warga desa bersembunyi kawanan Serigala — peran khusus dan ' +
    'pihak lain, bila ada, tetap rahasia sampai terungkap dalam permainan.'
  );
}

export function buildWerewolfAwardInput(state: WerewolfState): WerewolfAwardInputSnapshot {
  return {
    players: state.players.map((p) => {
      const role = p.role ?? 'villager';
      const originalRole = p.originalRole ?? role;
      return {
        jid: p.jid,
        name: p.name,
        seat: p.seat,
        role,
        originalRole,
        roleLabel: WEREWOLF_ROLE_LABELS[role],
        faction: getWerewolfPlayerEffectiveFaction(p),
        isEliminated: p.isEliminated,
        isTransformed: p.isTransformed === true,
        transformedFromExecutioner: p.transformedFromExecutioner === true,
        eliminatedOnDay: p.eliminatedOnDay,
        eliminatedBy: p.eliminatedBy,
      };
    }),
    winnerFaction: state.winnerFaction ?? 'none',
    winnerRole: state.winnerRole,
    winnerJids: [...(state.winnerJids ?? [])],
    telemetry: cloneState(state.telemetry),
    day: state.day,
  };
}

export function buildWerewolfLobbyBroadcast(state: WerewolfState): string {
  return [
    '🐺 *WEREWOLF V2 — LOBI DIBUKA!*',
    'Para warga mulai berkumpul di desa sebelum malam pertama turun.',
    '',
    `*Pemain (${state.players.length}/16):*`,
    formatAliveRoster(state.players),
    '',
    '• Ketik `join` (atau perintah *ww join*) untuk bergabung.',
    '• Minimal *5 pemain*, maksimal *16 pemain*. Host jalankan *ww start* untuk memulai!',
  ].join('\n');
}

// ============================================================================
// INTERNAL FORMATTING & TELEMETRY HELPERS
// ============================================================================

function emptyNightActions(): WerewolfNightActions {
  return {
    werewolfTargets: {},
    actedJids: [],
  };
}

function pushUnique(arr: string[], value: string): void {
  if (!arr.includes(value)) {
    arr.push(value);
  }
}

function incrementRecord(rec: Record<string, number>, key: string, delta = 1): void {
  rec[key] = (rec[key] ?? 0) + delta;
}

function formatAliveRoster(
  players: readonly WerewolfPlayer[],
  excludeJids?: ReadonlySet<string>,
): string {
  const lines = players
    .filter((p) => !p.isEliminated && (!excludeJids || !excludeJids.has(p.jid)))
    .map((p) => {
      const mayorBadge = p.role === 'mayor' && p.isRevealedMayor ? ' 🎖️' : '';
      return `${p.seat}. ${p.name}${mayorBadge}`;
    });
  return lines.length > 0 ? lines.join('\n') : '(tidak ada)';
}

function formatDeadRoster(players: readonly WerewolfPlayer[]): string {
  const dead = players.filter((p) => p.isEliminated);
  if (dead.length === 0) return '';
  return dead
    .map((p) =>
      p.eliminatedBy === 'left'
        ? `#${p.seat} ${p.name} (keluar grup)`
        : `#${p.seat} ${p.name} (${formatRevealedDeathRole(p)})`,
    )
    .join(', ');
}

function formatCompactTargets(
  players: readonly WerewolfPlayer[],
  excludeJids?: ReadonlySet<string>,
): string {
  return players
    .filter((p) => !p.isEliminated && (!excludeJids || !excludeJids.has(p.jid)))
    .map((p) => `${p.seat}. ${p.name}`)
    .join(' | ');
}

function formatRevealedDeathRole(player: WerewolfPlayer): string {
  const role = player.role ?? 'villager';
  if (role === 'infected' && !player.isTransformed) {
    return WEREWOLF_ROLE_LABELS.villager;
  }
  if (role === 'jester' && player.transformedFromExecutioner) {
    return `${WEREWOLF_ROLE_LABELS.jester} (Eks-Algojo)`;
  }
  return WEREWOLF_ROLE_LABELS[role];
}

function findPlayerByNumberOrJid(
  state: WerewolfState,
  targetNumber?: number,
  targetJid?: string,
  choice?: string,
): WerewolfPlayer | undefined {
  if (typeof targetNumber === 'number' && Number.isInteger(targetNumber)) {
    return state.players.find((p) => p.seat === targetNumber);
  }
  if (targetJid) {
    return state.players.find((p) => p.jid === targetJid);
  }
  if (choice) {
    const num = Number.parseInt(choice.trim().replace(/^#/, ''), 10);
    if (Number.isInteger(num)) {
      return state.players.find((p) => p.seat === num);
    }
  }
  return undefined;
}

function findTargetPlayer(
  state: WerewolfState,
  payload?: WerewolfActionPayload,
): WerewolfPlayer | undefined {
  return findPlayerByNumberOrJid(state, payload?.targetNumber, payload?.targetJid, payload?.choice);
}

// ============================================================================
// EXECUTIONER TRANSFORMATION HELPER
// ============================================================================

function checkAndTransformExecutioners(
  state: WerewolfState,
  deadNonVoteJids: ReadonlySet<string>,
  dms: WerewolfDirectMessage[],
): WerewolfPlayer[] {
  const transformed: WerewolfPlayer[] = [];
  if (deadNonVoteJids.size === 0) return transformed;

  for (const p of state.players) {
    if (
      !p.isEliminated &&
      p.role === 'executioner' &&
      p.executionerTargetJid &&
      deadNonVoteJids.has(p.executionerTargetJid)
    ) {
      p.role = 'jester';
      p.transformedFromExecutioner = true;
      pushUnique(state.telemetry.executionerTurnedJesterJids, p.jid);
      transformed.push(p);
      state.chronology.push(
        `Hari ${state.day}: Target Algojo gugur di luar sidang — #${p.seat} ${p.name} berubah menjadi 🃏 Badut.`,
      );
      dms.push({
        recipientJid: p.jid,
        text: [
          '🃏 *TRANSFORMASI PERAN — KAMU MENJADI BADUT!*',
          'Target eksekusimu telah gugur di luar sidang voting.',
          'Sekarang peranmu berubah permanen menjadi *🃏 Badut* (Faksi Netral).',
          'Tugas barumu: Pancing warga agar mengeksekusimu lewat voting siang untuk menang seketika!',
        ].join('\n'),
        imageAsset: WEREWOLF_BANNERS.roles.jester,
      });
    }
  }
  return transformed;
}


/**
 * Hapus semua aksi tertunda milik pemain yang baru gugur di luar resolusi
 * fase (moderasi / keluar grup): aksi malamnya, suaranya, kesiapan vote,
 * antrean tembakan Pemburu, dan penunjukan Hakim yang menargetkannya.
 * Suara pemain LAIN untuk target ini sengaja dibiarkan (W-L14: tally
 * mengabaikannya, voter tidak dihitung AFK).
 */
function clearWerewolfPlayerPendingActions(state: WerewolfState, target: WerewolfPlayer): void {
  delete state.nightActions.werewolfTargets[target.jid];
  if (target.role === 'alpha_wolf') state.nightActions.alphaSecondTargetJid = undefined;
  if (target.role === 'seer') state.nightActions.seerTargetJid = undefined;
  if (target.role === 'apprentice_seer') state.nightActions.apprenticeSeerTargetJid = undefined;
  if (target.role === 'guardian') state.nightActions.guardianTargetJid = undefined;
  if (target.role === 'sheriff') state.nightActions.sheriffTargetJid = undefined;
  if (target.role === 'tracker') state.nightActions.trackerTargetJid = undefined;
  if (target.role === 'serial_killer') state.nightActions.skTargetJid = undefined;
  if (target.role === 'jailer') state.nightActions.jailerTargetJid = undefined;
  if (target.role === 'trapper') state.nightActions.trapperTargetJid = undefined;
  if (target.role === 'gambler') {
    state.nightActions.gamblerTargetJid = undefined;
    state.nightActions.gamblerGuessedRole = undefined;
  }
  if (target.role === 'lone_wolf') state.nightActions.loneWolfTargetJid = undefined;
  state.nightActions.actedJids = state.nightActions.actedJids.filter((jid) => jid !== target.jid);
  delete state.dayVotes[target.jid];
  state.readyToVoteJids = state.readyToVoteJids.filter((jid) => jid !== target.jid);
  if (state.pendingHunterJids) {
    state.pendingHunterJids = state.pendingHunterJids.filter((jid) => jid !== target.jid);
  }
  if (state.judgeTargetJid === target.jid) state.judgeTargetJid = undefined;
}

// ============================================================================
// WIN CONDITION CHECKS (A: NIGHT/MODERATION, B: VOTE RESOLUTION)
// ============================================================================

interface WinCheckOutcome {
  readonly faction: WerewolfWinnerFaction;
  readonly winnerRole?: WerewolfRole;
  readonly winnerJids: string[];
  readonly headline: string;
  readonly bannerAsset: string;
}

function evaluateStandardWinCondition(state: WerewolfState): WinCheckOutcome | null {
  const alive = getAliveWerewolfPlayers(state);
  if (alive.length === 0) {
    return {
      faction: 'none',
      winnerJids: [],
      headline:
        '💀 *TIDAK ADA YANG SELAMAT!*\nSeluruh penghuni desa gugur bersamaan. Permainan berakhir seri.',
      bannerAsset: WEREWOLF_BANNERS.dawn,
    };
  }

  const activeWolves = alive.filter((p) => isActiveWolf(p));
  const aliveSks = alive.filter((p) => p.role === 'serial_killer');
  const aliveLoneWolves = alive.filter((p) => p.role === 'lone_wolf');

  // (1) Solo: hanya 1 pemain hidup dan itu Serial Killer atau Lone Wolf.
  if (
    alive.length === 1 &&
    (alive[0].role === 'serial_killer' || alive[0].role === 'lone_wolf')
  ) {
    const solo = alive[0];
    const isSk = solo.role === 'serial_killer';
    return {
      faction: 'neutral',
      winnerRole: solo.role,
      winnerJids: [solo.jid],
      headline: isSk
        ? '🔪 *KEMENANGAN SERIAL KILLER!*\nTidak ada lagi yang mampu menghentikan pembunuh berantai. Desa tenggelam dalam kesunyian berdarah.'
        : '🌑 *KEMENANGAN SERIGALA TUNGGAL!*\nSerigala terakhir yang berdiri sendiri menghabisi seluruh desa. Tidak ada lagi yang tersisa untuk melawannya.',
      bannerAsset: WEREWOLF_BANNERS.winNeutral,
    };
  }

  // Serial Killer solo victory: no active wolves remain and SK is last survivor or in unstoppable 1v1
  // (Lone Wolf yang masih hidup memblokir kemenangan SK — keduanya harus saling menghabisi dulu.)
  if (
    aliveSks.length > 0 &&
    activeWolves.length === 0 &&
    aliveLoneWolves.length === 0 &&
    alive.length <= 2
  ) {
    const skWinners = state.players.filter((p) => p.role === 'serial_killer' && !p.isEliminated);
    return {
      faction: 'neutral',
      winnerRole: 'serial_killer',
      winnerJids: skWinners.map((p) => p.jid),
      headline:
        '🔪 *KEMENANGAN SERIAL KILLER!*\nTidak ada lagi yang mampu menghentikan pembunuh berantai. Desa tenggelam dalam kesunyian berdarah.',
      bannerAsset: WEREWOLF_BANNERS.winNeutral,
    };
  }

  // (2) Villagers victory: all active wolves, Serial Killer AND Lone Wolf are eliminated
  if (activeWolves.length === 0 && aliveSks.length === 0 && aliveLoneWolves.length === 0) {
    const villagerWinners = state.players.filter(
      (p) => getWerewolfPlayerEffectiveFaction(p) === 'villagers',
    );
    return {
      faction: 'villagers',
      winnerJids: villagerWinners.map((p) => p.jid),
      headline:
        '🏆 *KEMENANGAN WARGA DESA!*\nSeluruh ancaman malam berhasil disingkirkan. Desa kembali aman saat fajar menyingsing.',
      bannerAsset: WEREWOLF_BANNERS.winVillagers,
    };
  }

  // (3) Werewolves victory: no SK alive and active wolves >= non-wolf alive players.
  // Lone Wolf dihitung sebagai non-pack (boleh hidup saat kawanan menang — dan ia kalah).
  const nonWolvesCount = alive.length - activeWolves.length;
  if (aliveSks.length === 0 && activeWolves.length > 0 && activeWolves.length >= nonWolvesCount) {
    const wolfWinners = state.players.filter(
      (p) => getWerewolfPlayerEffectiveFaction(p) === 'werewolves',
    );
    return {
      faction: 'werewolves',
      winnerJids: wolfWinners.map((p) => p.jid),
      headline:
        '🐺 *KEMENANGAN WEREWOLF!*\nKawanan serigala telah menguasai desa. Tidak ada lagi warga yang mampu melawan.',
      bannerAsset: WEREWOLF_BANNERS.winWerewolves,
    };
  }

  return null;
}

function evaluateVoteWinCondition(
  state: WerewolfState,
  executedPlayer?: WerewolfPlayer,
): WinCheckOutcome | null {
  // Priority 1: Jester executed by day vote
  if (executedPlayer && executedPlayer.role === 'jester') {
    state.telemetry.jesterWinDay = state.day;
    const isPlotTwist = executedPlayer.transformedFromExecutioner === true;
    return {
      faction: 'neutral',
      winnerRole: 'jester',
      winnerJids: [executedPlayer.jid],
      headline: isPlotTwist
        ? `🃏 *KEJUTAN BESAR! KEMENANGAN BADUT (${executedPlayer.name})!*\nMantan Algojo yang berubah menjadi Badut berhasil menipu warga untuk mengeksekusinya!`
        : `🃏 *KEMENANGAN BADUT (${executedPlayer.name})!*\nWarga desa masuk perangkap! Badut tertawa paling akhir dari tiang gantungan.`,
      bannerAsset: WEREWOLF_BANNERS.winNeutral,
    };
  }

  // Priority 2: Executioner's target executed by day vote (while Executioner is alive)
  if (executedPlayer) {
    const winningExec = state.players.find(
      (p) =>
        !p.isEliminated &&
        p.role === 'executioner' &&
        p.executionerTargetJid === executedPlayer.jid,
    );
    if (winningExec) {
      return {
        faction: 'neutral',
        winnerRole: 'executioner',
        winnerJids: [winningExec.jid],
        headline: `🪓 *KEMENANGAN EXECUTIONER (${winningExec.name})!*\nTarget rahasianya (*#${executedPlayer.seat} ${executedPlayer.name}*) berhasil dieksekusi oleh sidang warga!`,
        bannerAsset: WEREWOLF_BANNERS.winNeutral,
      };
    }
  }

  // Priority 3: Standard elimination checks
  return evaluateStandardWinCondition(state);
}

function enterEpilogueWin(
  state: WerewolfState,
  outcome: WinCheckOutcome,
  leadText: string,
  dms?: WerewolfDirectMessage[],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  state.status = 'epilogue_win';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.epilogue_win;
  state.phaseStartedAt = now;
  state.winnerFaction = outcome.faction;
  state.winnerRole = outcome.winnerRole;

  // Co-win (§23): Survivor hidup ikut menang apapun faksi pemenang; Servant
  // menang bila masternya hidup saat game berakhir (meskipun Servant mati).
  const aliveJids = new Set(getAliveWerewolfPlayers(state).map((p) => p.jid));
  const coWinnerJids = state.players
    .filter(
      (p) =>
        (p.role === 'survivor' && !p.isEliminated) ||
        (p.role === 'servant' &&
          p.servantMasterJid !== undefined &&
          aliveJids.has(p.servantMasterJid)),
    )
    .map((p) => p.jid);
  state.winnerJids = [...new Set([...outcome.winnerJids, ...coWinnerJids])];

  const winnerSet = new Set(state.winnerJids);
  for (const p of state.players) {
    const isWin = winnerSet.has(p.jid);
    p.score = isWin ? (p.isEliminated ? 120 : 150) : 20;
  }

  state.chronology.push(
    `Hari ${state.day}: Permainan berakhir — Faksi pemenang: ${outcome.faction === 'none' ? 'tidak ada' : FACTION_DISPLAY[outcome.faction]}${outcome.winnerRole ? ` (${WEREWOLF_ROLE_LABELS[outcome.winnerRole]})` : ''}.`,
  );

  const broadcastMessage = [leadText, '', outcome.headline]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n')
    .trim();

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    isGameOver: false,
    winnerJids: [...(state.winnerJids ?? [])],
    mentions: state.players.map((p) => p.jid),
    bannerAsset: outcome.bannerAsset,
    skipBoardRender: true,
    directMessages: dms && dms.length > 0 ? dms : undefined,
    broadcastMessage,
  };
}

function buildFinalCeremonyBroadcast(state: WerewolfState): string {
  const factionOf = (p: WerewolfPlayer): WerewolfFaction =>
    WEREWOLF_ROLE_BASE_FACTION[p.originalRole ?? p.role ?? 'villager'];
  const wolfPlayers = state.players.filter((p) => factionOf(p) === 'werewolves');
  const villagerPlayers = state.players.filter((p) => factionOf(p) === 'villagers');
  const neutralPlayers = state.players.filter((p) => factionOf(p) === 'neutral');

  const formatMemberLine = (p: WerewolfPlayer): string => {
    const statusIcon = p.isEliminated ? '☠️' : '❤️';
    const orig = p.originalRole ?? p.role ?? 'villager';
    const cur = p.role ?? orig;
    let roleDesc = WEREWOLF_ROLE_LABELS[cur];
    if (orig === 'infected') {
      roleDesc = p.isTransformed
        ? `${WEREWOLF_ROLE_LABELS.infected} (Berubah Malam 3)`
        : `${WEREWOLF_ROLE_LABELS.infected} (Tidur Lelap — belum berubah, masih tampak sebagai Warga Desa)`;
    } else if (orig === 'executioner' && p.transformedFromExecutioner) {
      roleDesc = `${WEREWOLF_ROLE_LABELS.executioner} → ${WEREWOLF_ROLE_LABELS.jester}`;
    } else if (orig === 'mayor' && p.isRevealedMayor) {
      roleDesc = `${WEREWOLF_ROLE_LABELS.mayor} (Terungkap)`;
    }
    return `• ${statusIcon} #${p.seat} ${p.name} — *${roleDesc}*`;
  };

  const sections: string[] = ['📜 *PENGUNGKAPAN PERAN & KRONOLOGI PERMAINAN*'];

  if (wolfPlayers.length > 0) {
    sections.push('', '*Faksi Serigala:*', ...wolfPlayers.map(formatMemberLine));
  }
  if (villagerPlayers.length > 0) {
    sections.push('', '*Faksi Warga Desa:*', ...villagerPlayers.map(formatMemberLine));
  }
  if (neutralPlayers.length > 0) {
    sections.push('', '*Faksi Netral:*', ...neutralPlayers.map(formatMemberLine));
  }

  if (state.chronology.length > 0) {
    sections.push('', '*Kronologi Singkat:*', ...state.chronology.map((c) => `• ${c}`));
  }

  sections.push(
    '',
    'Gunakan perintah *ww start* untuk ronde baru atau *arcade* untuk melihat papan peringkat.',
  );

  return sections.join('\n').trim();
}

// ============================================================================
// DM BUILDERS (ROLE DISTRIBUTION, NIGHT PROMPTS, SECRET BALLOT)
// ============================================================================

function buildRoleDistributionDms(state: WerewolfState): WerewolfDirectMessage[] {
  const dms: WerewolfDirectMessage[] = [];
  const activeWolves = state.players.filter((p) => !p.isEliminated && isActiveWolf(p));

  for (const player of state.players) {
    const actualRole = player.role ?? 'villager';
    // True Sleeper: untransformed infected receives a 100% authentic Villager card!
    const displayRole: WerewolfRole =
      actualRole === 'infected' && !player.isTransformed ? 'villager' : actualRole;
    const displayFaction = FACTION_DISPLAY[WEREWOLF_ROLE_BASE_FACTION[displayRole]];

    const lines: string[] = [
      `*PERANMU: ${WEREWOLF_ROLE_LABELS[displayRole].toUpperCase()}*`,
      `Faksi: *${displayFaction}*`,
      '',
    ];

    switch (displayRole) {
      case 'werewolf': {
        lines.push(
          'Tugasmu: Eliminasi warga setiap malam dan sembunyikan identitasmu saat sidang siang.',
        );
        const partners = activeWolves.filter((w) => w.jid !== player.jid);
        if (partners.length > 0) {
          lines.push(
            `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name} (${WEREWOLF_ROLE_LABELS[w.role ?? 'werewolf']})`).join(', ')}*`,
          );
        }
        break;
      }
      case 'alpha_wolf': {
        lines.push(
          'Tugasmu: Pemimpin kawanan Serigala. Kamu dapat memangsa 1 target tiap malam, DAN mulai Malam ke-2 dapat mengaktifkan *Amuk Darah (bunuh ganda: 2 target berbeda dalam satu malam)*. Setelah dipakai, Amuk Darah harus menunggu 3 malam sebelum bisa dipakai lagi.',
        );
        const partners = activeWolves.filter((w) => w.jid !== player.jid);
        if (partners.length > 0) {
          lines.push(
            `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name}`).join(', ')}*`,
          );
        }
        break;
      }
      case 'mad_wolf': {
        lines.push(
          'Tugasmu: Anggota kawanan Serigala. Eliminasi warga setiap malam bersama kawanan — dan bila warga berani menggantungmu di sidang, 1 pemilihmu ikut mati bersamamu!',
        );
        const partners = activeWolves.filter((w) => w.jid !== player.jid);
        if (partners.length > 0) {
          lines.push(
            `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name} (${WEREWOLF_ROLE_LABELS[w.role ?? 'werewolf']})`).join(', ')}*`,
          );
        }
        break;
      }
      case 'hunter':
        lines.push(
          'Tugasmu: Pemburu desa. Kamu tidak punya aksi malam — TAPI bila kamu gugur di dalam permainan (dibunuh serigala/pembunuh malam, atau digantung sidang), kamu boleh menembak 1 pemain lain lewat DM sebelum fase lanjut!',
        );
        break;
      case 'apprentice_seer':
        lines.push(
          'Tugasmu: Murid Penerawang. Kamu belum bisa menerawang selama Penerawang masih hidup. Begitu Penerawang gugur, kamu MEWARISI kemampuannya: terawang 1 pemain setiap malam mulai malam berikutnya.',
        );
        break;
      case 'jailer':
        lines.push(
          'Tugasmu: Sipir desa. Tiap 2 malam kamu boleh memenjarakan 1 pemain (boleh dirimu sendiri): yang dipenjara tidak bisa beraksi DAN tidak bisa dibunuh malam itu. Orang yang sama maksimal 2× berturut-turut — setelah itu harus memenjarakan orang lain dulu.',
        );
        break;
      case 'judge':
        lines.push(
          'Tugasmu: Hakim desa. SEKALI sepanjang game, saat voting siang, balas `hakim <nomor>` lewat DM untuk menunjuk 1 pemain yang LANGSUNG digantung — terlepas dari jumlah suara (bahkan 0 suara). Kamu tetap voting seperti biasa.',
        );
        break;
      case 'survivor':
        lines.push(
          'Tugasmu: Penyintas. Kamu tidak punya kemampuan — objektifmu hanya satu: TETAP HIDUP sampai game berakhir. Bila kamu masih hidup saat ada faksi yang menang, kamu ikut menang bersama mereka!',
        );
        break;
      case 'knight':
        lines.push(
          'Tugasmu: Ksatria desa. Bila kamu dibunuh DI MALAM HARI, 1 penyerangmu ikut mati bersamamu (diserang kawanan: 1 serigala acak gugur; diserang Pembunuh Berantai/Serigala Tunggal: penyerang itu sendiri yang gugur).',
        );
        break;
      case 'servant': {
        lines.push(
          'Tugasmu: Pelayan. Segera setelah pembagian peran, pilih 1 pemain sebagai TUANMU lewat DM (balas angka pemain). Kamu MENANG bila tuanmu masih hidup saat game berakhir — meskipun kamu sendiri sudah gugur!',
        );
        break;
      }
      case 'trapper':
        lines.push(
          'Tugasmu: Penjebak desa. Tiap malam pasang perangkap pada 1 pemain (TIDAK boleh pada dirimu sendiri): bila ada yang menyerang pemain itu malam itu, penyerangnya mati dan yang diserang selamat!',
        );
        break;
      case 'bait':
        lines.push(
          'Tugasmu: Umpan desa. Bila kamu diserang di malam hari, 1 penyerangmu mati dan kamu SELAMAT — tapi hanya SEKALI sepanjang game. Setelah terpicu 1×, kamu tidak lagi kebal.',
        );
        break;
      case 'fisherman':
        lines.push(
          'Tugasmu: Nelayan desa. Kamu punya 3 pertanyaan ya/tidak ke bot tentang game — masing-masing 1× hanya saat diskusi Hari 1, 3, dan 5. Balas `tanya <pemain> <peran/faksi>` lewat DM (contoh: `tanya 3 serigala`). Kuota hari yang tidak dipakai hangus!',
        );
        break;
      case 'gambler':
        lines.push(
          'Tugasmu: Penjudi. Tiap malam kamu boleh menebak 1 pemain + perannya lewat DM (`<angka> <peran>`, contoh: `3 penerawang`; nama Inggris lama juga diterima). Tebakan BENAR = kamu MENANG LANGSUNG; tebakan SALAH = kamu mati! (Tidak boleh menebak diri sendiri.)',
        );
        break;
      case 'lone_wolf':
        lines.push(
          'Tugasmu: Serigala Tunggal — faksi SOLO. Kamu tidak berkelompok dan tidak diketahui siapa pun, termasuk kawanan serigala. Bunuh 1 pemain tiap malam (boleh menarget serigala). Penerawang membacamu sebagai serigala. Kamu menang HANYA bila menjadi satu-satunya yang tersisa!',
        );
        break;
      case 'seer':
        lines.push(
          'Tugasmu: Terawang 1 pemain setiap malam untuk mengetahui apakah dia ancaman berbahaya (serigala / Pembunuh Berantai) atau warga.',
        );
        break;
      case 'guardian':
        lines.push(
          'Tugasmu: Lindungi 1 pemain setiap malam dari serangan mematikan (tidak bisa melindungi diri sendiri, tidak bisa melindungi orang yang sama 2 malam beruntun; Wali Kota yang terungkap tidak bisa dilindungi).',
        );
        break;
      case 'sheriff':
        lines.push(
          'Tugasmu: Mulai Malam ke-2 kamu dapat menembak tersangka (maksimal *2 peluru*, 1/malam). Hati-hati: menembak sesama Warga Desa membuat kalian BERDUA gugur!',
        );
        break;
      case 'mayor':
        lines.push(
          'Tugasmu: Pemimpin desa. Saat investigasi siang, kamu bisa mengungkap diri (`reveal`) agar suaramu bernilai *2x* secara permanen (namun Penjaga tidak lagi bisa melindungimu).',
        );
        break;
      case 'tracker':
        lines.push(
          'Tugasmu: Lacak 1 pemain setiap malam untuk mengetahui siapa yang dia kunjungi semalam.',
        );
        break;
      case 'jester':
        lines.push(
          'Tugasmu: Pancing warga desa agar mengeksekusimu lewat voting siang! Jika kamu dieksekusi di sidang, kamu MENANG SEDETIK ITU JUGA (mati di malam hari / moderasi tidak dihitung).',
        );
        break;
      case 'executioner': {
        const target = state.players.find((p) => p.jid === player.executionerTargetJid);
        lines.push(
          'Tugasmu: Buat target rahasiamu dieksekusi oleh warga lewat voting siang! Jika targetmu gugur di malam hari, kamu akan berubah menjadi *🃏 Badut*.',
        );
        if (target) {
          lines.push(`🎯 Target Eksekusimu: *#${target.seat} ${target.name}*`);
        }
        break;
      }
      case 'serial_killer':
        lines.push(
          'Tugasmu: Pembunuh Berantai yang bekerja sendirian! Kamu membunuh 1 pemain setiap malam mulai Malam ke-1. Singkirkan semua serigala dan jadilah penyintas terakhir untuk menang sendirian!',
        );
        break;
      default:
        lines.push(
          'Tugasmu: Amati diskusi di grup, cari kejanggalan, dan singkirkan para Serigala lewat voting siang.',
        );
        break;
    }

    dms.push({
      recipientJid: player.jid,
      text: lines.join('\n'),
      imageAsset: WEREWOLF_BANNERS.roles[displayRole],
    });
  }

  return dms;
}

function buildNightPromptDms(
  state: WerewolfState,
  transformedTonightJids: ReadonlySet<string>,
): WerewolfDirectMessage[] {
  const dms: WerewolfDirectMessage[] = [];
  const activeWolves = state.players.filter((p) => !p.isEliminated && isActiveWolf(p));
  const wolfJidSet = new Set(activeWolves.map((w) => w.jid));
  const nightSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.night / 1000);

  const newlyTransformedPlayers = state.players.filter((p) => transformedTonightJids.has(p.jid));
  const hasLivingSeer = state.players.some((p) => !p.isEliminated && p.role === 'seer');

  for (const player of state.players) {
    if (player.isEliminated) continue;
    const role = player.role ?? 'villager';

    // Untransformed infected gets no night prompt
    if (role === 'infected' && !player.isTransformed) continue;
    if (
      role === 'villager' ||
      role === 'mayor' ||
      role === 'jester' ||
      role === 'executioner' ||
      role === 'hunter' ||
      role === 'judge' ||
      role === 'survivor' ||
      role === 'servant' ||
      role === 'bait' ||
      role === 'fisherman'
    ) {
      continue;
    }
    // Apprentice Seer: no prompt while the Seer still lives.
    if (role === 'apprentice_seer' && hasLivingSeer) continue;
    // Jailer on cooldown night: no prompt, not a pending actor.
    if (role === 'jailer' && !canPlayerActAtNight(player, state.day, state)) continue;

    const lines: string[] = [];

    if (role === 'infected' && transformedTonightJids.has(player.jid)) {
      lines.push('🧬 *TRANSFORMASI MALAM KE-3 — DARAH SERIGALA TERBANGUN!*');
      lines.push(
        'Selama ini kamu adalah *🧬 Terinfeksi yang tertidur lelap* (belum berubah, jadi tampak seperti Warga Desa)! Malam ini kamu resmi berubah dan bergabung dengan *Faksi Serigala*!',
      );
      const partners = activeWolves.filter((w) => w.jid !== player.jid);
      if (partners.length > 0) {
        lines.push(
          `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name} (${WEREWOLF_ROLE_LABELS[w.role ?? 'werewolf']})`).join(', ')}*`,
        );
      }
      lines.push('');
    } else if (isActiveWolf(player) && newlyTransformedPlayers.length > 0) {
      lines.push(
        `🧬 *KABAR KAWANAN:* ${newlyTransformedPlayers.map((p) => `#${p.seat} ${p.name}`).join(', ')} telah terbangun sebagai *Terinfeksi* dan bergabung dengan kawanan Serigala!`,
      );
      lines.push('');
    }

    if (role === 'alpha_wolf') {
      const canBloodlust =
        state.day >= 2 &&
        (state.alphaBloodlustLastUsedDay === undefined ||
          state.day - state.alphaBloodlustLastUsedDay >= 3);
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        canBloodlust
          ? '👑 *Amuk Darah SIAP!* Balas `angka` untuk 1 target, atau `angka1 angka2` untuk *bunuh ganda* (2 target sekaligus; atau `skip` untuk melewati):'
          : state.day === 1
            ? 'Balas *angka target* yang ingin kamu mangsa (Amuk Darah — bunuh ganda — terkunci di Malam 1, atau `skip` untuk melewati):'
            : `Balas *angka target* yang ingin kamu mangsa (Amuk Darah masih menunggu hingga Malam ${(state.alphaBloodlustLastUsedDay ?? 0) + 3}, atau \`skip\` untuk melewati):`,
      );
      lines.push(formatCompactTargets(state.players, wolfJidSet));
    } else if (isActiveWolf(player)) {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu mangsa bersama kawanan (atau `skip`):');
      lines.push(formatCompactTargets(state.players, wolfJidSet));
    } else if (role === 'seer' || role === 'apprentice_seer') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      if (role === 'apprentice_seer') {
        lines.push('🔮 *Penerawang telah gugur — kamu mewarisi kemampuan terawangan!*');
      }
      lines.push('Balas *angka target* yang ingin kamu terawang (atau `skip`):');
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'guardian') {
      const excluded = new Set<string>([player.jid]);
      if (state.lastProtectedJid) excluded.add(state.lastProtectedJid);
      for (const p of state.players) {
        if (p.role === 'mayor' && p.isRevealedMayor) excluded.add(p.jid);
      }
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu lindungi (atau `skip`):');
      lines.push(formatCompactTargets(state.players, excluded));
    } else if (role === 'sheriff') {
      if (state.day === 1) {
        lines.push(`🌙 *Malam ke-${state.day}:* Pistol Sherif masih terkunci di Malam ke-1.`);
        lines.push('Kamu baru dapat menembak mulai Malam ke-2 (2 peluru).');
      } else if ((player.bulletsLeft ?? 0) <= 0) {
        continue;
      } else {
        lines.push(
          `🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).* Sisa peluru: *${player.bulletsLeft ?? 0}/2*.`,
        );
        lines.push('Balas *angka target* yang ingin kamu tembak (atau `skip`):');
        lines.push(formatCompactTargets(state.players, new Set([player.jid])));
      }
    } else if (role === 'tracker') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu lacak pergerakannya (atau `skip`):');
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'serial_killer') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu bunuh malam ini (atau `skip`):');
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'jailer') {
      const lastUsed = player.jailerLastUsedDay;
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        lastUsed === undefined
          ? 'Balas *angka target* yang ingin kamu PENJARA malam ini (boleh dirimu sendiri, atau `skip`):'
          : `Balas *angka target* yang ingin kamu PENJARA malam ini (terakhir memenjarakan di Malam ${lastUsed}, atau \`skip\`):`,
      );
      lines.push('Yang dipenjara tidak bisa beraksi dan tidak bisa dibunuh malam ini.');
      lines.push(formatCompactTargets(state.players));
    } else if (role === 'trapper') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        'Balas *angka target* yang ingin kamu pasangi PERANGKAP malam ini (TIDAK boleh dirimu sendiri, atau `skip`):',
      );
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'gambler') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        'Balas `<angka> <peran>` untuk menebak (contoh: `3 penerawang`) — nama Inggris lama (mis. `3 seer`) juga diterima. Benar = kamu MENANG LANGSUNG, salah = kamu mati! Atau `skip` bila tidak menebak.',
      );
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'lone_wolf') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        'Balas *angka target* yang ingin kamu bunuh sendirian malam ini — boleh menarget serigala kawanan sekalipun (atau `skip`):',
      );
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    }

    dms.push({
      recipientJid: player.jid,
      text: lines.join('\n'),
      imageAsset:
        role === 'infected' && transformedTonightJids.has(player.jid)
          ? WEREWOLF_BANNERS.roles.infected
          : undefined,
    });
  }

  return dms;
}

function buildSecretBallotDms(state: WerewolfState): WerewolfDirectMessage[] {
  const voteSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.day_vote_dm / 1000);
  const dms: WerewolfDirectMessage[] = [];

  for (const voter of getAliveWerewolfPlayers(state)) {
    const weightNote =
      voter.role === 'mayor' && voter.isRevealedMayor ? ' (Suara Wali Kota bernilai *2x*!)' : '';
    const judgeNote =
      voter.role === 'judge' && !voter.judgeUsed
        ? '\n⚖️ *Hakim:* balas `hakim <nomor>` lewat DM untuk menunjuk 1 pemain yang LANGSUNG digantung (sekali sepanjang game, terlepas dari suara)!'
        : '';
    dms.push({
      recipientJid: voter.jid,
      text: [
        `🗳️ *SURAT SUARA RAHASIA — HARI KE-${state.day}* (${voteSec} detik)${weightNote}`,
        'Balas *angka kandidat* yang ingin kamu eksekusi, atau `skip` untuk tidak memilih.',
        'Suara bersifat *RAHASIA* dan *TERKUNCI* setelah dikirim.',
        judgeNote,
        '',
        formatCompactTargets(state.players, new Set([voter.jid])),
      ].join('\n'),
    });
  }

  return dms;
}

// ============================================================================
// PHASE TRANSITION IMPLEMENTATIONS
// ============================================================================

function advanceProloguePhase(state: WerewolfState, now = Date.now()): GameActionResult<WerewolfState> {
  state.status = 'role_distribution';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.role_distribution;
  state.phaseStartedAt = now;

  const dms = buildRoleDistributionDms(state);
  const broadcastMessage = [
    '📩 *PEMBAGIAN PERAN RAHASIA*',
    `Kartu peran telah dikirim via *DM pribadi* kepada seluruh *${state.players.length} pemain*.`,
    '',
    buildWerewolfPrologueSummary(state),
    '',
    'Baca peranmu diam-diam! Malam ke-1 akan segera dimulai...',
  ].join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: WEREWOLF_BANNERS.start,
    skipBoardRender: true,
    directMessages: dms,
    mentions: state.players.map((p) => p.jid),
    broadcastMessage,
  };
}

function startNightPhase(state: WerewolfState, now = Date.now()): GameActionResult<WerewolfState> {
  state.day += 1;
  state.status = 'night';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.night;
  state.phaseStartedAt = now;
  state.nightActions = emptyNightActions();
  state.dayVotes = {};
  state.readyToVoteJids = [];

  // Night 3 True Sleeper transformation!
  const transformedTonight = new Set<string>();
  if (state.day === 3) {
    for (const p of state.players) {
      if (!p.isEliminated && p.role === 'infected' && !p.isTransformed) {
        p.isTransformed = true;
        transformedTonight.add(p.jid);
        pushUnique(state.telemetry.infectedTransformedJids, p.jid);
        state.chronology.push(
          `Malam 3: #${p.seat} ${p.name} terbangun sebagai 🧬 Terinfeksi dan bergabung dengan kawanan Serigala.`,
        );
      }
    }
  }

  const dms = buildNightPromptDms(state, transformedTonight);

  // Servant yang belum memilih master saat malam dimulai: master diundi
  // acak dari pemain hidup (fallback timeout 45 detik di plugin).
  const undecidedServant = state.players.find(
    (p) => !p.isEliminated && p.role === 'servant' && !p.servantMasterJid,
  );
  if (undecidedServant) {
    const candidates = state.players.filter(
      (p) => !p.isEliminated && p.jid !== undecidedServant.jid,
    );
    if (candidates.length > 0) {
      const shuffled = shuffleWithSeed(candidates, state.seed);
      state.seed = shuffled.nextSeed;
      const master = shuffled.items[0];
      undecidedServant.servantMasterJid = master.jid;
      dms.push({
        recipientJid: undecidedServant.jid,
        text: [
          '🧹 *TUANMU DIUNDI ACAK!*',
          `Kamu tidak memilih tepat waktu — tuanmu adalah *#${master.seat} ${master.name}*.`,
          'Kamu MENANG bila tuanmu masih hidup saat game berakhir.',
        ].join('\n'),
      });
    }
  }

  const alive = getAliveWerewolfPlayers(state);
  const nightSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.night / 1000);

  const broadcastMessage = [
    `🌙 *MALAM KE-${state.day} TIBA* (${alive.length} warga hidup)`,
    'Kabut tebal menyelimuti desa. Semua warga menutup pintu rumah masing-masing...',
    `📩 Peran aktif malam — silakan kirim aksimu lewat *DM* (*${nightSec} detik*)!`,
  ].join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: WEREWOLF_BANNERS.night,
    skipBoardRender: true,
    directMessages: dms,
    broadcastMessage,
  };
}

export function buildHunterShotDm(state: WerewolfState, hunter: WerewolfPlayer): WerewolfDirectMessage {
  const shotSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.hunter_shot / 1000);
  return {
    recipientJid: hunter.jid,
    text: [
      `🏹 *TEMBAKAN TERAKHIR PEMBURU — #${hunter.seat} ${hunter.name}*`,
      `Kamu gugur, tapi jarimu masih di pelatuk! Balas *angka target* yang ingin kamu tembak bersamamu (${shotSec} detik), atau \`skip\` bila tidak menembak.`,
      'Yang ditembak langsung gugur bersamamu. (Badut yang ditembak TIDAK menang.)',
      '',
      formatCompactTargets(state.players),
    ].join('\n'),
  };
}

export function buildServantChoiceDm(state: WerewolfState, servant: WerewolfPlayer): WerewolfDirectMessage {
  return {
    recipientJid: servant.jid,
    text: [
      '🧹 *PELAYAN — PILIH TUANMU!*',
      'Balas *angka pemain* yang kamu pilih sebagai tuanmu (45 detik). Kamu MENANG bila tuanmu masih hidup saat game berakhir — meskipun kamu sendiri sudah gugur!',
      'Bila tidak memilih, tuanmu diundi acak.',
      '',
      formatCompactTargets(
        state.players,
        new Set([servant.jid]),
      ),
    ].join('\n'),
  };
}

/**
 * Satu langkah fase 'hunter_shot': terapkan tembakan Hunter saat ini (atau
 * lewati bila timeout/skip), lalu prompt Hunter berikutnya atau lanjutkan
 * fase asal (malam → fajar; sidang → vote_resolution/epilogue).
 * `hunterShotLead` (malam: fajar; sidang: tally) + `hunterShotDeaths`
 * dicatat di state saat fase dimasuki.
 */
function resolveHunterShotPhase(
  state: WerewolfState,
  shotTargetJid: string | undefined,
  dms: WerewolfDirectMessage[],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  const queue = state.pendingHunterJids ?? [];
  const currentJid = queue[0];
  const hunter = state.players.find((p) => p.jid === currentJid);
  const lead = state.hunterShotLead ?? '';
  const shotDeaths = state.hunterShotDeaths ?? [];

  if (hunter && shotTargetJid) {
    const target = state.players.find((p) => p.jid === shotTargetJid && !p.isEliminated);
    if (target) {
      target.isEliminated = true;
      target.eliminatedOnDay = state.day;
      target.eliminatedBy = 'hunter';
      shotDeaths.push(target.jid);
      state.chronology.push(
        `Hari ${state.day}: #${hunter.seat} ${hunter.name} (🏹 Pemburu) menembak #${target.seat} ${target.name} (${formatRevealedDeathRole(target)}) sebelum gugur.`,
      );
      checkAndTransformExecutioners(state, new Set([target.jid]), dms);
      // Rantai: korban tembakan yang juga Pemburu ikut mendapat giliran tembak.
      if (target.role === 'hunter' && !queue.includes(target.jid)) {
        queue.push(target.jid);
      }
    }
  }
  queue.shift();
  state.pendingHunterJids = queue;
  state.hunterShotDeaths = shotDeaths;

  const shotLines = shotDeaths.map((jid) => {
    const dead = state.players.find((p) => p.jid === jid);
    return dead
      ? `🏹 #${dead.seat} ${formatPlayerTag(dead.jid)} (${dead.name}) — *${formatRevealedDeathRole(dead)}* gugur oleh tembakan Pemburu!`
      : '';
  }).filter(Boolean);
  const fullLead = [lead, ...(shotLines.length > 0 ? ['', ...shotLines] : [])]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n')
    .trim();

  if (queue.length > 0) {
    const nextHunter = state.players.find((p) => p.jid === queue[0]);
    state.status = 'hunter_shot';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.hunter_shot;
    state.phaseStartedAt = now;
    const nextDm = nextHunter ? buildHunterShotDm(state, nextHunter) : undefined;
    return {
      success: true,
      state,
      bannerAsset: WEREWOLF_BANNERS.kill,
      skipBoardRender: true,
      directMessages: [...dms, ...(nextDm ? [nextDm] : [])],
      broadcastMessage: `${fullLead}\n\n🔫 *TEMBAKAN PEMBURU BERIKUTNYA...*`,
    };
  }

  // Antrean habis — bersihkan field fase lalu lanjutkan fase asal.
  // (hunterShotExecutedJid sengaja dibiarkan: finishHunterShotPhase
  // memakainya untuk membedakan konteks sidang vs malam.)
  state.pendingHunterJids = undefined;
  state.hunterShotContext = undefined;
  state.hunterShotLead = undefined;
  state.hunterShotDeaths = undefined;

  return finishHunterShotPhase(state, fullLead, dms, now);
}

function finishHunterShotPhase(
  state: WerewolfState,
  fullLead: string,
  dms: WerewolfDirectMessage[],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  // Konteks sidang: hunterShotExecutedJid masih tersimpan di state saat
  // fungsi ini dipanggil dari resolveHunterShotPhase (dibersihkan setelah).
  const executedJid = state.hunterShotExecutedJid;
  if (executedJid !== undefined) {
    const executedPlayer = state.players.find((p) => p.jid === executedJid);
    state.hunterShotExecutedJid = undefined;
    const winOutcome = evaluateVoteWinCondition(state, executedPlayer);
    if (winOutcome) {
      return enterEpilogueWin(state, winOutcome, fullLead, dms, now);
    }
    state.status = 'vote_resolution';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.vote_resolution;
    state.phaseStartedAt = now;
    state.lastSummary = fullLead;
    return {
      success: true,
      state,
      bannerAsset: WEREWOLF_BANNERS.vote,
      skipBoardRender: true,
      directMessages: dms.length > 0 ? dms : undefined,
      mentions: state.players.filter((p) => p.isEliminated).map((p) => p.jid),
      broadcastMessage: fullLead,
    };
  }

  // Konteks malam: Win Check A ulang, lalu fajar seperti biasa.
  const winOutcome = evaluateStandardWinCondition(state);
  if (winOutcome) {
    return enterEpilogueWin(state, winOutcome, fullLead, dms, now);
  }
  state.dayVotes = {};
  state.readyToVoteJids = [];
  state.phaseStartedAt = now;
  if (state.useDawnTransition) {
    state.status = 'dawn_transition';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.dawn_transition;
    state.lastSummary = fullLead;
    return {
      success: true,
      state,
      bannerAsset: WEREWOLF_BANNERS.kill,
      skipBoardRender: true,
      directMessages: dms.length > 0 ? dms : undefined,
      mentions: state.players.filter((p) => p.isEliminated).map((p) => p.jid),
      broadcastMessage: fullLead,
    };
  }
  return enterDayInvestigationPhase(state, fullLead, dms, [], now);
}

function resolveNightPhase(
  state: WerewolfState,
  extraDms: WerewolfDirectMessage[] = [],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  const dms: WerewolfDirectMessage[] = [...extraDms];

  // Kematian malam dikumpulkan di sini agar Gambler (Step 0) & refleks
  // (Step 3) & Knight (Step 5b) masuk satu set kematian yang sama.
  let savedByGuardian = false;
  const killedRecords = new Map<string, { player: WerewolfPlayer; causes: WerewolfEliminationCause[] }>();

  // -------------------------------------------------------------------------
  // STEP 0a: JAILER — yang dipenjara tidak bisa beraksi / dibunuh malam ini
  // -------------------------------------------------------------------------
  const jailer = state.players.find((p) => !p.isEliminated && p.role === 'jailer');
  let jailedJid: string | undefined;
  if (
    jailer &&
    state.nightActions.jailerTargetJid &&
    state.nightActions.jailerTargetJid !== 'SKIP'
  ) {
    const jailed = state.players.find(
      (p) => p.jid === state.nightActions.jailerTargetJid && !p.isEliminated,
    );
    if (jailed) {
      jailedJid = jailed.jid;
      // Catat riwayat Sipir di sini (target final malam ini): cooldown +
      // aturan orang sama maks 2× berturut-turut.
      jailer.jailerLastUsedDay = state.day;
      if (jailer.jailerLastTargetJid === jailedJid) {
        jailer.jailerLastTargetStreak = (jailer.jailerLastTargetStreak ?? 1) + 1;
      } else {
        jailer.jailerLastTargetJid = jailedJid;
        jailer.jailerLastTargetStreak = 1;
      }
      if ((jailer.jailerLastTargetStreak ?? 0) >= 2) {
        jailer.jailerMustChangeFromJid = jailedJid;
      } else {
        jailer.jailerMustChangeFromJid = undefined;
      }
      dms.push({
        recipientJid: jailed.jid,
        text: `🔒 *KAMU DIPENJARA — MALAM KE-${state.day}*\nSipir menguncimu di sel semalam: aksimu malam ini dibatalkan dan tidak ada yang bisa membunuhmu malam ini.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // STEP 0b: GAMBLER — tebakan diresolusi PALING AWAL, sebelum kill malam.
  // Benar → menang instan; salah → Gambler mati (kill malam tetap berjalan).
  // Gambler yang dipenjara tidak bisa menebak (aksinya dibatalkan).
  // -------------------------------------------------------------------------
  const gambler = state.players.find((p) => !p.isEliminated && p.role === 'gambler');
  if (
    gambler &&
    gambler.jid !== jailedJid &&
    state.nightActions.gamblerTargetJid &&
    state.nightActions.gamblerTargetJid !== 'SKIP' &&
    state.nightActions.gamblerGuessedRole
  ) {
    const guessedTarget = state.players.find(
      (p) => p.jid === state.nightActions.gamblerTargetJid,
    );
    const guessedRole = state.nightActions.gamblerGuessedRole;
    if (guessedTarget && !guessedTarget.isEliminated) {
      // Peran BENAR saat ini (Infected sebelum N3 = infected — bukan villager).
      if (guessedTarget.role === guessedRole) {
        const lead = [
          `🎲 *TEBAKAN PENJUDI TEPAT!*`,
          `#${gambler.seat} ${gambler.name} menebak #${guessedTarget.seat} ${guessedTarget.name} adalah *${WEREWOLF_ROLE_LABELS[guessedRole]}* — dan BENAR!`,
        ].join('\n');
        state.chronology.push(
          `Malam ${state.day}: #${gambler.seat} ${gambler.name} (🎲 Penjudi) menebak peran #${guessedTarget.seat} ${guessedTarget.name} dengan tepat dan menang instan!`,
        );
        return enterEpilogueWin(
          state,
          {
            faction: 'neutral',
            winnerRole: 'gambler',
            winnerJids: [gambler.jid],
            headline: `🎲 *KEMENANGAN PENJUDI (${gambler.name})!*\nSatu tebakan nekat di kegelapan malam — dan tepat sasaran! Sang Penjudi membawa pulang seluruh taruhan desa.`,
            bannerAsset: WEREWOLF_BANNERS.winNeutral,
          },
          lead,
          dms,
          now,
        );
      }
      killedRecords.set(gambler.jid, { player: gambler, causes: ['gambler'] });
      state.chronology.push(
        `Malam ${state.day}: #${gambler.seat} ${gambler.name} (🎲 Penjudi) salah menebak peran #${guessedTarget.seat} ${guessedTarget.name} dan gugur!`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // STEP 1: GUARDIAN PROTECTION
  // -------------------------------------------------------------------------
  const guardian = state.players.find((p) => !p.isEliminated && p.role === 'guardian');
  let guardedJid: string | undefined;
  if (
    guardian &&
    guardian.jid !== jailedJid &&
    state.nightActions.guardianTargetJid &&
    state.nightActions.guardianTargetJid !== 'SKIP'
  ) {
    const guardTarget = state.players.find(
      (p) => p.jid === state.nightActions.guardianTargetJid && !p.isEliminated,
    );
    if (guardTarget && !(guardTarget.role === 'mayor' && guardTarget.isRevealedMayor)) {
      guardedJid = guardTarget.jid;
    }
  }
  state.lastProtectedJid = guardedJid;

  // -------------------------------------------------------------------------
  // STEP 2: SEER & TRACKER (INFO RESOLUTION BEFORE KILLS)
  // -------------------------------------------------------------------------
  // Seer (atau Apprentice Seer yang mewarisi — temuan atas JID-nya sendiri).
  const seer = state.players.find((p) => !p.isEliminated && p.role === 'seer');
  const apprenticeSeer = seer
    ? undefined
    : state.players.find((p) => !p.isEliminated && p.role === 'apprentice_seer');
  const seerActor = seer ?? apprenticeSeer;
  const seerTargetField =
    seerActor?.role === 'apprentice_seer'
      ? state.nightActions.apprenticeSeerTargetJid
      : state.nightActions.seerTargetJid;
  if (
    seerActor &&
    seerActor.jid !== jailedJid &&
    seerTargetField &&
    seerTargetField !== 'SKIP'
  ) {
    const inspected = state.players.find((p) => p.jid === seerTargetField);
    if (inspected) {
      const hasWolfAura = isWolfAura(inspected);
      const isSkAura = inspected.role === 'serial_killer';
      if (hasWolfAura || isSkAura) {
        incrementRecord(state.telemetry.seerEnemyHitsByJid, seerActor.jid, 1);
        if (!state.seerDiscoveredEnemyJids[seerActor.jid]) {
          state.seerDiscoveredEnemyJids[seerActor.jid] = [];
        }
        pushUnique(state.seerDiscoveredEnemyJids[seerActor.jid], inspected.jid);
      }

      const auraText = hasWolfAura
        ? `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* memiliki aura *🐺 SERIGALA / MENCURIGAKAN*!`
        : isSkAura
          ? `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* memiliki aura *🔪 PEMBUNUH BERANTAI / BERBAHAYA*!`
          : `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* terlihat sebagai *🏡 WARGA DESA / TIDAK MENCURIGAKAN*.`;

      dms.push({ recipientJid: seerActor.jid, text: auraText });
    }
  }

  const tracker = state.players.find((p) => !p.isEliminated && p.role === 'tracker');
  if (
    tracker &&
    tracker.jid !== jailedJid &&
    state.nightActions.trackerTargetJid &&
    state.nightActions.trackerTargetJid !== 'SKIP'
  ) {
    const tracked = state.players.find((p) => p.jid === state.nightActions.trackerTargetJid);
    if (tracked) {
      const visitedJids: string[] = [];
      // Yang dipenjara terlihat tidak keluar rumah (aksinya dibatalkan).
      if (tracked.jid !== jailedJid) {
        if (isActiveWolf(tracked)) {
          const wTarget = state.nightActions.werewolfTargets[tracked.jid];
          if (wTarget && wTarget !== 'SKIP') visitedJids.push(wTarget);
          if (tracked.role === 'alpha_wolf' && state.nightActions.alphaSecondTargetJid) {
            pushUnique(visitedJids, state.nightActions.alphaSecondTargetJid);
          }
        } else if (tracked.role === 'seer') {
          const t = state.nightActions.seerTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'apprentice_seer') {
          const t = state.nightActions.apprenticeSeerTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'guardian') {
          const t = state.nightActions.guardianTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'sheriff') {
          const t = state.nightActions.sheriffTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'serial_killer') {
          const t = state.nightActions.skTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'lone_wolf') {
          const t = state.nightActions.loneWolfTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'jailer') {
          const t = state.nightActions.jailerTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'trapper') {
          const t = state.nightActions.trapperTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        } else if (tracked.role === 'gambler') {
          const t = state.nightActions.gamblerTargetJid;
          if (t && t !== 'SKIP') visitedJids.push(t);
        }
      }

      if (visitedJids.length > 0 && isHostileKillerRole(tracked)) {
        incrementRecord(state.telemetry.trackerKillerCatchesByJid, tracker.jid, 1);
      }

      const visitedPlayers = visitedJids
        .map((jid) => state.players.find((p) => p.jid === jid))
        .filter((p): p is WerewolfPlayer => Boolean(p));

      const trackText =
        visitedPlayers.length === 0
          ? `🔍 *Hasil Pelacakan Malam ke-${state.day}:*\n*#${tracked.seat} ${tracked.name}* tidak keluar rumah semalam.`
          : visitedPlayers.length === 1
            ? `🔍 *Hasil Pelacakan Malam ke-${state.day}:*\n*#${tracked.seat} ${tracked.name}* terlihat mengunjungi *#${visitedPlayers[0].seat} ${visitedPlayers[0].name}* semalam.`
            : `🔍 *Hasil Pelacakan Malam ke-${state.day}:*\n*#${tracked.seat} ${tracked.name}* terlihat mengunjungi *#${visitedPlayers[0].seat} ${visitedPlayers[0].name}* dan *#${visitedPlayers[1].seat} ${visitedPlayers[1].name}* semalam!`;

      dms.push({ recipientJid: tracker.jid, text: trackText });
    }
  }

  // -------------------------------------------------------------------------
  // STEP 3: SIMULTANEOUS KILLS (WOLF PACK + ALPHA 2ND + SHERIFF + SK)
  // -------------------------------------------------------------------------
  const alphaWolf = state.players.find((p) => !p.isEliminated && p.role === 'alpha_wolf');
  const rawAlphaSecondTargetJid =
    alphaWolf && state.nightActions.alphaSecondTargetJid
      ? state.nightActions.alphaSecondTargetJid
      : undefined;
  let alphaSecondTargetJid =
    rawAlphaSecondTargetJid &&
    state.players.some((p) => p.jid === rawAlphaSecondTargetJid && !p.isEliminated)
      ? rawAlphaSecondTargetJid
      : undefined;
  // W-H1: Alpha yang dipenjara tidak bisa mengeksekusi Bloodlust — aksinya
  // dibatalkan seperti aktor malam lain yang dipenjara (bandingkan Sheriff
  // yang mensyaratkan `sheriff.jid !== jailedJid`). Tanpa ini, kedua target
  // Bloodlust tetap mati dan cooldown ikut termakan.
  if (alphaWolf && alphaWolf.jid === jailedJid) {
    alphaSecondTargetJid = undefined;
  }

  const wolfTargetCounts = new Map<string, number>();
  for (const [wolfJid, target] of Object.entries(state.nightActions.werewolfTargets)) {
    const wolf = state.players.find((p) => p.jid === wolfJid && !p.isEliminated && isActiveWolf(p));
    if (!wolf || wolf.jid === jailedJid || target === 'SKIP') continue;
    if (!state.players.some((p) => p.jid === target && !p.isEliminated)) continue;
    if (alphaSecondTargetJid && target === alphaSecondTargetJid) continue;
    wolfTargetCounts.set(target, (wolfTargetCounts.get(target) ?? 0) + 1);
  }

  let wolfPrimaryTargetJid: string | undefined;
  let maxWolfVotes = 0;
  const tiedWolfTargets: string[] = [];
  for (const [jid, count] of wolfTargetCounts.entries()) {
    if (count > maxWolfVotes) {
      maxWolfVotes = count;
      tiedWolfTargets.length = 0;
      tiedWolfTargets.push(jid);
    } else if (count === maxWolfVotes) {
      tiedWolfTargets.push(jid);
    }
  }
  if (tiedWolfTargets.length === 1) {
    wolfPrimaryTargetJid = tiedWolfTargets[0];
  } else if (tiedWolfTargets.length > 1) {
    const shuffled = shuffleWithSeed(tiedWolfTargets, state.seed);
    state.seed = shuffled.nextSeed;
    wolfPrimaryTargetJid = shuffled.items[0];
  }

  // Fallback to Alpha's primary target if pack tally excluded alphaSecondTargetJid and became empty
  if (alphaWolf && alphaSecondTargetJid && !wolfPrimaryTargetJid) {
    const alphaPrimary = state.nightActions.werewolfTargets[alphaWolf.jid];
    if (
      alphaPrimary &&
      alphaPrimary !== 'SKIP' &&
      alphaPrimary !== alphaSecondTargetJid &&
      state.players.some((p) => p.jid === alphaPrimary && !p.isEliminated)
    ) {
      wolfPrimaryTargetJid = alphaPrimary;
    }
  }

  // Only consume Bloodlust cooldown when 2 distinct alive targets are actually attacked
  const bloodlustExecuting = Boolean(
    alphaWolf &&
      alphaSecondTargetJid &&
      wolfPrimaryTargetJid &&
      wolfPrimaryTargetJid !== alphaSecondTargetJid,
  );
  if (bloodlustExecuting) {
    state.alphaBloodlustLastUsedDay = state.day;
  } else if (alphaSecondTargetJid && !wolfPrimaryTargetJid) {
    // Primary target died pre-resolution; convert remaining target to single kill without spending cooldown
    wolfPrimaryTargetJid = alphaSecondTargetJid;
    alphaSecondTargetJid = undefined;
  } else {
    alphaSecondTargetJid = undefined;
  }

  const sheriff = state.players.find((p) => !p.isEliminated && p.role === 'sheriff');
  const rawSheriffTargetJid =
    sheriff &&
    sheriff.jid !== jailedJid &&
    state.day >= 2 &&
    (sheriff.bulletsLeft ?? 0) > 0 &&
    state.nightActions.sheriffTargetJid &&
    state.nightActions.sheriffTargetJid !== 'SKIP'
      ? state.nightActions.sheriffTargetJid
      : undefined;
  const sheriffShotTargetJid =
    rawSheriffTargetJid &&
    state.players.some((p) => p.jid === rawSheriffTargetJid && !p.isEliminated)
      ? rawSheriffTargetJid
      : undefined;
  if (sheriff && sheriffShotTargetJid) {
    sheriff.bulletsLeft = Math.max(0, (sheriff.bulletsLeft ?? 0) - 1);
    incrementRecord(state.telemetry.sheriffShotsFiredByJid, sheriff.jid, 1);
  }

  const sk = state.players.find((p) => !p.isEliminated && p.role === 'serial_killer');
  const skTargetJid =
    sk &&
    sk.jid !== jailedJid &&
    state.nightActions.skTargetJid &&
    state.nightActions.skTargetJid !== 'SKIP'
      ? state.nightActions.skTargetJid
      : undefined;

  const loneWolf = state.players.find((p) => !p.isEliminated && p.role === 'lone_wolf');
  const loneWolfTargetJid =
    loneWolf &&
    loneWolf.jid !== jailedJid &&
    state.nightActions.loneWolfTargetJid &&
    state.nightActions.loneWolfTargetJid !== 'SKIP'
      ? state.nightActions.loneWolfTargetJid
      : undefined;

  const trapper = state.players.find((p) => !p.isEliminated && p.role === 'trapper');
  const trappedJid =
    trapper &&
    trapper.jid !== jailedJid &&
    state.nightActions.trapperTargetJid &&
    state.nightActions.trapperTargetJid !== 'SKIP'
      ? state.nightActions.trapperTargetJid
      : undefined;

  /**
   * Refleks Trapper/Bait membunuh penyerang (§23): kill kawanan → 1 serigala
   * hidup acak; SK/Lone Wolf → penyerang itu sendiri. Tembakan Sheriff
   * TIDAK memicu refleks (ditangani pemanggil: cause 'sheriff' dilewati).
   */
  const killAttackerForReflex = (
    cause: WerewolfEliminationCause,
    reflexCause: 'trapper' | 'bait',
  ): void => {
    if (cause === 'werewolf' || cause === 'alpha_wolf') {
      const livingWolves = state.players.filter(
        (p) => !p.isEliminated && isActiveWolf(p) && p.jid !== jailedJid && !killedRecords.has(p.jid),
      );
      if (livingWolves.length === 0) return;
      const shuffled = shuffleWithSeed(livingWolves, state.seed);
      state.seed = shuffled.nextSeed;
      const victim = shuffled.items[0];
      killedRecords.set(victim.jid, { player: victim, causes: [reflexCause] });
    } else if (cause === 'serial_killer') {
      if (sk && !killedRecords.has(sk.jid)) {
        killedRecords.set(sk.jid, { player: sk, causes: [reflexCause] });
      }
    } else if (cause === 'lone_wolf') {
      if (loneWolf && !killedRecords.has(loneWolf.jid)) {
        killedRecords.set(loneWolf.jid, { player: loneWolf, causes: [reflexCause] });
      }
    }
  };

  const applyLethalAttack = (targetJid: string | undefined, cause: WerewolfEliminationCause): boolean => {
    if (!targetJid) return false;
    const target = state.players.find((p) => p.jid === targetJid && !p.isEliminated);
    if (!target) return false;

    // Penjara memblokir SEMUA kill malam (dan menekan refleks: serangan
    // tidak pernah mencapai target yang terkunci di sel).
    if (jailedJid && target.jid === jailedJid) {
      return false;
    }

    // Refleks Trapper/Bait menyala pada PERCOBAAN serangan (bukan tembakan
    // Sheriff). Perangkap didahulukan: satu serangan hanya memicu 1 refleks.
    if (cause !== 'sheriff') {
      if (trappedJid && target.jid === trappedJid) {
        killAttackerForReflex(cause, 'trapper');
        return false;
      }
      if (target.role === 'bait' && !target.baitTriggered) {
        target.baitTriggered = true;
        killAttackerForReflex(cause, 'bait');
        return false;
      }
    }

    if (guardedJid && target.jid === guardedJid) {
      savedByGuardian = true;
      return false;
    }

    const existing = killedRecords.get(target.jid);
    if (existing) {
      existing.causes.push(cause);
    } else {
      killedRecords.set(target.jid, { player: target, causes: [cause] });
    }
    return true;
  };

  const wolfPrimaryKilled = applyLethalAttack(wolfPrimaryTargetJid, 'werewolf');
  const alphaSecondKilled = applyLethalAttack(alphaSecondTargetJid, 'alpha_wolf');
  const sheriffTargetKilled = applyLethalAttack(sheriffShotTargetJid, 'sheriff');
  const skKilled = applyLethalAttack(skTargetJid, 'serial_killer');
  applyLethalAttack(loneWolfTargetJid, 'lone_wolf');

  if (savedByGuardian && guardian && guardedJid) {
    incrementRecord(state.telemetry.guardianSavesByJid, guardian.jid, 1);
    pushUnique(state.telemetry.closeCallJids, guardedJid);
    state.chronology.push(`Malam ${state.day}: Penjaga berhasil menyelamatkan seorang warga dari serangan!`);
  }

  if (
    alphaWolf &&
    alphaSecondTargetJid &&
    wolfPrimaryTargetJid &&
    alphaSecondTargetJid !== wolfPrimaryTargetJid &&
    wolfPrimaryKilled &&
    alphaSecondKilled
  ) {
    pushUnique(state.telemetry.alphaDoubleKillSuccessJids, alphaWolf.jid);
  }

  if (sk && skKilled) {
    incrementRecord(state.telemetry.skKillsByJid, sk.jid, 1);
  }

  // -------------------------------------------------------------------------
  // STEP 4: SHERIFF MISFIRE PENALTY & HIT TELEMETRY
  // -------------------------------------------------------------------------
  let sheriffMisfired = false;
  if (sheriff && sheriffShotTargetJid && sheriffTargetKilled) {
    const shotTarget = state.players.find((p) => p.jid === sheriffShotTargetJid);
    if (shotTarget) {
      const targetEffectiveFaction = getWerewolfPlayerEffectiveFaction(shotTarget);
      if (targetEffectiveFaction === 'villagers') {
        sheriffMisfired = true;
        pushUnique(state.telemetry.sheriffMisfiredJids, sheriff.jid);
        const existingSheriff = killedRecords.get(sheriff.jid);
        if (existingSheriff) {
          existingSheriff.causes.push('sheriff_misfire');
        } else {
          killedRecords.set(sheriff.jid, { player: sheriff, causes: ['sheriff_misfire'] });
        }
      } else if (isHostileKillerRole(shotTarget)) {
        incrementRecord(state.telemetry.sheriffHitsByJid, sheriff.jid, 1);
      }
    }
  }

  const nightDeaths: WerewolfPlayer[] = [];
  for (const { player, causes } of killedRecords.values()) {
    player.isEliminated = true;
    player.eliminatedOnDay = state.day;
    player.eliminatedBy = causes[0];
    nightDeaths.push(player);
  }

  // -------------------------------------------------------------------------
  // STEP 5b: KNIGHT REFLEX — setelah semua kill malam diterapkan. Ksatria
  // yang dibunuh di malam hari (kawanan/SK/Lone Wolf — BUKAN tembakan
  // Sheriff/gantung/AFK/moderasi) menyeret 1 penyerangnya ikut mati.
  // Penyerang yang sudah mati oleh sebab lain malam itu tidak diganti
  // (kawanan: pilih dari serigala yang MASIH hidup; bila tidak ada, nihil).
  // -------------------------------------------------------------------------
  const nightKillCauses: ReadonlySet<WerewolfEliminationCause> = new Set([
    'werewolf',
    'alpha_wolf',
    'serial_killer',
    'lone_wolf',
  ]);
  for (const dead of [...nightDeaths]) {
    if (dead.role !== 'knight') continue;
    if (!nightKillCauses.has(dead.eliminatedBy ?? 'vote')) continue;
    const cause = dead.eliminatedBy as WerewolfEliminationCause;
    if (cause === 'werewolf' || cause === 'alpha_wolf') {
      const livingWolves = state.players.filter(
        (p) => !p.isEliminated && isActiveWolf(p),
      );
      if (livingWolves.length === 0) continue;
      const shuffled = shuffleWithSeed(livingWolves, state.seed);
      state.seed = shuffled.nextSeed;
      const victim = shuffled.items[0];
      victim.isEliminated = true;
      victim.eliminatedOnDay = state.day;
      victim.eliminatedBy = 'knight';
      nightDeaths.push(victim);
    } else if (cause === 'serial_killer') {
      if (sk && !sk.isEliminated) {
        sk.isEliminated = true;
        sk.eliminatedOnDay = state.day;
        sk.eliminatedBy = 'knight';
        nightDeaths.push(sk);
      }
    } else if (cause === 'lone_wolf') {
      if (loneWolf && !loneWolf.isEliminated) {
        loneWolf.isEliminated = true;
        loneWolf.eliminatedOnDay = state.day;
        loneWolf.eliminatedBy = 'knight';
        nightDeaths.push(loneWolf);
      }
    }
  }
  nightDeaths.sort((a, b) => a.seat - b.seat);

  if (state.day === 1 && !state.telemetry.firstNightVictimJid && nightDeaths.length > 0) {
    state.telemetry.firstNightVictimJid = nightDeaths[0].jid;
  }

  for (const dead of nightDeaths) {
    state.chronology.push(
      `Malam ${state.day}: #${dead.seat} ${dead.name} (${formatRevealedDeathRole(dead)}) gugur — ${dead.eliminatedBy ? WEREWOLF_ELIMINATION_CAUSE_LABELS[dead.eliminatedBy] : 'sebab tidak diketahui'}.`,
    );
  }

  // -------------------------------------------------------------------------
  // STEP 5: CHECK EXECUTIONER TARGET NIGHT-DEATH -> TRANSFORM TO JESTER
  // -------------------------------------------------------------------------
  const deadNightJidSet = new Set(nightDeaths.map((p) => p.jid));
  checkAndTransformExecutioners(state, deadNightJidSet, dms);

  state.nightActions = emptyNightActions();

  const dawnLines: string[] = [`🌅 *FAJAR HARI KE-${state.day}*`];
  if (nightDeaths.length === 0) {
    dawnLines.push(
      savedByGuardian
        ? 'Desa terbangun dengan tenang. Tidak ada korban semalam — perisai misterius menahan serangan mematikan!'
        : 'Desa terbangun dengan tenang. Tidak ada korban semalam.',
    );
  } else {
    dawnLines.push(
      nightDeaths.length === 1
        ? 'Matahari terbit di desa, namun satu warga tak pernah bangun lagi...'
        : `Matahari terbit di desa dengan duka mendalam — *${nightDeaths.length} warga* ditemukan gugur semalam!`,
    );
    dawnLines.push('');
    for (const dead of nightDeaths) {
      const causeNote =
        dead.eliminatedBy === 'sheriff_misfire' ? ' *(Sherif salah tembak!)*' : '';
      dawnLines.push(
        `🩸 #${dead.seat} ${formatPlayerTag(dead.jid)} (${dead.name}) — *${formatRevealedDeathRole(dead)}*${causeNote}`,
      );
    }
    if (sheriffMisfired) {
      dawnLines.push('⚠️ *Tembakan Sherif mengenai sesama warga — keduanya gugur!*');
    }
  }
  const dawnLead = dawnLines.join('\n');

  // -------------------------------------------------------------------------
  // STEP 7: WIN CHECK A (epilogue_win OR day_investigation)
  // W-M1: ditunda bila ada Hunter yang gugur malam ini — Hunter menembak
  // dulu (STEP 8), seperti sidang (Hunter diantrekan sebelum Win Check B).
  // finishHunterShotPhase mengulang Win Check A untuk konteks malam.
  // -------------------------------------------------------------------------
  const hunterShotCauses: ReadonlySet<WerewolfEliminationCause> = new Set([
    'werewolf',
    'alpha_wolf',
    'serial_killer',
    'lone_wolf',
    'hunter',
    'mad_wolf',
  ]);
  const hunterDeaths = nightDeaths.filter(
    (p) => p.role === 'hunter' && hunterShotCauses.has(p.eliminatedBy ?? 'vote'),
  );
  const winOutcome = hunterDeaths.length === 0 ? evaluateStandardWinCondition(state) : undefined;
  if (winOutcome) {
    return enterEpilogueWin(state, winOutcome, dawnLead, dms, now);
  }

  // -------------------------------------------------------------------------
  // STEP 8: HUNTER SHOT — Pemburu yang gugur dalam game (kill kawanan/SK/
  // Lone Wolf, rantai Hunter/Mad Wolf) menembak 1 pemain lewat DM sebelum
  // fase lanjut. AFK/moderasi/tembakan Sheriff TIDAK memicu tembakan.
  // hunterDeaths sudah dihitung di STEP 7 (W-M1): Win Check A final baru
  // berjalan setelah tembakan, di finishHunterShotPhase.
  // -------------------------------------------------------------------------
  if (hunterDeaths.length > 0) {
    state.pendingHunterJids = hunterDeaths.map((p) => p.jid);
    state.hunterShotContext = 'night';
    state.hunterShotLead = dawnLead;
    state.hunterShotDeaths = [];
    state.status = 'hunter_shot';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.hunter_shot;
    state.phaseStartedAt = now;
    const firstHunter = hunterDeaths[0];
    return {
      success: true,
      state,
      bannerAsset: WEREWOLF_BANNERS.kill,
      skipBoardRender: true,
      directMessages: [...dms, buildHunterShotDm(state, firstHunter)],
      mentions: nightDeaths.map((d) => d.jid),
      broadcastMessage: `${dawnLead}\n\n🏹 *TEMBAKAN TERAKHIR PEMBURU!* #${firstHunter.seat} ${firstHunter.name} gugur — ia mendapat satu tembakan terakhir lewat DM sebelum fajar lanjut...`,
    };
  }

  state.dayVotes = {};
  state.readyToVoteJids = [];
  state.phaseStartedAt = now;

  if (state.useDawnTransition) {
    state.status = 'dawn_transition';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.dawn_transition;
    state.lastSummary = dawnLead;
    return {
      success: true,
      state,
      bannerAsset: nightDeaths.length > 0 ? WEREWOLF_BANNERS.kill : WEREWOLF_BANNERS.dawn,
      skipBoardRender: true,
      directMessages: dms.length > 0 ? dms : undefined,
      mentions: nightDeaths.length > 0 ? nightDeaths.map((d) => d.jid) : undefined,
      broadcastMessage: dawnLead,
    };
  }

  return enterDayInvestigationPhase(state, dawnLead, dms, nightDeaths, now);
}

function enterDayInvestigationPhase(
  state: WerewolfState,
  leadText: string,
  dms: WerewolfDirectMessage[] = [],
  nightDeaths: readonly WerewolfPlayer[] = [],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  state.status = 'day_investigation';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.day_investigation;
  state.phaseStartedAt = now;
  state.dayVotes = {};
  state.readyToVoteJids = [];

  // Fisherman diingatkan via DM di awal diskusi Hari 1/3/5 (§23).
  const fisherman = state.players.find((p) => !p.isEliminated && p.role === 'fisherman');
  if (
    fisherman &&
    (state.day === 1 || state.day === 3 || state.day === 5) &&
    !(fisherman.fishermanAskedDays ?? []).includes(state.day)
  ) {
    dms.push({
      recipientJid: fisherman.jid,
      text: [
        `🎣 *GILIRAN BERTANYA — DISKUSI HARI KE-${state.day}!*`,
        'Kamu punya 1 pertanyaan ya/tidak hari ini (kuota total 3, 1× di Hari 1/3/5).',
        'Balas `tanya <pemain> <peran/faksi>` lewat DM — contoh: `tanya 3 serigala` (faksi), `tanya Budi penjaga` (peran persis). Nama Inggris lama juga diterima.',
        'Kuota hari ini yang tidak dipakai hangus!',
      ].join('\n'),
    });
  }

  const alive = getAliveWerewolfPlayers(state);
  const deadLine = formatDeadRoster(state.players);
  const discussionSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.day_investigation / 1000);

  const broadcastMessage = [
    leadText,
    '',
    `*Warga Hidup (${alive.length}/${state.players.length}):*`,
    formatAliveRoster(state.players),
    deadLine ? `\n☠️ *Gugur:* ${deadLine}` : '',
    '',
    `🗣️ *INVESTIGASI SIANG (${discussionSec} detik)*`,
    '• Ketik `siap vote` jika siap menuju sidang rahasia (>50% hidup akan mempercepat voting).',
    '• Wali Kota dapat menggunakan `reveal` untuk mengungkap diri (suara 2x).',
  ]
    .filter(Boolean)
    .join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: nightDeaths.length > 0 ? WEREWOLF_BANNERS.kill : WEREWOLF_BANNERS.dawn,
    skipBoardRender: true,
    directMessages: dms.length > 0 ? dms : undefined,
    mentions: nightDeaths.length > 0 ? nightDeaths.map((d) => d.jid) : undefined,
    broadcastMessage,
  };
}

function openDayVotePhase(state: WerewolfState, now = Date.now()): GameActionResult<WerewolfState> {
  state.status = 'day_vote_dm';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.day_vote_dm;
  state.phaseStartedAt = now;
  state.dayVotes = {};
  state.readyToVoteJids = [];

  const alive = getAliveWerewolfPlayers(state);
  const voteSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.day_vote_dm / 1000);
  const dms = buildSecretBallotDms(state);

  const broadcastMessage = [
    `⚖️ *SIDANG VOTING RAHASIA — HARI KE-${state.day}*`,
    `Surat suara telah dikirim via *DM* ke seluruh *${alive.length} warga hidup* (*${voteSec} detik*).`,
    '🔒 Pilihanmu bersifat *ANONIM & TERKUNCI* setelah dikirim lewat DM!',
    '',
    `*Daftar Kandidat (${alive.length} hidup):*`,
    formatAliveRoster(state.players),
  ].join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: WEREWOLF_BANNERS.vote,
    skipBoardRender: true,
    directMessages: dms,
    broadcastMessage,
  };
}

function resolveDayVotePhase(
  state: WerewolfState,
  extraDms: WerewolfDirectMessage[] = [],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  const dms: WerewolfDirectMessage[] = [...extraDms];
  const aliveBeforeVote = getAliveWerewolfPlayers(state);

  // 1. Tally weighted votes (STRICTLY ANONYMOUS)
  const counts = new Map<string, number>();
  let skipCount = 0;

  for (const [voterJid, choice] of Object.entries(state.dayVotes)) {
    const voter = state.players.find((p) => p.jid === voterJid && !p.isEliminated);
    if (!voter) continue;

    // W-L14: buang suara untuk target yang sudah gugur (mis. dieliminasi
    // moderasi di tengah voting) — suara itu tidak boleh menentukan
    // topCount/skipCount maupun tampil di tally. Entri dayVotes-nya tetap
    // ada, jadi voter tidak dihitung AFK.
    if (choice !== 'SKIP') {
      const target = state.players.find((p) => p.jid === choice);
      if (!target || target.isEliminated) continue;
    }

    const weight = voter.role === 'mayor' && voter.isRevealedMayor ? (voter.voteWeight ?? 2) : 1;
    incrementRecord(state.telemetry.totalVotesCastByJid, voter.jid, 1);

    if (choice === 'SKIP') {
      skipCount += weight;
    } else {
      counts.set(choice, (counts.get(choice) ?? 0) + weight);
      incrementRecord(state.telemetry.totalVotesReceivedByJid, choice, weight);

      const target = state.players.find((p) => p.jid === choice);
      if (
        target &&
        getWerewolfPlayerEffectiveFaction(voter) === 'villagers' &&
        isHostileKillerRole(target)
      ) {
        incrementRecord(state.telemetry.correctEnemyVotesByJid, voter.jid, 1);
      }
    }
  }

  state.telemetry.votingRoundsCompleted += 1;

  const sortedEntries = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    const seatA = state.players.find((p) => p.jid === a[0])?.seat ?? 99;
    const seatB = state.players.find((p) => p.jid === b[0])?.seat ?? 99;
    return seatA - seatB;
  });

  const topCount = sortedEntries.length > 0 ? sortedEntries[0][1] : 0;
  const topCandidates = sortedEntries.filter(([, c]) => c === topCount).map(([jid]) => jid);
  const isTie = topCandidates.length > 1;
  const topTargetJid = topCandidates.length === 1 ? topCandidates[0] : undefined;
  const runnerUpCount = sortedEntries.length > 1 ? sortedEntries[1][1] : 0;

  let executedPlayer: WerewolfPlayer | undefined;
  // Judge override (§23): yang ditunjuk Hakim digantung terlepas dari tally,
  // bahkan 0 suara. Hakim tetap voting seperti biasa.
  const judgeTarget = state.judgeTargetJid
    ? state.players.find((p) => p.jid === state.judgeTargetJid && !p.isEliminated)
    : undefined;
  if (judgeTarget) {
    judgeTarget.isEliminated = true;
    judgeTarget.eliminatedOnDay = state.day;
    judgeTarget.eliminatedBy = 'vote';
    executedPlayer = judgeTarget;
    state.chronology.push(
      `Hari ${state.day}: Hakim menunjuk #${judgeTarget.seat} ${judgeTarget.name} (${formatRevealedDeathRole(judgeTarget)}) untuk digantung — putusan berlaku terlepas dari hasil voting.`,
    );
  } else if (topTargetJid && !isTie && topCount > skipCount && topCount >= 2) {
    const p = state.players.find((pl) => pl.jid === topTargetJid && !pl.isEliminated);
    if (p) {
      p.isEliminated = true;
      p.eliminatedOnDay = state.day;
      p.eliminatedBy = 'vote';
      executedPlayer = p;
    }
  }

  // Telemetry: Close Call
  if (executedPlayer) {
    for (const [jid, cnt] of sortedEntries) {
      if (jid !== executedPlayer.jid && cnt >= topCount - 1 && cnt >= 1) {
        pushUnique(state.telemetry.closeCallJids, jid);
      }
    }
  } else if (topCount >= 2) {
    for (const jid of topCandidates) {
      pushUnique(state.telemetry.closeCallJids, jid);
    }
  }

  // Telemetry: Mayor Decisive Vote
  if (executedPlayer) {
    for (const [voterJid, choice] of Object.entries(state.dayVotes)) {
      if (choice !== executedPlayer.jid) continue;
      const voter = state.players.find((p) => p.jid === voterJid);
      if (voter && voter.role === 'mayor' && voter.isRevealedMayor) {
        const withoutBonus = topCount - 1;
        if (withoutBonus < 2 || withoutBonus <= skipCount || withoutBonus <= runnerUpCount) {
          pushUnique(state.telemetry.mayorDecisiveVoteJids, voter.jid);
        }
      }
    }
  }

  // Telemetry: Seer Lynched Hit
  if (executedPlayer) {
    for (const [seerJid, discovered] of Object.entries(state.seerDiscoveredEnemyJids)) {
      if (discovered.includes(executedPlayer.jid)) {
        pushUnique(state.telemetry.seerLynchedHitJids, seerJid);
      }
    }
  }

  // 2. AFK Tracking (2 consecutive AFK timeouts = idle-kill)
  const afkEliminated: WerewolfPlayer[] = [];
  for (const player of aliveBeforeVote) {
    if (state.dayVotes[player.jid] !== undefined) {
      player.consecutiveAfkRounds = 0;
    } else {
      player.consecutiveAfkRounds = (player.consecutiveAfkRounds ?? 0) + 1;
      if (!player.isEliminated && player.consecutiveAfkRounds >= 2) {
        player.isEliminated = true;
        player.eliminatedOnDay = state.day;
        player.eliminatedBy = 'afk';
        afkEliminated.push(player);
        state.chronology.push(
          `Hari ${state.day}: #${player.seat} ${player.name} (${formatRevealedDeathRole(player)}) gugur karena tidak aktif (tidak memilih) 2 ronde berturut-turut.`,
        );
      }
    }
  }

  if (afkEliminated.length > 0) {
    checkAndTransformExecutioners(
      state,
      new Set(afkEliminated.map((p) => p.jid)),
      dms,
    );
  }

  // 2b. Mad Wolf revenge (§23): SETELAH gantungan ditetapkan, SEBELUM Win
  // Check B. Korban = 1 acak dari pemain yang MEMILIHNYA (penunjukan Hakim
  // dengan 0 suara = tidak ada korban). Korban masuk cek transformasi
  // Executioner; korban Jester tidak menang (bukan gantung).
  let madWolfVictim: WerewolfPlayer | undefined;
  if (executedPlayer && executedPlayer.role === 'mad_wolf') {
    const votersForMadWolf = Object.entries(state.dayVotes)
      .filter(([, choice]) => choice === executedPlayer.jid)
      .map(([voterJid]) => voterJid);
    const aliveVoters = votersForMadWolf
      .map((jid) => state.players.find((p) => p.jid === jid && !p.isEliminated))
      .filter((p): p is WerewolfPlayer => Boolean(p));
    if (aliveVoters.length > 0) {
      const shuffled = shuffleWithSeed(aliveVoters, state.seed);
      state.seed = shuffled.nextSeed;
      madWolfVictim = shuffled.items[0];
      madWolfVictim.isEliminated = true;
      madWolfVictim.eliminatedOnDay = state.day;
      madWolfVictim.eliminatedBy = 'mad_wolf';
      state.chronology.push(
        `Hari ${state.day}: #${executedPlayer.seat} ${executedPlayer.name} (🌕 Serigala Gila) yang digantung menyeret #${madWolfVictim.seat} ${madWolfVictim.name} (${formatRevealedDeathRole(madWolfVictim)}) ikut mati!`,
      );
      checkAndTransformExecutioners(state, new Set([madWolfVictim.jid]), dms);
    }
  }

  // 3. Build STRICTLY ANONYMOUS tally broadcast
  const tallyLines: string[] = [];
  for (const [jid, count] of sortedEntries) {
    const candidate = state.players.find((p) => p.jid === jid);
    if (candidate) {
      tallyLines.push(`• #${candidate.seat} ${candidate.name} — *${count} suara*`);
    }
  }
  tallyLines.push(`• ⏭️ LEWATI (tidak memilih) — *${skipCount} suara*`);

  const outcomeLines: string[] = [
    `⚖️ *HASIL SIDANG RAHASIA — HARI KE-${state.day}*`,
    '',
    '*Rekap Total Suara (Anonim):*',
    ...tallyLines,
    '',
  ];

  if (executedPlayer) {
    if (judgeTarget) {
      outcomeLines.push(
        `⚖️ *PUTUSAN HAKIM:* *#${executedPlayer.seat} ${formatPlayerTag(executedPlayer.jid)}* (${executedPlayer.name}) digantung atas putusan Hakim — terlepas dari hasil voting.`,
      );
    } else {
      outcomeLines.push(
        `🔨 Warga sepakat mengeksekusi *#${executedPlayer.seat} ${formatPlayerTag(executedPlayer.jid)}* (${executedPlayer.name}) dengan *${topCount} suara*.`,
      );
    }
    outcomeLines.push(`Peran aslinya: *${formatRevealedDeathRole(executedPlayer)}*`);
    // W-L3: bila yang dieksekusi adalah putusan Hakim, topCount adalah suara
    // kandidat teratas tally — yang bisa milik pemain lain (atau 0 bila
    // target Hakim tak dipilih siapa pun). Tulis putusan Hakim, bukan angka.
    state.chronology.push(
      judgeTarget
        ? `Hari ${state.day}: Sidang mengeksekusi #${executedPlayer.seat} ${executedPlayer.name} (${formatRevealedDeathRole(executedPlayer)}) dengan putusan Hakim.`
        : `Hari ${state.day}: Sidang mengeksekusi #${executedPlayer.seat} ${executedPlayer.name} (${formatRevealedDeathRole(executedPlayer)}) dengan ${topCount} suara.`,
    );
  } else {
    const noLynchReason = isTie
      ? 'Suara tertinggi seri.'
      : skipCount >= topCount && topCount > 0
        ? 'Suara lewati (tidak memilih) mengungguli atau menyamai kandidat teratas.'
        : 'Tidak ada kandidat yang mencapai minimal 2 suara.';
    outcomeLines.push(`🕊️ *TIDAK ADA EKSEKUSI:* ${noLynchReason} Tidak ada yang dieksekusi hari ini.`);
    state.chronology.push(`Hari ${state.day}: Sidang berakhir tanpa eksekusi.`);
  }

  if (madWolfVictim) {
    outcomeLines.push('');
    outcomeLines.push(
      `🌕 *BALAS DENDAM SERIGALA GILA:* #${madWolfVictim.seat} ${formatPlayerTag(madWolfVictim.jid)} (${madWolfVictim.name}) — *${formatRevealedDeathRole(madWolfVictim)}* ikut mati bersama ${executedPlayer?.name ?? 'Serigala Gila'}!`,
    );
  }

  if (afkEliminated.length > 0) {
    outcomeLines.push('');
    for (const afkPlayer of afkEliminated) {
      outcomeLines.push(
        `💤 *Gugur karena tidak aktif (2× tidak memilih):* #${afkPlayer.seat} ${formatPlayerTag(afkPlayer.jid)} (${afkPlayer.name}) — *${formatRevealedDeathRole(afkPlayer)}*`,
      );
    }
  }

  const voteLead = outcomeLines.join('\n');
  state.dayVotes = {};

  // 3b. Hunter shot (§23): Pemburu yang digantung, atau Pemburu yang jadi
  // korban balas dendam Mad Wolf, menembak 1 pemain lewat DM sebelum Win
  // Check B. AFK/moderasi TIDAK memicu tembakan.
  const hunterQueue: string[] = [];
  if (executedPlayer && executedPlayer.role === 'hunter') {
    hunterQueue.push(executedPlayer.jid);
  }
  if (madWolfVictim && madWolfVictim.role === 'hunter') {
    hunterQueue.push(madWolfVictim.jid);
  }
  if (hunterQueue.length > 0) {
    const firstHunter = state.players.find((p) => p.jid === hunterQueue[0]);
    state.pendingHunterJids = hunterQueue;
    state.hunterShotContext = 'vote';
    state.hunterShotLead = voteLead;
    state.hunterShotDeaths = [];
    state.hunterShotExecutedJid = executedPlayer?.jid;
    state.status = 'hunter_shot';
    state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.hunter_shot;
    state.phaseStartedAt = now;
    return {
      success: true,
      state,
      bannerAsset: WEREWOLF_BANNERS.vote,
      skipBoardRender: true,
      directMessages: [...dms, ...(firstHunter ? [buildHunterShotDm(state, firstHunter)] : [])],
      mentions: [
        ...(executedPlayer ? [executedPlayer.jid] : []),
        ...(madWolfVictim ? [madWolfVictim.jid] : []),
        ...afkEliminated.map((p) => p.jid),
      ],
      broadcastMessage: `${voteLead}\n\n🏹 *TEMBAKAN TERAKHIR PEMBURU!* #${firstHunter?.seat ?? '?'} ${firstHunter?.name ?? ''} gugur — ia mendapat satu tembakan terakhir lewat DM sebelum sidang ditutup...`,
    };
  }

  // 4. Win Check B (Jester / Executioner FIRST, then standard checks)
  const winOutcome = evaluateVoteWinCondition(state, executedPlayer);
  if (winOutcome) {
    return enterEpilogueWin(state, winOutcome, voteLead, dms, now);
  }

  state.status = 'vote_resolution';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.vote_resolution;
  state.phaseStartedAt = now;
  state.lastSummary = voteLead;

  const mentions = [
    ...(executedPlayer ? [executedPlayer.jid] : []),
    ...(madWolfVictim ? [madWolfVictim.jid] : []),
    ...afkEliminated.map((p) => p.jid),
  ];

  return {
    success: true,
    state,
    bannerAsset: WEREWOLF_BANNERS.vote,
    skipBoardRender: true,
    directMessages: dms.length > 0 ? dms : undefined,
    mentions: mentions.length > 0 ? mentions : undefined,
    broadcastMessage: voteLead,
  };
}

// ============================================================================
// MAIN PURE ENGINE CLASS
// ============================================================================

export class WerewolfEngine implements GameEngine<WerewolfState, WerewolfAction> {
  public readonly gameType = 'werewolf';
  public readonly displayName = 'Werewolf';
  public readonly category = 'party' as const;
  public readonly minPlayers = 5;
  public readonly maxPlayers = 16;
  public readonly defaultTurnTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.night;

  public createInitialState(options: {
    gameId: string;
    groupJid: string;
    host: GamePlayer;
    wagerAmount?: number;
    customConfig?: Record<string, unknown>;
  }): WerewolfState {
    const seed = resolveInitialSeed(options.customConfig, options.gameId);
    const minDiscussionMs =
      typeof options.customConfig?.minDiscussionMs === 'number' &&
      Number.isFinite(options.customConfig.minDiscussionMs) &&
      options.customConfig.minDiscussionMs >= 0
        ? options.customConfig.minDiscussionMs
        : WEREWOLF_PHASE_TIMEOUTS_MS.min_discussion;
    const useDawnTransition = options.customConfig?.useDawnTransition === true;

    const hostPlayer: WerewolfPlayer = {
      ...options.host,
      seat: 1,
      isEliminated: false,
      score: 0,
      voteWeight: 1,
      consecutiveAfkRounds: 0,
    };

    return {
      gameId: options.gameId,
      groupJid: options.groupJid,
      hostJid: hostPlayer.jid,
      wagerAmount: options.wagerAmount ?? 0,
      status: 'lobby',
      day: 0,
      seed,
      phaseTimeoutMs: WEREWOLF_PHASE_TIMEOUTS_MS.lobby,
      phaseStartedAt: Date.now(),
      minDiscussionMs,
      useDawnTransition: useDawnTransition || undefined,
      players: [hostPlayer],
      nightActions: emptyNightActions(),
      readyToVoteJids: [],
      dayVotes: {},
      seerDiscoveredEnemyJids: {},
      telemetry: createEmptyWerewolfTelemetry(0),
      chronology: [],
    };
  }

  public processAction(
    inputState: WerewolfState,
    action: WerewolfAction,
  ): GameActionResult<WerewolfState> {
    const state = cloneState(inputState);
    const now = action.payload?.now ?? Date.now();

    if (action.type === 'STATUS') {
      const alive = getAliveWerewolfPlayers(state);
      const deadLine = formatDeadRoster(state.players);
      const bannerAsset =
        state.status === 'lobby' ||
        state.status === 'prologue' ||
        state.status === 'role_distribution'
          ? WEREWOLF_BANNERS.start
          : state.status === 'night'
            ? WEREWOLF_BANNERS.night
            : state.status === 'day_vote_dm' || state.status === 'vote_resolution'
              ? WEREWOLF_BANNERS.vote
              : state.status === 'epilogue_win' ||
                  state.status === 'award_ceremony' ||
                  state.status === 'finished'
                ? state.winnerFaction === 'werewolves'
                  ? WEREWOLF_BANNERS.winWerewolves
                  : state.winnerFaction === 'neutral'
                    ? WEREWOLF_BANNERS.winNeutral
                    : WEREWOLF_BANNERS.winVillagers
                : WEREWOLF_BANNERS.dawn;

      return {
        success: true,
        state,
        bannerAsset,
        skipBoardRender: true,
        broadcastMessage: [
          `🐺 *STATUS WEREWOLF* — Fase: *${WEREWOLF_PHASE_LABELS[state.status]}*${state.day > 0 ? ` (Hari ${state.day})` : ''}`,
          '',
          `*Pemain Hidup (${alive.length}/${state.players.length}):*`,
          formatAliveRoster(state.players),
          deadLine ? `\n☠️ *Gugur:* ${deadLine}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }

    if (state.status === 'finished') {
      return {
        success: false,
        error: 'Permainan Werewolf ini sudah selesai.',
        state,
        skipBoardRender: true,
      };
    }

    if (action.type === 'JOIN') {
      if (state.status !== 'lobby') {
        return {
          success: false,
          error: 'Permainan sudah dimulai, tidak bisa bergabung lagi.',
          state,
          skipBoardRender: true,
        };
      }
      if (state.players.some((p) => p.jid === action.playerJid)) {
        return {
          success: false,
          error: 'Kamu sudah terdaftar di lobi Werewolf.',
          state,
          skipBoardRender: true,
        };
      }
      if (state.players.length >= this.maxPlayers) {
        return {
          success: false,
          error: `Lobi sudah penuh (maksimal ${this.maxPlayers} pemain).`,
          state,
          skipBoardRender: true,
        };
      }

      const seat = state.players.length + 1;
      state.players.push({
        jid: action.playerJid,
        name: action.payload?.playerName || `Pemain ${seat}`,
        seat,
        isEliminated: false,
        score: 0,
        voteWeight: 1,
        consecutiveAfkRounds: 0,
        joinedAt: now,
      });

      return {
        success: true,
        state,
        skipBoardRender: true,
        mentions: [action.playerJid],
        broadcastMessage: [
          `✅ ${formatPlayerTag(action.playerJid)} bergabung ke lobi Werewolf! (*${state.players.length}/${this.maxPlayers}*)`,
          '',
          '*Daftar Pemain:*',
          formatAliveRoster(state.players),
          '',
          state.players.length >= this.minPlayers
            ? 'Host dapat memulai kapan saja dengan perintah *ww start*!'
            : `Minimal *${this.minPlayers} pemain* untuk memulai (ketik \`join\` atau *ww join*).`,
        ].join('\n'),
      };
    }

    if (action.type === 'START') {
      if (state.status !== 'lobby') {
        return {
          success: false,
          error: 'Permainan Werewolf sudah berjalan.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.playerJid !== state.hostJid) {
        return {
          success: false,
          error: 'Hanya host yang membuka lobi yang dapat memulai permainan.',
          state,
          skipBoardRender: true,
        };
      }
      if (state.players.length < this.minPlayers) {
        return {
          success: false,
          error: `Minimal butuh *${this.minPlayers} pemain* untuk memulai (saat ini baru ${state.players.length}).`,
          state,
          skipBoardRender: true,
        };
      }

      // Fase F (§20): seed awal alokasi dicatat untuk audit/reproduksi.
      const allocationSeed = state.seed;
      const allocated = allocateWerewolfRoles(state.players.length, state.seed);
      state.seed = allocated.nextSeed;
      state.allocationSeed = allocationSeed;

      let initialWolfCount = 0;
      state.players.forEach((p, idx) => {
        const assigned = allocated.roles[idx];
        p.role = assigned;
        p.originalRole = assigned;
        p.isEliminated = false;
        p.isTransformed = false;
        p.transformedFromExecutioner = false;
        p.isRevealedMayor = false;
        p.voteWeight = 1;
        p.consecutiveAfkRounds = 0;
        p.bulletsLeft = assigned === 'sheriff' ? 2 : undefined;
        p.jailerLastUsedDay = undefined;
        p.jailerLastTargetJid = undefined;
        p.jailerLastTargetStreak = undefined;
        p.jailerMustChangeFromJid = undefined;
        p.baitTriggered = undefined;
        p.servantMasterJid = undefined;
        p.judgeUsed = undefined;
        p.fishermanAskedDays = undefined;
        // Lone Wolf TIDAK dihitung di initialWolfCount (§23): award
        // 'lone-wolf' (serigala kawanan terakhir) tidak boleh salah sasaran.
        if (assigned === 'werewolf' || assigned === 'alpha_wolf' || assigned === 'infected') {
          initialWolfCount += 1;
        }
      });

      state.telemetry = createEmptyWerewolfTelemetry(initialWolfCount);
      state.seerDiscoveredEnemyJids = {};
      state.chronology = [];
      // W-H6: seed alokasi tetap internal (state.allocationSeed untuk
      // audit/reproduksi) — kronologi ini ditampilkan ke pemain di akhir.
      state.chronology.push(
        `Alokasi peran: ${buildWerewolfRoleRosterSummary(state)}.`,
      );

      const executioner = state.players.find((p) => p.role === 'executioner');
      if (executioner) {
        const eligibleTargets = state.players.filter(
          (p) =>
            p.jid !== executioner.jid &&
            p.role !== undefined &&
            VILLAGER_ONLY_ROLES.has(p.role),
        );
        if (eligibleTargets.length > 0) {
          const shuffledTargets = shuffleWithSeed(eligibleTargets, state.seed);
          state.seed = shuffledTargets.nextSeed;
          executioner.executionerTargetJid = shuffledTargets.items[0].jid;
        }
      }

      state.status = 'prologue';
      state.day = 0;
      state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.prologue;
      state.phaseStartedAt = now;
      state.nightActions = emptyNightActions();
      state.dayVotes = {};
      state.readyToVoteJids = [];

      const broadcastMessage = [
        '🕯️ *PROLOG — DESA DALAM BAYANGAN*',
        `Sebanyak *${state.players.length} penghuni* berkumpul di balai desa saat matahari terbenam.`,
        'Di balik senyum tetangga, taring serigala dan ambisi rahasia mulai mengintai...',
        '',
        '⏳ Bersiaplah — peran rahasia akan segera dibagikan melalui DM pribadi!',
      ].join('\n');

      state.lastSummary = broadcastMessage;

      return {
        success: true,
        state,
        bannerAsset: WEREWOLF_BANNERS.start,
        skipBoardRender: true,
        mentions: state.players.map((p) => p.jid),
        broadcastMessage,
      };
    }

    if (action.type === 'ADVANCE_PROLOGUE') {
      if (state.status !== 'prologue') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      return advanceProloguePhase(state, now);
    }

    if (action.type === 'START_NIGHT') {
      if (state.status !== 'role_distribution' && state.status !== 'vote_resolution') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      return startNightPhase(state, now);
    }

    if (action.type === 'NIGHT_ACTION') {
      if (state.status !== 'night') {
        return {
          success: false,
          error: 'Aksi malam hanya bisa dilakukan saat fase malam.',
          state,
          skipBoardRender: true,
        };
      }

      const actor = state.players.find((p) => p.jid === action.playerJid);
      if (!actor || actor.isEliminated) {
        return {
          success: false,
          error: 'Kamu tidak bisa melakukan aksi malam karena sudah gugur atau bukan peserta.',
          state,
          skipBoardRender: true,
        };
      }

      const role = actor.role;
      const isSkip =
        action.payload?.skip === true ||
        action.payload?.choice?.trim().toLowerCase() === 'skip';

      if (role === 'sheriff') {
        if (state.day === 1) {
          if (isSkip) {
            return {
              success: true,
              state,
              skipBoardRender: true,
              broadcastMessage: '',
              directMessages: [
                {
                  recipientJid: actor.jid,
                  text: '✅ Pistol Sherif terkunci di Malam ke-1. Kamu melewati malam ini.',
                },
              ],
            };
          }
          return {
            success: false,
            error: 'Pistol Sherif terkunci di Malam ke-1. Kamu baru bisa menembak mulai Malam ke-2.',
            state,
            skipBoardRender: true,
          };
        }
        if ((actor.bulletsLeft ?? 0) <= 0) {
          return {
            success: false,
            error: 'Peluru Sherif sudah habis (0/2).',
            state,
            skipBoardRender: true,
          };
        }
      }

      if (actor.role === 'jailer' && actor.jailerLastUsedDay !== undefined && state.day - actor.jailerLastUsedDay < 2) {
        return {
          success: false,
          error: `Sipir masih harus menunggu (terakhir memenjarakan di Malam ${actor.jailerLastUsedDay}, bisa lagi di Malam ${actor.jailerLastUsedDay + 2}).`,
          state,
          skipBoardRender: true,
        };
      }

      if (!canPlayerActAtNight(actor, state.day, state)) {
        return {
          success: false,
          error: 'Peranmu tidak memiliki aksi malam.',
          state,
          skipBoardRender: true,
        };
      }

      let confirmText = '';

      if (isSkip) {
        if (isActiveWolf(actor)) {
          state.nightActions.werewolfTargets[actor.jid] = 'SKIP';
          if (actor.role === 'alpha_wolf') {
            state.nightActions.alphaSecondTargetJid = undefined;
          }
        } else if (role === 'seer') {
          state.nightActions.seerTargetJid = 'SKIP';
        } else if (role === 'apprentice_seer') {
          state.nightActions.apprenticeSeerTargetJid = 'SKIP';
        } else if (role === 'guardian') {
          state.nightActions.guardianTargetJid = 'SKIP';
        } else if (role === 'sheriff') {
          state.nightActions.sheriffTargetJid = 'SKIP';
        } else if (role === 'tracker') {
          state.nightActions.trackerTargetJid = 'SKIP';
        } else if (role === 'serial_killer') {
          state.nightActions.skTargetJid = 'SKIP';
        } else if (role === 'jailer') {
          state.nightActions.jailerTargetJid = 'SKIP';
        } else if (role === 'trapper') {
          state.nightActions.trapperTargetJid = 'SKIP';
        } else if (role === 'gambler') {
          state.nightActions.gamblerTargetJid = 'SKIP';
          state.nightActions.gamblerGuessedRole = undefined;
        } else if (role === 'lone_wolf') {
          state.nightActions.loneWolfTargetJid = 'SKIP';
        }
        confirmText = `✅ Aksi Malam ke-${state.day} tercatat: *SKIP*. Menunggu pemain lain...`;
      } else {
        const target = findTargetPlayer(state, action.payload);
        if (!target || target.isEliminated) {
          return {
            success: false,
            error: 'Target tidak valid atau sudah gugur. Pilih nomor pemain yang masih hidup.',
            state,
            skipBoardRender: true,
          };
        }

        if (isActiveWolf(actor)) {
          if (isActiveWolf(target)) {
            return {
              success: false,
              error: 'Kawanan Serigala tidak boleh memangsa sesama Serigala aktif.',
              state,
              skipBoardRender: true,
            };
          }

          const wantsBloodlust =
            action.payload?.bloodlust === true ||
            action.payload?.secondTargetNumber !== undefined ||
            action.payload?.secondTargetJid !== undefined;

          if (wantsBloodlust) {
            if (actor.role !== 'alpha_wolf') {
              return {
                success: false,
                error: 'Hanya Serigala Alfa yang memiliki kemampuan Amuk Darah (bunuh ganda).',
                state,
                skipBoardRender: true,
              };
            }
            if (state.day === 1) {
              return {
                success: false,
                error:
                  'Amuk Darah (bunuh ganda) Serigala Alfa terkunci di Malam ke-1. Bisa digunakan mulai Malam ke-2.',
                state,
                skipBoardRender: true,
              };
            }
            if (
              state.alphaBloodlustLastUsedDay !== undefined &&
              state.day - state.alphaBloodlustLastUsedDay < 3
            ) {
              return {
                success: false,
                error: `Amuk Darah masih harus menunggu 3 malam (bisa dipakai lagi di Malam ke-${state.alphaBloodlustLastUsedDay + 3}).`,
                state,
                skipBoardRender: true,
              };
            }

            const secondTarget = findPlayerByNumberOrJid(
              state,
              action.payload?.secondTargetNumber,
              action.payload?.secondTargetJid,
            );
            if (!secondTarget || secondTarget.isEliminated) {
              return {
                success: false,
                error: 'Target kedua Amuk Darah tidak valid atau sudah gugur.',
                state,
                skipBoardRender: true,
              };
            }
            if (secondTarget.jid === target.jid) {
              return {
                success: false,
                error: 'Amuk Darah harus memilih 2 target yang berbeda.',
                state,
                skipBoardRender: true,
              };
            }
            if (isActiveWolf(secondTarget)) {
              return {
                success: false,
                error: 'Target kedua Amuk Darah tidak boleh sesama Serigala aktif.',
                state,
                skipBoardRender: true,
              };
            }

            state.nightActions.werewolfTargets[actor.jid] = target.jid;
            state.nightActions.alphaSecondTargetJid = secondTarget.jid;
            confirmText = `👑 *Amuk Darah Aktif!* Target ganda tercatat: *#${target.seat} ${target.name}* & *#${secondTarget.seat} ${secondTarget.name}*. Menunggu fajar...`;
          } else {
            state.nightActions.werewolfTargets[actor.jid] = target.jid;
            if (actor.role === 'alpha_wolf') {
              state.nightActions.alphaSecondTargetJid = undefined;
            }
            confirmText = `🐺 Target mangsa Malam ke-${state.day} tercatat: *#${target.seat} ${target.name}*. Menunggu fajar...`;
          }
        } else if (role === 'seer') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Penerawang tidak perlu menerawang diri sendiri. Pilih pemain lain.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.seerTargetJid = target.jid;
          confirmText = `🔮 Target terawangan Malam ke-${state.day} tercatat: *#${target.seat} ${target.name}*. Hasil akan dikirim saat fajar.`;
        } else if (role === 'apprentice_seer') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Murid Penerawang tidak perlu menerawang diri sendiri. Pilih pemain lain.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.apprenticeSeerTargetJid = target.jid;
          confirmText = `🔮 Target terawangan (warisan Penerawang) Malam ke-${state.day} tercatat: *#${target.seat} ${target.name}*. Hasil akan dikirim saat fajar.`;
        } else if (role === 'guardian') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Penjaga tidak bisa melindungi diri sendiri. Pilih pemain lain.',
              state,
              skipBoardRender: true,
            };
          }
          if (state.lastProtectedJid && target.jid === state.lastProtectedJid) {
            return {
              success: false,
              error: 'Kamu tidak bisa melindungi pemain yang sama 2 malam berturut-turut.',
              state,
              skipBoardRender: true,
            };
          }
          if (target.role === 'mayor' && target.isRevealedMayor) {
            return {
              success: false,
              error: 'Wali Kota yang sudah terungkap tidak dapat lagi dilindungi Penjaga.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.guardianTargetJid = target.jid;
          confirmText = `🛡️ Kamu melindungi *#${target.seat} ${target.name}* pada Malam ke-${state.day}. Menunggu fajar...`;
        } else if (role === 'sheriff') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Sherif tidak bisa menembak diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.sheriffTargetJid = target.jid;
          confirmText = `🔫 Bidikan Sherif Malam ke-${state.day} terkunci pada *#${target.seat} ${target.name}*. Menunggu fajar...`;
        } else if (role === 'tracker') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Pelacak tidak perlu melacak diri sendiri. Pilih pemain lain.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.trackerTargetJid = target.jid;
          confirmText = `🔍 Kamu melacak pergerakan *#${target.seat} ${target.name}* pada Malam ke-${state.day}. Hasil akan dikirim saat fajar.`;
        } else if (role === 'serial_killer') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Pembunuh Berantai tidak bisa membunuh diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.skTargetJid = target.jid;
          confirmText = `🔪 Target Pembunuh Berantai Malam ke-${state.day} terkunci pada *#${target.seat} ${target.name}*. Menunggu fajar...`;
        } else if (role === 'jailer') {
          if (
            actor.jailerLastUsedDay !== undefined &&
            state.day - actor.jailerLastUsedDay < 2
          ) {
            return {
              success: false,
              error: `Sipir masih harus menunggu (terakhir memenjarakan di Malam ${actor.jailerLastUsedDay}, bisa lagi di Malam ${actor.jailerLastUsedDay + 2}).`,
              state,
              skipBoardRender: true,
            };
          }
          if (
            actor.jailerMustChangeFromJid &&
            target.jid === actor.jailerMustChangeFromJid
          ) {
            return {
              success: false,
              error:
                'Kamu sudah memenjarakan orang yang sama 2× berturut-turut — penjara orang lain dulu 1× sebelum kembali ke orang itu.',
              state,
              skipBoardRender: true,
            };
          }
          // Riwayat/cooldown dicatat saat resolusi malam (Step 0a) agar
          // pengiriman ulang aksi di malam yang sama tidak menggandakan hitungan.
          state.nightActions.jailerTargetJid = target.jid;
          confirmText = `🔒 Kamu memenjarakan *#${target.seat} ${target.name}* pada Malam ke-${state.day}. Ia tidak bisa beraksi dan tidak bisa dibunuh malam ini. Menunggu fajar...`;
        } else if (role === 'trapper') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Penjebak tidak bisa memasang perangkap pada dirinya sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.trapperTargetJid = target.jid;
          confirmText = `🪤 Perangkap Malam ke-${state.day} terpasang pada *#${target.seat} ${target.name}*. Bila ada yang menyerangnya malam ini, penyerangnya yang mati! Menunggu fajar...`;
        } else if (role === 'gambler') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Penjudi tidak boleh menebak diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          const guessedRole = normalizeWerewolfRoleAlias(action.payload?.guessedRole ?? '');
          if (!guessedRole) {
            return {
              success: false,
              error:
                'Format tebakan: `<angka> <peran>` — contoh: `3 penerawang` (nama Inggris lama juga diterima). Peran yang ditebak tidak dikenal.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.gamblerTargetJid = target.jid;
          state.nightActions.gamblerGuessedRole = guessedRole;
          confirmText = `🎲 Tebakan Malam ke-${state.day} tercatat: *#${target.seat} ${target.name}* adalah *${WEREWOLF_ROLE_LABELS[guessedRole]}*. Benar = kamu MENANG LANGSUNG, salah = kamu mati! Menunggu fajar...`;
        } else if (role === 'lone_wolf') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Serigala Tunggal tidak bisa membunuh diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.loneWolfTargetJid = target.jid;
          confirmText = `🌑 Target buruan solomu Malam ke-${state.day} terkunci pada *#${target.seat} ${target.name}*. Menunggu fajar...`;
        }
      }

      pushUnique(state.nightActions.actedJids, actor.jid);
      const confirmDm: WerewolfDirectMessage = { recipientJid: actor.jid, text: confirmText };

      const pending = getPendingNightActors(state);
      if (pending.length === 0) {
        return resolveNightPhase(state, [confirmDm], now);
      }

      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [confirmDm],
        broadcastMessage: '',
      };
    }

    if (action.type === 'RESOLVE_NIGHT') {
      if (state.status !== 'night') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      return resolveNightPhase(state, [], now);
    }

    if (action.type === 'HUNTER_SHOT' || action.type === 'RESOLVE_HUNTER_SHOT') {
      if (state.status !== 'hunter_shot') {
        return {
          success: false,
          error: 'Saat ini bukan giliran tembakan Pemburu.',
          state,
          skipBoardRender: true,
        };
      }
      const queue = state.pendingHunterJids ?? [];
      const currentJid = queue[0];
      const hunter = state.players.find((p) => p.jid === currentJid);
      if (!hunter || !hunter.isEliminated || hunter.role !== 'hunter') {
        return {
          success: false,
          error: 'Tidak ada Pemburu yang menunggu giliran tembak.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.type === 'HUNTER_SHOT' && action.playerJid !== hunter.jid) {
        return {
          success: false,
          error: 'Bukan giliran tembakanmu.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.type === 'HUNTER_SHOT' && action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Tembakan Pemburu bersifat rahasia! Kirim pilihanmu lewat DM ke bot.',
          state,
          skipBoardRender: true,
        };
      }

      let shotTargetJid: string | undefined;
      if (action.type === 'HUNTER_SHOT') {
        const isSkip =
          action.payload?.skip === true ||
          action.payload?.choice?.trim().toLowerCase() === 'skip';
        if (!isSkip) {
          const target = findTargetPlayer(state, action.payload);
          if (!target || target.isEliminated) {
            return {
              success: false,
              error: 'Target tembakan tidak valid atau sudah gugur. Pilih nomor pemain yang masih hidup atau `skip`.',
              state,
              skipBoardRender: true,
            };
          }
          shotTargetJid = target.jid;
        }
      }
      // Timeout (RESOLVE_HUNTER_SHOT) = tidak ada tembakan.
      return resolveHunterShotPhase(state, shotTargetJid, [], now);
    }

    if (action.type === 'JUDGE_DESIGNATE') {
      if (state.status !== 'day_vote_dm') {
        return {
          success: false,
          error: 'Hakim hanya bisa menunjuk saat fase voting siang.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Penunjukan Hakim bersifat rahasia! Kirim lewat DM ke bot, bukan di grup.',
          state,
          skipBoardRender: true,
        };
      }
      const judge = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!judge || judge.role !== 'judge') {
        return {
          success: false,
          error: 'Hanya Hakim yang masih hidup yang dapat menunjuk.',
          state,
          skipBoardRender: true,
        };
      }
      if (judge.judgeUsed) {
        return {
          success: false,
          error: 'Hakim sudah memakai hak penunjukannya (sekali sepanjang game).',
          state,
          skipBoardRender: true,
        };
      }
      const target = findTargetPlayer(state, action.payload);
      if (!target || target.isEliminated) {
        return {
          success: false,
          error: 'Target tidak valid atau sudah gugur. Pilih nomor pemain yang masih hidup.',
          state,
          skipBoardRender: true,
        };
      }
      if (target.jid === judge.jid) {
        return {
          success: false,
          error: 'Hakim tidak bisa menunjuk diri sendiri.',
          state,
          skipBoardRender: true,
        };
      }
      state.judgeTargetJid = target.jid;
      judge.judgeUsed = true;
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [
          {
            recipientJid: judge.jid,
            text: `⚖️ *PUTUSAN HAKIM TERCATAT!*\nKamu menunjuk *#${target.seat} ${target.name}* untuk digantung — putusan ini berlaku terlepas dari hasil voting. Identitasmu tetap rahasia.`,
          },
        ],
        broadcastMessage: '',
      };
    }

    if (action.type === 'FISHERMAN_ASK') {
      if (state.status !== 'day_investigation') {
        return {
          success: false,
          error: 'Nelayan hanya bisa bertanya saat fase diskusi siang.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Pertanyaan Nelayan bersifat rahasia! Kirim lewat DM ke bot, bukan di grup.',
          state,
          skipBoardRender: true,
        };
      }
      const fisher = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!fisher || fisher.role !== 'fisherman') {
        return {
          success: false,
          error: 'Hanya Nelayan yang masih hidup yang dapat bertanya.',
          state,
          skipBoardRender: true,
        };
      }
      if (state.day !== 1 && state.day !== 3 && state.day !== 5) {
        return {
          success: false,
          error: `Nelayan hanya bisa bertanya saat diskusi Hari 1, 3, atau 5 (saat ini Hari ${state.day}).`,
          state,
          skipBoardRender: true,
        };
      }
      const askedDays = fisher.fishermanAskedDays ?? [];
      if (askedDays.includes(state.day)) {
        return {
          success: false,
          error: 'Kuota pertanyaanmu hari ini sudah dipakai (1 pertanyaan per hari).',
          state,
          skipBoardRender: true,
        };
      }
      const target = findPlayerByNumberOrJid(
        state,
        action.payload?.questionTargetNumber,
        action.payload?.questionTargetJid,
      );
      if (!target || target.isEliminated) {
        return {
          success: false,
          error:
            'Target tidak valid atau sudah gugur. Format: `tanya <pemain> <peran/faksi>` — contoh: `tanya 3 serigala`. Kuota TIDAK terpakai.',
          state,
          skipBoardRender: true,
        };
      }
      const claim = action.payload?.questionClaim
        ? parseWerewolfClaim(action.payload.questionClaim)
        : null;
      if (!claim) {
        return {
          success: false,
          error:
            'Klaim tidak dikenal. Tanyakan peran (mis. `penerawang`, `pemburu`; nama Inggris lama juga diterima) atau faksi (`serigala`, `warga`, `netral`). Kuota TIDAK terpakai.',
          state,
          skipBoardRender: true,
        };
      }
      const claimLabel =
        claim.kind === 'role'
          ? WEREWOLF_ROLE_LABELS[claim.role]
          : FACTION_DISPLAY[claim.faction];
      const answer =
        claim.kind === 'role'
          ? getWerewolfPlayerEffectiveRole(target) === claim.role
          : getWerewolfPlayerEffectiveFaction(target) === claim.faction;
      fisher.fishermanAskedDays = [...askedDays, state.day];
      const remaining = 3 - fisher.fishermanAskedDays.length;
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [
          {
            recipientJid: fisher.jid,
            text: [
              `🎣 *JAWABAN NELAYAN — HARI KE-${state.day}*`,
              `Apakah #${target.seat} ${target.name} adalah *${claimLabel}*?`,
              '',
              `*${answer ? '✅ YA' : '❌ TIDAK'}*`,
              '',
              remaining > 0
                ? `Sisa kuotamu: ${remaining} pertanyaan lagi (Hari ${[1, 3, 5].filter((d) => d > state.day).join(', ') || '—'}).`
                : 'Kuotamu sudah habis (3 pertanyaan).',
            ].join('\n'),
          },
        ],
        broadcastMessage: '',
      };
    }

    if (action.type === 'SERVANT_CHOOSE') {
      if (state.status !== 'role_distribution') {
        return {
          success: false,
          error: 'Pemilihan master hanya bisa dilakukan setelah pembagian peran.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Pemilihan master bersifat rahasia! Kirim lewat DM ke bot.',
          state,
          skipBoardRender: true,
        };
      }
      const servant = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!servant || servant.role !== 'servant') {
        return {
          success: false,
          error: 'Hanya Pelayan yang masih hidup yang dapat memilih master.',
          state,
          skipBoardRender: true,
        };
      }
      if (servant.servantMasterJid) {
        return {
          success: false,
          error: 'Master sudah dipilih.',
          state,
          skipBoardRender: true,
        };
      }
      const target = findTargetPlayer(state, action.payload);
      if (!target || target.isEliminated) {
        return {
          success: false,
          error: 'Target tidak valid atau sudah gugur. Balas angka pemain yang masih hidup.',
          state,
          skipBoardRender: true,
        };
      }
      if (target.jid === servant.jid) {
        return {
          success: false,
          error: 'Master tidak boleh diri sendiri.',
          state,
          skipBoardRender: true,
        };
      }
      servant.servantMasterJid = target.jid;
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [
          {
            recipientJid: servant.jid,
            text: `🧹 *TUANMU TERPILIH!*\nTuanmu adalah *#${target.seat} ${target.name}*. Kamu MENANG bila tuanmu masih hidup saat game berakhir — meskipun kamu sendiri sudah gugur!`,
          },
        ],
        broadcastMessage: '',
      };
    }

    if (action.type === 'RESOLVE_SERVANT_CHOICE') {
      if (state.status !== 'role_distribution') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      const servant = state.players.find(
        (p) => !p.isEliminated && p.role === 'servant' && !p.servantMasterJid,
      );
      if (!servant) {
        return { success: true, state, skipBoardRender: true, broadcastMessage: '' };
      }
      const candidates = state.players.filter(
        (p) => !p.isEliminated && p.jid !== servant.jid,
      );
      if (candidates.length === 0) {
        return { success: true, state, skipBoardRender: true, broadcastMessage: '' };
      }
      const shuffled = shuffleWithSeed(candidates, state.seed);
      state.seed = shuffled.nextSeed;
      const master = shuffled.items[0];
      servant.servantMasterJid = master.jid;
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [
          {
            recipientJid: servant.jid,
            text: [
              '🧹 *TUANMU DIUNDI ACAK!*',
              `Kamu tidak memilih tepat waktu — tuanmu adalah *#${master.seat} ${master.name}*.`,
              'Kamu MENANG bila tuanmu masih hidup saat game berakhir.',
            ].join('\n'),
          },
        ],
        broadcastMessage: '',
      };
    }

    if (action.type === 'ADVANCE_DAWN') {
      if (state.status !== 'dawn_transition') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      return enterDayInvestigationPhase(
        state,
        `☀️ *SIANG HARI KE-${state.day}*`,
        [],
        [],
        now,
      );
    }

    if (action.type === 'REVEAL_MAYOR') {
      if (state.status !== 'day_investigation') {
        return {
          success: false,
          error: 'Wali Kota hanya dapat mengungkap diri saat fase investigasi siang.',
          state,
          skipBoardRender: true,
        };
      }
      const mayor = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!mayor || mayor.role !== 'mayor') {
        return {
          success: false,
          error: 'Hanya Wali Kota yang masih hidup yang dapat mengungkap diri.',
          state,
          skipBoardRender: true,
        };
      }
      if (mayor.isRevealedMayor) {
        return {
          success: false,
          error: 'Identitas Wali Kota sudah terungkap sebelumnya.',
          state,
          skipBoardRender: true,
        };
      }

      mayor.isRevealedMayor = true;
      mayor.voteWeight = 2;
      state.chronology.push(
        `Hari ${state.day}: #${mayor.seat} ${mayor.name} mengungkap diri sebagai 🎖️ Wali Kota (suara 2x).`,
      );

      const broadcastMessage = [
        `🎖️ *MAYOR TERUNGKAP!*`,
        `*#${mayor.seat} ${formatPlayerTag(mayor.jid)}* (${mayor.name}) menunjukkan lencana resmi *🎖️ MAYOR*!`,
        '• Mulai sekarang suaranya di sidang bernilai *2x* secara permanen.',
        '• Sebagai konsekuensinya, Penjaga tidak dapat lagi melindunginya di malam hari.',
      ].join('\n');

      state.lastSummary = broadcastMessage;

      return {
        success: true,
        state,
        skipBoardRender: true,
        mentions: [mayor.jid],
        broadcastMessage,
      };
    }

    if (action.type === 'READY_TO_VOTE') {
      if (state.status !== 'day_investigation') {
        return {
          success: false,
          error: 'Perintah `siap vote` hanya bisa digunakan saat fase investigasi siang.',
          state,
          skipBoardRender: true,
        };
      }

      const isHostForce = action.payload?.force === true && action.playerJid === state.hostJid;
      if (isHostForce) {
        return openDayVotePhase(state, now);
      }

      const player = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!player) {
        return {
          success: false,
          error: 'Hanya warga yang masih hidup yang dapat menandai siap vote.',
          state,
          skipBoardRender: true,
        };
      }

      pushUnique(state.readyToVoteJids, player.jid);
      const alive = getAliveWerewolfPlayers(state);
      const readyCount = state.readyToVoteJids.filter((jid) =>
        alive.some((a) => a.jid === jid),
      ).length;
      const needed = Math.floor(alive.length / 2) + 1;

      if (readyCount >= needed) {
        const elapsed = now - state.phaseStartedAt;
        if (elapsed >= state.minDiscussionMs) {
          return openDayVotePhase(state, now);
        }
        const remainingSec = Math.max(1, Math.ceil((state.minDiscussionMs - elapsed) / 1000));
        return {
          success: true,
          state,
          skipBoardRender: true,
          broadcastMessage: `🗳️ Mayoritas warga siap voting (*${readyCount}/${alive.length}*), menunggu sisa waktu minimal diskusi (*${remainingSec} detik*)...`,
        };
      }

      return {
        success: true,
        state,
        skipBoardRender: true,
        broadcastMessage: `✋ *${player.name}* siap voting (*${readyCount}/${needed}* suara dibutuhkan untuk mempercepat sidang).`,
      };
    }

    if (action.type === 'OPEN_VOTE') {
      if (state.status !== 'day_investigation') {
        return {
          success: false,
          error: 'Voting hanya bisa dibuka saat fase investigasi siang.',
          state,
          skipBoardRender: true,
        };
      }
      if (action.playerJid !== state.hostJid) {
        return {
          success: false,
          error:
            'Hanya host yang dapat langsung membuka voting. Gunakan `siap vote` untuk mempercepat sidang.',
          state,
          skipBoardRender: true,
        };
      }
      return openDayVotePhase(state, now);
    }

    if (action.type === 'VOTE') {
      if (state.status !== 'day_vote_dm') {
        return {
          success: false,
          error: 'Saat ini bukan fase voting rahasia.',
          state,
          skipBoardRender: true,
        };
      }

      if (action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Voting bersifat rahasia! Kirim pilihanmu lewat DM ke bot, bukan di grup.',
          state,
          skipBoardRender: true,
        };
      }

      const voter = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!voter) {
        return {
          success: false,
          error: 'Hanya warga yang masih hidup yang dapat memberikan suara.',
          state,
          skipBoardRender: true,
        };
      }

      if (state.dayVotes[voter.jid] !== undefined) {
        return {
          success: false,
          error: 'Suaramu sudah terkunci untuk sidang hari ini dan tidak dapat diubah.',
          state,
          skipBoardRender: true,
        };
      }

      const isSkip =
        action.payload?.skip === true ||
        /^(skip|abstain|lewat)$/i.test(action.payload?.choice?.trim() ?? '');

      let confirmText = '';
      if (isSkip) {
        state.dayVotes[voter.jid] = 'SKIP';
        confirmText = `🔒 Suara rahasiamu Hari ke-${state.day} terkunci: *LEWATI (tidak memilih)*.`;
      } else {
        const target = findTargetPlayer(state, action.payload);
        if (!target || target.isEliminated) {
          return {
            success: false,
            error:
              'Target vote tidak valid atau sudah gugur. Balas nomor pemain yang masih hidup atau `skip`.',
            state,
            skipBoardRender: true,
          };
        }
        if (target.jid === voter.jid) {
          return {
            success: false,
            error: 'Kamu tidak bisa memilih dirimu sendiri.',
            state,
            skipBoardRender: true,
          };
        }
        state.dayVotes[voter.jid] = target.jid;
        const weightNote =
          voter.role === 'mayor' && voter.isRevealedMayor ? ' *(bobot 2x Wali Kota)*' : '';
        confirmText = `🔒 Suara rahasiamu Hari ke-${state.day} terkunci pada *#${target.seat} ${target.name}*${weightNote}.`;
      }

      const confirmDm: WerewolfDirectMessage = { recipientJid: voter.jid, text: confirmText };
      const pendingVoters = getPendingVoters(state);

      if (pendingVoters.length === 0) {
        return resolveDayVotePhase(state, [confirmDm], now);
      }

      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [confirmDm],
        broadcastMessage: '',
      };
    }

    if (action.type === 'RESOLVE_VOTES') {
      if (state.status !== 'day_vote_dm') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      return resolveDayVotePhase(state, [], now);
    }


    if (action.type === 'SHOW_ROLE_CARD') {
      // W-M4: kirim ulang kartu peran ke DM pemain sendiri (mis. DM awal
      // gagal terkirim). Hanya lewat DM — di grup akan membocorkan peran.
      if (action.isDirectMessage !== true) {
        return {
          success: false,
          error: 'Kartu peran bersifat rahasia! Kirim `ww kartu` lewat DM ke bot, bukan di grup.',
          state,
          skipBoardRender: true,
        };
      }
      if (state.status === 'lobby' || state.status === 'prologue') {
        return {
          success: false,
          error: 'Kartu peran belum dibagikan. Tunggu pembagian peran selesai.',
          state,
          skipBoardRender: true,
        };
      }
      const actor = state.players.find((p) => p.jid === action.playerJid);
      if (!actor || !actor.role) {
        return {
          success: false,
          error: 'Kamu bukan peserta permainan Werewolf ini.',
          state,
          skipBoardRender: true,
        };
      }
      const card = buildRoleDistributionDms(state).find((dm) => dm.recipientJid === actor.jid);
      if (!card) {
        return {
          success: false,
          error: 'Kartu peranmu tidak ditemukan.',
          state,
          skipBoardRender: true,
        };
      }
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [card],
        broadcastMessage: '',
      };
    }

    if (action.type === 'PLAYER_LEFT') {
      // W-H5: pemain keluar/dikeluarkan dari grup WhatsApp. Pengumuman
      // NETRAL — peran tidak diungkap (juga tidak di kronologi / roster
      // gugur) sampai pengungkapan akhir game.
      const target =
        findTargetPlayer(state, action.payload) ??
        state.players.find((p) => p.jid === action.playerJid);
      if (!target) {
        return {
          success: false,
          error: 'Pemain yang keluar bukan peserta permainan ini.',
          state,
          skipBoardRender: true,
        };
      }

      if (state.status === 'lobby') {
        if (target.jid === state.hostJid) {
          state.status = 'finished';
          state.winnerFaction = 'none';
          state.winnerJids = [];
          const broadcastMessage = [
            '🍂 *LOBI WEREWOLF DIBATALKAN*',
            `Host *#${target.seat} ${target.name}* keluar dari grup sebelum permainan dimulai, jadi lobi ditutup.`,
            'Ketik *ww start* untuk membuka lobi baru.',
          ].join('\n');
          state.lastSummary = broadcastMessage;
          return {
            success: true,
            state,
            isGameOver: true,
            winnerJids: [],
            skipBoardRender: true,
            mentions: state.players.map((p) => p.jid),
            broadcastMessage,
          };
        }
        state.players = state.players.filter((p) => p.jid !== target.jid);
        state.players.forEach((p, idx) => {
          p.seat = idx + 1;
        });
        const broadcastMessage = [
          `🍂 *${target.name}* keluar dari grup dan dikeluarkan dari lobi Werewolf.`,
          '',
          `*Daftar Pemain (${state.players.length}):*`,
          formatAliveRoster(state.players),
        ].join('\n');
        state.lastSummary = broadcastMessage;
        return {
          success: true,
          state,
          skipBoardRender: true,
          mentions: state.players.map((p) => p.jid),
          broadcastMessage,
        };
      }

      // Pemburu yang sudah gugur tapi masih antre tembakan terakhir lalu
      // keluar grup: lewati gilirannya sekarang, jangan menunggu timer.
      if (target.isEliminated && state.pendingHunterJids?.includes(target.jid)) {
        state.pendingHunterJids = state.pendingHunterJids.filter((jid) => jid !== target.jid);
        state.chronology.push(
          `Hari ${state.day}: #${target.seat} ${target.name} keluar dari grup — giliran tembakan terakhirnya dilewati.`,
        );
        const broadcastMessage = [
          '🍂 *PEMAIN KELUAR GRUP*',
          `*#${target.seat} ${target.name}* keluar dari grup — giliran tembakan terakhirnya dilewati dan permainan dilanjutkan.`,
        ].join('\n');
        state.lastSummary = broadcastMessage;
        const nextHunter =
          state.status === 'hunter_shot' && state.pendingHunterJids.length > 0
            ? state.players.find((p) => p.jid === state.pendingHunterJids?.[0])
            : undefined;
        return {
          success: true,
          state,
          skipBoardRender: true,
          directMessages: nextHunter ? [buildHunterShotDm(state, nextHunter)] : undefined,
          mentions: getAliveWerewolfPlayers(state).map((p) => p.jid),
          broadcastMessage: nextHunter
            ? `${broadcastMessage}\n\n🔫 *TEMBAKAN PEMBURU BERIKUTNYA...*`
            : broadcastMessage,
        };
      }

      if (
        state.status === 'epilogue_win' ||
        state.status === 'award_ceremony' ||
        target.isEliminated
      ) {
        return {
          success: false,
          error: 'Pemain yang keluar sudah tidak aktif dalam permainan ini.',
          state,
          skipBoardRender: true,
        };
      }

      target.isEliminated = true;
      target.eliminatedOnDay = state.day;
      target.eliminatedBy = 'left';
      clearWerewolfPlayerPendingActions(state, target);
      state.chronology.push(
        `Hari ${state.day}: #${target.seat} ${target.name} keluar dari grup dan dianggap gugur.`,
      );

      const dms: WerewolfDirectMessage[] = [];
      checkAndTransformExecutioners(state, new Set([target.jid]), dms);

      // Seer keluar di tengah malam: Murid Seer mewarisi terawangan malam
      // ini juga, jadi kirim prompt-nya sekarang (bukan menunggu besok).
      if (state.status === 'night' && target.role === 'seer') {
        const apprentice = state.players.find(
          (p) => !p.isEliminated && p.role === 'apprentice_seer',
        );
        if (apprentice) {
          const prompt = buildNightPromptDms(state, new Set()).find(
            (dm) => dm.recipientJid === apprentice.jid,
          );
          if (prompt) dms.push(prompt);
        }
      }

      // Host yang keluar: serahkan host ke pemain hidup pertama agar
      // perintah host (sidang paksa / stop) tetap bisa dipakai.
      let hostNote = '';
      if (target.jid === state.hostJid) {
        const nextHost = getAliveWerewolfPlayers(state)[0];
        if (nextHost) {
          state.hostJid = nextHost.jid;
          hostNote = `\n👑 Host baru: *#${nextHost.seat} ${nextHost.name}*.`;
        }
      }

      const leftLead = [
        '🍂 *PEMAIN KELUAR GRUP*',
        `*#${target.seat} ${target.name}* keluar dari grup dan dianggap *gugur* dari permainan.`,
        'Perannya tetap rahasia sampai akhir permainan.',
      ].join('\n') + hostNote;

      const winOutcome = evaluateStandardWinCondition(state);
      if (winOutcome) {
        return enterEpilogueWin(state, winOutcome, leftLead, dms, now);
      }

      // Tidak ada syarat menang yang terpenuhi tapi permainan juga tidak
      // bisa lanjut masuk akal (kurang dari 2 pemain hidup): batalkan
      // dengan jujur daripada membiarkan fase menggantung.
      if (getAliveWerewolfPlayers(state).length < 2) {
        state.status = 'finished';
        state.winnerFaction = 'none';
        state.winnerJids = [];
        const broadcastMessage = [
          leftLead,
          '',
          '🛑 *PERMAINAN DIBATALKAN* — pemain yang tersisa tidak cukup untuk melanjutkan Werewolf. Tidak ada pemenang ronde ini.',
        ].join('\n');
        state.lastSummary = broadcastMessage;
        return {
          success: true,
          state,
          isGameOver: true,
          winnerJids: [],
          skipBoardRender: true,
          directMessages: dms.length > 0 ? dms : undefined,
          mentions: state.players.map((p) => p.jid),
          broadcastMessage,
        };
      }

      state.lastSummary = leftLead;
      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: dms.length > 0 ? dms : undefined,
        mentions: getAliveWerewolfPlayers(state).map((p) => p.jid),
        broadcastMessage: leftLead,
      };
    }

    if (action.type === 'MODERATE_ELIMINATE') {
      if (
        state.status === 'lobby' ||
        state.status === 'epilogue_win' ||
        state.status === 'award_ceremony'
      ) {
        return {
          success: false,
          error: 'Eliminasi moderasi hanya dapat dilakukan saat permainan berlangsung.',
          state,
          skipBoardRender: true,
        };
      }

      const target =
        findTargetPlayer(state, action.payload) ??
        state.players.find((p) => p.jid === action.playerJid);
      if (!target || target.isEliminated) {
        return {
          success: false,
          error: 'Pemain target tidak ditemukan atau sudah gugur.',
          state,
          skipBoardRender: true,
        };
      }

      target.isEliminated = true;
      target.eliminatedOnDay = state.day;
      target.eliminatedBy = 'moderation';

      clearWerewolfPlayerPendingActions(state, target);

      const reason = action.payload?.reason || 'pelanggaran aturan media (2× peringatan)';
      state.chronology.push(
        `Hari ${state.day}: #${target.seat} ${target.name} (${formatRevealedDeathRole(target)}) dieliminasi moderasi (${reason}).`,
      );

      const dms: WerewolfDirectMessage[] = [];
      checkAndTransformExecutioners(state, new Set([target.jid]), dms);

      const modLead = [
        `🚫 *ELIMINASI MODERASI*`,
        `*#${target.seat} ${formatPlayerTag(target.jid)}* (${target.name}) dikeluarkan dari permainan karena *${reason}*.`,
        `Peran aslinya: *${formatRevealedDeathRole(target)}*`,
      ].join('\n');

      const winOutcome = evaluateStandardWinCondition(state);
      if (winOutcome) {
        return enterEpilogueWin(state, winOutcome, modLead, dms, now);
      }

      state.lastSummary = modLead;

      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: dms.length > 0 ? dms : undefined,
        mentions: [target.jid],
        broadcastMessage: modLead,
      };
    }

    if (action.type === 'START_AWARDS') {
      if (state.status !== 'epilogue_win') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }
      state.status = 'award_ceremony';
      state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.award_ceremony;
      state.phaseStartedAt = now;

      return {
        success: true,
        state,
        isGameOver: false,
        winnerJids: [...(state.winnerJids ?? [])],
        skipBoardRender: true,
        broadcastMessage: '🏅 *UPACARA PENGHARGAAN WEREWOLF DIMULAI...*',
      };
    }

    if (action.type === 'FINISH_CEREMONY') {
      if (state.status !== 'epilogue_win' && state.status !== 'award_ceremony') {
        return {
          success: false,
          error: 'Langkah itu belum bisa dilakukan di fase ini.',
          state,
          skipBoardRender: true,
        };
      }

      state.status = 'finished';
      state.phaseStartedAt = now;

      const broadcastMessage = buildFinalCeremonyBroadcast(state);
      state.lastSummary = broadcastMessage;

      const bannerAsset =
        state.winnerFaction === 'werewolves'
          ? WEREWOLF_BANNERS.winWerewolves
          : state.winnerFaction === 'neutral'
            ? WEREWOLF_BANNERS.winNeutral
            : WEREWOLF_BANNERS.winVillagers;

      return {
        success: true,
        state,
        isGameOver: true,
        winnerJids: [...(state.winnerJids ?? [])],
        mentions: state.players.map((p) => p.jid),
        bannerAsset,
        skipBoardRender: true,
        broadcastMessage,
      };
    }

    return {
      success: false,
      error: 'Langkah itu belum bisa dilakukan di fase ini.',
      state,
      skipBoardRender: true,
    };
  }

  public handleTurnTimeout(inputState: WerewolfState): GameActionResult<WerewolfState> {
    const state = cloneState(inputState);
    const now = Date.now();

    if (state.status === 'lobby') {
      state.status = 'finished';
      state.winnerFaction = 'none';
      state.winnerJids = [];
      return {
        success: true,
        state,
        isGameOver: true,
        winnerJids: [],
        skipBoardRender: true,
        broadcastMessage: '⏰ Lobi Werewolf ditutup otomatis karena terlalu lama tidak dimulai.',
      };
    }

    if (state.status === 'prologue') {
      return advanceProloguePhase(state, now);
    }

    if (state.status === 'role_distribution' || state.status === 'vote_resolution') {
      return startNightPhase(state, now);
    }

    if (state.status === 'night') {
      return resolveNightPhase(state, [], now);
    }

    if (state.status === 'hunter_shot') {
      return this.processAction(state, {
        type: 'RESOLVE_HUNTER_SHOT',
        playerJid: state.hostJid,
        payload: { now },
      });
    }

    if (state.status === 'dawn_transition') {
      return enterDayInvestigationPhase(state, `☀️ *SIANG HARI KE-${state.day}*`, [], [], now);
    }

    if (state.status === 'day_investigation') {
      return openDayVotePhase(state, now);
    }

    if (state.status === 'day_vote_dm') {
      return resolveDayVotePhase(state, [], now);
    }

    if (state.status === 'epilogue_win') {
      return this.processAction(state, {
        type: 'START_AWARDS',
        playerJid: state.hostJid,
        payload: { now },
      });
    }

    if (state.status === 'award_ceremony') {
      return this.processAction(state, {
        type: 'FINISH_CEREMONY',
        playerJid: state.hostJid,
        payload: { now },
      });
    }

    return {
      success: false,
      state,
      skipBoardRender: true,
    };
  }
}
