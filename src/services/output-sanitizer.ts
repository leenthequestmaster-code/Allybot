/**
 * Sanitizer output AI — pertahanan berlapis anti-bocor "bumbu dapur".
 *
 * Dipakai di SEMUA jalur balasan AI ke user (agent runMemberAgent, plugin
 * ai.ts, rekap, moderator) sebagai backstop: bila model — atau hasil tool
 * yang ditempel — memuat pola internal, pola itu di-redact SEBELUM pesan
 * dikirim ke WhatsApp. Aturan prompt saja tidak cukup; filter ini
 * deterministik dan tidak bergantung pada kepatuhan model.
 *
 * Fungsi ini MURNI (pure): tidak membaca/menulis state apa pun selain
 * daftar model dari env proses (hanya nama model, bukan kredensial).
 * Nilai yang dihapus TIDAK PERNAH dikembalikan atau di-log — pemanggil
 * hanya boleh mencatat `redactedCount` + `redactedKinds`.
 *
 * Yang di-redact (bukan dihapus diam-diam — diganti `[redacted]` supaya
 * kalimat tetap terbaca dan kebocoran terlihat di log hitungan):
 * - URL/host internal (127.0.0.1/localhost, IP privat, IP publik VPS)
 * - ID model (`xx/nama-model`, maupun slug telanjang seperti `gpt-6-luna`)
 * - JID WhatsApp (`<angka>@g.us`, `@s.whatsapp.net`, `@lid`, ...)
 * - ID pesan WhatsApp (`3EB0...`, `BAE5...`)
 * - Path absolut server (`/opt/...`, `/home/...`) & path `knowledge/...`
 * - Nama tabel database internal + nama key Redis internal
 * - Nama tool internal + nama field metadata hasil tool
 * - Nama key env sensitif + pola mirip credential/API key/token
 * - Nama router/infrastruktur internal (xrouter, 9router, ...)
 *
 * Yang SENGAJA TIDAK di-redact:
 * - Nomor telepon telanjang (`@62812...`) — itu token mention WhatsApp
 *   yang sah dan dibutuhkan agar ping terkirim.
 * - Nama grup (termasuk grup staff yang disebut user sendiri) — penolakan
 *   jujur P0-3 ("arsip grup itu bersifat internal") harus tetap bisa
 *   menyebut nama grup yang diminta user; yang dilarang bocor adalah
 *   ISI arsip grup staff, bukan namanya.
 * - Kata `.env` telanjang — boleh muncul dalam kalimat penolakan
 *   ("aku nggak bisa membagikan hal itu"); yang di-redact adalah
 *   pasangan `KEY=nilai` dan nilai credential itu sendiri.
 */

export type RedactedKind =
  | 'internal_url'
  | 'server_ip'
  | 'model_id'
  | 'jid'
  | 'message_id'
  | 'server_path'
  | 'db_table'
  | 'tool_name'
  | 'tool_meta'
  | 'credential'
  | 'env_key'
  | 'router'
  | 'redis_key'

export interface SanitizeAiOutputResult {
  readonly text: string
  readonly redactedCount: number
  readonly redactedKinds: readonly RedactedKind[]
}

export const SANITIZER_REPLACEMENT = '[redacted]'

const TOOL_NAMES = [
  'read_group_history',
  'search_cross_group_archive',
  'run_moderation_triage',
  'resolve_group_mentions',
  'who_mentioned',
  'tag_all_group_members',
  'recall_user_memory',
  'save_user_fact',
  'search_knowledge_vault',
  'load_writing_skill',
  'rp_check_character',
  'rp_check_sona',
  'rp_world_pulse',
  'web_search',
  'fetch_webpage',
  'wiki_lookup',
  'weather_lookup',
  'prayer_times',
  'schedule_group_message',
  'manage_reminder',
  'set_afk_status',
  'chess_lookup',
  'run_sandbox_compute',
  'dispatch_bot_tool',
  'flow_studio',
  'submit_consolidation',
  'submit_verdict',
  'fetch_older_chat',
  'runMemberAgent',
  'buildDispatchCatalog',
  'buildPersonaSystemPrompt',
  'createAiHandler',
  'createOpenAiCompatibleTransport',
  'describeImageWithAi',
  'describeMediaWithAi',
  'describeMediaWithCookies',
  'generateImageWithAi',
]

const TOOL_META_FIELDS = [
  'searchedCandidates',
  'nameWindow',
  'isStaffGroup',
  'staffGroupName',
  'staffGroupTier',
  'searchedQuery',
  'groupNotFound',
  'availablePublicGroups',
  'directoryNames',
  'metadataOk',
  'not_found_in_checked_scope',
  'pendingMentions',
  'resolvedMentions',
  'toolsCalled',
  'scope_key',
  'hashMemoryKey',
  'usedArchiveExpansion',
  'archiveBudgetChars',
  'dailyCharCap',
  'senderJid',
  'groupJid',
  'remoteJid',
  'botOwnerJid',
  'targetBare',
  'rawTargetJid',
  'executedActions',
  'messageId',
  'pushName',
  'timestampMs',
  'JID',
]

const DB_TABLES = [
  'allybot_memory',
  'public_group_chat_archive',
  'pillar_group_chat_archive',
  'ops_group_chat_archive',
  'group_chat_archive',
  'public_episodic_memories',
  'pillar_episodic_memories',
  'ops_episodic_memories',
  'dm_episodic_memories',
  'knowledge_vault',
  'user_memory_slots',
  'group_members',
  'faq_candidates',
  'consolidation_state',
  'wake_corpus',
  'identity_map',
]

const ENV_KEYS = [
  'AI_API_KEY',
  'AI_FALLBACK_API_KEY',
  'AI_BASE_URL',
  'AI_FALLBACK_BASE_URL',
  'AI_MODEL',
  'AI_FALLBACK_MODEL',
  'AI_VISION_MODEL',
  'AI_MAX_CONTEXT_TOKENS',
  'AI_MAX_OUTPUT_TOKENS',
  'AI_DAILY_BUDGET_TOKENS',
  'AI_ARCHIVE_BUDGET_TOKENS',
  'POSTGRES_URL',
  'REDIS_URL',
  'DATABASE_PATH',
  'AUTH_ACCOUNT_ID',
  'BOT_OWNER_JID',
  'PAIRING_PHONE_NUMBER',
  'PIXIV_REFRESH_TOKEN',
  'FISH_AUDIO_TOKEN',
  'FISH_VOICE_ID',
  'FLOW_COOKIES_PATH',
  'FLOW_PROJECT_URL',
  'OFFICIAL_OOC_GROUP_JID',
  'OFFICIAL_OOC_INVITE_LINK',
  'WEB_COMPANION_URL',
  'REDIS_KEY_PREFIX',
]

const KNOWN_MODEL_SLUGS = [
  'gpt-6-luna',
  'gpt-6.2-sol',
  'gpt-5.6-luna',
  'gpt-5.6-terra',
  'gemini-3.8-flash',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-high',
  'nvidia-nemotron-3-nano-30b-a3b',
  'qwen3-coder-480b-a35b-instruct-turbo',
  'qwen2.5-vl-72b-instruct',
  'gpt-oss-120b',
  'nemotron-3.5-super-vl-free',
  'deepseek-v4.1-flash-free',
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Slug model dari env proses (hanya nama model, tanpa kredensial). */
function modelSlugsFromEnv(): string[] {
  const slugs: string[] = []
  for (const key of ['AI_MODEL', 'AI_FALLBACK_MODEL', 'AI_VISION_MODEL']) {
    const raw = process.env[key]?.trim()
    if (!raw) continue
    const slug = raw.split('/').pop()?.split('(')[0]?.trim().toLowerCase()
    if (slug) slugs.push(slug)
  }
  return slugs
}

const MODEL_SLUG_PATTERN = new RegExp(
  `\\b(?:${[...new Set([...KNOWN_MODEL_SLUGS, ...modelSlugsFromEnv()])].map(escapeRegExp).join('|')})\\b`,
  'gi',
)

const PATTERNS: ReadonlyArray<{ kind: RedactedKind; pattern: RegExp }> = [
  // Pola mirip credential — didahulukan supaya `KEY=nilai` ter-redact utuh.
  { kind: 'credential', pattern: /\b(?:api[_-]?key|api[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|passwd|private[_-]?key)\s*[:=]\s*['"]?[^\s'"]+/gi },
  { kind: 'credential', pattern: /\b[A-Z][A-Z0-9_]{3,}\s*=\s*(?=[^\s'"]*[A-Za-z])[^\s'"]{4,}/g },
  { kind: 'credential', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/g },
  { kind: 'credential', pattern: /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g },
  { kind: 'credential', pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}\b/g },
  { kind: 'credential', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'credential', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'credential', pattern: /\b[A-Za-z0-9_-]{40,}\b/g },
  // URL/host internal + IP server.
  { kind: 'internal_url', pattern: /(?:[a-z][a-z0-9+.-]*:\/\/)?(?:127\.0\.0\.1|localhost|0\.0\.0\.0)(?::\d+)?(?:\/[^\s`'"<>\])]*)?/gi },
  { kind: 'server_ip', pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|38\.102\.126\.42)\b/g },
  // ID model: bentuk `xx/nama-model(effort)` dulu, lalu slug telanjang.
  { kind: 'model_id', pattern: /\b[a-z]{2,8}\/[A-Za-z0-9.]+(?:-[A-Za-z0-9.]+)+(?:\([^)\s]*\))?/g },
  { kind: 'model_id', pattern: MODEL_SLUG_PATTERN },
  // JID WhatsApp + ID pesan. Nomor telanjang `@628...` (token mention)
  // sengaja TIDAK dicakup — itu dibutuhkan agar ping terkirim.
  { kind: 'jid', pattern: /\b\d[\d:]{5,}@(?:g\.us|s\.whatsapp\.net|lid|broadcast|c\.us)\b/g },
  { kind: 'message_id', pattern: /\b(?:3EB0|BAE5)[0-9A-F]{10,}\b/g },
  { kind: 'message_id', pattern: /\b[0-9A-F]{32,}\b/g },
  // Path server + path knowledge.
  { kind: 'server_path', pattern: /\/(?:opt|home|root|etc|var|usr|srv|mnt|data)\/[A-Za-z0-9._~%/-]+/g },
  { kind: 'server_path', pattern: /\bknowledge\/[^\s`'"<>\])]+/g },
  // Tabel DB + key Redis.
  { kind: 'db_table', pattern: new RegExp(`\\b(?:${DB_TABLES.map(escapeRegExp).join('|')})\\b`, 'g') },
  { kind: 'redis_key', pattern: /\b(?:ai-mem|chat:history|message-dedupe)(?::[^\s`'"<>\])]*)?/g },
  // Nama tool internal + field metadata hasil tool.
  { kind: 'tool_name', pattern: new RegExp(`\\b(?:${TOOL_NAMES.map(escapeRegExp).join('|')})\\b`, 'g') },
  { kind: 'tool_meta', pattern: new RegExp(`\\b(?:${TOOL_META_FIELDS.map(escapeRegExp).join('|')})\\b`, 'g') },
  // Nama key env sensitif.
  { kind: 'env_key', pattern: new RegExp(`\\b(?:${ENV_KEYS.map(escapeRegExp).join('|')})\\b`, 'g') },
  // Nama router/infrastruktur internal.
  { kind: 'router', pattern: /\b(?:xrouter|9router|nine-router|headroom|chlonabox|allysseabot|hyperion)\b/gi },
]

export function sanitizeAiOutput(text: string): SanitizeAiOutputResult {
  if (!text) return { text, redactedCount: 0, redactedKinds: [] }
  let out = text
  let redactedCount = 0
  const kinds = new Set<RedactedKind>()
  for (const { kind, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    out = out.replace(pattern, () => {
      redactedCount += 1
      kinds.add(kind)
      return SANITIZER_REPLACEMENT
    })
  }
  return { text: out, redactedCount, redactedKinds: [...kinds] }
}
