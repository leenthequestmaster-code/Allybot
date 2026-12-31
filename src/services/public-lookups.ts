import type { RedisService } from '../redis.js'
import { cached, DAY, json, LookupMiss, png, requiredText } from './lookup-http.js'

interface Pokemon {
  id: number
  name: string
  types: { type: { name: string } }[]
  abilities: { ability: { name: string } }[]
  stats: { stat: { name: string }, base_stat: number }[]
  sprites: { front_default: string | null }
}

type Cache = RedisService | undefined

export async function pokemon(redis: Cache, query: string) {
  return cached(redis, 'pokeapi', query, 30 * DAY, async () => {
    const data = await json<Pokemon>('https://pokeapi.co/api/v2/pokemon/' + encodeURIComponent(query))
    if (!Number.isSafeInteger(data.id) || !data.types.length || !data.abilities.length || !data.stats.length) {
      throw new Error('Missing Pokémon details')
    }
    const stats = data.stats.slice(0, 6).map(({ stat, base_stat }) => {
      if (!Number.isInteger(base_stat)) throw new Error('Invalid stat')
      return requiredText(stat.name, 25) + ' ' + base_stat
    })
    const sprite = data.sprites?.front_default
    const spriteUrl = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/' + data.id + '.png'
    return {
      name: requiredText(data.name), id: data.id,
      types: data.types.slice(0, 2).map(item => requiredText(item.type.name, 30)),
      abilities: data.abilities.slice(0, 4).map(item => requiredText(item.ability.name, 40)),
      stats, sprite: sprite === spriteUrl ? spriteUrl : undefined,
    }
  })
}

export function pokemonSprite(redis: Cache, url: string) {
  return cached(redis, 'pokeapi:sprite', url, 30 * DAY, () => png(url))
}

interface Show {
  id: number
  name: string
  status: string
  premiered: string | null
  genres: string[]
  summary: string | null
}

export function series(redis: Cache, query: string) {
  return cached(redis, 'tvmaze', query.toLowerCase(), 3600, async () => {
    const show = await json<Show>('https://api.tvmaze.com/singlesearch/shows?q=' + encodeURIComponent(query))
    if (!Number.isSafeInteger(show.id)) throw new Error('Invalid show')
    return {
      name: requiredText(show.name, 200), status: requiredText(show.status),
      premiere: show.premiered && requiredText(show.premiered, 10),
      genres: show.genres.slice(0, 5).map(genre => requiredText(genre, 40)),
      summary: show.summary?.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&').trim().slice(0, 600),
      url: 'https://www.tvmaze.com/shows/' + show.id,
    }
  })
}

interface Entry {
  meanings: { partOfSpeech: string, definitions: { definition: string }[] }[]
  license?: { name: string }
}

export function definition(redis: Cache, word: string) {
  return cached(redis, 'dictionary:en', word, 7 * DAY, async () => {
    const entries = await json<Entry[]>('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word))
    if (!Array.isArray(entries)) throw new Error('Invalid dictionary response')
    const entry = entries[0]
    const meaning = entry?.meanings[0]
    if (!meaning?.definitions.length) throw new LookupMiss()
    return {
      part: requiredText(meaning.partOfSpeech, 40),
      text: requiredText(meaning.definitions[0].definition, 2000).slice(0, 800),
      license: entry.license && requiredText(entry.license.name),
    }
  })
}

// DiceBear publishes both styles under CC0 1.0.
export const avatarStyles = ['identicon', 'initials'] as const

export function avatar(redis: Cache, seed: string, style: string) {
  if (!avatarStyles.some(allowed => allowed === style)) throw new LookupMiss()
  const params = new URLSearchParams({ seed, size: '256' })
  const url = 'https://api.dicebear.com/11.x/' + style + '/png?' + params
  return cached(redis, 'dicebear', url, 7 * DAY, () => png(url))
}

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { boundedBuffer } from './downloader/safe-fetch.js'

export const LOOKUP_TIMEOUT_MS = 5_000
export const REACTIONS = ['hug', 'wave', 'pat', 'smile', 'laugh', 'cry', 'dance', 'highfive']

async function request(url: string, init: RequestInit = {}, fetchFn = fetch) {
  const response = await fetchFn(url, {
    ...init,
    headers: { 'User-Agent': 'Allybot/0.1 (WhatsApp bot)', ...init.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error('Lookup failed')
  return response
}

const MAX_JSON_BYTES = 1024 * 1024
async function boundedJson(response: Response): Promise<any> {
  const bytes = await boundedBuffer(response, MAX_JSON_BYTES)
  return JSON.parse(bytes.toString('utf8'))
}

// Cache only validated fields. A missing or unavailable Redis never blocks a lookup.
async function lookup<T>(url: string, schema: z.ZodType<T>, redis: RedisService | undefined, ttl: number, fetchFn = fetch) {
  const key = 'lookup:v1:' + createHash('sha256').update(url).digest('hex')
  if (redis?.isEnabled) {
    const cached = schema.safeParse(await redis.get(key).catch(() => null))
    if (cached.success) return cached.data
  }
  const response = await request(url, {}, fetchFn)
  const data = schema.parse(await boundedJson(response))
  if (redis?.isEnabled) await redis.set(key, data, ttl).catch(() => false)
  return data
}

const text = z.string().trim().min(1)
const locationSchema = z.object({
  name: text, country: text.optional(), latitude: z.number(), longitude: z.number(),
})
const geocoding = z.object({
  results: z.array(locationSchema).optional(),
  generationtime_ms: z.number().optional(),
  error: z.literal(false).optional(),
}).refine(data => data.results !== undefined || data.generationtime_ms !== undefined)

export async function weather(city: string, redis?: RedisService) {
  const geo = await lookup(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=id&format=json`,
    geocoding, redis, 86_400,
  )
  const loc = geo.results?.[0]
  if (!loc) return
  const forecast = await lookup(
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current_weather=true&timezone=auto`,
    z.object({ current_weather: z.object({
      weathercode: z.number(), temperature: z.number(), windspeed: z.number(), time: text,
    }) }), redis, 600,
  )
  return { loc, cur: forecast.current_weather }
}

export async function exchangeRates(base: string, redis?: RedisService, fetchFn = fetch) {
  if (!/^[A-Z]{3}$/.test(base)) throw new Error('Invalid currency base')
  const result = await lookup(
    `https://api.frankfurter.dev/v2/rates?base=${encodeURIComponent(base)}`,
    z.array(z.object({
      base: z.literal(base), quote: text, rate: z.number().positive(),
    })).min(1), redis, 3600, fetchFn,
  )
  const rates = Object.fromEntries(result.map(row => [row.quote, row.rate]))
  rates[base] = 1
  return rates
}

export async function anime(query: string, redis?: RedisService) {
  const result = await lookup(
    `https://api.jikan.moe/v4/anime?sfw=true&limit=1&q=${encodeURIComponent(query)}`,
    z.object({ data: z.array(z.object({
      title: text, episodes: z.number().nullish(), score: z.number().nullish(), status: text.nullish(),
    })) }), redis, 3600,
  )
  return result.data[0]
}

export async function holidays(year: string, redis?: RedisService) {
  if (!/^\d{4}$/.test(year)) throw new Error('Invalid year')
  const days = await lookup(
    `https://date.nager.at/api/v3/PublicHolidays/${encodeURIComponent(year)}/ID`,
    z.array(z.object({
      date: z.iso.date().refine(date => date.startsWith(year + '-')),
      countryCode: z.literal('ID'), localName: text, types: z.array(text),
    })), redis, 86_400,
  )
  return days.filter(day => day.types.includes('Public'))
}

export function deals(query: string, redis?: RedisService) {
  return lookup(
    `https://www.cheapshark.com/api/1.0/deals?onSale=1&pageSize=5&title=${encodeURIComponent(query)}`,
    z.array(z.object({ title: text, salePrice: z.string().regex(/^\d+(\.\d+)?$/), dealID: text })),
    redis, 900,
  )
}

export async function joke() {
  const response = await request('https://v2.jokeapi.dev/joke/Any?safe-mode&blacklistFlags=nsfw,religious,political,racist,sexist,explicit')
  const data = z.object({
    error: z.literal(false), safe: z.literal(true), flags: z.record(z.string(), z.literal(false)),
  }).passthrough().parse(await boundedJson(response))
  if (data.type === 'single') return text.parse(data.joke)
  if (data.type === 'twopart') return [text.parse(data.setup), text.parse(data.delivery)].join('\n')
  throw new Error('Unknown joke format')
}

export async function reaction(category: string) {
  if (!REACTIONS.includes(category)) throw new Error('Unknown reaction')
  const endpoint = `https://nekos.best/api/v2/${category}`
  const response = await request(endpoint)
  const { results } = z.object({ results: z.array(z.object({ url: text })).min(1) }).parse(await boundedJson(response))
  const url = new URL(results[0].url)
  if (!url.href.startsWith(endpoint + '/') || !url.pathname.endsWith('.gif')) throw new Error('Unexpected GIF location')
  const gif = await boundedBuffer(await request(url.href), 8 * 1024 * 1024)
  if (!/^GIF8[79]a/.test(gif.toString('ascii', 0, 6))) throw new Error('Invalid GIF')
  return gif
}

export async function traceScreenshot(bytes: Uint8Array, mimeType: string) {
  const response = await request('https://api.trace.moe/search?anilistInfo', {
    method: 'POST', body: new Uint8Array(bytes), headers: { 'Content-Type': mimeType },
  })
  const data = z.object({
    error: z.literal('').optional(),
    result: z.array(z.object({
      anilist: z.object({
        isAdult: z.boolean(),
        title: z.object({ romaji: text.nullish(), english: text.nullish(), native: text.nullish() }),
      }),
      episode: z.union([z.number(), text, z.array(z.number())]).nullish(),
      similarity: z.number().min(0).max(1),
    })),
  }).parse(await boundedJson(response))
  const match = data.result[0]
  if (!match || match.similarity < 0.9 || match.anilist.isAdult) return
  const titles = match.anilist.title
  return { title: text.parse(titles.romaji ?? titles.english ?? titles.native), episode: match.episode, similarity: match.similarity }
}
