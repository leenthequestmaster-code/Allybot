export type DndRoleId = 'penjaga' | 'pengintai' | 'cendekiawan'
export type DndMode = 'ketat' | 'longgar'
export type DndAttribute = 'kuat' | 'gesit' | 'akal'
export type DndDifficulty = 'mudah' | 'biasa' | 'sulit'
export type DndPhase =
  | 'draft'
  | 'queue'
  | 'jembatan'
  | 'pos'
  | 'sel'
  | 'alun_alun'
  | 'rapat'
  | 'epilog'
  | 'archived'

export type DndCheckTarget = 8 | 12 | 16
export type DndDestinationKind = 'group' | 'owner_pc' | 'player_pc'
export type DndMood = 'tenang' | 'tegang'
export type DndPromiseStatus = 'none' | 'unpaid' | 'paid'
export type DndDebtKind = 'none' | 'warga' | 'nelayan'
export type DndEvidenceSource = 'none' | 'kuitansi' | 'surat' | 'piagam' | 'jaminan'
export type DndMedicineFate = 'gerobak' | 'rakit' | 'tiba' | 'tertinggal' | 'hanyut' | 'disita'
export type DndRouteId = 'sungai' | 'izin_tirsa' | 'titian' | 'kuitansi'
export type DndClueId =
  | 'arus_dan_tong'
  | 'jalan_mundur_pos'
  | 'kait_sel'
  | 'pijakan_menara'
  | 'kecemasan_tirsa'
  | 'sikap_penjaga_banu'
  | 'sikap_penjaga_tirsa'
  | 'pencatat_takut'
  | 'kejanggalan_cap'
  | 'tong_dermaga'

export interface DndRoleStats {
  readonly id: DndRoleId
  readonly defaultName: string
  readonly defaultDescription: string
  readonly initialHp: number
  readonly kuat: number
  readonly gesit: number
  readonly akal: number
  readonly abilityId: 'lindungi' | 'intai' | 'telaah'
  readonly abilityLabel: string
  readonly abilitySummary: string
}

export interface DndRoleCustomization {
  readonly roleId: DndRoleId
  readonly displayName: string
  readonly description: string
  readonly enabled: boolean
}

export interface DndPlayerState {
  readonly characterId: string
  readonly accountJid: string
  readonly name: string
  readonly roleId: DndRoleId
  readonly roleDisplayName: string
  /** Private PC-only field. Never include in group messages, summaries, logs, or public AI inputs. */
  readonly privateReason?: string
  readonly joinOrder: number
  readonly status: 'reserved' | 'ready' | 'active' | 'absent' | 'left_permanently'
  readonly level: number
  readonly hp: number
  readonly maxHp: number
  readonly defense: number
  readonly defending: boolean
  readonly shieldHp: number
  readonly downed: boolean
  readonly fled: boolean
  readonly abilityUsedAct: number | null
  readonly bantuUsedAct: number | null
  /** Act numbers (1 or 2) where the character was present in at least one scene. */
  readonly presentActs: readonly number[]
  readonly awardedActs: readonly number[]
  readonly reservedAt: number
  readonly formStep: 'name' | 'role' | 'reason' | 'preview' | 'done'
  readonly formDraftName?: string
  readonly formDraftRoleId?: DndRoleId
  readonly formDraftReason?: string
  readonly formVersion: number
  readonly formLastProgressAt: number
  readonly formReminderSent: boolean
  readonly formDeadlineAt: number | null
  readonly formExpiresAt: number | null
}

export interface DndStoredBonus {
  readonly bonusId: string
  readonly source: 'intai' | 'telaah' | 'lindungi'
  readonly providerCharacterId: string
  readonly recipientCharacterId: string
  readonly act: number
  readonly value: 2
  readonly allowedActionIds: readonly string[]
  readonly allowedTargetIds?: readonly string[]
  readonly clueId?: DndClueId
  readonly label: string
}

export interface DndHelpOffer {
  readonly offerId: string
  readonly giverCharacterId: string
  readonly receiverCharacterId: string
  readonly turnSeq: number
  readonly actionId: string
  readonly targetId?: string
  readonly draftId?: string
  readonly description?: string
  readonly value: 2
}

export interface DndActionDraft {
  readonly draftId: string
  readonly code: string
  readonly actorCharacterId: string
  readonly turnSeq: number
  readonly actionId: string
  readonly targetId?: string
  readonly label: string
  readonly kind: 'check' | 'certain'
  readonly attribute?: DndAttribute
  readonly targetDifficulty?: DndCheckTarget
  readonly usesDifficultyOverride?: boolean
  readonly previewPublic: string
  readonly options: readonly DndDecisionOption[]
  readonly revision: number
  readonly createdAt: number
  readonly locked: boolean
}

export interface DndDecisionOption {
  readonly num: number
  readonly kind:
    | 'action'
    | 'roll_ability'
    | 'roll_help'
    | 'roll_plain'
    | 'change'
    | 'cancel'
    | 'confirm'
    | 'target'
    | 'vote_yes'
    | 'vote_no'
    | 'vote_act_first'
    | 'pause_keep'
    | 'pause_release'
    | 'ability_option'
    | 'other'
    | 'pass'
  readonly label: string
  readonly actionId?: string
  readonly targetId?: string
  readonly bonusId?: string
  readonly offerId?: string
  readonly description?: string
}

export interface DndVoteState {
  readonly voteId: string
  readonly code: string
  readonly proposalKey: string
  readonly kind: 'route' | 'opening_attack' | 'cell_debt' | 'cell_unlock' | 'cell_bad_end' | 'early_meeting'
  readonly targetId?: string
  readonly routeId?: DndRouteId
  readonly proposerCharacterId: string
  readonly eligibleVoterIds: readonly string[]
  readonly actFirstEligibleIds: readonly string[]
  readonly votes: Readonly<Record<string, 'yes' | 'no' | 'act_first'>>
  readonly conditionSnapshot: DndProposalCondition
  readonly summaryPublic: string
  readonly costPublic: string
  readonly frozenTurnRemainingMs: number
  readonly startedAt: number | null
  readonly deadlineAt: number | null
  readonly durationMs: number
  readonly revision: number
}

export interface DndProposalCondition {
  readonly eligible: boolean
  readonly costsAndPromises: string
  readonly sharedOutcome: string
  readonly eligibleVoterIds: readonly string[]
}

export interface DndProposalHold {
  readonly proposalKey: string
  readonly act: number
  readonly scene: DndPhase
  readonly kind: DndVoteState['kind']
  readonly targetId?: string
  readonly condition: DndProposalCondition
  readonly completedVoterIds: readonly string[]
  readonly rejectedAt: number
}

export interface DndPauseRecord {
  readonly pauseId: string
  readonly kind: 'comfort' | 'owner_manual' | 'transition_hold' | 'auto_empty_round' | 'auto_no_players' | 'data_error'
  readonly requesterJid?: string
  readonly requesterRole: 'player' | 'owner' | 'system'
  readonly reasonPublic: string
  readonly createdAt: number
  readonly releaseCardCode?: string
  readonly releaseCardMessageId?: string
  readonly releaseCardFailed?: boolean
  readonly releaseCardRevision?: number
}

export interface DndEnemyState {
  readonly id: 'banu' | 'tirsa'
  readonly name: string
  readonly hp: number
  readonly maxHp: number
  readonly defense: number
  readonly attackBonus: number
  readonly damage: number
  readonly active: boolean
  readonly defeated: boolean
  readonly lockedNpc: boolean
}

export interface DndCombatState {
  readonly round: number
  readonly initialEnemyCount: 1 | 2
  readonly starterCharacterId: string
  readonly actedInRound: readonly string[]
  readonly enemies: readonly DndEnemyState[]
  readonly medicineThreatActive: boolean
  readonly medicineSecured: boolean
  readonly bujukMundurUsed: boolean
  readonly enemyPhasePending: boolean
}

export interface DndDmDirectives {
  readonly mood: DndMood
  readonly focusedNpcId?: string
  readonly pendingDialog?: string
  readonly pendingPresenceNpcId?: string
  readonly pendingEventId?: string
  readonly pendingSceneChoice?: string
  readonly transitionHoldAfterAct1: boolean
  readonly transitionHoldConfirmed: boolean
  readonly difficultyOverride?: {
    readonly directiveId: string
    readonly difficulty: DndDifficulty
    readonly target: DndCheckTarget
    readonly reservedTurnSeq?: number
    readonly reservedActionKey?: string
    readonly used: boolean
  }
  readonly lockedNpcs: readonly string[]
  readonly whispers: readonly {
    readonly id: string
    /** Strictly private PC-only text. Never leak to group, summary, logs, or AI. */
    readonly privateText: string
    readonly publicText?: string
    readonly trigger?: string
    readonly applied: boolean
    readonly createdAt: number
  }[]
  readonly takeoverActive: boolean
  readonly takeoverPending?: {
    readonly resultSeq: number
    readonly publicFacts: string
    readonly expiresAt: number
    readonly status: 'waiting' | 'confirmed' | 'expired' | 'cancelled'
  }
  readonly pendingCreativeOffer?: {
    readonly offerId: string
    readonly targetCharacterId: string
    readonly turnSeq: number
    readonly scene: DndPhase
    readonly actionId: string
    readonly targetId?: string
    readonly label: string
    readonly descriptionPublic: string
    readonly attribute?: DndAttribute
    readonly targetDifficulty?: DndCheckTarget
    readonly successPublic: string
    readonly failurePublic: string
    readonly createdAt: number
  }
}

export interface DndDraftSetup {
  readonly step: 'template' | 'title' | 'max_players' | 'mode' | 'comfort_bounds' | 'roles' | 'preview' | 'done'
  readonly templateId: 'lonceng_kabut'
  readonly title: string
  readonly maxPlayers: 1 | 2 | 3
  readonly mode: DndMode
  readonly comfortBounds: string
  readonly roles: readonly DndRoleCustomization[]
  readonly draftRevision: number
  readonly pendingStart?: {
    readonly groupJid: string
    readonly code: string
    readonly draftRevision: number
    readonly ownerJid: string
    readonly expiresAt: number
  }
}

export interface DndClockState {
  readonly activeDecisionKey?: string
  readonly activeKind?: 'turn' | 'vote' | 'meeting' | 'epilogue'
  readonly startedAt: number | null
  readonly deadlineAt: number | null
  readonly remainingMs: number | null
  readonly reminderSent: boolean
  readonly turnReminderSent: boolean
}

export interface DndEndingSummary {
  readonly endingKind: 'upeti_dicabut' | 'beku_sebulan' | 'upeti_bertahan' | 'akhir_buruk_sel' | 'dihentikan_dini' | 'arsip_telantar'
  readonly citizensSafe: boolean
  readonly medicineFate: DndMedicineFate
  readonly remainingDebt: DndDebtKind
  readonly tirsaPromise: DndPromiseStatus
  readonly evidenceSource: DndEvidenceSource
  readonly witnessReady: boolean
  readonly pledgedStayCharacterNames: readonly string[]
  readonly personalMessage?: string
  readonly meetingStatements: Readonly<Record<string, string>>
  readonly epilogueStatements: Readonly<Record<string, string>>
  readonly archivedAt: number
}

export interface DndCampaignState {
  readonly campaignId: string
  readonly displayCode: string
  readonly botAccountId: string
  readonly ownerJid: string
  readonly groupJid?: string
  readonly templateId: 'lonceng_kabut'
  readonly templateVersion: string
  readonly rulesVersion: string
  readonly revision: number
  readonly phase: DndPhase
  readonly act: 0 | 1 | 2 | 3
  readonly setup: DndDraftSetup
  readonly players: readonly DndPlayerState[]
  readonly activeTurnCharacterId?: string
  readonly turnSeq: number
  readonly phaseStarterCharacterId?: string
  readonly roundActedCharacterIds: readonly string[]
  readonly actedInActCharacterIds: readonly string[]
  readonly roundTimedOutOnly: boolean
  readonly actFirstBlockedCharacterIds: readonly string[]
  readonly activeMenuCode?: string
  readonly activeMenuMessageId?: string
  readonly activeMenuOptions: readonly DndDecisionOption[]
  readonly announcedTargetsByTurn: Readonly<Record<string, DndCheckTarget>>
  readonly draft?: DndActionDraft
  readonly helpOffers: readonly DndHelpOffer[]
  readonly storedBonuses: readonly DndStoredBonus[]
  readonly vote?: DndVoteState
  readonly proposalHolds: readonly DndProposalHold[]
  readonly pauses: readonly DndPauseRecord[]
  readonly clock: DndClockState
  readonly combat?: DndCombatState
  readonly sceneFacts: {
    // Act I
    readonly curiga: number
    readonly maxCuriga: 2
    readonly boatReady: boolean
    readonly barrelsKnown: boolean
    readonly barrelsLost: boolean
    readonly raftReady: boolean
    readonly attemptedActions: readonly string[]
    readonly openRoutes: readonly DndRouteId[]
    readonly chosenRoute?: DndRouteId
    readonly medicineFate: DndMedicineFate
    readonly hasKuitansi: boolean
    readonly kuitansiConfiscated: boolean
    readonly hasLetter: boolean
    readonly tirsaPromise: DndPromiseStatus
    readonly debt: DndDebtKind
    readonly recognizedByRagas: boolean
    readonly revealedClues: readonly DndClueId[]
    readonly seenNpcIds: readonly string[]
    readonly presentNpcIds: readonly string[]
    // Act II
    readonly fajar: number
    readonly maxFajar: 4
    readonly evidenceSource: DndEvidenceSource
    readonly witnessReady: boolean
    readonly citizensSafe: boolean
    readonly completedPrepActions: readonly string[]
    readonly pledgedStayCharacterIds: readonly string[]
    readonly personalMessage?: {
      readonly characterId: string
      readonly characterName: string
      readonly recipientNpcId: string
      readonly text: string
    }
    readonly pendingPersonalMessageDraft?: {
      readonly characterId: string
      readonly text: string
    }
    // Cell
    readonly cellEnteredAtLevel: number
    // Meeting / Epilogue
    readonly meetingRespondedIds: readonly string[]
    readonly meetingStatements: Readonly<Record<string, string>>
    readonly epilogueRespondedIds: readonly string[]
    readonly epilogueStatements: Readonly<Record<string, string>>
    readonly outcomePublic?: string
  }
  readonly worldSecrets: {
    /** Internal-only secrets; never copied into group output, logs, summaries, or AI inputs. */
    readonly capAsli: string
    readonly capPalsu: string
    readonly saksiRahasia: string
    readonly lokasiPiagam: string
    readonly note?: string
  }
  readonly dm: DndDmDirectives
  readonly pendingCancelQueueConfirm?: {
    readonly code: string
    readonly ownerJid: string
    readonly createdAt: number
  }
  readonly pendingLeaveConfirm?: Readonly<Record<string, { readonly code: string; readonly createdAt: number }>>
  readonly pendingEarlyEndConfirm?: {
    readonly code: string
    readonly ownerJid: string
    readonly createdAt: number
    readonly revision: number
  }
  readonly pendingAbandonArchiveConfirm?: {
    readonly code: string
    readonly groupJid: string
    readonly requestedByJid: string
    readonly revision: number
    readonly createdAt: number
  }
  readonly pendingTransitionHoldConfirm?: {
    readonly code: string
    readonly ownerJid: string
    readonly createdAt: number
  }
  readonly pendingDmActionConfirm?: {
    readonly code: string
    readonly ownerJid: string
    readonly kind: 'bisik' | 'dialog' | 'hadir' | 'kejadian' | 'adegan' | 'suasana' | 'fokus' | 'kunci' | 'buka' | 'kreatif'
    readonly publicPreview: string
    readonly payload: Readonly<Record<string, string>>
    readonly createdAt: number
  }
  readonly resultSeq: number
  readonly totalDiceRolls: number
  readonly lastActivityAt: number
  readonly ending?: DndEndingSummary
}

export interface DndDiceRollRecord {
  readonly rollSeq: number
  readonly purpose: string
  readonly actorCharacterId?: string
  readonly actorName?: string
  readonly raw: number
  readonly attribute?: DndAttribute
  readonly attributeBonus: number
  readonly situationalBonus: number
  readonly situationalSource?: string
  readonly total: number
  readonly target: number
  readonly success: boolean
}

export interface DndOutboxCommand {
  readonly destinationKind: DndDestinationKind
  readonly targetJid: string
  readonly text: string
  readonly decisionCode?: string
  readonly decisionKind?: 'menu' | 'draft' | 'vote' | 'meeting' | 'epilogue' | 'pause_release' | 'leave_confirm' | 'form' | 'other'
  readonly startsClockKind?: 'turn' | 'vote' | 'meeting' | 'epilogue'
  readonly startsClockDecisionKey?: string
  readonly clockDurationMs?: number
  readonly pauseId?: string
}

export interface DndEngineEvent {
  readonly decisionKey: string
  readonly type: string
  readonly publicText?: string
  readonly publicData?: Readonly<Record<string, unknown>>
  readonly diceRolls?: readonly DndDiceRollRecord[]
}

export interface DndEngineResult {
  readonly ok: boolean
  readonly errorCode?: string
  readonly errorPublic?: string
  readonly state: DndCampaignState
  readonly events: readonly DndEngineEvent[]
  readonly messages: readonly DndOutboxCommand[]
  readonly diceRolls: readonly DndDiceRollRecord[]
  readonly rewardGrants?: readonly { readonly actNumber: number; readonly characterId: string }[]
  readonly consumedResultSeq?: number
  readonly shouldScheduleNarratorForResultSeq?: number
}

export type DndActionInput =
  | { readonly type: 'create_draft'; readonly ownerJid: string; readonly displayCode: string; readonly title?: string; readonly maxPlayers?: 1 | 2 | 3; readonly mode?: DndMode; readonly comfortBounds?: string }
  | { readonly type: 'draft_step'; readonly ownerJid: string; readonly text: string }
  | { readonly type: 'edit_draft'; readonly ownerJid: string; readonly field: 'title' | 'max_players' | 'mode' | 'comfort_bounds' | 'role'; readonly value: string }
  | { readonly type: 'start_group'; readonly ownerJid: string; readonly groupJid: string; readonly isGroupAdmin: boolean }
  | { readonly type: 'approve_start'; readonly actorJid: string; readonly groupJid: string; readonly code: string; readonly approved: boolean; readonly isGroupAdmin: boolean }
  | { readonly type: 'join'; readonly actorJid: string; readonly groupJid: string; readonly displayName?: string; readonly canInitiatePc: boolean }
  | { readonly type: 'form_input'; readonly actorJid: string; readonly text: string }
  | { readonly type: 'form_remind'; readonly actorJid: string }
  | { readonly type: 'form_expire'; readonly actorJid: string }
  | { readonly type: 'leave_queue'; readonly actorJid: string }
  | { readonly type: 'cancel_queue_request'; readonly ownerJid: string }
  | { readonly type: 'cancel_queue_confirm'; readonly ownerJid: string; readonly code: string; readonly approved: boolean }
  | { readonly type: 'start_campaign'; readonly ownerJid: string; readonly groupJid: string }
  | { readonly type: 'select_option'; readonly actorJid: string; readonly chatJid: string; readonly code: string; readonly choice: string; readonly freeText?: string; readonly isQuoted?: boolean; readonly quotedMessageId?: string }
  | { readonly type: 'bantu_offer'; readonly actorJid: string; readonly chatJid: string; readonly code?: string; readonly optionNum?: number; readonly description?: string }
  | { readonly type: 'pass_turn'; readonly actorJid: string; readonly chatJid: string; readonly code: string }
  | { readonly type: 'pause_request'; readonly actorJid: string; readonly requesterRole: 'player' | 'owner' }
  | { readonly type: 'pause_release_request'; readonly actorJid: string; readonly inPc: boolean; readonly quotedPauseId?: string }
  | { readonly type: 'pause_release_answer'; readonly actorJid: string; readonly chatJid: string; readonly code: string; readonly choice: '1' | '2' }
  | { readonly type: 'leave_play_request'; readonly actorJid: string }
  | { readonly type: 'leave_play_confirm'; readonly actorJid: string; readonly code: string; readonly approved: boolean }
  | { readonly type: 'member_left_group_verified'; readonly actorJid: string; readonly groupJid: string }
  | { readonly type: 'return_play'; readonly actorJid: string; readonly isGroupMember: boolean }
  | { readonly type: 'clock_timeout'; readonly decisionKey: string; readonly expectedRevision?: number }
  | { readonly type: 'clock_reminder'; readonly decisionKey: string }
  | { readonly type: 'dm_command'; readonly ownerJid: string; readonly subcommand: string; readonly args: readonly string[]; readonly rawText: string }
  | { readonly type: 'dm_confirm'; readonly ownerJid: string; readonly code: string; readonly approved: boolean }
  | { readonly type: 'dm_takeover_reply'; readonly ownerJid: string; readonly resultSeq: number; readonly text: string }
  | { readonly type: 'dm_takeover_expire'; readonly resultSeq: number }
  | { readonly type: 'early_end_request'; readonly ownerJid: string }
  | { readonly type: 'early_end_confirm'; readonly ownerJid: string; readonly code: string; readonly approved: boolean }
  | { readonly type: 'abandon_archive_request'; readonly actorJid: string; readonly groupJid: string; readonly isGroupAdmin: boolean; readonly abandonedTimeoutMs: number }
  | { readonly type: 'abandon_archive_confirm'; readonly actorJid: string; readonly groupJid: string; readonly code: string; readonly approved: boolean; readonly isGroupAdmin: boolean; readonly abandonedTimeoutMs: number }
  | { readonly type: 'skip_narrative'; readonly actorJid: string }
  | { readonly type: 'personal_message_text'; readonly actorJid: string; readonly text: string }
  | { readonly type: 'personal_message_confirm'; readonly actorJid: string; readonly code: string; readonly approved: boolean }
  | { readonly type: 'statement_reply'; readonly actorJid: string; readonly chatJid: string; readonly code: string; readonly text: string }
  | { readonly type: 'dm_creative_accept'; readonly actorJid: string; readonly code: string; readonly approved: boolean }

export interface DndRng {
  rollD20(): number
}

export interface DndPublicOption {
  readonly aksi_id: string
  readonly label: string
  readonly sasaran?: readonly { readonly id: string; readonly label: string }[]
}

export type DndParsedIntent =
  | { readonly jenis: 'usulan'; readonly aksi_id: string; readonly sasaran_id?: string }
  | { readonly jenis: 'pertanyaan'; readonly topik?: string }
  | { readonly jenis: 'ambigu'; readonly kandidat?: readonly string[] }
  | { readonly jenis: 'tidak_dikenali' }

export interface DndActionParserInput {
  readonly text: string
  readonly language: 'id'
  readonly phase: DndPhase
  readonly publicContext: string
  readonly legalOptions: readonly DndPublicOption[]
}

export interface DndNarratorInput {
  readonly mode: DndMode
  readonly mood: DndMood
  readonly phase: DndPhase
  readonly resultSeq: number
  readonly publicFacts: readonly string[]
  readonly templateText: string
  readonly forbiddenTerms: readonly string[]
}

export interface DndAiAdapters {
  readonly parserEnabled: boolean
  readonly narratorEnabled: boolean
  readonly parseAction?: (input: DndActionParserInput, timeoutMs: number) => Promise<unknown>
  readonly narrateResult?: (input: DndNarratorInput, timeoutMs: number) => Promise<unknown>
}

export interface DndTemplateOpportunity {
  readonly id: string
  readonly scene: DndPhase
  readonly label: string
  readonly kind: 'check' | 'certain' | 'vote_route' | 'vote_attack' | 'vote_cell' | 'combat' | 'ability' | 'free' | 'pass'
  readonly attribute?: DndAttribute
  readonly baseTarget?: DndCheckTarget
  readonly oncePerGroup?: boolean
  readonly oncePerAct?: boolean
  readonly prerequisites: readonly string[]
  readonly targets?: readonly string[]
  readonly costsPublic: string
  readonly previewPublic: string
  readonly repeatRule: 'once_group' | 'once_act' | 'repeatable' | 'combat_only'
  readonly branches: readonly {
    readonly id: 'success' | 'failure' | 'certain'
    readonly outcomePublic: string
    readonly allowedEffects: readonly string[]
  }[]
  readonly followUps: readonly string[]
}

export interface DndTemplateDefinition {
  readonly templateId: 'lonceng_kabut'
  readonly templateVersion: string
  readonly rulesVersion: string
  readonly title: string
  readonly maxPlayers: 3
  readonly roles: Readonly<Record<DndRoleId, DndRoleStats>>
  readonly worldSecrets: {
    readonly capAsli: string
    readonly capPalsu: string
    readonly saksiRahasia: string
    readonly lokasiPiagam: string
  }
  readonly openings: Readonly<Record<Exclude<DndPhase, 'draft' | 'queue' | 'archived'>, string>>
  readonly clues: Readonly<Record<DndClueId, { readonly id: DndClueId; readonly publicSummary: string; readonly appliesTo: readonly string[] }>>
  readonly npcs: Readonly<Record<string, { readonly id: string; readonly name: string; readonly sceneIds: readonly DndPhase[]; readonly invariantLocked?: boolean }>>
  readonly dmDialogs: Readonly<Record<string, { readonly id: string; readonly npcId: string; readonly scene: DndPhase; readonly text: string }>>
  readonly dmEvents: Readonly<Record<string, { readonly id: string; readonly scene: DndPhase; readonly label: string; readonly previewPublic: string; readonly outcomePublic: string; readonly requiresBoatReady?: boolean }>>
  readonly opportunities: readonly DndTemplateOpportunity[]
  readonly endings: readonly string[]
  readonly forbiddenPreviewTerms: readonly string[]
}
