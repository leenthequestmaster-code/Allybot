/**
 * Router contract tests for the arcade plugin.
 *
 * These drive the REAL `createArcadePlugin` command/event handlers (default router config) on top of the
 * REAL engines + `ArcadeService`, so a bug in `arcade.ts` / `dispatchDirectMessageAction` routing
 * (wrong ActionType, dropped regex backslashes, ambient `vote @mention`, ...) cannot hide behind
 * engine-only unit tests.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CommandContext,
  CommandDefinition,
  CoreMessage,
  MessageGate,
  PluginContext,
  WhatsAppMediaPayload,
  WhatsAppPort,
} from '../src/framework/contracts.js';
import {
  BlackjackEngine,
  allocateWerewolfRoles,
  type BlackjackState,
  type CashGunsState,
  type LudoState,
  type UnoCard,
  type UnoState,
  type WerewolfState,
  type WordleState,
} from '../src/services/arcade/index.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import {
  createArcadePlugin,
  isArcadeMoveOrDm,
  resolveArcadeAction,
  type WerewolfPacingTiming,
} from '../src/framework/plugins/arcade.js';
import { GroupModerationSuiteService } from '../src/services/group-moderation-suite-service.js';

const BOT_JID = '6280000000@s.whatsapp.net';

const GROUP = '120363000777@g.us';
const PREFIX = '!';
const JID = {
  host: '6281110001@s.whatsapp.net',
  p2: '6281110002@s.whatsapp.net',
  p3: '6281110003@s.whatsapp.net',
  p4: '6281110004@s.whatsapp.net',
  p5: '6281110005@s.whatsapp.net',
} as const;
type Who = keyof typeof JID;
const NAMES: Record<Who, string> = { host: 'Andi', p2: 'Budi', p3: 'Citra', p4: 'Dewi', p5: 'Eka' };

type MessageHandler = (message: CoreMessage) => Promise<void> | void;

interface Harness {
  readonly service: ArcadeService;
  readonly dispatchSpy: ReturnType<typeof vi.spyOn>;
  /** Plain-text replies + group sends produced by the plugin. */
  readonly replies: string[];
  /** Private DMs sent by the plugin: [recipientJid, text]. */
  readonly dms: Array<[string, string]>;
  readonly commandNames: ReadonlyMap<string, CommandDefinition>;
  run(text: string, who: Who, mentionedJids?: string[]): Promise<string[]>;
  groupMessage(text: string, who: Who, mentionedJids?: string[]): Promise<string[]>;
  dmMessage(text: string, who: Who): Promise<string[]>;
  cleanup(): void;
}

let nextMessageId = 0;

async function createHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-arcade-router-'));
  const service = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
  const dispatchSpy = vi.spyOn(service, 'dispatchAction');
  const replies: string[] = [];
  const dms: Array<[string, string]> = [];

  // No sendMedia: every board/banner falls back to a text caption we can assert on.
  const whatsapp = {
    isConnected: true,
    onMessage: () => () => undefined,
    onGroupParticipantUpdate: () => () => undefined,
    onConnectionState: () => () => undefined,
    sendText: async (to: string, text: string) => {
      if (to.endsWith('@g.us')) replies.push(text);
      else dms.push([to, text]);
    },
  } as unknown as WhatsAppPort;

  const commands = new Map<string, CommandDefinition>();
  const eventHandlers: MessageHandler[] = [];
  const config = { commandPrefix: PREFIX };
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const services = { has: () => false, get: () => undefined };

  const plugin = createArcadePlugin(whatsapp, { service });
  await plugin.load?.({
    logger,
    config,
    events: {
      on: (event: string, handler: MessageHandler) => {
        if (event === 'message.received') eventHandlers.push(handler);
      },
    },
    commands: {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def);
        for (const alias of def.aliases ?? []) commands.set(alias, def);
      },
    },
    services,
    messageGates: {},
  } as unknown as PluginContext);

  const buildMessage = (text: string, remoteJid: string, who: Who, mentionedJids?: string[]): CoreMessage => ({
    id: `MSG-${++nextMessageId}`,
    remoteJid,
    senderJid: JID[who],
    pushName: NAMES[who],
    text,
    mentionedJids,
    timestamp: Date.now(),
    fromMe: false,
  });

  const run = async (text: string, who: Who, mentionedJids?: string[]): Promise<string[]> => {
    const [head = '', ...args] = text.trim().slice(PREFIX.length).split(/\s+/);
    const def = commands.get(head.toLowerCase());
    assert.ok(def, `command "${head}" is not registered by the arcade plugin`);
    const out: string[] = [];
    const ctx = {
      message: buildMessage(text, GROUP, who, mentionedJids),
      args,
      commandName: head.toLowerCase(),
      prefix: PREFIX,
      config,
      logger,
      services,
      whatsapp,
      reply: async (reply: string) => {
        out.push(reply);
      },
      react: async () => undefined,
    } as unknown as CommandContext;
    await def.handler(ctx);
    return out;
  };

  const emit = async (message: CoreMessage): Promise<string[]> => {
    const before = replies.length;
    for (const handler of eventHandlers) await handler(message);
    return replies.slice(before);
  };

  return {
    service,
    dispatchSpy,
    replies,
    dms,
    commandNames: commands,
    run,
    groupMessage: (text, who, mentionedJids) => emit(buildMessage(text, GROUP, who, mentionedJids)),
    dmMessage: (text, who) => emit(buildMessage(text, JID[who], who)),
    cleanup: () => {
      service.shutdown();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function lastDispatchedAction(h: Harness): { type: string; playerJid: string; payload?: Record<string, unknown> } {
  const calls = h.dispatchSpy.mock.calls;
  assert.ok(calls.length > 0, 'expected at least one dispatchAction call');
  const last = calls[calls.length - 1][0] as { action: { type: string; playerJid: string; payload?: Record<string, unknown> } };
  return last.action;
}

function sessionState<T>(h: Harness): T {
  const session = h.service.getActiveSession(GROUP);
  assert.ok(session, 'expected an active session');
  return session.state as T;
}

async function openGame(
  h: Harness,
  gameType: 'uno' | 'ludo' | 'cash_and_guns' | 'wordle' | 'werewolf',
  customConfig?: Record<string, unknown>,
): Promise<void> {
  const out = await h.service.startGame({
    groupJid: GROUP,
    gameType,
    hostJid: JID.host,
    hostName: NAMES.host,
    customConfig,
    renderPng: false,
  });
  assert.equal(out.result?.success, true);
}

async function engineJoin(h: Harness, who: Who): Promise<void> {
  const out = await h.service.dispatchAction({
    groupJid: GROUP,
    renderPng: false,
    action: { type: 'JOIN', playerJid: JID[who], payload: { playerName: NAMES[who] } },
  });
  assert.equal(out.result?.success, true, out.result?.error);
}

async function engineStart(h: Harness): Promise<void> {
  const out = await h.service.dispatchAction({
    groupJid: GROUP,
    renderPng: false,
    action: { type: 'START', playerJid: JID.host },
  });
  assert.equal(out.result?.success, true, out.result?.error);
}

describe('arcade plugin router contract', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  afterEach(() => {
    h.cleanup();
  });

  test('registers every arcade command and alias with the default router config', () => {
    const expected: Record<string, string[]> = {
      wordle: ['katla'],
      lms: ['kuislms', 'lastman'],
      blackjack: ['bj', '21'],
      uno: ['kartuuno'],
      cashguns: ['cng'],
      ludo: ['ludoking'],
      werewolf: ['ww'],
      arcade: ['arcadelb', 'arcadestats'],
    };
    for (const [name, aliases] of Object.entries(expected)) {
      assert.ok(h.commandNames.has(name), `missing command ${name}`);
      for (const alias of aliases) {
        assert.equal(h.commandNames.get(alias), h.commandNames.get(name), `alias ${alias} -> ${name}`);
      }
    }
  });

  describe('!blackjack', () => {
    test('BlackjackEngine default still auto-deals; plugin opens a lobby (autoStart:false) and `deal` maps to START', async () => {
      const engine = new BlackjackEngine();
      const auto = engine.createInitialState({
        gameId: 'BJ-DEFAULT',
        groupJid: GROUP,
        host: { jid: JID.host, name: 'Andi', joinedAt: 1 },
      });
      assert.notEqual(auto.status, 'lobby', 'engine default must keep auto-dealing');

      await h.run('!bj start', 'host');
      const lobby = sessionState<BlackjackState>(h);
      assert.equal(lobby.status, 'lobby');
      assert.equal(lobby.seats[0].cards.length, 0, 'no cards dealt before `deal`');

      await h.run('!bj join', 'p2');
      assert.equal(sessionState<BlackjackState>(h).seats.length, 2);

      await h.run('!bj deal', 'host');
      assert.equal(lastDispatchedAction(h).type, 'START');
      const session = h.service.getActiveSession(GROUP);
      // A dealt table is either still running or (rare double natural) already settled.
      if (session) {
        const dealt = session.state as BlackjackState;
        assert.equal(dealt.status, 'player_turns');
        assert.ok(dealt.seats.every((s) => s.cards.length === 2));
      }
    });

    test('hit / stand / double map to explicit engine actions; unknown subcommands are not dispatched', async () => {
      await h.run('!bj start', 'host');
      await h.run('!bj join', 'p2');
      await h.run('!bj mulai', 'host');
      if (!h.service.getActiveSession(GROUP)) return; // table settled on naturals; nothing left to route

      await h.run('!bj hit', 'host');
      assert.equal(lastDispatchedAction(h).type, 'HIT');
      await h.run('!bj stand', 'host');
      assert.equal(lastDispatchedAction(h).type, 'STAND');

      const callsBefore = h.dispatchSpy.mock.calls.length;
      const out = await h.run('!bj constructor', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, callsBefore);
      assert.match(out.join('\n'), /tidak dikenali/);
    });
  });

  describe('!uno', () => {
    /** Deterministically find a seed where the first player holds a card matching `pick`. */
    async function openUnoWhere(pick: (hand: UnoCard[], state: UnoState) => UnoCard | undefined): Promise<UnoCard> {
      for (let seed = 1; seed <= 300; seed++) {
        await openGame(h, 'uno', { seed });
        await engineJoin(h, 'p2');
        await engineStart(h);
        const state = sessionState<UnoState>(h);
        const card = pick(state.hands[JID.host] ?? [], state);
        if (card) return card;
        await h.service.cancelSession(GROUP);
      }
      throw new Error('no suitable uno seed found');
    }

    test('play -> PLAY_CARD with cardId and the real engine removes the card from the hand', async () => {
      const card = await openUnoWhere((hand, state) => {
        const top = state.discardPile[state.discardPile.length - 1];
        return hand.find((c) => c.color !== 'wild' && (c.color === state.activeColor || c.value === top.value));
      });
      const before = sessionState<UnoState>(h).hands[JID.host].length;

      const out = await h.run(`!uno play ${card.id}`, 'host');
      const action = lastDispatchedAction(h);
      assert.equal(action.type, 'PLAY_CARD');
      assert.equal(action.payload?.cardId, card.id);
      assert.equal(out.filter((line) => line.startsWith('❌')).length, 0, out.join('\n'));
      const session = h.service.getActiveSession(GROUP);
      if (session) {
        assert.equal((session.state as UnoState).hands[JID.host].length, before - 1);
      }
    });

    test('play <wild> <warna> forwards chosenColor (Indonesian aliases included)', async () => {
      const card = await openUnoWhere((hand) => hand.find((c) => c.color === 'wild'));
      await h.run(`!uno play ${card.id} biru`, 'host');
      const action = lastDispatchedAction(h);
      assert.equal(action.type, 'PLAY_CARD');
      assert.equal(action.payload?.chosenColor, 'blue');
      const session = h.service.getActiveSession(GROUP);
      if (session) assert.equal((session.state as UnoState).activeColor, 'blue');
    });

    test('draw / pass map to DRAW_CARD / PASS_TURN', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      await h.run('!uno draw', 'host');
      assert.equal(lastDispatchedAction(h).type, 'DRAW_CARD');
      assert.equal(sessionState<UnoState>(h).hasDrawnThisTurn, true);

      await h.run('!uno pass', 'host');
      assert.equal(lastDispatchedAction(h).type, 'PASS_TURN');
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 1);
    });

    test('U5: !uno uno is unknown (help reply, no dispatch, no state change)', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      const before = h.dispatchSpy.mock.calls.length;
      const out = await h.run('!uno uno', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before);
      assert.match(out.join('\n'), /tidak dikenali/);
      assert.match(out.join('\n'), /KARTU UNO/);
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 0);
      assert.equal('unoCalled' in sessionState<UnoState>(h), false);
    });

    test('invalid play usage never reaches the engine', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      const before = h.dispatchSpy.mock.calls.length;
      const missing = await h.run('!uno play', 'host');
      const badColor = await h.run('!uno play X-1 ungu', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before);
      assert.match(missing.join('\n'), /!uno play/);
      assert.match(badColor.join('\n'), /red, yellow, green, blue/);
    });

    test('U1: DM number plays the card at that position (cardIndex)', async () => {
      const card = await openUnoWhere((hand, state) => {
        const top = state.discardPile[state.discardPile.length - 1];
        return hand.find((c) => c.color !== 'wild' && (c.color === state.activeColor || c.value === top.value));
      });
      const hand = sessionState<UnoState>(h).hands[JID.host] ?? [];
      const idx = hand.findIndex((c) => c.id === card.id) + 1;
      assert.ok(idx >= 1);
      const before = hand.length;
      const dmsBefore = h.dms.length;
      await h.dmMessage(String(idx), 'host');
      const action = lastDispatchedAction(h);
      assert.equal(action.type, 'PLAY_CARD');
      assert.equal(action.payload?.cardIndex, idx - 1);
      const session = h.service.getActiveSession(GROUP);
      if (session) {
        assert.equal((session.state as UnoState).hands[JID.host].length, before - 1);
      }
      // U3: pemain berikutnya (p2) dipanggil via DM giliran.
      const turnDm = h.dms.slice(dmsBefore).find(([to]) => to === JID.p2);
      assert.ok(turnDm, 'expected turn DM to p2');
      assert.match(turnDm[1], /GILIRAN KAMU/);
    });

    test('U1: DM number out of range / not your turn is answered in DM, not swallowed', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      await h.dmMessage('99', 'host');
      assert.match(h.dms[h.dms.length - 1]?.[1] ?? '', /tidak ditemukan/);
      await h.dmMessage('1', 'p2');
      assert.match(h.dms[h.dms.length - 1]?.[1] ?? '', /giliran/);
    });

    test('U1: DM number with no session is ignored', async () => {
      const callsBefore = h.dispatchSpy.mock.calls.length;
      await h.dmMessage('3', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, callsBefore);
    });

    test('U1/U3: DM draw then pass work on your turn', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      await h.dmMessage('draw', 'host');
      assert.equal(lastDispatchedAction(h).type, 'DRAW_CARD');
      assert.equal(sessionState<UnoState>(h).hasDrawnThisTurn, true);
      await h.dmMessage('pass', 'host');
      assert.equal(lastDispatchedAction(h).type, 'PASS_TURN');
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 1);
    });

    test('U2: bare draw / pass in group map to actions; not your turn is answered', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      const notYourTurn = await h.groupMessage('draw', 'p2');
      assert.match(notYourTurn.join('\n'), /giliran/);
      await h.groupMessage('draw', 'host');
      assert.equal(lastDispatchedAction(h).type, 'DRAW_CARD');
      await h.groupMessage('pass', 'host');
      assert.equal(lastDispatchedAction(h).type, 'PASS_TURN');
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 1);
      // U5: bare 'uno' is ignored even on your own turn (no dispatch, turn unchanged).
      const callsBefore = h.dispatchSpy.mock.calls.length;
      await h.groupMessage('uno', 'p2');
      assert.equal(h.dispatchSpy.mock.calls.length, callsBefore);
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 1);
    });

    test('U2: bare word with no session is ignored', async () => {
      const callsBefore = h.dispatchSpy.mock.calls.length;
      await h.groupMessage('draw', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, callsBefore);
    });

    test('U3: !uno kartu / !uno hand resend the hand DM', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      const out = await h.run('!uno kartu', 'host');
      assert.equal(lastDispatchedAction(h).type, 'SHOW_HAND');
      assert.match(out.join('\n'), /dikirim ulang ke DM/);
      const lastDm = h.dms[h.dms.length - 1];
      assert.equal(lastDm?.[0], JID.host);
      assert.match(lastDm?.[1] ?? '', /KARTU UNO KAMU/);
      await h.run('!uno hand', 'host');
      assert.equal(lastDispatchedAction(h).type, 'SHOW_HAND');
      // DM variant: silent in group, hand DM arrives.
      const repliesBefore = h.replies.length;
      await h.dmMessage('!uno kartu', 'host');
      assert.equal(h.replies.length, repliesBefore);
      assert.match(h.dms[h.dms.length - 1]?.[1] ?? '', /KARTU UNO KAMU/);
    });

    test('U4: Wild without color is rejected (prefix and DM number); with color it plays', async () => {
      const card = await openUnoWhere((hand) => hand.find((c) => c.color === 'wild'));
      const hand = sessionState<UnoState>(h).hands[JID.host] ?? [];
      const idx = hand.findIndex((c) => c.id === card.id) + 1;
      const out = await h.run(`!uno play ${card.id}`, 'host');
      assert.match(out.join('\n'), /butuh warna/);
      assert.equal(sessionState<UnoState>(h).hands[JID.host].length, hand.length);
      await h.dmMessage(String(idx), 'host');
      assert.match(h.dms[h.dms.length - 1]?.[1] ?? '', /butuh warna/);
      await h.dmMessage(`${idx} merah`, 'host');
      assert.equal(lastDispatchedAction(h).type, 'PLAY_CARD');
      assert.equal(lastDispatchedAction(h).payload?.chosenColor, 'red');
      const session = h.service.getActiveSession(GROUP);
      if (session) assert.equal((session.state as UnoState).activeColor, 'red');
    });

  });

  describe('!ludo', () => {
    test('pion / move -> MOVE_TOKEN with a 0-based tokenIndex and the real engine moves that token', async () => {
      await openGame(h, 'ludo');
      await engineJoin(h, 'p2');
      await engineStart(h);

      // Before rolling, the engine itself must reject (proves MOVE_TOKEN reached the Ludo engine).
      const early = await h.run('!ludo pion 3', 'host');
      assert.equal(lastDispatchedAction(h).type, 'MOVE_TOKEN');
      assert.equal(lastDispatchedAction(h).payload?.tokenIndex, 2);
      assert.match(early.join('\n'), /Lempar dadu/);

      // First 6 auto-exits the only distinct move (all tokens in base) and grants a bonus roll;
      // the second 6 leaves a real choice (token on track vs. tokens in base) -> awaiting_move.
      for (let i = 0; i < 2; i++) {
        const rolled = await h.service.dispatchAction({
          groupJid: GROUP,
          renderPng: false,
          action: { type: 'ROLL', playerJid: JID.host, payload: { forcedDice: 6 } },
        });
        assert.equal(rolled.result?.success, true, rolled.result?.error);
      }
      assert.equal(sessionState<LudoState>(h).phase, 'awaiting_move');

      await h.run('!ludo move 2', 'host');
      const action = lastDispatchedAction(h);
      assert.equal(action.type, 'MOVE_TOKEN');
      assert.equal(action.payload?.tokenIndex, 1);
      assert.equal(sessionState<LudoState>(h).tokens[JID.host][1].step, 0, 'token #2 left the base');
    });

    test('rejects pion numbers outside 1-4 without dispatching', async () => {
      await openGame(h, 'ludo');
      await engineJoin(h, 'p2');
      await engineStart(h);
      const before = h.dispatchSpy.mock.calls.length;
      for (const bad of ['0', '5', 'abc', '1.5', '']) {
        const out = await h.run(`!ludo pion ${bad}`, 'host');
        assert.match(out.join('\n'), /1-4/, `pion "${bad}"`);
      }
      assert.equal(h.dispatchSpy.mock.calls.length, before);
    });

    test('roll maps to ROLL', async () => {
      await openGame(h, 'ludo');
      await engineJoin(h, 'p2');
      await engineStart(h);
      await h.run('!ludo roll', 'host');
      assert.equal(lastDispatchedAction(h).type, 'ROLL');
    });
  });

  describe('!cashguns', () => {
    async function reachCourage(): Promise<void> {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      await engineStart(h);
      const aimHost = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: `aim @${JID.p2.split('@')[0]} click`,
        renderPng: false,
      });
      assert.equal(aimHost.result?.success, true, aimHost.result?.error);
      const aimP2 = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text: `aim @${JID.host.split('@')[0]} click`,
        renderPng: false,
      });
      assert.equal(aimP2.result?.success, true, aimP2.result?.error);
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
    }

    test('stand / duck -> COURAGE with decision STAND | DUCK recorded by the real engine', async () => {
      await reachCourage();
      await h.run('!cng stand', 'host');
      const stand = lastDispatchedAction(h);
      assert.equal(stand.type, 'COURAGE');
      assert.equal(stand.payload?.decision, 'STAND');
      assert.equal(sessionState<CashGunsState>(h).courageDecisions[JID.host], 'STAND');

      await h.run('!cashguns duck', 'p2');
      const duck = lastDispatchedAction(h);
      assert.equal(duck.type, 'COURAGE');
      assert.equal(duck.payload?.decision, 'DUCK');
    });
  });


  describe('Cash & Guns DM aim — format pemain sungguhan', () => {
    async function reachAiming(): Promise<void> {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      await engineStart(h);
      assert.equal(sessionState<CashGunsState>(h).status, 'aiming');
    }

    test('DM "aim @Budi click" (target nama, tanpa mentionedJids) diterima', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim @Budi click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.targetJid, JID.p2);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.bullet, 'CLICK');
    });

    test('DM "aim Budi bang" (nama polos tanpa @) diterima', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim Budi bang',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.bullet, 'BANG');
    });

    test('DM ".aim @6281110002 click" (prefix titik seperti LMS) diterima', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '.aim @6281110002 click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
    });

    test('DM "aim @Budi click" + mentionedJids memakai mention terstruktur', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim @Budi click',
        mentionedJids: [JID.p2],
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.targetJid, JID.p2);
    });

    test('DM bidikan tanpa peluru dibalas petunjuk format, bukan ditelan diam-diam', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim @Budi',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /2 click/);
      assert.match(out.result?.error ?? '', /#1 Andi/);
      assert.match(out.result?.error ?? '', /#2 Budi/);
    });

    test('DM bidikan ke nama yang tidak ada dibalas daftar target valid', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim @Zorro click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /Budi/);
    });

    test('DM "halo bot" yang tidak mirip bidikan tetap tidak ditelan', async () => {
      await reachAiming();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'halo bot',
        renderPng: false,
      });
      assert.equal(out.handled, false);
    });

    test('alur penuh via plugin hook DM: aim pakai nama -> courage -> stand/duck', async () => {
      await reachAiming();
      await h.dmMessage('aim @Budi click', 'host');
      await h.dmMessage('aim @Andi bang', 'p2');
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
      assert.ok(
        h.dms.some(([, text]) => /Bidikan ke .* dikunci/.test(text)),
        `expected aim confirmation DM, got: ${JSON.stringify(h.dms)}`,
      );
      await h.run('!cng stand', 'host');
      await h.run('!cng duck', 'p2');
      assert.notEqual(sessionState<CashGunsState>(h).status, 'courage');
    });
  });


  describe('Cash & Guns — bidik angka ala Werewolf + stand/duck polos', () => {
    async function reachAiming3(): Promise<void> {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      await engineJoin(h, 'p3');
      await engineStart(h);
      assert.equal(sessionState<CashGunsState>(h).status, 'aiming');
    }

    async function reachCourage3(): Promise<void> {
      await reachAiming3();
      const aimHost = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '2 click',
        renderPng: false,
      });
      assert.equal(aimHost.result?.success, true, aimHost.result?.error);
      const aimP2 = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text: '1 bang',
        renderPng: false,
      });
      assert.equal(aimP2.result?.success, true, aimP2.result?.error);
      const aimP3 = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p3,
        text: '1 click',
        renderPng: false,
      });
      assert.equal(aimP3.result?.success, true, aimP3.result?.error);
      assert.equal(sessionState<CashGunsState>(h).status, 'godfather');
      // Godfather Ronde 1 = host; lewati Hak Istimewa untuk sampai ke Nyali.
      await h.dmMessage('skip', 'host');
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
    }

    test('DM "2 click" membidik pemain #2 (Budi) — nomor urut gabung', async () => {
      await reachAiming3();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '2 click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.targetJid, JID.p2);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.bullet, 'CLICK');
    });

    test('DM "#3 bang" dan "aim 1 click" diterima', async () => {
      await reachAiming3();
      const out1 = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '#3 bang',
        renderPng: false,
      });
      assert.equal(out1.handled, true);
      assert.equal(out1.result?.success, true, out1.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.targetJid, JID.p3);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.bullet, 'BANG');

      const out2 = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text: 'aim 1 click',
        renderPng: false,
      });
      assert.equal(out2.handled, true);
      assert.equal(out2.result?.success, true, out2.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.p2]?.targetJid, JID.host);
    });

    test('DM nomor 0 / di luar jumlah pemain dibalas petunjuk + daftar bernomor', async () => {
      await reachAiming3();
      for (const text of ['0 click', '4 bang', '99 click']) {
        const out = await h.service.dispatchDirectMessageAction({
          senderJid: JID.host,
          text,
          renderPng: false,
        });
        assert.equal(out.handled, true, text);
        assert.equal(out.result?.success, false, text);
        assert.match(out.result?.error ?? '', /di luar jangkauan/, text);
        assert.match(out.result?.error ?? '', /#1 Andi/, text);
        assert.match(out.result?.error ?? '', /#3 Citra/, text);
      }
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host], undefined);
    });

    test('DM angka tanpa peluru tidak memicu aim', async () => {
      await reachAiming3();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '2',
        renderPng: false,
      });
      assert.equal(out.handled, false);
    });

    test('DM peluru tanpa nomor dibalas petunjuk + daftar bernomor', async () => {
      await reachAiming3();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /2 click/);
      assert.match(out.result?.error ?? '', /#2 Budi/);
    });

    test('DM membidik diri sendiri ditolak', async () => {
      await reachAiming3();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text: '2 bang',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /diri sendiri/);
    });

    test('DM membidik pemain yang sudah gugur ditolak dengan petunjuk', async () => {
      await reachAiming3();
      const session = h.service.getActiveSession(GROUP);
      assert.ok(session);
      const target = (session.state as CashGunsState).players[2];
      assert.ok(target);
      target.isEliminated = true;
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: '3 click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /sudah gugur/);
      assert.match(out.result?.error ?? '', /#3 Citra/);
    });

    test('format lama "aim @Budi click" tetap diterima sebagai fallback', async () => {
      await reachAiming3();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'aim @Budi click',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, true, out.result?.error);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.host]?.targetJid, JID.p2);
    });

    test('pesan START memuat daftar target bernomor + contoh "2 click", tanpa "aim @"', async () => {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      const started = await h.service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'START', playerJid: JID.host },
      });
      assert.equal(started.result?.success, true, started.result?.error);
      const msg = started.result?.broadcastMessage ?? '';
      assert.match(msg, /#1 Andi/);
      assert.match(msg, /#2 Budi/);
      assert.match(msg, /2 click/);
      assert.doesNotMatch(msg, /aim @/);
    });

    test('grup "stand" polos di fase courage -> COURAGE STAND', async () => {
      await reachCourage3();
      const before = h.dispatchSpy.mock.calls.length;
      const replies = await h.groupMessage('stand', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before + 1);
      assert.equal(lastDispatchedAction(h).type, 'COURAGE');
      assert.equal(lastDispatchedAction(h).payload?.decision, 'STAND');
      assert.equal(sessionState<CashGunsState>(h).courageDecisions[JID.host], 'STAND');
      assert.ok(replies.some((r) => /telah mengambil sikap/.test(r)));
    });

    test('grup "!stand" dan "duck" polos di fase courage -> COURAGE', async () => {
      await reachCourage3();
      await h.groupMessage('!stand', 'host');
      assert.equal(lastDispatchedAction(h).type, 'COURAGE');
      assert.equal(lastDispatchedAction(h).payload?.decision, 'STAND');
      await h.groupMessage('duck', 'p2');
      assert.equal(lastDispatchedAction(h).type, 'COURAGE');
      assert.equal(lastDispatchedAction(h).payload?.decision, 'DUCK');
    });

    test('grup "stand" polos TIDAK jalan di luar fase courage', async () => {
      await reachAiming3();
      const before = h.dispatchSpy.mock.calls.length;
      await h.groupMessage('stand', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before);
      assert.equal(sessionState<CashGunsState>(h).status, 'aiming');
    });

    test('grup "stand" polos saat sesi Blackjack tetap ke Blackjack, bukan CNG', async () => {
      await h.run('!bj start', 'host');
      await h.run('!bj join', 'p2');
      await h.run('!bj mulai', 'host');
      if (!h.service.getActiveSession(GROUP)) return; // meja selesai karena natural; tidak ada yang di-route
      const before = h.dispatchSpy.mock.calls.length;
      await h.groupMessage('stand', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before + 1);
      assert.equal(lastDispatchedAction(h).type, 'STAND');
    });

    test('grup "stand" polos tanpa sesi aktif tidak melakukan apa-apa', async () => {
      const before = h.dispatchSpy.mock.calls.length;
      const replies = await h.groupMessage('stand', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before);
      assert.deepEqual(replies, []);
    });
  });

  describe('Cash & Guns Godfather — Hak Istimewa (DM)', () => {
    async function reachGodfather(): Promise<void> {
      await openGame(h, 'cash_and_guns', { seed: 31, maxRounds: 2 });
      await engineJoin(h, 'p2');
      await engineJoin(h, 'p3');
      await engineStart(h);
      for (const [who, target] of [
        ['host', 'p2'],
        ['p2', 'p3'],
        ['p3', 'host'],
      ] as const) {
        await h.dmMessage(`aim @${JID[target].split('@')[0]} click`, who);
      }
      assert.equal(sessionState<CashGunsState>(h).status, 'godfather');
      assert.equal(sessionState<CashGunsState>(h).godfatherJid, JID.host);
    }

    test('DM godfather berisi daftar bidikan bernomor tanpa peluru; redirect via plugin hook', async () => {
      await reachGodfather();
      const gfDm = h.dms.find(([, text]) => /HAK ISTIMEWA GODFATHER/.test(text));
      assert.ok(gfDm, `expected godfather DM, got: ${JSON.stringify(h.dms)}`);
      assert.equal(gfDm[0], JID.host);
      assert.match(gfDm[1], /arahkan 2 ke 4/);
      assert.doesNotMatch(gfDm[1], /CLICK|BANG/);
      // Redirect P2 (#2) dari P3 ke HOST (#1) via plugin hook DM.
      const replies = await h.dmMessage('arahkan 2 ke 1', 'host');
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.p2]?.targetJid, JID.host);
      assert.equal(sessionState<CashGunsState>(h).pendingAims[JID.p2]?.bullet, 'CLICK');
      assert.ok(
        replies.some((r) => /Godfather memerintahkan #2 Budi mengalihkan bidikannya ke #1 Andi/.test(r)),
        `expected redirect broadcast, got: ${JSON.stringify(replies)}`,
      );
    });

    test('bukan Godfather tidak bisa memakai Hak Istimewa', async () => {
      await reachGodfather();
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.p2,
        text: 'arahkan 2 ke 1',
        renderPng: false,
      });
      assert.equal(out.handled, true);
      assert.equal(out.result?.success, false);
      assert.match(out.result?.error ?? '', /Hanya .* yang bisa memakai Hak Istimewa/);
      assert.equal(sessionState<CashGunsState>(h).status, 'godfather');
    });

    test('redirect ke target yang sama ditolak + hint; skip lanjut ke Nyali', async () => {
      await reachGodfather();
      const bad = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'arahkan 2 ke 3',
        renderPng: false,
      });
      assert.equal(bad.handled, true);
      assert.equal(bad.result?.success, false);
      assert.match(bad.result?.error ?? '', /sama/);
      assert.equal(sessionState<CashGunsState>(h).status, 'godfather');
      const skipped = await h.dmMessage('skip', 'host');
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
      assert.ok(skipped.some((r) => /melewatkan Hak Istimewa/.test(r)));
    });

    test('DM "arahkan" di luar fase godfather tidak ditelan sebagai aksi', async () => {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      await engineStart(h);
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: JID.host,
        text: 'arahkan 2 ke 1',
        renderPng: false,
      });
      assert.equal(out.handled, false);
    });

    test('2 pemain: fase Godfather dilewati, langsung Nyali', async () => {
      await openGame(h, 'cash_and_guns');
      await engineJoin(h, 'p2');
      await engineStart(h);
      await h.dmMessage(`aim @${JID.p2.split('@')[0]} click`, 'host');
      await h.dmMessage(`aim @${JID.host.split('@')[0]} click`, 'p2');
      assert.equal(sessionState<CashGunsState>(h).status, 'courage');
    });
  });

  describe('!wordle', () => {
    test('bare 5-letter word and `tebak|guess <word>` map to GUESS with the right word', async () => {
      await openGame(h, 'wordle', { targetWord: 'MERAH' });

      await h.run('!wordle crane', 'host');
      assert.equal(lastDispatchedAction(h).type, 'GUESS');
      assert.equal(lastDispatchedAction(h).payload?.word, 'CRANE');
      assert.equal(sessionState<WordleState>(h).attempts.length, 1);

      await h.run('!wordle tebak sapi!', 'p2'); // invalid token -> not dispatched
      assert.equal(sessionState<WordleState>(h).attempts.length, 1);

      await h.run('!wordle tebak gambar', 'p2'); // 6 letters -> invalid
      assert.equal(sessionState<WordleState>(h).attempts.length, 1);

      await h.run('!wordle tebak batik', 'p2');
      assert.equal(lastDispatchedAction(h).payload?.word, 'BATIK');
      await h.run('!wordle guess kapal', 'host');
      assert.equal(lastDispatchedAction(h).payload?.word, 'KAPAL');
      assert.deepEqual(
        sessionState<WordleState>(h).attempts.map((a) => a.word),
        ['CRANE', 'BATIK', 'KAPAL'],
      );
    });

    test('a bare 5-letter word with no session opens a game and guesses in one go', async () => {
      await h.run('!wordle crane', 'host');
      const state = sessionState<WordleState>(h);
      assert.equal(state.attempts.length, 1);
      assert.equal(state.attempts[0].word, 'CRANE');
    });

    test('`!wordle start` menampilkan cara main + arti warna + format tebakan + sisa tebakan', async () => {
      const out = await h.run('!wordle start', 'host');
      const text = out.join('\n');
      // Cara main + arti warna (dulu: hanya "berhasil disiapkan!" tanpa instruksi).
      assert.match(text, /Tebak kata rahasia 5 huruf/);
      assert.match(text, /🟩 Hijau: huruf & posisi tepat/);
      assert.match(text, /🟨 Kuning: huruf ada di kata, posisi salah/);
      assert.match(text, /⬛ Abu: huruf tidak ada di kata/);
      // Format perintah tebakan + sisa tebakan.
      assert.match(text, /ketik langsung kata 5 huruf/);
      assert.match(text, /!wordle <kata>/);
      assert.match(text, /Sisa tebakan: \*6\/6\*/);
    });

    test('feedback tebakan menampilkan legenda warna + sisa tebakan', async () => {
      await openGame(h, 'wordle', { targetWord: 'MERAH' });
      const out = await h.run('!wordle crane', 'host');
      const text = out.join('\n');
      assert.match(text, /🟩 tepat • 🟨 ada, posisi salah • ⬛ tidak ada/);
      assert.match(text, /Sisa kesempatan: \*5\* percobaan/);
    });
  });

  describe('cross-game safety', () => {
    test('typing another game command while a session is active never reaches the wrong engine', async () => {
      await openGame(h, 'ludo');
      await engineJoin(h, 'p2');
      await engineStart(h);
      const before = h.dispatchSpy.mock.calls.length;
      const out = await h.run('!uno mulai', 'host');
      assert.equal(h.dispatchSpy.mock.calls.length, before);
      assert.match(out.join('\n'), /ludo/);
    });

    test('resolveArcadeAction never maps prototype keys / unknown subcommands', () => {
      const actor = { playerJid: JID.host, playerName: 'Andi' };
      for (const sub of ['constructor', '__proto__', 'toString', 'nonsense']) {
        for (const game of ['uno', 'ludo', 'cash_and_guns', 'wordle', 'blackjack', 'lms_quiz'] as const) {
          const res = resolveArcadeAction(game, [sub], actor);
          // `constructor` is 11 letters -> never a wordle guess either.
          assert.equal(res.kind, 'unknown', `${game} ${sub}`);
        }
      }
    });
  });
});

describe('werewolf routing contract', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
    await openGame(h, 'werewolf', { seed: 7, minDiscussionMs: 0 });
    for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
      await engineJoin(h, who);
    }
    await engineStart(h);
    // Advance v2 prologue -> role_distribution -> night
    await h.service.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'ADVANCE_PROLOGUE', playerJid: JID.host },
    });
    await h.service.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'START_NIGHT', playerJid: JID.host },
    });
  });

  afterEach(() => {
    h.cleanup();
  });

  const state = () => sessionState<WerewolfState>(h);
  const jidToWho = (jid: string): Who => {
    const who = (Object.keys(JID) as Who[]).find((k) => JID[k] === jid);
    assert.ok(who);
    return who;
  };
  const actors = () =>
    state().players.filter((p) => p.role === 'werewolf' || p.role === 'seer' || p.role === 'guardian');
  const firstOf = (role: string) => {
    const p = state().players.find((x) => x.role === role);
    assert.ok(p, `no ${role} in this game`);
    return p;
  };

  test('game enters night phase with three DM actors (5-player allocation)', () => {
    assert.equal(state().status, 'night');
    assert.deepEqual(
      actors().map((p) => p.role).sort(),
      ['guardian', 'seer', 'werewolf'],
    );
  });

  test('DM "<n>" (bare number) is a night action for the guardian', async () => {
    const guardian = firstOf('guardian');
    const target = state().players.find((p) => p.jid !== guardian.jid && p.role !== 'werewolf')!;
    const out = await h.service.dispatchDirectMessageAction({
      senderJid: guardian.jid,
      text: String(target.seat),
      renderPng: false,
    });
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.guardianTargetJid, target.jid);
  });

  test('DM "#<n>" works for the guardian', async () => {
    const guardian = firstOf('guardian');
    const target = state().players.find((p) => p.jid !== guardian.jid)!;
    const out = await h.service.dispatchDirectMessageAction({
      senderJid: guardian.jid,
      text: `#${target.seat}`,
      renderPng: false,
    });
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.guardianTargetJid, target.jid);
  });

  test('DM "kill <n>" is the werewolf night action', async () => {
    const wolf = firstOf('werewolf');
    const prey = state().players.find((p) => p.role !== 'werewolf')!;
    const out = await h.service.dispatchDirectMessageAction({
      senderJid: wolf.jid,
      text: `kill ${prey.seat}`,
      renderPng: false,
    });
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.werewolfTargets[wolf.jid], prey.jid);
  });

  test('DM "terawang <n>" is the seer night action', async () => {
    const seer = firstOf('seer');
    const target = state().players.find((p) => p.jid !== seer.jid)!;
    const out = await h.service.dispatchDirectMessageAction({
      senderJid: seer.jid,
      text: `terawang ${target.seat}`,
      renderPng: false,
    });
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.seerTargetJid, target.jid);
  });

  test('DM "!ww skip" skips; once every night actor acted the village wakes up', async () => {
    const [first, ...rest] = actors();
    const firstOut = await h.service.dispatchDirectMessageAction({
      senderJid: first.jid,
      text: '!ww skip',
      renderPng: false,
    });
    assert.equal(firstOut.handled, true);
    assert.equal(firstOut.result?.success, true, firstOut.result?.error);
    assert.equal(state().status, 'night');
    assert.ok(state().nightActions.actedJids.includes(first.jid));

    for (const actor of rest) {
      const out = await h.service.dispatchDirectMessageAction({
        senderJid: actor.jid,
        text: '!ww skip',
        renderPng: false,
      });
      assert.equal(out.result?.success, true, out.result?.error);
    }
    assert.notEqual(h.service.getActiveSession(GROUP)?.state.status, 'night');
  });

  test('plain DM through the plugin event hook reaches the engine (message.received -> DM router)', async () => {
    const guardian = firstOf('guardian');
    const target = state().players.find((p) => p.jid !== guardian.jid && p.role !== 'werewolf')!;
    await h.dmMessage(String(target.seat), jidToWho(guardian.jid));
    assert.equal(state().nightActions.guardianTargetJid, target.jid);
  });

  test('unrelated DM text is not swallowed as a night action', async () => {
    const wolf = firstOf('werewolf');
    const out = await h.service.dispatchDirectMessageAction({
      senderJid: wolf.jid,
      text: 'halo bot',
      renderPng: false,
    });
    assert.equal(out.handled, false);
  });

  describe('daytime investigation & anonymous DM vote routing', () => {
    beforeEach(async () => {
      for (const actor of actors()) {
        await h.service.dispatchDirectMessageAction({ senderJid: actor.jid, text: 'skip', renderPng: false });
      }
      assert.equal(state().status, 'day_investigation');
    });

    test('command "!ww vote" during day_investigation notifies that voting opens after discussion', async () => {
      const voter = state().players[0];
      const target = state().players[1];
      const out = await h.run(`!ww vote ${target.seat}`, jidToWho(voter.jid));
      assert.match(out.join('\n'), /belum dibuka|diskusi/i);
      assert.equal(state().dayVotes[voter.jid], undefined);
    });

    test('ambient "siap vote" records READY_TO_VOTE and opens DM voting once majority reached', async () => {
      const [p1, p2, p3] = state().players;
      await h.groupMessage('siap vote', jidToWho(p1.jid));
      assert.equal(state().readyToVoteJids.includes(p1.jid), true);
      await h.groupMessage('siap vote', jidToWho(p2.jid));
      assert.equal(state().status, 'day_investigation');
      await h.groupMessage('siap vote', jidToWho(p3.jid));
      assert.equal(state().status, 'day_vote_dm');
    });

    test('DM "<n>", "#<n>", "vote <n>", and "skip" record anonymous locked ballots in day_vote_dm', async () => {
      await h.service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'OPEN_VOTE', playerJid: JID.host },
      });
      assert.equal(state().status, 'day_vote_dm');

      const [a, b, c, d] = state().players;
      const r1 = await h.service.dispatchDirectMessageAction({ senderJid: a.jid, text: String(b.seat), renderPng: false });
      assert.equal(r1.result?.success, true, r1.result?.error);
      assert.equal(state().dayVotes[a.jid], b.jid);

      const r2 = await h.service.dispatchDirectMessageAction({ senderJid: b.jid, text: `#${c.seat}`, renderPng: false });
      assert.equal(r2.result?.success, true, r2.result?.error);
      assert.equal(state().dayVotes[b.jid], c.jid);

      const r3 = await h.service.dispatchDirectMessageAction({ senderJid: c.jid, text: `vote ${a.seat}`, renderPng: false });
      assert.equal(r3.result?.success, true, r3.result?.error);
      assert.equal(state().dayVotes[c.jid], a.jid);

      const r4 = await h.service.dispatchDirectMessageAction({ senderJid: d.jid, text: 'skip', renderPng: false });
      assert.equal(r4.result?.success, true, r4.result?.error);
      assert.equal(state().dayVotes[d.jid], 'SKIP');
    });

    test('group "!ww vote" during day_vote_dm is rejected because voting is DM-only', async () => {
      await h.service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'OPEN_VOTE', playerJid: JID.host },
      });
      const voter = state().players[0];
      const target = state().players[3];
      const out = await h.run(`!ww vote ${target.seat}`, jidToWho(voter.jid));
      assert.match(out.join('\n'), /DM/i);
      assert.equal(state().dayVotes[voter.jid], undefined);
    });
  });

  test('role distribution silently retries DM failures without spamming group', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-dmfail-'));
    const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    const groupMsgs: string[] = [];
    const dmAttempts = new Map<string, number>();
    const wa = {
      isConnected: true,
      userJid: BOT_JID,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      getGroupMetadata: async () => ({
        jid: GROUP,
        subject: 'WW Test',
        participants: [
          { jid: BOT_JID, role: 'admin' as const },
          { jid: JID.host, role: 'member' as const },
          { jid: JID.p2, role: 'member' as const },
          { jid: JID.p3, role: 'member' as const },
          { jid: JID.p4, role: 'member' as const },
          { jid: JID.p5, role: 'member' as const },
        ],
      }),
      sendText: async (to: string, text: string) => {
        if (!to.endsWith('@g.us')) {
          dmAttempts.set(to, (dmAttempts.get(to) ?? 0) + 1);
          throw new Error('403 no session');
        }
        groupMsgs.push(text);
      },
    } as unknown as WhatsAppPort;
    const cmds = new Map<string, CommandDefinition>();
    const plugin = createArcadePlugin(wa, {
      service: svc,
      werewolfTiming: {
        prologueBeatMs: 2,
        roleDmDelayMs: 2,
        roleDmRetryDelayMs: 2,
        postRolePauseMs: 2,
        nightDmDelayMs: 2,
        dawnBeatMs: 2,
        enablePhaseTimers: false,
      },
    });
    await plugin.load?.({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      config: { commandPrefix: '!' },
      events: { on: () => undefined },
      commands: { register: (d: CommandDefinition) => cmds.set(d.name, d) },
      services: { has: () => false, get: () => undefined },
      messageGates: {},
    } as unknown as PluginContext);

    try {
      await svc.startGame({ groupJid: GROUP, gameType: 'werewolf', hostJid: JID.host, hostName: 'Andi', renderPng: false });
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'JOIN', playerJid: JID[who], payload: { playerName: NAMES[who] } } });
      }
      const repliesHere: string[] = [];
      await cmds.get('werewolf')!.handler({
        message: { id: 'M-START', remoteJid: GROUP, senderJid: JID.host, pushName: 'Andi', text: '!ww start', timestamp: Date.now(), fromMe: false },
        args: ['start'],
        commandName: 'werewolf',
        prefix: '!',
        config: { commandPrefix: '!' },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        services: { has: () => false, get: () => undefined },
        whatsapp: wa,
        reply: async (t: string) => { repliesHere.push(t); },
        react: async () => undefined,
      } as unknown as CommandContext);

      await vi.waitFor(() => {
        assert.equal(svc.getActiveSession(GROUP)?.state.status, 'night');
      }, { timeout: 2000 });

      // Every player had a silent 1x retry (2 attempts for role card + night prompts for actors)
      assert.ok((dmAttempts.get(JID.host) ?? 0) >= 2, 'expected silent 1x retry on DM failure');
      assert.ok(!repliesHere.some((r) => r.includes('Gagal mengirim DM rahasia')), repliesHere.join('\n'));
      assert.ok(!groupMsgs.some((r) => r.includes('Gagal mengirim DM rahasia')), groupMsgs.join('\n'));
      // W-H3: beat prolog grup tidak mengumumkan komposisi peran persis —
      // hanya jumlah pemain + kategori umum.
      const prologueText = groupMsgs.join('\n');
      assert.ok(!prologueText.includes('Komposisi Desa'), prologueText);
      assert.ok(!/\d+×/.test(prologueText), prologueText);
      assert.ok(prologueText.includes('5 pemain'), prologueText);
    } finally {
      svc.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('werewolf rebalance DM routing contract', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
    await openGame(h, 'werewolf', { seed: 7, minDiscussionMs: 0 });
    for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
      await engineJoin(h, who);
    }
    await engineStart(h);
    await h.service.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'ADVANCE_PROLOGUE', playerJid: JID.host },
    });
    await h.service.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'START_NIGHT', playerJid: JID.host },
    });
  });

  afterEach(() => {
    h.cleanup();
  });

  const state = () => sessionState<WerewolfState>(h);
  const playerByWho = (who: Who) => state().players.find((p) => p.jid === JID[who])!;
  // White-box role override: the 5-player seed-7 game has no rotation slots,
  // so new roles are assigned directly to test ROUTING (engine behavior is
  // covered by tests/werewolf.test.js).
  const setRole = (who: Who, role: string) => {
    const p = playerByWho(who) as unknown as Record<string, unknown>;
    p.role = role;
    p.originalRole = role;
  };
  const skipNightToDay = async () => {
    for (const actor of state().players.filter((p) =>
      ['werewolf', 'seer', 'guardian'].includes(p.role),
    )) {
      await h.service.dispatchDirectMessageAction({ senderJid: actor.jid, text: 'skip', renderPng: false });
    }
    assert.equal(state().status, 'day_investigation');
  };
  const dm = (who: Who, text: string) =>
    h.service.dispatchDirectMessageAction({ senderJid: JID[who], text, renderPng: false });

  test('DM "<n> <peran>" routes to the Gambler guess (NIGHT_ACTION + guessedRole)', async () => {
    setRole('p2', 'gambler');
    const target = state().players.find((p) => p.jid !== JID.p2)!;
    const out = await dm('p2', `${target.seat} seer`);
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.gamblerTargetJid, target.jid);
    assert.equal(state().nightActions.gamblerGuessedRole, 'seer');
    assert.equal(lastDispatchedAction(h).type, 'NIGHT_ACTION');
    assert.equal(
      (lastDispatchedAction(h).payload as Record<string, unknown>)?.guessedRole,
      'seer',
    );
  });

  test('T9 PR-4: DM Penjudi "<n> penerawang" (nama Indonesia peran lama) routes to the Gambler guess', async () => {
    setRole('p2', 'gambler');
    const target = state().players.find((p) => p.jid !== JID.p2)!;
    const out = await dm('p2', `${target.seat} penerawang`);
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().nightActions.gamblerTargetJid, target.jid);
    assert.equal(state().nightActions.gamblerGuessedRole, 'seer');
  });

  test('DM "<n> <peran-tidak-dikenal>" is handled with a hint and consumes nothing', async () => {
    setRole('p2', 'gambler');
    const out = await dm('p2', '3 xyz-tidak-ada');
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, false);
    assert.match(out.result?.error ?? '', /Format tebakan Penjudi/i);
    assert.equal(state().nightActions.gamblerTargetJid, undefined);
  });

  test('Gambler DM through the plugin event hook reaches the engine', async () => {
    setRole('p2', 'gambler');
    const target = state().players.find((p) => p.jid !== JID.p2)!;
    await h.dmMessage(`${target.seat} seer`, 'p2');
    assert.equal(state().nightActions.gamblerTargetJid, target.jid);
  });

  test('DM "tanya <pemain> <peran>" routes to FISHERMAN_ASK and answers Ya/Tidak in DM', async () => {
    setRole('p2', 'fisherman');
    await skipNightToDay();
    const wolf = state().players.find((p) => p.role === 'werewolf')!;
    const out = await dm('p2', `tanya ${wolf.seat} serigala`);
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(lastDispatchedAction(h).type, 'FISHERMAN_ASK');
    assert.deepEqual(state().players.find((p) => p.jid === JID.p2)!.fishermanAskedDays, [1]);
    // Answer comes back as a directMessage in the dispatch result
    // (the plugin's dispatchOutput is what actually sends it as a DM).
    const answer = (out.result?.directMessages ?? []).find((d) => d.recipientJid === JID.p2);
    assert.ok(answer, 'expected a Fisherman answer DM in the result');
    assert.match(answer.text, /✅ YA/);
  });

  test('T9 PR-4: DM Nelayan "tanya <pemain> penjaga" (nama Indonesia peran lama) answers YA', async () => {
    setRole('p2', 'fisherman');
    await skipNightToDay();
    const guard = state().players.find((p) => p.role === 'guardian')!;
    const out = await dm('p2', `tanya ${guard.seat} penjaga`);
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(lastDispatchedAction(h).type, 'FISHERMAN_ASK');
    const answer = (out.result?.directMessages ?? []).find((d) => d.recipientJid === JID.p2);
    assert.ok(answer, 'expected a Fisherman answer DM in the result');
    assert.match(answer.text, /Penjaga/);
    assert.match(answer.text, /✅ YA/);
  });

  test('DM "tanya <pemain> <klaim-tidak-dikenal>" is handled with a hint and costs no quota', async () => {
    setRole('p2', 'fisherman');
    await skipNightToDay();
    const out = await dm('p2', 'tanya 3 xyz-tidak-ada');
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, false);
    assert.match(out.result?.error ?? '', /Kuota TIDAK terpakai/i);
    assert.deepEqual(
      state().players.find((p) => p.jid === JID.p2)!.fishermanAskedDays ?? [],
      [],
    );
  });

  test('DM "hakim <n>" / "judge <n>" routes to JUDGE_DESIGNATE during day_vote_dm', async () => {
    await skipNightToDay();
    await h.service.dispatchAction({
      groupJid: GROUP,
      renderPng: false,
      action: { type: 'OPEN_VOTE', playerJid: JID.host },
    });
    assert.equal(state().status, 'day_vote_dm');
    setRole('p2', 'judge');
    const target = state().players.find((p) => p.jid !== JID.p2)!;
    const out = await dm('p2', `hakim ${target.seat}`);
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(state().judgeTargetJid, target.jid);
    assert.equal(lastDispatchedAction(h).type, 'JUDGE_DESIGNATE');
    // A non-Judge sending the same format is handled with an engine error
    const notJudge = await dm('p3', `judge ${target.seat}`);
    assert.equal(notJudge.handled, true);
    assert.equal(notJudge.result?.success, false);
    assert.match(notJudge.result?.error ?? '', /Hanya Hakim/i);
  });

  test('DM "<n>" / "skip" during hunter_shot routes to HUNTER_SHOT', async () => {
    setRole('p2', 'hunter');
    const hunter = playerByWho('p2') as unknown as Record<string, unknown>;
    hunter.isEliminated = true;
    hunter.eliminatedBy = 'werewolf';
    const s = state() as unknown as Record<string, unknown>;
    s.status = 'hunter_shot';
    s.pendingHunterJids = [JID.p2];
    const target = state().players.find((p) => p.jid !== JID.p2 && !p.isEliminated)!;
    const out = await dm('p2', String(target.seat));
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(lastDispatchedAction(h).type, 'HUNTER_SHOT');
    // Re-read from live state: dispatchAction replaces the state object.
    const shot = state().players.find((p) => p.jid === target.jid)!;
    assert.equal(shot.isEliminated, true);
    assert.equal(shot.eliminatedBy, 'hunter');
  });

  test('DM "<n>" during role_distribution routes to SERVANT_CHOOSE', async () => {
    const s = state() as unknown as Record<string, unknown>;
    s.status = 'role_distribution';
    setRole('p2', 'servant');
    const target = state().players.find((p) => p.jid !== JID.p2)!;
    const out = await dm('p2', String(target.seat));
    assert.equal(out.handled, true);
    assert.equal(out.result?.success, true, out.result?.error);
    assert.equal(lastDispatchedAction(h).type, 'SERVANT_CHOOSE');
    assert.equal(
      state().players.find((p) => p.jid === JID.p2)!.servantMasterJid,
      target.jid,
    );
  });

  test('isArcadeMoveOrDm gates the new DM formats per phase', async () => {
    const gate = (status: string, text: string) =>
      isArcadeMoveOrDm(
        {
          getActiveSessionForPlayerDm: () => ({
            gameType: 'werewolf',
            state: { status },
          }),
        } as unknown as ArcadeService,
        { remoteJid: JID.p2, senderJid: JID.p2, text },
      );
    assert.equal(gate('night', '3 seer'), true);
    assert.equal(gate('night', '3 penerawang'), true);
    assert.equal(gate('night', 'amuk darah 3 5'), true);
    assert.equal(gate('night', 'bloodlust 3 5'), true);
    assert.equal(gate('night', '3 xyz'), true); // gate matches shape; engine validates the role
    assert.equal(gate('night', 'halo bot'), false);
    assert.equal(gate('day_investigation', 'tanya 3 serigala'), true);
    assert.equal(gate('day_investigation', '3 seer'), false);
    assert.equal(gate('day_vote_dm', 'hakim 3'), true);
    assert.equal(gate('day_vote_dm', 'judge 3'), true);
    assert.equal(gate('day_vote_dm', '3'), true);
    assert.equal(gate('hunter_shot', '3'), true);
    assert.equal(gate('hunter_shot', 'skip'), true);
    assert.equal(gate('role_distribution', '3'), true);
    assert.equal(gate('role_distribution', 'tanya 3 seer'), false);
  });
});

describe('LID x PN matrix across LMS Quiz and Cash & Guns DM routing', () => {
  const LID = {
    host: '90000111@lid',
    p2: '90000222@lid',
  };
  const PN = {
    host: '6281110001@s.whatsapp.net',
    p2: '6281110002@s.whatsapp.net',
  };

  function makeAliasService(dir: string): ArcadeService {
    const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    svc.setIdentityAliasResolver((jid) => {
      if (jid === LID.host || jid === PN.host) return [LID.host, PN.host];
      if (jid === LID.p2 || jid === PN.p2) return [LID.p2, PN.p2];
      return [jid];
    });
    return svc;
  }

  test('normalizeWhatsAppUserJid preserves @lid domain', async () => {
    const { normalizeWhatsAppUserJid } = await import('../src/services/arcade/arcade-service.js');
    assert.equal(normalizeWhatsAppUserJid('90000111:4@lid'), '90000111@lid');
    assert.equal(normalizeWhatsAppUserJid('6281110001:2@s.whatsapp.net'), '6281110001@s.whatsapp.net');
  });

  test('LMS Quiz: host joins as LID/PN across the matrix and DM answer routes accurately', async () => {
    const cases: Array<[string, string, string, string]> = [
      [LID.host, PN.host, LID.p2, PN.p2],
      [PN.host, LID.host, PN.p2, LID.p2],
      [LID.host, LID.host, LID.p2, LID.p2],
    ];
    for (const [hostJoin, hostDm, p2Join, p2Dm] of cases) {
      const dir = mkdtempSync(join(tmpdir(), 'allybot-lms-lid-'));
      const svc = makeAliasService(dir);
      try {
        await svc.startGame({ groupJid: GROUP, gameType: 'lms_quiz', hostJid: hostJoin, hostName: 'Andi', renderPng: false });
        await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'JOIN', playerJid: p2Join, payload: { playerName: 'Budi' } } });
        const started = await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'START', playerJid: hostJoin } });
        assert.equal(started.result?.success, true, started.result?.error);
        const correct = started.result!.state.currentQuestion.correctOption as string;
        const wrong = correct === 'A' ? 'B' : 'A';

        const r1 = await svc.dispatchDirectMessageAction({ senderJid: hostDm, text: correct, renderPng: false });
        assert.equal(r1.handled, true);
        assert.equal(r1.result?.success, true, r1.result?.error);

        const r2 = await svc.dispatchDirectMessageAction({ senderJid: p2Dm, text: wrong, renderPng: false });
        assert.equal(r2.handled, true);
        assert.equal(r2.result?.isGameOver, true);
        assert.equal(r2.result?.winnerJids?.[0], hostJoin);
        assert.equal(svc.getActiveSession(GROUP), undefined);
      } finally {
        svc.shutdown();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('Cash & Guns: LID/PN shooters aim at LID/PN targets via @digits or mentionedJids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-cng-lid-'));
    const svc = makeAliasService(dir);
    try {
      await svc.startGame({ groupJid: GROUP, gameType: 'cash_and_guns', hostJid: LID.host, hostName: 'Andi', renderPng: false });
      await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'JOIN', playerJid: PN.p2, payload: { playerName: 'Budi' } } });
      await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'START', playerJid: PN.host } });

      // Host (stored as LID) sends DM from PN aiming at @<PN.p2>
      const aim1 = await svc.dispatchDirectMessageAction({
        senderJid: PN.host,
        text: `aim @${PN.p2.split('@')[0]} click`,
        renderPng: false,
      });
      assert.equal(aim1.handled, true);
      assert.equal(aim1.result?.success, true, aim1.result?.error);

      // P2 (stored as PN) sends DM from LID aiming at @<LID.host> via digits
      const aim2 = await svc.dispatchDirectMessageAction({
        senderJid: LID.p2,
        text: `aim @${LID.host.split('@')[0]} bang`,
        renderPng: false,
      });
      assert.equal(aim2.handled, true);
      assert.equal(aim2.result?.success, true, aim2.result?.error);
      assert.equal((svc.getActiveSession(GROUP)?.state as CashGunsState).status, 'courage');
    } finally {
      svc.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('LMS Quiz DM routing accepts dynamic prefixes like .lms A and /lms A', async () => {
    for (const dmText of ['.lms A', '/jawab B']) {
      const dir = mkdtempSync(join(tmpdir(), 'allybot-lms-prefix-'));
      const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
      try {
        await svc.startGame({
          groupJid: GROUP,
          gameType: 'lms_quiz',
          hostJid: PN.host,
          hostName: 'Andi',
          customConfig: {
            questions: [{
              id: 'Q1', category: 'Umum', prompt: 'Tes',
              options: { A: 'Satu', B: 'Dua', C: 'Tiga', D: 'Empat' },
              correctOption: 'A',
            }],
          },
          renderPng: false,
        });
        await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'JOIN', playerJid: PN.p2, payload: { playerName: 'Budi' } } });
        await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'START', playerJid: PN.host } });
        const out = await svc.dispatchDirectMessageAction({ senderJid: PN.host, text: dmText, renderPng: false });
        assert.equal(out.handled, true, dmText);
        assert.equal(out.result?.success, true, out.result?.error);
      } finally {
        svc.shutdown();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});


describe("Stop / cancel authorization (host, group admin, bot owner)", () => {
  async function createAuthHarness(opts?: {
    participants?: Array<{ jid: string; role: "member" | "admin" | "superadmin" }>;
    groupOwnerJid?: string;
    botOwnerJid?: string;
    aliases?: Record<string, string[]>;
  }) {
    const dir = mkdtempSync(join(tmpdir(), "allybot-arcade-stop-auth-"));
    const service = new ArcadeService({ dbPath: join(dir, "arcade.sqlite"), enableAutoTimers: false });
    const replies: string[] = [];

    const whatsapp = {
      isConnected: true,
      userJid: BOT_JID,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      sendText: async (_to: string, text: string) => {
        replies.push(text);
      },
      getGroupMetadata: async () => ({
        jid: GROUP,
        subject: "Test Group",
        ownerJid: opts?.groupOwnerJid,
        participants: [
          { jid: BOT_JID, role: "admin" as const },
          ...(opts?.participants ?? [
            { jid: JID.host, role: "member" as const },
            { jid: JID.p2, role: "member" as const },
            { jid: JID.p3, role: "admin" as const },
          ]),
        ],
      }),
    } as unknown as WhatsAppPort;

    const commands = new Map<string, CommandDefinition>();
    const config = {
      commandPrefix: PREFIX,
      botOwnerJid: opts?.botOwnerJid,
    };
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const gatekeeper = opts?.aliases
      ? {
          getIdentityAliases: (jid: string) => opts.aliases?.[jid] ?? [jid],
          getContextPolicy: () => "full",
          isOwner: () => false,
        }
      : undefined;
    const services = {
      has: (name: string) => name === "gatekeeper" && Boolean(gatekeeper),
      get: (name: string) => (name === "gatekeeper" ? gatekeeper : undefined),
    };

    const plugin = createArcadePlugin(whatsapp, { service });
    await plugin.load?.({
      logger,
      config,
      events: { on: () => {}, emit: async () => {} },
      commands: {
        register: (def: CommandDefinition) => {
          commands.set(def.name, def);
          for (const a of def.aliases ?? []) commands.set(a, def);
        },
      },
      services,
    } as unknown as PluginContext);

    const runRaw = async (text: string, senderJid: string, pushName = "Player") => {
      const tokens = text.slice(PREFIX.length).trim().split(/\s+/);
      const cmdName = tokens[0].toLowerCase();
      const def = commands.get(cmdName);
      assert.ok(def, `Command not registered: ${cmdName}`);
      const before = replies.length;
      const ctx = {
        message: {
          id: `msg-${++nextMessageId}`,
          remoteJid: GROUP,
          senderJid,
          pushName,
          text,
          timestamp: Date.now(),
          isGroup: true,
        },
        args: tokens.slice(1),
        prefix: PREFIX,
        command: def.name,
        config,
        logger,
        whatsapp,
        services,
        reply: async (msg: string) => {
          replies.push(msg);
        },
        react: async () => {},
      } as unknown as CommandContext;
      await def.handler(ctx);
      return replies.slice(before);
    };

    return {
      service,
      runRaw,
      cleanup: () => {
        service.shutdown();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  test("non-host non-admin member cannot stop/cancel/batal Werewolf", async () => {
    const h = await createAuthHarness();
    try {
      await h.runRaw("!ww open", JID.host, "Andi");
      assert.ok(h.service.getActiveSession(GROUP));

      for (const cmd of ["!ww stop", "!ww cancel", "!ww batal"]) {
        const out = await h.runRaw(cmd, JID.p2, "Budi");
        assert.match(out.join("\n"), /Hanya \*host game\* atau \*admin grup\*/i);
        assert.ok(h.service.getActiveSession(GROUP), `Session should remain active after ${cmd}`);
      }
    } finally {
      h.cleanup();
    }
  });

  test("host can stop Werewolf even when sending from @lid alias mapped via gatekeeper", async () => {
    const hostLid = "999888777666@lid";
    const h = await createAuthHarness({
      aliases: {
        [JID.host]: [JID.host, hostLid],
        [hostLid]: [hostLid, JID.host],
      },
    });
    try {
      await h.runRaw("!ww open", JID.host, "Andi");
      const out = await h.runRaw("!ww stop", hostLid, "Andi");
      assert.match(out.join("\n"), /telah dibatalkan/i);
      assert.equal(h.service.getActiveSession(GROUP), undefined);
    } finally {
      h.cleanup();
    }
  });

  test("group admin (admin/superadmin) can stop Werewolf", async () => {
    const h = await createAuthHarness({
      participants: [
        { jid: JID.host, role: "member" },
        { jid: JID.p3, role: "admin" },
        { jid: JID.p4, role: "superadmin" },
      ],
    });
    try {
      await h.runRaw("!ww open", JID.host, "Andi");
      const out1 = await h.runRaw("!ww stop", JID.p3, "Citra");
      assert.match(out1.join("\n"), /telah dibatalkan/i);
      assert.equal(h.service.getActiveSession(GROUP), undefined);

      await h.runRaw("!ww open", JID.host, "Andi");
      const out2 = await h.runRaw("!ww cancel", JID.p4, "Dewi");
      assert.match(out2.join("\n"), /telah dibatalkan/i);
      assert.equal(h.service.getActiveSession(GROUP), undefined);
    } finally {
      h.cleanup();
    }
  });

  test("bot owner can stop Werewolf", async () => {
    const h = await createAuthHarness({ botOwnerJid: JID.p5 });
    try {
      await h.runRaw("!ww open", JID.host, "Andi");
      const out = await h.runRaw("!ww stop", JID.p5, "Owner");
      assert.match(out.join("\n"), /telah dibatalkan/i);
      assert.equal(h.service.getActiveSession(GROUP), undefined);
    } finally {
      h.cleanup();
    }
  });

  test("non-host non-admin member also cannot stop Uno", async () => {
    const h = await createAuthHarness();
    try {
      await h.runRaw("!uno open", JID.host, "Andi");
      const out = await h.runRaw("!uno stop", JID.p2, "Budi");
      assert.match(out.join("\n"), /Hanya \*host game\* atau \*admin grup\*/i);
      assert.ok(h.service.getActiveSession(GROUP));
    } finally {
      h.cleanup();
    }
  });
});


// ============================================================================
// WEREWOLF V2 WAVE 2 ORCHESTRATOR CONTRACT TESTS
// Covers: Pre-flight admin check, sequential pacing & abort, arena gate,
// admin auto-demote/re-promote, dead host !ww stop, SQLite crash recovery,
// anonymous DM voting + 3-vote counter, Alpha double-kill, Sheriff shoot,
// Tracker, Mayor reveal, and Award Ceremony PNG delivery.
// ============================================================================

describe('Werewolf v2 Wave 2 Orchestrator, Arena Gate, Recovery & Award Ceremony', () => {
  const FAST_TIMING: Partial<WerewolfPacingTiming> = {
    prologueBeatMs: 5,
    roleDmDelayMs: 3,
    roleDmRetryDelayMs: 3,
    postRolePauseMs: 5,
    nightDmDelayMs: 3,
    night1TimeoutMs: 60_000,
    nightNTimeoutMs: 60_000,
    dawnBeatMs: 5,
    dayDiscussionSmallMs: 60_000,
    dayDiscussionMediumMs: 60_000,
    dayDiscussionLargeMs: 60_000,
    dayDiscussionWarningBeforeMs: 10_000,
    voteDmDelayMs: 3,
    voteTimeoutBaseMs: 60_000,
    voteCompensationPerPlayerMs: 100,
    voteResolutionBeatMs: 5,
    epilogueBeatMs: 5,
    awardBeatMs: 5,
    minDiscussionMs: 0,
    spectatorDmCooldownMs: 180_000,
    spectatorCollectiveWindowMs: 30_000,
    spectatorCollectiveCooldownMs: 60_000,
    deadMuteDurationMs: 600_000,
    enablePhaseTimers: false,
  };

  interface WwHarnessOptions {
    botRole?: 'admin' | 'superadmin' | 'member';
    participants?: Array<{ jid: string; role: 'member' | 'admin' | 'superadmin' }>;
    wasClosedBefore?: boolean;
    aliases?: Record<string, string[]>;
    timing?: Partial<WerewolfPacingTiming>;
    enableSendMedia?: boolean;
  }

  async function createWerewolfV2Harness(opts: WwHarnessOptions = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-v2-orch-'));
    const dbPath = join(dir, 'arcade.sqlite');
    const logger = {
      child: () => logger,
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as any;

    const moderationSuite = new GroupModerationSuiteService(dbPath, logger);
    const groupTexts: Array<{ text: string; mentions?: readonly string[] }> = [];
    const groupMedia: Array<{ payload: WhatsAppMediaPayload }> = [];
    const dmTexts: Array<{ to: string; text: string }> = [];
    const deletedKeys: Array<{ group: string; key: any }> = [];
    const settingUpdates: Array<{ group: string; setting: string }> = [];
    const participantUpdates: Array<{ group: string; jids: readonly string[]; action: string }> = [];
    const presenceUpdates: Array<{ jid: string; type: string }> = [];

    const participants = [
      { jid: BOT_JID, role: opts.botRole ?? ('admin' as const) },
      ...(opts.participants ?? [
        { jid: JID.host, role: 'member' as const },
        { jid: JID.p2, role: 'member' as const },
        { jid: JID.p3, role: 'member' as const },
        { jid: JID.p4, role: 'member' as const },
        { jid: JID.p5, role: 'member' as const },
      ]),
    ];

    const whatsapp = {
      isConnected: true,
      userJid: BOT_JID,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      getGroupMetadata: async () => ({
        jid: GROUP,
        subject: 'Werewolf Arena',
        announce: opts.wasClosedBefore ?? false,
        participants,
      }),
      groupSettingUpdate: async (group: string, setting: string) => {
        settingUpdates.push({ group, setting });
      },
      groupParticipantsUpdate: async (group: string, jids: readonly string[], action: string) => {
        participantUpdates.push({ group, jids: [...jids], action });
        return jids.map((j) => ({ participantJid: j, status: 'ok' }));
      },
      sendPresenceUpdate: async (jid: string, type: string) => {
        presenceUpdates.push({ jid, type });
      },
      deleteMessage: async (group: string, key: any) => {
        deletedKeys.push({ group, key });
      },
      sendText: async (to: string, text: string, sendOpts?: { mentions?: readonly string[] }) => {
        if (to.endsWith('@g.us')) {
          groupTexts.push({ text, mentions: sendOpts?.mentions });
        } else {
          dmTexts.push({ to, text });
        }
      },
      ...(opts.enableSendMedia
        ? {
            sendMedia: async (to: string, payload: WhatsAppMediaPayload) => {
              if (to.endsWith('@g.us')) {
                groupMedia.push({ payload });
                if (payload.caption) {
                  groupTexts.push({ text: payload.caption, mentions: payload.mentions });
                }
              } else {
                dmTexts.push({ to, text: payload.caption ?? '' });
              }
            },
          }
        : {}),
    } as unknown as WhatsAppPort;

    const service = new ArcadeService({
      dbPath,
      enableAutoTimers: false,
      whatsapp,
      moderationSuite,
    });

    const gatekeeper = opts.aliases
      ? {
          name: 'gatekeeper',
          getIdentityAliases: (jid: string) => opts.aliases?.[jid] ?? [jid],
          getContextPolicy: () => 'full',
          isOwner: () => false,
        }
      : undefined;

    const services = {
      has: (name: string) =>
        (name === 'gatekeeper' && Boolean(gatekeeper)) || name === 'group-moderation-suite',
      get: (name: string) => {
        if (name === 'gatekeeper') return gatekeeper;
        if (name === 'group-moderation-suite') return moderationSuite;
        return undefined;
      },
    };

    const commands = new Map<string, CommandDefinition>();
    const messageListeners: Array<(msg: CoreMessage) => Promise<void> | void> = [];
    const gates = new Map<string, MessageGate>();
    const config = { commandPrefix: PREFIX };

    const plugin = createArcadePlugin(whatsapp, {
      service,
      moderationSuite,
      werewolfTiming: { ...FAST_TIMING, ...(opts.timing ?? {}) },
    });

    await plugin.load?.({
      logger,
      config,
      events: {
        on: (event: string, listener: (msg: CoreMessage) => Promise<void> | void) => {
          if (event === 'message.received') messageListeners.push(listener);
        },
      },
      commands: {
        register: (def: CommandDefinition) => {
          commands.set(def.name, def);
          for (const alias of def.aliases ?? []) commands.set(alias, def);
        },
      },
      services,
      messageGates: {
        register: (name: string, gate: MessageGate) => {
          gates.set(name, gate);
          return () => gates.delete(name);
        },
      },
    } as unknown as PluginContext);

    const runCmd = async (
      text: string,
      senderJid: string,
      pushName = 'Player',
      remoteJid = GROUP,
    ): Promise<string[]> => {
      const tokens = text.trim().slice(PREFIX.length).split(/\s+/);
      const head = tokens[0].toLowerCase();
      const def = commands.get(head);
      assert.ok(def, `missing command ${head}`);
      const out: string[] = [];
      await def.handler({
        message: {
          id: `WW-${++nextMessageId}`,
          remoteJid,
          senderJid,
          pushName,
          text,
          timestamp: Date.now(),
          fromMe: false,
        },
        args: tokens.slice(1),
        commandName: head,
        prefix: PREFIX,
        config,
        logger,
        services,
        whatsapp,
        reply: async (t: string) => {
          out.push(t);
        },
        react: async () => undefined,
      } as unknown as CommandContext);
      return out;
    };

    const evaluateGate = async (msg: Partial<CoreMessage> & { senderJid: string }) => {
      const gate = gates.get('werewolf-arena-gate');
      assert.ok(gate, 'werewolf-arena-gate must be registered');
      return await gate({
        id: msg.id ?? `G-${++nextMessageId}`,
        remoteJid: msg.remoteJid ?? GROUP,
        senderJid: msg.senderJid,
        pushName: msg.pushName ?? 'Player',
        text: msg.text,
        media: msg.media,
        quotedMedia: msg.quotedMedia,
        nonTextKind: msg.nonTextKind,
        isForwarded: msg.isForwarded,
        rawKey: msg.rawKey,
        timestamp: msg.timestamp ?? Date.now(),
        fromMe: msg.fromMe ?? false,
      });
    };

    const emitDm = async (senderJid: string, text: string) => {
      const msg: CoreMessage = {
        id: `DM-${++nextMessageId}`,
        remoteJid: senderJid,
        senderJid,
        pushName: 'Player',
        text,
        timestamp: Date.now(),
        fromMe: false,
      };
      for (const listener of messageListeners) {
        await listener(msg);
      }
    };

    const emitGroup = async (senderJid: string, text: string, pushName = 'Player') => {
      const msg: CoreMessage = {
        id: `GRP-${++nextMessageId}`,
        remoteJid: GROUP,
        senderJid,
        pushName,
        text,
        timestamp: Date.now(),
        fromMe: false,
      };
      for (const listener of messageListeners) {
        await listener(msg);
      }
    };

    return {
      dir,
      dbPath,
      logger,
      service,
      moderationSuite,
      whatsapp,
      groupTexts,
      groupMedia,
      dmTexts,
      deletedKeys,
      settingUpdates,
      participantUpdates,
      presenceUpdates,
      gates,
      runCmd,
      evaluateGate,
      emitDm,
      emitGroup,
      cleanup: () => {
        service.shutdown();
        moderationSuite.shutdown();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  test('Pre-flight check: rejects when bot is not group admin, in DM, or with <5 players', async () => {
    const hNonAdmin = await createWerewolfV2Harness({ botRole: 'member' });
    try {
      const out = await hNonAdmin.runCmd('!ww start', JID.host, 'Andi');
      assert.match(out.join('\n'), /Admin Grup/i);
      assert.equal(hNonAdmin.service.getActiveSession(GROUP), undefined);

      const dmOut = await hNonAdmin.runCmd('!ww start', JID.host, 'Andi', JID.host);
      assert.match(dmOut.join('\n'), /grup/i);
    } finally {
      hNonAdmin.cleanup();
    }

    const hFew = await createWerewolfV2Harness({ botRole: 'admin' });
    try {
      await hFew.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4'] as const) {
        await hFew.runCmd('!ww join', JID[who], NAMES[who]);
      }
      const startOut = await hFew.runCmd('!ww start', JID.host, 'Andi');
      assert.match(startOut.join('\n'), /5–16|Minimal butuh \*5/i);
      assert.equal(hFew.service.getActiveSession(GROUP)?.state.status, 'lobby');
    } finally {
      hFew.cleanup();
    }
  });

  test('Sequential pacing: prologue -> role_distribution -> night with composing & lock; !ww stop aborts immediately', async () => {
    // 1. Full prologue -> role_distribution -> night progression
    const h = await createWerewolfV2Harness();
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');

      await vi.waitFor(
        () => {
          assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night');
        },
        { timeout: 2500 },
      );

      assert.ok(h.settingUpdates.some((s) => s.setting === 'announcement'), 'group must be locked');
      assert.ok(h.presenceUpdates.some((p) => p.type === 'composing'), 'composing presence must be sent');
      assert.ok(h.dmTexts.length >= 5, 'role cards + night prompts must be sent via DM');
    } finally {
      h.cleanup();
    }

    // 2. Abort mid-prologue on !ww stop: zero subsequent beats, unlocked group, no awards
    const hAbort = await createWerewolfV2Harness({
      timing: { prologueBeatMs: 120, roleDmDelayMs: 50, postRolePauseMs: 200 },
    });
    try {
      await hAbort.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await hAbort.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await hAbort.runCmd('!ww start', JID.host, 'Andi');

      // Stop while prologue is mid-flight
      await new Promise((r) => setTimeout(r, 40));
      const stopOut = await hAbort.runCmd('!ww stop', JID.host, 'Andi');
      assert.match(stopOut.join('\n'), /dibatalkan/i);
      assert.equal(hAbort.service.getActiveSession(GROUP), undefined);

      const textsAtStop = hAbort.groupTexts.length;
      const dmsAtStop = hAbort.dmTexts.length;
      await new Promise((r) => setTimeout(r, 260));

      assert.equal(hAbort.groupTexts.length, textsAtStop, 'no prologue/role beats may fire after !ww stop');
      assert.equal(hAbort.dmTexts.length, dmsAtStop, 'no role DMs may fire after !ww stop');
      assert.ok(
        hAbort.settingUpdates.some((s) => s.setting === 'not_announcement'),
        'group must be unlocked on !ww stop',
      );
      assert.equal(hAbort.service.getWerewolfRecovery(GROUP), undefined);
    } finally {
      hAbort.cleanup();
    }
  });

  test('werewolf-arena-gate: spectator delete + no DM + collective reminder, media/forward 2x warn-to-eliminate, quotedMedia allowed, @lid alias & vote block', async () => {
    const p2Lid = '777000222@lid';
    const spec1 = '6289990001@s.whatsapp.net';
    const spec2 = '6289990002@s.whatsapp.net';
    const spec3 = '6289990003@s.whatsapp.net';

    const h = await createWerewolfV2Harness({
      aliases: {
        [JID.p2]: [JID.p2, p2Lid],
        [p2Lid]: [p2Lid, JID.p2],
      },
    });
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');
      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2000,
      });

      // Transition to day_investigation
      const resNight = await h.service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'RESOLVE_NIGHT', playerJid: JID.host },
      });
      assert.equal(resNight.result?.success, true);
      if (resNight.result?.state.status === 'dawn_transition') {
        await h.service.dispatchAction({
          groupJid: GROUP,
          renderPng: false,
          action: { type: 'ADVANCE_DAWN', playerJid: JID.host },
        });
      }
      assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_investigation');

      // 1. Alive player via @lid alias with plain text replying to quotedMedia -> ALLOWED!
      const replyQuotedMedia = await h.evaluateGate({
        senderJid: p2Lid,
        text: 'aku curiga sama nomor 4 nih',
        quotedMedia: { kind: 'image', quoted: true },
      });
      assert.equal(replyQuotedMedia.allowed, true, 'plain text reply to quotedMedia MUST be allowed');

      // 2. Vote command blocked during day_investigation
      const blockedVote = await h.evaluateGate({
        senderJid: JID.host,
        text: '!ww vote 3',
      });
      assert.equal(blockedVote.allowed, false);
      assert.match(h.groupTexts[h.groupTexts.length - 1].text, /belum dibuka|diskusi/i);

      // 3. Spectators: delete via rawKey, NO DM to non-players (anti-spam PR #130), collective reminder on 3 distinct spectators
      const rawKey1 = { id: 'SPEC-1', remoteJid: GROUP, participant: spec1, fromMe: false };
      const s1a = await h.evaluateGate({ senderJid: spec1, text: 'hai', rawKey: rawKey1 });
      assert.equal(s1a.allowed, false);
      assert.deepEqual(h.deletedKeys[h.deletedKeys.length - 1].key, rawKey1);
      const spec1DmsBefore = h.dmTexts.filter((d) => d.to === spec1).length;
      assert.equal(spec1DmsBefore, 0);

      // Repeat -> deleted, still NO DM to spectator
      const s1b = await h.evaluateGate({ senderJid: spec1, text: 'hai lagi' });
      assert.equal(s1b.allowed, false);
      assert.equal(h.dmTexts.filter((d) => d.to === spec1).length, 0);

      // 2 more distinct spectators -> triggers collective group reminder (3 distinct within 30s)
      await h.evaluateGate({ senderJid: spec2, text: 'nonton ah' });
      await h.evaluateGate({ senderJid: spec3, text: 'seru nih' });
      assert.ok(
        h.groupTexts.some((g) => /Pengingat Arena Werewolf/i.test(g.text)),
        'expected collective reminder for >=3 distinct spectators',
      );

      // 4. Alive player banned content: Warn 1 (media) -> (1/2); Warn 2 (isForwarded) -> MODERATE_ELIMINATE + mute!
      const aliveVictim = (h.service.getActiveSession(GROUP)!.state as WerewolfState).players.find(
        (p) => !p.isEliminated && p.role === 'villager',
      )!;
      const w1 = await h.evaluateGate({
        senderJid: aliveVictim.jid,
        text: '',
        media: { kind: 'sticker' },
      });
      assert.equal(w1.allowed, false);
      assert.equal(w1.reason, 'werewolf-media-warn-1');
      assert.ok(h.groupTexts.some((g) => g.text.includes('(1/2)')));

      const w2 = await h.evaluateGate({
        senderJid: aliveVictim.jid,
        text: 'pesan forward',
        isForwarded: true,
      });
      assert.equal(w2.allowed, false);
      assert.equal(w2.reason, 'werewolf-media-eliminated');

      const curSession = h.service.getActiveSession(GROUP);
      if (curSession) {
        const updatedVictim = (curSession.state as WerewolfState).players.find(
          (p) => p.jid === aliveVictim.jid,
        )!;
        assert.equal(updatedVictim.isEliminated, true);
        assert.equal(updatedVictim.eliminatedBy, 'moderation');
      }
      assert.equal(
        h.moderationSuite.isMuted(GROUP, aliveVictim.jid),
        true,
        'eliminated player must be muted with system:werewolf:dead',
      );
    } finally {
      h.cleanup();
    }
  });

  test('Admin auto-demote (never superadmin), demoted admin & dead host !ww stop, and SQLite crash recovery', async () => {
    const spectatorAdmin = '6287770001@s.whatsapp.net';
    const spectatorSuperAdmin = '6287770002@s.whatsapp.net';
    const h = await createWerewolfV2Harness({
      participants: [
        { jid: JID.host, role: 'member' },
        { jid: JID.p2, role: 'admin' }, // playing ordinary admin
        { jid: JID.p3, role: 'member' },
        { jid: JID.p4, role: 'member' },
        { jid: JID.p5, role: 'member' },
        { jid: spectatorAdmin, role: 'admin' },
        { jid: spectatorSuperAdmin, role: 'superadmin' },
      ],
    });
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');
      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2000,
      });

      // Spectator ordinary admin was auto-demoted; superadmin was NEVER demoted
      const demoteCalls = h.participantUpdates.filter((u) => u.action === 'demote');
      assert.ok(
        demoteCalls.some((c) => c.jids.includes(spectatorAdmin)),
        'spectator ordinary admin should be auto-demoted',
      );
      assert.ok(
        !demoteCalls.some((c) => c.jids.includes(spectatorSuperAdmin)),
        'superadmin must NEVER be demoted',
      );

      // Simulate host dying -> dead host is STILL exempt in arena gate and allowed to !ww stop!
      const wwState = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      wwState.players.find((p) => p.jid === JID.host)!.isEliminated = true;
      const stopGateCheck = await h.evaluateGate({ senderJid: JID.host, text: '!ww stop' });
      assert.equal(stopGateCheck.allowed, true, 'dead host !ww stop must bypass arena gate');

      // Temporarily demoted spectatorAdmin (even if no longer admin in metadata) is in originalAdminJids -> can !ww stop!
      const stopOut = await h.runCmd('!ww stop', spectatorAdmin, 'SpecAdmin');
      assert.match(stopOut.join('\n'), /dibatalkan/i);

      // Re-promoted & unlocked on !ww stop
      const promoteCalls = h.participantUpdates.filter((u) => u.action === 'promote');
      assert.ok(
        promoteCalls.some((c) => c.jids.includes(spectatorAdmin)),
        'demoted admin must be re-promoted on !ww stop',
      );
      assert.ok(h.settingUpdates.some((s) => s.setting === 'not_announcement'));
    } finally {
      h.cleanup();
    }

    // SQLite Crash Recovery test on startup initialize()
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-crash-rec-'));
    const dbPath = join(dir, 'arcade.sqlite');
    const logger = { child: () => logger, debug() {}, info() {}, warn() {}, error() {} } as any;
    const modSuite = new GroupModerationSuiteService(dbPath, logger);
    try {
      const crashedSvc = new ArcadeService({ dbPath, moderationSuite: modSuite });
      crashedSvc.saveWerewolfRecovery({
        groupJid: GROUP,
        gameId: 'WW-CRASH-1',
        wasClosedBefore: false,
        originalAdminJids: [spectatorAdmin],
        demotedAdminJids: [spectatorAdmin],
      });
      modSuite.muteForSystem(GROUP, JID.p2, 'system:werewolf:dead', 300_000);
      assert.equal(modSuite.isMuted(GROUP, JID.p2), true);
      crashedSvc.shutdown();

      // Restart with fresh ArcadeService instance and call initialize()
      const recoveredSettings: string[] = [];
      const recoveredPromotes: string[] = [];
      const mockWa = {
        isConnected: true,
        onMessage: () => () => undefined,
        onGroupParticipantUpdate: () => () => undefined,
        onConnectionState: () => () => undefined,
        groupSettingUpdate: async (_g: string, setting: string) => {
          recoveredSettings.push(setting);
        },
        groupParticipantsUpdate: async (_g: string, jids: readonly string[], action: string) => {
          if (action === 'promote') recoveredPromotes.push(...jids);
          return jids.map((j) => ({ participantJid: j, status: 'ok' }));
        },
      } as unknown as WhatsAppPort;

      const restartedSvc = new ArcadeService({
        dbPath,
        whatsapp: mockWa,
        moderationSuite: modSuite,
      });
      await restartedSvc.initialize();

      assert.deepEqual(recoveredSettings, ['not_announcement']);
      assert.deepEqual(recoveredPromotes, [spectatorAdmin]);
      assert.equal(modSuite.isMuted(GROUP, JID.p2), false, 'WW system mutes must be cleared on crash recovery');
      assert.equal(restartedSvc.getWerewolfRecovery(GROUP), undefined);
      restartedSvc.shutdown();
    } finally {
      modSuite.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('DM routing supports Alpha Wolf double-kill (double 3 5 / 3 5), Sheriff shoot (shoot/tembak), and Tracker (track/lacak)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-v2-roles-'));
    const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    try {
      const pJids = Array.from({ length: 9 }, (_, i) => `628555000${i + 1}@s.whatsapp.net`);
      // Rotation roles are drawn per seed now (rebalance §20) — find a seed
      // that allocates Sheriff + Tracker at N=9 (Alpha Wolf is fixed there).
      let seed = 1;
      for (; seed <= 500; seed++) {
        const roles = allocateWerewolfRoles(9, seed).roles;
        if (roles.includes('sheriff') && roles.includes('tracker')) break;
      }
      assert.ok(seed <= 500, 'no seed allocates sheriff + tracker at N=9');
      await svc.startGame({
        groupJid: GROUP,
        gameType: 'werewolf',
        hostJid: pJids[0],
        hostName: 'P1',
        customConfig: { seed },
        renderPng: false,
      });
      for (let i = 1; i < pJids.length; i += 1) {
        await svc.dispatchAction({
          groupJid: GROUP,
          renderPng: false,
          action: { type: 'JOIN', playerJid: pJids[i], payload: { playerName: `P${i + 1}` } },
        });
      }
      await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'START', playerJid: pJids[0] } });
      await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'ADVANCE_PROLOGUE', playerJid: pJids[0] } });
      await svc.dispatchAction({ groupJid: GROUP, renderPng: false, action: { type: 'START_NIGHT', playerJid: pJids[0] } });

      // Advance cleanly to Night 2 so Alpha Bloodlust and Sheriff pistol are unlocked!
      const s = svc.getActiveSession(GROUP)!.state as WerewolfState;
      s.day = 2;

      const alpha = s.players.find((p) => p.role === 'alpha_wolf')!;
      const sheriff = s.players.find((p) => p.role === 'sheriff')!;
      const tracker = s.players.find((p) => p.role === 'tracker')!;
      assert.ok(alpha && sheriff && tracker, '9-player game must include alpha_wolf, sheriff, tracker');

      const targets = s.players.filter((p) => p.role !== 'alpha_wolf' && p.jid !== sheriff.jid && p.jid !== tracker.jid);

      // Alpha double-kill via "double <n1> <n2>"
      const alphaRes1 = await svc.dispatchDirectMessageAction({
        senderJid: alpha.jid,
        text: `double ${targets[0].seat} ${targets[1].seat}`,
        renderPng: false,
      });
      assert.equal(alphaRes1.handled, true);
      assert.equal(alphaRes1.result?.success, true, alphaRes1.result?.error);
      assert.equal(
        (svc.getActiveSession(GROUP)!.state as WerewolfState).nightActions.alphaSecondTargetJid,
        targets[1].jid,
      );

      // Alpha double-kill via bare "<n1> <n2>"
      const alphaRes2 = await svc.dispatchDirectMessageAction({
        senderJid: alpha.jid,
        text: `${targets[1].seat} ${targets[2].seat}`,
        renderPng: false,
      });
      assert.equal(alphaRes2.result?.success, true, alphaRes2.result?.error);
      assert.equal(
        (svc.getActiveSession(GROUP)!.state as WerewolfState).nightActions.alphaSecondTargetJid,
        targets[2].jid,
      );

      // Sheriff shoot via "shoot <n>" and "tembak <n>"
      const sheriffRes1 = await svc.dispatchDirectMessageAction({
        senderJid: sheriff.jid,
        text: `shoot ${targets[0].seat}`,
        renderPng: false,
      });
      assert.equal(sheriffRes1.result?.success, true, sheriffRes1.result?.error);
      assert.equal(
        (svc.getActiveSession(GROUP)!.state as WerewolfState).nightActions.sheriffTargetJid,
        targets[0].jid,
      );

      const sheriffRes2 = await svc.dispatchDirectMessageAction({
        senderJid: sheriff.jid,
        text: `tembak ${targets[1].seat}`,
        renderPng: false,
      });
      assert.equal(sheriffRes2.result?.success, true, sheriffRes2.result?.error);
      assert.equal(
        (svc.getActiveSession(GROUP)!.state as WerewolfState).nightActions.sheriffTargetJid,
        targets[1].jid,
      );

      // Tracker via "track <n>" and "lacak <n>"
      const trackRes = await svc.dispatchDirectMessageAction({
        senderJid: tracker.jid,
        text: `lacak ${alpha.seat}`,
        renderPng: false,
      });
      assert.equal(trackRes.result?.success, true, trackRes.result?.error);
      assert.equal(
        (svc.getActiveSession(GROUP)!.state as WerewolfState).nightActions.trackerTargetJid,
        alpha.jid,
      );
    } finally {
      svc.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Full DM anonymous voting (3-vote counter) -> epilogue_win -> Award Ceremony PNGs -> finished & full cleanup', async () => {
    const spectatorAdmin = '6288880001@s.whatsapp.net';
    const h = await createWerewolfV2Harness({
      enableSendMedia: true,
      participants: [
        { jid: JID.host, role: 'member' },
        { jid: JID.p2, role: 'member' },
        { jid: JID.p3, role: 'member' },
        { jid: JID.p4, role: 'member' },
        { jid: JID.p5, role: 'member' },
        { jid: spectatorAdmin, role: 'admin' },
      ],
    });
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');

      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2500,
      });

      const sNight = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      const wolf = sNight.players.find((p) => p.role === 'werewolf')!;
      const seer = sNight.players.find((p) => p.role === 'seer')!;
      const guardian = sNight.players.find((p) => p.role === 'guardian')!;
      const villager = sNight.players.find((p) => p.role === 'villager')!;

      // Night 1: Wolf attacks villager, Guardian saves villager (triggers Miracle Shield!), Seer checks wolf (triggers All-Seeing Eye!)
      await h.emitDm(wolf.jid, String(villager.seat));
      await h.emitDm(guardian.jid, String(villager.seat));
      await h.emitDm(seer.jid, String(wolf.seat));

      await vi.waitFor(
        () => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_investigation'),
        { timeout: 2500 },
      );

      // Open DM voting
      await h.runCmd('!ww sidang', JID.host, 'Andi');
      await vi.waitFor(
        () => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_vote_dm'),
        { timeout: 2500 },
      );

      // All 4 non-wolves vote for the wolf via DM, wolf votes skip -> triggers 3-vote anonymous counter, then villagers win!
      const nonWolves = sNight.players.filter((p) => p.jid !== wolf.jid);
      await h.emitDm(nonWolves[0].jid, String(wolf.seat));
      await h.emitDm(nonWolves[1].jid, String(wolf.seat));
      await h.emitDm(nonWolves[2].jid, String(wolf.seat));

      // Verify 3-vote anonymous progress counter posted without naming voters
      const progressMsg = h.groupTexts.find((g) => /Progres Sidang Rahasia/i.test(g.text));
      assert.ok(progressMsg, 'expected anonymous 3-vote progress counter');
      assert.ok(progressMsg.text.includes('3/5'), progressMsg.text);
      for (const nv of nonWolves.slice(0, 3)) {
        assert.ok(!progressMsg.text.includes(nv.name), 'progress counter must NOT name voters');
      }

      // Remaining 2 votes complete the ballot -> vote_resolution -> epilogue_win -> award_ceremony -> finished!
      await h.emitDm(nonWolves[3].jid, String(wolf.seat));
      await h.emitDm(wolf.jid, 'skip');

      await vi.waitFor(
        () => {
          assert.equal(h.service.getActiveSession(GROUP), undefined);
          assert.ok(
            h.groupTexts.some((g) => /PENGUNGKAPAN PERAN & KRONOLOGI/i.test(g.text)),
            'expected final role reveal & chronology',
          );
        },
        { timeout: 5000 },
      );

      // Award Ceremony sent PNG card(s) with @mention caption
      const awardPngs = h.groupMedia.filter(
        (m) => m.payload.mimeType === 'image/png' && /WEREWOLF AWARD/i.test(m.payload.caption ?? ''),
      );
      assert.ok(awardPngs.length >= 1, 'expected at least 1 rendered PNG award card');
      const pngMagic = Buffer.from(awardPngs[0].payload.data.slice(0, 4)).toString('hex');
      assert.equal(pngMagic, '89504e47', 'award buffer must be valid PNG');
      assert.ok((awardPngs[0].payload.mentions?.length ?? 0) >= 1, 'award card must @mention recipient');

      // Final cleanup: group unlocked, demoted admin re-promoted, recovery row removed
      assert.equal(
        h.settingUpdates[h.settingUpdates.length - 1]?.setting,
        'not_announcement',
        'group must be unlocked after finish',
      );
      assert.ok(
        h.participantUpdates.some((u) => u.action === 'promote' && u.jids.includes(spectatorAdmin)),
        'demoted admin must be re-promoted after finish',
      );
      assert.equal(h.service.getWerewolfRecovery(GROUP), undefined);
    } finally {
      h.cleanup();
    }
  });
});


// ============================================================================
// WAVE 3 AUDIT REGRESSION SUITE (#1, #3, #4, #6, #7, #10b/c, #11, #12)
// ============================================================================

describe('Werewolf v2 Wave 3 Audit Regression Tests', () => {
  const LIVE_FAST_TIMING: Partial<WerewolfPacingTiming> = {
    prologueBeatMs: 3,
    roleDmDelayMs: 2,
    roleDmRetryDelayMs: 2,
    postRolePauseMs: 3,
    nightDmDelayMs: 2,
    night1TimeoutMs: 120,
    nightNTimeoutMs: 120,
    dawnBeatMs: 3,
    dayDiscussionSmallMs: 140,
    dayDiscussionMediumMs: 140,
    dayDiscussionLargeMs: 140,
    dayDiscussionWarningBeforeMs: 40,
    voteDmDelayMs: 2,
    voteTimeoutBaseMs: 120,
    voteCompensationPerPlayerMs: 5,
    voteResolutionBeatMs: 3,
    epilogueBeatMs: 3,
    awardBeatMs: 3,
    minDiscussionMs: 0,
    spectatorDmCooldownMs: 180_000,
    spectatorCollectiveWindowMs: 30_000,
    spectatorCollectiveCooldownMs: 60_000,
    deadMuteDurationMs: 600_000,
    enablePhaseTimers: true,
  };

  async function createLiveHarness(opts?: {
    timing?: Partial<WerewolfPacingTiming>;
    participants?: Array<{ jid: string; role: 'member' | 'admin' | 'superadmin' }>;
    demoteGate?: () => Promise<void>;
    enableSendMedia?: boolean;
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-w3-'));
    const dbPath = join(dir, 'arcade.sqlite');
    const logger = { child: () => logger, debug() {}, info() {}, warn() {}, error() {} } as any;
    const moderationSuite = new GroupModerationSuiteService(dbPath, logger);

    const groupTexts: Array<{ text: string; mentions?: readonly string[] }> = [];
    const groupMedia: Array<{ payload: WhatsAppMediaPayload }> = [];
    const dmTexts: Array<{ to: string; text: string }> = [];
    const deletedKeys: Array<{ group: string; key: any }> = [];
    const settingUpdates: Array<{ group: string; setting: string }> = [];
    const participantUpdates: Array<{ group: string; jids: readonly string[]; action: string }> = [];

    const participants = [
      { jid: BOT_JID, role: 'admin' as const },
      ...(opts?.participants ?? [
        { jid: JID.host, role: 'member' as const },
        { jid: JID.p2, role: 'member' as const },
        { jid: JID.p3, role: 'member' as const },
        { jid: JID.p4, role: 'member' as const },
        { jid: JID.p5, role: 'member' as const },
      ]),
    ];

    const whatsapp = {
      isConnected: true,
      userJid: BOT_JID,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      getGroupMetadata: async () => ({
        jid: GROUP,
        subject: 'Werewolf Live Audit',
        announce: false,
        participants,
      }),
      groupSettingUpdate: async (group: string, setting: string) => {
        settingUpdates.push({ group, setting });
      },
      groupParticipantsUpdate: async (group: string, jids: readonly string[], action: string) => {
        if (action === 'demote' && opts?.demoteGate) {
          await opts.demoteGate();
        }
        participantUpdates.push({ group, jids: [...jids], action });
        return jids.map((j) => ({ participantJid: j, status: 'ok' }));
      },
      sendPresenceUpdate: async () => undefined,
      deleteMessage: async (group: string, key: any) => {
        deletedKeys.push({ group, key });
      },
      sendText: async (to: string, text: string, sendOpts?: { mentions?: readonly string[] }) => {
        if (to.endsWith('@g.us')) groupTexts.push({ text, mentions: sendOpts?.mentions });
        else dmTexts.push({ to, text });
      },
      ...(opts?.enableSendMedia
        ? {
            sendMedia: async (to: string, payload: WhatsAppMediaPayload) => {
              if (to.endsWith('@g.us')) {
                groupMedia.push({ payload });
                if (payload.caption) groupTexts.push({ text: payload.caption, mentions: payload.mentions });
              } else {
                dmTexts.push({ to, text: payload.caption ?? '' });
              }
            },
          }
        : {}),
    } as unknown as WhatsAppPort;

    const service = new ArcadeService({
      dbPath,
      enableAutoTimers: true,
      whatsapp,
      moderationSuite,
    });

    const commands = new Map<string, CommandDefinition>();
    const messageListeners: Array<(msg: CoreMessage) => Promise<void> | void> = [];
    const gates = new Map<string, MessageGate>();
    const config = { commandPrefix: PREFIX };
    const services = {
      has: (name: string) => name === 'group-moderation-suite',
      get: (name: string) => (name === 'group-moderation-suite' ? moderationSuite : undefined),
    };

    const plugin = createArcadePlugin(whatsapp, {
      service,
      moderationSuite,
      werewolfTiming: { ...LIVE_FAST_TIMING, ...(opts?.timing ?? {}) },
    });

    await plugin.load?.({
      logger,
      config,
      events: {
        on: (event: string, listener: (msg: CoreMessage) => Promise<void> | void) => {
          if (event === 'message.received') messageListeners.push(listener);
        },
      },
      commands: {
        register: (def: CommandDefinition) => {
          commands.set(def.name, def);
          for (const alias of def.aliases ?? []) commands.set(alias, def);
        },
      },
      services,
      messageGates: {
        register: (name: string, gate: MessageGate) => {
          gates.set(name, gate);
          return () => gates.delete(name);
        },
      },
    } as unknown as PluginContext);

    const runCmd = async (text: string, senderJid: string, pushName = 'Player'): Promise<string[]> => {
      const tokens = text.trim().slice(PREFIX.length).split(/\s+/);
      const head = tokens[0].toLowerCase();
      const def = commands.get(head);
      assert.ok(def, `missing command ${head}`);
      const out: string[] = [];
      await def.handler({
        message: {
          id: `W3-${++nextMessageId}`,
          remoteJid: GROUP,
          senderJid,
          pushName,
          text,
          timestamp: Date.now(),
          fromMe: false,
        },
        args: tokens.slice(1),
        commandName: head,
        prefix: PREFIX,
        config,
        logger,
        services,
        whatsapp,
        reply: async (t: string) => {
          out.push(t);
        },
        react: async () => undefined,
      } as unknown as CommandContext);
      return out;
    };

    const evaluateGate = async (msg: Partial<CoreMessage> & { senderJid: string }) => {
      const gate = gates.get('werewolf-arena-gate');
      assert.ok(gate);
      return await gate({
        id: msg.id ?? `W3G-${++nextMessageId}`,
        remoteJid: msg.remoteJid ?? GROUP,
        senderJid: msg.senderJid,
        pushName: msg.pushName ?? 'Player',
        text: msg.text,
        media: msg.media,
        quotedMedia: msg.quotedMedia,
        nonTextKind: msg.nonTextKind,
        isForwarded: msg.isForwarded,
        rawKey: msg.rawKey,
        timestamp: msg.timestamp ?? Date.now(),
        fromMe: msg.fromMe ?? false,
      });
    };

    const emitDm = async (senderJid: string, text: string) => {
      for (const listener of messageListeners) {
        await listener({
          id: `W3DM-${++nextMessageId}`,
          remoteJid: senderJid,
          senderJid,
          pushName: 'Player',
          text,
          timestamp: Date.now(),
          fromMe: false,
        });
      }
    };

    const emitGroup = async (senderJid: string, text: string, pushName = 'Player') => {
      for (const listener of messageListeners) {
        await listener({
          id: `W3GRP-${++nextMessageId}`,
          remoteJid: GROUP,
          senderJid,
          pushName,
          text,
          timestamp: Date.now(),
          fromMe: false,
        });
      }
    };

    return {
      dir,
      dbPath,
      service,
      moderationSuite,
      groupTexts,
      groupMedia,
      dmTexts,
      deletedKeys,
      settingUpdates,
      participantUpdates,
      runCmd,
      evaluateGate,
      emitDm,
      emitGroup,
      cleanup: () => {
        service.shutdown();
        moderationSuite.shutdown();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  test('#1 CRITICAL: Live phase sub-timers survive player actions (NIGHT_ACTION, STATUS, siap vote, VOTE)', async () => {
    const h = await createLiveHarness();
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');

      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2000,
      });

      // Wait until night timer is armed (after night DMs finish)
      await vi.waitFor(
        () => assert.ok((h.service.getActiveSession(GROUP)?.extraTimers.size ?? 0) >= 1),
        { timeout: 1500 },
      );

      // 1. One night actor acts + someone runs !ww status -> night timer MUST survive & auto-resolve!
      const sNight = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      const guardian = sNight.players.find((p) => p.role === 'guardian')!;
      await h.emitDm(guardian.jid, 'skip');
      await h.runCmd('!ww status', JID.host, 'Andi');
      assert.ok(
        (h.service.getActiveSession(GROUP)?.extraTimers.size ?? 0) >= 1,
        'night phase sub-timer must NOT be wiped by NIGHT_ACTION or STATUS',
      );

      // Night timer fires automatically -> dawn_transition -> day_investigation
      await vi.waitFor(
        () => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_investigation'),
        { timeout: 2500 },
      );

      // 2. Non-majority siap vote + !ww status -> day_investigation timer MUST survive & open DM vote!
      await h.emitGroup(JID.host, 'siap vote', 'Andi');
      await h.runCmd('!ww status', JID.host, 'Andi');
      await vi.waitFor(
        () => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_vote_dm'),
        { timeout: 2500 },
      );

      // 3. One player votes via DM -> vote timer MUST survive & auto-resolve votes -> Night 2!
      const sVote = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      const firstAlive = sVote.players.find((p) => !p.isEliminated)!;
      await h.emitDm(firstAlive.jid, 'skip');
      await vi.waitFor(
        () => {
          const cur = h.service.getActiveSession(GROUP)?.state as WerewolfState | undefined;
          assert.ok(cur && cur.status === 'night' && cur.day === 2);
        },
        { timeout: 2500 },
      );
    } finally {
      h.cleanup();
    }
  });

  test('#3, #4, #11: Strict gate exemption blocks spoiler/media bypass, deletes superadmin public vote in day_vote_dm, and non-host !ww sidang maps to READY_TO_VOTE', async () => {
    const spectator = '6289998881@s.whatsapp.net';
    const h = await createLiveHarness({
      timing: {
        night1TimeoutMs: 60_000,
        dayDiscussionSmallMs: 60_000,
        voteTimeoutBaseMs: 60_000,
        minDiscussionMs: 5_000,
        enablePhaseTimers: false,
      },
      participants: [
        { jid: JID.host, role: 'superadmin' },
        { jid: JID.p2, role: 'member' },
        { jid: JID.p3, role: 'member' },
        { jid: JID.p4, role: 'member' },
        { jid: JID.p5, role: 'member' },
      ],
    });
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');
      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2000,
      });

      // #3a: Spectator bypass attempts MUST all be deleted & blocked
      for (const attempt of ['ww stop si Andi wolf!', '!ww stop spoiler', '!ww status', 'ww status spoiler']) {
        const delBefore = h.deletedKeys.length;
        const res = await h.evaluateGate({ senderJid: spectator, text: attempt });
        assert.equal(res.allowed, false, `spectator "${attempt}" must be blocked`);
        assert.equal(h.deletedKeys.length, delBefore + 1, `spectator "${attempt}" must be deleted`);
      }

      // #3b: Exact `!ww stop` (no media, strict prefix + end anchor) IS exempt
      const validStop = await h.evaluateGate({ senderJid: JID.host, text: '!ww stop' });
      assert.equal(validStop.allowed, true);

      // #3c: Alive player sending media with caption `!ww stop` or `ww status` CANNOT bypass media ban!
      const mediaCaptionBypass = await h.evaluateGate({
        senderJid: JID.p2,
        text: '!ww stop',
        media: { kind: 'image' },
      });
      assert.equal(mediaCaptionBypass.allowed, false);
      assert.equal(mediaCaptionBypass.reason, 'werewolf-media-warn-1');

      // Move to day_investigation
      await h.service.dispatchAction({
        groupJid: GROUP,
        renderPng: false,
        action: { type: 'RESOLVE_NIGHT', playerJid: JID.host },
      });
      if (h.service.getActiveSession(GROUP)?.state.status === 'dawn_transition') {
        await h.service.dispatchAction({
          groupJid: GROUP,
          renderPng: false,
          action: { type: 'ADVANCE_DAWN', playerJid: JID.host },
        });
      }
      assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_investigation');

      // #4: Non-host `!ww sidang` redirects to READY_TO_VOTE (does NOT instant-skip discussion)
      await h.runCmd('!ww sidang', JID.p2, 'Budi');
      const dayState = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      assert.equal(dayState.status, 'day_investigation', 'non-host !ww sidang must NOT instant-skip discussion');
      assert.ok(dayState.readyToVoteJids.includes(JID.p2), 'non-host !ww sidang should record READY_TO_VOTE');

      // Host opens DM voting -> #11: superadmin public `!ww vote 2` during day_vote_dm is deleted & blocked
      await h.runCmd('!ww sidang', JID.host, 'Andi');
      await vi.waitFor(() => assert.equal(h.service.getActiveSession(GROUP)?.state.status, 'day_vote_dm'), {
        timeout: 1500,
      });
      const delBeforeVote = h.deletedKeys.length;
      const publicVote = await h.evaluateGate({ senderJid: JID.host, text: '!ww vote 2' });
      assert.equal(publicVote.allowed, false);
      assert.equal(publicVote.reason, 'werewolf-vote-blocked-during-vote-dm');
      assert.equal(h.deletedKeys.length, delBeforeVote + 1, 'public vote in day_vote_dm must be deleted');
    } finally {
      h.cleanup();
    }
  });

  test('#6: !ww stop mid-night, mid-award_ceremony, and while demoteOrdinaryAdmins is in-flight re-promotes & leaves no stale recovery row', async () => {
    // A. Stop while demoteOrdinaryAdmins is in-flight
    const spectatorAdmin = '6286660001@s.whatsapp.net';
    let releaseDemote!: () => void;
    let demoteStartedResolve!: () => void;
    const demoteStarted = new Promise<void>((r) => {
      demoteStartedResolve = r;
    });
    const demoteGate = () =>
      new Promise<void>((resolve) => {
        demoteStartedResolve();
        releaseDemote = resolve;
      });

    const hDemoteRace = await createLiveHarness({
      demoteGate,
      participants: [
        { jid: JID.host, role: 'member' },
        { jid: JID.p2, role: 'member' },
        { jid: JID.p3, role: 'member' },
        { jid: JID.p4, role: 'member' },
        { jid: JID.p5, role: 'member' },
        { jid: spectatorAdmin, role: 'admin' },
      ],
    });
    try {
      await hDemoteRace.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await hDemoteRace.runCmd('!ww join', JID[who], NAMES[who]);
      }
      const startPromise = hDemoteRace.runCmd('!ww start', JID.host, 'Andi');
      await demoteStarted;

      // Cancel session WHILE demote is still awaiting WA transport!
      await hDemoteRace.runCmd('!ww stop', JID.host, 'Andi');
      assert.equal(hDemoteRace.service.getActiveSession(GROUP), undefined);

      // Now let the in-flight demote finish
      releaseDemote();
      await startPromise;

      // Must immediately re-promote spectatorAdmin and NOT leave a stale recovery row
      assert.ok(
        hDemoteRace.participantUpdates.some(
          (u) => u.action === 'promote' && u.jids.includes(spectatorAdmin),
        ),
        'in-flight demote after !ww stop must immediately re-promote',
      );
      assert.equal(
        hDemoteRace.service.getWerewolfRecovery(GROUP),
        undefined,
        'must NOT recreate stale WEREWOLF-UNKNOWN recovery row',
      );
    } finally {
      hDemoteRace.cleanup();
    }

    // B. Stop mid-award_ceremony aborts remaining awards and skips FINISH_CEREMONY
    const hAwardAbort = await createLiveHarness({
      enableSendMedia: true,
      timing: {
        epilogueBeatMs: 5,
        awardBeatMs: 120,
        enablePhaseTimers: false,
      },
    });
    try {
      await hAwardAbort.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await hAwardAbort.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await hAwardAbort.runCmd('!ww start', JID.host, 'Andi');
      await vi.waitFor(() => assert.equal(hAwardAbort.service.getActiveSession(GROUP)?.state.status, 'night'), {
        timeout: 2000,
      });

      const s = hAwardAbort.service.getActiveSession(GROUP)!.state as WerewolfState;
      const wolf = s.players.find((p) => p.role === 'werewolf')!;
      const nonWolves = s.players.filter((p) => p.jid !== wolf.jid);

      // Night 1: wolf kills nonWolves[0] (triggers First Blood + winner awards)
      await hAwardAbort.emitDm(wolf.jid, String(nonWolves[0].seat));
      for (const actor of s.players.filter((p) => p.role === 'seer' || p.role === 'guardian')) {
        await hAwardAbort.emitDm(actor.jid, 'skip');
      }
      await vi.waitFor(
        () => assert.equal(hAwardAbort.service.getActiveSession(GROUP)?.state.status, 'day_investigation'),
        { timeout: 2000 },
      );
      await hAwardAbort.runCmd('!ww sidang', JID.host, 'Andi');
      await vi.waitFor(
        () => assert.equal(hAwardAbort.service.getActiveSession(GROUP)?.state.status, 'day_vote_dm'),
        { timeout: 2000 },
      );

      // Vote out wolf -> enters epilogue_win -> award_ceremony
      for (const voter of nonWolves.slice(1)) {
        await hAwardAbort.emitDm(voter.jid, String(wolf.seat));
      }
      await hAwardAbort.emitDm(wolf.jid, 'skip');

      await vi.waitFor(
        () => assert.equal(hAwardAbort.service.getActiveSession(GROUP)?.state.status, 'award_ceremony'),
        { timeout: 2000 },
      );

      // Stop mid-award_ceremony!
      await hAwardAbort.runCmd('!ww stop', JID.host, 'Andi');
      await new Promise((r) => setTimeout(r, 250));
      assert.ok(
        !hAwardAbort.groupTexts.some((g) => /PENGUNGKAPAN PERAN & KRONOLOGI/i.test(g.text)),
        'FINISH_CEREMONY reveal must NOT run after !ww stop mid-award_ceremony',
      );
      assert.equal(hAwardAbort.service.getWerewolfRecovery(GROUP), undefined);
    } finally {
      hAwardAbort.cleanup();
    }
  });

  test('A5 P0: niat demote admin penonton tercatat di recovery SEBELUM aksi demote WhatsApp', async () => {
    const spectatorAdmin = '6286660001@s.whatsapp.net';
    let releaseDemote!: () => void;
    let demoteStartedResolve!: () => void;
    const demoteStarted = new Promise<void>((r) => {
      demoteStartedResolve = r;
    });
    const demoteGate = () =>
      new Promise<void>((resolve) => {
        demoteStartedResolve();
        releaseDemote = resolve;
      });

    const h = await createLiveHarness({
      demoteGate,
      participants: [
        { jid: JID.host, role: 'member' },
        { jid: JID.p2, role: 'member' },
        { jid: JID.p3, role: 'member' },
        { jid: JID.p4, role: 'member' },
        { jid: JID.p5, role: 'member' },
        { jid: spectatorAdmin, role: 'admin' },
      ],
    });
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      const startPromise = h.runCmd('!ww start', JID.host, 'Andi');
      await demoteStarted;

      // Demote masih tertahan di transport: daftar promote-ulang harus
      // SUDAH tercatat, agar crash di titik ini tidak menghilangkan admin.
      assert.ok(
        h.service.getWerewolfRecovery(GROUP)?.demotedAdminJids.includes(spectatorAdmin),
        'demotedAdminJids harus memuat admin penonton sebelum demote WhatsApp selesai',
      );

      releaseDemote();
      await startPromise;
      assert.ok(
        h.service.getWerewolfRecovery(GROUP)?.demotedAdminJids.includes(spectatorAdmin),
      );
    } finally {
      h.cleanup();
    }
  });

  test('#7: Crash recovery waits for connected event, preserves SQLite row on transient failure, prunes succeeded work, and respects wasClosedBefore=true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-w3-crash-'));
    const dbPath = join(dir, 'arcade.sqlite');
    const logger = { child: () => logger, debug() {}, info() {}, warn() {}, error() {} } as any;
    const modSuite = new GroupModerationSuiteService(dbPath, logger);
    const admin1 = '6283330001@s.whatsapp.net';
    const groupClosed = '120363000999@g.us';

    try {
      // Seed 2 crashed groups: GROUP (was open) and groupClosed (wasClosedBefore=true)
      const seedSvc = new ArcadeService({ dbPath, moderationSuite: modSuite });
      seedSvc.saveWerewolfRecovery({
        groupJid: GROUP,
        gameId: 'WW-CRASH-OPEN',
        wasClosedBefore: false,
        originalAdminJids: [admin1],
        demotedAdminJids: [admin1],
      });
      seedSvc.saveWerewolfRecovery({
        groupJid: groupClosed,
        gameId: 'WW-CRASH-CLOSED',
        wasClosedBefore: true,
        originalAdminJids: [],
        demotedAdminJids: [],
      });
      modSuite.muteForSystem(GROUP, JID.p2, 'system:werewolf:dead', 300_000);
      seedSvc.shutdown();

      let connected = false;
      let connListener: ((ev: { status: string; at: number }) => Promise<void> | void) | undefined;
      let promoteAttempts = 0;
      const unlockCalls: string[] = [];
      const promoteCalls: string[] = [];

      const mockWa = {
        get isConnected() {
          return connected;
        },
        onMessage: () => () => undefined,
        onGroupParticipantUpdate: () => () => undefined,
        onConnectionState: (cb: any) => {
          connListener = cb;
          return () => {
            connListener = undefined;
          };
        },
        groupSettingUpdate: async (g: string, setting: string) => {
          if (setting === 'not_announcement') unlockCalls.push(g);
        },
        groupParticipantsUpdate: async (_g: string, jids: readonly string[], action: string) => {
          if (action === 'promote') {
            promoteAttempts += 1;
            if (promoteAttempts === 1) {
              throw new Error('ECONNRESET transient socket drop');
            }
            promoteCalls.push(...jids);
          }
          return jids.map((j) => ({ participantJid: j, status: 'ok' }));
        },
      } as unknown as WhatsAppPort;

      const svc = new ArcadeService({ dbPath, whatsapp: mockWa, moderationSuite: modSuite });
      // 1. Disconnected startup: clears SQLite mutes, keeps recovery rows intact!
      await svc.initialize();
      assert.equal(modSuite.isMuted(GROUP, JID.p2), false, 'SQLite mutes cleared immediately');
      assert.ok(svc.getWerewolfRecovery(GROUP), 'recovery row MUST NOT be deleted while disconnected');
      assert.ok(svc.getWerewolfRecovery(groupClosed));
      assert.equal(unlockCalls.length, 0);

      // 2. Socket connects -> first promote hits transient ECONNRESET -> unlock succeeds, row kept with demotedAdminJids!
      connected = true;
      await connListener?.({ status: 'connected', at: Date.now() });

      assert.deepEqual(unlockCalls, [GROUP], 'only non-wasClosedBefore group should be unlocked');
      assert.equal(svc.getWerewolfRecovery(groupClosed), undefined, 'wasClosedBefore group resolved without unlock');
      const partial = svc.getWerewolfRecovery(GROUP);
      assert.ok(partial, 'transient promote failure must preserve SQLite row for retry');
      assert.deepEqual(partial.demotedAdminJids, [admin1]);
      assert.equal(partial.wasClosedBefore, true, 'already-succeeded unlock should not be repeated on retry');

      // 3. Retry succeeds -> promotes admin1, does NOT re-unlock, deletes SQLite row!
      const recoveredCount = await svc.recoverCrashedWerewolfGroups();
      assert.equal(recoveredCount, 1);
      assert.deepEqual(promoteCalls, [admin1]);
      assert.deepEqual(unlockCalls, [GROUP], 'already-unlocked group should not be unlocked twice');
      assert.equal(svc.getWerewolfRecovery(GROUP), undefined);
      svc.shutdown();
    } finally {
      modSuite.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('W-H2 PR-1: Fisherman Day 1/3/5 reminder DM is delivered exactly once by the dawn runner (useDawnTransition:true)', async () => {
    const h = await createLiveHarness();
    try {
      await h.runCmd('!ww start', JID.host, 'Andi');
      for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
        await h.runCmd('!ww join', JID[who], NAMES[who]);
      }
      await h.runCmd('!ww start', JID.host, 'Andi');

      // Force a Fisherman into the game (allocator does not guarantee one at 5 players).
      // Roles are allocated synchronously by the START dispatch, so mutating here —
      // before the async prologue/night sequences run — cannot race the night timer
      // (a mutate-after-night version of this test flaked under full-file load).
      const st = h.service.getActiveSession(GROUP)!.state as WerewolfState;
      const fisher = st.players.find((p) => p.jid === JID.p2)!;
      fisher.role = 'fisherman';
      fisher.originalRole = 'fisherman';

      // Night 1 resolves on the timer -> dawn runner -> ADVANCE_DAWN -> day_investigation.
      // runDayInvestigationSequence must deliver the engine-built reminder DM.
      await vi.waitFor(
        () => assert.ok(h.dmTexts.some((d) => d.to === JID.p2 && /GILIRAN BERTANYA/i.test(d.text))),
        { timeout: 8000 },
      );
      // Exactly one reminder DM (no double-send).
      assert.equal(
        h.dmTexts.filter((d) => d.to === JID.p2 && /GILIRAN BERTANYA/i.test(d.text)).length,
        1,
      );
    } finally {
      h.cleanup();
    }
  });
});
