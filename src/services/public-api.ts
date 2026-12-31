import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { RedisService } from '../redis.js'
import { boundedBuffer } from './downloader/safe-fetch.js'

export async function requestJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5_000),
    redirect: 'error',
    headers: {
      'User-Agent': 'Allybot/0.1 (WhatsApp information bot; https://github.com/leenthequestmaster-code/Allybot)',
      Accept: 'application/json',
    },
  })
  if (!response.ok) throw new Error('Public API request failed')
  const bytes = await boundedBuffer(response, 1024 * 1024)
  return JSON.parse(bytes.toString('utf8'))
}

// Only cache validated, read-only responses. Keep search terms out of Redis keys.
export async function lookup<T>(
  redis: RedisService | undefined,
  url: string,
  ttl: number,
  schema: z.ZodType<T>,
): Promise<T> {
  const key = 'public-api:v1:' + createHash('sha256').update(url).digest('hex')
  const cached = await redis?.get(key)
  if (cached != null) {
    const parsed = schema.safeParse(cached)
    if (parsed.success) return parsed.data
  }
  const data = schema.parse(await requestJson(url))
  await redis?.set(key, data, ttl)
  return data
}
