import { randomInt } from 'node:crypto'
import type { RedisService } from '../redis.js'
import { digest, json, LookupMiss, requiredText } from './lookup-http.js'

interface Question {
  question: string
  choices: string[]
  answer: string
}

interface TriviaBatch {
  response_code: number
  results: { question: string, correct_answer: string, incorrect_answers: string[] }[]
}

const stockKey = 'kuis:stock'
const lockKey = 'kuis:stock:lock'

async function refill(redis: RedisService): Promise<Question[]> {
  // OpenTDB allows one request per IP per five seconds, including failed requests.
  if (!await redis.rememberOnce('kuis', 'refill', 6)) throw new Error('Cooldown')
  const batch = await json<TriviaBatch>('https://opentdb.com/api.php?amount=20&type=multiple&encode=url3986')
  if (batch.response_code === 1) throw new LookupMiss()
  // Token errors (3/4) and rate limits (5) must not cause immediate retries.
  if (batch.response_code !== 0) throw new Error('Trivia unavailable')
  if (!batch.results.length) throw new LookupMiss()
  return batch.results.slice(0, 20).map(item => {
    const question = decodeURIComponent(requiredText(item.question, 1200))
    const choices = [item.correct_answer, ...item.incorrect_answers].map(raw =>
      requiredText(decodeURIComponent(requiredText(raw, 500)), 150))
    if (choices.length !== 4 || new Set(choices).size !== 4) throw new Error('Invalid choices')
    const correct = choices[0]
    for (let i = choices.length - 1; i > 0; i--) {
      const j = randomInt(i + 1)
      ;[choices[i], choices[j]] = [choices[j], choices[i]]
    }
    return { question: requiredText(question, 500), choices, answer: 'ABCD'[choices.indexOf(correct)] }
  })
}

async function takeQuestion(redis: RedisService) {
  const lock = await redis.acquireLock(lockKey, 15)
  if (!lock.acquired || !lock.token) throw new Error('Stock busy')
  try {
    let stock = await redis.get<Question[]>(stockKey)
    if (!stock?.length) stock = await refill(redis)
    const [next, ...remaining] = stock
    if (!await redis.set(stockKey, remaining, 6 * 3600)) throw new Error('Stock unavailable')
    return next
  } finally {
    await redis.releaseLock(lockKey, lock.token)
  }
}

export async function playTrivia(redis: RedisService | undefined, chat: string, player: string, choice: string) {
  if (!redis || !player) throw new Error('Trivia unavailable')
  const key = 'kuis:player:' + digest(chat + '/' + player)
  const lock = await redis.acquireLock(key + ':lock', 20)
  if (!lock.acquired || !lock.token) throw new Error('Quiz busy')
  try {
    const active = await redis.get<Question>(key)
    if (choice) {
      if (!active) return { status: 'expired' } as const
      if (!await redis.del(key)) throw new Error('Answer unavailable')
      return { status: 'answered', correct: choice === active.answer, answer: active.answer } as const
    }
    const next = active ?? await takeQuestion(redis)
    if (!active && !await redis.set(key, next, 120)) throw new Error('Quiz unavailable')
    return { status: 'open', question: next.question, choices: next.choices } as const
  } finally {
    await redis.releaseLock(key + ':lock', lock.token)
  }
}
