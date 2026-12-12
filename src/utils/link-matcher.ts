export interface LinkEvaluationResult {
  readonly hasLinks: boolean
  readonly hasForbiddenLinks: boolean
  readonly detectedLinks: readonly string[]
  readonly forbiddenLinks: readonly string[]
  readonly whitelistedLinks: readonly string[]
}

const COMMON_TLDS =
  '(?:com|net|org|id|xyz|site|me|info|top|online|vip|app|dev|cc|co|io|biz|club|store|shop|pro|asia|tech|gg|link|click|live|fun|icu|sbs|cfd|lol|win|bet|casino|loan|credit|finance|money|cash|gold|game|games|play|tv|fm|am|fm|la|ly|gl|gd|gy|ae|st|vc|sh|bio|ai|to|be|de|page|codes|menu)'

const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u2060\uFEFF\u00AD]/g

// Domain berisiko tinggi: obfuscasi spasi/titik hanya dinormalisasi untuk
// domain ini agar teks biasa ("jam 3 . 30", "dll . co") tidak kena.
const RISKY_DOMAINS = [
  'chat.whatsapp.com',
  'whatsapp.com',
  'wa.me',
  't.me',
  'telegram.me',
  'telegram.org',
  'discord.gg',
  'discord.com',
  'discordapp.com',
]

function normalizeRiskyObfuscation(text: string): string {
  let result = text
  for (const domain of RISKY_DOMAINS) {
    const parts = domain.split('.')
    const pattern = new RegExp(
      parts
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join(String.raw`\s*(?:\.|\[\.\]|\(dot\)|\[dot\]|dot)\s*`),
      'gi',
    )
    result = result.replace(pattern, domain)
  }
  return result
}

export function cleanObfuscatedDots(text: string): string {
  if (!text) return ''
  let result = text.normalize('NFKC').replace(ZERO_WIDTH_REGEX, '')
  result = result.replace(/\bhxxps?:\/\//gi, (m) => m.toLowerCase().replace('hxxp', 'http'))
  result = normalizeRiskyObfuscation(result)
  result = result.replace(/([a-zA-Z0-9-])\s*(?:\[\.\]|\(dot\)|\[dot\])\s*([a-zA-Z0-9-])/gi, '$1.$2')
  return result
}

const PROTOCOL_URL_REGEX = /(?:(?:https?|ftp):\/\/|www\.)[^\s<>]+/gi
const IP_URL_REGEX = /(?:https?:\/\/)?\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?(?:\/[^\s<>]*)?/gi
const SHORTLINK_REGEX =
  /(?:wa\.me|t\.me|telegram\.me|chat\.whatsapp\.com|whatsapp\.com\/channel|bit\.ly|s\.id|tinyurl\.com|linktr\.ee|discord\.gg|discord\.com\/invite|rebrand\.ly|cutt\.ly|shorturl\.at|rb\.gy|is\.gd|v\.gd|adf\.ly|shorte\.st|ouo\.io|beacons\.ai|bio\.link|taplink\.cc|lnk\.bio|solo\.to)\/[^\s<>]+/gi
const DOMAIN_TLD_REGEX = new RegExp(
  String.raw`\b[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.` +
    COMMON_TLDS +
    String.raw`(?:\/[^\s<>]*)?`,
  'gi',
)
const WA_CHANNEL_REGEX = /^(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/[a-zA-Z0-9_-]+/i

function cleanPunctuation(url: string): string {
  return url.replace(/[.,;!?)\\]]+$/, '')
}

function isPlausibleIp(candidate: string): boolean {
  const host = candidate.replace(/^https?:\/\//i, '').split(/[/:]/)[0] ?? ''
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const hasProtocol = /^https?:\/\//i.test(candidate)
  const hasPathOrPort = /[/:]/.test(candidate.replace(/^https?:\/\//i, ''))
  if (!hasProtocol && !hasPathOrPort) return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

export function extractUrls(text: string): string[] {
  if (!text) return []
  const cleaned = cleanObfuscatedDots(text)
  const rawMatches = new Set<string>()
  for (const regex of [PROTOCOL_URL_REGEX, SHORTLINK_REGEX, DOMAIN_TLD_REGEX]) {
    const matches = cleaned.match(regex)
    if (matches) {
      for (const m of matches) {
        const trimmed = cleanPunctuation(m.trim())
        if (trimmed) rawMatches.add(trimmed)
      }
    }
  }
  const ipMatches = cleaned.match(IP_URL_REGEX)
  if (ipMatches) {
    for (const m of ipMatches) {
      const trimmed = cleanPunctuation(m.trim())
      if (trimmed && isPlausibleIp(trimmed)) rawMatches.add(trimmed)
    }
  }
  const sorted = [...rawMatches].sort((a, b) => b.length - a.length)
  const result: string[] = []
  for (const item of sorted) {
    if (!result.some((existing) => existing.includes(item))) result.push(item)
  }
  return result
}

export function isWhatsAppChannelLink(url: string): boolean {
  if (!url) return false
  return WA_CHANNEL_REGEX.test(cleanObfuscatedDots(url))
}

export function extractGroupInviteCode(url: string): string | undefined {
  if (!url) return undefined
  const match = /(?:chat\.whatsapp\.com\/(?:invite\/)?)([a-zA-Z0-9_-]+)/i.exec(cleanObfuscatedDots(url))
  if (match) return match[1]
  const trimmed = url.trim()
  if (/^[a-zA-Z0-9_-]{10,40}$/.test(trimmed)) return trimmed
  return undefined
}

export function isCurrentGroupInviteLink(url: string, currentInviteLink?: string): boolean {
  if (!url || !currentInviteLink) return false
  const targetCode = extractGroupInviteCode(url)
  const currentCode = extractGroupInviteCode(currentInviteLink)
  if (!targetCode || !currentCode) return false
  return targetCode.toLowerCase() === currentCode.toLowerCase()
}

export function hasWhatsAppInviteLink(text: string): boolean {
  return /chat\.whatsapp\.com\/(?:invite\/)?[a-zA-Z0-9_-]+/i.test(cleanObfuscatedDots(text ?? ''))
}

export function evaluateMessageLinks(text: string, currentGroupInviteLink?: string): LinkEvaluationResult {
  const detectedLinks = extractUrls(text)
  if (detectedLinks.length === 0) {
    return { hasLinks: false, hasForbiddenLinks: false, detectedLinks: [], forbiddenLinks: [], whitelistedLinks: [] }
  }
  const forbiddenLinks: string[] = []
  const whitelistedLinks: string[] = []
  for (const link of detectedLinks) {
    if (isWhatsAppChannelLink(link)) whitelistedLinks.push(link)
    else if (isCurrentGroupInviteLink(link, currentGroupInviteLink)) whitelistedLinks.push(link)
    else forbiddenLinks.push(link)
  }
  return {
    hasLinks: true,
    hasForbiddenLinks: forbiddenLinks.length > 0,
    detectedLinks,
    forbiddenLinks,
    whitelistedLinks,
  }
}
