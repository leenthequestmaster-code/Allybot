// Audit latensi Fase 3 + watchdog (PR-3): fast lane chat sederhana,
// TTS dispatch tertunda setelah teks, watchdog first-token/failover,
// dan tidur 429 yang dipersingkat. Stub model OpenAI-compatible lokal;
// tidak ada panggilan jaringan keluar.
import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AllysseaAgentService,
  FAST_LANE_MAX_OUTPUT_TOKENS,
  FULL_LANE_MAX_OUTPUT_TOKENS,
  isFastLaneEnabled,
  isTtsDeferredDispatchEnabled,
  RATE_LIMIT_MAX_SLEEP_MS,
  resolveFastLaneReasoning,
  resolveFirstTokenWatchdogMs,
  wibDateString,
} from '../src/services/allyssea-agent-service.js';
import {
  classifyFastLaneTurn,
  EMPTY_ROUTER_CONTEXT,
  ENABLE_EXTRA_TOOLS_NAME,
} from '../src/services/agent-tool-router.js';

const GROUP_JID = '120363400445337843@g.us';
const SENDER = '6281000000001@s.whatsapp.net';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('classifier fast lane (konservatif)', () => {
  test('obrolan sederhana dan pertanyaan umum pendek = fast', () => {
    for (const text of [
      'halo, lagi apa?',
      'pagi Chlona, apa kabar?',
      'makasih yaa',
      'aku lagi sedih hari ini',
      'kenapa langit berwarna biru?',
      'jam berapa sekarang?',
      '2 + 2 berapa?',
      'menurutmu kopi atau teh?',
    ]) {
      assert.equal(classifyFastLaneTurn({ messageText: text }).fast, true, text);
    }
  });

  test('kebutuhan tool/arsip/kanon/fitur/longform = lane penuh', () => {
    const cases: [string, string][] = [
      ['cek arsip grup kemarin dong', 'archive-or-history'],
      ['apa itu Astresence di Allyssea?', 'canon-or-rp'],
      ['siapa yang nge-tag aku tadi?', 'people-or-group-data'],
      ['buatkan gambar kucing', 'feature-or-media'],
      ['ucapkan halo dengan suara dong', 'feature-or-media'],
      ['jelaskan secara detail dan lengkap soal ini', 'longform-or-analysis'],
      ['berita terkini hari ini apa?', 'current-or-external-data'],
      ['ingat ya namaku Budi', 'memory-or-moderation'],
      ['rapat tanggal 5 Des kemarin bahas apa?', 'archive-or-history'],
      ['Ini namanya siapa? (pesan "Hee")', 'people-or-group-data'],
      ['Tolong tag Raka', 'people-or-group-data'],
      ['Siapa itu Zzzqqq?', 'people-or-group-data'],
      ['Kualitas CST sendiri bagaimana', 'people-or-group-data'],
      ['Bacain semua pesan dari awal sampai sekarang dong', 'archive-or-history'],
      ['Bagaimana tingkat keramaian di Guide dari awal?', 'archive-or-history'],
      ['buka https://example.com dong', 'url-or-code'],
    ];
    for (const [text, reason] of cases) {
      const result = classifyFastLaneTurn({ messageText: text });
      assert.equal(result.fast, false, text);
      assert.equal(result.reason, reason, text);
    }
  });

  test('media/quote/trigger/RP/panjang selalu lane penuh', () => {
    assert.equal(
      classifyFastLaneTurn({ messageText: 'halo' }, { ...EMPTY_ROUTER_CONTEXT, hasMedia: true }).fast,
      false,
    );
    assert.equal(
      classifyFastLaneTurn({ messageText: 'halo', quotedText: 'pesan lama' }).fast,
      false,
    );
    assert.equal(
      classifyFastLaneTurn({ messageText: 'halo' }, EMPTY_ROUTER_CONTEXT, ['weather_lookup']).fast,
      false,
    );
    assert.equal(
      classifyFastLaneTurn(
        { messageText: 'halo' },
        { ...EMPTY_ROUTER_CONTEXT, isGroup: true, isRpGroup: true },
      ).fast,
      false,
    );
    assert.equal(classifyFastLaneTurn({ messageText: 'halo '.repeat(80) }).fast, false);
    assert.equal(classifyFastLaneTurn({ messageText: '' }).fast, false);
  });
});

describe('kill switch + resolusi env', () => {
  test('AI_FAST_LANE default ON, mati hanya 0/false/off/no', () => {
    assert.equal(isFastLaneEnabled({}), true);
    assert.equal(isFastLaneEnabled({ AI_FAST_LANE: '0' }), false);
    assert.equal(isFastLaneEnabled({ AI_FAST_LANE: 'off' }), false);
    assert.equal(isFastLaneEnabled({ AI_FAST_LANE: '1' }), true);
  });

  test('AI_TTS_DEFERRED_DISPATCH default ON', () => {
    assert.equal(isTtsDeferredDispatchEnabled({}), true);
    assert.equal(isTtsDeferredDispatchEnabled({ AI_TTS_DEFERRED_DISPATCH: 'false' }), false);
  });

  test('reasoning fast lane default low, bisa dimatikan', () => {
    assert.equal(resolveFastLaneReasoning({}), 'low');
    assert.equal(resolveFastLaneReasoning({ AI_FAST_REASONING: 'minimal' }), 'minimal');
    assert.equal(resolveFastLaneReasoning({ AI_FAST_REASONING: 'provider-default' }), undefined);
    assert.equal(resolveFastLaneReasoning({ AI_FAST_REASONING: 'ngawur' }), 'low');
  });

  test('ambang watchdog: fast 10 dtk, penuh 15 dtk, override env', () => {
    assert.equal(resolveFirstTokenWatchdogMs('fast', {}), 10_000);
    assert.equal(resolveFirstTokenWatchdogMs('full', {}), 15_000);
    assert.equal(resolveFirstTokenWatchdogMs('fast', { AI_FIRST_TOKEN_WATCHDOG_MS: '0' }), 0);
    assert.equal(resolveFirstTokenWatchdogMs('full', { AI_FIRST_TOKEN_WATCHDOG_MS: '7000' }), 7_000);
    assert.equal(RATE_LIMIT_MAX_SLEEP_MS, 8_000);
    assert.equal(FAST_LANE_MAX_OUTPUT_TOKENS, 1_024);
    assert.equal(FULL_LANE_MAX_OUTPUT_TOKENS, 16_000);
  });
});

// --- Integrasi stub model ---------------------------------------------------

interface ScriptEntry {
  readonly delayMs?: number;
  readonly status?: number;
  readonly body?: string;
  readonly chunks?: { delta: Record<string, unknown>; finishReason: string | null }[];
}

function sseChunk(delta: Record<string, unknown>, finishReason: string | null) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-stub',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'stub',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}
const textStep = (text: string, finishReason = 'stop'): ScriptEntry => ({
  chunks: [
    { delta: { role: 'assistant', content: text }, finishReason: null },
    { delta: {}, finishReason },
  ],
});
const toolStep = (
  text: string,
  calls: { name: string; args: Record<string, unknown> }[],
): ScriptEntry => ({
  chunks: [
    { delta: { role: 'assistant', content: text }, finishReason: null },
    {
      delta: {
        tool_calls: calls.map((c, i) => ({
          index: i,
          id: `call_${i}`,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      },
      finishReason: null,
    },
    { delta: {}, finishReason: 'tool_calls' },
  ],
});

describe('integrasi fast lane + watchdog + TTS tertunda', () => {
  let requests: Record<string, any>[] = [];
  let script: ScriptEntry[] = [];
  let baseUrl = '';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push(JSON.parse(body) as Record<string, any>);
      const next = script.shift();
      const respond = () => {
        if (res.destroyed || res.writableEnded) return;
        if (!next) { res.writeHead(500); res.end('no script left'); return; }
        if (next.status) {
          res.writeHead(next.status, { 'Content-Type': 'application/json' });
          res.end(next.body ?? '{}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.end((next.chunks ?? []).map((p) => sseChunk(p.delta, p.finishReason)).join('') + 'data: [DONE]\n\n');
      };
      if (next?.delayMs) setTimeout(respond, next.delayMs);
      else respond();
    });
  });

  beforeAll(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  const fakeServices = new Map<string, unknown>([
    ['allybot-memory', {
      isEnabled: true,
      searchKnowledgeVault: async () => [],
      searchEpisodic: async () => [],
      getUserSlots: async () => [],
    }],
    ['gatekeeper', { listOfficialGroups: () => [], getIdentityAliases: (jid: string) => [jid], getGroupKind: () => 'general' }],
    ['chat-history', { getRecentMessages: async () => [], getMessagesSince: async () => ({ entries: [], scanned: 0, partial: false }) }],
  ]);

  function makeCommands(dispatchDelayMs = 0) {
    const dispatched: string[] = [];
    const commands = {
      list: () => [],
      get: (name: string) =>
        ['tts', 'suara', 'play'].includes(name)
          ? { name: name === 'suara' ? 'tts' : name, hidden: false }
          : undefined,
      dispatch: async (message: { text: string }) => {
        if (dispatchDelayMs > 0) await sleep(dispatchDelayMs);
        dispatched.push(message.text);
        return { status: 'ok', dispatchId: 'stub-dispatch' };
      },
      register: () => () => {},
    };
    return { commands, dispatched };
  }

  function makeService(extra: Record<string, unknown> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'fastlane-turn-'));
    const svc = new AllysseaAgentService({
      baseUrl,
      apiKey: 'test-key',
      modelId: 'stub-model',
      fallbackEnabled: false,
      telemetryArchiveDir: dir,
      ...extra,
    } as never);
    return { svc, dir };
  }

  function makeInput(instruction: string, commands: unknown) {
    return {
      message: {
        id: 'MSG-1', remoteJid: GROUP_JID, senderJid: SENDER, pushName: 'Tester',
        text: instruction, groupName: 'Grup Uji', timestamp: Date.now(), fromMe: false,
      },
      instruction,
      prefix: '!',
      contextPolicy: 'full' as const,
      history: [],
      services: fakeServices as never,
      commands: commands as never,
    };
  }

  async function readArchiveRow(dir: string): Promise<Record<string, unknown>> {
    const file = join(dir, `agent-turns-${wibDateString()}.jsonl`);
    for (let i = 0; i < 40; i++) {
      if (existsSync(file)) {
        const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
        if (lines.length > 0) return JSON.parse(lines[lines.length - 1] as string) as Record<string, unknown>;
      }
      await sleep(50);
    }
    throw new Error('arsip telemetri tidak tertulis');
  }

  const toolNamesOf = (req: Record<string, any>) =>
    ((req.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name).sort();
  const systemOf = (req: Record<string, any>) =>
    ((req.messages ?? []) as { role: string; content: string }[])
      .find((m) => m.role === 'system')?.content ?? '';

  test('fast lane: hanya tool eskalasi, cap 1024, reasoning low, prompt ringkas', async () => {
    requests = [];
    script = [textStep('Halo! Lagi santai nih, kamu gimana?')];
    const { commands } = makeCommands();
    const { svc, dir } = makeService();
    const res = await svc.runMemberAgent(makeInput('halo, lagi apa?', commands));
    assert.match(res.text, /Halo/);
    assert.equal(requests.length, 1);
    assert.deepEqual(toolNamesOf(requests[0] as never), [ENABLE_EXTRA_TOOLS_NAME]);
    assert.equal(requests[0]?.max_tokens, FAST_LANE_MAX_OUTPUT_TOKENS);
    assert.equal(requests[0]?.reasoning_effort, 'low');
    assert.match(systemOf(requests[0] as never), /MODE OBROLAN CEPAT/);
    assert.doesNotMatch(systemOf(requests[0] as never), /DAFTAR COMMAND BOT/);
    assert.equal(res.telemetry.lane, 'fast');
    const row = await readArchiveRow(dir);
    assert.equal(row.profile, 'fast_lane');
    assert.equal(row.lane, 'fast');
  });

  test('fast lane jalur command: prefix !ai di message.text tidak membatalkan', async () => {
    requests = [];
    script = [textStep('Halo juga!')];
    const { commands } = makeCommands();
    const { svc } = makeService();
    const input = makeInput('halo, lagi apa?', commands);
    (input.message as { text: string }).text = '!ai halo, lagi apa?';
    const res = await svc.runMemberAgent(input);
    assert.equal(res.telemetry.lane, 'fast');
    assert.deepEqual(toolNamesOf(requests[0] as never), [ENABLE_EXTRA_TOOLS_NAME]);
  });

  test('eskalasi: model minta tool -> langkah berikut lane penuh', async () => {
    requests = [];
    script = [
      toolStep('', [{ name: ENABLE_EXTRA_TOOLS_NAME, args: { tools: ['search_cross_group_archive'] } }]),
      textStep('Sudah kucek arsipnya, ini hasilnya.'),
    ];
    const { commands } = makeCommands();
    const { svc, dir } = makeService();
    const res = await svc.runMemberAgent(makeInput('halo, lagi apa?', commands));
    assert.match(res.text, /Sudah kucek/);
    assert.equal(requests.length, 2);
    assert.deepEqual(toolNamesOf(requests[0] as never), [ENABLE_EXTRA_TOOLS_NAME]);
    assert.ok(toolNamesOf(requests[1] as never).includes('search_cross_group_archive'));
    assert.ok(toolNamesOf(requests[1] as never).includes('dispatch_bot_tool'));
    assert.equal(requests[1]?.max_tokens, FULL_LANE_MAX_OUTPUT_TOKENS);
    assert.equal(requests[1]?.reasoning_effort, undefined);
    assert.match(systemOf(requests[1] as never), /ATURAN WAJIB PEMANGGILAN TOOL/);
    assert.equal(res.telemetry.lane, 'fast_escalated');
    const row = await readArchiveRow(dir);
    assert.equal(row.profile, 'fast_lane_escalated');
  });

  test('fast lane terpotong cap -> ulangi sekali di lane penuh', async () => {
    requests = [];
    script = [
      textStep('Jawaban yang terpotong di tengah kalim', 'length'),
      textStep('Jawaban lengkap dari lane penuh.'),
    ];
    const { commands } = makeCommands();
    const { svc } = makeService();
    const res = await svc.runMemberAgent(makeInput('halo, lagi apa?', commands));
    assert.equal(res.text, 'Jawaban lengkap dari lane penuh.');
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.max_tokens, FULL_LANE_MAX_OUTPUT_TOKENS);
    assert.equal(res.telemetry.lane, 'fast_escalated');
  });

  test('lane penuh tidak berubah: cap 16000, tanpa reasoning_effort', async () => {
    requests = [];
    script = [textStep('Cuaca Medan hari ini cerah.')];
    const { commands } = makeCommands();
    const { svc } = makeService();
    const res = await svc.runMemberAgent(makeInput('cuaca di Medan hari ini gimana?', commands));
    assert.match(res.text, /Cuaca/);
    assert.equal(requests[0]?.max_tokens, FULL_LANE_MAX_OUTPUT_TOKENS);
    assert.equal(requests[0]?.reasoning_effort, undefined);
    assert.ok(toolNamesOf(requests[0] as never).includes('weather_lookup'));
    assert.equal(res.telemetry.lane, 'full');
  });

  test('kill switch fast lane: obrolan sederhana tetap lane penuh', async () => {
    requests = [];
    script = [textStep('Halo!')];
    const { commands } = makeCommands();
    const { svc } = makeService({ fastLaneEnabled: false });
    const res = await svc.runMemberAgent(makeInput('halo, lagi apa?', commands));
    assert.ok(toolNamesOf(requests[0] as never).includes('dispatch_bot_tool'));
    assert.equal(requests[0]?.max_tokens, FULL_LANE_MAX_OUTPUT_TOKENS);
    assert.equal(res.telemetry.lane, 'full');
  });

  test('watchdog: attempt stall di-abort, failover ke fallback model', async () => {
    requests = [];
    script = [
      { delayMs: 2_000, chunks: textStep('Terlambat.').chunks },
      textStep('Jawaban dari fallback.'),
    ];
    const { commands } = makeCommands();
    const { svc } = makeService({
      firstTokenWatchdogMs: 300,
      fallbackEnabled: true,
      fallbackModelId: 'stub-fallback',
      fallbackBaseUrl: baseUrl,
    });
    const started = Date.now();
    const res = await svc.runMemberAgent(makeInput('cuaca di Medan hari ini gimana?', commands));
    const elapsed = Date.now() - started;
    assert.equal(res.text, 'Jawaban dari fallback.');
    assert.deepEqual(requests.map((r) => r.model), ['stub-model', 'stub-fallback']);
    assert.ok(elapsed < 1_500, `watchdog harus memotong stall 2 dtk (aktual ${elapsed} ms)`);
  });

  test('watchdog tanpa fallback: retry sekali model yang sama', async () => {
    requests = [];
    script = [
      { delayMs: 2_000, chunks: textStep('Terlambat.').chunks },
      textStep('Jawaban retry.'),
    ];
    const { commands } = makeCommands();
    const { svc } = makeService({ firstTokenWatchdogMs: 300 });
    const started = Date.now();
    const res = await svc.runMemberAgent(makeInput('halo, lagi apa?', commands));
    assert.equal(res.text, 'Jawaban retry.');
    assert.equal(requests.length, 2);
    assert.ok(Date.now() - started < 1_500);
  });

  test('watchdog tidak membunuh eksekusi tool yang sah dan lama', async () => {
    requests = [];
    script = [
      toolStep('', [{ name: 'dispatch_bot_tool', args: { commandName: 'play', argsText: 'Duka' } }]),
      textStep('Lagunya sudah kuputar ya~'),
    ];
    const { commands, dispatched } = makeCommands(800);
    const { svc } = makeService({ firstTokenWatchdogMs: 300 });
    const started = Date.now();
    const res = await svc.runMemberAgent(makeInput('putarkan lagu Duka dong', commands));
    assert.match(res.text, /sudah kuputar/);
    assert.deepEqual(dispatched, ['!play Duka']);
    assert.ok(Date.now() - started >= 800, 'tool 800 ms harus selesai, bukan di-abort watchdog 300 ms');
  });

  test('dispatch:tts tertunda: teks final dulu, dispatch belum jalan saat turn selesai', async () => {
    requests = [];
    script = [
      toolStep('', [{ name: 'dispatch_bot_tool', args: { commandName: 'tts', argsText: 'halo semuanya' } }]),
      textStep('Oke, suaranya menyusul ya~'),
    ];
    const { commands, dispatched } = makeCommands();
    const { svc } = makeService();
    const res = await svc.runMemberAgent(makeInput('ucapkan halo semuanya dengan suara dong', commands));
    assert.equal(res.text, 'Oke, suaranya menyusul ya~');
    assert.deepEqual(dispatched, [], 'sintesis TTS tidak boleh jalan di dalam turn');
    assert.equal(res.deferredDispatches?.length, 1);
    assert.equal(res.deferredDispatches?.[0]?.commandName, 'tts');
    // Hasil tool yang dilihat model jujur soal penundaan.
    const secondRequest = JSON.stringify(requests[1]?.messages ?? []);
    assert.match(secondRequest, /menyusul/);
    const result = await res.deferredDispatches?.[0]?.run();
    assert.equal(result?.status, 'ok');
    assert.deepEqual(dispatched, ['!tts halo semuanya']);
  });

  test('kill switch TTS tertunda mati: dispatch sinkron seperti lama', async () => {
    requests = [];
    script = [
      toolStep('', [{ name: 'dispatch_bot_tool', args: { commandName: 'tts', argsText: 'halo' } }]),
      textStep('Sudah kukirim suaranya.'),
    ];
    const { commands, dispatched } = makeCommands();
    const { svc } = makeService({ ttsDeferredDispatchEnabled: false });
    const res = await svc.runMemberAgent(makeInput('ucapkan halo dengan suara dong', commands));
    assert.deepEqual(dispatched, ['!tts halo']);
    assert.equal(res.deferredDispatches, undefined);
  });

  // Terakhir: noteRateLimit(20 dtk) mengotori gate proses ini.
  test('429 reset lama tidak ditiduri: failover cepat ke fallback', { timeout: 30_000 }, async () => {
    requests = [];
    const rateLimited: ScriptEntry = {
      status: 429,
      body: JSON.stringify({
        error: { message: '[429]: Rate limit reached (reset after 20s)', type: 'rate_limit' },
      }),
    };
    // AI SDK retry internal (maxRetries default) menghabiskan beberapa
    // respons 429 sebelum error sampai ke kode agent.
    script = [rateLimited, rateLimited, rateLimited, rateLimited, textStep('Jawaban fallback.')];
    const { commands } = makeCommands();
    const { svc } = makeService({
      fallbackEnabled: true,
      fallbackModelId: 'stub-fallback',
      fallbackBaseUrl: baseUrl,
    });
    const started = Date.now();
    const res = await svc.runMemberAgent(makeInput('cuaca di Medan hari ini gimana?', commands));
    const elapsed = Date.now() - started;
    assert.equal(res.text, 'Jawaban fallback.');
    assert.equal(requests[requests.length - 1]?.model, 'stub-fallback');
    assert.ok(elapsed < 20_000, `tidak boleh tidur reset 20 dtk (aktual ${elapsed} ms)`);
  });
});
