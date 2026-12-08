/**
 * Regression tests for the `!vn` command (PR: feat/vn-command).
 *
 * `!vn <teks>` is `!ai` with the reply FORCED to a voice note: same AI turn
 * (same handler, same daily limit G1 + concurrency caps — no separate VN
 * quota), same voice pipeline (speech director + Fish s3-pro-free, Google
 * fallback notice), and the same fallbacks. Mock-based: no live tokens,
 * no live Fish calls.
 *
 * 1. `!vn <teks>` routes to the AI handler and replies ONLY as a voice
 *    note (director called, no text reply with the answer).
 * 2. `!vn` without text shows a `!vn` usage hint and never calls the AI.
 * 3. `!vn` forces VN even when the prompt explicitly asks for text.
 * 4. `!ai <teks>` is unchanged: plain text reply, no voice note.
 * 5. `!tts <teks>` is unchanged: literal text to synthesis, director
 *    never called.
 * 6. `!vn` falls back to a text reply when synthesis throws entirely.
 * 7. `!vn` sends the fallback notice when Fish fails and Google serves
 *    the audio (provider 'google').
 * 8. Help registry documents `!vn` next to `!ai`.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, test, vi } from 'vitest';
import pino from 'pino';
import type { CoreMessage, PluginContext } from '../src/framework/contracts.js';
import { CommandRegistry } from '../src/framework/command-registry.js';
import { EventBus } from '../src/framework/event-bus.js';
import { COMMAND_HELP_MAP } from '../src/framework/command-help-registry.js';
import { VOICE_FALLBACK_NOTICE, createAiPlugin } from '../src/framework/plugins/ai.js';

const mocks = vi.hoisted(() => ({
  synthesizeNaturalSpeech: vi.fn(),
  directSpeechScript: vi.fn(),
}));

vi.mock('../src/services/voice-service.js', () => ({
  synthesizeNaturalSpeech: mocks.synthesizeNaturalSpeech,
}));

vi.mock('../src/services/speech-director.js', () => ({
  directSpeechScript: mocks.directSpeechScript,
  isSpeechDirectorEnabled: () => true,
}));

const synthesizeNaturalSpeech = mocks.synthesizeNaturalSpeech;
const directSpeechScript = mocks.directSpeechScript;

const logger = pino({ level: 'silent' });
const config = { commandPrefix: '!', defaultCooldownMs: 0 };

interface Harness {
  readonly commands: CommandRegistry;
  readonly sentText: { remoteJid: string; text: string }[];
  readonly sentMedia: { remoteJid: string; payload: Record<string, unknown> }[];
  readonly prompts: unknown[];
  dispatch(text: string): Promise<void>;
}

let nextMessageId = 0;

function createHarness(): Harness {
  const sentText: Harness['sentText'] = [];
  const sentMedia: Harness['sentMedia'] = [];
  const prompts: unknown[] = [];
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage() {
      return () => {};
    },
    onGroupParticipantUpdate() {
      return () => {};
    },
    onConnectionState() {
      return () => {};
    },
    async sendText(remoteJid: string, text: string) {
      sentText.push({ remoteJid, text });
    },
    async sendMedia(remoteJid: string, payload: Record<string, unknown>) {
      sentMedia.push({ remoteJid, payload });
    },
    async start() {},
    async close() {},
  };
  const events = new EventBus(logger as never);
  const commands = new CommandRegistry(
    config,
    logger as never,
    whatsapp as never,
    { get() { throw new Error('service unavailable'); } } as never,
    events,
  );

  createAiPlugin({
    transport: async (request: unknown) => {
      prompts.push(request);
      return { content: 'Jawaban AI untuk tes vn' };
    },
    humanTypingDelayMs: 0,
  }).load?.({
    logger,
    config,
    events,
    commands,
    services: { get() { throw new Error('service unavailable'); } },
  } as unknown as PluginContext);

  const dispatch = async (text: string) => {
    const message: CoreMessage = {
      id: `msg-${++nextMessageId}`,
      remoteJid: '120363000000000001@g.us',
      senderJid: '6281200000001@s.whatsapp.net',
      pushName: 'Tester',
      text,
      timestamp: Date.now(),
      fromMe: false,
    };
    await commands.dispatch(message);
  };

  return { commands, sentText, sentMedia, prompts, dispatch };
}

describe('!vn command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    synthesizeNaturalSpeech.mockImplementation(async (text: string) => ({
      audioData: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/ogg; codecs=opus',
      waveform: new Uint8Array([4, 5]),
      durationSeconds: 2,
      fromCache: false,
      provider: 'fish' as const,
      fallbackUsed: false,
      text,
    }));
    directSpeechScript.mockImplementation(async (text: string) => text);
  });

  test('!vn routes to the AI handler and replies only as a voice note', async () => {
    const h = createHarness();
    await h.dispatch('!vn ceritakan dongeng singkat');

    assert.equal(h.prompts.length, 1, 'AI handler must run once for !vn');
    assert.equal(h.sentMedia.length, 1, 'exactly one voice note must be sent');
    assert.equal(h.sentMedia[0]?.payload.kind, 'audio');
    assert.equal(h.sentMedia[0]?.payload.ptt, true);
    assert.equal(
      h.sentText.some((s) => s.text.includes('Jawaban AI untuk tes vn')),
      false,
      'the AI answer must NOT also be sent as text',
    );
    assert.equal(directSpeechScript.mock.calls.length, 1, 'director must run for the !vn reply');
    assert.equal(synthesizeNaturalSpeech.mock.calls.length, 1);
  });

  test('!vn without text shows the !vn usage hint and never calls the AI', async () => {
    const h = createHarness();
    await h.dispatch('!vn');

    assert.equal(h.prompts.length, 0, 'AI must not run for bare !vn');
    assert.equal(h.sentMedia.length, 0);
    assert.equal(h.sentText.length, 1);
    assert.match(h.sentText[0]?.text ?? '', /Format: !vn <pertanyaan atau instruksi>/);
  });

  test('!vn forces a voice note even when the prompt asks for text', async () => {
    const h = createHarness();
    await h.dispatch('!vn jelaskan fotosintesis, balas pake teks aja');

    assert.equal(h.prompts.length, 1);
    assert.equal(h.sentMedia.length, 1, 'force wins over a text request');
    assert.equal(h.sentMedia[0]?.payload.kind, 'audio');
    assert.equal(
      h.sentText.some((s) => s.text.includes('Jawaban AI untuk tes vn')),
      false,
    );
  });

  test('!ai is unchanged: plain text reply, no voice note', async () => {
    const h = createHarness();
    await h.dispatch('!ai siapa penemu lampu?');

    assert.equal(h.prompts.length, 1);
    assert.equal(h.sentMedia.length, 0, '!ai without a voice request must not send audio');
    assert.equal(h.sentText.length, 1);
    assert.match(h.sentText[0]?.text ?? '', /Jawaban AI untuk tes vn/);
    assert.equal(directSpeechScript.mock.calls.length, 0);
  });

  test('!tts is unchanged: literal text, director never called', async () => {
    const h = createHarness();
    await h.dispatch('!tts Halo, selamat pagi');

    assert.equal(h.prompts.length, 0, '!tts must not call the AI');
    assert.equal(h.sentMedia.length, 1);
    assert.equal(h.sentMedia[0]?.payload.kind, 'audio');
    assert.equal(synthesizeNaturalSpeech.mock.calls[0]?.[0], 'Halo, selamat pagi');
    assert.equal(directSpeechScript.mock.calls.length, 0, '!tts must stay literal');
  });

  test('!vn falls back to a text reply when synthesis throws entirely', async () => {
    const h = createHarness();
    synthesizeNaturalSpeech.mockRejectedValueOnce(new Error('All speech synthesis providers failed'));
    await h.dispatch('!vn ceritakan dongeng singkat');

    assert.equal(h.prompts.length, 1);
    assert.equal(h.sentMedia.length, 0, 'no audio could be produced');
    assert.equal(h.sentText.length, 1);
    assert.match(h.sentText[0]?.text ?? '', /Jawaban AI untuk tes vn/);
  });

  test('!vn sends the fallback notice when Google serves the audio', async () => {
    const h = createHarness();
    synthesizeNaturalSpeech.mockImplementationOnce(async () => ({
      audioData: new Uint8Array([9, 9]),
      mimeType: 'audio/ogg; codecs=opus',
      waveform: new Uint8Array([1]),
      durationSeconds: 2,
      fromCache: false,
      provider: 'google' as const,
      fallbackUsed: true,
    }));
    await h.dispatch('!vn ceritakan dongeng singkat');

    assert.equal(h.sentMedia.length, 1);
    assert.equal(h.sentMedia[0]?.payload.kind, 'audio');
    assert.equal(
      h.sentText.some((s) => s.text === VOICE_FALLBACK_NOTICE),
      true,
      'the same fallback notice as AI VN replies must be sent',
    );
  });

  test('help registry documents !vn next to !ai', () => {
    const vn = COMMAND_HELP_MAP.vn;
    assert.ok(vn, 'COMMAND_HELP_MAP must contain vn');
    assert.match(vn.usage, /!vn <pertanyaan atau instruksi>/);
    assert.match(vn.summary, /pesan suara/i);
    assert.ok(COMMAND_HELP_MAP.ai, 'ai entry must still exist');
  });
});
