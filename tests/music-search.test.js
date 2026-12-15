import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseIntent,
  queryVariants,
  canonicalCacheKey,
  normalizeText,
  detectVersions,
  scoreCandidate,
  rankCandidates,
  pickCanonical,
  selectLadder,
  dedupeCandidates,
  parseDurationMs,
  confidenceOf,
} from '../dist/services/music-search.js'
import { normalizeQuery } from '../dist/services/music-cache.js'

// Fixtures mirror real failed queries from the production journal
// (audit 2026-12-15): love story taylor swift, badai pasti berlalu,
// china timur mulai bersuara, "cinta terbaik" by Yovie & Nuno, youtu.be link.

test('parseIntent: quoted title + by artist', () => {
  const intent = parseIntent('"cinta terbaik" by Yovie & Nuno')
  assert.equal(intent.kind, 'text')
  assert.equal(intent.titleHint, 'cinta terbaik')
  assert.equal(intent.artistHint, 'Yovie & Nuno')
  const variants = queryVariants(intent)
  assert.ok(variants[0].includes('Yovie & Nuno'))
  assert.ok(variants.some((v) => v === 'cinta terbaik'))
})

test('parseIntent: direct YouTube / SoundCloud / Spotify track URLs', () => {
  const yt = parseIntent('https://youtu.be/dQw4w9WgXcQ')
  assert.equal(yt.kind, 'youtube')
  assert.equal(yt.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')

  const ytMusic = parseIntent('https://music.youtube.com/watch?v=abc123XYZ_-')
  assert.equal(ytMusic.kind, 'youtube')

  const sc = parseIntent('https://soundcloud.com/artist-name/track-name')
  assert.equal(sc.kind, 'soundcloud')
  assert.equal(sc.url, 'https://soundcloud.com/artist-name/track-name')

  const sp = parseIntent('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')
  assert.equal(sp.kind, 'spotify-track')
  assert.equal(sp.spotifyTrackId, '4uLU6hMCjMI75M1A2tKUQC')
})

test('parseIntent: requested versions are kept, not stripped', () => {
  assert.deepEqual(parseIntent('dj funkot indonesia').requestedVersions, ['dj'])
  assert.ok(parseIntent('love story slowed reverb').requestedVersions.includes('slowed'))
  assert.ok(parseIntent('badai pasti berlalu live').requestedVersions.includes('live'))
  assert.deepEqual(parseIntent('love story taylor swift').requestedVersions, [])
  assert.deepEqual(detectVersions('Nightcore - Sped Up'), ['sped-up', 'nightcore'])
})

test('parseIntent: hyphen split and lagu ... dari ...', () => {
  const hyphen = parseIntent('Chrisye - Badai Pasti Berlalu')
  assert.equal(hyphen.artistHint, 'Chrisye')
  assert.equal(hyphen.titleHint, 'Badai Pasti Berlalu')
  assert.ok(queryVariants(hyphen).includes('Badai Pasti Berlalu'))

  const dari = parseIntent('lagu cinta terbaik dari Yovie & Nuno')
  assert.equal(dari.titleHint, 'cinta terbaik')
  assert.equal(dari.artistHint, 'Yovie & Nuno')
})

test('normalizeText: NFKC + diacritic fold, non-Latin survives', () => {
  assert.equal(normalizeText('Beyoncé — Halo'), 'beyonce halo')
  assert.equal(normalizeText('Ｌｏｖｅ　Ｓｔｏｒｙ'), 'love story')
  assert.equal(normalizeText('夜に駆ける'), '夜に駆ける')
  assert.equal(normalizeText('봄날'), '봄날')
  assert.ok(normalizeQuery('夜に駆ける YOASOBI').includes('夜に駆ける'))
})

test('scoring: official version beats cover/live/sped-up for plain query', () => {
  const intent = parseIntent('love story taylor swift')
  const canonical = {
    source: 'itunes',
    id: '1',
    title: 'Love Story',
    artist: 'Taylor Swift',
    durationMs: 235_000,
  }
  const ranked = rankCandidates(
    intent,
    [
      { source: 'youtube', id: 'cover', title: 'Love Story (Cover)', artist: 'Some Singer', durationMs: 240_000 },
      { source: 'youtube', id: 'sped', title: 'Love Story sped up', artist: 'nightcore lab', durationMs: 180_000 },
      { source: 'deezer', id: 'orig', title: 'Love Story', artist: 'Taylor Swift', durationMs: 235_000 },
      { source: 'youtube', id: 'live', title: 'Love Story (Live)', artist: 'Taylor Swift', durationMs: 300_000 },
      { source: 'youtube', id: 'topic', title: 'Love Story', artist: 'Taylor Swift - Topic', channel: 'Taylor Swift - Topic', durationMs: 236_000 },
    ],
    canonical,
  )
  assert.ok(['orig', 'topic'].includes(ranked[0].id), `top=${ranked[0].id}`)
  assert.equal(confidenceOf(ranked[0].score), 'confident')
  const sped = ranked.find((c) => c.id === 'sped')
  assert.ok(sped.score < ranked[0].score - 0.2)
})

test('scoring: requested version is rewarded, original penalized for missing it', () => {
  const intent = parseIntent('badai pasti berlalu dj')
  const dj = scoreCandidate(intent, {
    source: 'soundcloud', id: 'dj1', title: 'Badai Pasti Berlalu DJ Remix', artist: 'DJ X', durationMs: 240_000,
  })
  const orig = scoreCandidate(intent, {
    source: 'deezer', id: 'o1', title: 'Badai Pasti Berlalu', artist: 'Chrisye', durationMs: 210_000,
  })
  assert.ok(dj.score > orig.score, `dj=${dj.score} orig=${orig.score}`)
})

test('scoring: duration mismatch vs canonical is a strong signal', () => {
  const intent = parseIntent('china timur mulai bersuara')
  const canonical = {
    source: 'lrclib', id: 'c', title: 'China Timur Mulai Bersuara', artist: 'Didi Kempot', durationMs: 280_000,
  }
  const exact = scoreCandidate(intent, {
    source: 'youtube', id: 'a', title: 'China Timur Mulai Bersuara', artist: 'Didi Kempot', durationMs: 281_000,
  }, canonical)
  const loop = scoreCandidate(intent, {
    source: 'youtube', id: 'b', title: 'China Timur Mulai Bersuara 1 Hour Loop', artist: 'Loop Channel', durationMs: 3_600_000,
  }, canonical)
  assert.ok(exact.score > 0.8)
  assert.ok(loop.score < 0.4)
})

test('pickCanonical: rejects weak metadata, accepts strong match', () => {
  const intent = parseIntent('"cinta terbaik" by Yovie & Nuno')
  const weak = pickCanonical(intent, [
    { source: 'itunes', id: 'x', title: 'Cinta', artist: 'Orang Lain', durationMs: 200_000 },
  ])
  assert.equal(weak, undefined)
  const strong = pickCanonical(intent, [
    { source: 'itunes', id: 'y', title: 'Cinta Terbaik', artist: 'Yovie & Nuno', durationMs: 260_000 },
  ])
  assert.equal(strong.id, 'y')
})

test('selectLadder: max 5, at most 3 per source in first pass', () => {
  const intent = parseIntent('love story')
  const many = Array.from({ length: 8 }, (_, i) => ({
    source: 'youtube', id: `yt${i}`, title: `Love Story ${i}`, artist: 'A', durationMs: 200_000,
  }))
  many.push({ source: 'deezer', id: 'dz', title: 'Love Story', artist: 'B', durationMs: 200_000 })
  const ladder = selectLadder(rankCandidates(intent, many))
  assert.equal(ladder.length, 5)
  assert.ok(ladder.some((c) => c.source === 'deezer'))
})

test('dedupeCandidates + parseDurationMs', () => {
  const deduped = dedupeCandidates([
    { source: 'youtube', id: '1', title: 'Love Story', artist: 'Taylor Swift', durationMs: 235_000 },
    { source: 'youtube', id: '1', title: 'Love Story', artist: 'Taylor Swift', durationMs: 235_000 },
    { source: 'soundcloud', id: '2', title: 'Love Story', artist: 'Taylor Swift', durationMs: 236_000 },
  ])
  assert.equal(deduped.length, 1)
  assert.equal(parseDurationMs('3:55'), 235_000)
  assert.equal(parseDurationMs('1:02:03'), 3_723_000)
  assert.equal(parseDurationMs(235), 235_000)
  assert.equal(parseDurationMs(235_000), 235_000)
  assert.equal(parseDurationMs('nope'), undefined)
})

test('canonicalCacheKey: rephrasings collide, versions separate', () => {
  const a = canonicalCacheKey(parseIntent('"cinta terbaik" by Yovie & Nuno'))
  const b = canonicalCacheKey(parseIntent('Yovie & Nuno - Cinta Terbaik'))
  assert.equal(a, b)
  const dj = canonicalCacheKey(parseIntent('"cinta terbaik" by Yovie & Nuno dj'))
  assert.notEqual(a, dj)
})

test('queryVariants: tiered, deduped, title-only fallback exists', () => {
  const variants = queryVariants(parseIntent('love story taylor swift'))
  assert.equal(variants[0], 'love story taylor swift')
  assert.ok(variants.length >= 2)
  assert.equal(new Set(variants.map((v) => v.toLowerCase())).size, variants.length)
})
