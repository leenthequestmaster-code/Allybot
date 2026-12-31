import type { RedisService } from '../redis.js'
import { boundedBuffer, safeFetch } from './downloader/safe-fetch.js'
import { cached, isPng, json, LookupMiss, png, TIMEOUT_MS } from './lookup-http.js'

const api = 'https://api.qrserver.com/v1/'
export const QR_MAX_BYTES = 1024 * 1024 - 1

export function createQr(redis: RedisService | undefined, text: string) {
  const params = new URLSearchParams({ data: text, size: '512x512', ecc: 'M', qzone: '4' })
  return cached(redis, 'goqr:create', text, 300, () => png(api + 'create-qr-code/?' + params))
}

export async function downloadQr(url: string) {
  const response = await safeFetch(url, {}, { timeoutMs: TIMEOUT_MS, maxBytes: QR_MAX_BYTES })
  if (response.status === 404) throw new LookupMiss()
  if (!response.ok) throw new Error('Image unavailable')
  return boundedBuffer(response, QR_MAX_BYTES)
}

interface Scan {
  symbol: { data: string | null, error: string | null }[]
}

export async function decodeQr(redis: RedisService | undefined, bytes: Buffer) {
  if (!bytes.length || bytes.length > QR_MAX_BYTES) throw new Error('Invalid image size')
  let extension: string
  if (isPng(bytes)) extension = 'png'
  else if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) extension = 'jpeg'
  else if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())) extension = 'gif'
  else throw new Error('Invalid image format')

  return cached(redis, 'goqr:read', bytes, 300, async () => {
    const body = new FormData()
    body.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/' + extension }), 'qr.' + extension)
    const data = await json<Scan[]>(api + 'read-qr-code/', body)
    if (!Array.isArray(data)) throw new Error('Invalid scan')
    const symbol = data[0]?.symbol[0]
    if (!symbol || /could not find|no qr code/i.test(symbol.error ?? '')) throw new LookupMiss()
    if (symbol.error) throw new Error('Scan failed')
    if (typeof symbol.data !== 'string' || !symbol.data.length || symbol.data.length > 3000) {
      throw new Error('Invalid QR payload')
    }
    return symbol.data
  })
}
