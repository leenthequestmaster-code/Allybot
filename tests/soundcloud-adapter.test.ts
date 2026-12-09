/**
 * Unit tests for the SoundCloud downloader adapter (fix !sc).
 *
 * Mock-based: `@zibot/scdl` is mocked, so no live SoundCloud request is
 * ever made. Covered:
 * 1. resolve downloads real audio via downloadTrack and returns it in
 *    media[0].buffer (deliver.ts prefers buffer over fetching item.url),
 *    with size set and the dead _scStream flag gone.
 * 2. downloadTrack failure → honest error from resolve.
 * 3. Tiny stream (< 1000 bytes, i.e. an error page, not audio) → error.
 * 4. Oversize stream past maxSizeMB → error before buffering it all.
 * 5. Invalid URL → error without touching SoundCloud.
 * 6. getTrackDetails failure → error (previous behaviour kept).
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'

const SC_URL = 'https://soundcloud.com/some-artist/some-track'

const scMock = vi.hoisted(() => {
  const state = {
    details: {
      title: 'Test Track',
      user: { username: 'test-artist' },
      artwork_url: 'https://i.example/art.jpg',
    } as Record<string, unknown>,
    detailsError: null as Error | null,
    downloadError: null as Error | null,
    chunks: [Buffer.alloc(1500, 0x61), Buffer.alloc(1500, 0x62)] as Buffer[],
    downloadCalls: [] as string[],
    searchResults: [] as Array<Record<string, unknown>>,
  }
  class MockSoundCloud {
    async init(): Promise<void> {}
    async getTrackDetails(_url: string): Promise<unknown> {
      if (state.detailsError) throw state.detailsError
      return state.details
    }
    async downloadTrack(url: string): Promise<unknown> {
      state.downloadCalls.push(url)
      if (state.downloadError) throw state.downloadError
      const chunks = [...state.chunks]
      return {
        destroy() {},
        [Symbol.asyncIterator]() {
          let i = 0
          return {
            async next() {
              if (i >= chunks.length) return { done: true as const, value: undefined }
              return { done: false as const, value: chunks[i++]! }
            },
          }
        },
      }
    }
    async search(): Promise<unknown[]> {
      return state.searchResults
    }
  }
  return { state, MockSoundCloud }
})

vi.mock('@zibot/scdl', () => ({ default: scMock.MockSoundCloud }))

async function loadAdapter() {
  vi.resetModules()
  const mod = await import('../src/services/downloader/adapters/soundcloud.js')
  return mod.soundcloudAdapter
}

beforeEach(() => {
  vi.resetModules()
  scMock.state.detailsError = null
  scMock.state.downloadError = null
  scMock.state.downloadCalls = []
  scMock.state.chunks = [Buffer.alloc(1500, 0x61), Buffer.alloc(1500, 0x62)]
  scMock.state.searchResults = []
})

describe('soundcloudAdapter.resolve', () => {
  test('returns downloadTrack bytes in media[0].buffer, not the page URL as audio', async () => {
    const adapter = await loadAdapter()
    const result = await adapter.resolve(SC_URL)

    expect(result.type).toBe('audio')
    expect(result.title).toBe('Test Track')
    expect(result.author).toBe('test-artist')
    expect(scMock.state.downloadCalls).toEqual([SC_URL])
    const item = result.media[0]!
    expect(item.mime).toBe('audio/mpeg')
    expect(item.ext).toBe('mp3')
    expect(item.url).toBe(SC_URL)
    expect(item.size).toBe(3000)
    expect(item.buffer).toBeDefined()
    expect(Buffer.from(item.buffer!).equals(
      Buffer.concat([Buffer.alloc(1500, 0x61), Buffer.alloc(1500, 0x62)]),
    )).toBe(true)
    expect(result.meta).toEqual({ platform: 'soundcloud' })
    expect('_scStream' in result.meta).toBe(false)
  })

  test('downloadTrack failure rejects with an honest error', async () => {
    scMock.state.downloadError = new Error('scdl stream failed')
    const adapter = await loadAdapter()
    await expect(adapter.resolve(SC_URL)).rejects.toThrow('scdl stream failed')
  })

  test('tiny stream is rejected instead of being sent as audio', async () => {
    scMock.state.chunks = [Buffer.alloc(10, 0x61)]
    const adapter = await loadAdapter()
    await expect(adapter.resolve(SC_URL)).rejects.toThrow('Gagal mengunduh track SoundCloud.')
  })

  test('stream past maxSizeMB is rejected', async () => {
    const adapter = await loadAdapter()
    await expect(adapter.resolve(SC_URL, { maxSizeMB: 0.001 })).rejects.toThrow('melebihi batas')
    expect(scMock.state.downloadCalls).toEqual([SC_URL])
  })

  test('invalid URL rejects without calling SoundCloud', async () => {
    const adapter = await loadAdapter()
    await expect(adapter.resolve('https://example.com/not-soundcloud')).rejects.toThrow('URL SoundCloud tidak valid.')
    expect(scMock.state.downloadCalls).toEqual([])
  })

  test('getTrackDetails failure rejects', async () => {
    scMock.state.detailsError = new Error('track tidak ditemukan')
    const adapter = await loadAdapter()
    await expect(adapter.resolve(SC_URL)).rejects.toThrow('track tidak ditemukan')
    expect(scMock.state.downloadCalls).toEqual([])
  })
})
