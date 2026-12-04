/**
 * Image generation service — dipindah murni dari src/ai-handler.ts (F1, SRP).
 *
 * Berisi generateImageWithAi + cleanImagePrompt + type terkait, tanpa perubahan
 * perilaku. ai-handler.ts kini hanya chat + vision.
 */
import { generateFlowImage } from './flow-image-service.js'
import { AI_BASE_URL, AiHandlerError } from '../ai-handler.js'

export interface GenerateImageOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly model?: string
  readonly timeoutMs?: number
  readonly imageBuffer?: Buffer
  readonly imageBuffers?: readonly Buffer[]
  readonly negativePrompt?: string
}

export interface GeneratedImageResult {
  readonly buffer: Buffer
  readonly mimeType: string
  readonly source: 'flow-nano-banana' | '9router-gemini'
  readonly images?: readonly { readonly buffer: Buffer; readonly mimeType: string }[]
}

export function cleanImagePrompt(raw: string): string {
  let p = raw.trim()

  // 1. Strip WhatsApp mentions e.g. @628... or @2688484...
  p = p.replace(/@\d+(?::\d+)?(?:@s\.whatsapp\.net|@lid)?/g, ' ')

  // 2. Strip bot names & conversational particles
  const noiseRegex =
    /\b(?:chlona|allybot|ally|bot|dong|ya|tolong|coba|nih|sih|deh|kan|aja|saja|menurut\s+imajinasi\s+(?:kamu|mu)?|imajinasimu|imajinasi\s+kamu|bikinin|bikin(?:kan)?|buat(?:in|kan)?|gambarin|gambar(?:in|kan)?|lukis(?:in|kan)?|generate\s+image|foto|picture|t2i|text2img)\b/gi
  p = p.replace(noiseRegex, ' ')

  // 3. Collapse punctuation & extra whitespace
  p = p.replace(/[!?,.:;~#*_]/g, ' ').replace(/\s+/g, ' ').trim()

  // 4. Special handling for Allyssea
  if (/^allyssea$/i.test(p) || p.length === 0) {
    p = 'Allyssea fantasy kingdom landscape with magnificent castles, glowing crystal towers, lush enchanted forests, vibrant skies, highly detailed cinematic digital art'
  } else if (p.toLowerCase().includes('allyssea')) {
    p = p.replace(/\ballyssea\b/gi, 'Allyssea enchanted fantasy kingdom')
  }

  // 5. Expand single person/subject names for better photorealism
  if (/^prabowo(?:\s+subianto)?$/i.test(p)) {
    p = 'Prabowo Subianto in a dark formal suit, smiling, realistic detailed photographic portrait, professional studio lighting'
  }

  return p
}

export async function generateImageWithAi(
  prompt: string,
  options: GenerateImageOptions & { readonly flowEnabled?: boolean; readonly flowCookiesPath?: string } = {},
): Promise<GeneratedImageResult> {
  const rawPrompt = prompt.trim()
  if (!rawPrompt) throw new AiHandlerError('invalid_input', 'Prompt gambar tidak boleh kosong.')

  const cleanPrompt = cleanImagePrompt(rawPrompt)
  const effectivePrompt = options.negativePrompt ? `${cleanPrompt}. Avoid: ${options.negativePrompt}` : cleanPrompt
  const timeoutMs = options.timeoutMs ?? 120_000

  // 1. Primary: Google Flow (Nano Banana 2.1) — supports T2I, I2I, and multi-image output
  if (options.flowEnabled !== false) {
    try {
      const flowResult = await generateFlowImage({
        prompt: effectivePrompt,
        imageBuffer: options.imageBuffer,
        imageBuffers: options.imageBuffers,
        cookiesPath: options.flowCookiesPath,
        timeoutMs: Math.min(timeoutMs, 90_000),
      })
      if (flowResult.images.length > 0) {
        return {
          buffer: flowResult.images[0].buffer,
          mimeType: flowResult.images[0].mimeType,
          source: 'flow-nano-banana',
          images: flowResult.images,
        }
      }
    } catch (flowErr) {
      console.warn('[ai-handler] Flow Nano Banana primary failed, falling back to 9Router:', flowErr instanceof Error ? flowErr.message : 'UnknownError')
    }
  }

  // 2. Fallback: 9Router / OpenAI-compatible /images/generations endpoint
  const apiKey = (options.apiKey ?? process.env.AI_API_KEY)?.trim()
  const baseUrl = options.baseUrl ?? process.env.AI_BASE_URL ?? AI_BASE_URL
  const model = options.model ?? process.env.AI_IMAGE_MODEL ?? 'ag/gemini-3.1-flash-image'

  if (apiKey && baseUrl) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()

      const endpoint = `${baseUrl.replace(/\/+$/, '')}/images/generations`
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt: effectivePrompt,
          n: 1,
          size: 'auto',
          quality: 'auto',
          background: 'auto',
          image_detail: 'high',
          output_format: 'png',
        }),
      })
      clearTimeout(timer)

      if (res.ok) {
        const data: any = await res.json()
        const b64 = data.data?.[0]?.b64_json
        if (typeof b64 === 'string' && b64.length > 500) {
          const buf = Buffer.from(b64, 'base64')
          return {
            buffer: buf,
            mimeType: 'image/png',
            source: '9router-gemini',
            images: [{ buffer: buf, mimeType: 'image/png' }],
          }
        }
        const imgUrl = data.data?.[0]?.url
        if (typeof imgUrl === 'string' && imgUrl.startsWith('http')) {
          const dlRes = await fetch(imgUrl, { signal: AbortSignal.timeout(20_000) })
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer())
            return {
              buffer: buf,
              mimeType: 'image/png',
              source: '9router-gemini',
              images: [{ buffer: buf, mimeType: 'image/png' }],
            }
          }
        }
      }
    } catch (err) {
      throw new AiHandlerError('provider_unavailable', `Gagal menghasilkan gambar: ${String(err)}`)
    }
  }

  throw new AiHandlerError('provider_unavailable', 'Layanan generate gambar sedang sibuk atau timeout. Coba ulangi sebentar lagi ya~')
}
