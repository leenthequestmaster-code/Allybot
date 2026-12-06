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
  PluginContext,
  WhatsAppPort,
} from '../src/framework/contracts.js';
import {
  BlackjackEngine,
  type BlackjackState,
  type CashGunsState,
  type LudoState,
  type UnoCard,
  type UnoState,
  type WerewolfState,
  type WordleState,
} from '../src/services/arcade/index.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import { createArcadePlugin, resolveArcadeAction } from '../src/framework/plugins/arcade.js';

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

    test('draw / pass / uno map to DRAW_CARD / PASS_TURN / CALL_UNO', async () => {
      await openUnoWhere(() => ({ id: 'any', color: 'red', value: '0', label: 'any' }));
      await h.run('!uno draw', 'host');
      assert.equal(lastDispatchedAction(h).type, 'DRAW_CARD');
      assert.equal(sessionState<UnoState>(h).hasDrawnThisTurn, true);

      await h.run('!uno pass', 'host');
      assert.equal(lastDispatchedAction(h).type, 'PASS_TURN');
      assert.equal(sessionState<UnoState>(h).currentTurnIndex, 1);

      await h.run('!uno uno', 'p2');
      assert.equal(lastDispatchedAction(h).type, 'CALL_UNO');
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
    await openGame(h, 'werewolf', { seed: 7 });
    for (const who of ['p2', 'p3', 'p4', 'p5'] as const) {
      await engineJoin(h, who);
    }
    await engineStart(h);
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

  test('game starts in the night phase with three DM actors', () => {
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

  describe('daytime vote routing', () => {
    beforeEach(async () => {
      for (const actor of actors()) {
        await h.service.dispatchDirectMessageAction({ senderJid: actor.jid, text: 'skip', renderPng: false });
      }
      assert.equal(state().status, 'day_discussion');
    });

    test('ambient "vote @<digits>" with mentionedJids votes for the mentioned player', async () => {
      const voter = state().players[0];
      const target = state().players[1];
      const digits = target.jid.split('@')[0];
      await h.groupMessage(`vote @${digits}`, jidToWho(voter.jid), [target.jid]);
      assert.equal(state().dayVotes[voter.jid], target.jid);
    });

    test('ambient "vote @<digits>" still resolves the target when the mention list is empty', async () => {
      const voter = state().players[0];
      const target = state().players[2];
      await h.groupMessage(`vote @${target.jid.split('@')[0]}`, jidToWho(voter.jid));
      assert.equal(state().dayVotes[voter.jid], target.jid);
    });

    test('ambient "vote <n>", "vote #<n>" and "vote skip" keep working', async () => {
      const [a, b, c] = state().players;
      await h.groupMessage(`vote ${b.seat}`, jidToWho(a.jid));
      assert.equal(state().dayVotes[a.jid], b.jid);
      await h.groupMessage(`vote #${c.seat}`, jidToWho(b.jid));
      assert.equal(state().dayVotes[b.jid], c.jid);
      await h.groupMessage('vote skip', jidToWho(c.jid));
      assert.equal(state().dayVotes[c.jid], 'SKIP');
    });

    test('command "!ww vote @<digits>" with a mention votes for that player', async () => {
      const voter = state().players[0];
      const target = state().players[3];
      await h.run(`!ww vote @${target.jid.split('@')[0]}`, jidToWho(voter.jid), [target.jid]);
      assert.equal(lastDispatchedAction(h).type, 'VOTE');
      assert.equal(state().dayVotes[voter.jid], target.jid);
    });
  });

  test('dispatchOutput silently ignores Werewolf DM delivery failures without spamming group', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-dmfail-'));
    const svc = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
    const groupMsgs: string[] = [];
    const wa = {
      isConnected: true,
      onMessage: () => () => undefined,
      onGroupParticipantUpdate: () => () => undefined,
      onConnectionState: () => () => undefined,
      sendText: async (to: string, text: string) => {
        if (!to.endsWith('@g.us')) throw new Error('403 no session');
        groupMsgs.push(text);
      },
    } as unknown as WhatsAppPort;
    const cmds = new Map<string, CommandDefinition>();
    const plugin = createArcadePlugin(wa, { service: svc });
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
      for (const who of ['p2', 'p3', 'p4'] as const) {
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
      assert.ok(!repliesHere.some((r) => r.includes('Gagal mengirim DM rahasia')), repliesHere.join('\n'));
    } finally {
      svc.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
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
        participants: opts?.participants ?? [
          { jid: JID.host, role: "member" },
          { jid: JID.p2, role: "member" },
          { jid: JID.p3, role: "admin" },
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
