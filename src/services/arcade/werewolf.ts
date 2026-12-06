// ============================================================================
// WEREWOLF (CLASSIC SOCIAL DEDUCTION) — PURE DETERMINISTIC ENGINE
// Runtime: Node.js 22 LTS (Pure TypeScript ESM, Zero External Dependencies)
// Uses static pre-generated 16:9 woodcut banners + crisp WhatsApp captions.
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

export type WerewolfRole = 'werewolf' | 'seer' | 'guardian' | 'villager';

export type WerewolfPhase =
  | 'lobby'
  | 'night'
  | 'day_discussion'
  | 'day_vote'
  | 'finished';

export type WerewolfWinnerFaction = 'villagers' | 'werewolves' | 'none';

export interface WerewolfPlayer extends GamePlayer {
  readonly seat: number;
  role?: WerewolfRole;
  isEliminated: boolean;
  eliminatedOnDay?: number;
  eliminatedBy?: 'werewolf' | 'vote';
}

export interface WerewolfNightActions {
  werewolfTargets: Record<string, string | 'SKIP'>;
  seerTargetJid?: string | 'SKIP';
  guardianTargetJid?: string | 'SKIP';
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
  players: WerewolfPlayer[];
  nightActions: WerewolfNightActions;
  lastProtectedJid?: string;
  dayVotes: Record<string, string | 'SKIP'>;
  winnerFaction?: WerewolfWinnerFaction;
  winnerJids?: string[];
  lastSummary?: string;
}

export interface WerewolfAction extends BaseGameAction {
  readonly type:
    | 'JOIN'
    | 'START'
    | 'NIGHT_ACTION'
    | 'OPEN_VOTE'
    | 'VOTE'
    | 'STATUS';
  readonly payload?: {
    readonly playerName?: string;
    readonly targetNumber?: number;
    readonly targetJid?: string;
    readonly skip?: boolean;
    readonly choice?: string;
  };
}

export const WEREWOLF_BANNERS = {
  start: 'werewolf/banner-start.jpg',
  night: 'werewolf/phase-night.jpg',
  dawn: 'werewolf/phase-dawn.jpg',
  kill: 'werewolf/event-kill.jpg',
  winVillagers: 'werewolf/win-villagers.jpg',
  winWerewolves: 'werewolf/win-werewolves.jpg',
  roles: {
    werewolf: 'werewolf/role-werewolf.jpg',
    seer: 'werewolf/role-seer.jpg',
    guardian: 'werewolf/role-guardian.jpg',
    villager: 'werewolf/role-villager.jpg',
  },
} as const;

export const WEREWOLF_PHASE_TIMEOUTS_MS = {
  lobby: 300_000,
  night: 45_000,
  day_discussion: 90_000,
  day_vote: 45_000,
} as const;

const ROLE_LABELS: Record<WerewolfRole, string> = {
  werewolf: '🐺 Werewolf',
  seer: '🔮 Seer',
  guardian: '🛡️ Guardian',
  villager: '🏡 Villager',
};

const ROLE_FACTION: Record<WerewolfRole, string> = {
  werewolf: 'Serigala',
  seer: 'Warga Desa',
  guardian: 'Warga Desa',
  villager: 'Warga Desa',
};

export function allocateWerewolfRoles(
  playerCount: number,
  seed: number,
): { roles: WerewolfRole[]; nextSeed: number } {
  const wolfCount =
    playerCount <= 6 ? 1 : playerCount <= 10 ? 2 : Math.max(3, Math.floor(playerCount * 0.25));

  const pool: WerewolfRole[] = [];
  for (let i = 0; i < wolfCount; i++) pool.push('werewolf');
  if (pool.length < playerCount) pool.push('seer');
  if (pool.length < playerCount) pool.push('guardian');
  while (pool.length < playerCount) pool.push('villager');

  const shuffled = shuffleWithSeed(pool, seed);
  return { roles: shuffled.items, nextSeed: shuffled.nextSeed };
}

function getAlivePlayers(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter((p) => !p.isEliminated);
}

function getAliveNightActors(state: WerewolfState): WerewolfPlayer[] {
  return state.players.filter(
    (p) => !p.isEliminated && (p.role === 'werewolf' || p.role === 'seer' || p.role === 'guardian'),
  );
}

function formatAliveRoster(players: readonly WerewolfPlayer[], excludeJids?: ReadonlySet<string>): string {
  const lines = players
    .filter((p) => !p.isEliminated && (!excludeJids || !excludeJids.has(p.jid)))
    .map((p) => `${p.seat}. ${p.name}`);
  return lines.length > 0 ? lines.join('\n') : '(tidak ada)';
}

function formatDeadRoster(players: readonly WerewolfPlayer[]): string {
  const dead = players.filter((p) => p.isEliminated);
  if (dead.length === 0) return '';
  return dead.map((p) => `#${p.seat} ${p.name}`).join(', ');
}

function formatCompactTargets(players: readonly WerewolfPlayer[], excludeJids?: ReadonlySet<string>): string {
  return players
    .filter((p) => !p.isEliminated && (!excludeJids || !excludeJids.has(p.jid)))
    .map((p) => `${p.seat}. ${p.name}`)
    .join(' | ');
}

function checkWinner(state: WerewolfState): Exclude<WerewolfWinnerFaction, 'none'> | null {
  const alive = getAlivePlayers(state);
  const wolves = alive.filter((p) => p.role === 'werewolf').length;
  const villagers = alive.length - wolves;

  if (wolves === 0) return 'villagers';
  if (wolves >= villagers) return 'werewolves';
  return null;
}

function finalizeGame(
  state: WerewolfState,
  faction: Exclude<WerewolfWinnerFaction, 'none'>,
  leadText: string,
): GameActionResult<WerewolfState> {
  state.status = 'finished';
  state.winnerFaction = faction;

  const winnerPlayers = state.players.filter((p) =>
    faction === 'werewolves' ? p.role === 'werewolf' : p.role !== 'werewolf',
  );
  const winnerSet = new Set(winnerPlayers.map((p) => p.jid));

  for (const p of state.players) {
    const isWin = winnerSet.has(p.jid);
    p.score = isWin ? (p.isEliminated ? 120 : 150) : 20;
  }

  const winnerJids = winnerPlayers.map((p) => p.jid);
  state.winnerJids = winnerJids;

  const wolfLines = state.players
    .filter((p) => p.role === 'werewolf')
    .map((p) => `• #${p.seat} ${p.name} (${ROLE_LABELS.werewolf})`)
    .join('\n');
  const villagerLines = state.players
    .filter((p) => p.role !== 'werewolf')
    .map((p) => `• #${p.seat} ${p.name} (${ROLE_LABELS[p.role ?? 'villager']})`)
    .join('\n');

  const headline =
    faction === 'villagers'
      ? '🏆 *KEMENANGAN WARGA DESA!*\nSeluruh Werewolf berhasil disingkirkan. Desa kembali aman saat fajar menyingsing.'
      : '🐺 *KEMENANGAN WEREWOLF!*\nSerigala telah menguasai desa. Tidak ada lagi warga yang mampu melawan.';

  const broadcastMessage = [
    leadText,
    '',
    headline,
    '',
    '*Faksi Serigala:*',
    wolfLines,
    '',
    '*Faksi Warga Desa:*',
    villagerLines,
    '',
    'Gunakan perintah *ww start* untuk ronde baru atau *arcade* untuk melihat leaderboard.',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n')
    .trim();

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    isGameOver: true,
    winnerJids,
    mentions: state.players.map((p) => p.jid),
    bannerAsset: faction === 'villagers' ? WEREWOLF_BANNERS.winVillagers : WEREWOLF_BANNERS.winWerewolves,
    skipBoardRender: true,
    broadcastMessage,
  };
}

function buildNightPromptDms(
  state: WerewolfState,
  includeRoleIntro: boolean,
): Array<{ readonly recipientJid: string; readonly text: string; readonly imageAsset?: string }> {
  const dms: Array<{ readonly recipientJid: string; readonly text: string; readonly imageAsset?: string }> = [];
  const aliveWolves = state.players.filter((p) => !p.isEliminated && p.role === 'werewolf');
  const wolfJidSet = new Set(aliveWolves.map((w) => w.jid));
  const nightSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.night / 1000);

  for (const player of state.players) {
    if (player.isEliminated) continue;
    const role = player.role ?? 'villager';

    if (!includeRoleIntro && role === 'villager') {
      continue;
    }

    const lines: string[] = [];
    if (includeRoleIntro) {
      lines.push(`*PERANMU: ${ROLE_LABELS[role].toUpperCase()}*`);
      lines.push(`Faksi: *${ROLE_FACTION[role]}*`);
      lines.push('');
    }

    if (role === 'werewolf') {
      if (includeRoleIntro) {
        lines.push('Tugasmu: Eliminasi warga setiap malam dan jangan sampai ketahuan saat sidang siang.');
        const partners = aliveWolves.filter((w) => w.jid !== player.jid);
        if (partners.length > 0) {
          lines.push(`Rekan Werewolf: *${partners.map((w) => `#${w.seat} ${w.name}`).join(', ')}*`);
        }
        lines.push('');
      }
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu mangsa (atau `skip`):');
      lines.push(formatCompactTargets(state.players, wolfJidSet));
    } else if (role === 'seer') {
      if (includeRoleIntro) {
        lines.push('Tugasmu: Terawang 1 pemain setiap malam untuk mengetahui apakah dia Werewolf atau bukan.');
        lines.push('');
      }
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu terawang (atau `skip`):');
      lines.push(formatCompactTargets(state.players, new Set([player.jid])));
    } else if (role === 'guardian') {
      if (includeRoleIntro) {
        lines.push('Tugasmu: Lindungi 1 pemain setiap malam dari serangan Werewolf (tidak bisa melindungi orang yang sama 2 malam beruntun).');
        lines.push('');
      }
      const blocked = state.lastProtectedJid ? new Set([state.lastProtectedJid]) : undefined;
      lines.push(`🌙 *Malam ke-${state.day} dimulai (${nightSec} detik).*`);
      lines.push('Balas *angka target* yang ingin kamu lindungi (atau `skip`):');
      lines.push(formatCompactTargets(state.players, blocked));
    } else {
      lines.push('Tugasmu: Amati diskusi di grup dan singkirkan Werewolf lewat voting siang.');
      lines.push('');
      lines.push('🌙 Kamu tidak punya aksi malam. Tunggu pengumuman fajar di grup.');
    }

    dms.push({
      recipientJid: player.jid,
      text: lines.join('\n'),
      imageAsset: includeRoleIntro ? WEREWOLF_BANNERS.roles[role] : undefined,
    });
  }

  return dms;
}

function resolveNightPhase(
  state: WerewolfState,
  extraDms: Array<{ readonly recipientJid: string; readonly text: string; readonly imageAsset?: string }> = [],
): GameActionResult<WerewolfState> {
  const dms = [...extraDms];

  // 1. Resolve Seer inspection
  const seer = state.players.find((p) => !p.isEliminated && p.role === 'seer');
  if (seer && state.nightActions.seerTargetJid && state.nightActions.seerTargetJid !== 'SKIP') {
    const inspected = state.players.find((p) => p.jid === state.nightActions.seerTargetJid);
    if (inspected) {
      const isWolf = inspected.role === 'werewolf';
      dms.push({
        recipientJid: seer.jid,
        text: isWolf
          ? `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* adalah *🐺 WEREWOLF*!`
          : `🔮 *Hasil Terawangan Malam ke-${state.day}:*\n*#${inspected.seat} ${inspected.name}* adalah *🏡 Warga / Non-Werewolf*.`,
      });
    }
  }

  // 2. Resolve Guardian protection
  const guardedJid =
    state.nightActions.guardianTargetJid && state.nightActions.guardianTargetJid !== 'SKIP'
      ? state.nightActions.guardianTargetJid
      : undefined;
  state.lastProtectedJid = guardedJid;

  // 3. Tally Werewolf votes (plurality; tie breaks deterministically via seed)
  const wolfTargetCounts = new Map<string, number>();
  for (const target of Object.values(state.nightActions.werewolfTargets)) {
    if (target === 'SKIP') continue;
    wolfTargetCounts.set(target, (wolfTargetCounts.get(target) ?? 0) + 1);
  }

  let chosenVictimJid: string | undefined;
  let maxWolfVotes = 0;
  const tiedTargets: string[] = [];
  for (const [jid, count] of wolfTargetCounts.entries()) {
    if (count > maxWolfVotes) {
      maxWolfVotes = count;
      tiedTargets.length = 0;
      tiedTargets.push(jid);
    } else if (count === maxWolfVotes) {
      tiedTargets.push(jid);
    }
  }
  if (tiedTargets.length === 1) {
    chosenVictimJid = tiedTargets[0];
  } else if (tiedTargets.length > 1) {
    const shuffled = shuffleWithSeed(tiedTargets, state.seed);
    state.seed = shuffled.nextSeed;
    chosenVictimJid = shuffled.items[0];
  }

  let killedPlayer: WerewolfPlayer | undefined;
  let savedByGuardian = false;

  if (chosenVictimJid) {
    if (guardedJid && chosenVictimJid === guardedJid) {
      savedByGuardian = true;
    } else {
      const target = state.players.find((p) => p.jid === chosenVictimJid && !p.isEliminated);
      if (target) {
        target.isEliminated = true;
        target.eliminatedOnDay = state.day;
        target.eliminatedBy = 'werewolf';
        killedPlayer = target;
      }
    }
  }

  // Reset night actions
  state.nightActions = { werewolfTargets: {}, actedJids: [] };

  const dawnLead = killedPlayer
    ? `🌅 *FAJAR HARI KE-${state.day}*\nMatahari terbit di desa, namun satu warga tak pernah bangun lagi...\n\n🩸 *Korban Semalam:* #${killedPlayer.seat} ${formatPlayerTag(killedPlayer.jid)} (${killedPlayer.name}) — *${ROLE_LABELS[killedPlayer.role ?? 'villager']}*`
    : savedByGuardian
      ? `🌅 *FAJAR HARI KE-${state.day}*\nDesa terbangun dengan tenang. Tidak ada korban semalam — seseorang berhasil diselamatkan dari bahaya!`
      : `🌅 *FAJAR HARI KE-${state.day}*\nDesa terbangun dengan tenang. Tidak ada korban semalam.`;

  const winner = checkWinner(state);
  if (winner) {
    const finalRes = finalizeGame(state, winner, dawnLead);
    return {
      ...finalRes,
      directMessages: dms.length > 0 ? dms : undefined,
    };
  }

  // Transition to day discussion
  state.status = 'day_discussion';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.day_discussion;
  state.dayVotes = {};

  const alive = getAlivePlayers(state);
  const deadLine = formatDeadRoster(state.players);
  const discussionSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.day_discussion / 1000);

  const broadcastMessage = [
    dawnLead,
    '',
    `*Warga Hidup (${alive.length}/${state.players.length}):*`,
    formatAliveRoster(state.players),
    deadLine ? `\n☠️ *Gugur:* ${deadLine}` : '',
    '',
    `⏳ Waktu diskusi *${discussionSec} detik*. Ketik \`ww vote\` (dengan prefix bot) kapan saja untuk langsung membuka voting.`,
  ]
    .filter(Boolean)
    .join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: killedPlayer ? WEREWOLF_BANNERS.kill : WEREWOLF_BANNERS.dawn,
    skipBoardRender: true,
    directMessages: dms.length > 0 ? dms : undefined,
    mentions: killedPlayer ? [killedPlayer.jid] : undefined,
    broadcastMessage,
  };
}

function openDayVotePhase(state: WerewolfState): GameActionResult<WerewolfState> {
  state.status = 'day_vote';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.day_vote;
  state.dayVotes = {};

  const alive = getAlivePlayers(state);
  const voteSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.day_vote / 1000);

  const broadcastMessage = [
    `⚖️ *SIDANG VOTING — HARI KE-${state.day}*`,
    `Waktu voting *${voteSec} detik*. Pilih siapa yang dicurigai sebagai Werewolf!`,
    '',
    `*Daftar Target (${alive.length} hidup):*`,
    formatAliveRoster(state.players),
    '',
    'Cara vote: ketik `vote <angka>` atau `ww vote <angka>` (ketik `vote skip` untuk abstain).',
  ].join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    skipBoardRender: true,
    broadcastMessage,
  };
}

function resolveDayVotePhase(state: WerewolfState): GameActionResult<WerewolfState> {
  const counts = new Map<string, number>();
  let skipCount = 0;

  for (const target of Object.values(state.dayVotes)) {
    if (target === 'SKIP') {
      skipCount++;
    } else {
      counts.set(target, (counts.get(target) ?? 0) + 1);
    }
  }

  let topTargetJid: string | undefined;
  let topCount = 0;
  let isTie = false;

  for (const [jid, count] of counts.entries()) {
    if (count > topCount) {
      topCount = count;
      topTargetJid = jid;
      isTie = false;
    } else if (count === topCount) {
      isTie = true;
    }
  }

  let executedPlayer: WerewolfPlayer | undefined;
  if (topTargetJid && !isTie && topCount > skipCount) {
    const p = state.players.find((pl) => pl.jid === topTargetJid && !pl.isEliminated);
    if (p) {
      p.isEliminated = true;
      p.eliminatedOnDay = state.day;
      p.eliminatedBy = 'vote';
      executedPlayer = p;
    }
  }

  const voteLead = executedPlayer
    ? `⚖️ *HASIL SIDANG HARI KE-${state.day}*\nWarga sepakat mengasingkan *#${executedPlayer.seat} ${formatPlayerTag(executedPlayer.jid)}* (${executedPlayer.name}) dengan *${topCount} suara*.\n\nPeran aslinya: *${ROLE_LABELS[executedPlayer.role ?? 'villager']}*`
    : `⚖️ *HASIL SIDANG HARI KE-${state.day}*\nSuara seri atau mayoritas memilih skip. Tidak ada warga yang dieksekusi hari ini.`;

  const winner = checkWinner(state);
  if (winner) {
    return finalizeGame(state, winner, voteLead);
  }

  // Advance to next night
  state.day += 1;
  state.status = 'night';
  state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.night;
  state.nightActions = { werewolfTargets: {}, actedJids: [] };
  state.dayVotes = {};

  const nightSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.night / 1000);
  const dms = buildNightPromptDms(state, false);
  const alive = getAlivePlayers(state);

  const broadcastMessage = [
    voteLead,
    '',
    `🌙 *MALAM KE-${state.day} TIBA* (${alive.length} warga tersisa)`,
    'Desa kembali terlelap dalam gelap...',
    `🐺 Werewolf, 🔮 Seer, dan 🛡️ Guardian — silakan cek DM kalian! (*${nightSec} detik*)`,
  ].join('\n');

  state.lastSummary = broadcastMessage;

  return {
    success: true,
    state,
    bannerAsset: WEREWOLF_BANNERS.night,
    skipBoardRender: true,
    directMessages: dms,
    mentions: executedPlayer ? [executedPlayer.jid] : undefined,
    broadcastMessage,
  };
}

function findTargetPlayer(
  state: WerewolfState,
  payload?: WerewolfAction['payload'],
): WerewolfPlayer | undefined {
  if (typeof payload?.targetNumber === 'number' && Number.isInteger(payload.targetNumber)) {
    return state.players.find((p) => p.seat === payload.targetNumber);
  }
  if (payload?.targetJid) {
    return state.players.find((p) => p.jid === payload.targetJid);
  }
  if (payload?.choice) {
    const num = Number.parseInt(payload.choice.trim(), 10);
    if (Number.isInteger(num)) {
      return state.players.find((p) => p.seat === num);
    }
  }
  return undefined;
}

export function buildWerewolfLobbyBroadcast(state: WerewolfState): string {
  return [
    '🐺 *WEREWOLF — LOBI DIBUKA!*',
    'Para warga mulai berkumpul di desa sebelum malam pertama turun.',
    '',
    `*Pemain (${state.players.length}/20):*`,
    formatAliveRoster(state.players),
    '',
    '• Ketik `join` (atau perintah *ww join*) untuk bergabung.',
    '• Minimal *4 pemain* (ideal 5–12). Host jalankan *ww start* untuk memulai!',
  ].join('\n');
}

export class WerewolfEngine implements GameEngine<WerewolfState, WerewolfAction> {
  public readonly gameType = 'werewolf';
  public readonly displayName = 'Werewolf';
  public readonly category = 'party' as const;
  public readonly minPlayers = 4;
  public readonly maxPlayers = 20;
  public readonly defaultTurnTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.night;

  public createInitialState(options: {
    gameId: string;
    groupJid: string;
    host: GamePlayer;
    wagerAmount?: number;
    customConfig?: Record<string, unknown>;
  }): WerewolfState {
    const seed = resolveInitialSeed(options.customConfig, options.gameId);
    const hostPlayer: WerewolfPlayer = {
      ...options.host,
      seat: 1,
      isEliminated: false,
      score: 0,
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
      players: [hostPlayer],
      nightActions: { werewolfTargets: {}, actedJids: [] },
      dayVotes: {},
    };
  }

  public processAction(
    inputState: WerewolfState,
    action: WerewolfAction,
  ): GameActionResult<WerewolfState> {
    const state = cloneState(inputState);

    if (action.type === 'STATUS') {
      const alive = getAlivePlayers(state);
      const deadLine = formatDeadRoster(state.players);
      const bannerAsset =
        state.status === 'lobby'
          ? WEREWOLF_BANNERS.start
          : state.status === 'night'
            ? WEREWOLF_BANNERS.night
            : state.status === 'finished'
              ? state.winnerFaction === 'werewolves'
                ? WEREWOLF_BANNERS.winWerewolves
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

    // 1. JOIN (Lobby)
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
        joinedAt: Date.now(),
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

    // 2. START (Lobby -> Night 1)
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
      state.players.forEach((p, idx) => {
        p.role = allocated.roles[idx];
      });

      state.status = 'night';
      state.day = 1;
      state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.night;
      state.nightActions = { werewolfTargets: {}, actedJids: [] };
      state.dayVotes = {};

      const dms = buildNightPromptDms(state, true);
      const wolfCount = state.players.filter((p) => p.role === 'werewolf').length;
      const nightSec = Math.round(WEREWOLF_PHASE_TIMEOUTS_MS.night / 1000);

      const broadcastMessage = [
        `🌙 *MALAM KE-1 DIMULAI!*`,
        `Sebanyak *${state.players.length} pemain* memasuki desa (*${wolfCount} Werewolf*, *1 Seer*, *1 Guardian*, *${state.players.length - wolfCount - 2} Villager*).`,
        '',
        '📩 Peran rahasia sudah dikirim lewat *DM pribadi* masing-masing.',
        `🐺 Werewolf, 🔮 Seer, dan 🛡️ Guardian — silakan balas target kalian di DM (*${nightSec} detik*)!`,
      ].join('\n');

      state.lastSummary = broadcastMessage;

      return {
        success: true,
        state,
        bannerAsset: WEREWOLF_BANNERS.night,
        skipBoardRender: true,
        directMessages: dms,
        mentions: state.players.map((p) => p.jid),
        broadcastMessage,
      };
    }

    // 3. NIGHT_ACTION (DM secret action during Night)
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
      if (role !== 'werewolf' && role !== 'seer' && role !== 'guardian') {
        return {
          success: false,
          error: 'Villager tidak memiliki aksi malam. Tunggu fajar di grup.',
          state,
          skipBoardRender: true,
        };
      }

      let confirmText = '';

      if (action.payload?.skip) {
        if (role === 'werewolf') {
          state.nightActions.werewolfTargets[actor.jid] = 'SKIP';
          confirmText = '✅ Kamu memilih *tidak memangsa* malam ini.';
        } else if (role === 'seer') {
          state.nightActions.seerTargetJid = 'SKIP';
          confirmText = '✅ Kamu memilih *skip* terawangan malam ini.';
        } else {
          state.nightActions.guardianTargetJid = 'SKIP';
          confirmText = '✅ Kamu memilih *skip* perlindungan malam ini.';
        }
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

        if (role === 'werewolf') {
          if (target.role === 'werewolf') {
            return {
              success: false,
              error: 'Kamu tidak bisa memangsa sesama Werewolf!',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.werewolfTargets[actor.jid] = target.jid;
          confirmText = `🐺 Target malam dipilih: *#${target.seat} ${target.name}*. Menunggu pemain lain...`;
        } else if (role === 'seer') {
          if (target.jid === actor.jid) {
            return {
              success: false,
              error: 'Kamu tidak bisa menerawang dirimu sendiri.',
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.seerTargetJid = target.jid;
          confirmText = `🔮 Kamu memilih menerawang *#${target.seat} ${target.name}*. Hasil akan keluar saat fajar.`;
        } else {
          if (state.lastProtectedJid && target.jid === state.lastProtectedJid) {
            return {
              success: false,
              error: `Kamu tidak bisa melindungi *#${target.seat} ${target.name}* dua malam berturut-turut! Pilih pemain lain.`,
              state,
              skipBoardRender: true,
            };
          }
          state.nightActions.guardianTargetJid = target.jid;
          confirmText = `🛡️ Kamu melindungi *#${target.seat} ${target.name}* malam ini. Menunggu pemain lain...`;
        }
      }

      if (!state.nightActions.actedJids.includes(actor.jid)) {
        state.nightActions.actedJids.push(actor.jid);
      }

      const confirmDm = { recipientJid: actor.jid, text: confirmText };

      // Check if all alive night actors have submitted their action
      const requiredActors = getAliveNightActors(state);
      const allActed = requiredActors.every((p) => state.nightActions.actedJids.includes(p.jid));

      if (allActed) {
        return resolveNightPhase(state, [confirmDm]);
      }

      return {
        success: true,
        state,
        skipBoardRender: true,
        directMessages: [confirmDm],
        broadcastMessage: '',
      };
    }

    // 4. OPEN_VOTE (Day Discussion -> Day Vote)
    if (action.type === 'OPEN_VOTE') {
      if (state.status !== 'day_discussion') {
        return {
          success: false,
          error: 'Voting hanya bisa dibuka saat fase diskusi siang.',
          state,
          skipBoardRender: true,
        };
      }
      const actor = state.players.find((p) => p.jid === action.playerJid && !p.isEliminated);
      if (!actor && action.playerJid !== state.hostJid) {
        return {
          success: false,
          error: 'Hanya pemain yang masih hidup yang dapat membuka voting.',
          state,
          skipBoardRender: true,
        };
      }
      return openDayVotePhase(state);
    }

    // 5. VOTE (Day Discussion or Day Vote)
    if (action.type === 'VOTE') {
      if (state.status === 'day_discussion') {
        const hasTarget =
          action.payload?.skip ||
          action.payload?.targetNumber !== undefined ||
          Boolean(action.payload?.targetJid) ||
          Boolean(action.payload?.choice);
        if (!hasTarget) {
          return openDayVotePhase(state);
        }
        state.status = 'day_vote';
        state.phaseTimeoutMs = WEREWOLF_PHASE_TIMEOUTS_MS.day_vote;
        state.dayVotes = {};
      }

      if (state.status !== 'day_vote') {
        return {
          success: false,
          error: 'Saat ini bukan fase voting.',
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

      let voteSummary = '';
      if (action.payload?.skip || action.payload?.choice?.toLowerCase() === 'skip') {
        state.dayVotes[voter.jid] = 'SKIP';
        voteSummary = `🗳️ *${voter.name}* memilih *SKIP*.`;
      } else {
        const target = findTargetPlayer(state, action.payload);
        if (!target || target.isEliminated) {
          return {
            success: false,
            error: 'Target vote tidak valid atau sudah gugur. Gunakan nomor pemain hidup (misal: `vote 2` atau `vote skip`).',
            state,
            skipBoardRender: true,
          };
        }
        state.dayVotes[voter.jid] = target.jid;
        voteSummary = `🗳️ *${voter.name}* memilih *#${target.seat} ${target.name}*.`;
      }

      const alive = getAlivePlayers(state);
      const votedCount = Object.keys(state.dayVotes).length;

      if (votedCount >= alive.length) {
        return resolveDayVotePhase(state);
      }

      return {
        success: true,
        state,
        skipBoardRender: true,
        broadcastMessage: `${voteSummary} (*${votedCount}/${alive.length}* suara masuk)`,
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

    if (state.status === 'night') {
      return resolveNightPhase(state);
    }

    if (state.status === 'day_discussion') {
      return openDayVotePhase(state);
    }

    if (state.status === 'day_vote') {
      return resolveDayVotePhase(state);
    }

    return {
      success: false,
      state,
      skipBoardRender: true,
    };
  }
}
