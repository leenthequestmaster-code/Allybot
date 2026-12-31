import type { RedisService } from '../../redis.js'
import { chessProfile, dailyPuzzle } from '../../services/chess-com.js'
import { jidNormalizedUser } from '@whiskeysockets/baileys'
import type {
  CommandContext,
  CoreMessage,
  Plugin,
  WhatsAppPort,
  WhatsAppSendOptions,
} from '../contracts.js'
import {
  BOT_PROFILES,
  ChessService,
  TIME_CONTROLS,
  analyzeGameHistory,
  formatClockMs,
  getEloTier,
  isChessNotationOrBoardReply,
  isSameChessJid,
  isInCheck,
  parseTimeControlMode,
  toFen,
  type BotLevel,
  type ChessGameState,
  type EloCategory,
  type EloChangeResult,
  type GameReviewSummary,
  type TimeControlMode,
} from '../../services/chess-service.js'
import { GroupConfigurationService } from '../../services/group-configuration-service.js'
import { isGroupJid } from '../validation.js'
import { frameFun, funError } from '../../services/output-templates-fun-developer-system.js'

export { isChessNotationOrBoardReply }

export function isChessMoveOrReply(text: string, quotedText?: string): boolean {
  return isChessNotationOrBoardReply(text, quotedText)
}

const LEADERBOARD_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'rank',
  'leaderboard',
  'top',
  'lb',
  'klasemen',
])

/**
 * Resolve the ELO category for leaderboard requests. Supports both
 * `!leaderboardchess rapid` (args = ['rapid']) and `!catur rank rapid`
 * (args = ['rank', 'rapid']); unknown/missing values fall back to blitz.
 */
export function resolveLeaderboardCategory(args: readonly string[]): EloCategory {
  const first = args[0]?.toLowerCase()
  const rawCat = (first !== undefined && LEADERBOARD_SUBCOMMANDS.has(first)
    ? args[1]
    : args[0]
  )?.toLowerCase()
  if (rawCat === 'rapid' || rawCat === '15m') return 'rapid'
  if (rawCat === 'bullet' || rawCat === '3m') return 'bullet'
  return 'blitz'
}

const OPEN_CHALLENGE_TTL_MS = 5 * 60 * 1000

export interface OpenChallenge {
  readonly chatJid: string
  readonly hostJid: string
  readonly hostName: string
  readonly targetJid?: string | null
  readonly targetName?: string | null
  readonly hostColor: 'w' | 'b'
  readonly mode: TimeControlMode
  readonly createdAt: number
}

const openChallenges = new Map<string, OpenChallenge>()

export function getOpenChallenge(chatJid: string): OpenChallenge | undefined {
  const chal = openChallenges.get(chatJid)
  if (!chal) return undefined
  if (Date.now() - chal.createdAt > OPEN_CHALLENGE_TTL_MS) {
    openChallenges.delete(chatJid)
    return undefined
  }
  return chal
}

export function clearOpenChallenges(): void {
  openChallenges.clear()
}

export function playerTag(jid: string, name?: string): string {
  if (jid.startsWith('bot:stockfish:')) {
    const lv = Number(jid.split(':')[2]) as BotLevel
    return BOT_PROFILES[lv]?.name ?? 'Stockfish Bot'
  }
  // Token mention HARUS `@<digit>` agar jadi tag yang bisa diketuk di
  // WhatsApp — `@Nama` bukan token valid, dan `sendText` hanya me-rewrite
  // `@<digit LID>` ke nomor bila token digitnya ada di teks. Nama tampil di
  // belakang token, bukan menggantikannya.
  const user = jid.split('@')[0]?.split(':')[0]
  if (user && /^\d{6,16}$/.test(user)) {
    const cleanName = name?.trim()
    return cleanName ? `@${user} (${cleanName})` : `@${user}`
  }
  return name ? `@${name}` : 'Pemain'
}

function userTag(jid: string, name?: string): string {
  return playerTag(jid, name)
}

function displayNameFor(whatsapp: WhatsAppPort, jid: string, fallbackPushName?: string): string {
  if (jid.startsWith('bot:stockfish:')) {
    const lv = Number(jid.split(':')[2]) as BotLevel
    return BOT_PROFILES[lv]?.name ?? 'Stockfish Bot'
  }
  if (fallbackPushName?.trim()) return fallbackPushName.trim()
  const resolved = whatsapp.getDisplayName?.(jid)
  if (resolved?.trim()) return resolved.trim()
  const num = jid.split('@')[0]?.split(':')[0] ?? 'Pemain'
  return num
}

function mentionOpts(jids: readonly string[]): WhatsAppSendOptions | undefined {
  const valid = jids.filter((j) => Boolean(j) && !j.startsWith('bot:stockfish:'))
  const unique = [...new Set(valid.map((j) => jidNormalizedUser(j)))]
  return unique.length > 0 ? { mentions: unique } : undefined
}

function formatEloDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `${delta}`
}

function parseColorArg(tokens: readonly string[]): 'w' | 'b' | undefined {
  for (const t of tokens) {
    const low = t.toLowerCase()
    if (low === 'putih' || low === 'white' || low === 'w') return 'w'
    if (low === 'hitam' || low === 'black' || low === 'b') return 'b'
  }
  return undefined
}

function parseModeArg(tokens: readonly string[], fallback: TimeControlMode = 'blitz'): TimeControlMode {
  for (const t of tokens) {
    const low = t.toLowerCase()
    if (
      low === 'bullet' ||
      low === '3m' ||
      low === 'blitz' ||
      low === '7m' ||
      low === 'rapid' ||
      low === '15m' ||
      low === 'casual' ||
      low === 'santai' ||
      low === 'untimed'
    ) {
      return parseTimeControlMode(low, fallback)
    }
  }
  return fallback
}

function parseBotLevelArg(tokens: readonly string[]): BotLevel {
  for (const t of tokens) {
    const n = Number(t.replace(/^lv/i, ''))
    if (n === 1 || n === 2 || n === 3 || n === 4) return n
  }
  return 2
}

export function formatMoveCaption(
  state: ChessGameState,
  lastSan?: string,
  eloResult?: EloChangeResult,
  _prefix = '!',
): string {
  const whiteTag = playerTag(state.whiteJid, state.whiteName)
  const blackTag = playerTag(state.blackJid, state.blackName)
  const currentTag = state.turn === 'w' ? whiteTag : blackTag
  const currentColor = state.turn === 'w' ? 'Putih' : 'Hitam'
  const inCheck = isInCheck(state.board, state.turn)
  const tc = TIME_CONTROLS[state.timeControl]

  if (state.gameOver) {
    const lines: string[] = []
    const reason = (state.resultReason ?? '').toLowerCase()
    const winnerTag = state.winner === 'w' ? whiteTag : state.winner === 'b' ? blackTag : null
    const loserTag = state.winner === 'w' ? blackTag : state.winner === 'b' ? whiteTag : null

    if (winnerTag && loserTag) {
      if (reason.includes('skakmat') || reason.includes('checkmate')) {
        lines.push(`Skakmat. ${winnerTag} menang lawan ${loserTag}.`)
      } else if (reason.includes('menyerah') || reason.includes('resign')) {
        lines.push(`${loserTag} menyerah. ${winnerTag} menang.`)
      } else if (reason.includes('waktu') || reason.includes('timeout') || reason.includes('flag')) {
        lines.push(`Waktu habis. ${winnerTag} menang lawan ${loserTag}.`)
      } else {
        lines.push(`Pertandingan selesai. ${winnerTag} menang.`)
      }
    } else {
      lines.push(`Pertandingan seri (${state.resultReason ?? 'Remis'}).`)
    }

    if (eloResult?.applied) {
      lines.push(
        `Rating: Putih *${eloResult.whiteAfter}* (${formatEloDelta(eloResult.whiteDelta)}) | Hitam *${eloResult.blackAfter}* (${formatEloDelta(eloResult.blackDelta)})`,
      )
    }

    return lines.join('\n')
  }

  const lines: string[] = []
  if (lastSan) {
    lines.push(`Giliran ${currentTag} (${currentColor}). Langkah terakhir: ${lastSan}.`)
  } else {
    lines.push(`Game catur dimulai: ${whiteTag} (Putih) vs ${blackTag} (Hitam).`)
    lines.push(`Giliran ${currentTag} (${currentColor}).`)
  }

  if (inCheck) {
    lines.push(`Skak! Raja ${currentTag} terancam.`)
  }

  if (tc.bankMs > 0) {
    lines.push(
      `Sisa waktu: Putih ${formatClockMs(state.whiteRemainingMs)} | Hitam ${formatClockMs(state.blackRemainingMs)}`,
    )
  }

  return lines.join('\n')
}

export interface ChessLeaderboardCaptionEntry {
  readonly userJid: string
  readonly displayName: string
  readonly elo: number
  readonly wins: number
  readonly losses: number
  readonly draws: number
  readonly gamesPlayed: number
}

/**
 * Caption klasemen catur (!leaderboardchess / !chesslb / !caturlb):
 * kategori, ELO pemisah ribuan id-ID, M/K/S, [CAL] bila <5 game,
 * hint kategori lain, footer ©. Kosong tetap rapi.
 */
export function formatChessLeaderboardCaption(
  entries: readonly ChessLeaderboardCaptionEntry[],
  category: EloCategory,
  prefix = '!',
): string {
  const tc = TIME_CONTROLS[category]
  const medals = ['🥇', '🥈', '🥉']
  const lines: string[] = [`*Klasemen Top 10 ${tc.label} Catur*`, '']
  if (entries.length === 0) {
    lines.push('Belum ada pemain yang menyelesaikan pertandingan di kategori ini.')
    lines.push(`Jadi yang pertama — tantang teman dengan *${prefix}catur @lawan ${category}*!`)
  } else {
    entries.forEach((p, i) => {
      const elo = Math.round(p.elo).toLocaleString('id-ID')
      const cal = p.gamesPlayed < 5 ? ' [CAL]' : ''
      lines.push(
        `${medals[i] ?? `${i + 1}.`} ${playerTag(p.userJid, p.displayName)} — *${elo} ELO* • ${p.wins}M/${p.losses}K/${p.draws}S${cal}`,
      )
    })
  }
  const others = (['blitz', 'rapid', 'bullet'] as const).filter((c) => c !== category)
  lines.push('', `Kategori lain: ${others.map((c) => `*${prefix}chesslb ${c}*`).join(' • ')}`)
  return frameFun('Klasemen Catur', lines.join('\n'), { footer: true })
}

export function formatReviewSummaryCaption(summary: GameReviewSummary): string {
  return frameFun('Game Review Catur', formatReviewSummaryBody(summary), { footer: true })
}

function formatReviewSummaryBody(summary: GameReviewSummary): string {
  const lines: string[] = [
    `*Game Review Catur*`,
    `Hasil: *${summary.resultTitle}* (${summary.resultReason ?? '-'})`,
  ]

  if (summary.openingName) {
    lines.push(`Pembukaan: *${summary.openingEco ?? ''} ${summary.openingName}*`)
  }

  lines.push(
    `Akurasi: Putih *${summary.whiteAccuracy}%* | Hitam *${summary.blackAccuracy}%*`,
  )

  if (summary.turningPoint) {
    const tp = summary.turningPoint
    const side = tp.color === 'w' ? 'Putih' : 'Hitam'
    lines.push(
      `Momen kunci: #${tp.moveNumber} ${side} (${tp.san} - ${tp.classification}). Rekomendasi: ${tp.bestMoveSan}.`,
    )
  }

  return lines.join('\n')
}

export function formatPlayerProfileCaption(
  chess: ChessService,
  userJid: string,
  displayName: string,
): string {
  return frameFun('Profil Catur', formatPlayerProfileBody(chess, userJid, displayName), {
    footer: true,
  })
}

function formatPlayerProfileBody(
  chess: ChessService,
  userJid: string,
  displayName: string,
): string {
  const profile = chess.getPlayerElo(userJid, displayName)
  const rank = chess.getPlayerRank(userJid)
  const highestRating = Math.max(
    profile.blitz.elo,
    profile.rapid.elo,
    profile.bullet.elo,
    profile.puzzle.elo,
  )
  const tier = getEloTier(highestRating)

  return [
    `Profil Catur: ${playerTag(profile.userJid, profile.displayName)}`,
    `Peringkat: #${rank} (${tier.title})`,
    `Rating: Blitz *${profile.blitz.elo}* | Rapid *${profile.rapid.elo}* | Bullet *${profile.bullet.elo}*`,
    `Statistik: ${profile.totalWins}M/${profile.totalLosses}K/${profile.totalDraws}S (${profile.totalPlayed} main)`,
  ].join('\n')
}

async function sendBoardImage(
  whatsapp: WhatsAppPort,
  chess: ChessService,
  state: ChessGameState,
  caption: string,
): Promise<void> {
  const pngBuffer = await chess.renderBoardPng(state, whatsapp)
  const mentions = mentionOpts([state.whiteJid, state.blackJid])
  if (whatsapp.sendMedia) {
    await whatsapp.sendMedia(state.chatJid, {
      kind: 'image',
      data: new Uint8Array(pngBuffer),
      mimeType: 'image/png',
      caption,
      mentions: mentions?.mentions,
    })
  } else {
    await whatsapp.sendText(state.chatJid, caption, mentions)
  }
}

async function triggerBotTurnIfNeeded(
  whatsapp: WhatsAppPort,
  chess: ChessService,
  state: ChessGameState,
  prefix: string,
  botDelayMs = 450,
): Promise<void> {
  if (state.gameOver || !state.isBotMatch || !state.botColor) return
  if (state.turn !== state.botColor) return

  if (whatsapp.sendPresenceUpdate) {
    await whatsapp.sendPresenceUpdate(state.chatJid, 'composing').catch(() => undefined)
  }
  if (botDelayMs > 0) {
    await new Promise((r) => setTimeout(r, botDelayMs))
  }

  const botRes = await chess.executeBotReply(state.chatJid)
  if (!botRes || 'error' in botRes) return

  if (whatsapp.sendPresenceUpdate) {
    await whatsapp.sendPresenceUpdate(state.chatJid, 'paused').catch(() => undefined)
  }

  await sendBoardImage(
    whatsapp,
    chess,
    botRes.state,
    formatMoveCaption(botRes.state, botRes.record.san, botRes.eloResult, prefix),
  )
}

export function createChessPlugin(whatsapp: WhatsAppPort, options?: { botDelayMs?: number }): Plugin {
  const botDelayMs = options?.botDelayMs ?? 450

  return {
    name: 'chess',
    version: '2.0.0',
    dependencies: ['menu'],
    load(context) {
      const chess = context.services.get<ChessService>('chess')
      const groupConfig = context.services.has('group-configuration')
        ? context.services.get<GroupConfigurationService>('group-configuration')
        : undefined
      const gatekeeper = context.services.has?.('gatekeeper')
        ? (context.services.get('gatekeeper') as
            | { getIdentityAliases?: (jid: string) => readonly string[] }
            | undefined)
        : undefined
      const aliasResolver =
        typeof gatekeeper?.getIdentityAliases === 'function'
          ? (jid: string) => gatekeeper.getIdentityAliases!(jid)
          : undefined
      if (aliasResolver) {
        chess.setIdentityAliasResolver(aliasResolver)
      }
      const sameJid = (left?: string | null, right?: string | null): boolean =>
        isSameChessJid(left, right, aliasResolver)

      // Register background clock timeout / Move-1 AFK callback
      chess.setTimeoutCallback(async (chatJid, state, eloResult, abortedMove1) => {
        const prefix =
          isGroupJid(chatJid) && groupConfig
            ? groupConfig.resolvePrefix(chatJid, context.config.commandPrefix)
            : context.config.commandPrefix

        if (abortedMove1) {
          await whatsapp.sendText(
            chatJid,
            frameFun('Catur Dibatalkan', `★ Pertandingan catur dibatalkan (AFK).\n${state.resultReason ?? 'Pemain tidak melangkah pada langkah pertama.'}`),
            mentionOpts([state.whiteJid, state.blackJid]),
          )
          return
        }

        await sendBoardImage(
          whatsapp,
          chess,
          state,
          formatMoveCaption(state, undefined, eloResult, prefix),
        )
      })

      const handleReviewRequest = async (ctx: CommandContext): Promise<void> => {
        const chatJid = ctx.message.remoteJid
        const wantsActive = ctx.args.some(
          (a) => a.toLowerCase() === '--now' || a.toLowerCase() === 'aktif',
        )
        const targetState = wantsActive
          ? chess.getActiveGame(chatJid) ?? chess.getLastFinishedGame(chatJid)
          : chess.getLastFinishedGame(chatJid) ?? chess.getActiveGame(chatJid)

        if (!targetState) {
          await ctx.reply(
            funError(
              `Belum ada riwayat pertandingan catur yang selesai di obrolan ini untuk di-review.\nMulai main dengan *${ctx.prefix}catur @lawan*, *${ctx.prefix}catur open*, atau *${ctx.prefix}catur bot*!`,
              'Review Catur',
            ),
          )
          return
        }

        if (targetState.moveHistory.length === 0) {
          await ctx.reply(funError('Pertandingan belum memiliki langkah untuk dianalisis.', 'Review Catur'))
          return
        }

        await ctx.react('🎬')
        await ctx.reply(
          frameFun('Review Catur', `★ ⏳ Menganalisis *${targetState.moveHistory.length} langkah* dan merender video Game Review...`),
        )

        try {
          const { mp4Buffer, summary } = await chess.renderReviewVideoMp4(targetState, whatsapp)
          const caption = formatReviewSummaryCaption(summary)
          if (ctx.whatsapp.sendMedia) {
            await ctx.whatsapp.sendMedia(chatJid, {
              kind: 'video',
              data: new Uint8Array(mp4Buffer),
              mimeType: 'video/mp4',
              caption,
            })
          } else {
            await ctx.reply(caption)
          }
          await ctx.react('✅')
        } catch (error) {
          ctx.logger.warn(
            { errorName: error instanceof Error ? error.name : 'UnknownError' },
            'chess review video generation failed',
          )
          const wProfile = chess.getPlayerElo(
            targetState.whiteJid,
            targetState.whiteName,
            targetState.eloCategory,
          )
          const bProfile = chess.getPlayerElo(
            targetState.blackJid,
            targetState.blackName,
            targetState.eloCategory,
          )
          const fallbackSummary = await analyzeGameHistory(
            targetState,
            wProfile.elo,
            bProfile.elo,
          )
          await ctx.reply(formatReviewSummaryCaption(fallbackSummary))
        }
      }

      const redis = context.services.has('redis') ? context.services.get<RedisService>('redis') : undefined
      context.commands.register({
        name: 'puzzle',
        description: 'Teka-teki catur harian dari Chess.com',
        category: 'fun',
        cooldownMs: 3000,
        handler: async (ctx) => {
          const puzzle = await dailyPuzzle(redis).catch(() => null)
          if (!puzzle) {
            await ctx.reply(funError('Teka-teki Chess.com belum bisa diambil. Coba lagi nanti ya.', 'Catur'))
            return
          }
          const caption = frameFun('Teka-Teki Harian Chess.com', [
            puzzle.title,
            puzzle.turn === 'w' ? 'Giliran putih' : 'Giliran hitam',
            `FEN: \`${puzzle.fen}\``,
            puzzle.url,
          ].join('\n'))
          if (ctx.whatsapp.sendMedia) {
            const board = await chess.renderPuzzleBoardPng(puzzle).catch(() => null)
            if (board) {
              await ctx.whatsapp.sendMedia(ctx.message.remoteJid, {
                kind: 'image', data: new Uint8Array(board), mimeType: 'image/png', caption,
              })
              return
            }
          }
          await ctx.reply(caption)
        },
      })

      // 1. Main !catur / !chess command
      context.commands.register({
        name: 'catur',
        aliases: ['chess'],
        description:
          'Main catur FIDE P2P & PvE Stockfish dengan Chess Clock, Multi-ELO Base 400 & Game Review MP4',
        category: 'fun',
        menuOrder: 3,
        cooldownMs: 1200,
        handler: async (ctx) => {
          const chatJid = ctx.message.remoteJid
          const senderJid = ctx.message.senderJid
            ? jidNormalizedUser(ctx.message.senderJid)
            : undefined
          if (!senderJid) return

          const senderName = displayNameFor(whatsapp, senderJid, ctx.message.pushName)
          const sub = ctx.args[0]?.toLowerCase() ?? ''

          if (!sub) {
            const active = chess.getActiveGame(chatJid)
            if (active) {
              await ctx.react('♟️')
              await sendBoardImage(
                whatsapp,
                chess,
                active,
                formatMoveCaption(active, undefined, undefined, ctx.prefix),
              )
              return
            }

            await ctx.reply(
              frameFun('Panduan Catur', [
                '*Panduan Catur Allybot*',
                '',
                `• Tantang teman: \`${ctx.prefix}catur @lawan [blitz|rapid|bullet|casual]\``,
                `• Buka meja: \`${ctx.prefix}catur open\` | Gabung: \`${ctx.prefix}catur join\``,
                `• Lawan bot: \`${ctx.prefix}catur bot [1-4]\``,
                `• Latihan solo: \`${ctx.prefix}catur solo\``,
                `• Batalkan: \`${ctx.prefix}catur cancel\``,
                `• Langkah: ketik notasi di chat (\`e4\`, \`Nf3\`, \`O-O\`)`,
                `• Kontrol: \`${ctx.prefix}catur menyerah\` | \`${ctx.prefix}catur remis\` | \`${ctx.prefix}catur board\``,
                `• Chess.com: \`${ctx.prefix}catur <username>\` | \`${ctx.prefix}puzzle\``,
                `• Statistik: \`${ctx.prefix}catur elo\` | \`${ctx.prefix}catur rank\` | \`${ctx.prefix}catur review\``,
              ].join('\n'), { footer: true }),
            )
            return
          }

          if (sub === 'review' || sub === 'analisis') {
            await handleReviewRequest(ctx)
            return
          }

          if (LEADERBOARD_SUBCOMMANDS.has(sub)) {
            await handleLeaderboardRequest(ctx)
            return
          }

          if (sub === 'elo' || sub === 'profile' || sub === 'profil' || sub === 'stats') {
            const targetRaw =
              ctx.message.mentionedJids?.[0] || ctx.message.quotedSenderJid || senderJid
            const targetJid = jidNormalizedUser(targetRaw)
            const fallbackName = sameJid(targetJid, senderJid) ? ctx.message.pushName : undefined
            const dispName = displayNameFor(whatsapp, targetJid, fallbackName)
            await ctx.react('📊')
            const cardPng = await chess.renderProfileCardPng(targetJid, dispName, whatsapp)
            const caption = formatPlayerProfileCaption(chess, targetJid, dispName)
            const mentions = mentionOpts([targetJid])
            if (ctx.whatsapp.sendMedia) {
              await ctx.whatsapp.sendMedia(chatJid, {
                kind: 'image',
                data: new Uint8Array(cardPng),
                mimeType: 'image/png',
                caption,
                mentions: mentions?.mentions,
              })
            } else {
              await ctx.reply(caption, mentions)
            }
            return
          }

          if (sub === 'puzzle' || sub === 'teka-teki' || sub === 'taktik') {
            const answerArg = ctx.args.slice(1).join('').trim()
            if (!answerArg) {
              const session = chess.startPuzzle(chatJid, senderJid, senderName)
              const caption = frameFun('Teka-Teki Catur', [
                `*Teka-Teki Catur #${session.puzzle.id}*`,
                `Tema: ${session.puzzle.theme} (${session.puzzle.rating} ELO)`,
                `Petunjuk: ${session.puzzle.hint}`,
                `Ketik *${ctx.prefix}catur puzzle <langkah>* (contoh: \`${ctx.prefix}catur puzzle Re8#\`)`,
              ].join('\n'))

              if (ctx.whatsapp.sendMedia) {
                const boardPng = await chess.renderPuzzleBoardPng(session.puzzle)
                await ctx.whatsapp.sendMedia(chatJid, {
                  kind: 'image',
                  data: new Uint8Array(boardPng),
                  mimeType: 'image/png',
                  caption,
                })
              } else {
                await ctx.reply(caption)
              }
              return
            }

            const res = chess.solvePuzzle(chatJid, senderJid, senderName, answerArg, Date.now(), ctx.prefix)
            if ('error' in res) {
              await ctx.reply(funError(res.error, 'Teka-Teki Catur'))
              return
            }
            const sign = res.delta >= 0 ? '+' : ''
            const statusHeader = res.solved
              ? 'Jawaban benar!'
              : `Jawaban kurang tepat. Solusi: *${res.puzzle.solutionSan}*`
            await ctx.reply(
              frameFun('Teka-Teki Catur', [
                statusHeader,
                `Puzzle: *${res.puzzle.title}* (${res.puzzle.rating} ELO)`,
                `Rating Puzzle: *${res.before} → ${res.after}* (${sign}${res.delta})`,
              ].join('\n')),
            )
            return
          }

          // Subcommand: cancel open challenge or early game
          if (sub === 'cancel' || sub === 'batal' || sub === 'stop' || sub === 'abort') {
            const chal = getOpenChallenge(chatJid)
            if (chal) {
              if (!sameJid(chal.hostJid, senderJid)) {
                await ctx.reply(funError('Hanya pembuat tantangan yang dapat membatalkan.', 'Catur'))
                return
              }
              openChallenges.delete(chatJid)
              await ctx.reply(frameFun('Catur', '★ Tantangan catur terbuka dibatalkan.'))
              return
            }

            const active = chess.getActiveGame(chatJid)
            if (!active) {
              await ctx.reply(funError('Tidak ada pertandingan catur aktif untuk dibatalkan.', 'Catur'))
              return
            }
            if (!sameJid(senderJid, active.whiteJid) && !sameJid(senderJid, active.blackJid)) {
              await ctx.reply(funError('Hanya pemain dalam pertandingan yang dapat membatalkan.', 'Catur'))
              return
            }
            if (active.moveHistory.length >= 4 && !active.isBotMatch) {
              await ctx.reply(
                funError(`Pertandingan sudah berjalan lebih dari 4 langkah. Gunakan *${ctx.prefix}catur menyerah* atau *${ctx.prefix}catur remis*.`, 'Catur'),
              )
              return
            }
            chess.abortGame(chatJid)
            await ctx.reply(frameFun('Catur', '★ Pertandingan catur dibatalkan.'))
            return
          }

          // Subcommand: open challenge
          if (sub === 'open' || sub === 'buat') {
            if (chess.getActiveGame(chatJid)) {
              await ctx.reply(funError('Pertandingan catur sedang berjalan di obrolan ini.', 'Catur'))
              return
            }
            const existingHostChal = [...openChallenges.values()].find(
              (c) => sameJid(c.hostJid, senderJid) && Date.now() - c.createdAt <= OPEN_CHALLENGE_TTL_MS,
            )
            if (existingHostChal) {
              await ctx.reply(
                funError(`Kamu masih memiliki tantangan aktif yang belum selesai. Batalkan dengan *${ctx.prefix}catur cancel* terlebih dahulu.`, 'Catur'),
              )
              return
            }
            const currentRoomChal = getOpenChallenge(chatJid)
            if (currentRoomChal) {
              await ctx.reply(
                funError(`Masih ada tantangan catur yang menunggu di obrolan ini. Gunakan *${ctx.prefix}catur acc*, *${ctx.prefix}catur decline*, atau *${ctx.prefix}catur cancel*.`, 'Catur'),
              )
              return
            }
            const restArgs = ctx.args.slice(1)
            const hostColor = parseColorArg(restArgs) ?? 'w'
            const mode = parseModeArg(restArgs, 'blitz')
            const tc = TIME_CONTROLS[mode]
            const category: EloCategory = mode === 'casual' ? 'blitz' : mode

            openChallenges.set(chatJid, {
              chatJid,
              hostJid: senderJid,
              hostName: senderName,
              targetJid: null,
              targetName: null,
              hostColor,
              mode,
              createdAt: Date.now(),
            })
            const eloProfile = chess.getPlayerElo(senderJid, senderName, category)
            const tier = getEloTier(eloProfile.elo)

            await ctx.reply(
              frameFun('Tantangan Catur Terbuka', [
                '*TANTANGAN CATUR TERBUKA*',
                `Penantang: ${playerTag(senderJid, senderName)} (${eloProfile.elo} ELO • ${tier.title}).`,
                `Mode: ${tc.label} | Warna host: ${hostColor === 'w' ? 'Putih' : 'Hitam'}.`,
                `Ketik *${ctx.prefix}catur acc* untuk menerima tantangan.`,
              ].join('\n')),
              mentionOpts([senderJid]),
            )
            return
          }

          // Subcommand: acc / accept / join challenge
          if (sub === 'acc' || sub === 'accept' || sub === 'terima' || sub === 'join' || sub === 'gabung') {
            if (chess.getActiveGame(chatJid)) {
              await ctx.reply(funError('Pertandingan catur sudah dimulai di obrolan ini.', 'Catur'))
              return
            }
            const chal = getOpenChallenge(chatJid)
            if (!chal) {
              await ctx.reply(funError('Tantangan kedaluwarsa atau tidak ada tantangan aktif.', 'Catur'))
              return
            }
            if (sameJid(chal.hostJid, senderJid)) {
              await ctx.reply(funError('Kamu tidak bisa menerima tantanganmu sendiri!', 'Catur'))
              return
            }
            if (chal.targetJid && !sameJid(chal.targetJid, senderJid)) {
              await ctx.reply(
                funError(`Hanya ${playerTag(chal.targetJid, chal.targetName ?? undefined)} yang dapat menerima tantangan ini.`, 'Catur'),
                mentionOpts([chal.targetJid]),
              )
              return
            }

            openChallenges.delete(chatJid)
            const whiteJid = chal.hostColor === 'w' ? chal.hostJid : senderJid
            const whiteName = chal.hostColor === 'w' ? chal.hostName : senderName
            const blackJid = chal.hostColor === 'w' ? senderJid : chal.hostJid
            const blackName = chal.hostColor === 'w' ? senderName : chal.hostName

            const created = chess.createGame({
              chatJid,
              whiteJid,
              whiteName,
              blackJid,
              blackName,
              timeControl: chal.mode,
            })
            if ('error' in created) {
              await ctx.reply(funError(created.error, 'Catur'))
              return
            }
            await ctx.react('♟️')
            await sendBoardImage(
              whatsapp,
              chess,
              created,
              `Tantangan diterima. Permainan dimulai!\n\n${formatMoveCaption(created, undefined, undefined, ctx.prefix)}`,
            )
            return
          }

          // Subcommand: decline / tolak challenge
          if (sub === 'decline' || sub === 'tolak' || sub === 'reject') {
            const chal = getOpenChallenge(chatJid)
            if (!chal) {
              await ctx.reply(funError('Tantangan kedaluwarsa atau tidak ada tantangan aktif.', 'Catur'))
              return
            }
            if (chal.targetJid && !sameJid(chal.targetJid, senderJid) && !sameJid(chal.hostJid, senderJid)) {
              await ctx.reply(funError('Hanya lawan yang ditantang yang dapat menolak tantangan ini.', 'Catur'))
              return
            }
            openChallenges.delete(chatJid)
            await ctx.reply(frameFun('Catur', '★ Tantangan ditolak.'))
            return
          }

          // Subcommand: PvE Stockfish Bot (!catur bot [1|2|3|4] [putih|hitam] [blitz|rapid|bullet|casual])
          if (sub === 'bot' || sub === 'ai' || sub === 'stockfish' || sub === 'pve') {
            if (chess.getActiveGame(chatJid)) {
              await ctx.reply(funError('Masih ada pertandingan aktif di obrolan ini.', 'Catur'))
              return
            }
            const restArgs = ctx.args.slice(1)
            const botLevel = parseBotLevelArg(restArgs)
            const humanColor = parseColorArg(restArgs) ?? 'w'
            const mode = parseModeArg(restArgs, 'casual')
            const botProfile = BOT_PROFILES[botLevel]
            const botJid = `bot:stockfish:${botLevel}`

            const whiteJid = humanColor === 'w' ? senderJid : botJid
            const whiteName = humanColor === 'w' ? senderName : botProfile.name
            const blackJid = humanColor === 'w' ? botJid : senderJid
            const blackName = humanColor === 'w' ? botProfile.name : senderName

            const created = chess.createGame({
              chatJid,
              whiteJid,
              whiteName,
              blackJid,
              blackName,
              timeControl: mode,
              botLevel,
              botColor: humanColor === 'w' ? 'b' : 'w',
              orientation: humanColor,
            })
            if ('error' in created) {
              await ctx.reply(funError(created.error, 'Catur'))
              return
            }
            await ctx.react('🤖')
            await sendBoardImage(
              whatsapp,
              chess,
              created,
              formatMoveCaption(created, undefined, undefined, ctx.prefix),
            )
            // If bot plays White, trigger bot's first move immediately
            await triggerBotTurnIfNeeded(whatsapp, chess, created, ctx.prefix, botDelayMs)
            return
          }

          // Subcommand: solo / practice mode
          if (sub === 'solo' || sub === 'latihan') {
            if (chess.getActiveGame(chatJid)) {
              await ctx.reply(funError('Masih ada pertandingan aktif di obrolan ini.', 'Catur'))
              return
            }
            const created = chess.createGame({
              chatJid,
              whiteJid: senderJid,
              whiteName: senderName,
              blackJid: senderJid,
              blackName: `${senderName} (Hitam)`,
              timeControl: 'casual',
            })
            if ('error' in created) {
              await ctx.reply(funError(created.error, 'Catur'))
              return
            }
            await ctx.react('♟️')
            await sendBoardImage(
              whatsapp,
              chess,
              created,
              formatMoveCaption(created, undefined, undefined, ctx.prefix),
            )
            return
          }

          // Subcommand: direct @mention challenge
          const mentionedJid = ctx.message.mentionedJids?.[0] || ctx.message.quotedSenderJid
          if (
            sub === 'start' ||
            sub === 'mulai' ||
            sub === 'vs' ||
            (sub.startsWith('@') && mentionedJid)
          ) {
            if (chess.getActiveGame(chatJid)) {
              await ctx.reply('Masih ada pertandingan catur yang sedang aktif di obrolan ini.')
              return
            }
            if (!mentionedJid) {
              await ctx.reply(funError(`Tag lawan yang ingin kamu tantang. Contoh: *${ctx.prefix}catur @lawan*`, 'Catur'))
              return
            }
            const opponentJid = jidNormalizedUser(mentionedJid)
            if (sameJid(senderJid, opponentJid)) {
              await ctx.reply(funError('Kamu tidak bisa menantang diri sendiri.', 'Catur'))
              return
            }
            const existingHostChal = [...openChallenges.values()].find(
              (c) => sameJid(c.hostJid, senderJid) && Date.now() - c.createdAt <= OPEN_CHALLENGE_TTL_MS,
            )
            if (existingHostChal) {
              await ctx.reply(
                funError(`Kamu masih memiliki tantangan aktif yang belum selesai. Batalkan dengan *${ctx.prefix}catur cancel* terlebih dahulu.`, 'Catur'),
              )
              return
            }
            const currentRoomChal = getOpenChallenge(chatJid)
            if (currentRoomChal) {
              await ctx.reply(
                funError(`Masih ada tantangan catur yang menunggu di obrolan ini. Gunakan *${ctx.prefix}catur acc*, *${ctx.prefix}catur decline*, atau *${ctx.prefix}catur cancel*.`, 'Catur'),
              )
              return
            }
            const opponentName = displayNameFor(whatsapp, opponentJid)
            const restArgs = ctx.args.slice(1)
            const mode = parseModeArg(restArgs, 'blitz')
            const hostColor = parseColorArg(restArgs) ?? 'w'

            openChallenges.set(chatJid, {
              chatJid,
              hostJid: senderJid,
              hostName: senderName,
              targetJid: opponentJid,
              targetName: opponentName,
              hostColor,
              mode,
              createdAt: Date.now(),
            })

            await ctx.reply(
              frameFun('Tantangan Catur', `★ Tantangan catur dikirim ke ${playerTag(opponentJid, opponentName)}.\nMenunggu konfirmasi (*${ctx.prefix}catur acc* / *${ctx.prefix}catur decline*).`),
              mentionOpts([senderJid, opponentJid]),
            )
            return
          }

          // Active game subcommands
          const active = chess.getActiveGame(chatJid)

          if (sub === 'pgn') {
            const target = active ?? chess.getLastFinishedGame(chatJid)
            if (!target) {
              await ctx.reply(funError('Belum ada data PGN pertandingan di obrolan ini.', 'Catur'))
              return
            }
            await ctx.reply(`*PGN PERTANDINGAN (${target.matchId})*\n\n\`\`\`${chess.toPgn(target)}\`\`\``)
            return
          }

          // Preserve game controls and move notation, even during a lookup in a busy group.
          const control = ['board', 'papan', 'pure', 'murni', 'flip', 'putar', 'fen',
            'menyerah', 'resign', 'nyerah', 'remis', 'draw', 'seri'].includes(sub)
          const gameInput = active && (ctx.args.length > 1 || isChessNotationOrBoardReply(sub))
          if (!control && !gameInput) {
            const profile = await chessProfile(redis, ctx.args.join(' ')).catch(() => undefined)
            if (profile === null) {
              await ctx.reply(funError(`Format: ${ctx.prefix}catur <username Chess.com>`, 'Catur'))
            } else if (!profile) {
              await ctx.reply(funError('Profil atau rating Chess.com tidak ditemukan atau belum bisa diambil.', 'Catur'))
            } else {
              await ctx.reply(frameFun('Profil Chess.com', profile))
            }
            return
          }

          if (!active) {
            await ctx.reply(
              funError(`Belum ada pertandingan catur yang aktif. Mulai dengan *${ctx.prefix}catur @lawan*, *${ctx.prefix}catur open*, atau *${ctx.prefix}catur bot*!`, 'Catur'),
            )
            return
          }

          if (sub === 'board' || sub === 'papan') {
            await sendBoardImage(
              whatsapp,
              chess,
              active,
              formatMoveCaption(active, undefined, undefined, ctx.prefix),
            )
            return
          }

          if (sub === 'pure' || sub === 'murni') {
            active.pureMode = !active.pureMode
            await sendBoardImage(
              whatsapp,
              chess,
              active,
              formatMoveCaption(active, undefined, undefined, ctx.prefix),
            )
            return
          }

          if (sub === 'flip' || sub === 'putar') {
            active.orientation = active.orientation === 'w' ? 'b' : 'w'
            await sendBoardImage(
              whatsapp,
              chess,
              active,
              formatMoveCaption(active, undefined, undefined, ctx.prefix),
            )
            return
          }

          if (sub === 'fen') {
            const customFen = ctx.args.slice(1).join(' ').trim()
            if (!customFen) {
              const currentFen = toFen(
                active.board,
                active.turn,
                active.castling,
                active.epTarget,
                active.halfMoveClock,
                active.fullMoveNumber,
              )
              await ctx.reply(`*Kode posisi (FEN):*\n\`${currentFen}\``)
              return
            }
            if (!sameJid(senderJid, active.whiteJid) && !sameJid(senderJid, active.blackJid)) {
              await ctx.reply(funError('Hanya pemain dalam pertandingan ini yang dapat memuat kode posisi (FEN).', 'Catur'))
              return
            }
            const reloaded = chess.createGame({
              chatJid,
              whiteJid: active.whiteJid,
              whiteName: active.whiteName,
              blackJid: active.blackJid,
              blackName: active.blackName,
              fen: customFen,
              timeControl: active.timeControl,
              botLevel: active.botLevel,
              botColor: active.botColor,
            })
            if ('error' in reloaded) {
              await ctx.reply(funError('Kode posisi (FEN) itu tidak valid. Periksa lagi kodenya ya.', 'Catur'))
              return
            }
            await sendBoardImage(
              whatsapp,
              chess,
              reloaded,
              formatMoveCaption(reloaded, undefined, undefined, ctx.prefix),
            )
            return
          }

          if (sub === 'menyerah' || sub === 'resign' || sub === 'nyerah') {
            if (!sameJid(senderJid, active.whiteJid) && !sameJid(senderJid, active.blackJid)) {
              await ctx.reply(funError('Hanya pemain dalam pertandingan ini yang bisa menyerah.', 'Catur'))
              return
            }
            const resignColor =
              sameJid(active.whiteJid, active.blackJid)
                ? active.turn
                : sameJid(senderJid, active.whiteJid)
                  ? 'w'
                  : 'b'
            const res = chess.resignGame(chatJid, resignColor)
            if (res) {
              await sendBoardImage(
                whatsapp,
                chess,
                res.state,
                formatMoveCaption(res.state, undefined, res.eloResult, ctx.prefix),
              )
            }
            return
          }

          if (sub === 'remis' || sub === 'draw' || sub === 'seri') {
            if (!sameJid(senderJid, active.whiteJid) && !sameJid(senderJid, active.blackJid)) {
              await ctx.reply(
                funError('Hanya pemain dalam pertandingan ini yang dapat menawarkan atau menerima remis.', 'Catur'),
              )
              return
            }
            if (active.isBotMatch) {
              await ctx.reply(funError('Bot tidak menerima tawaran remis.', 'Catur'))
              return
            }
            const callerColor =
              sameJid(active.whiteJid, active.blackJid)
                ? active.turn
                : sameJid(senderJid, active.whiteJid)
                  ? 'w'
                  : 'b'

            if (
              sameJid(active.whiteJid, active.blackJid) ||
              (active.drawOfferedBy && active.drawOfferedBy !== callerColor)
            ) {
              const res = chess.agreeDraw(chatJid)
              if (res) {
                await sendBoardImage(
                  whatsapp,
                  chess,
                  res.state,
                  formatMoveCaption(res.state, undefined, res.eloResult, ctx.prefix),
                )
              }
              return
            }

            active.drawOfferedBy = callerColor
            const otherJid = callerColor === 'w' ? active.blackJid : active.whiteJid
            const otherName = callerColor === 'w' ? active.blackName : active.whiteName
            await ctx.reply(
              frameFun('Tawaran Remis', `★ ${playerTag(senderJid, senderName)} menawarkan remis kepada ${playerTag(otherJid, otherName)}.\nKetik *${ctx.prefix}catur remis* untuk menerima seri.`),
              mentionOpts([senderJid, otherJid]),
            )
            return
          }

          // Treat args as move notation
          const expectedJid = active.turn === 'w' ? active.whiteJid : active.blackJid
          const expectedName = active.turn === 'w' ? active.whiteName : active.blackName
          if (!sameJid(senderJid, expectedJid)) {
            await ctx.reply(
              funError(`Giliran ${playerTag(expectedJid, expectedName)} (${active.turn === 'w' ? 'Putih' : 'Hitam'}).`, 'Catur'),
              mentionOpts([expectedJid]),
            )
            return
          }

          const moveStr = ctx.args.join(' ').trim()
          const result = chess.executeMove(chatJid, moveStr)
          if ('error' in result) {
            await ctx.reply(funError(result.error, 'Catur'), mentionOpts([senderJid]))
            return
          }

          await sendBoardImage(
            whatsapp,
            chess,
            result.state,
            formatMoveCaption(
              result.state,
              result.record?.san,
              result.eloResult,
              ctx.prefix,
            ),
          )

          if (!result.state.gameOver && result.state.isBotMatch) {
            await triggerBotTurnIfNeeded(whatsapp, chess, result.state, ctx.prefix, botDelayMs)
          }
        },
      })

      // 2. Standalone !review command
      context.commands.register({
        name: 'review',
        aliases: ['chessreview', 'analisiscatur'],
        description:
          'Analisis pertandingan catur selesai menjadi video MP4 lengkap evaluasi Stockfish 16 & 80 ECO Book',
        category: 'fun',
        menuOrder: 4,
        cooldownMs: 5000,
        handler: handleReviewRequest,
      })

      const handleLeaderboardRequest = async (ctx: CommandContext): Promise<void> => {
        await ctx.react('🏆')
        const category = resolveLeaderboardCategory(ctx.args)

        const topList = chess.getLeaderboard(10, category)
        const cardPng = await chess.renderLeaderboardCardPng(topList, category, whatsapp)
        const caption = formatChessLeaderboardCaption(topList, category, ctx.prefix)
        const mentions = mentionOpts(topList.map((x) => x.userJid))
        if (ctx.whatsapp.sendMedia) {
          await ctx.whatsapp.sendMedia(ctx.message.remoteJid, {
            kind: 'image',
            data: new Uint8Array(cardPng),
            mimeType: 'image/png',
            caption,
            mentions: mentions?.mentions,
          })
        } else {
          await ctx.reply(caption, mentions)
        }
      }

      // 3. Standalone !leaderboardchess [blitz|rapid|bullet] command
      context.commands.register({
        name: 'leaderboardchess',
        aliases: ['chesslb', 'caturlb', 'lbchess', 'topchess', 'rankcatur'],
        description: 'Tampilkan klasemen Top 10 pemain catur per kategori (Blitz / Rapid / Bullet)',
        category: 'fun',
        menuOrder: 5,
        cooldownMs: 3000,
        handler: handleLeaderboardRequest,
      })

      // 4. Standalone !elochess [@user] command (Visual 1000x667 AllyChess Profile Card + Official Caption)
      context.commands.register({
        name: 'elochess',
        aliases: ['chesselo', 'chessprofile', 'statscatur'],
        description: 'Cek kartu visual Multi-ELO (Bullet, Blitz, Rapid, Puzzle), #Ranking, dan trofi Bot Slayer',
        category: 'fun',
        menuOrder: 6,
        cooldownMs: 2000,
        handler: async (ctx) => {
          const targetRaw =
            ctx.message.mentionedJids?.[0] || ctx.message.quotedSenderJid || ctx.message.senderJid
          if (!targetRaw) return
          const targetJid = jidNormalizedUser(targetRaw)
          const fallbackName =
            sameJid(targetJid, ctx.message.senderJid ? jidNormalizedUser(ctx.message.senderJid) : '')
              ? ctx.message.pushName
              : undefined
          const displayName = displayNameFor(whatsapp, targetJid, fallbackName)
          await ctx.react('📊')
          const cardPng = await chess.renderProfileCardPng(targetJid, displayName, whatsapp)
          const caption = formatPlayerProfileCaption(chess, targetJid, displayName)
          const mentions = mentionOpts([targetJid])
          if (ctx.whatsapp.sendMedia) {
            await ctx.whatsapp.sendMedia(ctx.message.remoteJid, {
              kind: 'image',
              data: new Uint8Array(cardPng),
              mimeType: 'image/png',
              caption,
              mentions: mentions?.mentions,
            })
          } else {
            await ctx.reply(caption, mentions)
          }
        },
      })

      // 5. Seamless Direct-Move Listener for Active Players in Room
      context.events.on('message.received', async (message: CoreMessage) => {
        if (message.fromMe || !message.senderJid || !message.text) return
        const active = chess.getActiveGame(message.remoteJid)
        if (!active || active.gameOver) return

        const rawText = message.text.trim()
        const prefix =
          isGroupJid(message.remoteJid) && groupConfig
            ? groupConfig.resolvePrefix(message.remoteJid, context.config.commandPrefix)
            : context.config.commandPrefix

        if (rawText.startsWith(prefix) || rawText.startsWith(context.config.commandPrefix)) return

        const senderJid = jidNormalizedUser(message.senderJid)
        const expectedJid = active.turn === 'w' ? active.whiteJid : active.blackJid
        if (!sameJid(senderJid, expectedJid)) return

        const looksLikeChessMove =
          /^(O-O(-O)?|0-0(-0)?|[KQRBNPkqrbnp]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBNqrbn])?[+#!?]*|[a-h][1-8][\s\-:x]*[a-h][1-8][qrbnQRBN]?|(?:pion|kuda|gajah|menteri|ratu|benteng|raja)\s+[a-h1-8\s\-x]+)$/i.test(
            rawText,
          )
        if (!looksLikeChessMove) return

        const result = chess.executeMove(message.remoteJid, rawText)
        if ('error' in result) {
          if (message.quotedMessageId || /^[a-h][1-8][\s\-]*[a-h][1-8]$/i.test(rawText)) {
            await whatsapp.sendText(message.remoteJid, funError(result.error, 'Catur'), mentionOpts([senderJid]))
          }
          return
        }

        await sendBoardImage(
          whatsapp,
          chess,
          result.state,
          formatMoveCaption(result.state, result.record?.san, result.eloResult, prefix),
        )

        if (!result.state.gameOver && result.state.isBotMatch) {
          await triggerBotTurnIfNeeded(whatsapp, chess, result.state, prefix, botDelayMs)
        }
      })
    },
  }
}
