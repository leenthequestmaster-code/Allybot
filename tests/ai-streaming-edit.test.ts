/**
 * Tes audit latensi Fase 1 (quick wins) + Fase 2 (streaming edit).
 *
 * Fase 1: delay typing buatan dihapus, balasan dikirim sebelum
 * appendExchange, ack ⏳ seketika + ✅ setelah terkirim (agent ditekan
 * reaksinya via suppressTurnReactions).
 * Fase 2: teks parsial agent ditampilkan via satu pesan yang diedit
 * ter-throttle dengan cap, edit final otoritatif, fallback pesan final
 * baru bila edit gagal, feature-detect editText (API PR-2), kill
 * switch AI_STREAMING_EDIT / opsi plugin. !vn tidak di-stream.
 *
 * Mock-based: tanpa token live, tanpa Fish live.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, test, vi } from 'vitest';
import pino from 'pino';
import type { CoreMessage, PluginContext } from '../src/framework/contracts.js';
import { CommandRegistry } from '../src/framework/command-registry.js';
import { EventBus } from '../src/framework/event-bus.js';
import {
  StreamingReplySession,
  createAiPlugin,
  createStreamingReplySession,
  displayablePartialText,
  isStreamingEditEnabled,
  type StreamingWhatsAppPort,
} from '../src/framework/plugins/ai.js';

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

const logger = pino({ level: 'silent' });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('isStreamingEditEnabled (kill switch)', () => {
  test('default ON, mati hanya untuk 0/false/off/no', () => {
    assert.equal(isStreamingEditEnabled({}), true);
    assert.equal(isStreamingEditEnabled({ AI_STREAMING_EDIT: '1' }), true);
    assert.equal(isStreamingEditEnabled({ AI_STREAMING_EDIT: 'true' }), true);
    for (const off of ['0', 'false', 'off', 'no', ' OFF ']) {
      assert.equal(isStreamingEditEnabled({ AI_STREAMING_EDIT: off }), false, off);
    }
  });
});

describe('displayablePartialText', () => {
  test('potong di batas kalimat terakhir', () => {
    assert.equal(
      displayablePartialText('Kalimat pertama selesai. Kalimat kedua masih mengal'),
      'Kalimat pertama selesai.',
    );
    assert.equal(displayablePartialText('Baris satu\nBaris dua mengal'), 'Baris satu');
  });

  test('tahan teks tanpa batas kalimat yang masih pendek', () => {
    assert.equal(displayablePartialText('Halo apa kab'), '');
    assert.equal(displayablePartialText(''), '');
  });

  test('force setelah menunggu lama memotong di batas kata', () => {
    const text = 'kata '.repeat(12).trim(); // 59 karakter tanpa titik
    assert.equal(displayablePartialText(text), '');
    assert.ok(displayablePartialText(text, { force: true }).length >= 40);
  });

  test('teks panjang tanpa batas kalimat dipotong di batas kata', () => {
    const text = 'panjang '.repeat(30).trim();
    const out = displayablePartialText(text);
    assert.ok(out.length > 100 && out.length < text.length);
  });

  test('[RUN_CMD: ...] tidak pernah ditampilkan, termasuk prefix-nya', () => {
    assert.equal(displayablePartialText('[RUN_CMD: play Duka]'), '');
    assert.equal(displayablePartialText('[RUN_C'), '');
    assert.equal(displayablePartialText('['), '');
  });

  test('fence kode tak tertutup dan markdown menggantung dibuang', () => {
    assert.equal(
      displayablePartialText('Ini contohnya. ```js\nconst a = 1'),
      'Ini contohnya.',
    );
    assert.equal(displayablePartialText('Jawaban **penting** sekali. **'), 'Jawaban **penting** sekali.');
  });
});

interface MockPort extends StreamingWhatsAppPort {
  readonly sent: { remoteJid: string; text: string; options?: unknown }[];
  readonly edits: { remoteJid: string; key: unknown; text: string }[];
}

function createMockPort(overrides: Partial<StreamingWhatsAppPort> = {}): MockPort {
  const sent: MockPort['sent'] = [];
  const edits: MockPort['edits'] = [];
  let counter = 0;
  return {
    sent,
    edits,
    async sendText(remoteJid, text, options) {
      sent.push({ remoteJid, text, options });
      counter += 1;
      return { id: `key-${counter}`, remoteJid, fromMe: true };
    },
    async editText(remoteJid, key, text) {
      edits.push({ remoteJid, key, text });
    },
    ...overrides,
  };
}

describe('StreamingReplySession', () => {
  test('kirim potongan pertama, edit ter-throttle, edit final otoritatif', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 60 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(10);
    assert.equal(port.sent.length, 1);
    assert.match(port.sent[0]?.text ?? '', /Kalimat pertama/);

    // Dua parsial cepat berurutan dikoalesensi jadi satu edit terbaru.
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Tambahan kedua di sini.');
    session.pushPartial(
      'Kalimat pertama yang cukup panjang untuk tampil. Tambahan kedua di sini. Tambahan ketiga menyusul.',
    );
    await sleep(20);
    assert.equal(port.edits.length, 0, 'edit ditahan throttle');
    await sleep(90);
    assert.equal(port.edits.length, 1, 'satu edit terkoalesensi');
    assert.match(port.edits[0]?.text ?? '', /Tambahan ketiga/);

    await session.finish('Teks final otoritatif yang berbeda dari parsial terakhir.');
    assert.equal(port.edits.length, 2);
    assert.equal(port.edits[1]?.text, 'Teks final otoritatif yang berbeda dari parsial terakhir.');
    assert.equal(port.sent.length, 1, 'tidak ada pesan baru bila edit final berhasil');
  });

  test('potongan pertama di bawah ambang minimum ditahan', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    session.pushPartial('Halo!');
    await sleep(10);
    assert.equal(port.sent.length, 0);
    await session.finish('Halo! Ini jawaban finalnya.');
    assert.equal(port.sent.length, 1);
    assert.equal(port.sent[0]?.text, 'Halo! Ini jawaban finalnya.');
    assert.equal(port.edits.length, 0);
  });

  test('cap edit antara tercapai: edit final tetap jalan', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0, maxEdits: 2 });
    let text = 'Kalimat pembuka yang cukup panjang untuk tampil.';
    session.pushPartial(text);
    await sleep(5);
    for (let i = 0; i < 4; i += 1) {
      text += ` Tambahan nomor ${i} yang cukup panjang.`;
      session.pushPartial(text);
      await sleep(5);
    }
    assert.equal(port.edits.length, 2, 'edit antara berhenti di cap');
    await session.finish(`${text} Penutup final.`);
    assert.equal(port.edits.length, 3, 'edit final otoritatif melewati cap');
    assert.match(port.edits[2]?.text ?? '', /Penutup final/);
  });

  test('pertumbuhan kecil tidak memicu edit', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(5);
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Ya.');
    await sleep(5);
    assert.equal(port.edits.length, 0);
    await session.finish('Kalimat pertama yang cukup panjang untuk tampil. Ya. Selesai final.');
    assert.equal(port.edits.length, 1);
  });

  test('edit antara gagal: finish mengirim teks final sebagai pesan baru', async () => {
    const port = createMockPort({
      async editText() {
        throw new Error('edit ditolak');
      },
    });
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(5);
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Tambahan yang cukup panjang.');
    await sleep(5);
    await session.finish('Teks final lengkap untuk user.');
    assert.equal(port.sent.length, 2, 'parsial + pesan final baru');
    assert.equal(port.sent[1]?.text, 'Teks final lengkap untuk user.');
  });

  test('edit final gagal: fallback pesan final baru', async () => {
    let editCalls = 0;
    const port = createMockPort({
      async editText(remoteJid, key, text) {
        editCalls += 1;
        if (editCalls > 1) throw new Error('edit final ditolak');
        port.edits.push({ remoteJid, key, text });
      },
    });
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(5);
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Tambahan yang cukup panjang.');
    await sleep(5);
    await session.finish('Teks final lengkap untuk user.');
    assert.equal(port.sent.length, 2);
    assert.equal(port.sent[1]?.text, 'Teks final lengkap untuk user.');
  });

  test('sendText tanpa key: streaming berhenti, final dikirim sekali lagi', async () => {
    const port = createMockPort({
      async sendText(remoteJid, text, options) {
        port.sent.push({ remoteJid, text, options });
        return undefined;
      },
    });
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(5);
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Tambahan yang cukup panjang.');
    await sleep(5);
    assert.equal(port.edits.length, 0, 'tidak ada edit tanpa key');
    await session.finish('Teks final lengkap untuk user.');
    assert.equal(port.sent.length, 2);
    assert.equal(port.sent[1]?.text, 'Teks final lengkap untuk user.');
  });

  test('abort membatalkan edit antara yang menunggu throttle', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 60 });
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil.');
    await sleep(10);
    session.pushPartial('Kalimat pertama yang cukup panjang untuk tampil. Tambahan yang cukup panjang.');
    session.abort();
    await sleep(90);
    assert.equal(port.edits.length, 0);
  });

  test('sanitizer diterapkan ke parsial sebelum tampil', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', {
      throttleMs: 0,
      sanitize: (text) => text.replaceAll('RAHASIA', '[disensor]'),
    });
    session.pushPartial('Ini kalimat dengan kata RAHASIA di dalamnya ya.');
    await sleep(5);
    assert.equal(port.sent.length, 1);
    assert.doesNotMatch(port.sent[0]?.text ?? '', /RAHASIA/);
    await session.finish('Final bersih.');
  });

  test('finish tanpa parsial terkirim mengirim final sekali dengan mentions', async () => {
    const port = createMockPort();
    const session = new StreamingReplySession(port, 'chat@g.us', { throttleMs: 0 });
    await session.finish('Jawaban pendek final.', { mentions: ['6281200000001@s.whatsapp.net'] });
    assert.equal(port.sent.length, 1);
    assert.deepEqual((port.sent[0]?.options as { mentions?: string[] })?.mentions, [
      '6281200000001@s.whatsapp.net',
    ]);
  });
});

describe('createStreamingReplySession (feature-detect + kill switch)', () => {
  test('port tanpa editText: tidak ada sesi (perilaku lama)', () => {
    const port = { sendText: async () => undefined };
    assert.equal(createStreamingReplySession(port as never, 'chat@g.us'), undefined);
  });

  test('enabled false: tidak ada sesi walau editText ada', () => {
    const port = createMockPort();
    assert.equal(
      createStreamingReplySession(port as never, 'chat@g.us', { enabled: false }),
      undefined,
    );
  });

  test('editText ada + enabled: sesi dibuat', () => {
    const port = createMockPort();
    const session = createStreamingReplySession(port as never, 'chat@g.us', { enabled: true });
    assert.ok(session instanceof StreamingReplySession);
  });
});

// --- Integrasi plugin ai dengan agent palsu ---

const config = { commandPrefix: '!', defaultCooldownMs: 0 };
let nextMessageId = 0;

interface Harness {
  readonly order: string[];
  readonly sent: { remoteJid: string; text: string; options?: unknown }[];
  readonly edits: { text: string }[];
  readonly reactions: string[];
  readonly sentMedia: unknown[];
  capturedInput: Record<string, unknown> | undefined;
  dispatch(text: string): Promise<void>;
  emitMention(text: string): Promise<void>;
}

function createHarness(args: {
  readonly withEditText?: boolean;
  readonly streamingEditEnabled?: boolean;
  readonly agentImpl: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
}): Harness {
  const order: string[] = [];
  const sent: Harness['sent'] = [];
  const edits: Harness['edits'] = [];
  const reactions: string[] = [];
  const sentMedia: unknown[] = [];
  let keyCounter = 0;

  const whatsapp: Record<string, unknown> = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage: () => () => {},
    onGroupParticipantUpdate: () => () => {},
    onConnectionState: () => () => {},
    async sendText(remoteJid: string, text: string, options?: unknown) {
      order.push(`send:${text.slice(0, 24)}`);
      sent.push({ remoteJid, text, options });
      keyCounter += 1;
      return { id: `key-${keyCounter}`, remoteJid, fromMe: true };
    },
    async sendMedia(_remoteJid: string, payload: unknown) {
      order.push('media');
      sentMedia.push(payload);
    },
    async sendReaction(_remoteJid: string, _key: unknown, emoji: string) {
      order.push(`react:${emoji}`);
      reactions.push(emoji);
    },
    async sendPresenceUpdate(_remoteJid: string, type: string) {
      order.push(`presence:${type}`);
    },
    async start() {},
    async close() {},
  };
  if (args.withEditText !== false) {
    whatsapp.editText = async (_remoteJid: string, _key: unknown, text: string) => {
      order.push(`edit:${text.slice(0, 24)}`);
      edits.push({ text });
    };
  }

  const harness: Harness = {
    order,
    sent,
    edits,
    reactions,
    sentMedia,
    capturedInput: undefined,
    async dispatch(text: string) {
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
    },
    async emitMention(text: string) {
      const message: CoreMessage = {
        id: `msg-${++nextMessageId}`,
        remoteJid: '120363000000000002@g.us',
        senderJid: '6281200000002@s.whatsapp.net',
        pushName: 'Tester',
        text,
        timestamp: Date.now(),
        fromMe: false,
      };
      await events.emit('message.received', message);
    },
  };

  const agentSvc = {
    isReady: true,
    async runMemberAgent(input: Record<string, unknown>) {
      harness.capturedInput = input;
      order.push('agent');
      return args.agentImpl(input);
    },
  };
  const memorySvc = {
    async getHistory() {
      return [];
    },
    async appendExchange() {
      order.push('append');
    },
    async clearHistory() {},
  };
  const services = {
    has: (name: string) => name === 'allyssea-agent' || name === 'ai-memory',
    get: (name: string) => {
      if (name === 'allyssea-agent') return agentSvc;
      if (name === 'ai-memory') return memorySvc;
      throw new Error('service unavailable');
    },
  };

  const events = new EventBus(logger as never);
  const commands = new CommandRegistry(
    config,
    logger as never,
    whatsapp as never,
    services as never,
    events,
  );

  createAiPlugin({
    whatsapp: whatsapp as never,
    streamingEditEnabled: args.streamingEditEnabled,
    streamingThrottleMs: 0,
  }).load?.({
    logger,
    config,
    events,
    commands,
    services,
  } as unknown as PluginContext);

  return harness;
}

const FINAL_TEXT =
  'Halo, ini kalimat pertama yang cukup panjang. Ini kalimat kedua yang juga panjang. Penutup finalnya di sini.';

function streamingAgent(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const onPartialText = input.onPartialText as
    | ((partial: string, mentions: readonly string[]) => void)
    | undefined;
  onPartialText?.('Halo, ini kalimat pertama yang cukup panjang.', []);
  onPartialText?.(
    'Halo, ini kalimat pertama yang cukup panjang. Ini kalimat kedua yang juga panjang.',
    [],
  );
  return Promise.resolve({ text: FINAL_TEXT, toolsCalled: [], latencyMs: 1, telemetry: {} });
}

describe('plugin ai: Fase 1 + Fase 2', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.synthesizeNaturalSpeech.mockImplementation(async (text: string) => ({
      audioData: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/ogg; codecs=opus',
      waveform: new Uint8Array([4, 5]),
      durationSeconds: 2,
      fromCache: false,
      provider: 'fish' as const,
      fallbackUsed: false,
      text,
    }));
    mocks.directSpeechScript.mockImplementation(async (text: string) => text);
  });

  test('!ai streaming: parsial terkirim, diedit, final otoritatif, ack urut', async () => {
    const h = createHarness({ agentImpl: streamingAgent });
    await h.dispatch('!ai ceritakan sesuatu');

    assert.equal(h.capturedInput?.suppressTurnReactions, true);
    assert.equal(typeof h.capturedInput?.onPartialText, 'function');
    assert.equal(h.sent.length, 1, 'satu pesan awal');
    assert.match(h.sent[0]?.text ?? '', /kalimat pertama/);
    assert.ok(h.edits.length >= 1, 'ada edit parsial/final');
    assert.equal(h.edits[h.edits.length - 1]?.text, FINAL_TEXT);

    const idxHourglass = h.order.indexOf('react:⏳');
    const idxAgent = h.order.indexOf('agent');
    const idxAppend = h.order.indexOf('append');
    const idxCheck = h.order.indexOf('react:✅');
    assert.ok(idxHourglass >= 0 && idxHourglass < idxAgent, '⏳ sebelum agent (gate/semaphore)');
    assert.ok(idxAppend > idxAgent, 'append setelah agent');
    assert.ok(idxCheck > idxAppend, '✅ setelah balasan terkirim + history dicatat');
    const lastEditIdx = h.order.map((o) => o.startsWith('edit:')).lastIndexOf(true);
    assert.ok(idxAppend > lastEditIdx, 'appendExchange setelah pengiriman final');
  });

  test('kill switch plugin: tanpa streaming, final sekali kirim', async () => {
    const h = createHarness({ agentImpl: streamingAgent, streamingEditEnabled: false });
    await h.dispatch('!ai ceritakan sesuatu');
    assert.equal(h.capturedInput?.onPartialText, undefined);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0]?.text, FINAL_TEXT);
    assert.equal(h.edits.length, 0);
  });

  test('port tanpa editText: fallback perilaku lama', async () => {
    const h = createHarness({ agentImpl: streamingAgent, withEditText: false });
    await h.dispatch('!ai ceritakan sesuatu');
    assert.equal(h.capturedInput?.onPartialText, undefined);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0]?.text, FINAL_TEXT);
    assert.equal(h.edits.length, 0);
  });

  test('agent gagal setelah parsial: pesan gagal jujur + ❌', async () => {
    const h = createHarness({
      agentImpl: async (input) => {
        const onPartialText = input.onPartialText as
          | ((partial: string, mentions: readonly string[]) => void)
          | undefined;
        onPartialText?.('Halo, ini kalimat pertama yang cukup panjang.', []);
        await sleep(10);
        throw new Error('provider meledak');
      },
    });
    await h.dispatch('!ai ceritakan sesuatu');
    assert.ok(h.sent.length >= 2, 'parsial + pesan gagal');
    assert.match(h.sent[h.sent.length - 1]?.text ?? '', /Lagi pusing|Coba|gagal/i);
    assert.ok(h.reactions.includes('❌'));
    assert.ok(!h.reactions.includes('✅'));
  });

  test('!vn tidak di-stream sebagai teks', async () => {
    const h = createHarness({ agentImpl: streamingAgent });
    await h.dispatch('!vn ceritakan dongeng singkat');
    assert.equal(h.capturedInput?.onPartialText, undefined, 'tanpa callback parsial untuk VN');
    assert.equal(h.sentMedia.length, 1, 'voice note terkirim');
    assert.equal(
      h.sent.some((s) => s.text.includes('kalimat pertama')),
      false,
      'teks jawaban tidak dikirim sebagai pesan teks',
    );
    assert.equal(h.edits.length, 0);
  });

  test('delay typing buatan hilang: balasan instan tanpa opsi delay', async () => {
    const h = createHarness({
      streamingEditEnabled: false,
      agentImpl: async () => ({
        text: 'Jawaban yang cukup panjang untuk kena delay lama.',
        toolsCalled: [],
        latencyMs: 1,
        telemetry: {},
      }),
    });
    const started = Date.now();
    await h.dispatch('!ai halo');
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 250, `elapsed ${elapsed}ms harus di bawah delay lama 300ms`);
    assert.equal(h.sent.length, 1);
  });

  test('mention streaming: mentions diteruskan ke kiriman pertama', async () => {
    const mentionJid = '6281200000099@s.whatsapp.net';
    const h = createHarness({
      agentImpl: async (input) => {
        const onPartialText = input.onPartialText as
          | ((partial: string, mentions: readonly string[]) => void)
          | undefined;
        onPartialText?.('Yang nge-tag kamu tadi adalah @6281200000099 di grup ini.', [mentionJid]);
        return {
          text: 'Yang nge-tag kamu tadi adalah @6281200000099 di grup ini. Itu jawabannya.',
          toolsCalled: [],
          latencyMs: 1,
          telemetry: {},
          mentions: [mentionJid],
        };
      },
    });
    await h.emitMention('Chlona siapa yang nge-tag aku tadi?');
    assert.equal(h.capturedInput?.suppressTurnReactions, true);
    assert.equal(h.sent.length, 1);
    assert.deepEqual((h.sent[0]?.options as { mentions?: string[] })?.mentions, [mentionJid]);
    assert.ok(h.edits.length >= 1);
    assert.match(h.edits[h.edits.length - 1]?.text ?? '', /Itu jawabannya/);
    assert.ok(h.reactions.includes('⏳') && h.reactions.includes('✅'));
  });

  test('dispatch tertunda (TTS) jalan async SETELAH teks final terkirim', async () => {
    const deferredOrder: string[] = [];
    const h = createHarness({
      streamingEditEnabled: false,
      agentImpl: async () => ({
        text: 'Oke, suaranya menyusul ya~',
        toolsCalled: ['dispatch:tts'],
        latencyMs: 1,
        telemetry: {},
        deferredDispatches: [
          {
            commandName: 'tts',
            run: async () => {
              await sleep(30);
              deferredOrder.push('deferred-tts');
              return { status: 'ok', dispatchId: 'stub' };
            },
          },
        ],
      }),
    });
    await h.dispatch('!ai sapa grup ini dong');
    // Handler selesai tanpa menunggu sintesis; teks sudah terkirim.
    assert.equal(h.sent.length, 1);
    assert.match(h.sent[0]?.text ?? '', /menyusul/);
    assert.deepEqual(deferredOrder, [], 'deferred belum selesai saat handler kembali');
    await sleep(80);
    assert.deepEqual(deferredOrder, ['deferred-tts']);
    const sendIdx = h.order.findIndex((o) => o.startsWith('send:'));
    const checkIdx = h.order.indexOf('react:✅');
    assert.ok(sendIdx >= 0 && checkIdx > sendIdx, 'teks + ✅ sebelum voice note menyusul');
  });

  test('dispatch tertunda gagal: pemberitahuan singkat, teks tetap terkirim', async () => {
    const h = createHarness({
      streamingEditEnabled: false,
      agentImpl: async () => ({
        text: 'Oke, suaranya menyusul ya~',
        toolsCalled: ['dispatch:tts'],
        latencyMs: 1,
        telemetry: {},
        deferredDispatches: [
          {
            commandName: 'tts',
            run: async () => ({ status: 'failed', dispatchId: 'stub' }),
          },
        ],
      }),
    });
    await h.dispatch('!ai sapa grup ini dong');
    await sleep(30);
    assert.equal(h.sent.length, 2, 'teks balasan + pemberitahuan kegagalan suara');
    assert.match(h.sent[0]?.text ?? '', /menyusul/);
    assert.match(h.sent[1]?.text ?? '', /gagal dibuat/);
    assert.ok(h.reactions.includes('✅'));
    assert.ok(!h.reactions.includes('❌'));
  });
});
