import { z } from 'zod'
import type { RedisService } from '../redis.js'
import { parseFen, parseFlexibleMove } from './chess-service.js'
import { lookup } from './public-api.js'

const base = 'https://api.chess.com/pub'
const usernamePattern = /^[a-z0-9][a-z0-9_-]{1,24}$/i
const rating = z.object({ last: z.object({ rating: z.int().positive() }) })
const stats = z.object({
  chess_rapid: rating.optional(),
  chess_blitz: rating.optional(),
  chess_bullet: rating.optional(),
  chess_daily: rating.optional(),
  error: z.never().optional(),
  code: z.never().optional(),
})

export async function chessProfile(redis: RedisService | undefined, username: string) {
  if (!usernamePattern.test(username)) return null
  const url = `${base}/player/${encodeURIComponent(username.toLowerCase())}`
  const profile = z.object({
    username: z.string().refine(value => value.toLowerCase() === username.toLowerCase()),
    name: z.string().trim().min(1).max(100).optional(),
  })
  const player = await lookup(redis, url, 600, profile)
  const ratings = await lookup(redis, `${url}/stats`, 600, stats)
  const lines = [player.name ? `*${player.username}* (${player.name})` : `*${player.username}*`]
  if (ratings.chess_rapid) lines.push(`Rapid: ${ratings.chess_rapid.last.rating}`)
  if (ratings.chess_blitz) lines.push(`Blitz: ${ratings.chess_blitz.last.rating}`)
  if (ratings.chess_bullet) lines.push(`Bullet: ${ratings.chess_bullet.last.rating}`)
  if (ratings.chess_daily) lines.push(`Daily: ${ratings.chess_daily.last.rating}`)
  if (lines.length === 1) lines.push('Rating rapid, blitz, bullet, dan daily tidak ditemukan.')
  lines.push(`https://www.chess.com/member/${player.username}`)
  return lines.join('\n')
}

function firstMove(fen: string, pgn: string) {
  const position = parseFen(fen)
  if ('error' in position) return
  const moves = pgn.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').trim()
  const san = moves.replace(/^\d+\.+\s*/, '').split(/\s+/)[0]
  const result = parseFlexibleMove(position, san)
  if ('move' in result && result.move.san && result.move.uci) {
    return { solutionSan: result.move.san, solutionUci: result.move.uci, turn: position.turn }
  }
}

const puzzle = z.object({
  title: z.string().trim().min(1).max(300),
  url: z.url({ protocol: /^https$/, hostname: /^(www\.)?chess\.com$/ }),
  fen: z.string().max(120),
  pgn: z.string().max(32_000),
}).refine(data => !!firstMove(data.fen, data.pgn))

export async function dailyPuzzle(redis?: RedisService) {
  const data = await lookup(redis, `${base}/puzzle`, 3600, puzzle)
  const solution = firstMove(data.fen, data.pgn)
  if (!solution) throw new Error('Invalid puzzle')
  return { ...data, ...solution }
}
