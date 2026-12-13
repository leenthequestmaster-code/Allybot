import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { normalizeFlowCookies } from './flow-image-service.js'
import { DAILY_USAGE_LIMIT_MESSAGE } from './rate-limit-gate.js'
import { formatQuotaLimitMessage, type QuotaService } from './quota-service.js'

function runFfmpegVideoCli(args: string[], inputBuffer: Buffer, isOpus = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tmpInput = path.join(os.tmpdir(), `vid-in-${crypto.randomUUID()}.mp4`)
    const tmpOutput = path.join(os.tmpdir(), `vid-out-${crypto.randomUUID()}${isOpus ? '.opus' : '.mp4'}`)

    fs.writeFileSync(tmpInput, inputBuffer)

    const finalArgs = ['-y', '-i', tmpInput, ...args, tmpOutput]
    const child = spawn('ffmpeg', finalArgs, { stdio: ['ignore', 'pipe', 'pipe'] })

    const stderrChunks: Buffer[] = []
    child.stderr.on('data', (c) => stderrChunks.push(c))

    child.on('close', (code) => {
      try {
        if (code === 0 && fs.existsSync(tmpOutput)) {
          const out = fs.readFileSync(tmpOutput)
          resolve(out)
        } else {
          const err = Buffer.concat(stderrChunks).toString('utf8')
          reject(new Error(`FFMPEG_ERROR: code ${code} - ${err.slice(-200)}`))
        }
      } finally {
        fs.unlink(tmpInput, () => {})
        fs.unlink(tmpOutput, () => {})
      }
    })

    child.on('error', (err) => {
      fs.unlink(tmpInput, () => {})
      fs.unlink(tmpOutput, () => {})
      reject(err)
    })
  })
}

function isValidMp4Buffer(buf: Buffer): boolean {
  if (!buf || buf.length < 32) return false
  // Check for 'ftyp' box signature at byte offset 4
  const ftyp = buf.toString('ascii', 4, 8)
  return ftyp === 'ftyp'
}

export interface VideoGenerationOptions {
  readonly prompt: string
  readonly model?: 'veo-lite' | 'veo-fast' | 'omni-flash'
  readonly timeoutMs?: number
  readonly imageBuffer?: Buffer
  readonly durationSeconds?: number
}

export interface VideoGenerationResult {
  readonly buffer: Buffer
  readonly mimeType: string
  readonly durationSeconds: number
  readonly modelName: string
  readonly fileName: string
}

export interface VideoProvider {
  readonly name: string
  generate(options: VideoGenerationOptions): Promise<VideoGenerationResult>
}

export class MockVideoProvider implements VideoProvider {
  readonly name = 'mock'

  async generate(options: VideoGenerationOptions): Promise<VideoGenerationResult> {
    if (options.imageBuffer && options.imageBuffer.length === 0) {
      throw new Error('INVALID_IMAGE: Ukuran file gambar tidak boleh kosong.')
    }

    // Standard minimal MP4 binary header with ftyp box
    const dummyMp4 = Buffer.from(
      '00000018667479706d7034320000000069736f6d6d7034320000000866726565000000106d6461740000000000000000',
      'hex',
    )
    return {
      buffer: dummyMp4,
      mimeType: 'video/mp4',
      durationSeconds: Math.min(10, Math.max(4, Math.round(options.durationSeconds ?? 8))),
      modelName: options.imageBuffer ? 'omni-flash' : (options.model ?? 'veo-lite'),
      fileName: `video-${Date.now()}.mp4`,
    }
  }
}

export interface FlowProviderOptions {
  readonly cookiesPath?: string
  readonly projectUrl?: string
  readonly timeoutMs?: number
}

export class FlowVideoProvider implements VideoProvider {
  readonly name = 'flow'
  private readonly cookiesPath: string
  private readonly projectUrl: string
  private readonly timeoutMs: number

  constructor(options: FlowProviderOptions = {}) {
    this.cookiesPath = options.cookiesPath ?? './data/flow-cookies.json'
    this.projectUrl =
      options.projectUrl ??
      'https://flow.google.com/project/3cab9aef-ddc7-4d9b-bc81-e79de3726581'
    this.timeoutMs = options.timeoutMs ?? 180_000
  }

  async generate(options: VideoGenerationOptions): Promise<VideoGenerationResult> {
    if (!fs.existsSync(this.cookiesPath)) {
      throw new Error('AUTH_ERROR: Sesi autentikasi tidak ditemukan.')
    }

    if (options.imageBuffer && options.imageBuffer.length < 100) {
      throw new Error('INVALID_IMAGE: Format atau ukuran gambar tidak valid.')
    }

    const cookies = JSON.parse(fs.readFileSync(this.cookiesPath, 'utf8'))
    let browser: Browser | undefined
    let context: BrowserContext | undefined
    let tempImagePath: string | undefined

    try {
      browser = await chromium.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-blink-features=AutomationControlled',
          '--disable-dev-shm-usage',
        ],
      })

      context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      })
      await context.addCookies(normalizeFlowCookies(cookies))

      const page: Page = await context.newPage()
      page.setDefaultTimeout(this.timeoutMs)

      let capturedVideoUrl: string | undefined
      page.on('request', (req) => {
        const u = req.url()
        if (
          u.includes('flow-content.google/video/') ||
          u.includes('googlevideo.com/videoplayback')
        ) {
          capturedVideoUrl = u
        }
      })

      await page.goto(this.projectUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await page.locator('div.ProseMirror').first().waitFor({ state: 'visible', timeout: 25_000 })
      await page.waitForTimeout(500)

      // Check if redirected to landing/about page (auth expired)
      const currentUrl = page.url()
      if (currentUrl.includes('/about')) {
        throw new Error('AUTH_EXPIRED: Sesi login telah berakhir. Diperlukan pembaruan sesi.')
      }

      // Dismiss cookie consent banner if present
      try {
        await page.addStyleTag({ content: '.glue-cookie-notification-bar { display: none !important; pointer-events: none !important; }' }).catch(() => {})
        const agreeBtn = page.locator('.glue-cookie-notification-bar__accept')
        if (await agreeBtn.isVisible()) {
          await agreeBtn.click({ timeout: 3_000 })
        }
      } catch {
        // ignore banner errors
      }

      await page.waitForTimeout(1_000)

      // ── Step 1: Upload User Image (Mandatory for Image-to-Video) ──
      if (options.imageBuffer) {
        tempImagePath = path.join(os.tmpdir(), `flow-i2v-${crypto.randomUUID()}.png`)
        fs.writeFileSync(tempImagePath, options.imageBuffer)

        let uploadSuccess = false
        const maxRetries = 2

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
          try {
            const addMediaBtn = page
              .locator("button[aria-label*='Tambahkan bahan ke kotak perintah']")
              .first()
            await addMediaBtn.waitFor({ state: 'visible', timeout: 10_000 })
            await addMediaBtn.click()
            await page.waitForTimeout(600)

            const uploadBtn = page
              .locator(".cdk-overlay-container :is(button, [role=menuitem]):has-text('Upload')")
              .first()
            await uploadBtn.waitFor({ state: 'visible', timeout: 6_000 })

            const [fileChooser] = await Promise.all([
              page.waitForEvent('filechooser', { timeout: 10_000 }),
              uploadBtn.click(),
            ])

            await fileChooser.setFiles(tempImagePath)
            const uploadedName = path.basename(tempImagePath)
            const targetItem = page.locator(`.cdk-overlay-container .asset-item:has-text("${uploadedName}")`).first()
            await targetItem.waitFor({ state: 'visible', timeout: 12_000 }).catch(async () => {
              await addMediaBtn.click().catch(() => {})
              await targetItem.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {})
            })
            if (await targetItem.isVisible().catch(() => false)) {
              await targetItem.click()
              await page.waitForTimeout(300)
            } else {
              throw new Error('UPLOAD_FAILED: Asset hasil upload tidak muncul di daftar media Flow.')
            }
            const addToPromptBtn = page.locator(".cdk-overlay-container button:has-text('Tambahkan ke perintah')").first()
            await addToPromptBtn.waitFor({ state: 'visible', timeout: 6_000 })
            await addToPromptBtn.click()
            await page.waitForTimeout(400)
            await page.keyboard.press('Escape').catch(() => {})
            await page.waitForTimeout(200)

            uploadSuccess = true
            break
          } catch (uploadErr) {
            console.warn('[video-service] upload attempt failed:', uploadErr instanceof Error ? uploadErr.message : uploadErr)
            await page.waitForTimeout(1_000)
          }
        }

        if (!uploadSuccess) {
          throw new Error('UPLOAD_FAILED: Gagal mengunggah gambar ke antarmuka video.')
        }
      }

      // ── Step 2: Configure Mode & Settings (Legacy UI if visible) ───
      try {
        const settingsBtn = page.locator('button.settings-trigger-button')
        if (await settingsBtn.isVisible().catch(() => false)) {
          await settingsBtn.click()
          await page.waitForTimeout(500)

          const videoToggle = page.locator('button[role=radio]:has-text("Video")')
          if (await videoToggle.isVisible().catch(() => false)) {
            await videoToggle.click()
            await page.waitForTimeout(500)
          }

          if (options.model === 'omni-flash') {
            const modelSelectBtn = page.locator('button:has(.model-select-trigger-content)')
            if (await modelSelectBtn.isVisible().catch(() => false)) {
              await modelSelectBtn.click()
              await page.waitForTimeout(400)
              await page.locator('[role=menuitem]:has-text("Omni 1.1 Flash"), mat-option:has-text("Omni 1.1 Flash")').first().click()
              await page.waitForTimeout(400)
            }
          }

          await page.locator('button.settings-trigger-button').click()
          await page.waitForTimeout(500)
        }
      } catch {
        // continue if settings already aligned
      }

      // ── Step 3: Capture Baseline Video Thumbnails & Trigger Generation ──
      const baselineThumbSrcs: string[] = await page.evaluate(() =>
        Array.from((globalThis as any).document.querySelectorAll('flow-video-tile img'))
          .map((img: any) => img.getAttribute('src') ?? '')
          .filter((src: string) => src.startsWith('http')),
      )
      const baselineThumbSet = new Set<string>(baselineThumbSrcs)

      const editor = page.locator('div.ProseMirror[role="textbox"], div.ProseMirror').first()
      await editor.waitFor({ state: 'visible', timeout: 10_000 })
      await editor.click()
      const requestedDuration = Math.min(10, Math.max(4, Math.round(options.durationSeconds ?? 8)))
      const videoDirective = options.imageBuffer
        ? `Using the uploaded reference image, ${options.prompt.trim()} (generate a ${requestedDuration}-second video with Omni 1.1 Flash)`
        : `${options.prompt.trim()} (generate a ${requestedDuration}-second video)`
      await editor.fill(videoDirective)
      await page.waitForTimeout(800)

      capturedVideoUrl = undefined
      const genBtn = page.locator("button[aria-label='Mulai pembuatan'], button.generate-icon-button").first()
      await genBtn.waitFor({ state: 'visible', timeout: 5_000 })
      await genBtn.click()

      // ── Step 4: Poll for NEW Video Tile & Download ──────────────────
      const startTime = Date.now()
      const maxWaitMs = options.timeoutMs ?? this.timeoutMs

      while (Date.now() - startTime < maxWaitMs) {
        await page.waitForTimeout(2_000)
        try {
          const approveBtn = page
            .locator("[role='radio']:not(.read-only):has-text('Selalu setujui di project'), [role='radio']:not(.read-only):has-text('Setujui')")
            .last()
          if (await approveBtn.isVisible().catch(() => false)) {
            await approveBtn.click({ force: true }).catch(() => {})
          }

          if (capturedVideoUrl) break

          // Find ONLY a newly generated flow-video-tile whose thumbnail is ready and not in baseline
          const newTileIndex: number = await page.evaluate((known: string[]) => {
            const knownSet = new Set(known)
            const tiles = Array.from((globalThis as any).document.querySelectorAll('flow-video-tile'))
            for (let i = 0; i < tiles.length; i++) {
              const img = (tiles[i] as any).querySelector('img')
              const src = img?.getAttribute('src') ?? ''
              const ready = Boolean(img && img.complete && img.naturalWidth >= 100 && src.startsWith('http'))
              if (ready && !knownSet.has(src)) return i
            }
            return -1
          }, [...baselineThumbSet])

          if (newTileIndex < 0) continue

          const stopVisible = await page.locator("button[aria-label='Hentikan']").first().isVisible().catch(() => false)
          if (stopVisible) continue

          const tile = page.locator('flow-video-tile').nth(newTileIndex)
          if (await tile.isVisible().catch(() => false)) {
            await tile.click({ timeout: 3_000 }).catch(() => {})
            const dlBtn = page.locator('button[aria-label="Download media"], button[aria-label*="Download"]').first()
            await dlBtn.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {})
            if (await dlBtn.isVisible().catch(() => false)) {
              await dlBtn.click({ timeout: 3_000 }).catch(() => {})
              for (let w = 0; w < 10 && !capturedVideoUrl; w++) {
                await page.waitForTimeout(300)
              }
            }

            if (capturedVideoUrl) {
              break
            }
          }
        } catch {
          // continue polling
        }
      }

      if (!capturedVideoUrl) {
        throw new Error('TIMEOUT: Waktu proses pembuatan video habis sebelum hasil tersedia.')
      }

      const res = await page.request.get(capturedVideoUrl)
      if (!res.ok()) {
        throw new Error(`FETCH_FAILED: Gagal mengunduh file video (${res.status()}).`)
      }

      const buffer = await res.body()
      if (!isValidMp4Buffer(buffer)) {
        throw new Error('INVALID_OUTPUT: Format file video yang diterima tidak valid.')
      }

      let actualDuration = requestedDuration
      try {
        const tmpProbe = path.join(os.tmpdir(), `vid-probe-${crypto.randomUUID()}.mp4`)
        fs.writeFileSync(tmpProbe, buffer)
        try {
          const { execFileSync } = await import('node:child_process')
          const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', tmpProbe], { encoding: 'utf8', timeout: 5000 }).trim()
          const parsed = Number.parseFloat(out)
          if (Number.isFinite(parsed) && parsed > 0) actualDuration = Math.round(parsed)
        } finally {
          fs.unlink(tmpProbe, () => {})
        }
      } catch {}

      return {
        buffer,
        mimeType: 'video/mp4',
        durationSeconds: actualDuration,
        modelName: options.model ?? 'veo-lite',
        fileName: `video-${Date.now()}.mp4`,
      }
    } finally {
      if (tempImagePath && fs.existsSync(tempImagePath)) {
        fs.unlink(tempImagePath, () => {})
      }
      if (context) await context.close().catch(() => {})
      if (browser) await browser.close().catch(() => {})
    }
  }
}

export interface VideoServiceOptions {
  readonly provider?: VideoProvider
  readonly cooldownMs?: number
  readonly dailyLimit?: number
  /**
   * G1 (P1): gate limit harian AI. Bila diisi dan cap tercapai, `enqueue`
   * menolak sebelum reservasi kuota / antrean — tanpa memanggil provider.
   * Tanpa gate, perilaku lama (hanya kuota video sendiri).
   */
  readonly dailyUsageGate?: { readonly isDailyCapReached: (senderJid?: string) => boolean }
  /** Bucket ai_video free vs Donatur (enforce: free 1, donatur 5). */
  readonly quotaService?: QuotaService
  /**
   * Maks. job video outstanding (berjalan + menunggu) per user. Default 2:
   * generasi ~1 menit/job, jadi 2 job ≈ 2 menit kerja tertahan per user —
   * cukup untuk satu job berjalan + satu menunggu, tapi satu user tidak
   * bisa menahan antrean sendirian.
   */
  readonly maxQueuePerUser?: number
  /**
   * Maks. job video outstanding (berjalan + menunggu) secara global.
   * Default 10: antrean serial ~1 menit/job → 10 job ≈ 10 menit tunggu
   * terburuk; lebih dari itu hasilnya praktis tidak ditunggu user lagi,
   * sementara tiap job adalah panggilan provider yang mahal. Seorde dengan
   * pola semaphore unduhan (3 aktif + 12 menunggu), tapi lebih ketat
   * karena video-gen jauh lebih mahal daripada unduhan.
   */
  readonly maxQueueGlobal?: number
}

export class VideoService {
  readonly name = 'video'
  private readonly provider: VideoProvider
  private readonly cooldownMs: number
  private readonly dailyLimit: number
  private readonly dailyUsageGate?: { readonly isDailyCapReached: (senderJid?: string) => boolean }
  /** Bucket ai_video free vs Donatur (enforce: free 1, donatur 5). */
  readonly quotaService?: QuotaService
  readonly maxQueuePerUser: number
  readonly maxQueueGlobal: number
  private readonly userCooldowns = new Map<string, number>()
  private readonly userDailyCounts = new Map<string, { count: number; date: string }>()
  /** Jumlah reservasi kuota yang masih outstanding (job belum selesai) per user. */
  private readonly pendingReservations = new Map<string, number>()
  private queue: Array<{ senderJid: string; task: () => Promise<void> }> = []
  private isProcessing = false
  private runningSenderJid: string | null = null

  constructor(options: VideoServiceOptions = {}) {
    this.provider = options.provider ?? new MockVideoProvider()
    this.cooldownMs = options.cooldownMs ?? 60_000
    this.dailyLimit = options.dailyLimit ?? 10
    this.dailyUsageGate = options.dailyUsageGate
    this.quotaService = options.quotaService
    this.maxQueuePerUser = options.maxQueuePerUser ?? 2
    this.maxQueueGlobal = options.maxQueueGlobal ?? 10
  }

  get queueSize(): number {
    return this.queue.length + (this.isProcessing ? 1 : 0)
  }

  checkQuota(senderJid: string): { allowed: boolean; reason?: string; remaining: number } {
    const now = Date.now()
    const today = new Date().toISOString().slice(0, 10)

    const lastUse = this.userCooldowns.get(senderJid) ?? 0
    const diff = now - lastUse
    if (diff < this.cooldownMs) {
      const waitSec = Math.ceil((this.cooldownMs - diff) / 1_000)
      return {
        allowed: false,
        reason: `⏳ Sedang diproses\nTunggu ${waitSec} detik sebelum membuat video berikutnya.`,
        remaining: 0,
      }
    }

    // Enforce: bucket ai_video yang menentukan (free 1 / donatur 5 /
    // owner tanpa batas); ceiling in-memory lama dilewati supaya
    // tidak dobel-hitung. Shadow/off: ceiling lama persis seperti
    // sebelumnya, bucket hanya dicatat di enqueue.
    if (this.quotaService && this.quotaService.mode === 'enforce') {
      const check = this.quotaService.checkQuota(senderJid, 'ai_video')
      if (check.remaining <= 0) {
        return {
          allowed: false,
          reason: formatQuotaLimitMessage('ai_video', check),
          remaining: 0,
        }
      }
      return { allowed: true, remaining: check.remaining === Infinity ? 999999 : check.remaining }
    }

    const daily = this.userDailyCounts.get(senderJid)
    if (!daily || daily.date !== today) {
      return { allowed: true, remaining: this.dailyLimit }
    }

    if (daily.count >= this.dailyLimit) {
      return {
        allowed: false,
        reason: `❌ Belum berhasil\nJatah harian ${this.dailyLimit} video telah tercapai. Jatah diperbarui besok.`,
        remaining: 0,
      }
    }

    return { allowed: true, remaining: this.dailyLimit - daily.count }
  }

  /** Job outstanding (berjalan + menunggu) milik satu user. */
  private outstandingFor(senderJid: string): number {
    let n = this.runningSenderJid === senderJid ? 1 : 0
    for (const entry of this.queue) if (entry.senderJid === senderJid) n++
    return n
  }

  /** Kurangi hitungan reservasi outstanding; kembalikan true bila masih ada. */
  private releasePending(senderJid: string): boolean {
    const pending = (this.pendingReservations.get(senderJid) ?? 1) - 1
    if (pending <= 0) {
      this.pendingReservations.delete(senderJid)
      return false
    }
    this.pendingReservations.set(senderJid, pending)
    return true
  }

  /**
   * Reserve kuota di muka — dipanggil sinkron di dalam `enqueue`, sebelum
   * job masuk antrean, bukan setelah generate selesai (T4-02). Menutup race
   * check-then-commit: burst N panggilan bersamaan hanya meloloskan
   * sebanyak sisa kuota, karena reservasi pertama langsung terlihat oleh
   * `checkQuota` panggilan berikutnya. Kembalikan lewat `refundUsage`
   * bila generate gagal/dibatalkan.
   */
  private reserveUsage(senderJid: string): string {
    const now = Date.now()
    const today = new Date().toISOString().slice(0, 10)
    this.userCooldowns.set(senderJid, now)

    const daily = this.userDailyCounts.get(senderJid)
    if (!daily || daily.date !== today) {
      this.userDailyCounts.set(senderJid, { count: 1, date: today })
    } else {
      daily.count++
    }

    this.pendingReservations.set(senderJid, (this.pendingReservations.get(senderJid) ?? 0) + 1)
    return today
  }

  /** Refund reservasi: kuota harian dikembalikan, cooldown dibersihkan. */
  private refundUsage(senderJid: string, reservedDate: string): void {
    const hadMorePending = this.releasePending(senderJid)
    if (!hadMorePending) {
      // Tidak ada lagi reservasi outstanding user ini: kegagalan tidak
      // boleh membakar cooldown — user boleh retry segera.
      this.userCooldowns.delete(senderJid)
    }

    const daily = this.userDailyCounts.get(senderJid)
    if (daily && daily.date === reservedDate && daily.count > 0) {
      daily.count--
    }
    // Bila tanggal sudah berganti sejak reservasi, entri hari lama sudah
    // tidak ada — tidak ada yang perlu di-refund.
  }

  async enqueue(
    senderJid: string,
    options: VideoGenerationOptions,
  ): Promise<VideoGenerationResult> {
    // Semua cek + reservasi di bawah ini sinkron (tanpa await di antaranya):
    // dua `enqueue` bersamaan tidak bisa sama-sama lolos, karena reservasi
    // pertama langsung terlihat oleh panggilan kedua (JS single-threaded).
    // G1 (P1): tolak sebelum reservasi kuota / antrean — provider tidak
    // dipanggil sama sekali bila limit harian AI tercapai.
    if (this.dailyUsageGate?.isDailyCapReached(senderJid)) {
      throw new Error(DAILY_USAGE_LIMIT_MESSAGE)
    }

    const quota = this.checkQuota(senderJid)
    if (!quota.allowed) {
      throw new Error(quota.reason ?? '❌ Belum berhasil\nJatah pembuatan video hari ini sudah habis.')
    }

    if (this.outstandingFor(senderJid) >= this.maxQueuePerUser) {
      throw new Error(
        `❌ Belum berhasil\nAntrean video penuh untuk kamu (maks. ${this.maxQueuePerUser} video berjalan/menunggu). Tunggu video sebelumnya selesai dulu.`,
      )
    }

    if (this.queueSize >= this.maxQueueGlobal) {
      throw new Error(
        `❌ Belum berhasil\nAntrean video sedang penuh (maks. ${this.maxQueueGlobal} video). Coba lagi beberapa menit lagi.`,
      )
    }

    // Reservasi bucket ai_video sesudah semua cek antrean lolos,
    // sebelum job masuk antrean: burst bersamaan tidak bisa lolos
    // melebihi jatah. Di shadow reservasi dicatat (ceiling lama di
    // checkQuota yang menolak); di off tidak dicatat. Gagal generate
    // -> refund di task di bawah.
    const bucketReservation = this.quotaService?.reserveQuota(senderJid, 'ai_video')
    if (bucketReservation && !bucketReservation.ok) {
      throw new Error(formatQuotaLimitMessage('ai_video', bucketReservation))
    }

    const reservedDate = this.reserveUsage(senderJid)

    return new Promise<VideoGenerationResult>((resolve, reject) => {
      const task = async () => {
        try {
          const result = await this.provider.generate(options)
          // Sukses: reservasi dipertahankan; cooldown dihitung ulang dari
          // saat video selesai (perilaku lama: jeda dihitung setelah
          // pengiriman), bukan dari saat enqueue.
          this.releasePending(senderJid)
          this.userCooldowns.set(senderJid, Date.now())
          this.quotaService?.commitQuota(senderJid, 'ai_video')
          resolve(result)
        } catch (err) {
          this.refundUsage(senderJid, reservedDate)
          this.quotaService?.refundQuota(senderJid, 'ai_video')
          reject(err)
        }
      }

      this.queue.push({ senderJid, task })
      this.processQueue().catch(() => {})
    })
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return
    this.isProcessing = true

    while (this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry) {
        this.runningSenderJid = entry.senderJid
        try {
          await entry.task()
        } catch {
          // errors handled in individual promise reject
        } finally {
          this.runningSenderJid = null
        }
      }
    }

    this.isProcessing = false
  }

  // ── Native Video Editing via FFmpeg ──────────────────────────────────
  async compressVideo(inputBuffer: Buffer): Promise<Buffer> {
    return runFfmpegVideoCli([
      '-vf', "scale=trunc(iw*0.7/2)*2:trunc(ih*0.7/2)*2",
      '-c:v', 'libx264',
      '-crf', '28',
      '-preset', 'faster',
      '-c:a', 'aac',
      '-b:a', '64k',
      '-movflags', '+faststart',
    ], inputBuffer)
  }

  async trimVideo(inputBuffer: Buffer, start: string, end?: string): Promise<Buffer> {
    const args: string[] = ['-ss', start]
    if (end) {
      args.push('-to', end)
    }
    args.push('-c:v', 'libx264', '-preset', 'faster', '-c:a', 'aac', '-movflags', '+faststart')
    return runFfmpegVideoCli(args, inputBuffer)
  }

  async speedVideo(inputBuffer: Buffer, speed: number): Promise<Buffer> {
    const clamped = Math.max(0.25, Math.min(4.0, speed))
    const setpts = (1 / clamped).toFixed(4)
    return runFfmpegVideoCli([
      '-filter_complex', `[0:v]setpts=${setpts}*PTS[v];[0:a]atempo=${clamped}[a]`,
      '-map', '[v]',
      '-map', '[a]',
      '-c:v', 'libx264',
      '-preset', 'faster',
      '-movflags', '+faststart',
    ], inputBuffer)
  }

  async muteVideo(inputBuffer: Buffer): Promise<Buffer> {
    return runFfmpegVideoCli([
      '-c:v', 'copy',
      '-an',
      '-movflags', '+faststart',
    ], inputBuffer)
  }

  async extractVoiceNote(inputBuffer: Buffer): Promise<Buffer> {
    return runFfmpegVideoCli([
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '48k',
      '-ar', '48000',
      '-ac', '1',
    ], inputBuffer, true)
  }
}
