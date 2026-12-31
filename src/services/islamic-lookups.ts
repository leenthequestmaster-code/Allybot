import { CITY_ALIASES } from './sholat-offline.js'
import { randomInt } from 'node:crypto'
import type { RedisService } from '../redis.js'
import { cached, DAY, json, LookupMiss, requiredText } from './lookup-http.js'

interface Verse {
  number: number
  numberInSurah: number
  surah: { number: number, englishName: string }
  edition: { identifier: string }
  text: string
}

export async function lookupVerse(redis: RedisService | undefined, input: string) {
  const reference = input || String(randomInt(1, 6237))
  return cached(redis, 'ayat:v1', reference, 30 * DAY, async () => {
    const url = 'https://api.alquran.cloud/v1/ayah/' + reference + '/editions/quran-uthmani,id.indonesian'
    const { code, data } = await json<{ code: number, data: Verse[] }>(url)
    if (code === 404) throw new LookupMiss()
    if (code !== 200 || !Array.isArray(data)) throw new Error('Invalid verse response')
    const arabic = data.find(v => v.edition.identifier === 'quran-uthmani')
    const translation = data.find(v => v.edition.identifier === 'id.indonesian')
    if (!arabic || !translation) throw new Error('Missing edition')
    const address = arabic.surah.number + ':' + arabic.numberInSurah
    if (!Number.isInteger(arabic.surah.number) || !Number.isInteger(arabic.numberInSurah) ||
        !Number.isInteger(arabic.number) || (input ? address : String(arabic.number)) !== reference ||
        translation.number !== arabic.number || translation.surah.number !== arabic.surah.number ||
        translation.numberInSurah !== arabic.numberInSurah) throw new Error('Verse mismatch')
    return {
      address, name: requiredText(arabic.surah.englishName),
      arabic: requiredText(arabic.text, 4000), translation: requiredText(translation.text, 4000),
    }
  })
}

interface PrayerResponse {
  code: number
  data: {
    meta: { timezone: string, method: { id: number } }
    date: { gregorian: { date: string } }
    timings: Record<string, string>
  }
}

function dateInZone(now: Date, timeZone: string) {
  return now.toLocaleDateString('en-GB', { timeZone }).replaceAll('/', '-')
}

export async function todaysPrayers(redis: RedisService | undefined, city: string, now = new Date()) {
  if (city.length > 80 || !/^[\p{L}][\p{L} .,'-]*$/u.test(city)) throw new LookupMiss()
  const alias = city.toLowerCase().replace(/^(?:kota|kabupaten|kab\.?)\s+/, '').trim()
  if (Object.hasOwn(CITY_ALIASES, alias)) city = CITY_ALIASES[alias]
  const localDate = (zone: string) => dateInZone(now, zone)
  // Indonesia spans three zones. Split cache entries whenever any zone crosses midnight.
  const dates = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'].map(localDate)
  return cached(redis, 'sholat:20', city.toLowerCase() + dates.join('/'), DAY, async () => {
    let date = dates[0]
    const params = new URLSearchParams({ city, country: 'Indonesia', method: '20' })
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = 'https://api.aladhan.com/v1/timingsByCity/' + date + '?' + params
      const { code, data } = await json<PrayerResponse>(url)
      if (code !== 200 || data.meta.method.id !== 20 || data.date.gregorian.date !== date) {
        throw new Error('Invalid prayer schedule')
      }
      const zone = requiredText(data.meta.timezone)
      if (!['Asia/Jakarta', 'Asia/Pontianak', 'Asia/Makassar', 'Asia/Jayapura'].includes(zone)) {
        throw new LookupMiss()
      }
      if (date !== localDate(zone)) {
        date = localDate(zone)
        continue
      }
      const times = ['Imsak', 'Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'].map(key => {
        const time = requiredText(data.timings[key])
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Invalid prayer time')
        return time
      })
      return { date, zone, times }
    }
    throw new Error('Prayer date mismatch')
  })
}
