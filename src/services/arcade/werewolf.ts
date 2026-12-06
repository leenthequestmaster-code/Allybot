// ============================================================================
// WEREWOLF V2 (12-ROLE SOCIAL DEDUCTION) — PURE DETERMINISTIC ENGINE
// Runtime: Node.js 22 LTS (Pure TypeScript ESM, Zero External Dependencies)
// 12 Roles, 3 Factions, 11-Phase State Machine, True Sleeper Infected,
// Strictly Anonymous DM Voting & Full Match Telemetry.
// ============================================================================

import {
  type BaseGameAction,
  type GameActionResult,
  type GameEngine,
  type GamePlayer,
  cloneState,
  formatPlayerTag,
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
  | 'jester'
  | 'executioner'
  | 'serial_killer';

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
  | 'moderation';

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
  readonly seat: number;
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
}

export interface WerewolfNightActions {
  werewolfTargets: Record<string, string | 'SKIP'>;
  alphaSecondTargetJid?: string;
  seerTargetJid?: string | 'SKIP';
  guardianTargetJid?: string | 'SKIP';
  sheriffTargetJid?: string | 'SKIP';
  trackerTargetJid?: string | 'SKIP';
  skTargetJid?: string | 'SKIP';
  actedJids: string[];
}

export interface WerewolfState {
  readonly gameId: string;
  readonly groupJid: string;
  readonly hostJid: string;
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
  | 'START_AWARDS'
  | 'FINISH_CEREMONY'
  | 'STATUS';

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
    jester: 'werewolf/role-jester.jpg',
    executioner: 'werewolf/role-executioner.jpg',
    serial_killer: 'werewolf/role-serial-killer.jpg',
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
  epilogue_win: 8_000,
  award_ceremony: 12_000,
} as const;

export const WEREWOLF_ROLE_LABELS: Record<WerewolfRole, string> = {
  villager: '🏡 Villager',
  seer: '🔮 Seer',
  guardian: '🛡️ Guardian',
  sheriff: '🔫 Sheriff',
  mayor: '🎖️ Mayor',
  tracker: '🔍 Tracker',
  werewolf: '🐺 Werewolf',
  alpha_wolf: '👑 Alpha Wolf',
  infected: '🧬 Infected',
  jester: '🃏 Jester',
  executioner: '🪓 Executioner',
  serial_killer: '🔪 Serial Killer',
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
  jester: 'neutral',
  executioner: 'neutral',
  serial_killer: 'neutral',
};

const FACTION_DISPLAY: Record<WerewolfFaction, string> = {
  villagers: 'Warga Desa',
  werewolves: 'Serigala',
  neutral: 'Netral',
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

export function isActiveWolf(player: WerewolfPlayer): boolean {
  if (player.role === 'werewolf' || player.role === 'alpha_wolf') return true;
  if (player.role === 'infected' && player.isTransformed === true) return true;
  return false;
}

export function isHostileKillerRole(player: WerewolfPlayer): boolean {
  return isActiveWolf(player) || player.role === 'serial_killer';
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

export function canPlayerActAtNight(player: WerewolfPlayer, day: number): boolean {
  if (player.isEliminated) return false;
  switch (player.role) {
    case 'werewolf':
    case 'alpha_wolf':
    case 'seer':
    case 'guardian':
    case 'tracker':
    case 'serial_killer':
      return true;
    case 'infected':
      return player.isTransformed === true;
    case 'sheriff':
      return day >= 2 && (player.bulletsLeft ?? 0) > 0;
    default:
      return false;
  }
}

export function getAliveNightActors(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter((p) => canPlayerActAtNight(p, state.day));
}

export function getPendingNightActors(state: WerewolfState): WerewolfPlayer[] {
  const acted = new Set(state.nightActions.actedJids);
  return getAliveNightActors(state).filter((p) => !acted.has(p.jid));
}

export function getPendingVoters(state: WerewolfState): WerewolfPlayer[] {
  return getAliveWerewolfPlayers(state).filter((p) => state.dayVotes[p.jid] === undefined);
}

export function allocateWerewolfRoles(
  playerCount: number,
  seed: number,
): { roles: WerewolfRole[]; nextSeed: number } {
  const pool: WerewolfRole[] = [];

  if (playerCount <= 5) {
    pool.push('werewolf', 'seer', 'guardian');
  } else if (playerCount <= 7) {
    pool.push('werewolf', 'seer', 'guardian', 'sheriff', 'jester');
  } else if (playerCount === 8) {
    pool.push('werewolf', 'infected', 'seer', 'guardian', 'sheriff', 'mayor', 'jester');
  } else if (playerCount === 9) {
    pool.push('alpha_wolf', 'infected', 'seer', 'guardian', 'sheriff', 'mayor', 'tracker', 'jester');
  } else if (playerCount === 10) {
    pool.push(
      'alpha_wolf',
      'infected',
      'seer',
      'guardian',
      'sheriff',
      'mayor',
      'tracker',
      'jester',
      'executioner',
    );
  } else if (playerCount <= 12) {
    pool.push(
      'alpha_wolf',
      'werewolf',
      'infected',
      'seer',
      'guardian',
      'sheriff',
      'mayor',
      'tracker',
      'jester',
      'serial_killer',
    );
  } else {
    const extraWolves = playerCount >= 14 ? 2 : 1;
    pool.push('alpha_wolf');
    for (let i = 0; i < extraWolves; i++) pool.push('werewolf');
    pool.push(
      'infected',
      'seer',
      'guardian',
      'sheriff',
      'mayor',
      'tracker',
      'jester',
      'executioner',
      'serial_killer',
    );
  }

  while (pool.length < playerCount) {
    pool.push('villager');
  }
  if (pool.length > playerCount) {
    pool.length = Math.max(0, playerCount);
  }

  const shuffled = shuffleWithSeed(pool, seed);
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
    'infected',
    'seer',
    'guardian',
    'sheriff',
    'mayor',
    'tracker',
    'villager',
    'jester',
    'executioner',
    'serial_killer',
  ];
  return order
    .filter((r) => (counts.get(r) ?? 0) > 0)
    .map((r) => `${counts.get(r)}× ${WEREWOLF_ROLE_LABELS[r]}`)
    .join(', ');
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
    .map((p) => `#${p.seat} ${p.name} (${formatRevealedDeathRole(p)})`)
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
    return `${WEREWOLF_ROLE_LABELS.jester} (Eks-Executioner)`;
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
        `Hari ${state.day}: Target Executioner gugur di luar sidang — #${p.seat} ${p.name} berubah menjadi 🃏 Jester.`,
      );
      dms.push({
        recipientJid: p.jid,
        text: [
          '🃏 *TRANSFORMASI PERAN — KAMU MENJADI JESTER!*',
          'Target eksekusimu telah gugur di luar sidang voting.',
          'Sekarang peranmu berubah permanen menjadi *🃏 Jester* (Faksi Netral).',
          'Tugas barumu: Pancing warga agar mengeksekusimu lewat voting siang untuk menang seketika!',
        ].join('\n'),
        imageAsset: WEREWOLF_BANNERS.roles.jester,
      });
    }
  }
  return transformed;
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

  // Serial Killer solo victory: no active wolves remain and SK is last survivor or in unstoppable 1v1
  if (aliveSks.length > 0 && activeWolves.length === 0 && alive.length <= 2) {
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

  // Villagers victory: all active wolves AND serial killer are eliminated
  if (activeWolves.length === 0 && aliveSks.length === 0) {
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

  // Werewolves victory: no SK alive and active wolves >= non-wolf alive players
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
        ? `🃏 *PLOT TWIST! KEMENANGAN JESTER (${executedPlayer.name})!*\nMantan Executioner yang berubah menjadi Jester berhasil menipu warga untuk mengeksekusinya!`
        : `🃏 *KEMENANGAN JESTER (${executedPlayer.name})!*\nWarga desa masuk perangkap! Jester tertawa paling akhir dari tiang gantungan.`,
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
  state.winnerJids = [...outcome.winnerJids];

  const winnerSet = new Set(outcome.winnerJids);
  for (const p of state.players) {
    const isWin = winnerSet.has(p.jid);
    p.score = isWin ? (p.isEliminated ? 120 : 150) : 20;
  }

  state.chronology.push(
    `Hari ${state.day}: Permainan berakhir — Faksi pemenang: ${outcome.faction.toUpperCase()}${outcome.winnerRole ? ` (${WEREWOLF_ROLE_LABELS[outcome.winnerRole]})` : ''}.`,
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
    winnerJids: [...outcome.winnerJids],
    mentions: state.players.map((p) => p.jid),
    bannerAsset: outcome.bannerAsset,
    skipBoardRender: true,
    directMessages: dms && dms.length > 0 ? dms : undefined,
    broadcastMessage,
  };
}

function buildFinalCeremonyBroadcast(state: WerewolfState): string {
  const wolfPlayers = state.players.filter(
    (p) =>
      p.originalRole === 'werewolf' ||
      p.originalRole === 'alpha_wolf' ||
      p.originalRole === 'infected',
  );
  const villagerPlayers = state.players.filter((p) =>
    VILLAGER_ONLY_ROLES.has(p.originalRole ?? p.role ?? 'villager'),
  );
  const neutralPlayers = state.players.filter((p) => {
    const orig = p.originalRole ?? p.role ?? 'villager';
    return orig === 'jester' || orig === 'executioner' || orig === 'serial_killer';
  });

  const formatMemberLine = (p: WerewolfPlayer): string => {
    const statusIcon = p.isEliminated ? '☠️' : '❤️';
    const orig = p.originalRole ?? p.role ?? 'villager';
    const cur = p.role ?? orig;
    let roleDesc = WEREWOLF_ROLE_LABELS[cur];
    if (orig === 'infected') {
      roleDesc = p.isTransformed
        ? `${WEREWOLF_ROLE_LABELS.infected} (Berubah Malam 3)`
        : `${WEREWOLF_ROLE_LABELS.infected} (True Sleeper — Belum Berubah)`;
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
    'Gunakan perintah *ww start* untuk ronde baru atau *arcade* untuk melihat leaderboard.',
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
          'Tugasmu: Pemimpin kawanan Serigala. Kamu dapat memangsa 1 target tiap malam, DAN mulai Malam ke-2 dapat mengaktifkan *Bloodlust (Double-Kill)* ke 2 target berbeda (cooldown 3 malam).',
        );
        const partners = activeWolves.filter((w) => w.jid !== player.jid);
        if (partners.length > 0) {
          lines.push(
            `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name}`).join(', ')}*`,
          );
        }
        break;
      }
      case 'seer':
        lines.push(
          'Tugasmu: Terawang 1 pemain setiap malam untuk mengetahui apakah dia ancaman berbahaya (Werewolf / Serial Killer) atau warga.',
        );
        break;
      case 'guardian':
        lines.push(
          'Tugasmu: Lindungi 1 pemain setiap malam dari serangan mematikan (tidak bisa melindungi orang yang sama 2 malam beruntun; Mayor yang terungkap tidak bisa dilindungi).',
        );
        break;
      case 'sheriff':
        lines.push(
          'Tugasmu: Mulai Malam ke-2 kamu dapat menembak tersangka (maksimal *2 peluru*, 1/malam). Hati-hati: menembak sesama Warga Desa membuat kalian BERDUA gugur!',
        );
        break;
      case 'mayor':
        lines.push(
          'Tugasmu: Pemimpin desa. Saat investigasi siang, kamu bisa mengungkap diri (`reveal`) agar suaramu bernilai *2x* secara permanen (namun Guardian tidak lagi bisa melindungimu).',
        );
        break;
      case 'tracker':
        lines.push(
          'Tugasmu: Lacak 1 pemain setiap malam untuk mengetahui siapa yang dia kunjungi semalam.',
        );
        break;
      case 'jester':
        lines.push(
          'Tugasmu: Pancing warga desa agar mengeksekusimu lewat voting siang! Jika kamu ter-lynch di sidang, kamu MENANG SEDETIK ITU JUGA (mati di malam hari / moderasi tidak dihitung).',
        );
        break;
      case 'executioner': {
        const target = state.players.find((p) => p.jid === player.executionerTargetJid);
        lines.push(
          'Tugasmu: Buat target rahasiamu dieksekusi oleh warga lewat voting siang! Jika targetmu gugur di malam hari, kamu akan berubah menjadi *🃏 Jester*.',
        );
        if (target) {
          lines.push(`🎯 Target Eksekusimu: *#${target.seat} ${target.name}*`);
        }
        break;
      }
      case 'serial_killer':
        lines.push(
          'Tugasmu: Pembunuh solo! Kamu membunuh 1 pemain setiap malam mulai Malam ke-1. Singkirkan semua Werewolf dan jadilah penyintas terakhir untuk menang solo!',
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

  for (const player of state.players) {
    if (player.isEliminated) continue;
    const role = player.role ?? 'villager';

    // Untransformed infected gets no night prompt
    if (role === 'infected' && !player.isTransformed) continue;
    if (
      role === 'villager' ||
      role === 'mayor' ||
      role === 'jester' ||
      role === 'executioner'
    ) {
      continue;
    }

    const lines: string[] = [];

    if (role === 'infected' && transformedTonightJids.has(player.jid)) {
      lines.push('🧬 *TRANSFORMASI MALAM KE-3 — DARAH SERIGALA TERBANGUN!*');
      lines.push(
        'Selama ini kamu adalah *🧬 Infected (True Sleeper)*! Malam ini kamu resmi berubah dan bergabung dengan *Faksi Serigala*!',
      );
      const partners = activeWolves.filter((w) => w.jid !== player.jid);
      if (partners.length > 0) {
        lines.push(
          `Rekan Kawanan Serigala: *${partners.map((w) => `#${w.seat} ${w.name} (${WEREWOLF_ROLE_LABELS[w.role ?? 'werewolf']})`).join(', ')}*`,
        );
      }
      lines.push('');
    } else if (
      (role === 'werewolf' || role === 'alpha_wolf') &&
      newlyTransformedPlayers.length > 0
    ) {
      lines.push(
        `🧬 *KABAR KAWANAN:* ${newlyTransformedPlayers.map((p) => `#${p.seat} ${p.name}`).join(', ')} telah terbangun sebagai *Infected* dan bergabung dengan kawanan Serigala!`,
      );
      lines.push('');
    }

    if (role === 'werewolf' || role === 'infected') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu mangsa bersama kawanan (atau `skip`):');
      lines.push(formatCompactTargets(state.players, wolfJidSet));
    } else if (role === 'alpha_wolf') {
      const canBloodlust =
        state.day >= 2 &&
        (state.alphaBloodlustLastUsedDay === undefined ||
          state.day - state.alphaBloodlustLastUsedDay >= 3);
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push(
        canBloodlust
          ? '👑 *Bloodlust SIAP!* Balas `angka` untuk 1 target, atau `angka1 angka2` untuk *Double-Kill* (atau `skip`):'
          : state.day === 1
            ? 'Balas *angka target* yang ingin kamu mangsa (Bloodlust terkunci di Malam 1, atau `skip`):'
            : `Balas *angka target* yang ingin kamu mangsa (Bloodlust cooldown hingga Malam ${(state.alphaBloodlustLastUsedDay ?? 0) + 3}, atau \`skip\`):`,
      );
      lines.push(formatCompactTargets(state.players, wolfJidSet));
    } else if (role === 'seer') {
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu terawang (atau `skip`):');
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'guardian') {
      const excluded = new Set<string>();
      if (state.lastProtectedJid) excluded.add(state.lastProtectedJid);
      for (const p of state.players) {
        if (p.role === 'mayor' && p.isRevealedMayor) excluded.add(p.jid);
      }
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu lindungi (atau `skip`):');
      lines.push(formatCompactTargets(state.players, excluded));
    } else if (role === 'sheriff') {
      if (state.day === 1) {
        lines.push(`🌙 *Malam ke-${state.day}:* Pistol Sheriff masih terkunci di Malam ke-1.`);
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
      voter.role === 'mayor' && voter.isRevealedMayor ? ' (Suara Mayor bernilai *2x*!)' : '';
    dms.push({
      recipientJid: voter.jid,
      text: [
        `🗳️ *SURAT SUARA RAHASIA — HARI KE-${state.day}* (${voteSec} detik)${weightNote}`,
        'Balas *angka kandidat* yang ingin kamu eksekusi, atau `skip` untuk abstain.',
        'Suara bersifat *RAHASIA* dan *TERKUNCI* setelah dikirim.',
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
    `*Komposisi Desa:* ${buildWerewolfRoleRosterSummary(state)}`,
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
          `Malam 3: #${p.seat} ${p.name} terbangun sebagai 🧬 Infected dan bergabung dengan kawanan Serigala.`,
        );
      }
    }
  }

  const dms = buildNightPromptDms(state, transformedTonight);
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

function resolveNightPhase(
  state: WerewolfState,
  extraDms: WerewolfDirectMessage[] = [],
  now = Date.now(),
): GameActionResult<WerewolfState> {
  const dms: WerewolfDirectMessage[] = [...extraDms];

  // -------------------------------------------------------------------------
  // STEP 1: GUARDIAN PROTECTION
  // -------------------------------------------------------------------------
  const guardian = state.players.find((p) => !p.isEliminated && p.role === 'guardian');
  let guardedJid: string | undefined;
  if (
    guardian &&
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
  const seer = state.players.find((p) => !p.isEliminated && p.role === 'seer');
  if (seer && state.nightActions.seerTargetJid && state.nightActions.seerTargetJid !== 'SKIP') {
    const inspected = state.players.find((p) => p.jid === state.nightActions.seerTargetJid);
    if (inspected) {
      const isWolfAura = isActiveWolf(inspected);
      const isSkAura = inspected.role === 'serial_killer';
      if (isWolfAura || isSkAura) {
        incrementRecord(state.telemetry.seerEnemyHitsByJid, seer.jid, 1);
        if (!state.seerDiscoveredEnemyJids[seer.jid]) {
          state.seerDiscoveredEnemyJids[seer.jid] = [];
        }
        pushUnique(state.seerDiscoveredEnemyJids[seer.jid], inspected.jid);
      }

      const auraText = isWolfAura
        ? `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* memiliki aura *🐺 WEREWOLF / MENCURIGAKAN*!`
        : isSkAura
          ? `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* memiliki aura *🔪 SERIAL KILLER / BERBAHAYA*!`
          : `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* terlihat sebagai *🏡 Warga / Tidak Mencurigakan*.`;

      dms.push({ recipientJid: seer.jid, text: auraText });
    }
  }

  const tracker = state.players.find((p) => !p.isEliminated && p.role === 'tracker');
  if (
    tracker &&
    state.nightActions.trackerTargetJid &&
    state.nightActions.trackerTargetJid !== 'SKIP'
  ) {
    const tracked = state.players.find((p) => p.jid === state.nightActions.trackerTargetJid);
    if (tracked) {
      const visitedJids: string[] = [];
      if (isActiveWolf(tracked)) {
        const wTarget = state.nightActions.werewolfTargets[tracked.jid];
        if (wTarget && wTarget !== 'SKIP') visitedJids.push(wTarget);
        if (tracked.role === 'alpha_wolf' && state.nightActions.alphaSecondTargetJid) {
          pushUnique(visitedJids, state.nightActions.alphaSecondTargetJid);
        }
      } else if (tracked.role === 'seer') {
        const t = state.nightActions.seerTargetJid;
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

  const wolfTargetCounts = new Map<string, number>();
  for (const [wolfJid, target] of Object.entries(state.nightActions.werewolfTargets)) {
    const wolf = state.players.find((p) => p.jid === wolfJid && !p.isEliminated && isActiveWolf(p));
    if (!wolf || target === 'SKIP') continue;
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
    sk && state.nightActions.skTargetJid && state.nightActions.skTargetJid !== 'SKIP'
      ? state.nightActions.skTargetJid
      : undefined;

  let savedByGuardian = false;
  const killedRecords = new Map<string, { player: WerewolfPlayer; causes: WerewolfEliminationCause[] }>();

  const applyLethalAttack = (targetJid: string | undefined, cause: WerewolfEliminationCause): boolean => {
    if (!targetJid) return false;
    const target = state.players.find((p) => p.jid === targetJid && !p.isEliminated);
    if (!target) return false;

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

  if (savedByGuardian && guardian && guardedJid) {
    incrementRecord(state.telemetry.guardianSavesByJid, guardian.jid, 1);
    pushUnique(state.telemetry.closeCallJids, guardedJid);
    state.chronology.push(`Malam ${state.day}: Guardian berhasil menyelamatkan seorang warga dari serangan!`);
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
  nightDeaths.sort((a, b) => a.seat - b.seat);

  if (state.day === 1 && !state.telemetry.firstNightVictimJid && nightDeaths.length > 0) {
    state.telemetry.firstNightVictimJid = nightDeaths[0].jid;
  }

  for (const dead of nightDeaths) {
    state.chronology.push(
      `Malam ${state.day}: #${dead.seat} ${dead.name} (${formatRevealedDeathRole(dead)}) gugur [${dead.eliminatedBy}].`,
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
        dead.eliminatedBy === 'sheriff_misfire' ? ' *(Sheriff salah tembak!)*' : '';
      dawnLines.push(
        `🩸 #${dead.seat} ${formatPlayerTag(dead.jid)} (${dead.name}) — *${formatRevealedDeathRole(dead)}*${causeNote}`,
      );
    }
    if (sheriffMisfired) {
      dawnLines.push('⚠️ *Tembakan Sheriff mengenai sesama warga — keduanya gugur!*');
    }
  }
  const dawnLead = dawnLines.join('\n');

  // -------------------------------------------------------------------------
  // STEP 7: WIN CHECK A (epilogue_win OR day_investigation)
  // -------------------------------------------------------------------------
  const winOutcome = evaluateStandardWinCondition(state);
  if (winOutcome) {
    return enterEpilogueWin(state, winOutcome, dawnLead, dms, now);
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
    '• Mayor dapat menggunakan `reveal` untuk mengungkap diri (suara 2x).',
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
  if (topTargetJid && !isTie && topCount > skipCount && topCount >= 2) {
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
          `Hari ${state.day}: #${player.seat} ${player.name} (${formatRevealedDeathRole(player)}) gugur karena AFK 2 ronde berturut-turut.`,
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

  // 3. Build STRICTLY ANONYMOUS tally broadcast
  const tallyLines: string[] = [];
  for (const [jid, count] of sortedEntries) {
    const candidate = state.players.find((p) => p.jid === jid);
    if (candidate) {
      tallyLines.push(`• #${candidate.seat} ${candidate.name} — *${count} suara*`);
    }
  }
  tallyLines.push(`• ⏭️ SKIP / ABSTAIN — *${skipCount} suara*`);

  const outcomeLines: string[] = [
    `⚖️ *HASIL SIDANG RAHASIA — HARI KE-${state.day}*`,
    '',
    '*Rekap Total Suara (Anonim):*',
    ...tallyLines,
    '',
  ];

  if (executedPlayer) {
    outcomeLines.push(
      `🔨 Warga sepakat mengeksekusi *#${executedPlayer.seat} ${formatPlayerTag(executedPlayer.jid)}* (${executedPlayer.name}) dengan *${topCount} suara*.`,
    );
    outcomeLines.push(`Peran aslinya: *${formatRevealedDeathRole(executedPlayer)}*`);
    state.chronology.push(
      `Hari ${state.day}: Sidang mengeksekusi #${executedPlayer.seat} ${executedPlayer.name} (${formatRevealedDeathRole(executedPlayer)}) dengan ${topCount} suara.`,
    );
  } else {
    const noLynchReason = isTie
      ? 'Suara tertinggi seri.'
      : skipCount >= topCount && topCount > 0
        ? 'Suara SKIP/ABSTAIN mengungguli atau menyamai kandidat teratas.'
        : 'Tidak ada kandidat yang mencapai minimal 2 suara.';
    outcomeLines.push(`🕊️ *NO LYNCH:* ${noLynchReason} Tidak ada yang dieksekusi hari ini.`);
    state.chronology.push(`Hari ${state.day}: Sidang berakhir No Lynch.`);
  }

  if (afkEliminated.length > 0) {
    outcomeLines.push('');
    for (const afkPlayer of afkEliminated) {
      outcomeLines.push(
        `💤 *Gugur AFK (2× tidak memilih):* #${afkPlayer.seat} ${formatPlayerTag(afkPlayer.jid)} (${afkPlayer.name}) — *${formatRevealedDeathRole(afkPlayer)}*`,
      );
    }
  }

  const voteLead = outcomeLines.join('\n');
  state.dayVotes = {};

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
          `🐺 *STATUS WEREWOLF* — Fase: *${state.status.toUpperCase()}*${state.day > 0 ? ` (Hari ${state.day})` : ''}`,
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

      const allocated = allocateWerewolfRoles(state.players.length, state.seed);
      state.seed = allocated.nextSeed;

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
        if (assigned === 'werewolf' || assigned === 'alpha_wolf' || assigned === 'infected') {
          initialWolfCount += 1;
        }
      });

      state.telemetry = createEmptyWerewolfTelemetry(initialWolfCount);
      state.seerDiscoveredEnemyJids = {};
      state.chronology = [];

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
          error: 'ADVANCE_PROLOGUE hanya valid saat fase prologue.',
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
          error: 'START_NIGHT hanya valid dari fase role_distribution atau vote_resolution.',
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
                  text: '✅ Pistol Sheriff terkunci di Malam ke-1. Kamu melewati malam ini.',
                },
              ],
            };
          }
          return {
            success: false,
            error: 'Pistol Sheriff terkunci di Malam ke-1. Kamu baru bisa menembak mulai Malam ke-2.',
            state,
            skipBoardRender: true,
          };
        }
        if ((actor.bulletsLeft ?? 0) <= 0) {
          return {
            success: false,
            error: 'Peluru Sheriff sudah habis (0/2).',
            state,
            skipBoardRender: true,
          };
        }
      }

      if (!canPlayerActAtNight(actor, state.day)) {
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
        } else if (role === 'guardian') {
          state.nightActions.guardianTargetJid = 'SKIP';
        } else if (role === 'sheriff') {
          state.nightActions.sheriffTargetJid = 'SKIP';
        } else if (role === 'tracker') {
          state.nightActions.trackerTargetJid = 'SKIP';
        } else if (role === 'serial_killer') {
          state.nightActions.skTargetJid = 'SKIP';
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
                error: 'Hanya Alpha Wolf yang memiliki kemampuan Bloodlust (Double-Kill).',
                state,
                skipBoardRender: true,
              };
            }
            if (state.day === 1) {
              return {
                success: false,
                error:
                  'Bloodlust (Double-Kill) Alpha Wolf terkunci di Malam ke-1. Bisa digunakan mulai Malam ke-2.',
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
                error: `Bloodlust masih dalam cooldown 3 malam (bisa dipakai lagi di Malam ke-${state.alphaBloodlustLastUsedDay + 3}).`,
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
                error: 'Target kedua Bloodlust tidak valid atau sudah gugur.',
                state,
                skipBoardRender: true,
              };
            }
            if (secondTarget.jid === target.jid) {
              return {
                success: false,
                error: 'Bloodlust harus memilih 2 target yang berbeda.',
                state,
                skipBoardRender: true,
              };
            }
            if (isActiveWolf(secondTarget)) {
              return {
                success: false,
                error: 'Target kedua Bloodlust tidak boleh sesama Serigala aktif.',
                state,
                skipBoardRender: true,
              };
            }

            state.nightActions.werewolfTargets[actor.jid] = target.jid;
            state.nightActions.alphaSecondTargetJid = secondTarget.jid;
            confirmText = `👑 *Bloodlust Aktif!* Target ganda tercatat: *#${target.seat} ${target.name}* & *#${secondTarget.seat} ${secondTarget.name}*. Menunggu fajar...`;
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
              error: 'Seer tidak perlu menerawang diri sendiri. Pilih pemain lain.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.seerTargetJid = target.jid;
          confirmText = `🔮 Target terawangan Malam ke-${state.day} tercatat: *#${target.seat} ${target.name}*. Hasil akan dikirim saat fajar.`;
        } else if (role === 'guardian') {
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
              error: 'Mayor yang sudah terungkap (revealed) tidak dapat lagi dilindungi Guardian.',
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
              error: 'Sheriff tidak bisa menembak diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.sheriffTargetJid = target.jid;
          confirmText = `🔫 Bidikan Sheriff Malam ke-${state.day} terkunci pada *#${target.seat} ${target.name}*. Menunggu fajar...`;
        } else if (role === 'tracker') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Tracker tidak perlu melacak diri sendiri. Pilih pemain lain.',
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
              error: 'Serial Killer tidak bisa membunuh diri sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.skTargetJid = target.jid;
          confirmText = `🔪 Target Serial Killer Malam ke-${state.day} terkunci pada *#${target.seat} ${target.name}*. Menunggu fajar...`;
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
          error: 'RESOLVE_NIGHT hanya valid saat fase malam.',
          state,
          skipBoardRender: true,
        };
      }
      return resolveNightPhase(state, [], now);
    }

    if (action.type === 'ADVANCE_DAWN') {
      if (state.status !== 'dawn_transition') {
        return {
          success: false,
          error: 'ADVANCE_DAWN hanya valid saat fase dawn_transition.',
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
          error: 'Mayor hanya dapat mengungkap diri saat fase investigasi siang.',
          state,
          skipBoardRender: true,
        };
      }
      const mayor = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!mayor || mayor.role !== 'mayor') {
        return {
          success: false,
          error: 'Hanya Mayor yang masih hidup yang dapat mengungkap diri.',
          state,
          skipBoardRender: true,
        };
      }
      if (mayor.isRevealedMayor) {
        return {
          success: false,
          error: 'Identitas Mayor sudah terungkap sebelumnya.',
          state,
          skipBoardRender: true,
        };
      }

      mayor.isRevealedMayor = true;
      mayor.voteWeight = 2;
      state.chronology.push(
        `Hari ${state.day}: #${mayor.seat} ${mayor.name} mengungkap diri sebagai 🎖️ Mayor (suara 2x).`,
      );

      const broadcastMessage = [
        `🎖️ *MAYOR TERUNGKAP!*`,
        `*#${mayor.seat} ${formatPlayerTag(mayor.jid)}* (${mayor.name}) menunjukkan lencana resmi *🎖️ MAYOR*!`,
        '• Mulai sekarang suaranya di sidang bernilai *2x* secara permanen.',
        '• Sebagai konsekuensinya, Guardian tidak dapat lagi melindunginya di malam hari.',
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
        confirmText = `🔒 Suara rahasiamu Hari ke-${state.day} terkunci: *SKIP / ABSTAIN*.`;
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
          voter.role === 'mayor' && voter.isRevealedMayor ? ' *(bobot 2x Mayor)*' : '';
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
          error: 'RESOLVE_VOTES hanya valid saat fase day_vote_dm.',
          state,
          skipBoardRender: true,
        };
      }
      return resolveDayVotePhase(state, [], now);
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

      delete state.nightActions.werewolfTargets[target.jid];
      if (target.role === 'alpha_wolf') {
        state.nightActions.alphaSecondTargetJid = undefined;
      }
      if (target.role === 'seer') {
        state.nightActions.seerTargetJid = undefined;
      }
      if (target.role === 'guardian') {
        state.nightActions.guardianTargetJid = undefined;
      }
      if (target.role === 'sheriff') {
        state.nightActions.sheriffTargetJid = undefined;
      }
      if (target.role === 'tracker') {
        state.nightActions.trackerTargetJid = undefined;
      }
      if (target.role === 'serial_killer') {
        state.nightActions.skTargetJid = undefined;
      }
      state.nightActions.actedJids = state.nightActions.actedJids.filter(
        (jid) => jid !== target.jid,
      );
      delete state.dayVotes[target.jid];
      state.readyToVoteJids = state.readyToVoteJids.filter((jid) => jid !== target.jid);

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
          error: 'START_AWARDS hanya valid saat fase epilogue_win.',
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
          error: 'FINISH_CEREMONY hanya valid saat fase epilogue_win atau award_ceremony.',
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
      error: `Aksi Werewolf tidak dikenal: ${action.type}`,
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
