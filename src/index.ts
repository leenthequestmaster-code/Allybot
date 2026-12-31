import { loadConfig, parseAdditionalOwnerJids, publicConfig } from './config.js'
import { errorMessage } from './errors.js'
import { AppLifecycle } from './lifecycle.js'
import { ApplicationFramework } from './framework/application.js'
import { diagnosticsPlugin } from './framework/plugins/diagnostics.js'
import { createAiPlugin } from './framework/plugins/ai.js'
import { developerModePlugin } from './framework/plugins/developer-mode.js'
import { codebasePlugin } from './framework/plugins/codebase.js'
import { technicalPlugin } from './framework/plugins/technical.js'
import { quranPlugin } from './framework/plugins/quran.js'
import { sholatPlugin } from './framework/plugins/sholat.js'
import { doaPlugin } from './framework/plugins/doa.js'
import { createAfkPlugin } from './framework/plugins/afk.js'
import { createSuggestPlugin } from './framework/plugins/suggest.js'
import { createMenfessPlugin } from './framework/plugins/menfess.js'
import { menuPlugin } from './framework/plugins/menu.js'
import { createWelcomeLeavePlugin } from './framework/plugins/welcome-leave.js'
import { groupPlugin } from './framework/plugins/group.js'
import { createGroupSafetyPlugin } from './framework/plugins/group-safety.js'
import { createGroupModerationPlugin } from './framework/plugins/group-moderation.js'
import { createModerationSuitePlugin } from './framework/plugins/moderation-suite.js'
import { createGroupSetupMissionPlugin } from './framework/plugins/group-setup-mission.js'
import { createCommunityPlugin } from './framework/plugins/community.js'
import { remoteOpsPlugin } from './framework/plugins/remote-ops.js'

import { utilityPlugin } from './framework/plugins/utility.js'
import { userToolsPlugin } from './framework/plugins/user-tools.js'
import { mediaPlugin, createMediaPlugin } from './framework/plugins/media.js'
import { spotifyPlugin } from './framework/plugins/spotify.js'
import { createVerifyPlugin } from './framework/plugins/verify.js'
import { toolsSearchPlugin } from './framework/plugins/tools-search.js'
import { createLogger } from './logger.js'
import { createSentryReporter } from './sentry.js'
import { createSentryPlugin } from './framework/plugins/sentry.js'
import { createPermissionResolver } from './permissions.js'
import { isGroupJid } from './framework/validation.js'
import { SqliteStorage } from './storage.js'
import { AfkService } from './services/afk-service.js'
import { SuggestionService } from './services/suggestion-service.js'
import { MenfessService } from './services/menfess-service.js'
import { GroupConfigurationService } from './services/group-configuration-service.js'
import { DeveloperModeService } from './services/developer-mode-service.js'
import { CommunityService } from './services/community-service.js'
import { PlatformGuardrailService } from './services/platform-guardrail-service.js'
import { GroupSafetyService } from './services/group-safety-service.js'
import { GroupModerationService } from './services/group-moderation-service.js'
import { GroupModerationSuiteService } from './services/group-moderation-suite-service.js'
import { UserStickerSettingsService } from './services/user-sticker-settings-service.js'
import { WhatsAppConnection } from './whatsapp.js'
import { RedisService } from './redis.js'
import { DownloaderService } from "./services/downloader-service.js"
import { VideoService, FlowVideoProvider, MockVideoProvider } from './services/video-service.js'
import { createVideoPlugin } from './framework/plugins/video.js' 
import { QuotaService } from './services/quota-service.js'
import { RoleService } from './services/role-service.js'
import { rolesPlugin } from './framework/plugins/roles.js'
import { GatekeeperService } from './services/gatekeeper-service.js'
import { RemoteOpsService } from './services/remote-ops-service.js'
import { ChatHistoryService } from './services/chat-history-service.js'
import { createRekapPlugin } from './framework/plugins/rekap.js'
import { createChessPlugin } from './framework/plugins/chess.js'
import { ChessService } from './services/chess-service.js'
import { createMinigamesPlugin } from './framework/plugins/minigames.js'
import { MinigamesService } from './services/minigames/index.js'
import { createArcadePlugin } from './framework/plugins/arcade.js'
import { ArcadeService } from './services/arcade/arcade-service.js'
import { createDndPlugin } from './framework/plugins/dnd.js'
import { DndService } from './services/dnd/service.js'
import { createOpenAiCompatibleDndAdapters } from './services/dnd/ai-adapter.js'
import { AiMemoryService } from './services/ai-memory-service.js'
import { AllybotMemoryService } from './services/allybot-memory-service.js'
import { AllysseaRpBridgeService } from './services/allyssea-rp-bridge.js'
import { SandboxComputeService } from './services/sandbox-compute-service.js'
import { AllysseaAgentService } from './services/allyssea-agent-service.js'
import { LivingModeratorService } from './services/living-moderator-service.js'
import { ProactiveReactionService } from './services/proactive-reaction-service.js'
import { SleepConsolidationService } from './services/sleep-consolidation-service.js'
import { ReminderService } from './services/reminder-service.js'
import { NoteService } from './services/note-service.js'
import { reminderPlugin } from './framework/plugins/reminder.js'
import { certificatePlugin } from './framework/plugins/certificate.js'
import { exifPlugin } from './framework/plugins/exif.js'

import { downloaderPlugin } from "./framework/plugins/downloader.js"

import { startScheduler } from './services/sholat-scheduler.js'

async function main(): Promise<void> {
  const config = loadConfig()
  const logger = createLogger(config)
  const sentry = createSentryReporter(config, logger)

  const storage = new SqliteStorage(config, logger)

  if (process.argv.includes('--self-check')) {
    const integrity = storage.verifyIntegrity()
    logger.info({ config: publicConfig(config), node: process.version, integrity }, 'Allybot self-check passed')
    storage.close()
    await sentry.close()
    process.exit(integrity.valid ? 0 : 2)
  }

  const redis = new RedisService({ env: process.env })
  const whatsapp = new WhatsAppConnection(config, storage, logger, redis)
  const framework = new ApplicationFramework(
    {
      commandPrefix: config.COMMAND_PREFIX,
      defaultCooldownMs: config.DEFAULT_COMMAND_COOLDOWN_MS,
      botOwnerJid: config.BOT_OWNER_JID,
      rolePermissionMode: config.ROLE_PERMISSION_MODE,
      databasePath: config.DATABASE_PATH,
      codebaseExportEnabled: config.CODEBASE_EXPORT_ENABLED,
      codebaseExportPath: config.CODEBASE_EXPORT_PATH,
      codebaseExportMaxBytes: config.CODEBASE_EXPORT_MAX_BYTES,
      characterGuideSessionTtlSeconds: config.CHARACTER_GUIDE_SESSION_TTL_SECONDS,
      groupContextOocCooldownMs: config.GROUP_CONTEXT_OOC_COOLDOWN_MS,
      groupContextOocWindowMs: config.GROUP_CONTEXT_OOC_WINDOW_MS,
      groupContextOocMaxPerWindow: config.GROUP_CONTEXT_OOC_MAX_PER_WINDOW,
      officialOocGroupJid: config.OFFICIAL_OOC_GROUP_JID,
      officialOocInviteLink: config.OFFICIAL_OOC_INVITE_LINK,
      officialGroupJids: config.OFFICIAL_GROUP_JIDS
        ? config.OFFICIAL_GROUP_JIDS.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined,
    },
    logger,
    whatsapp,
    {
      permissionResolver: createPermissionResolver(whatsapp, config.BOT_OWNER_JID),
      prefixResolver: (message, services, fallback) => isGroupJid(message.remoteJid)
        ? services.get<GroupConfigurationService>('group-configuration').resolvePrefix(message.remoteJid, fallback)
        : fallback,
    },
  )
  framework.registerService(new AfkService(config.DATABASE_PATH, logger))
  framework.registerService(new SuggestionService(config.DATABASE_PATH, logger, { secret: config.SUGGEST_SECRET }))
  if (config.MENFESS_ENABLED) {
    framework.registerService(new MenfessService(config.DATABASE_PATH, logger, { secret: config.MENFESS_SECRET, maxPerDay: config.MENFESS_DAILY_LIMIT, botOwnerJid: config.BOT_OWNER_JID }))
  }
  framework.registerService(new GroupConfigurationService(config.DATABASE_PATH, logger))
  framework.registerService(new DeveloperModeService(config.DATABASE_PATH, logger))
  framework.registerService(new CommunityService(config.DATABASE_PATH, logger))
  framework.registerService(new PlatformGuardrailService(config.DATABASE_PATH, logger))
  framework.registerService(new GroupModerationService(config.DATABASE_PATH, logger))
  framework.registerService(new UserStickerSettingsService(config.DATABASE_PATH, logger))
  framework.registerService(redis)
  framework.registerService(new AiMemoryService({ redis }))
  const allybotMemory = new AllybotMemoryService({
    postgresUrl: config.POSTGRES_ENABLED ? config.POSTGRES_URL : undefined,
    logger,
  })
  framework.registerService(allybotMemory)
  framework.registerService(
    new AllysseaRpBridgeService({
      postgresUrl: config.POSTGRES_ENABLED ? config.POSTGRES_URL : undefined,
      logger,
    }),
  )
  framework.registerService(new SandboxComputeService())
  // Limit free vs Donatur: satu QuotaService untuk semua gate fitur
  // + pool token chat. Mode dari config (default shadow).
  const quotaService = new QuotaService(config.DATABASE_PATH, logger, {
    botOwnerJid: config.BOT_OWNER_JID,
    additionalOwnerJids: parseAdditionalOwnerJids(config.BOT_ADDITIONAL_OWNER_JIDS),
    mode: config.QUOTA_MODE,
    freeTokenPoolLimitTokens: config.AI_DAILY_USAGE_LIMIT_TOKENS,
    donatorTokenLimitTokens: config.QUOTA_DONATOR_TOKEN_LIMIT_TOKENS,
  })
  const agentService = new AllysseaAgentService({
    baseUrl: config.AI_BASE_URL,
    modelId: config.AI_MODEL,
    dailyTokenBudget: config.AI_DAILY_BUDGET_TOKENS,
    archiveTokenBudget: config.AI_ARCHIVE_BUDGET_TOKENS,
    dailyUsageLimitTokens: config.AI_DAILY_USAGE_LIMIT_TOKENS,
    dailyUsageDbPath: config.DATABASE_PATH,
    toolRouterEnabled: config.AGENT_TOOL_ROUTER_ENABLED,
    quotaService,
    logger,
  })
  framework.registerService(agentService)
  framework.registerService(new ReminderService(config.DATABASE_PATH, whatsapp, logger))
  framework.registerService(new NoteService(config.DATABASE_PATH, logger))
  const groupSafetyService = new GroupSafetyService(config.DATABASE_PATH, logger, {
    whatsapp,
    botOwnerJid: config.BOT_OWNER_JID,
    officialOocInviteLink: config.OFFICIAL_OOC_INVITE_LINK,
  })
  framework.registerService(groupSafetyService)
  const moderationSuiteService = new GroupModerationSuiteService(config.DATABASE_PATH, logger)
  framework.registerService(moderationSuiteService)
  framework.registerService(new ChessService(config.DATABASE_PATH, logger))
  framework.registerService(new MinigamesService({ dbPath: config.DATABASE_PATH, redis }))
  const arcadeService = new ArcadeService({
    dbPath: config.DATABASE_PATH,
    enableAutoTimers: true,
    whatsapp,
    moderationSuite: moderationSuiteService,
  })
  framework.registerService(arcadeService)
  const dndAllowedGroupJids = config.DND_ALLOWED_GROUP_JIDS
    ? config.DND_ALLOWED_GROUP_JIDS.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined
  const dndAiAdapters =
    config.DND_AI_PARSER_ENABLED || config.DND_AI_NARRATOR_ENABLED
      ? createOpenAiCompatibleDndAdapters({
          parserEnabled: config.DND_AI_PARSER_ENABLED,
          narratorEnabled: config.DND_AI_NARRATOR_ENABLED,
          apiKey: process.env.AI_API_KEY,
          baseUrl: config.AI_BASE_URL,
          model: config.AI_MODEL,
        })
      : { parserEnabled: false, narratorEnabled: false }
  let dndService: DndService | undefined
  framework.registerService(new DownloaderService())
  framework.registerService(quotaService)
  // Roles & moderation fase 1-2: fondasi role + permission shadow.
  framework.registerService(new RoleService(config.DATABASE_PATH, logger, {
    botOwnerJid: config.BOT_OWNER_JID,
    additionalOwnerJids: parseAdditionalOwnerJids(config.BOT_ADDITIONAL_OWNER_JIDS),
  }))
  framework.registerService(new ChatHistoryService(logger, { redis, allybotMemory, events: framework.events }))
  // T6: direktori member — upsert saat ada yang join, tandai keluar saat leave.
  whatsapp.onGroupParticipantUpdate(async (event) => {
    if (!allybotMemory.isEnabled) return
    try {
      if (event.action === 'add') {
        for (const jid of event.participantJids) {
          const name = event.participantNames?.get(jid) ?? ''
          await allybotMemory.upsertGroupMember(event.groupJid, jid, name || jid.split('@')[0] || jid, event.at)
        }
      } else if (event.action === 'remove') {
        for (const jid of event.participantJids) {
          await allybotMemory.markGroupMemberLeft(event.groupJid, jid)
        }
      }
    } catch {
      // fail-soft: direktori member tidak boleh mengganggu pesan
    }
  })
  const gatekeeperService = new GatekeeperService(config.DATABASE_PATH, logger, config.BOT_OWNER_JID, {
    whatsapp,
    redis,
    additionalOwnerJids: parseAdditionalOwnerJids(config.BOT_ADDITIONAL_OWNER_JIDS),
  })
  framework.registerService(gatekeeperService)
  if (config.DND_ENABLED) {
    dndService = new DndService({
      databasePath: config.DATABASE_PATH,
      botAccountId: config.AUTH_ACCOUNT_ID,
      logger,
      whatsapp,
      aiAdapters: dndAiAdapters,
      allowedGroupJids: dndAllowedGroupJids,
      abandonedTimeoutMs: config.DND_ABANDONED_TIMEOUT_MS,
      resolveAliases: (jid) => gatekeeperService.getIdentityAliases(jid),
    })
    framework.registerService(dndService)
  }
  // T7: rekam pemetaan LID -> nomor telepon setiap kali transport memetakannya.
  whatsapp.onIdentityResolved = (lidJid, phoneJid) => {
    gatekeeperService.recordIdentity(lidJid, phoneJid)
  }
  framework.registerService(
    new LivingModeratorService({
      databasePath: config.DATABASE_PATH,
      whatsapp,
      botOwnerJid: config.BOT_OWNER_JID,
      baseUrl: config.AI_BASE_URL,
      modelId: config.AI_MODEL,
      logger,
    }),
  )
  framework.registerService(
    new SleepConsolidationService({
      baseUrl: config.AI_BASE_URL,
      modelId: config.AI_MODEL,
      logger,
    }),
  )
  // Reaksi proaktif Chlona (Fase A): selalu terdaftar supaya admin
  // bisa opt-in grup kapan pun, tapi kill switch env
  // PROACTIVE_REACTIONS default OFF dan shadow default ON di dalam
  // service — terdaftar bukan berarti aktif/mengirim.
  framework.registerService(
    new ProactiveReactionService({
      databasePath: config.DATABASE_PATH,
      logger,
      whatsapp,
    }),
  )
  framework.registerService(new RemoteOpsService(config.DATABASE_PATH, logger, config.BOT_OWNER_JID, whatsapp))
  const videoProvider = config.VIDEO_ENABLED
    ? new FlowVideoProvider({
        cookiesPath: config.FLOW_COOKIES_PATH,
        projectUrl: config.FLOW_PROJECT_URL,
        timeoutMs: config.VIDEO_JOB_TIMEOUT_MS,
      })
    : new MockVideoProvider()
  framework.registerService(new VideoService({
    provider: videoProvider,
    cooldownMs: config.VIDEO_COOLDOWN_MS,
    dailyLimit: config.VIDEO_DAILY_LIMIT,
    // G1 (P1): !vid ikut limit harian AI (gate di VideoService.enqueue).
    dailyUsageGate: { isDailyCapReached: (senderJid?: string) => agentService.isDailyUsageLimitReached(undefined, senderJid) },
    // Bucket ai_video (free 1 / donatur 5 di enforce; shadow mencatat).
    quotaService,
  }))
  framework.registerPlugin(createSentryPlugin(sentry))
  framework.registerPlugin(technicalPlugin)
  if (config.AI_ENABLED) {
    framework.registerPlugin(createAiPlugin({ whatsapp, fallbackEnabled: config.AI_FALLBACK_ENABLED, speechDirectorEnabled: config.SPEECH_DIRECTOR_ENABLED }))
    framework.registerPlugin(createRekapPlugin(whatsapp, { fallbackEnabled: config.AI_FALLBACK_ENABLED }))
  }
  framework.registerPlugin(developerModePlugin)
  if (config.CODEBASE_EXPORT_ENABLED) framework.registerPlugin(codebasePlugin)
  if (config.DIAGNOSTICS_ENABLED) framework.registerPlugin(diagnosticsPlugin)
  framework.registerPlugin(menuPlugin)
  framework.registerPlugin(groupPlugin)
  framework.registerPlugin(createCommunityPlugin(whatsapp))
  framework.registerPlugin(rolesPlugin)
  framework.registerPlugin(remoteOpsPlugin)
  framework.registerPlugin(createWelcomeLeavePlugin(whatsapp))
  framework.registerPlugin(createGroupSafetyPlugin(whatsapp))
  framework.registerPlugin(createGroupModerationPlugin(whatsapp))
  framework.registerPlugin(createModerationSuitePlugin(whatsapp))
  framework.registerPlugin(createGroupSetupMissionPlugin(whatsapp))
  framework.registerPlugin(utilityPlugin)
  framework.registerPlugin(userToolsPlugin)
  framework.registerPlugin(reminderPlugin)
  framework.registerPlugin(certificatePlugin)
  framework.registerPlugin(createAfkPlugin(whatsapp))
  if (config.SUGGEST_ENABLED) framework.registerPlugin(createSuggestPlugin(whatsapp))

  // Non-Roleplay Plugins (loaded only for general profile)
  if (config.BOT_PROFILE !== 'roleplay') {
    framework.registerPlugin(createChessPlugin(whatsapp))
    framework.registerPlugin(createMinigamesPlugin(whatsapp))
    framework.registerPlugin(createArcadePlugin(whatsapp, {
      service: arcadeService,
      moderationSuite: moderationSuiteService,
    }))
    if (dndService) {
      framework.registerPlugin(createDndPlugin(whatsapp, { service: dndService }))
    }
    framework.registerPlugin(exifPlugin)
    framework.registerPlugin(createMediaPlugin({ whatsapp }))
    framework.registerPlugin(downloaderPlugin)
    framework.registerPlugin(spotifyPlugin)
    framework.registerPlugin(createVerifyPlugin(whatsapp))
    framework.registerPlugin(toolsSearchPlugin)
    framework.registerPlugin(quranPlugin)
    framework.registerPlugin(sholatPlugin)
    framework.registerPlugin(doaPlugin)
    if (config.MENFESS_ENABLED) framework.registerPlugin(createMenfessPlugin(whatsapp))
    framework.registerPlugin(createVideoPlugin(whatsapp))
    startScheduler(whatsapp)
  }
  const lifecycle = new AppLifecycle(config, logger, storage, whatsapp, framework, sentry)
  
  try {
    await lifecycle.start()
    const oocDefaultsTargets = new Set<string>(
      gatekeeperService.listOfficialGroups().filter((g) => g.groupKind === 'ooc').map((g) => g.jid),
    )
    if (config.OFFICIAL_OOC_GROUP_JID) oocDefaultsTargets.add(config.OFFICIAL_OOC_GROUP_JID)
    for (const oocJid of oocDefaultsTargets) {
      moderationSuiteService.ensureGroupDefaults(oocJid, {
        antilink: true,
        antispam: true,
        antitoxic: true,
        warnLimit: 5,
      })
    }
    groupSafetyService.attachRuntime({
      whatsapp,
      botOwnerJid: config.BOT_OWNER_JID,
      officialOocInviteLink: config.OFFICIAL_OOC_INVITE_LINK,
      autoEnforceWarnings: true,
    })
    void arcadeService.recoverCrashedWerewolfGroups().catch(() => undefined)
    if (dndService) {
      void dndService.recover().catch(() => undefined)
    }
  } catch (error) {
    sentry.captureError('lifecycle:start', error)
    await sentry.close()
    throw error
  }

}

main().catch((error: unknown) => {
  console.error(`Allybot failed to start: ${errorMessage(error)}`)
  process.exitCode = 1
})
