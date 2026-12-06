// ============================================================================
// ALLYBOT 10-MINIGAME ARCADE SERVICE (SESSION MANAGER, DM ROUTER, TIMERS & DB)
// Coordinates Pure TypeScript GameEngines with SQLite 3, Timers, Vela Escrow & Satori PNGs
// ============================================================================

import path from 'node:path';
import { initSqliteDatabase, type DatabaseInstance } from '../../storage-helpers.js';
import {
  type ArcadeGameType,
  type BaseGameAction,
  type GameActionResult,
  type GameEngine,
  type GamePlayer,
  WEREWOLF_BANNERS,
  buildWerewolfLobbyBroadcast,
  createArcadeEngineRegistry,
} from './arcade-engines.js';
import { renderArcadeGameStatePng } from './arcade-renderer.js';
import { VelaEscrowManager } from '../games/core/vela-escrow.js';
import type { WhatsAppPort } from '../../framework/contracts.js';

export interface ActiveArcadeSession {
  readonly gameId: string;
  readonly groupJid: string;
  readonly gameType: ArcadeGameType;
  readonly hostJid: string;
  state: any;
  createdAt: number;
  updatedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface ArcadeDispatchOutput {
  readonly handled: boolean;
  readonly groupJid?: string;
  readonly gameType?: ArcadeGameType;
  readonly result?: GameActionResult<any>;
  readonly boardPng?: Buffer;
}

export interface ArcadeLeaderboardEntry {
  readonly userJid: string;
  readonly displayName: string;
  readonly totalGames: number;
  readonly totalWins: number;
  readonly totalScore: number;
  readonly updatedAt: number;
}

export function normalizeWhatsAppUserJid(rawJid: string): string {
  const trimmed = (rawJid || '').trim();
  if (!trimmed) return '';
  if (trimmed.endsWith('@g.us')) return trimmed;
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) {
    const userPart = trimmed.split(':')[0] ?? trimmed;
    return `${userPart}@s.whatsapp.net`;
  }
  const rawUser = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1) || 's.whatsapp.net';
  const userPart = rawUser.split(':')[0] ?? rawUser;
  return `${userPart}@${domain}`;
}

export class ArcadeService {
  public readonly name = 'arcade';
  private readonly engines = createArcadeEngineRegistry();
  private readonly sessions = new Map<string, ActiveArcadeSession>();
  private readonly playerGroupIndex = new Map<string, string>();
  private readonly memoryStats = new Map<string, ArcadeLeaderboardEntry>();
  private db: DatabaseInstance | null = null;
  private readonly dbPath: string;
  private readonly enableAutoTimers: boolean;
  private readonly escrowManager?: VelaEscrowManager;
  public whatsapp?: WhatsAppPort;
  private onTimeoutBroadcast?: (
    groupJid: string,
    output: ArcadeDispatchOutput,
  ) => Promise<void>;
  private identityAliasResolver?: (jid: string) => string[];

  constructor(options?: {
    dbPath?: string;
    enableAutoTimers?: boolean;
    escrowManager?: VelaEscrowManager;
    whatsapp?: WhatsAppPort;
    onTimeoutBroadcast?: (groupJid: string, output: ArcadeDispatchOutput) => Promise<void>;
  }) {
    this.dbPath = options?.dbPath ?? path.join(process.cwd(), 'data', 'allybot-arcade.sqlite');
    this.enableAutoTimers = options?.enableAutoTimers ?? false;
    this.escrowManager = options?.escrowManager;
    this.whatsapp = options?.whatsapp;
    this.onTimeoutBroadcast = options?.onTimeoutBroadcast;
  }

  private ensureDb(): DatabaseInstance | null {
    if (this.db) return this.db;
    try {
      const db = initSqliteDatabase(this.dbPath);
      db.exec(`
        CREATE TABLE IF NOT EXISTS arcade_player_stats (
          user_jid TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          total_games INTEGER NOT NULL DEFAULT 0,
          total_wins INTEGER NOT NULL DEFAULT 0,
          total_score INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS arcade_match_history (
          game_id TEXT PRIMARY KEY,
          group_jid TEXT NOT NULL,
          game_type TEXT NOT NULL,
          winner_jids TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
      this.db = db;
      return db;
    } catch {
      return null;
    }
  }

  public setTimeoutBroadcastHandler(
    handler: (groupJid: string, output: ArcadeDispatchOutput) => Promise<void>,
  ): void {
    this.onTimeoutBroadcast = handler;
  }

  public setIdentityAliasResolver(resolver: (jid: string) => string[]): void {
    this.identityAliasResolver = resolver;
  }

  private collectIdentityKeys(rawJid: string): string[] {
    const keys = new Set<string>();
    const push = (j: string) => {
      const trimmed = (j || '').trim();
      if (!trimmed) return;
      keys.add(trimmed);
      const norm = normalizeWhatsAppUserJid(trimmed);
      if (norm) keys.add(norm);
    };
    push(rawJid);
    if (this.identityAliasResolver) {
      for (const alias of this.identityAliasResolver(rawJid)) {
        push(alias);
      }
    }
    return [...keys];
  }

  public resolveSessionPlayerJid(session: ActiveArcadeSession, rawSenderJid: string): string {
    const candidates = new Set(this.collectIdentityKeys(rawSenderJid));
    const s = session.state;
    const jids: string[] = [];
    if (Array.isArray(s?.players)) {
      for (const p of s.players) {
        if (p?.jid) jids.push(p.jid);
      }
    } else if (s?.players && typeof s.players === 'object') {
      for (const k of Object.keys(s.players)) {
        jids.push(k);
      }
    }
    if (Array.isArray(s?.seats)) {
      for (const seat of s.seats) {
        if (seat?.player?.jid) jids.push(seat.player.jid);
      }
    }
    if (typeof s?.hostJid === 'string') {
      jids.push(s.hostJid);
    }

    for (const storedJid of jids) {
      if (candidates.has(storedJid) || candidates.has(normalizeWhatsAppUserJid(storedJid))) {
        return storedJid;
      }
      if (this.identityAliasResolver) {
        for (const alias of this.identityAliasResolver(storedJid)) {
          if (candidates.has(alias) || candidates.has(normalizeWhatsAppUserJid(alias))) {
            return storedJid;
          }
        }
      }
    }
    return normalizeWhatsAppUserJid(rawSenderJid);
  }

  public getEngine<K extends ArcadeGameType>(gameType: K): GameEngine<any, BaseGameAction> {
    return this.engines[gameType];
  }

  public getActiveSession(groupJid: string): ActiveArcadeSession | undefined {
    return this.sessions.get(groupJid);
  }

  public getActiveSessionForPlayerDm(playerJid: string): ActiveArcadeSession | undefined {
    for (const key of this.collectIdentityKeys(playerJid)) {
      const groupJid = this.playerGroupIndex.get(key);
      if (groupJid) {
        const session = this.sessions.get(groupJid);
        if (session) return session;
      }
    }
    return undefined;
  }

  private indexSessionPlayers(session: ActiveArcadeSession): void {
    const s = session.state;
    const jids = new Set<string>();
    if (s?.host?.jid) jids.add(normalizeWhatsAppUserJid(s.host.jid));
    if (typeof s?.hostJid === 'string') jids.add(normalizeWhatsAppUserJid(s.hostJid));
    if (Array.isArray(s?.players)) {
      for (const p of s.players) {
        if (p?.jid) jids.add(normalizeWhatsAppUserJid(p.jid));
      }
    } else if (s?.players && typeof s.players === 'object') {
      for (const k of Object.keys(s.players)) {
        jids.add(normalizeWhatsAppUserJid(k));
      }
    }
    if (Array.isArray(s?.seats)) {
      for (const seat of s.seats) {
        if (seat?.player?.jid) jids.add(normalizeWhatsAppUserJid(seat.player.jid));
      }
    }
    for (const jid of jids) {
      for (const key of this.collectIdentityKeys(jid)) {
        this.playerGroupIndex.set(key, session.groupJid);
      }
    }
  }

  private clearSessionPlayerIndex(groupJid: string): void {
    for (const [key, gJid] of this.playerGroupIndex.entries()) {
      if (gJid === groupJid) this.playerGroupIndex.delete(key);
    }
  }

  private clearSessionTimer(session: ActiveArcadeSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
  }

  private scheduleSessionTimerIfNeeded(session: ActiveArcadeSession): void {
    this.clearSessionTimer(session);
    if (!this.enableAutoTimers) return;

    const engine = this.engines[session.gameType];
    const timeoutMs =
      session.gameType === 'hot_potato' &&
      session.state?.status === 'playing' &&
      typeof session.state?.fuseDurationMs === 'number'
        ? session.state.fuseDurationMs
        : typeof session.state?.phaseTimeoutMs === 'number' && session.state.phaseTimeoutMs > 0
          ? session.state.phaseTimeoutMs
          : engine.defaultTurnTimeoutMs;

    session.timer = setTimeout(async () => {
      const out = await this.triggerTurnTimeout(session.groupJid);
      if (out.handled && this.onTimeoutBroadcast) {
        await this.onTimeoutBroadcast(session.groupJid, out).catch(() => undefined);
      }
    }, timeoutMs);
  }

  private async recordFinishedMatch(session: ActiveArcadeSession, winnerJids: string[]): Promise<void> {
    const db = this.ensureDb();
    const now = Date.now();
    const s = session.state;
    const engine = this.engines[session.gameType];

    // Settle Vela escrow payout if active
    if (this.escrowManager && winnerJids.length > 0) {
      try {
        await this.escrowManager.settlePayout({
          gameId: session.gameId,
          winnerJids,
          gameLabel: engine.displayName,
        });
      } catch {
        // Log & proceed
      }
    }

    const participantList: GamePlayer[] = [];
    if (Array.isArray(s?.players)) {
      participantList.push(...s.players);
    } else if (s?.players && typeof s.players === 'object') {
      participantList.push(...(Object.values(s.players) as GamePlayer[]));
    } else if (Array.isArray(s?.seats)) {
      participantList.push(...s.seats.map((st: any) => st.player).filter(Boolean));
    }

    const winnersSet = new Set(winnerJids.map(normalizeWhatsAppUserJid));

    for (const p of participantList) {
      const uJid = normalizeWhatsAppUserJid(p.jid);
      if (!uJid) continue;
      const isWinner = winnersSet.has(uJid);
      const deltaScore = Math.max(0, p.score ?? (isWinner ? 100 : 10));

      if (db) {
        const existing = db
          .prepare('SELECT user_jid, display_name, total_games, total_wins, total_score FROM arcade_player_stats WHERE user_jid = ?')
          .get(uJid) as any;

        if (!existing) {
          db.prepare(
            `INSERT INTO arcade_player_stats (user_jid, display_name, total_games, total_wins, total_score, updated_at)
             VALUES (?, ?, 1, ?, ?, ?)`
          ).run(uJid, p.name || 'Pemain', isWinner ? 1 : 0, deltaScore, now);
        } else {
          db.prepare(
            `UPDATE arcade_player_stats
             SET display_name = ?,
                 total_games = total_games + 1,
                 total_wins = total_wins + ?,
                 total_score = total_score + ?,
                 updated_at = ?
             WHERE user_jid = ?`
          ).run(p.name || existing.display_name, isWinner ? 1 : 0, deltaScore, now, uJid);
        }
      } else {
        const prev = this.memoryStats.get(uJid);
        this.memoryStats.set(uJid, {
          userJid: uJid,
          displayName: p.name || prev?.displayName || 'Pemain',
          totalGames: (prev?.totalGames ?? 0) + 1,
          totalWins: (prev?.totalWins ?? 0) + (isWinner ? 1 : 0),
          totalScore: (prev?.totalScore ?? 0) + deltaScore,
          updatedAt: now,
        });
      }
    }

    if (db) {
      db.prepare(
        `INSERT OR REPLACE INTO arcade_match_history (game_id, group_jid, game_type, winner_jids, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(session.gameId, session.groupJid, session.gameType, JSON.stringify(winnerJids), now);
    }
  }

  public async startGame(params: {
    groupJid: string;
    gameType: ArcadeGameType;
    hostJid: string;
    hostName: string;
    wagerAmount?: number;
    customConfig?: Record<string, unknown>;
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const existing = this.sessions.get(params.groupJid);
    if (existing) {
      return {
        handled: true,
        groupJid: params.groupJid,
        gameType: existing.gameType,
        result: {
          success: false,
          error: `Masih ada sesi *${this.engines[existing.gameType].displayName}* yang aktif di grup ini!`,
          state: existing.state,
        },
      };
    }

    const hostJid = normalizeWhatsAppUserJid(params.hostJid);
    const engine = this.engines[params.gameType];
    const gameId = `${params.gameType.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;

    // Hold wager if Vela Escrow is active
    if (this.escrowManager && params.wagerAmount && params.wagerAmount > 0) {
      try {
        await this.escrowManager.holdWager({
          gameId,
          groupJid: params.groupJid,
          playerJid: hostJid,
          amount: params.wagerAmount,
          gameLabel: engine.displayName,
        });
      } catch (err: any) {
        return {
          handled: true,
          groupJid: params.groupJid,
          gameType: params.gameType,
          result: {
            success: false,
            error: err.message || 'Gagal mengunci taruhan Vela.',
            state: null,
          },
        };
      }
    }

    const initialState = engine.createInitialState({
      gameId,
      groupJid: params.groupJid,
      host: {
        jid: hostJid,
        name: params.hostName,
        score: 0,
        wounds: 0,
        isEliminated: false,
        joinedAt: Date.now(),
      },
      wagerAmount: params.wagerAmount,
      customConfig: params.customConfig,
    });

    const session: ActiveArcadeSession = {
      gameId,
      groupJid: params.groupJid,
      gameType: params.gameType,
      hostJid,
      state: initialState,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      timer: null,
    };

    const isImmediateComplete =
      initialState.status === 'completed' || initialState.status === 'finished';

    if (!isImmediateComplete) {
      this.sessions.set(params.groupJid, session);
      this.indexSessionPlayers(session);
      this.scheduleSessionTimerIfNeeded(session);
    } else {
      await this.recordFinishedMatch(session, (initialState as any).winnerJids ?? [hostJid]);
    }

    const skipRender = params.gameType === 'werewolf';
    const boardPng =
      !skipRender && params.renderPng !== false
        ? await renderArcadeGameStatePng(params.gameType, initialState, this.whatsapp)
        : undefined;

    return {
      handled: true,
      groupJid: params.groupJid,
      gameType: params.gameType,
      boardPng,
      result: {
        success: true,
        state: initialState,
        isGameOver: isImmediateComplete,
        winnerJids: (initialState as any).winnerJids ?? (isImmediateComplete ? [hostJid] : []),
        mentions: [hostJid],
        bannerAsset: params.gameType === 'werewolf' ? WEREWOLF_BANNERS.start : undefined,
        skipBoardRender: skipRender || undefined,
        broadcastMessage:
          params.gameType === 'werewolf'
            ? buildWerewolfLobbyBroadcast(initialState as any)
            : `🎮 *${engine.displayName}* berhasil disiapkan!`,
      },
    };
  }

  public async dispatchAction(params: {
    groupJid: string;
    action: BaseGameAction;
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const session = this.sessions.get(params.groupJid);
    if (!session) {
      return { handled: false };
    }

    const engine = this.engines[session.gameType];
    const resolvedPlayerJid = this.resolveSessionPlayerJid(session, params.action.playerJid);
    const normalizedAction: BaseGameAction = {
      ...params.action,
      playerJid: resolvedPlayerJid,
    };

    // Hold wager if action is JOIN and wagerAmount > 0
    if (
      normalizedAction.type === 'JOIN' &&
      this.escrowManager &&
      session.state?.wagerAmount &&
      session.state.wagerAmount > 0
    ) {
      try {
        await this.escrowManager.holdWager({
          gameId: session.gameId,
          groupJid: params.groupJid,
          playerJid: normalizedAction.playerJid,
          amount: session.state.wagerAmount,
          gameLabel: engine.displayName,
        });
      } catch (err: any) {
        return {
          handled: true,
          groupJid: params.groupJid,
          gameType: session.gameType,
          result: {
            success: false,
            error: err.message || 'Gagal mengunci taruhan Vela pemain.',
            state: session.state,
          },
        };
      }
    }

    const res = engine.processAction(session.state, normalizedAction as any);
    session.state = res.state;
    session.updatedAt = Date.now();
    this.indexSessionPlayers(session);

    if (res.isGameOver) {
      this.clearSessionTimer(session);
      this.sessions.delete(params.groupJid);
      this.clearSessionPlayerIndex(params.groupJid);
      await this.recordFinishedMatch(session, res.winnerJids ?? []);
    } else if (res.success) {
      this.scheduleSessionTimerIfNeeded(session);
    }

    const skipRender = session.gameType === 'werewolf' || res.skipBoardRender === true;
    const boardPng =
      !skipRender && res.success && params.renderPng !== false
        ? await renderArcadeGameStatePng(session.gameType, session.state, this.whatsapp)
        : undefined;

    return {
      handled: true,
      groupJid: params.groupJid,
      gameType: session.gameType,
      result: res,
      boardPng,
    };
  }

  public async dispatchDirectMessageAction(params: {
    senderJid: string;
    text: string;
    mentionedJids?: string[];
    renderPng?: boolean;
  }): Promise<ArcadeDispatchOutput> {
    const session = this.getActiveSessionForPlayerDm(params.senderJid);
    if (!session) {
      return { handled: false };
    }

    const clean = params.text.trim();
    const resolvedPlayerJid = this.resolveSessionPlayerJid(session, params.senderJid);

    // 1. LMS Quiz secret DM answer: "A" | "B" | "C" | "D" or "!lms A" / ".lms A"
    if (session.gameType === 'lms_quiz' && session.state.status === 'question_open') {
      const m = clean.match(/^(?:[!./?]?(?:lms|jawab|answer)\s+)?([A-Da-d])$/);
      if (m) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'ANSWER',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { choice: m[1].toUpperCase() },
          },
        });
      }
    }

    // 2. Cash & Guns secret DM aim: "aim @target click|bang"
    if (session.gameType === 'cash_and_guns' && session.state.status === 'aiming') {
      const m = clean.match(/^(?:!?aim|bidik|tembak)\s+(?:@?(\d+))?\s*(click|bang)$/i);
      if (m) {
        let targetJid = '';
        if (params.mentionedJids?.[0]) {
          targetJid = this.resolveSessionPlayerJid(session, params.mentionedJids[0]);
        } else if (m[1]) {
          const digits = m[1];
          const players: GamePlayer[] = Array.isArray(session.state?.players) ? session.state.players : [];
          // Prefer exact match via alias resolution across both `@s.whatsapp.net` and `@lid`
          const matchedPlayer = players.find((p) => {
            const keys = this.collectIdentityKeys(p.jid);
            return keys.some((k) => k.split('@')[0] === digits);
          });
          targetJid = matchedPlayer
            ? matchedPlayer.jid
            : this.resolveSessionPlayerJid(session, `${digits}@s.whatsapp.net`);
        }
        const bullet = m[2].toUpperCase() as 'CLICK' | 'BANG';
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: params.renderPng,
          action: {
            type: 'AIM',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetJid, bullet },
          },
        });
      }
    }

    // 3. Werewolf secret DM night action: "<num>" | "kill <num>" | "terawang <num>" | "lindungi <num>" | "skip"
    if (session.gameType === 'werewolf' && session.state.status === 'night') {
      if (/^(?:[!./?]?(?:ww|werewolf)\s+)?(?:skip|lewat)$/i.test(clean)) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { skip: true },
          },
        });
      }
      const m = clean.match(
        /^(?:(?:[!./?]?(?:ww|werewolf)\s+)?(?:kill|bunuh|mangsa|seer|terawang|cek|guard|lindungi|lindung|protect)\s+)?#?(\d{1,2})$/i,
      );
      if (m) {
        return await this.dispatchAction({
          groupJid: session.groupJid,
          renderPng: false,
          action: {
            type: 'NIGHT_ACTION',
            playerJid: resolvedPlayerJid,
            isDirectMessage: true,
            payload: { targetNumber: Number.parseInt(m[1], 10) },
          },
        });
      }
    }

    return { handled: false };
  }

  public async triggerTurnTimeout(
    groupJid: string,
    renderPng = true,
  ): Promise<ArcadeDispatchOutput> {
    const session = this.sessions.get(groupJid);
    if (!session) return { handled: false };

    this.clearSessionTimer(session);
    const engine = this.engines[session.gameType];
    const res = engine.handleTurnTimeout(session.state);
    session.state = res.state;
    session.updatedAt = Date.now();

    if (res.isGameOver) {
      this.sessions.delete(groupJid);
      this.clearSessionPlayerIndex(groupJid);
      await this.recordFinishedMatch(session, res.winnerJids ?? []);
    } else if (res.success) {
      this.scheduleSessionTimerIfNeeded(session);
    }

    const skipRender = session.gameType === 'werewolf' || res.skipBoardRender === true;
    const boardPng =
      !skipRender && res.success && renderPng
        ? await renderArcadeGameStatePng(session.gameType, session.state, this.whatsapp)
        : undefined;

    return {
      handled: true,
      groupJid,
      gameType: session.gameType,
      result: res,
      boardPng,
    };
  }

  public async cancelSession(groupJid: string, reason = 'Permainan dibatalkan'): Promise<boolean> {
    const session = this.sessions.get(groupJid);
    if (!session) return false;
    this.clearSessionTimer(session);
    this.sessions.delete(groupJid);
    this.clearSessionPlayerIndex(groupJid);

    // Refund wagers if active
    if (this.escrowManager) {
      try {
        await this.escrowManager.refundAll(session.gameId, reason);
      } catch {
        // ignore
      }
    }

    return true;
  }

  public getLeaderboard(limit = 10): ArcadeLeaderboardEntry[] {
    const db = this.ensureDb();
    if (db) {
      const rows = db
        .prepare(
          `SELECT user_jid, display_name, total_games, total_wins, total_score, updated_at
           FROM arcade_player_stats
           ORDER BY total_score DESC, total_wins DESC
           LIMIT ?`,
        )
        .all(limit) as any[];

      return rows.map((r) => ({
        userJid: r.user_jid,
        displayName: r.display_name,
        totalGames: Number(r.total_games),
        totalWins: Number(r.total_wins),
        totalScore: Number(r.total_score),
        updatedAt: Number(r.updated_at),
      }));
    }

    return Array.from(this.memoryStats.values())
      .sort((a, b) => b.totalScore - a.totalScore || b.totalWins - a.totalWins)
      .slice(0, limit);
  }

  public shutdown(): void {
    for (const session of this.sessions.values()) {
      this.clearSessionTimer(session);
    }
    this.sessions.clear();
    this.playerGroupIndex.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}
