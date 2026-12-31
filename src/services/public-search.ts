import { z } from 'zod'
import type { RedisService } from '../redis.js'
import { lookup } from './public-api.js'

const text = z.string().trim().min(1).max(500)
const quake = z.object({
  features: z.array(z.object({
    properties: z.object({
      mag: z.number(),
      place: text,
      time: z.int().positive().max(8.64e15),
    }),
    geometry: z.object({
      coordinates: z.tuple([z.number().min(94).max(142), z.number().min(-12).max(7), z.number()]),
    }),
  })).nonempty(),
})

export const quakeNotice = 'Sumber: USGS. Ini bukan informasi resmi BMKG. Cek BMKG untuk peringatan resmi gempa dan tsunami: https://www.bmkg.go.id/'

async function gempa(redis?: RedisService) {
  const params = new URLSearchParams({
    format: 'geojson', eventtype: 'earthquake', orderby: 'time', limit: '1',
    minlatitude: '-12', maxlatitude: '7', minlongitude: '94', maxlongitude: '142',
  })
  const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`
  const { features } = await lookup(redis, url, 60, quake)
  const { mag, place, time } = features[0].properties
  const [lon, lat, depth] = features[0].geometry.coordinates
  const date = new Date(time).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
  return `*M${mag}* • ${place}\n${date} WIB\nKoordinat: ${lat}, ${lon}\nKedalaman: ${depth} km\n\n${quakeNotice}`
}

const books = z.object({
  docs: z.array(z.object({
    title: text,
    author_name: z.array(text).optional(),
    first_publish_year: z.int().optional(),
    key: z.string().regex(/^\/works\/OL\d+W$/).optional(),
    cover_i: z.int().positive().optional(),
  })).nonempty(),
})

async function buku(redis: RedisService | undefined, query: string) {
  const params = new URLSearchParams({
    q: query, limit: '1', fields: 'title,author_name,first_publish_year,key,cover_i',
  })
  const { docs } = await lookup(redis, `https://openlibrary.org/search.json?${params}`, 3600, books)
  const book = docs[0]
  const lines = [
    `*${book.title}*`,
    `Penulis: ${book.author_name?.join(', ') || 'Tidak tercantum'}`,
    `Tahun terbit: ${book.first_publish_year ?? 'Tidak tercantum'}`,
  ]
  if (book.key) lines.push(`https://openlibrary.org${book.key}`)
  if (book.cover_i) lines.push(`Sampul: https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg`)
  return lines.join('\n')
}

const songs = z.object({
  results: z.array(z.object({
    trackName: text,
    artistName: text,
    previewUrl: z.url({ protocol: /^https?$/ }).optional(),
  })).nonempty(),
})

async function lagu(redis: RedisService | undefined, query: string) {
  const params = new URLSearchParams({ term: query, entity: 'song', country: 'ID', limit: '1' })
  const { results } = await lookup(redis, `https://itunes.apple.com/search?${params}`, 900, songs)
  const { trackName, artistName, previewUrl } = results[0]
  const preview = previewUrl ? `Cuplikan 30 detik: ${previewUrl}` : 'Cuplikan tidak tersedia.'
  return `*${trackName}* — ${artistName}\n${preview}`
}

async function nasihat(redis?: RedisService) {
  const schema = z.object({ slip: z.object({ advice: text }) })
  const { slip } = await lookup(redis, 'https://api.adviceslip.com/advice', 10, schema)
  return slip.advice
}

// REST Countries retired the anonymous endpoints. v5 requires a key.
// Use the project's public v4 JSON and share one compact cache across queries.
const countries = z.array(z.object({
  name: z.object({ common: text, official: text }),
  cca2: text,
  cca3: text,
  capital: z.array(text),
  region: text,
  population: z.int().nonnegative(),
})).nonempty()

async function negara(redis: RedisService | undefined, query: string) {
  const url = 'https://gitlab.com/restcountries/restcountries/-/raw/master/src/main/resources/countriesV4.json'
  const data = await lookup(redis, url, 86_400, countries)
  const term = query.toLowerCase()
  const country = data.find(c =>
    [c.name.common, c.name.official, c.cca2, c.cca3].some(name => name.toLowerCase() === term),
  ) ?? data.find(c => c.name.common.toLowerCase().includes(term))
  if (!country) return null
  return [
    `*${country.name.common}* (${country.cca2})`,
    `Ibu kota: ${country.capital.join(', ') || 'Tidak tercantum'}`,
    `Kawasan: ${country.region}`,
    `Penduduk: ${country.population.toLocaleString('id-ID')}`,
  ].join('\n')
}

export const publicSearch = { gempa, buku, lagu, nasihat, negara }
