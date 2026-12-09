/**
 * Unit tests for the YouTube.js fallback adapter (Tier 2).
 *
 * Mock-based: the Innertube client is injected as a fake, so no network
 * and no real YouTube call happens. Covered:
 * 1. Video-id extraction from watch / youtu.be / shorts / embed / live
 *    URLs, and rejection of non-YouTube URLs.
 * 2. Format picking: progressive mp4 h264 + audio wins for video (over
 *    vp9/webm and over video-only adaptive formats); m4a wins for audio
 *    (over opus); nothing usable returns null.
 * 3. resolveYoutubeJs: happy path returns title/author/cover/duration
 *    with the picked URLs; getInfo failure (e.g. a video that needs a
 *    PoToken) returns null; no usable formats returns null; a URL without
 *    a video id never creates a client.
 * 4. downloadYoutubeJsToFile: stream bytes land in the file; the byte cap
 *    rejects oversized downloads and removes the partial file; a failing
 *    client returns null without creating a file.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'vitest'
import {
  downloadYoutubeJsToFile,
  extractYoutubeVideoId,
  pickYoutubeJsAudioFormat,
  pickYoutubeJsVideoFormat,
  resolveYoutubeJs,
  type YoutubeJsClientLike,
  type YoutubeJsFormatLike,
  type YoutubeJsInfoLike,
} from '../src/services/youtubejs-fallback.js'

const VIDEO_ID = 'dQw4w9WgXcQ'
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`

const progressive720: YoutubeJsFormatLike = {
  mime_type: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
  has_audio: true,
  has_video: true,
  quality_label: '720p',
  width: 1280,
  height: 720,
  bitrate: 2_000_000,
  url: 'https://cdn.example/video-720.mp4',
}
const progressive360: YoutubeJsFormatLike = {
  mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
  has_audio: true,
  has_video: true,
  quality_label: '360p',
  width: 640,
  height: 360,
  bitrate: 800_000,
  url: 'https://cdn.example/video-360.mp4',
}
const progressiveWebm: YoutubeJsFormatLike = {
  mime_type: 'video/webm; codecs="vp9, opus"',
  has_audio: true,
  has_video: true,
  quality_label: '1080p',
  width: 1920,
  height: 1080,
  bitrate: 3_000_000,
  url: 'https://cdn.example/video-1080.webm',
}
const videoOnly1080: YoutubeJsFormatLike = {
  mime_type: 'video/mp4; codecs="avc1.640028"',
  has_audio: false,
  has_video: true,
  quality_label: '1080p',
  width: 1920,
  height: 1080,
  bitrate: 4_000_000,
  url: 'https://cdn.example/video-only-1080.mp4',
}
const audioM4a: YoutubeJsFormatLike = {
  mime_type: 'audio/mp4; codecs="mp4a.40.2"',
  has_audio: true,
  has_video: false,
  bitrate: 128_000,
  url: 'https://cdn.example/audio.m4a',
}
const audioOpus: YoutubeJsFormatLike = {
  mime_type: 'audio/webm; codecs="opus"',
  has_audio: true,
  has_video: false,
  bitrate: 160_000,
  url: 'https://cdn.example/audio.webm',
}

function fakeInfo(overrides: Partial<YoutubeJsInfoLike> = {}): YoutubeJsInfoLike {
  return {
    basic_info: {
      id: VIDEO_ID,
      title: 'Never Gonna Give You Up',
      author: 'Rick Astley',
      duration: 213,
      thumbnail: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/small.jpg' }, { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/big.jpg' }],
    },
    streaming_data: {
      formats: [progressive360, progressive720, progressiveWebm],
      adaptive_formats: [videoOnly1080, audioM4a, audioOpus],
    },
    ...overrides,
  }
}

function fakeClient(info: YoutubeJsInfoLike | Error, calls: { created: number; infoCalls: number } = { created: 0, infoCalls: 0 }): YoutubeJsClientLike {
  return {
    getInfo: async (videoId: string) => {
      calls.infoCalls++
      assert.equal(videoId, VIDEO_ID)
      if (info instanceof Error) throw info
      return info
    },
  }
}

describe('extractYoutubeVideoId', () => {
  test('accepts watch, youtu.be, shorts, embed, and live URLs', () => {
    assert.equal(extractYoutubeVideoId(WATCH_URL), VIDEO_ID)
    assert.equal(extractYoutubeVideoId(`https://youtu.be/${VIDEO_ID}`), VIDEO_ID)
    assert.equal(extractYoutubeVideoId(`https://www.youtube.com/shorts/${VIDEO_ID}`), VIDEO_ID)
    assert.equal(extractYoutubeVideoId(`https://www.youtube.com/embed/${VIDEO_ID}`), VIDEO_ID)
    assert.equal(extractYoutubeVideoId(`https://www.youtube.com/live/${VIDEO_ID}`), VIDEO_ID)
    assert.equal(extractYoutubeVideoId(`https://music.youtube.com/watch?v=${VIDEO_ID}&list=abc`), VIDEO_ID)
  })

  test('rejects non-YouTube URLs and URLs without an 11-char id', () => {
    assert.equal(extractYoutubeVideoId('https://www.tiktok.com/@u/video/123'), null)
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/watch?v=short'), null)
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/'), null)
    assert.equal(extractYoutubeVideoId('not a url'), null)
    assert.equal(extractYoutubeVideoId(''), null)
  })
})

describe('pickYoutubeJsVideoFormat', () => {
  test('prefers progressive mp4 h264 over higher-resolution webm', () => {
    const picked = pickYoutubeJsVideoFormat([progressiveWebm, progressive360, progressive720])
    assert.equal(picked?.url, 'https://cdn.example/video-720.mp4')
  })

  test('prefers the highest mp4 h264 resolution', () => {
    const picked = pickYoutubeJsVideoFormat([progressive360, progressive720])
    assert.equal(picked?.url, 'https://cdn.example/video-720.mp4')
  })

  test('returns null when only video-only adaptive formats exist', () => {
    assert.equal(pickYoutubeJsVideoFormat([videoOnly1080]), null)
    assert.equal(pickYoutubeJsVideoFormat([]), null)
  })

  test('falls back to a decipher-only format when no plain URL exists', () => {
    const ciphered: YoutubeJsFormatLike = {
      mime_type: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
      has_audio: true,
      has_video: true,
      height: 720,
      decipher: async () => 'https://cdn.example/ciphered.mp4',
    }
    assert.equal(pickYoutubeJsVideoFormat([ciphered])?.height, 720)
  })
})

describe('pickYoutubeJsAudioFormat', () => {
  test('prefers m4a over higher-bitrate opus', () => {
    const picked = pickYoutubeJsAudioFormat([audioOpus, audioM4a])
    assert.equal(picked?.url, 'https://cdn.example/audio.m4a')
  })

  test('returns null when only video formats exist', () => {
    assert.equal(pickYoutubeJsAudioFormat([progressive720, videoOnly1080]), null)
    assert.equal(pickYoutubeJsAudioFormat([]), null)
  })
})

describe('resolveYoutubeJs', () => {
  test('returns the picked URLs with title, author, cover, and duration', async () => {
    const calls = { created: 0, infoCalls: 0 }
    const result = await resolveYoutubeJs(WATCH_URL, {
      createInnertube: async () => {
        calls.created++
        return fakeClient(fakeInfo(), calls)
      },
    })
    assert.equal(result?.platform, 'youtube')
    assert.equal(result?.id, VIDEO_ID)
    assert.equal(result?.title, 'Never Gonna Give You Up')
    assert.equal(result?.author, 'Rick Astley')
    assert.equal(result?.duration, 213)
    assert.equal(result?.playUrl, 'https://cdn.example/video-720.mp4')
    assert.equal(result?.musicUrl, 'https://cdn.example/audio.m4a')
    assert.equal(result?.coverUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/big.jpg')
    assert.equal(calls.created, 1)
    assert.equal(calls.infoCalls, 1)
  })

  test('a getInfo failure (for example a PoToken-only video) returns null', async () => {
    const result = await resolveYoutubeJs(WATCH_URL, {
      createInnertube: async () => fakeClient(new Error('Sign in to confirm you are not a bot')),
    })
    assert.equal(result, null)
  })

  test('no usable formats returns null', async () => {
    const result = await resolveYoutubeJs(WATCH_URL, {
      createInnertube: async () =>
        fakeClient(fakeInfo({ streaming_data: { formats: [videoOnly1080], adaptive_formats: [] } })),
    })
    assert.equal(result, null)
  })

  test('a client-creation failure returns null', async () => {
    const result = await resolveYoutubeJs(WATCH_URL, {
      createInnertube: async () => {
        throw new Error('network down')
      },
    })
    assert.equal(result, null)
  })

  test('a non-YouTube URL never creates a client', async () => {
    let created = 0
    const result = await resolveYoutubeJs('https://www.tiktok.com/@u/video/123', {
      createInnertube: async () => {
        created++
        return fakeClient(fakeInfo())
      },
    })
    assert.equal(result, null)
    assert.equal(created, 0)
  })

  test('a ciphered format is deciphered to its URL', async () => {
    const ciphered: YoutubeJsFormatLike = {
      mime_type: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
      has_audio: true,
      has_video: true,
      height: 720,
      decipher: async () => 'https://cdn.example/ciphered.mp4',
    }
    const result = await resolveYoutubeJs(WATCH_URL, {
      createInnertube: async () =>
        fakeClient(fakeInfo({ streaming_data: { formats: [ciphered], adaptive_formats: [] } })),
    })
    assert.equal(result?.playUrl, 'https://cdn.example/ciphered.mp4')
    assert.equal(result?.musicUrl, undefined)
  })
})

describe('downloadYoutubeJsToFile', () => {
  test('writes the stream bytes to the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ytjs-'))
    try {
      const dest = join(dir, 'out.m4a')
      const info: YoutubeJsInfoLike = {
        ...fakeInfo(),
        download: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('hello '))
              controller.enqueue(new TextEncoder().encode('audio'))
              controller.close()
            },
          }),
      }
      const bytes = await downloadYoutubeJsToFile(WATCH_URL, 'audio', dest, {
        createInnertube: async () => fakeClient(info),
      })
      assert.equal(bytes, 11)
      assert.equal(readFileSync(dest, 'utf8'), 'hello audio')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a download over the byte cap returns null and removes the partial file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ytjs-'))
    try {
      const dest = join(dir, 'out.m4a')
      const info: YoutubeJsInfoLike = {
        ...fakeInfo(),
        download: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(10))
              controller.close()
            },
          }),
      }
      const bytes = await downloadYoutubeJsToFile(WATCH_URL, 'audio', dest, {
        createInnertube: async () => fakeClient(info),
        maxBytes: 5,
      })
      assert.equal(bytes, null)
      assert.equal(existsSync(dest), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a failing client returns null and creates no file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ytjs-'))
    try {
      const dest = join(dir, 'out.m4a')
      const bytes = await downloadYoutubeJsToFile(WATCH_URL, 'audio', dest, {
        createInnertube: async () => {
          throw new Error('network down')
        },
      })
      assert.equal(bytes, null)
      assert.equal(existsSync(dest), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
