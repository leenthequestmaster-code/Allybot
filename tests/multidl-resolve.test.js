import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveYtDlp, resolveMedia } from '../dist/services/multidl.js'

const TIK_URL = 'https://www.tiktok.com/@someone/video/1234567890123456789'
const YT_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const REDDIT_URL = 'https://www.reddit.com/r/test/comments/abc123/test_post/'

const H265_1080 = { ext: 'mp4', vcodec: 'hev1.1.6.L120.90', acodec: 'mp4a.40.2', height: 1080, url: 'https://example.invalid/h265-1080.mp4' }
const H264_720 = { ext: 'mp4', vcodec: 'avc1.64001f', acodec: 'mp4a.40.2', height: 720, url: 'https://example.invalid/h264-720.mp4' }
const H264_1080_NOAUDIO = { ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, url: 'https://example.invalid/h264-1080-noaudio.mp4' }
const AUDIO_M4A = { ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, url: 'https://example.invalid/audio.m4a' }

function infoJson() {
  return {
    id: '123',
    title: 'test video',
    uploader: 'someone',
    thumbnail: 'https://example.invalid/cover.jpg',
    duration: 42,
    formats: [H265_1080, H264_720, H264_1080_NOAUDIO, AUDIO_M4A],
  }
}

// Fake yt-dlp di PATH: mencatat argv tiap panggilan, lalu mencetak JSON
// fixture. Bila FAKE_YTDLP_FAIL_WITH_PROXY=1, panggilan yang membawa
// --proxy gagal (mensimulasikan proxy SOCKS mati).
function makeFakeYtDlp() {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-fake-ytdlp-'))
  const logPath = join(dir, 'calls.log')
  const jsonPath = join(dir, 'info.json')
  writeFileSync(jsonPath, JSON.stringify(infoJson()))
  writeFileSync(join(dir, 'yt-dlp'), [
    '#!/bin/bash',
    'echo "$*" >> "$FAKE_YTDLP_LOG"',
    'if [[ "$FAKE_YTDLP_FAIL_WITH_PROXY" == "1" && "$*" == *"--proxy"* ]]; then',
    '  exit 1',
    'fi',
    'cat "$FAKE_YTDLP_JSON"',
    '',
  ].join('\n'))
  chmodSync(join(dir, 'yt-dlp'), 0o755)
  const origPath = process.env.PATH
  const origProxy = process.env.YTDLP_PROXY
  const origFailWithProxy = process.env.FAKE_YTDLP_FAIL_WITH_PROXY
  process.env.PATH = `${dir}:${origPath}`
  process.env.FAKE_YTDLP_LOG = logPath
  process.env.FAKE_YTDLP_JSON = jsonPath
  return {
    calls() {
      return existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) : []
    },
    cleanup() {
      process.env.PATH = origPath
      if (origProxy === undefined) delete process.env.YTDLP_PROXY
      else process.env.YTDLP_PROXY = origProxy
      if (origFailWithProxy === undefined) delete process.env.FAKE_YTDLP_FAIL_WITH_PROXY
      else process.env.FAKE_YTDLP_FAIL_WITH_PROXY = origFailWithProxy
      delete process.env.FAKE_YTDLP_LOG
      delete process.env.FAKE_YTDLP_JSON
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('resolveYtDlp (tiktok): tanpa YTDLP_PROXY, satu percobaan langsung tanpa --proxy, --js-runtimes node tetap dipakai', async () => {
  const fake = makeFakeYtDlp()
  try {
    delete process.env.YTDLP_PROXY
    const result = await resolveYtDlp(TIK_URL, 'tiktok')
    assert.ok(result)
    assert.equal(fake.calls().length, 1)
    assert.doesNotMatch(fake.calls()[0], /--proxy/)
    assert.match(fake.calls()[0], /--js-runtimes node/)
    assert.match(fake.calls()[0], /--dump-single-json/)
  } finally {
    fake.cleanup()
  }
})

test('resolveYtDlp (tiktok): memprioritaskan h264/avc1 di atas h265 1080p (kompatibilitas WhatsApp)', async () => {
  const fake = makeFakeYtDlp()
  try {
    delete process.env.YTDLP_PROXY
    const result = await resolveYtDlp(TIK_URL, 'tiktok')
    assert.ok(result)
    assert.equal(result.platform, 'tiktok')
    assert.equal(result.playUrl, 'https://example.invalid/h264-720.mp4')
    assert.equal(result.musicUrl, 'https://example.invalid/audio.m4a')
    assert.equal(result.title, 'test video')
    assert.equal(result.author, 'someone')
  } finally {
    fake.cleanup()
  }
})

test('resolveYtDlp (youtube): perilaku lama dipertahankan — resolusi tertinggi ber-audio tetap menang', async () => {
  const fake = makeFakeYtDlp()
  try {
    delete process.env.YTDLP_PROXY
    const result = await resolveYtDlp(YT_URL, 'youtube')
    assert.ok(result)
    assert.equal(result.platform, 'youtube')
    assert.equal(result.playUrl, 'https://example.invalid/h265-1080.mp4')
  } finally {
    fake.cleanup()
  }
})

test('resolveYtDlp: YTDLP_PROXY ter-set -> coba via proxy dulu, lalu fallback langsung bila proxy gagal', async () => {
  const fake = makeFakeYtDlp()
  try {
    process.env.YTDLP_PROXY = 'socks5://127.0.0.1:10808'
    process.env.FAKE_YTDLP_FAIL_WITH_PROXY = '1'
    const result = await resolveYtDlp(TIK_URL, 'tiktok')
    assert.ok(result)
    assert.equal(result.playUrl, 'https://example.invalid/h264-720.mp4')
    assert.equal(fake.calls().length, 2)
    assert.match(fake.calls()[0], /--proxy socks5:\/\/127\.0\.0\.1:10808/)
    assert.doesNotMatch(fake.calls()[1], /--proxy/)
  } finally {
    fake.cleanup()
  }
})

test('resolveYtDlp: YTDLP_PROXY ter-set dan proxy jalan -> satu panggilan via proxy, tanpa percobaan kedua', async () => {
  const fake = makeFakeYtDlp()
  try {
    process.env.YTDLP_PROXY = 'socks5://127.0.0.1:10808'
    delete process.env.FAKE_YTDLP_FAIL_WITH_PROXY
    const result = await resolveYtDlp(TIK_URL, 'tiktok')
    assert.ok(result)
    assert.equal(fake.calls().length, 1)
    assert.match(fake.calls()[0], /--proxy socks5:\/\/127\.0\.0\.1:10808/)
  } finally {
    fake.cleanup()
  }
})

test('resolveMedia (non-tiktok): langsung ke yt-dlp tanpa --proxy bila YTDLP_PROXY tidak di-set', async () => {
  const fake = makeFakeYtDlp()
  try {
    delete process.env.YTDLP_PROXY
    const result = await resolveMedia(REDDIT_URL)
    assert.ok(result)
    assert.equal(result.platform, 'reddit')
    assert.equal(result.playUrl, 'https://example.invalid/h265-1080.mp4')
    assert.equal(fake.calls().length, 1)
    assert.doesNotMatch(fake.calls()[0], /--proxy/)
  } finally {
    fake.cleanup()
  }
})
