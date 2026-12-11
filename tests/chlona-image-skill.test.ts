/**
 * Pengetahuan skill gambar Chlona (flow_studio): skema aspect/transparent,
 * wiring terstruktur sampai generateImageWithAi (mock), panduan terpasang,
 * trigger router natural, prompt agent tidak dirusak cleaner/wrapper.
 * Hermetik penuh — tidak ada generation live.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test, vi, beforeEach, expect } from 'vitest'
import pino from 'pino'
import {
  buildFlowStudioDispatchOptions,
  executeFlowStudio,
  FLOW_STUDIO_PROMPT_MAX_CHARS,
  FLOW_STUDIO_SYSTEM_GUIDANCE,
  FLOW_STUDIO_TOOL_DESCRIPTION,
  flowStudioInputSchema,
  type FlowStudioInput,
} from '../src/services/flow-studio-tool.js'
import { buildAgentToolRulesBlock } from '../src/services/allyssea-agent-service.js'
import {
  classifyFastLaneTurn,
  matchesFlowStudioIntent,
  selectToolsForTurn,
  type AgentToolRouterContext,
} from '../src/services/agent-tool-router.js'
import { createAiPlugin, isImageEditRequestText } from '../src/framework/plugins/ai.js'
import { CommandRegistry } from '../src/framework/command-registry.js'
import { EventBus } from '../src/framework/event-bus.js'
import { ServiceRegistry } from '../src/framework/service-registry.js'

const { mockGenerateImage } = vi.hoisted(() => ({ mockGenerateImage: vi.fn() }))

vi.mock('../src/services/image-generation-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/image-generation-service.js')>()
  return { ...actual, generateImageWithAi: mockGenerateImage }
})

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 3)])
const logger = pino({ level: 'silent' })
const config = { commandPrefix: '!', defaultCooldownMs: 0 }

describe('skema flow_studio', () => {
  test('aspect/transparent valid diterima, default durasi 8', () => {
    const parsed = flowStudioInputSchema.parse({
      mode: 'image',
      prompt: 'a glossy cartoon cat sticker, isolated on a transparent background',
      aspectRatio: '1:1',
      transparent: true,
    })
    assert.equal(parsed.aspectRatio, '1:1')
    assert.equal(parsed.transparent, true)
    assert.equal(parsed.durationSeconds, 8)
    for (const aspectRatio of ['1:1', '9:16', '3:4', '4:3', '16:9']) {
      assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'kucing', aspectRatio }).success, true, aspectRatio)
    }
    // Tanpa aspect/transparent tetap valid (edit ikut referensi).
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'ubah jadi biru' }).success, true)
  })

  test('aspect/transparent/prompt invalid ditolak', () => {
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'kucing', aspectRatio: '21:9' }).success, false)
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'kucing', aspectRatio: 'landscape' }).success, false)
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'kucing', transparent: 'yes' }).success, false)
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'ab' }).success, false)
    assert.equal(
      flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'x'.repeat(FLOW_STUDIO_PROMPT_MAX_CHARS + 1) }).success,
      false,
    )
    assert.equal(
      flowStudioInputSchema.safeParse({ mode: 'image', prompt: 'x'.repeat(FLOW_STUDIO_PROMPT_MAX_CHARS) }).success,
      true,
    )
    assert.equal(flowStudioInputSchema.safeParse({ mode: 'video', prompt: 'kucing', durationSeconds: 30 }).success, false)
  })

  test('opsi dispatch: image selalu terstruktur, video mengabaikan opsi gambar', () => {
    const image: FlowStudioInput = { mode: 'image', prompt: 'kucing', durationSeconds: 8, aspectRatio: '9:16', transparent: false }
    assert.deepEqual(buildFlowStudioDispatchOptions(image), { image: { aspectRatio: '9:16', transparent: false } })
    assert.deepEqual(buildFlowStudioDispatchOptions({ mode: 'image', prompt: 'kucing', durationSeconds: 8 }), { image: {} })
    assert.equal(
      buildFlowStudioDispatchOptions({ mode: 'video', prompt: 'kucing', durationSeconds: 8, aspectRatio: '16:9', transparent: true }),
      undefined,
    )
  })
})

describe('panduan terpasang', () => {
  test('deskripsi tool memuat kapabilitas + aturan prompting, tanpa nama model', () => {
    for (const needle of [
      'maks 4 referensi',
      'di-reply lagi untuk edit lanjutan',
      'stiker/cutout transparan',
      'poster berteks terbaca',
      '1:1/9:16/3:4/4:3/16:9',
      'WAJIB Inggris',
      'material/finish',
      'konteks/tujuan',
      'kamera/lensa',
      'palet hex',
      'negatif semantik',
      'tanda kutip persis',
      'isolated on a transparent background, zero white outline, zero glow, zero drop shadow',
      'keep everything else exactly the same',
      'segment and extract only X',
      'mewarnai panel komik/manga, lineart, dan sketsa hitam-putih adalah edit yang DIDUKUNG',
      'colorize this exact black-and-white manga/comic panel',
      'preserve the exact lineart, composition, poses, faces and panel borders',
      'keep all speech-bubble text and dialogue exactly unchanged and legible',
      'Kuota harian terbatas',
      '±20-30 dtk',
    ]) {
      assert.ok(FLOW_STUDIO_TOOL_DESCRIPTION.includes(needle), needle)
    }
    assert.doesNotMatch(FLOW_STUDIO_TOOL_DESCRIPTION, /nano banana|gemini/i)
  })

  test('panduan sistem: langsung panggil, jujur, bumbu dapur, kecenderungan', () => {
    const block = buildAgentToolRulesBlock()
    assert.ok(block.includes(FLOW_STUDIO_SYSTEM_GUIDANCE))
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /JANGAN suruh user mengetik command manual/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /JANGAN pakai dispatch_bot_tool untuk gambar/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /kuota habis: jujur/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /jangan sebut nama model\/tool\/arsitektur internal/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /sebagai kecenderungan, bukan pola wajib/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /mewarnai panel\/lineart\/sketsa adalah edit gambar yang DIDUKUNG/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /JANGAN PERNAH mengaku tidak bisa mengedit\/mewarnai/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /gambar terlampir\/di-reply\/baru dikirim dan permintaan visual apa pun, panggil tool-nya/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /pertanyaan kemampuan/)
    assert.match(FLOW_STUDIO_SYSTEM_GUIDANCE, /jangan generate tanpa diminta/)
    // Token diet: tanpa flow_studio aktif, panduan tidak terkirim.
    const withoutFlow = buildAgentToolRulesBlock(['dispatch_bot_tool', 'search_cross_group_archive'])
    assert.ok(!withoutFlow.includes(FLOW_STUDIO_SYSTEM_GUIDANCE))
  })
})

describe('executeFlowStudio', () => {
  function deps(overrides: Record<string, unknown> = {}) {
    const dispatched: { message: { text?: string }; options: unknown }[] = []
    const calls: string[] = []
    return {
      dispatched,
      calls,
      deps: {
        isFullBotRoom: true,
        prefix: '!',
        message: {
          id: 'm1',
          remoteJid: '6281@s.whatsapp.net',
          senderJid: '6281@s.whatsapp.net',
          text: 'buatkan stiker kucing transparan',
          timestamp: Date.now(),
          fromMe: false,
        },
        commands: {
          register: () => () => {},
          get: (name: string) => ({ name, handler: async () => {} }),
          list: () => [],
          dispatch: async (message: { text?: string }, options?: unknown) => {
            dispatched.push({ message, options })
            return { status: 'ok', command: 'img', dispatchId: 'd1' }
          },
        },
        tryReserveMediaDispatch: () => true,
        onToolCall: (mode: string) => calls.push(mode),
        describeFailure: (name: string) => `Command ${name} gagal dijalankan.`,
        ...overrides,
      } as never,
    }
  }

  test('image: aspect/transparent lewat opsi terstruktur, bukan teks', async () => {
    const { dispatched, deps: d } = deps()
    const result = await executeFlowStudio(
      { mode: 'image', prompt: 'a cat sticker #FF8800, isolated on a transparent background', durationSeconds: 8, aspectRatio: '1:1', transparent: true },
      d,
    )
    assert.equal(result.ok, true)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].message.text, '!img a cat sticker #FF8800, isolated on a transparent background')
    assert.deepEqual(dispatched[0].options, { image: { aspectRatio: '1:1', transparent: true } })
    assert.match((result as { note: string }).note, /edit lanjutan/)
  })

  test('video: opsi gambar diabaikan + dicatat jujur', async () => {
    const { dispatched, deps: d } = deps()
    const result = await executeFlowStudio(
      { mode: 'video', prompt: 'a cat running', durationSeconds: 6, aspectRatio: '16:9', transparent: true },
      d,
    )
    assert.equal(result.ok, true)
    assert.equal(dispatched[0].message.text, '!vid --dur=6 a cat running')
    assert.equal(dispatched[0].options, undefined)
    assert.match((result as { note: string }).note, /diabaikan untuk video/)
  })

  test('bukan Bot Room/DM dan cap media: tidak dispatch', async () => {
    const a = deps({ isFullBotRoom: false })
    const denied = await executeFlowStudio({ mode: 'image', prompt: 'kucing', durationSeconds: 8 }, a.deps)
    assert.equal(denied.ok, false)
    assert.equal(a.dispatched.length, 0)
    assert.match((denied as { error: string }).error, /Voice & Bot Room atau DM/)

    const b = deps({ tryReserveMediaDispatch: () => false })
    const capped = await executeFlowStudio({ mode: 'image', prompt: 'kucing', durationSeconds: 8 }, b.deps)
    assert.equal(capped.ok, false)
    assert.equal(b.dispatched.length, 0)
  })

  test('dispatch gagal: error jujur + alternatif, bukan sukses palsu', async () => {
    const { deps: d } = deps({
      commands: {
        register: () => () => {},
        get: (name: string) => ({ name, handler: async () => {} }),
        list: () => [],
        dispatch: async () => ({ status: 'denied', command: 'img', reason: 'cooldown', dispatchId: 'd2' }),
      },
    })
    const result = await executeFlowStudio({ mode: 'image', prompt: 'kucing', durationSeconds: 8 }, d)
    assert.equal(result.ok, false)
    assert.match((result as { error: string }).error, /jujur/)
    assert.match((result as { error: string }).error, /jangan klaim berhasil/)
  })
})

describe('router: permintaan gambar natural memicu flow_studio', () => {
  const DM: AgentToolRouterContext = { isGroup: false, isRpGroup: false, hasMedia: false, quotedHasMedia: false }
  const DM_QUOTED: AgentToolRouterContext = { isGroup: false, isRpGroup: false, hasMedia: false, quotedHasMedia: true }
  const hits = (text: string, ctx: AgentToolRouterContext = DM) =>
    selectToolsForTurn({ messageText: text, quotedText: '' }, ctx).triggerHits

  test('positif kapabilitas baru', () => {
    assert.ok(hits('buatkan stiker kucing transparan dong').includes('flow_studio'))
    assert.ok(hits('jadikan stiker transparan ya', DM_QUOTED).includes('flow_studio'))
    assert.ok(hits('hapus background-nya dong', DM_QUOTED).includes('flow_studio'))
    assert.ok(hits('ganti background foto ini jadi pantai').includes('flow_studio'))
    assert.ok(hits('gabungkan kedua foto ini jadi satu').includes('flow_studio'))
    assert.ok(hits('tambahkan topi ke foto ini', DM_QUOTED).includes('flow_studio'))
    assert.ok(hits('gambarkan kucing astronot di bulan').includes('flow_studio'))
    assert.ok(hits('buatkan wallpaper kucing buat hp').includes('flow_studio'))
    assert.ok(hits('desain poster acara besok bertuliskan Halo').includes('flow_studio'))
  })

  test('negatif lama tetap tidak memicu', () => {
    assert.ok(!hits('bikin stiker brat dong').includes('flow_studio'))
    assert.ok(!hits('cari gambar kucing').includes('flow_studio'))
    assert.ok(!hits('carikan foto pinterest yang aesthetic').includes('flow_studio'))
    assert.ok(!hits('halo, lagi apa?').includes('flow_studio'))
  })

  test('coloring panel/lineart/sketsa memicu TANPA flag media (insiden warnai panel)', () => {
    // Persis laporan 2026-12-11: tag + "warnai panel ini", gambar
    // dikirim terpisah sehingga tidak ada flag media di turn teks.
    for (const text of [
      'warnai panel ini',
      'Chlona, warnai panel ini dong',
      'tolong mewarnai panel komik ini ya',
      'warnain lineart ini',
      'pewarnaan sketsa ini dong',
      'coloring panel manga ini',
      'colour this panel please',
      'colorize this manga panel',
      'manga coloring dong',
      'arsir panel ini',
      'tambah shading ke sketsa ini',
      'shading panel ini dong',
      'sketsa ini jadi berwarna ya',
      'buat panel ini full color',
      'kasih warna dong',
      'bisa mewarnai panel?',
    ]) {
      assert.ok(hits(text).includes('flow_studio'), text)
    }
  })

  test('verba edit natural lain memicu tanpa flag media', () => {
    for (const text of [
      'perbaiki gambar ini dong',
      'ubah warna rambutnya jadi biru',
      'ganti warna bajunya',
      'ganti suasana gambar ini jadi malam',
      'ganti suasananya dong',
      'hapus objek orang di belakang',
      'tambah objek bulan di langit',
      'edit panel ini jadi lebih gelap',
      'fix this image please',
      'remove the person from this photo',
      'change the background to a beach',
      'make it colorful',
    ]) {
      assert.ok(hits(text).includes('flow_studio'), text)
    }
  })

  test('obrolan biasa soal warna/panel/komik tidak memicu', () => {
    for (const text of [
      'warna favoritmu apa?',
      'panel surya di atap itu gimana cara kerjanya?',
      'komik yang kemarin seru banget',
      'lineart-nya rapi banget ya',
      'shading di gambar itu bagus',
      'arsiran pensilnya halus banget',
      'panel ini berwarna-warni ya',
      'ganti suasana hati dulu ah, capek',
      'ubah gaya tulisanmu dong',
      'perbaiki tulisan ini ya',
      'what color is this panel?',
      'the color of her hair is pretty',
      'tambah orang di grup dong',
    ]) {
      assert.ok(!hits(text).includes('flow_studio'), text)
    }
  })

  test('gambar terlampir/di-reply sendiri membuka flow_studio walau kata kunci lemah', () => {
    const DM_IMAGE: AgentToolRouterContext = { ...DM, hasMedia: true, hasImageMedia: true }
    const DM_QUOTED_IMAGE: AgentToolRouterContext = {
      ...DM,
      quotedHasMedia: true,
      quotedHasImageMedia: true,
    }
    assert.ok(hits('tolong dong ini', DM_IMAGE).includes('flow_studio'))
    assert.ok(hits('yang ini ya', DM_QUOTED_IMAGE).includes('flow_studio'))
    assert.ok(hits('halo', DM_IMAGE).includes('flow_studio'))
    // Media non-gambar (VN/video/stiker: hasMedia tanpa flag gambar)
    // TIDAK membuka tool hanya karena ada media.
    const DM_AUDIO: AgentToolRouterContext = { ...DM, hasMedia: true }
    assert.ok(!hits('halo, lagi apa?', DM_AUDIO).includes('flow_studio'))
    // Penjaga eksklusi tetap berlaku walau ada gambar.
    assert.ok(!hits('bikin stiker brat dong', DM_IMAGE).includes('flow_studio'))
    assert.ok(!hits('cari gambar kucing', DM_QUOTED_IMAGE).includes('flow_studio'))
  })

  test('intent edit vs pertanyaan isi gambar (bypass vision)', () => {
    // Permintaan edit atas gambar terlampir/di-reply -> agent/flow_studio.
    assert.equal(isImageEditRequestText('warnai panel ini'), true)
    assert.equal(isImageEditRequestText('ganti background-nya jadi pantai'), true)
    assert.equal(isImageEditRequestText('color this panel'), true)
    assert.equal(isImageEditRequestText('tolong dong ini'), false)
    // Pertanyaan isi gambar tetap jalur vision.
    assert.equal(isImageEditRequestText('gambar apa ini?'), false)
    assert.equal(isImageEditRequestText('ini siapa?'), false)
    assert.equal(isImageEditRequestText(''), false)
    // matchesFlowStudioIntent sendiri tidak memuat aturan gambar-saja:
    // teks lemah + flag gambar bukan intent edit.
    assert.equal(matchesFlowStudioIntent('tolong dong ini', '', { hasImageMedia: true }), false)
    assert.equal(matchesFlowStudioIntent('warnai panel ini'), true)
  })

  test('fast lane: permintaan coloring tidak masuk lane cepat', () => {
    const triggerHits = hits('warnai panel ini')
    assert.equal(
      classifyFastLaneTurn({ messageText: 'warnai panel ini' }, DM, triggerHits).fast,
      false,
    )
    // Bahkan tanpa triggerHits (router mati), kata coloring mengeksklusi.
    assert.equal(classifyFastLaneTurn({ messageText: 'warnai panel ini' }, DM, []).fast, false)
  })
})

// --- Wiring registry -> handler img -> generateImageWithAi (mock) ---
class FakeWhatsApp {
  sent: { remoteJid: string; text: string }[] = []
  media: { remoteJid: string; payload: unknown }[] = []
  isConnected = true
  userJid = 'bot@s.whatsapp.net'
  onMessage() { return () => {} }
  onGroupParticipantUpdate() { return () => {} }
  onConnectionState() { return () => {} }
  async sendText(remoteJid: string, text: string) { this.sent.push({ remoteJid, text }) }
  async sendMedia(remoteJid: string, payload: unknown) { this.media.push({ remoteJid, payload }) }
  async sendMediaAlbum(remoteJid: string, payload: unknown) { this.media.push({ remoteJid, payload }) }
  async sendReaction() {}
  async downloadMedia() { return { data: PNG, mimeType: 'image/png', kind: 'image' } }
}

function makeHarness() {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const whatsapp = new FakeWhatsApp()
  const registry = new CommandRegistry(config, logger, whatsapp as never, services, events)
  services.register({ name: 'allyssea-agent', isReady: true, isDailyUsageLimitReached: () => false } as never)
  const plugin = createAiPlugin({ whatsapp: whatsapp as never })
  plugin.load?.({ logger, config, events, commands: registry, services })
  return { whatsapp, registry }
}

function message(id: string, text: string, options: Record<string, unknown> = {}) {
  return {
    id,
    remoteJid: '628111@s.whatsapp.net',
    text,
    timestamp: Date.now(),
    fromMe: false,
    senderJid: '628111@s.whatsapp.net',
    ...options,
  } as never
}

const fakeResult = {
  buffer: PNG,
  mimeType: 'image/png',
  source: 'gemini-image-nano-banana-3' as const,
  images: [{ buffer: PNG, mimeType: 'image/png' }],
}

describe('wiring handler img', () => {
  beforeEach(() => {
    mockGenerateImage.mockReset()
    mockGenerateImage.mockResolvedValue(fakeResult)
  })

  test('t2i agent: aspect/transparent/preservePrompt sampai generateImageWithAi', async () => {
    const { whatsapp, registry } = makeHarness()
    const prompt = 'A poster with the text "Halo Dunia" in bold sans-serif, background #1F3A5F, 85mm portrait'
    await registry.dispatch(message('w1', `!img ${prompt}`), { image: { aspectRatio: '9:16', transparent: false } })
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    const [sentPrompt, options] = mockGenerateImage.mock.calls[0]
    assert.equal(sentPrompt, prompt)
    assert.equal(options.aspectRatio, '9:16')
    assert.equal(options.transparent, false)
    assert.equal(options.preservePrompt, true)
    assert.equal(whatsapp.media.length, 1)
  })

  test('edit agent (reply): cutout transparan tanpa wrapper generik', async () => {
    const { registry } = makeHarness()
    const prompt = 'Segment and extract only the mug, centered with even transparent margins, keep every detail'
    await registry.dispatch(
      message('w2', `!img ${prompt}`, { quotedMedia: { kind: 'image', mimeType: 'image/jpeg' }, quotedMessageId: 'img-1' }),
      { image: { aspectRatio: '1:1', transparent: true } },
    )
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    const [sentPrompt, options] = mockGenerateImage.mock.calls[0]
    assert.equal(sentPrompt, prompt)
    assert.doesNotMatch(sentPrompt, /Image-to-image edit/)
    assert.equal(options.aspectRatio, '1:1')
    assert.equal(options.transparent, true)
    assert.equal(options.preservePrompt, true)
    assert.equal(options.imageBuffers.length, 1)
  })

  test('dispatch user biasa: tanpa opsi agent, perilaku lama (wrapper edit)', async () => {
    const { registry } = makeHarness()
    await registry.dispatch(
      message('w3', '!img ubah warna teko menjadi biru', { quotedMedia: { kind: 'image', mimeType: 'image/jpeg' }, quotedMessageId: 'img-2' }),
    )
    const [sentPrompt, options] = mockGenerateImage.mock.calls[0]
    assert.match(sentPrompt, /Image-to-image edit/)
    assert.equal(options.aspectRatio, undefined)
    assert.equal(options.transparent, undefined)
    assert.equal(options.preservePrompt, false)
  })

  test('prompt agent 800 karakter diterima handler (batas lama 500 naik)', async () => {
    const { whatsapp, registry } = makeHarness()
    const prompt = 'a detailed cat portrait, ' + 'soft window light, '.repeat(40)
    assert.ok(prompt.length > 500 && prompt.length <= FLOW_STUDIO_PROMPT_MAX_CHARS, String(prompt.length))
    await registry.dispatch(message('w4', `!img ${prompt}`), { image: {} })
    expect(mockGenerateImage).toHaveBeenCalledTimes(1)
    assert.equal(whatsapp.media.length, 1)
  })
})

describe('preservePrompt di generateImageWithAi (modul asli)', () => {
  test('hex + tanda kutip + koma utuh; tanpa preserve dibersihkan seperti lama', async () => {
    const actual = await vi.importActual<typeof import('../src/services/image-generation-service.js')>(
      '../src/services/image-generation-service.js',
    )
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chlona-image-skill-'))
    const cookiesPath = path.join(dir, 'cookies.json')
    fs.writeFileSync(cookiesPath, '{}', { mode: 0o600 })
    try {
      const captured: { prompt: string }[] = []
      const geminiImageFn = async (options: { prompt: string }) => {
        captured.push(options)
        return { buffer: PNG, mimeType: 'image/png' }
      }
      const prompt = 'A poster with the text "Halo Dunia", background #1F3A5F, shot on 85mm'
      await actual.generateImageWithAi(prompt, {
        preservePrompt: true,
        aspectRatio: '16:9',
        transparent: true,
        geminiCookiesPath: cookiesPath,
        geminiImageFn: geminiImageFn as never,
        env: {},
        userKey: 'preserve-test',
      })
      assert.equal(captured[0].prompt, prompt)

      await actual.generateImageWithAi(prompt, {
        geminiCookiesPath: cookiesPath,
        geminiImageFn: geminiImageFn as never,
        env: {},
        userKey: 'preserve-test-2',
      })
      assert.doesNotMatch(captured[1].prompt, /#1F3A5F/)
    } finally {
      actual.resetGeminiImageDailyCapForTests()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
