import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pino from 'pino'
import Database from 'better-sqlite3'
import {
  QuotaService,
  QUOTA_LIMITS,
  formatQuotaLimitMessage,
  resolveQuotaMode,
} from '../dist/services/quota-service.js'
import { AllysseaAgentService } from '../dist/services/allyssea-agent-service.js'
import { DailyUsageLimitError } from '../dist/services/rate-limit-gate.js'
import { VideoService, MockVideoProvider } from '../dist/services/video-service.js'
import { resolveGeminiImageDailyCap } from '../dist/services/image-generation-service.js'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { utilityPlugin, resolveDonateQrisImagePath } from '../dist/framework/plugins/utility.js'
import { createToolsSearchPlugin } from '../dist/framework/plugins/tools-search.js'

const logger = pino({ level: 'silent' })
const OWNER = '6281000000001@s.whatsapp.net'
const DONATOR = '6281000000002@s.whatsapp.net'
const FREE = '6281000000003@s.whatsapp.net'

function makeQuota(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'allybot-usage-limits-'))
  const dbPath = join(root, 'quota.sqlite')
  const quota = new QuotaService(dbPath, logger, { botOwnerJid: OWNER, ...options })
  quota.initialize()
  quota.setDonator(DONATOR, true, 'Test Donator')
  return {
    quota,
    dbPath,
    cleanup() {
      try { quota.shutdown() } catch {}
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function exhaust(quota, jid, key, count) {
  for (let i = 0; i < count; i++) {
    const res = quota.reserveQuota(jid, key)
    assert.equal(res.ok, true, `${key} reservasi ${i + 1} harus lolos`)
    quota.commitQuota(jid, key)
  }
}

test('matriks limit terkunci Vallen 12 Des 2026', () => {
  assert.deepEqual(QUOTA_LIMITS, {
    pin: { free: 50, donator: Infinity },
    pixiv: { free: 50, donator: Infinity },
    music: { free: 5, donator: Infinity },
    ai_image: { free: 5, donator: 20 },
    ai_video: { free: 1, donator: 5 },
    hd: { free: 10, donator: Infinity },
    downloader: { free: 10, donator: Infinity },
    tts_vn: { free: 10, donator: Infinity },
  })
  assert.equal(resolveQuotaMode(undefined), 'shadow')
  assert.equal(resolveQuotaMode('enforce'), 'enforce')
  assert.equal(resolveQuotaMode('off'), 'off')
  assert.equal(resolveQuotaMode('ngawur'), 'shadow')
})

test('enforce: batas tiap bucket free, donatur unlimited + gambar 20/video 5, owner unlimited', () => {
  const { quota, cleanup } = makeQuota({ mode: 'enforce' })
  try {
    for (const [key, limit] of Object.entries(QUOTA_LIMITS)) {
      const freeUser = `62820000000${limit}@s.whatsapp.net`
      exhaust(quota, freeUser, key, limit.free)
      const rejected = quota.reserveQuota(freeUser, key)
      assert.equal(rejected.ok, false, `${key} free ke-${limit.free + 1} harus ditolak`)
      assert.equal(rejected.planLimit, limit.free)
      assert.match(formatQuotaLimitMessage(key, rejected), /Jatah .* sudah habis/)
      assert.match(formatQuotaLimitMessage(key, rejected), /00:00 WIB/)
    }

    for (const key of ['pin', 'pixiv', 'music', 'hd', 'downloader', 'tts_vn']) {
      exhaust(quota, DONATOR, key, 60)
      assert.equal(quota.reserveQuota(DONATOR, key).ok, true, `donatur ${key} unlimited`)
      quota.refundQuota(DONATOR, key)
    }
    exhaust(quota, DONATOR, 'ai_image', 20)
    assert.equal(quota.reserveQuota(DONATOR, 'ai_image').ok, false)
    exhaust(quota, DONATOR, 'ai_video', 5)
    assert.equal(quota.reserveQuota(DONATOR, 'ai_video').ok, false)
    // Pesan donatur tidak di-upsell donasi lagi.
    assert.doesNotMatch(formatQuotaLimitMessage('ai_image', quota.reserveQuota(DONATOR, 'ai_image')), /donasi/)

    for (const key of Object.keys(QUOTA_LIMITS)) {
      exhaust(quota, OWNER, key, 30)
      assert.equal(quota.checkQuota(OWNER, key).used, 0, 'owner tidak dicatat')
    }
  } finally {
    cleanup()
  }
})

test('shadow default: catat + would-reject, ceiling lama yang menolak; off: bucket baru mati', () => {
  const shadow = makeQuota()
  try {
    assert.equal(shadow.quota.mode, 'shadow')
    // Music: matriks baru 5, ceiling lama 10.
    exhaust(shadow.quota, FREE, 'music', 5)
    const sixth = shadow.quota.reserveQuota(FREE, 'music')
    assert.equal(sixth.ok, true, 'shadow tidak menolak di atas matriks baru')
    assert.equal(sixth.shadowWouldReject, true)
    assert.equal(sixth.planLimit, 5)
    assert.equal(sixth.limit, 10)
    shadow.quota.commitQuota(FREE, 'music')
    exhaust(shadow.quota, FREE, 'music', 4)
    assert.equal(shadow.quota.reserveQuota(FREE, 'music').ok, false, 'ceiling lama music 10 menolak')
    // Pin dulu tanpa cap: 60 tercatat, tidak ditolak.
    exhaust(shadow.quota, FREE, 'pin', 60)
    assert.equal(shadow.quota.checkQuota(FREE, 'pin').used, 60)
    // Downloader ceiling lama = matriks baru = 10.
    exhaust(shadow.quota, FREE, 'downloader', 10)
    assert.equal(shadow.quota.reserveQuota(FREE, 'downloader').ok, false)
  } finally {
    shadow.cleanup()
  }

  const off = makeQuota({ mode: 'off' })
  try {
    exhaust(off.quota, FREE, 'pin', 80)
    assert.equal(off.quota.checkQuota(FREE, 'pin').used, 0, 'off tidak mencatat bucket baru')
    exhaust(off.quota, FREE, 'ai_image', 20)
    assert.equal(off.quota.checkQuota(FREE, 'ai_image').used, 0)
    // Bucket lama berperilaku seperti sebelum fitur ini.
    exhaust(off.quota, FREE, 'downloader', 10)
    assert.equal(off.quota.reserveQuota(FREE, 'downloader').ok, false)
    exhaust(off.quota, FREE, 'music', 10)
    assert.equal(off.quota.reserveQuota(FREE, 'music').ok, false)
  } finally {
    off.cleanup()
  }
})

test('reset tengah malam WIB (lazy, kunci tanggal)', () => {
  let now = new Date('2026-12-12T16:59:00Z') // 23:59 WIB
  const { quota, cleanup } = makeQuota({ mode: 'enforce', now: () => now })
  try {
    exhaust(quota, FREE, 'ai_video', 1)
    assert.equal(quota.reserveQuota(FREE, 'ai_video').ok, false)
    now = new Date('2026-12-12T17:01:00Z') // 00:01 WIB hari berikutnya
    assert.equal(quota.checkQuota(FREE, 'ai_video').used, 0)
    assert.equal(quota.reserveQuota(FREE, 'ai_video').ok, true)
  } finally {
    cleanup()
  }
})

test('konkurensi reserve atomik + refund saat error upstream + batch parsial per gambar', async () => {
  const { quota, cleanup } = makeQuota({ mode: 'enforce' })
  try {
    const results = await Promise.all(
      Array.from({ length: 20 }, async () => quota.reserveQuota(FREE, 'ai_image')),
    )
    assert.equal(results.filter((r) => r.ok).length, 5, 'hanya 5 reservasi bersamaan yang lolos')
    // Semua gagal upstream -> refund -> jatah kembali utuh.
    for (let i = 0; i < 5; i++) quota.refundQuota(FREE, 'ai_image')
    assert.equal(quota.checkQuota(FREE, 'ai_image').remaining, 5)

    // Batch pin: sisa 1, minta 10 -> granted 1 (per gambar terkirim).
    exhaust(quota, FREE, 'pin', 49)
    const batch = quota.reserveQuota(FREE, 'pin', 10)
    assert.equal(batch.ok, true)
    assert.equal(batch.amount, 1)
    quota.commitQuota(FREE, 'pin', 1)
    assert.equal(quota.checkQuota(FREE, 'pin').used, 50)
    assert.equal(quota.reserveQuota(FREE, 'pin', 1).ok, false)
  } finally {
    cleanup()
  }
})

test('kanonisasi LID<->PN via identity_map: donatur + bucket + owner tambahan satu identitas', () => {
  const { quota, dbPath, cleanup } = makeQuota({
    mode: 'enforce',
    additionalOwnerJids: ['6281000000099'],
  })
  try {
    const lid = '123456789012345@lid'
    const db = new Database(dbPath)
    db.prepare('INSERT INTO identity_map (lid_jid, phone_jid, updated_at) VALUES (?, ?, ?)')
      .run(lid, DONATOR, Date.now())
    db.prepare('INSERT INTO identity_map (lid_jid, phone_jid, updated_at) VALUES (?, ?, ?)')
      .run('987654321098765@lid', '6281000000099@s.whatsapp.net', Date.now())
    db.close()

    assert.equal(quota.isDonator(lid), true, 'donatur tercatat PN, dikenali dari LID')
    assert.equal(quota.getTier(lid), 'donator')
    assert.equal(quota.isOwner('987654321098765@lid'), true, 'owner tambahan dikenali dari LID')

    // Reservasi dari LID dan PN orang yang sama berbagi satu bucket.
    exhaust(quota, lid, 'ai_image', 20)
    assert.equal(quota.reserveQuota(DONATOR, 'ai_image').ok, false)
    assert.equal(quota.checkQuota(DONATOR, 'ai_image').used, 20)

    // setDonator off menghapus semua alias.
    quota.setDonator(lid, false)
    assert.equal(quota.isDonator(DONATOR), false)
  } finally {
    cleanup()
  }
})

test('pool token dua jalur: donatur tidak makan pool global, free berhenti di global, donatur di jatah pribadi', () => {
  const { quota, cleanup } = makeQuota({
    mode: 'enforce',
    freeTokenPoolLimitTokens: 1_000,
    donatorTokenLimitTokens: 500,
  })
  try {
    const agent = new AllysseaAgentService({
      apiKey: 'test',
      dailyUsageLimitTokens: 1_000,
      quotaService: quota,
      logger,
    })
    // Default matriks token sesuai keputusan.
    const defaults = makeQuota({ mode: 'enforce' })
    try {
      assert.equal(defaults.quota.resolveTokenPool(FREE).limitTokens, 20_000_000)
      assert.equal(defaults.quota.resolveTokenPool(DONATOR).limitTokens, 10_000_000)
      assert.equal(defaults.quota.resolveTokenPool(OWNER).poolKey, null)
    } finally {
      defaults.cleanup()
    }

    // Donatur membakar 600 token: pool free tetap 0, donatur capped
    // di jatah pribadinya (500), free masih bisa jalan.
    agent.recordExternalUsage(400, 200, undefined, DONATOR)
    assert.equal(quota.getTokenPoolUsage(quota.resolveTokenPool(FREE)).totalTokens, 0)
    assert.throws(() => agent.assertDailyUsageAvailable(undefined, DONATOR), DailyUsageLimitError)
    agent.assertDailyUsageAvailable(undefined, FREE)

    // Pool global free habis: free ditolak, donatur lain tetap jalan
    // (tidak terikat pool global), owner selalu jalan.
    agent.recordExternalUsage(700, 300, undefined, FREE)
    assert.throws(() => agent.assertDailyUsageAvailable(undefined, FREE), DailyUsageLimitError)
    const donator2 = '6281000000007@s.whatsapp.net'
    quota.setDonator(donator2, true)
    agent.assertDailyUsageAvailable(undefined, donator2)
    agent.assertDailyUsageAvailable(undefined, OWNER)
    assert.equal(agent.isDailyUsageLimitReached(undefined, FREE), true)
    assert.equal(agent.isDailyUsageLimitReached(undefined, donator2), false)
  } finally {
    cleanup()
  }
})

test('shadow token: ceiling global lama tetap menolak semua, pool baru hanya dicatat', () => {
  const { quota, cleanup } = makeQuota({
    mode: 'shadow',
    freeTokenPoolLimitTokens: 1_000,
    donatorTokenLimitTokens: 500,
  })
  try {
    const agent = new AllysseaAgentService({
      apiKey: 'test',
      dailyUsageLimitTokens: 1_000,
      quotaService: quota,
      logger,
    })
    agent.recordExternalUsage(600, 0, undefined, DONATOR)
    // Pool donatur sudah lewat jatah pribadi, tapi shadow belum menolak.
    agent.assertDailyUsageAvailable(undefined, DONATOR)
    assert.equal(quota.getTokenPoolUsage(quota.resolveTokenPool(DONATOR)).totalTokens, 600)
    // Total global lama mencapai ceiling -> semua ditolak (perilaku lama).
    agent.recordExternalUsage(400, 0, undefined, FREE)
    assert.throws(() => agent.assertDailyUsageAvailable(undefined, DONATOR), DailyUsageLimitError)
    assert.throws(() => agent.assertDailyUsageAvailable(undefined, FREE), DailyUsageLimitError)
  } finally {
    cleanup()
  }
})

test('video bucket: enforce free 1/donatur 5, gagal generate refund, shadow ceiling lama', async () => {
  const { quota, cleanup } = makeQuota({ mode: 'enforce' })
  try {
    const video = new VideoService({
      provider: new MockVideoProvider(),
      cooldownMs: 0,
      dailyLimit: 10,
      quotaService: quota,
    })
    await video.enqueue(FREE, { prompt: 'kucing berlari di pantai' })
    assert.equal(quota.checkQuota(FREE, 'ai_video').used, 1)
    assert.equal(video.checkQuota(FREE).allowed, false)
    await assert.rejects(video.enqueue(FREE, { prompt: 'video kedua hari ini' }), /Jatah video AI/)
    for (let i = 0; i < 5; i++) {
      await video.enqueue(DONATOR, { prompt: `video donatur ${i}` })
    }
    await assert.rejects(video.enqueue(DONATOR, { prompt: 'video donatur keenam' }), /Jatah video AI/)

    // Provider gagal -> reservasi bucket di-refund.
    const failing = new VideoService({
      provider: { async generate() { throw new Error('provider down') } },
      cooldownMs: 0,
      quotaService: quota,
    })
    const free2 = '6281000000008@s.whatsapp.net'
    await assert.rejects(failing.enqueue(free2, { prompt: 'pasti gagal' }), /provider down/)
    assert.equal(quota.checkQuota(free2, 'ai_video').used, 0)
    assert.equal(quota.checkQuota(free2, 'ai_video').remaining, 1)
  } finally {
    cleanup()
  }
})

test('cap gambar existing: per-user dilewati di enforce, tetap di shadow/off', () => {
  assert.equal(resolveGeminiImageDailyCap({ QUOTA_MODE: 'enforce' }), 0)
  assert.equal(resolveGeminiImageDailyCap({ QUOTA_MODE: 'shadow' }), 10)
  assert.equal(resolveGeminiImageDailyCap({}), 10)
  assert.equal(resolveGeminiImageDailyCap({ QUOTA_MODE: 'off', GEMINI_IMAGE_DAILY_CAP_PER_USER: '3' }), 3)
})

function donasiHarness(quota) {
  const sent = []
  const media = []
  const whatsapp = {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text, options) { sent.push({ remoteJid, text, options }) },
    async sendMedia(remoteJid, payload) { media.push({ remoteJid, payload }) },
  }
  const services = new ServiceRegistry(logger)
  services.register(quota)
  const events = new EventBus(logger)
  const config = { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: OWNER }
  const registry = new CommandRegistry(config, logger, whatsapp, services, events, () => true)
  utilityPlugin.load({ logger, config, events, commands: registry, services })
  return { sent, media, registry }
}

test('!donasi tanpa gambar QRIS: nomor DANA/GoPay + !report + tombol, QRIS tidak diiklankan', async () => {
  const { quota, cleanup } = makeQuota({ mode: 'shadow' })
  const prevEnv = process.env.DONATE_QRIS_IMAGE_PATH
  process.env.DONATE_QRIS_IMAGE_PATH = join(tmpdir(), 'qris-belum-ada-xyz.png')
  try {
    const { sent, media, registry } = donasiHarness(quota)
    await registry.dispatch({
      id: 'd1', remoteJid: FREE, senderJid: FREE, text: '!donate',
      timestamp: Date.now(), fromMe: false,
    })
    // Tanpa socket interaktif, thumbnail donasi terkirim sebagai gambar
    // bercaption fallback; QRIS tetap tidak terkirim/tidak diiklankan.
    assert.equal(media.length, 1, 'hanya thumbnail donasi terkirim, tanpa QRIS')
    assert.equal(media[0].payload.kind, 'image')
    assert.equal(media[0].payload.mimeType, 'image/jpeg')
    const text = media[0].payload.caption ?? sent.at(-1)?.text ?? ''
    assert.match(text, /Donasi Allyssea/)
    assert.match(text, /Gambar AI 20x\/hari dan video AI 5x\/hari/)
    assert.match(text, /tanpa batas harian/)
    assert.match(text, /DANA \/ GoPay: \*083197859955\*/)
    assert.match(text, /!report bukti donasi/)
    assert.match(text, /Metode pembayaran lain/)
    assert.match(text, /Salin Nomor DANA\/GoPay: 083197859955/, 'tombol salin nomor (fallback teks)')
    assert.match(text, /Kirim Bukti Pembayaran/, 'tombol kirim bukti !report')
    assert.match(text, /Chat Owner/, 'tombol hubungi owner')
    assert.match(text, /Hall of Fame Donatur/, 'tombol listdonatur')
    assert.doesNotMatch(text, /QRIS/, 'QRIS belum terpasang tidak diiklankan')
  } finally {
    if (prevEnv === undefined) delete process.env.DONATE_QRIS_IMAGE_PATH
    else process.env.DONATE_QRIS_IMAGE_PATH = prevEnv
    cleanup()
  }
})

test('!donasi dengan gambar QRIS terpasang: gambar terkirim', async () => {
  const { quota, cleanup } = makeQuota({ mode: 'shadow' })
  const root = mkdtempSync(join(tmpdir(), 'allybot-qris-'))
  const qrisPath = join(root, 'donate-qris.png')
  writeFileSync(qrisPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]))
  const prevEnv = process.env.DONATE_QRIS_IMAGE_PATH
  process.env.DONATE_QRIS_IMAGE_PATH = qrisPath
  try {
    assert.equal(resolveDonateQrisImagePath(process.env), qrisPath)
    assert.match(resolveDonateQrisImagePath({}), /data[/\\]donate-qris\.png$/)
    const { sent, media, registry } = donasiHarness(quota)
    await registry.dispatch({
      id: 'd2', remoteJid: FREE, senderJid: FREE, text: '!donasi',
      timestamp: Date.now(), fromMe: false,
    })
    assert.match(media[0]?.payload.caption ?? '', /DANA \/ GoPay: \*083197859955\*/)
    assert.match(media[0]?.payload.caption ?? '', /scan QRIS/)
    assert.equal(media.length, 2, 'thumbnail donasi + gambar QRIS')
    assert.equal(media[0].payload.kind, 'image')
    assert.equal(media[0].payload.mimeType, 'image/jpeg')
    assert.equal(media[1].payload.kind, 'image')
    assert.equal(media[1].payload.mimeType, 'image/png')
    assert.match(media[1].payload.caption, /QRIS Donasi Allyssea/)
  } finally {
    if (prevEnv === undefined) delete process.env.DONATE_QRIS_IMAGE_PATH
    else process.env.DONATE_QRIS_IMAGE_PATH = prevEnv
    rmSync(root, { recursive: true, force: true })
    cleanup()
  }
})

test('!pin per gambar: sisa jatah membatasi batch, commit hanya yang terkirim', async () => {
  const { quota, cleanup } = makeQuota({ mode: 'enforce' })
  try {
    exhaust(quota, FREE, 'pin', 49)
    const sent = []
    const whatsapp = {
      isConnected: true,
      userJid: 'bot@s.whatsapp.net',
      onMessage() { return () => {} },
      onGroupParticipantUpdate() { return () => {} },
      onConnectionState() { return () => {} },
      async sendText(remoteJid, text) { sent.push({ type: 'text', remoteJid, text }) },
      async sendMedia(remoteJid, payload) { sent.push({ type: 'media', remoteJid, payload }) },
      async sendMediaAlbum(remoteJid, items) { sent.push({ type: 'album', remoteJid, items }) },
      async sendReaction() {},
    }
    const services = new ServiceRegistry(logger)
    services.register(quota)
    const events = new EventBus(logger)
    const config = { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: OWNER }
    const commands = new CommandRegistry(config, logger, whatsapp, services, events, () => true)
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    createToolsSearchPlugin({
      searchPinterestPage: async () => ({
        items: Array.from({ length: 10 }, (_, i) => ({
          id: `p${i}`,
          title: `Pin ${i}`,
          author: 'a',
          imageUrl: `https://i.pinimg.com/originals/${i}.jpg`,
          mediaType: 'image',
        })),
        nextBookmark: null,
      }),
      fetchPinBuffer: async () => jpeg,
    }).load({ logger, config, events, commands, services })

    const groupJid = '120363000000000001@g.us'
    await commands.dispatch({
      id: 'pin1', remoteJid: groupJid, senderJid: FREE, text: '!pin kucing 10',
      timestamp: Date.now(), fromMe: false,
    })
    const mediaSent = sent.filter((s) => s.type === 'media' || s.type === 'album')
    assert.equal(mediaSent.length, 1, 'hanya 1 gambar terkirim sesuai sisa jatah')
    assert.equal(quota.checkQuota(FREE, 'pin').used, 50)

    await new Promise((r) => setTimeout(r, 3_100)) // lewati cooldown command 3 dtk
    await commands.dispatch({
      id: 'pin2', remoteJid: groupJid, senderJid: FREE, text: '!pin kucing 5',
      timestamp: Date.now(), fromMe: false,
    })
    assert.match(sent.at(-1)?.text ?? '', /Jatah gambar Pinterest kamu hari ini sudah habis \(50x\/hari\)/)
  } finally {
    cleanup()
  }
})
