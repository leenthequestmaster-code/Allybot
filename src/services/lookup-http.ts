import { createHash } from 'node:crypto'
import type { RedisService } from '../redis.js'
import { boundedBuffer, boundedText, MAX_JSON_BYTES } from './downloader/safe-fetch.js'

export const TIMEOUT_MS = 4_000
export const DAY = 86_400

export class LookupMiss extends Error {}

export function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export async function cached<T>(redis: RedisService | undefined, namespace: string, input: string | Buffer,
  ttl: number, load: () => Promise<T>): Promise<T> {
  const key = digest(input)
  const hit = await redis?.cacheGet<T>(namespace, key)
  if (hit !== undefined) return hit
  const value = await load()
  await redis?.cacheSet(namespace, key, value, ttl)
  return value
}

async function request(url: string, body?: FormData): Promise<Response> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404) throw new LookupMiss()
    throw new Error('HTTP ' + response.status)
  }
  return response
}

export async function json<T>(url: string, body?: FormData): Promise<T> {
  return JSON.parse(await boundedText(await request(url, body), MAX_JSON_BYTES))
}

export async function png(url: string): Promise<string> {
  const bytes = await boundedBuffer(await request(url), 512 * 1024)
  if (!isPng(bytes)) throw new Error('Invalid PNG')
  return bytes.toString('base64')
}

export function isPng(bytes: Buffer): boolean {
  return bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
}

export function requiredText(value: unknown, max = 100): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid text')
  return value.trim()
}
