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
