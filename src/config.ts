import 'dotenv/config'
import { z } from 'zod'

const booleanFromEnv = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

const positiveInt = z
  .string()
  .regex(/^\d+$/, 'must be a positive integer')
  .transform(Number)
  .refine((value) => value > 0, 'must be greater than zero')

function boundedInt(min: number, max: number) {
  return z
    .string()
    .regex(/^\d+$/, 'must be a positive integer')
    .transform(Number)
    .refine((value) => value >= min && value <= max, `must be between ${min} and ${max}`)
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z.enum(['silent', 'fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_PATH: z.string().min(1).default('./data/allyssea.sqlite'),
  AUTH_ACCOUNT_ID: z.string().min(1).default('primary'),
  LOCAL_MESSAGE_CACHE_TTL_MS: boundedInt(60_000, 7 * 24 * 60 * 60 * 1_000).default(24 * 60 * 60 * 1_000),
  LOCAL_MESSAGE_CACHE_MAX_ROWS: boundedInt(1, 100_000).default(10_000),
  LOCAL_MESSAGE_CACHE_MAX_BYTES: boundedInt(1_024, 256 * 1024 * 1_024).default(64 * 1024 * 1_024),
  BOT_OWNER_JID: z.string().regex(/^\d+(?:@s\.whatsapp\.net)?$/, 'must be a phone-number JID or digits only').optional(),
  BOT_ADDITIONAL_OWNER_JIDS: z
    .string()
    .regex(
      /^(\d+(?:@(s\.whatsapp\.net|lid))?(,\s*\d+(?:@(s\.whatsapp\.net|lid))?)*)?$/,
      'must be a comma-separated list of phone digits or JIDs',
    )
    .optional(),
  WHATSAPP_ENABLED: booleanFromEnv.default(true),
  QR_ENABLED: booleanFromEnv,
  PAIRING_ENABLED: booleanFromEnv,
  PAIRING_PHONE_NUMBER: z.string().regex(/^\d+$/, 'must contain digits only').optional(),
  ENABLE_HISTORY_SYNC: booleanFromEnv,
  MAX_RECONNECT_DELAY_MS: positiveInt.default(300000),
  SHUTDOWN_TIMEOUT_MS: positiveInt.default(15000),
  COMMAND_PREFIX: z.string().min(1).max(4).default('!'),
  DEFAULT_COMMAND_COOLDOWN_MS: positiveInt.default(3000),
  BOT_PROFILE: z.enum(['general', 'roleplay']).default('general'),
  DIAGNOSTICS_ENABLED: booleanFromEnv.default(false),
  AI_ENABLED: booleanFromEnv.default(false),
  AI_FALLBACK_ENABLED: booleanFromEnv.default(false),
  AGENT_TOOL_ROUTER_ENABLED: booleanFromEnv.default(true),
  SPEECH_DIRECTOR_ENABLED: booleanFromEnv.default(true),
  AI_BASE_URL: z.string().url().optional(),
  AI_MODEL: z.string().min(1).max(200).optional(),
  AI_FALLBACK_MODEL: z.string().min(1).max(200).optional(),
  AI_MAX_CONTEXT_TOKENS: boundedInt(1_000, 1_000_000).default(800_000),
  AI_DAILY_BUDGET_TOKENS: boundedInt(1_000, 500_000).default(40_000),
  AI_DAILY_USAGE_LIMIT_TOKENS: boundedInt(100_000, 100_000_000).default(8_000_000),
  AI_ARCHIVE_BUDGET_TOKENS: boundedInt(1_000, 800_000).default(180_000),
  VIDEO_ENABLED: booleanFromEnv.default(false),
  FLOW_PROJECT_URL: z.string().url().default('https://flow.google.com/project/3cab9aef-ddc7-4d9b-bc81-e79de3726581'),
  FLOW_COOKIES_PATH: z.string().min(1).default('./data/flow-cookies.json'),
  VIDEO_COOLDOWN_MS: boundedInt(10_000, 300_000).default(60_000),
  VIDEO_DAILY_LIMIT: boundedInt(1, 100).default(10),
  VIDEO_JOB_TIMEOUT_MS: boundedInt(10_000, 600_000).default(180_000),
  CHARACTER_GUIDE_SESSION_TTL_SECONDS: boundedInt(300, 86_400).default(1_800),
  GROUP_CONTEXT_OOC_COOLDOWN_MS: boundedInt(1_000, 3_600_000).default(30_000),
  GROUP_CONTEXT_OOC_WINDOW_MS: boundedInt(60_000, 3_600_000).default(600_000),
  GROUP_CONTEXT_OOC_MAX_PER_WINDOW: boundedInt(1, 20).default(3),
  POSTGRES_ENABLED: booleanFromEnv.default(false),
  POSTGRES_URL: z.string().min(1).optional(),
  REDIS_ENABLED: booleanFromEnv.default(false),
  REDIS_URL: z.string().min(1).optional(),
  REDIS_TIMEOUT_MS: boundedInt(1_000, 10_000).default(5_000),
  REDIS_OPERATION_TIMEOUT_MS: boundedInt(100, 2_000).default(1_000),
  REDIS_MAX_ATTEMPTS: boundedInt(1, 3).default(2),
  REDIS_RETRY_DELAY_MS: boundedInt(50, 2_000).default(100),
  REDIS_KEY_PREFIX: z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,39}$/i).default('allybot:v1'),
  CODEBASE_EXPORT_ENABLED: booleanFromEnv.default(false),
  CODEBASE_EXPORT_PATH: z.string().min(1).default('./Codebase/allybot-codebase-latest.zip'),
  CODEBASE_EXPORT_MAX_BYTES: boundedInt(1, 4 * 1024 * 1024).default(3 * 1024 * 1024),
  SUGGEST_ENABLED: booleanFromEnv.default(true),
  SUGGEST_SECRET: z.string().min(8).optional(),
  MENFESS_ENABLED: booleanFromEnv.default(true),
  MENFESS_SECRET: z.string().min(8).optional(),
  MENFESS_DAILY_LIMIT: boundedInt(1, 100).default(5),
  SENTRY_ENABLED: booleanFromEnv.default(false),
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_ENVIRONMENT: z.string().regex(/^[a-zA-Z0-9._-]{1,32}$/).default('production'),
  SENTRY_RELEASE: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/).optional(),
  SENTRY_TRACES_SAMPLE_RATE: z.string().regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/).default('0').transform(Number),
  OFFICIAL_OOC_GROUP_JID: z.string().optional(),
  OFFICIAL_OOC_INVITE_LINK: z.string().optional(),
  OFFICIAL_GROUP_JIDS: z.string().optional(),
  // Limit pemakaian free vs Donatur (12 Des 2026): shadow = catat +
  // ceiling lama yang menolak (default, tanpa perubahan perilaku);
  // enforce = matriks limit baru; off = kill-switch fitur baru.
  QUOTA_MODE: z.enum(['enforce', 'shadow', 'off']).default('shadow'),
  // Jatah token chat AI pribadi donatur per hari WIB (tidak terikat
  // pool global free AI_DAILY_USAGE_LIMIT_TOKENS).
  QUOTA_DONATOR_TOKEN_LIMIT_TOKENS: boundedInt(100_000, 100_000_000).default(10_000_000),
  // Slot gambar QRIS untuk !donasi: path file gambar opsional.
  // Kosong = pakai data/donate-qris.png bila file itu ada; bila
  // belum terpasang, QRIS tidak diiklankan di deskripsi donasi.
  DONATE_QRIS_IMAGE_PATH: z.string().min(1).optional(),
  // Roles & moderation fase 1-2: permission shadow (default) membandingkan
  // evaluator role baru dengan legacy tanpa mengubah keputusan; enforce
  // hanya lewat config eksplisit sesudah evaluasi shadow.
  ROLE_PERMISSION_MODE: z.enum(['legacy', 'shadow', 'enforce']).default('shadow'),
  // D&D Lonceng Kabut (v0.3.2): default OFF untuk rollout bertahap per grup uji.
  DND_ENABLED: booleanFromEnv.default(true),
  DND_ALLOWED_GROUP_JIDS: z.string().optional(),
  DND_ABANDONED_TIMEOUT_MS: positiveInt.optional(),
  DND_AI_PARSER_ENABLED: booleanFromEnv.default(false),
  DND_AI_NARRATOR_ENABLED: booleanFromEnv.default(false),
})

export type AppConfig = z.infer<typeof envSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
      .join('; ')
    throw new Error(`Invalid Allybot configuration: ${details}`)
  }

  if (parsed.data.PAIRING_ENABLED && !parsed.data.PAIRING_PHONE_NUMBER) {
    throw new Error('PAIRING_PHONE_NUMBER is required when PAIRING_ENABLED=true')
  }
  if (parsed.data.POSTGRES_ENABLED && !parsed.data.POSTGRES_URL) {
    throw new Error('POSTGRES_URL is required when POSTGRES_ENABLED=true')
  }
  if (parsed.data.REDIS_ENABLED && !parsed.data.REDIS_URL) {
    throw new Error('REDIS_URL is required when REDIS_ENABLED=true')
  }
  if (parsed.data.CODEBASE_EXPORT_PATH.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(parsed.data.CODEBASE_EXPORT_PATH) || parsed.data.CODEBASE_EXPORT_PATH.split(/[\\/]/u).includes('..')) {
    throw new Error('CODEBASE_EXPORT_PATH must remain inside the application directory')
  }
  if (parsed.data.SENTRY_ENABLED && !parsed.data.SENTRY_DSN) {
    throw new Error('SENTRY_DSN is required when SENTRY_ENABLED=true')
  }
  if (parsed.data.SENTRY_DSN && !/^https:\/\//i.test(parsed.data.SENTRY_DSN)) {
    throw new Error('SENTRY_DSN must use https://')
  }
  if (parsed.data.SUGGEST_ENABLED && !parsed.data.SUGGEST_SECRET) {
    throw new Error('SUGGEST_SECRET is required when SUGGEST_ENABLED=true')
  }
  if (parsed.data.MENFESS_ENABLED && !parsed.data.MENFESS_SECRET) {
    throw new Error('MENFESS_SECRET is required when MENFESS_ENABLED=true')
  }

  return parsed.data
}

/**
 * Parse BOT_ADDITIONAL_OWNER_JIDS into cleaned digit-only identities.
 * Accepts digits with an optional @s.whatsapp.net / @lid suffix, comma-separated.
 * Returns [] when unset/empty. R-J2-01: additional owners live in config/env only.
 */
export function parseAdditionalOwnerJids(value?: string): string[] {
  if (!value) return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split(':')[0] ?? entry)
    .map((entry) => {
      const atIndex = entry.indexOf('@')
      return atIndex >= 0 ? entry.slice(0, atIndex) : entry
    })
    .filter((digits) => /^\d+$/.test(digits))
}

export function publicConfig(config: AppConfig) {
  return {
    nodeEnv: config.NODE_ENV,
    logLevel: config.LOG_LEVEL,
    databasePath: config.DATABASE_PATH,
    accountId: config.AUTH_ACCOUNT_ID === 'primary' ? 'primary' : 'configured',
    localMessageCacheTtlMs: config.LOCAL_MESSAGE_CACHE_TTL_MS,
    localMessageCacheMaxRows: config.LOCAL_MESSAGE_CACHE_MAX_ROWS,
    localMessageCacheMaxBytes: config.LOCAL_MESSAGE_CACHE_MAX_BYTES,
    whatsappEnabled: config.WHATSAPP_ENABLED,
    qrEnabled: config.QR_ENABLED,
    pairingEnabled: config.PAIRING_ENABLED,
    historySyncEnabled: config.ENABLE_HISTORY_SYNC,
    maxReconnectDelayMs: config.MAX_RECONNECT_DELAY_MS,
    commandPrefix: config.COMMAND_PREFIX,
    defaultCommandCooldownMs: config.DEFAULT_COMMAND_COOLDOWN_MS,
    diagnosticsEnabled: config.DIAGNOSTICS_ENABLED,
    aiEnabled: config.AI_ENABLED,
    aiFallbackEnabled: config.AI_FALLBACK_ENABLED,
    redisEnabled: config.REDIS_ENABLED,
    codebaseExportEnabled: config.CODEBASE_EXPORT_ENABLED,
    codebaseExportMaxBytes: config.CODEBASE_EXPORT_MAX_BYTES,
    suggestEnabled: config.SUGGEST_ENABLED,
    menfessEnabled: config.MENFESS_ENABLED,
    sentryEnabled: config.SENTRY_ENABLED,
    sentryEnvironment: config.SENTRY_ENVIRONMENT,
    sentryReleaseConfigured: Boolean(config.SENTRY_RELEASE),
    sentryTracesSampleRate: config.SENTRY_TRACES_SAMPLE_RATE,
    dndEnabled: config.DND_ENABLED,
    dndAiParserEnabled: config.DND_AI_PARSER_ENABLED,
    dndAiNarratorEnabled: config.DND_AI_NARRATOR_ENABLED,
  }
}
