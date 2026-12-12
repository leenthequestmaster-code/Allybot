/**
 * Regression tests: AI stays silent on replies to bot messages while an
 * Arcade session is active — game traffic must not wake Chlona.
 *
 * 1. Reply to a bot game bubble while a session is active -> AI silent
 *    (agent never invoked, no AI reply sent).
 * 2. Same reply with NO active session -> AI answers normally.
 * 3. Game input sent as a reply while a session is active -> Arcade still
 *    consumes it (wordle guess quoting the game board).
 *
 * The AI side is driven through the REAL `createAiPlugin` message handler;
 * the Arcade side through the REAL `createArcadePlugin` message handler
 * (same harness shape as tests/arcade-router.contract.test.ts).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CommandDefinition,
  CoreMessage,
  PluginContext,
  WhatsAppPort,
} from '../src/framework/contracts.js';
import { ArcadeService } from '../src/services/arcade/arcade-service.js';
import { createAiPlugin } from '../src/framework/plugins/ai.js';
import { createArcadePlugin } from '../src/framework/plugins/arcade.js';

const BOT_JID = '6280000000@s.whatsapp.net';
const BOT_LID = '100000000000000@lid';
const GROUP_A = '120363000001@g.us';
const GROUP_B = '120363000002@g.us';
const PREFIX = '!';
const HOST = '6281110001@s.whatsapp.net';
const P2 = '6281110002@s.whatsapp.net';

type MessageHandler = (message: CoreMessage) => Promise<void> | void;

let nextMessageId = 0;

function buildReplyMessage(overrides: {
  remoteJid: string;
  senderJid: string;
  pushName: string;
  text: string;
  quotedText: string;
}): CoreMessage {
  return {
    id: `MSG-${++nextMessageId}`,
    remoteJid: overrides.remoteJid,
    senderJid: overrides.senderJid,
    pushName: overrides.pushName,
    text: overrides.text,
    mentionedJids: [],
    quotedMessageId: 'BOT-MSG-1',
    quotedSenderJid: BOT_JID,
    quotedText: overrides.quotedText,
    timestamp: Date.now(),
    fromMe: false,
  };
}

interface AiHarness {
  readonly service: ArcadeService;
  readonly agentRun: ReturnType<typeof vi.fn>;
  readonly sendText: ReturnType<typeof vi.fn>;
  emit(message: CoreMessage): Promise<void>;
  cleanup(): void;
}

async function createAiHarness(): Promise<AiHarness> {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-ai-arcade-silence-'));
  const service = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
  const agentRun = vi.fn(async () => ({ text: 'AI-REPLY', mentions: [] as string[] }));
  const sendText = vi.fn(async () => undefined);

  const whatsapp = {
    isConnected: true,
    userJid: BOT_JID,
    userLid: BOT_LID,
    onMessage: () => () => undefined,
    onGroupParticipantUpdate: () => () => undefined,
    onConnectionState: () => () => undefined,
    sendText,
    sendPresenceUpdate: async () => undefined,
  } as unknown as WhatsAppPort;

  const agentService = { isReady: true, runMemberAgent: agentRun };
  const servicesMap = new Map<string, unknown>([
    ['arcade', service],
    ['allyssea-agent', agentService],
  ]);
  const services = {
    has: (name: string) => servicesMap.has(name),
    get: (name: string) => servicesMap.get(name),
  };

  const commands = new Map<string, CommandDefinition>();
  const eventHandlers: MessageHandler[] = [];
  const config = { commandPrefix: PREFIX, botOwnerJid: BOT_JID };
  const logger = { debug() {}, info() {}, warn() {}, error() {} };

  const plugin = createAiPlugin({ whatsapp });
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
      get: (_name: string) => undefined,
      dispatch: async () => undefined,
    },
    services,
    messageGates: {},
  } as unknown as PluginContext);

  const emit = async (message: CoreMessage) => {
    for (const handler of eventHandlers) await handler(message);
  };

  return {
    service,
    agentRun,
    sendText,
    emit,
    cleanup: () => {
      service.shutdown();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface ArcadeHarness {
  readonly service: ArcadeService;
  readonly dispatchSpy: ReturnType<typeof vi.spyOn>;
  readonly replies: string[];
  emit(message: CoreMessage): Promise<void>;
  cleanup(): void;
}

async function createArcadeHarness(): Promise<ArcadeHarness> {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-ai-arcade-silence-arcade-'));
  const service = new ArcadeService({ dbPath: join(dir, 'arcade.sqlite'), enableAutoTimers: false });
  const dispatchSpy = vi.spyOn(service, 'dispatchAction');
  const replies: string[] = [];

  const whatsapp = {
    isConnected: true,
    onMessage: () => () => undefined,
    onGroupParticipantUpdate: () => () => undefined,
    onConnectionState: () => () => undefined,
    sendText: async (to: string, text: string) => {
      if (to.endsWith('@g.us')) replies.push(text);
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

  const emit = async (message: CoreMessage) => {
    for (const handler of eventHandlers) await handler(message);
  };

  return {
    service,
    dispatchSpy,
    replies,
    emit,
    cleanup: () => {
      service.shutdown();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('AI silent on replies during active Arcade sessions', () => {
  let ai: AiHarness;

  beforeEach(async () => {
    ai = await createAiHarness();
  });

  afterEach(() => {
    ai.cleanup();
  });

  test('reply to a bot game bubble while a session is active -> AI stays silent', async () => {
    const started = await ai.service.startGame({
      groupJid: GROUP_A,
      gameType: 'werewolf',
      hostJid: HOST,
      hostName: 'Andi',
      renderPng: false,
    });
    assert.equal(started.result?.success, true, started.result?.error);
    assert.ok(ai.service.getActiveSession(GROUP_A), 'expected an active session');

    await ai.emit(
      buildReplyMessage({
        remoteJid: GROUP_A,
        senderJid: HOST,
        pushName: 'Andi',
        text: 'hahaha',
        quotedText: '🐺 Malam 1 — para werewolf, pilih mangsamu...',
      }),
    );

    assert.equal(ai.agentRun.mock.calls.length, 0, 'agent must not run during an active session');
    assert.equal(ai.sendText.mock.calls.length, 0, 'no AI reply must be sent during an active session');
  });

  test('same reply with NO active session -> AI answers normally', async () => {
    assert.equal(ai.service.getActiveSession(GROUP_B), undefined);

    await ai.emit(
      buildReplyMessage({
        remoteJid: GROUP_B,
        senderJid: P2,
        pushName: 'Budi',
        text: 'hahaha',
        quotedText: 'Halo! Ada yang bisa kubantu?',
      }),
    );

    assert.equal(ai.agentRun.mock.calls.length, 1, 'agent must run when no session is active');
    assert.equal(ai.sendText.mock.calls.length, 1, 'AI reply must be sent when no session is active');
    assert.ok(
      String(ai.sendText.mock.calls[0]?.[1] ?? '').includes('AI-REPLY'),
      'expected the agent reply to be sent',
    );
  });
});

describe('Arcade still consumes game input sent as a reply', () => {
  let arcade: ArcadeHarness;

  beforeEach(async () => {
    arcade = await createArcadeHarness();
  });

  afterEach(() => {
    arcade.cleanup();
  });

  test('wordle guess sent as a reply to the game board is still processed', async () => {
    const started = await arcade.service.startGame({
      groupJid: GROUP_A,
      gameType: 'wordle',
      hostJid: HOST,
      hostName: 'Andi',
      customConfig: { targetWord: 'MERAH' },
      renderPng: false,
    });
    assert.equal(started.result?.success, true, started.result?.error);

    const repliesBefore = arcade.replies.length;
    await arcade.emit(
      buildReplyMessage({
        remoteJid: GROUP_A,
        senderJid: HOST,
        pushName: 'Andi',
        text: 'crane',
        quotedText: '🎮 Wordle — tebak kata 5 huruf!',
      }),
    );

    const calls = arcade.dispatchSpy.mock.calls;
    assert.ok(calls.length > 0, 'expected the reply to reach dispatchAction');
    const last = calls[calls.length - 1]?.[0] as {
      action: { type: string; payload?: Record<string, unknown> };
    };
    assert.equal(last.action.type, 'GUESS');
    assert.equal((last.action.payload as { word?: string } | undefined)?.word, 'crane');
    assert.ok(arcade.replies.length > repliesBefore, 'expected a board update after the guess');
  });
});

describe('shouldSilenceAiReply DM branch (deliberate, pinned 2026-12-12)', () => {
  let ai: AiHarness;

  beforeEach(async () => {
    ai = await createAiHarness();
  });

  afterEach(() => {
    ai.cleanup();
  });

  // The DM branch is intentional design (PR #39): a player replying to a
  // role-card / night-vote DM mid-session must not wake the AI either.
  // Excluding DM was left as an owner decision, so this test pins the
  // current behaviour — flipping it must be a conscious change here too.
  test('player DM silenced, non-player DM and other groups not silenced', async () => {
    const started = await ai.service.startGame({
      groupJid: GROUP_A,
      gameType: 'werewolf',
      hostJid: HOST,
      hostName: 'Andi',
      renderPng: false,
    });
    assert.equal(started.result?.success, true, started.result?.error);

    assert.equal(
      ai.service.shouldSilenceAiReply({ chatJid: GROUP_A, senderJid: HOST }),
      true,
      'session group must be silenced',
    );
    assert.equal(
      ai.service.shouldSilenceAiReply({ chatJid: HOST, senderJid: HOST }),
      true,
      'DM from a player in an active session must be silenced',
    );
    assert.equal(
      ai.service.shouldSilenceAiReply({ chatJid: P2, senderJid: P2 }),
      false,
      'DM from a non-player must not be silenced',
    );
    assert.equal(
      ai.service.shouldSilenceAiReply({ chatJid: GROUP_B, senderJid: HOST }),
      false,
      'a group without a session must not be silenced',
    );
  });
});
