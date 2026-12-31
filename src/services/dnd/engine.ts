import {
  LONCENG_KABUT_RULES_VERSION,
  LONCENG_KABUT_TEMPLATE,
  LONCENG_KABUT_TEMPLATE_ID,
  LONCENG_KABUT_TEMPLATE_VERSION,
  buildForbiddenNarrationTerms,
} from './template-lonceng-kabut.js'
import type {
  DndActionDraft,
  DndActionInput,
  DndActionParserInput,
  DndAttribute,
  DndCampaignState,
  DndCheckTarget,
  DndClueId,
  DndCombatState,
  DndDecisionOption,
  DndDiceRollRecord,
  DndDifficulty,
  DndEndingSummary,
  DndEngineEvent,
  DndEngineResult,
  DndHelpOffer,
  DndMode,
  DndNarratorInput,
  DndOutboxCommand,
  DndPauseRecord,
  DndPlayerState,
  DndProposalCondition,
  DndProposalHold,
  DndPublicOption,
  DndRng,
  DndRoleCustomization,
  DndRoleId,
  DndRouteId,
  DndStoredBonus,
  DndVoteState,
} from './types.js'

export const DND_TURN_REMINDER_MS = 60_000
export const DND_TURN_TIMEOUT_MS = 120_000
export const DND_VOTE_TIMEOUT_MS = 30_000
export const DND_MEETING_TIMEOUT_MS = 60_000
export const DND_EPILOGUE_TIMEOUT_MS = 60_000
export const DND_FORM_REMINDER_MS = 10 * 60_000
export const DND_FORM_TIMEOUT_MS = 20 * 60_000
export const DND_TAKEOVER_TIMEOUT_MS = 15_000
export const DND_START_APPROVAL_TTL_MS = 5 * 60_000

const DIFFICULTY_TARGET: Record<DndDifficulty, DndCheckTarget> = {
  mudah: 8,
  biasa: 12,
  sulit: 16,
}

function defaultRoleCustomizations(): DndRoleCustomization[] {
  return (['penjaga', 'pengintai', 'cendekiawan'] as const).map((roleId) => ({
    roleId,
    displayName: LONCENG_KABUT_TEMPLATE.roles[roleId].defaultName,
    description: LONCENG_KABUT_TEMPLATE.roles[roleId].defaultDescription,
    enabled: true,
  }))
}

export function createInitialCampaignState(params: {
  readonly campaignId: string
  readonly displayCode: string
  readonly botAccountId: string
  readonly ownerJid: string
  readonly now: number
  readonly title?: string
  readonly maxPlayers?: 1 | 2 | 3
  readonly mode?: 'ketat' | 'longgar'
  readonly comfortBounds?: string
}): DndCampaignState {
  const readyImmediately = Boolean(params.title && params.maxPlayers && params.mode)
  return {
    campaignId: params.campaignId,
    displayCode: params.displayCode.toUpperCase(),
    botAccountId: params.botAccountId,
    ownerJid: params.ownerJid,
    templateId: LONCENG_KABUT_TEMPLATE_ID,
    templateVersion: LONCENG_KABUT_TEMPLATE_VERSION,
    rulesVersion: LONCENG_KABUT_RULES_VERSION,
    revision: 1,
    phase: 'draft',
    act: 0,
    setup: {
      step: readyImmediately ? 'preview' : 'title',
      templateId: LONCENG_KABUT_TEMPLATE_ID,
      title: params.title?.trim() || 'Lonceng Kabut',
      maxPlayers: params.maxPlayers ?? 3,
      mode: params.mode ?? 'ketat',
      comfortBounds: params.comfortBounds?.trim() || 'Tanpa kekerasan grafis, aman untuk meja santai.',
      roles: defaultRoleCustomizations(),
      draftRevision: 1,
    },
    players: [],
    turnSeq: 0,
    roundActedCharacterIds: [],
    actedInActCharacterIds: [],
    roundTimedOutOnly: true,
    actFirstBlockedCharacterIds: [],
    activeMenuOptions: [],
    announcedTargetsByTurn: {},
    helpOffers: [],
    storedBonuses: [],
    proposalHolds: [],
    pauses: [],
    clock: {
      startedAt: null,
      deadlineAt: null,
      remainingMs: null,
      reminderSent: false,
      turnReminderSent: false,
    },
    sceneFacts: {
      curiga: 0,
      maxCuriga: 2,
      boatReady: false,
      barrelsKnown: false,
      barrelsLost: false,
      raftReady: false,
      attemptedActions: [],
      openRoutes: [],
      medicineFate: 'gerobak',
      hasKuitansi: false,
      kuitansiConfiscated: false,
      hasLetter: false,
      tirsaPromise: 'none',
      debt: 'none',
      recognizedByRagas: false,
      revealedClues: [],
      seenNpcIds: ['banu', 'tirsa', 'ibu_obat'],
      presentNpcIds: ['banu', 'tirsa', 'ibu_obat'],
      fajar: 0,
      maxFajar: 4,
      evidenceSource: 'none',
      witnessReady: false,
      citizensSafe: false,
      completedPrepActions: [],
      pledgedStayCharacterIds: [],
      cellEnteredAtLevel: 1,
      meetingRespondedIds: [],
      meetingStatements: {},
      epilogueRespondedIds: [],
      epilogueStatements: {},
    },
    worldSecrets: { ...LONCENG_KABUT_TEMPLATE.worldSecrets },
    dm: {
      mood: 'tenang',
      transitionHoldAfterAct1: false,
      transitionHoldConfirmed: false,
      lockedNpcs: ['ragas', 'lonceng'],
      whispers: [],
      takeoverActive: false,
    },
    resultSeq: 0,
    totalDiceRolls: 0,
    lastActivityAt: params.now,
  }
}

// --- Pure helper selectors ---

function fail(
  state: DndCampaignState,
  errorCode: string,
  errorPublic: string,
  replyTo?: { destinationKind: DndOutboxCommand['destinationKind']; targetJid: string },
): DndEngineResult {
  const messages: DndOutboxCommand[] = replyTo
    ? [{ destinationKind: replyTo.destinationKind, targetJid: replyTo.targetJid, text: errorPublic, decisionKind: 'other' }]
    : []
  return { ok: false, errorCode, errorPublic, state, events: [], messages, diceRolls: [] }
}

function nextRev(state: DndCampaignState): number {
  return state.revision + 1
}

function makeCode(prefix: string, rev: number): string {
  return `${prefix}${rev}`
}

function activePlayers(state: DndCampaignState): DndPlayerState[] {
  return [...state.players]
    .filter((p) => p.status === 'active')
    .sort((a, b) => a.joinOrder - b.joinOrder)
}

function activeFighters(state: DndCampaignState): DndPlayerState[] {
  return [...state.players]
    .filter((p) => p.status === 'active' && !p.downed && !p.fled)
    .sort((a, b) => a.joinOrder - b.joinOrder)
}

function activeVoters(state: DndCampaignState): DndPlayerState[] {
  return activePlayers(state).filter((p) => !p.fled)
}

function findPlayerByJid(state: DndCampaignState, jid: string): DndPlayerState | undefined {
  return state.players.find((p) => p.accountJid === jid)
}

function findPlayerById(state: DndCampaignState, id: string): DndPlayerState | undefined {
  return state.players.find((p) => p.characterId === id)
}

function updatePlayer(
  state: DndCampaignState,
  characterId: string,
  updater: (p: DndPlayerState) => DndPlayerState,
): readonly DndPlayerState[] {
  return state.players.map((p) => (p.characterId === characterId ? updater(p) : p))
}

function attributeBonus(player: DndPlayerState, attr: DndAttribute): number {
  const stats = LONCENG_KABUT_TEMPLATE.roles[player.roleId]
  return stats[attr]
}

function bestAttackAttribute(player: DndPlayerState): { attr: DndAttribute; bonus: number } {
  const stats = LONCENG_KABUT_TEMPLATE.roles[player.roleId]
  if (stats.kuat >= stats.gesit && stats.kuat >= stats.akal) return { attr: 'kuat', bonus: stats.kuat }
  if (stats.gesit >= stats.akal) return { attr: 'gesit', bonus: stats.gesit }
  return { attr: 'akal', bonus: stats.akal }
}

function evidenceReady(state: DndCampaignState): boolean {
  return state.sceneFacts.evidenceSource !== 'none'
}

function hasAnyDocument(state: DndCampaignState): boolean {
  const usableKuitansi = state.sceneFacts.hasKuitansi && !state.sceneFacts.kuitansiConfiscated
  return usableKuitansi || state.sceneFacts.hasLetter
}

function medicineArrived(state: DndCampaignState): boolean {
  return state.sceneFacts.medicineFate === 'tiba'
}

function activeEnemies(combat?: DndCombatState) {
  return combat ? combat.enemies.filter((e) => e.active && !e.defeated && e.hp > 0) : []
}

function nextCircularPlayer(
  state: DndCampaignState,
  afterCharacterId: string | undefined,
  predicate: (p: DndPlayerState) => boolean,
): DndPlayerState | undefined {
  const ordered = [...state.players].sort((a, b) => a.joinOrder - b.joinOrder)
  if (ordered.length === 0) return undefined
  const startIdx = afterCharacterId ? ordered.findIndex((p) => p.characterId === afterCharacterId) : -1
  for (let i = 1; i <= ordered.length; i++) {
    const candidate = ordered[(startIdx + i + ordered.length) % ordered.length]
    if (candidate && predicate(candidate)) return candidate
  }
  return undefined
}

function routeDisplayName(routeId: DndRouteId): string {
  switch (routeId) {
    case 'sungai':
      return 'sungai (perahu)'
    case 'izin_tirsa':
      return 'izin Tirsa'
    case 'titian':
      return 'titian warga'
    case 'kuitansi':
      return 'jalur kuitansi'
  }
}

function computeProposalCondition(
  state: DndCampaignState,
  kind: DndVoteState['kind'],
  routeId?: DndRouteId,
  targetId?: string,
): DndProposalCondition {
  const voters = activeVoters(state)
    .map((p) => p.characterId)
    .sort()

  if (kind === 'route' && routeId) {
    const eligible = state.phase === 'jembatan' && state.sceneFacts.openRoutes.includes(routeId)
    let costsAndPromises = ''
    let sharedOutcome = ''
    if (routeId === 'sungai') {
      costsAndPromises = 'tanpa_utang_tidak_dikenali'
      sharedOutcome = state.sceneFacts.raftReady ? 'dengan_obat' : 'tanpa_obat'
    } else if (routeId === 'izin_tirsa') {
      costsAndPromises = 'surat_dan_janji_tirsa_tidak_dikenali'
      sharedOutcome = 'dengan_obat'
    } else if (routeId === 'titian') {
      costsAndPromises = 'utang_warga_tidak_dikenali'
      sharedOutcome = 'dengan_obat'
    } else {
      costsAndPromises = 'dikenali_ragas_kuitansi_tetap'
      sharedOutcome = 'dengan_obat'
    }
    return { eligible, costsAndPromises, sharedOutcome, eligibleVoterIds: voters }
  }

  if (kind === 'opening_attack') {
    const eligible = state.phase === 'jembatan' && (targetId === 'banu' || targetId === 'tirsa')
    return {
      eligible,
      costsAndPromises: 'mulai_laga_saat_lempar_dikunci',
      sharedOutcome: `target:${targetId ?? 'banu'}`,
      eligibleVoterIds: voters,
    }
  }

  if (kind === 'cell_debt') {
    return {
      eligible: state.phase === 'sel',
      costsAndPromises: 'utang_nelayan_dikenali_ragas',
      sharedOutcome: 'bebas_dari_sel',
      eligibleVoterIds: voters,
    }
  }

  if (kind === 'cell_unlock') {
    return {
      eligible: state.phase === 'sel',
      costsAndPromises: 'gagal_utang_nelayan_dikenali_ragas',
      sharedOutcome: 'uji_gesit_12_tanpa_suara_kedua',
      eligibleVoterIds: voters,
    }
  }

  if (kind === 'cell_bad_end') {
    return {
      eligible: state.phase === 'sel',
      costsAndPromises: 'bulat_tanpa_hadiah_atau_rapat',
      sharedOutcome: 'arsip_akhir_buruk',
      eligibleVoterIds: voters,
    }
  }

  return {
    eligible: state.phase === 'alun_alun' && isEarlyMeetingEligible(state),
    costsAndPromises: `tutup_persiapan:fajar_${state.sceneFacts.fajar}:surat_${state.sceneFacts.hasLetter ? state.sceneFacts.tirsaPromise : 'none'}:utang_${state.sceneFacts.debt}`,
    sharedOutcome: `bukti_${state.sceneFacts.evidenceSource}:saksi_${state.sceneFacts.witnessReady}:warga_${state.sceneFacts.citizensSafe}`,
    eligibleVoterIds: voters,
  }
}

function sameCondition(a: DndProposalCondition, b: DndProposalCondition): boolean {
  return (
    a.eligible === b.eligible &&
    a.costsAndPromises === b.costsAndPromises &&
    a.sharedOutcome === b.sharedOutcome &&
    a.eligibleVoterIds.length === b.eligibleVoterIds.length &&
    a.eligibleVoterIds.every((v, i) => v === b.eligibleVoterIds[i])
  )
}

function proposalKeyFor(act: number, scene: DndCampaignState['phase'], kind: DndVoteState['kind'], targetId?: string): string {
  return `${act}:${scene}:${kind}:${targetId ?? 'default'}`
}

function isProposalHeld(state: DndCampaignState, proposalKey: string): DndProposalHold | undefined {
  return state.proposalHolds.find((h) => h.proposalKey === proposalKey)
}

function reconcileProposalHolds(state: DndCampaignState): readonly DndProposalHold[] {
  const kept: DndProposalHold[] = []
  for (const hold of state.proposalHolds) {
    if (hold.act !== state.act || hold.scene !== state.phase) continue
    const routeId = hold.kind === 'route' ? (hold.targetId as DndRouteId | undefined) : undefined
    const currentCond = computeProposalCondition(state, hold.kind, routeId, hold.targetId)
    if (!currentCond.eligible) continue
    if (!sameCondition(hold.condition, currentCond)) continue
    kept.push(hold)
  }
  return kept
}

function markHoldOpportunityCompleted(
  state: DndCampaignState,
  completedCharacterId: string,
): readonly DndProposalHold[] {
  const next: DndProposalHold[] = []
  for (const hold of reconcileProposalHolds(state)) {
    if (!hold.condition.eligibleVoterIds.includes(completedCharacterId)) {
      next.push(hold)
      continue
    }
    const updated = hold.completedVoterIds.includes(completedCharacterId)
      ? hold.completedVoterIds
      : [...hold.completedVoterIds, completedCharacterId]
    const allDone = hold.condition.eligibleVoterIds.every((id) => updated.includes(id))
    if (!allDone) {
      next.push({ ...hold, completedVoterIds: updated })
    }
  }
  return next
}

function isAct2AllThreeReady(state: DndCampaignState): boolean {
  return evidenceReady(state) && state.sceneFacts.witnessReady && state.sceneFacts.citizensSafe
}

function hasRelevantPrepRemaining(state: DndCampaignState): boolean {
  const f = state.sceneFacts
  if (!evidenceReady(state)) {
    if (hasAnyDocument(state) && !f.completedPrepActions.includes('ajukan_dokumen')) return true
    if (!f.completedPrepActions.includes('salin_piagam')) return true
  }
  if (!f.witnessReady) {
    if (medicineArrived(state) && !f.completedPrepActions.includes('jemput_mira')) return true
    if (!f.completedPrepActions.includes('bujuk_pencatat')) return true
  }
  if (!f.citizensSafe) {
    if (f.debt !== 'none' && !f.completedPrepActions.includes('bayar_utang')) return true
    if (!f.completedPrepActions.includes('lindungi_warga')) return true
  }
  if ((!evidenceReady(state) || !f.witnessReady) && !f.completedPrepActions.includes('jaminan_pribadi')) {
    return true
  }
  if (evidenceReady(state) && f.hasLetter && f.tirsaPromise === 'unpaid' && !f.completedPrepActions.includes('antar_surat')) {
    return true
  }
  if (f.debt !== 'none' && !f.completedPrepActions.includes('bayar_utang')) return true
  return false
}

function isEarlyMeetingEligible(state: DndCampaignState): boolean {
  if (state.phase !== 'alun_alun' || state.sceneFacts.fajar >= state.sceneFacts.maxFajar) return false
  return isAct2AllThreeReady(state) || !hasRelevantPrepRemaining(state)
}

function getTargetForAction(
  state: DndCampaignState,
  actionId: string,
  baseTarget: DndCheckTarget,
): { target: DndCheckTarget; usesOverride: boolean } {
  const key = `${state.turnSeq}:${actionId}`
  const existing = state.announcedTargetsByTurn[key]
  if (existing !== undefined) {
    const reservedMatch = state.dm.difficultyOverride?.reservedActionKey === key && !state.dm.difficultyOverride.used
    return { target: existing, usesOverride: reservedMatch }
  }
  const ov = state.dm.difficultyOverride
  if (
    ov &&
    !ov.used &&
    actionId !== 'serang' &&
    actionId !== 'bertahan' &&
    (!ov.reservedActionKey || ov.reservedActionKey === key)
  ) {
    return { target: ov.target, usesOverride: true }
  }
  return { target: baseTarget, usesOverride: false }
}

function formatTargetHint(state: DndCampaignState, actionId: string, baseTarget: DndCheckTarget): string {
  const key = `${state.turnSeq}:${actionId}`
  const announced = state.announcedTargetsByTurn[key]
  if (announced !== undefined) return String(announced)
  const ov = state.dm.difficultyOverride
  if (ov && !ov.used && !ov.reservedActionKey && actionId !== 'serang') {
    return 'target saat dipilih'
  }
  return String(baseTarget)
}

function obligationsWarning(state: DndCampaignState): string {
  const parts: string[] = []
  if (state.sceneFacts.hasLetter && state.sceneFacts.tirsaPromise === 'unpaid') {
    parts.push('surat Tirsa belum diantar (janji akan tersisa di ringkasan rapat)')
  }
  if (state.sceneFacts.debt !== 'none') {
    parts.push(`utang kepada ${state.sceneFacts.debt} belum lunas`)
  }
  return parts.length > 0 ? `Perhatian kewajiban tersisa: ${parts.join('; ')}.` : ''
}

function availableClueOptionsForAbility(
  state: DndCampaignState,
  player: DndPlayerState,
): readonly { clueId: DndClueId; label: string; allowedActionIds: readonly string[]; allowedTargetIds?: readonly string[] }[] {
  const ability = LONCENG_KABUT_TEMPLATE.roles[player.roleId].abilityId
  const f = state.sceneFacts
  const out: { clueId: DndClueId; label: string; allowedActionIds: readonly string[]; allowedTargetIds?: readonly string[] }[] = []

  if (ability === 'intai') {
    if (state.phase === 'jembatan') {
      if (!f.attemptedActions.includes('menyelinap')) {
        out.push({
          clueId: 'arus_dan_tong',
          label: 'Intai dermaga (arus dan jalur perahu → +2 Menyelinap)',
          allowedActionIds: ['menyelinap'],
        })
      }
    } else if (state.phase === 'pos') {
      out.push({
        clueId: 'jalan_mundur_pos',
        label: 'Intai jalan mundur di pos (+2 Kabur)',
        allowedActionIds: ['kabur'],
      })
    } else if (state.phase === 'sel') {
      out.push({
        clueId: 'kait_sel',
        label: 'Intai kait sel (+2 Buka kunci)',
        allowedActionIds: ['sel_buka_kunci'],
      })
    } else if (state.phase === 'alun_alun' && !evidenceReady(state) && !f.completedPrepActions.includes('salin_piagam')) {
      out.push({
        clueId: 'pijakan_menara',
        label: 'Intai menara (+2 Salin piagam)',
        allowedActionIds: ['salin_piagam'],
      })
    }
  } else if (ability === 'telaah') {
    if (state.phase === 'jembatan' && !f.attemptedActions.includes('minta_izin')) {
      out.push({
        clueId: 'kecemasan_tirsa',
        label: 'Telaah Tirsa (+2 Minta izin)',
        allowedActionIds: ['minta_izin'],
      })
    } else if (state.phase === 'pos') {
      for (const enemy of activeEnemies(state.combat)) {
        out.push({
          clueId: enemy.id === 'banu' ? 'sikap_penjaga_banu' : 'sikap_penjaga_tirsa',
          label: `Telaah ${enemy.name} (+2 Serang/Bujuk ${enemy.name})`,
          allowedActionIds: ['serang', 'bujuk_mundur'],
          allowedTargetIds: [enemy.id],
        })
      }
    } else if (state.phase === 'alun_alun' && !f.witnessReady && !f.completedPrepActions.includes('bujuk_pencatat')) {
      out.push({
        clueId: 'pencatat_takut',
        label: 'Telaah pencatat upeti (+2 Bujuk pencatat)',
        allowedActionIds: ['bujuk_pencatat'],
      })
    }
  } else if (ability === 'lindungi') {
    out.push({
      clueId: 'tong_dermaga', // placeholder ignored for shield/boost
      label: 'Lindungi: perisai 3 HP berikutnya (diri atau teman)',
      allowedActionIds: ['__shield__'],
    })
    if (state.phase === 'jembatan' && !f.attemptedActions.includes('angkat_gerobak')) {
      out.push({
        clueId: 'tong_dermaga',
        label: 'Lindungi: +2 uji Kuat Angkat gerobak',
        allowedActionIds: ['angkat_gerobak'],
      })
    }
    if (state.phase === 'jembatan' && f.boatReady && f.barrelsKnown && !f.barrelsLost && !f.attemptedActions.includes('apungkan_peti')) {
      out.push({
        clueId: 'tong_dermaga',
        label: 'Lindungi: +2 uji Kuat Apungkan peti',
        allowedActionIds: ['apungkan_peti'],
      })
    }
    if (state.phase === 'alun_alun' && !f.citizensSafe && !f.completedPrepActions.includes('lindungi_warga')) {
      out.push({
        clueId: 'tong_dermaga',
        label: 'Lindungi: +2 uji Kuat Lindungi warga',
        allowedActionIds: ['lindungi_warga'],
      })
    }
  }

  return out
}

export function buildMenuOptions(state: DndCampaignState): DndDecisionOption[] {
  const actor = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
  if (!actor) return []
  const f = state.sceneFacts
  const options: DndDecisionOption[] = []
  let num = 1
  const push = (opt: Omit<DndDecisionOption, 'num'>) => {
    options.push({ ...opt, num: num++ })
  }

  if (state.phase === 'jembatan') {
    if (!f.attemptedActions.includes('menyelinap')) {
      push({
        kind: 'action',
        actionId: 'menyelinap',
        label: `Menyelinap ke perahu · Gesit ${formatTargetHint(state, 'menyelinap', 12)}`,
      })
    }
    if (!f.attemptedActions.includes('minta_izin')) {
      push({
        kind: 'action',
        actionId: 'minta_izin',
        label: `Minta izin membawa obat · Akal ${formatTargetHint(state, 'minta_izin', 12)}`,
      })
    }
    if (!f.attemptedActions.includes('angkat_gerobak')) {
      push({
        kind: 'action',
        actionId: 'angkat_gerobak',
        label: `Angkat gerobak · Kuat ${formatTargetHint(state, 'angkat_gerobak', 12)}`,
      })
    }
    if (f.boatReady && !f.barrelsLost && !f.barrelsKnown) {
      push({ kind: 'action', actionId: 'periksa_dermaga', label: 'Periksa dermaga (gratis)' })
    }
    if (f.boatReady && f.barrelsKnown && !f.barrelsLost && !f.attemptedActions.includes('apungkan_peti')) {
      push({
        kind: 'action',
        actionId: 'apungkan_peti',
        label: `Apungkan peti (rakit) · Kuat ${formatTargetHint(state, 'apungkan_peti', 12)}`,
      })
    }
    if (f.hasKuitansi && !f.kuitansiConfiscated && !f.openRoutes.includes('kuitansi')) {
      push({
        kind: 'action',
        actionId: 'tunjukkan_kuitansi_tenang',
        label: 'Tunjukkan kuitansi (buka rute kuitansi, aksi pasti)',
      })
    }
    const blockedByActFirst = state.actFirstBlockedCharacterIds.some((id) => {
      const p = findPlayerById(state, id)
      return p && p.status === 'active'
    })
    if (!blockedByActFirst) {
      for (const route of f.openRoutes) {
        const key = proposalKeyFor(1, 'jembatan', 'route', route)
        if (isProposalHeld(state, key)) continue
        const obatNote =
          route === 'sungai' ? (f.raftReady ? 'dengan obat' : 'tanpa obat') : 'dengan obat'
        const costNote =
          route === 'izin_tirsa'
            ? 'surat+janji Tirsa'
            : route === 'titian'
              ? 'utang warga'
              : route === 'kuitansi'
                ? 'dikenali Ragas'
                : 'tanpa utang'
        push({
          kind: 'action',
          actionId: `berangkat_${route}`,
          targetId: route,
          label: `Berangkat lewat ${routeDisplayName(route)} (${obatNote}, ${costNote}, suara)`,
        })
      }
    }
    const atkKey = proposalKeyFor(1, 'jembatan', 'opening_attack', 'banu')
    if (!isProposalHeld(state, atkKey)) {
      push({ kind: 'action', actionId: 'serang_pembuka', targetId: 'banu', label: 'Serang Banu lebih dulu (suara)' })
    }
    const atkTirsaKey = proposalKeyFor(1, 'jembatan', 'opening_attack', 'tirsa')
    if (!isProposalHeld(state, atkTirsaKey)) {
      push({ kind: 'action', actionId: 'serang_pembuka', targetId: 'tirsa', label: 'Serang Tirsa lebih dulu (suara)' })
    }
  } else if (state.phase === 'pos' && state.combat) {
    for (const enemy of activeEnemies(state.combat)) {
      push({
        kind: 'action',
        actionId: 'serang',
        targetId: enemy.id,
        label: `Serang ${enemy.name} (${enemy.hp}/${enemy.maxHp} HP, pertahanan ${enemy.defense})`,
      })
    }
    push({ kind: 'action', actionId: 'bertahan', label: 'Bertahan (pertahanan 12, -2 pukulan pertama)' })
    push({
      kind: 'action',
      actionId: 'kabur',
      label: `Kabur · Gesit ${formatTargetHint(state, 'kabur', 12)}`,
    })
    if (state.combat.medicineThreatActive && !state.combat.medicineSecured) {
      push({ kind: 'action', actionId: 'amankan_obat', label: 'Amankan peti obat (aksi pasti)' })
    }
    if (f.hasKuitansi && !f.kuitansiConfiscated) {
      push({
        kind: 'action',
        actionId: 'tunjukkan_kuitansi_laga',
        label: 'Tunjukkan kuitansi (damai)',
      })
    }
    const remainingEnemies = activeEnemies(state.combat)
    if (
      !(f.hasKuitansi && !f.kuitansiConfiscated) &&
      state.combat.initialEnemyCount === 2 &&
      remainingEnemies.length === 1 &&
      !state.combat.bujukMundurUsed
    ) {
      const targetEnemy = remainingEnemies[0]
      push({
        kind: 'action',
        actionId: 'bujuk_mundur',
        targetId: targetEnemy.id,
        label: `Bujuk mundur ${targetEnemy.name} · Akal ${formatTargetHint(state, 'bujuk_mundur', 12)} (sekali)`,
      })
    }
  } else if (state.phase === 'sel') {
    if (!isProposalHeld(state, proposalKeyFor(1, 'sel', 'cell_debt', 'sel_utang'))) {
      push({
        kind: 'action',
        actionId: 'sel_utang',
        label: 'Bebas dengan utang kepada nelayan (suara mayoritas)',
      })
    }
    if (!isProposalHeld(state, proposalKeyFor(1, 'sel', 'cell_unlock', 'sel_buka_kunci'))) {
      push({
        kind: 'action',
        actionId: 'sel_buka_kunci',
        label: `Buka kunci · Gesit ${formatTargetHint(state, 'sel_buka_kunci', 12)} (gagal = utang nelayan, suara mayoritas)`,
      })
    }
    if (!isProposalHeld(state, proposalKeyFor(1, 'sel', 'cell_bad_end', 'sel_akhir_buruk'))) {
      push({
        kind: 'action',
        actionId: 'sel_akhir_buruk',
        label: 'Akhiri cerita di sel (persetujuan bulat, tanpa hadiah)',
      })
    }
  } else if (state.phase === 'alun_alun') {
    if (!evidenceReady(state) && hasAnyDocument(state) && !f.completedPrepActions.includes('ajukan_dokumen')) {
      const usableKuitansi = f.hasKuitansi && !f.kuitansiConfiscated
      if (f.hasLetter && usableKuitansi) {
        push({
          kind: 'action',
          actionId: 'ajukan_dokumen',
          targetId: 'surat',
          label: 'Ajukan surat · Bukti siap, janji lunas (+1 Fajar)',
        })
        push({
          kind: 'action',
          actionId: 'ajukan_dokumen',
          targetId: 'kuitansi',
          label: 'Ajukan kuitansi · Bukti saja, surat masih harus diantar (+1 Fajar)',
        })
      } else if (f.hasLetter) {
        push({
          kind: 'action',
          actionId: 'ajukan_dokumen',
          targetId: 'surat',
          label: 'Ajukan surat · Bukti siap, janji lunas (+1 Fajar)',
        })
      } else {
        push({
          kind: 'action',
          actionId: 'ajukan_dokumen',
          targetId: 'kuitansi',
          label: 'Ajukan kuitansi · Bukti saja (+1 Fajar)',
        })
      }
    }
    if (evidenceReady(state) && f.hasLetter && f.tirsaPromise === 'unpaid' && !f.completedPrepActions.includes('antar_surat')) {
      push({
        kind: 'action',
        actionId: 'antar_surat',
        label: 'Antar surat kepada kepala desa · janji Tirsa lunas (+1 Fajar)',
      })
    }
    if (!evidenceReady(state) && !f.completedPrepActions.includes('salin_piagam')) {
      push({
        kind: 'action',
        actionId: 'salin_piagam',
        label: `Salin piagam · Gesit ${formatTargetHint(state, 'salin_piagam', 12)} (+1 Fajar)`,
      })
    }
    if (!f.witnessReady && medicineArrived(state) && !f.completedPrepActions.includes('jemput_mira')) {
      push({
        kind: 'action',
        actionId: 'jemput_mira',
        label: 'Jemput Tabib Mira (pasti Saksi, +1 Fajar)',
      })
    }
    if (!f.witnessReady && !f.completedPrepActions.includes('bujuk_pencatat')) {
      push({
        kind: 'action',
        actionId: 'bujuk_pencatat',
        label: `Bujuk pencatat upeti · Akal ${formatTargetHint(state, 'bujuk_pencatat', 12)} (+1 Fajar)`,
      })
    }
    if (!f.citizensSafe && !f.completedPrepActions.includes('lindungi_warga')) {
      push({
        kind: 'action',
        actionId: 'lindungi_warga',
        label: `Lindungi warga · Kuat ${formatTargetHint(state, 'lindungi_warga', 12)} (+1 Fajar)`,
      })
    }
    if (f.debt !== 'none' && !f.completedPrepActions.includes('bayar_utang')) {
      push({
        kind: 'action',
        actionId: 'bayar_utang',
        label: `Bayar utang (${f.debt}, pasti lunas & warga aman, +1 Fajar)`,
      })
    }
    if ((!evidenceReady(state) || !f.witnessReady) && !f.completedPrepActions.includes('jaminan_pribadi')) {
      if (!evidenceReady(state)) {
        push({
          kind: 'action',
          actionId: 'jaminan_pribadi',
          targetId: 'bukti',
          label: 'Jaminan pribadi untuk Bukti (tinggal sebulan menjaga pengarsip, +1 Fajar)',
        })
      }
      if (!f.witnessReady) {
        push({
          kind: 'action',
          actionId: 'jaminan_pribadi',
          targetId: 'saksi',
          label: 'Jaminan pribadi untuk Saksi (tinggal sebulan menjaga pengarsip, +1 Fajar)',
        })
      }
    }
    if (isAct2AllThreeReady(state) && f.fajar < f.maxFajar && !f.completedPrepActions.includes('titip_urusan')) {
      push({
        kind: 'action',
        actionId: 'titip_urusan',
        targetId: 'mira',
        label: 'Titip urusan pribadi kepada tokoh (+1 Fajar, tanpa jaminan hasil)',
      })
    }
    if (isEarlyMeetingEligible(state) && !isProposalHeld(state, proposalKeyFor(2, 'alun_alun', 'early_meeting', 'rapat_dini'))) {
      push({
        kind: 'action',
        actionId: 'rapat_dini',
        label: 'Mulai rapat lebih awal (suara mayoritas, tutup persiapan)',
      })
    }
  }

  // Always offer role ability options if unused this act and applicable
  if (actor.abilityUsedAct !== state.act) {
    const abilityOpts = availableClueOptionsForAbility(state, actor)
    if (abilityOpts.length > 0) {
      push({ kind: 'other', actionId: '__ability_menu__', label: `Kemampuan: ${LONCENG_KABUT_TEMPLATE.roles[actor.roleId].abilityLabel}` })
    }
  }
  push({ kind: 'pass', actionId: 'lewat', label: state.phase === 'alun_alun' ? 'Lewat (+1 Fajar)' : 'Lewat' })

  return options
}

export function buildPublicLegalOptions(state: DndCampaignState): DndPublicOption[] {
  const opts = buildMenuOptions(state)
  const grouped = new Map<string, { label: string; sasaran: { id: string; label: string }[] }>()
  for (const opt of opts) {
    if (!opt.actionId || opt.actionId === '__ability_menu__') continue
    const prev = grouped.get(opt.actionId) ?? { label: opt.label, sasaran: [] }
    if (opt.targetId) {
      prev.sasaran.push({ id: opt.targetId, label: opt.label })
    }
    grouped.set(opt.actionId, prev)
  }
  return [...grouped.entries()].map(([aksi_id, v]) => ({
    aksi_id,
    label: v.label,
    ...(v.sasaran.length > 0 ? { sasaran: v.sasaran } : {}),
  }))
}

export function buildAiParserInput(state: DndCampaignState, text: string): DndActionParserInput {
  return {
    text,
    language: 'id',
    phase: state.phase,
    publicContext: buildPublicStatus(state),
    legalOptions: buildPublicLegalOptions(state),
  }
}

export function buildAiNarratorInput(
  state: DndCampaignState,
  resultSeq: number,
  publicFacts: readonly string[],
  templateText: string,
  extraSecretMarkers: readonly string[] = [],
): DndNarratorInput {
  return {
    mode: state.setup.mode,
    mood: state.dm.mood,
    phase: state.phase,
    resultSeq,
    publicFacts: [...publicFacts],
    templateText,
    forbiddenTerms: buildForbiddenNarrationTerms({
      hasKuitansi: state.sceneFacts.hasKuitansi,
      recognizedByRagas: state.sceneFacts.recognizedByRagas,
      revealedClues: state.sceneFacts.revealedClues,
      privateReasons: state.players.map((p) => p.privateReason ?? '').filter(Boolean),
      whispers: state.dm.whispers.map((w) => w.privateText),
      worldSecretMarkers: [
        state.worldSecrets.capAsli,
        state.worldSecrets.capPalsu,
        state.worldSecrets.saksiRahasia,
        state.worldSecrets.lokasiPiagam,
        ...(state.worldSecrets.note ? [state.worldSecrets.note] : []),
        ...extraSecretMarkers,
      ],
    }),
  }
}

export function buildPublicHelp(
  role: 'group' | 'owner_pc' | 'player_pc' | 'left_pc',
  prefix = '!',
): string {
  if (role === 'left_pc') {
    return [
      '*Bantuan D&D (PC)*',
      `• Kelola jeda kenyamanan milikmu sendiri: \`${prefix}dnd siap <kode>\``,
      '• Menjawab kartu pelepasan: balas kartu atau ketik `!dnd jawab <kode_kartu> 1|2`.',
      '• Setelah keluar permanen, akses hanya terbatas untuk mengelola jedamu sendiri.',
    ].join('\n')
  }
  if (role === 'owner_pc') {
    return [
      '*Bantuan D&D — Pemilik / DM (PC)*',
      `• \`${prefix}dnd create\` — buat draf campaign baru`,
      `• \`${prefix}dnd edit <kode> <field> <nilai>\` — ubah draf / batas slot`,
      `• \`${prefix}dnd pilih <kode>\` — pilih konteks campaign aktif`,
      `• \`${prefix}dnd jawab <kode> <isi>\` — jawab formulir / konfirmasi`,
      `• \`${prefix}dnd siap <kode>\` — kelola jeda kenyamanan milik sendiri`,
      `• \`${prefix}dm\` (atau \`${prefix}dnd dm\`) — adegan, bisik, suasana, fokus, dialog, hadir, kejadian, kunci/buka tokoh, sulit mudah|biasa|sulit, takeover/auto, jeda/lanjut, babak tutup/buka, selesai, batal`,
    ].join('\n')
  }
  if (role === 'player_pc') {
    return [
      '*Bantuan D&D — Pemain (PC)*',
      `• \`${prefix}dnd karakter <kode>\` — isi atau lihat kartu karaktermu sendiri`,
      `• \`${prefix}dnd pilih <kode>\` — pilih konteks campaign`,
      `• \`${prefix}dnd jawab <kode> <isi>\` — jawab formulir, konfirmasi, atau kartu jeda`,
      `• \`${prefix}dnd keluar\` — konfirmasi keluar permanen dari campaign`,
      `• \`${prefix}dnd siap <kode>\` — kelola/cabut jeda kenyamanan milik sendiri (tetap bisa dipakai sesudah keluar permanen)`,
    ].join('\n')
  }
  return [
    '*Bantuan D&D — Grup*',
    `• \`${prefix}dnd list\` — daftar antrean terbuka di grup ini`,
    `• \`${prefix}dnd start [kode]\` — buka pendaftaran (pemilik)`,
    `• \`${prefix}dnd join\` — pesan slot dan lanjutkan karakter di PC`,
    `• \`${prefix}dnd mulai\` — mulai cerita (pemilik; minimal 1 dan semua siap)`,
    `• \`${prefix}dnd status\` — lihat status publik, HP, ancaman, dan giliran`,
    `• \`${prefix}dnd aksi <kode> <nomor|teks>\` — pilih aksi utama`,
    `• \`${prefix}dnd jawab <kode> <pilihan>\` — konfirmasi lempar atau suara`,
    `• \`${prefix}dnd bantu <kode> [nomor] [deskripsi]\` — tawarkan Bantu`,
    `• \`${prefix}dnd lewat <kode>\` — lewat giliran`,
    `• \`${prefix}dnd kembali\` — kembali / pulihkan putaran kosong`,
    `• \`${prefix}dnd keluar\` — lepas slot (antrean) atau konfirmasi keluar di PC`,
    `• \`${prefix}dnd arsip\` — ajukan arsip meja telantar (admin grup)`,
    '• Ketik tepat `jeda meja` untuk membekukan permainan, atau `lewati bagian ini` untuk ringkasan singkat.',
  ].join('\n')
}

export function buildPublicStatus(state: DndCampaignState): string {
  const f = state.sceneFacts
  const lines: string[] = [
    `*${state.setup.title} (${state.displayCode})* · Fase: ${state.phase}`,
    `Mode: ${state.setup.mode} · Suasana: ${state.dm.mood}`,
  ]
  if (state.phase === 'queue') {
    const waiting = state.players.filter((p) => p.status === 'reserved')
    const ready = state.players.filter((p) => p.status === 'ready')
    lines.push(`Pendaftar: ${state.players.length}/${state.setup.maxPlayers} · Siap: ${ready.length}`)
    if (waiting.length > 0) {
      lines.push(`Menunggu karakter: ${waiting.map((p) => p.name || 'Pemain').join(', ')}`)
    }
    return lines.join('\n')
  }
  if (state.act === 1) {
    lines.push(`Curiga: ${f.curiga}/${f.maxCuriga} · Perahu: ${f.boatReady ? 'siap' : 'terikat'} · Rakit: ${f.raftReady ? 'siap' : 'belum'}`)
    if (f.barrelsKnown && !f.barrelsLost) lines.push('Tong dermaga: 2 tong diketahui.')
    if (f.barrelsLost) lines.push('Tong dermaga: hanyut.')
    if (f.hasKuitansi && !f.kuitansiConfiscated) lines.push('Dokumen: kuitansi dibawa.')
    if (f.hasLetter) lines.push('Dokumen: surat tersegel dibawa.')
    if (f.openRoutes.length > 0) lines.push(`Rute terbuka: ${f.openRoutes.map(routeDisplayName).join(', ')}`)
  } else if (state.act === 2 || state.phase === 'rapat' || state.phase === 'epilog') {
    lines.push(`Fajar: ${f.fajar}/${f.maxFajar} · Bukti: ${evidenceReady(state) ? `siap (${f.evidenceSource})` : 'belum'} · Saksi: ${f.witnessReady ? 'hadir' : 'belum'} · Warga: ${f.citizensSafe ? 'aman' : 'belum aman'}`)
    if (f.hasKuitansi && !f.kuitansiConfiscated) lines.push('Dokumen: kuitansi tersedia.')
    if (f.hasLetter && f.tirsaPromise === 'unpaid') lines.push('Dokumen: surat Tirsa belum diantar.')
    if (f.debt !== 'none') lines.push(`Utang tersisa: ${f.debt}.`)
  }
  if (state.phase === 'pos' && state.combat) {
    lines.push(
      `Ronde ${state.combat.round} · Lawan: ${state.combat.enemies
        .filter((e) => e.active)
        .map((e) => `${e.name} ${e.hp}/${e.maxHp} HP${e.defeated ? ' (menyerah)' : ''}`)
        .join(', ')}`,
    )
    if (state.combat.medicineThreatActive && !state.combat.medicineSecured) {
      lines.push('Ancaman: gerobak obat meluncur ke sungai (amankan sebelum akhir ronde 3).')
    }
  }
  const active = activePlayers(state)
  if (active.length > 0) {
    lines.push(
      'Rombongan: ' +
        active
          .map((p) => `${p.name} (Lv${p.level}, ${p.hp}/${p.maxHp} HP${p.shieldHp > 0 ? `, perisai ${p.shieldHp}` : ''}${p.defending ? ', bertahan' : ''}${p.downed ? ', tumbang' : ''}${p.fled ? ', kabur' : ''})`)
          .join(' · '),
    )
  }
  if (state.pauses.length > 0) {
    lines.push(`Status jeda: dijeda (${state.pauses.length} penahanan aktif).`)
  }
  const turnActor = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
  if (turnActor && state.activeMenuCode) {
    lines.push(`Giliran: ${turnActor.name} · Kode menu: ${state.activeMenuCode} (balas menu atau ketik \`!dnd aksi ${state.activeMenuCode} <nomor>\`)`)
    if (!state.draft && !state.vote && state.activeMenuOptions.length > 0 && ['jembatan', 'pos', 'sel', 'alun_alun'].includes(state.phase)) {
      for (const opt of state.activeMenuOptions) {
        lines.push(`${opt.num}. ${opt.label}`)
      }
    }
  }
  return lines.join('\n')
}

export function renderMainMenuText(state: DndCampaignState, skipNarrative = false): string {
  const actor = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
  if (!actor || !state.activeMenuCode) return buildPublicStatus(state)
  const opts = state.activeMenuOptions
  const f = state.sceneFacts
  const header =
    state.phase === 'jembatan'
      ? `*${state.activeMenuCode} · ${actor.name} · Curiga ${f.curiga}/${f.maxCuriga}*`
      : state.phase === 'pos' && state.combat
        ? `*${state.activeMenuCode} · ${actor.name} · Pos Ronde ${state.combat.round}*`
        : state.phase === 'sel'
          ? `*${state.activeMenuCode} · ${actor.name} · Sel*`
          : `*${state.activeMenuCode} · ${actor.name} · Fajar ${f.fajar}/${f.maxFajar}*`
  const lines = [header]
  if (!skipNarrative && state.phase === 'jembatan' && state.turnSeq === 1) {
    lines.push(LONCENG_KABUT_TEMPLATE.openings.jembatan)
  }
  if (state.phase === 'jembatan') {
    lines.push('Tiap uji gagal menambah 1 Curiga. Saat 2/2 penjaga menyerang.')
  }
  if (state.phase === 'pos' && state.combat) {
    lines.push(
      `Lawan: ${state.combat.enemies
        .filter((e) => e.active)
        .map((e) => `${e.name} ${e.hp}/${e.maxHp} HP (pertahanan ${e.defense})`)
        .join(', ')} · 0 HP berarti menyerah.`,
    )
    if (state.combat.medicineThreatActive && !state.combat.medicineSecured) {
      lines.push('Ancaman: gerobak obat meluncur ke sungai! Amankan sebelum akhir ronde 3.')
    }
  }
  if (state.phase === 'alun_alun' && f.fajar === f.maxFajar - 1) {
    const warn = obligationsWarning(state)
    if (warn) lines.push(warn)
  }
  for (const opt of opts) {
    lines.push(`${opt.num}. ${opt.label}`)
  }
  lines.push(`Balas pesan ini atau ketik \`!dnd aksi ${state.activeMenuCode} <nomor>\`.`)
  return lines.join('\n')
}

function renderDraftText(state: DndCampaignState, draft: DndActionDraft): string {
  const actor = findPlayerById(state, draft.actorCharacterId)
  const lines = [
    `*${actor?.name ?? 'Pemain'} · Konfirmasi ${draft.code}*`,
    `${draft.label}${draft.attribute && draft.targetDifficulty ? ` · ${capAttr(draft.attribute)} ${draft.targetDifficulty}` : ''}`,
    draft.previewPublic,
  ]
  if (draft.usesDifficultyOverride) {
    lines.push('Penyesuaian kesulitan DM: berlaku untuk satu lemparan.')
  }
  const hasAbility = draft.options.some((o) => o.kind === 'roll_ability')
  const hasHelp = draft.options.some((o) => o.kind === 'roll_help')
  if (hasAbility && hasHelp) {
    lines.push('Ada dua bonus tersedia. Pilih satu; jatah yang tidak dipilih tetap tersedia.')
  }
  for (const opt of draft.options) {
    lines.push(`${opt.num}. ${opt.label}`)
  }
  lines.push(`Balas pesan ini atau ketik \`!dnd jawab ${draft.code} <nomor>\`.`)
  return lines.join('\n')
}

function capAttr(attr: DndAttribute): string {
  return attr === 'kuat' ? 'Kuat' : attr === 'gesit' ? 'Gesit' : 'Akal'
}

function buildConfirmationDraftOptions(
  state: DndCampaignState,
  actor: DndPlayerState,
  actionId: string,
  targetId: string | undefined,
  attr: DndAttribute,
  existingOffers: readonly DndHelpOffer[],
): DndDecisionOption[] {
  const baseAttrBonus = attributeBonus(actor, attr)
  const matchingBonuses = state.storedBonuses.filter(
    (b) =>
      b.recipientCharacterId === actor.characterId &&
      b.act === state.act &&
      b.allowedActionIds.includes(actionId) &&
      (!b.allowedTargetIds || (targetId !== undefined && b.allowedTargetIds.includes(targetId))),
  )
  const opts: DndDecisionOption[] = []
  let num = 1
  for (const b of matchingBonuses) {
    const labelSrc = b.source === 'intai' ? 'Intai' : b.source === 'telaah' ? 'Telaah' : 'Lindungi'
    opts.push({
      num: num++,
      kind: 'roll_ability',
      bonusId: b.bonusId,
      label: `Lempar pakai ${labelSrc} · d20 + ${baseAttrBonus + b.value}`,
    })
  }
  for (const offer of existingOffers) {
    const giver = findPlayerById(state, offer.giverCharacterId)
    opts.push({
      num: num++,
      kind: 'roll_help',
      offerId: offer.offerId,
      label: `Terima Bantu ${giver?.name ?? 'Teman'} dan lempar · d20 + ${baseAttrBonus + offer.value}`,
    })
  }
  opts.push({
    num: num++,
    kind: 'roll_plain',
    label: `Lempar tanpa bonus tambahan · d20 + ${baseAttrBonus}`,
  })
  opts.push({ num: num++, kind: 'change', label: 'Ganti aksi' })
  opts.push({ num: num++, kind: 'cancel', label: 'Batal' })
  return opts
}

function openFreshTurnMenu(
  state: DndCampaignState,
  now: number,
  options?: {
    readonly turnRemainingMs?: number
    readonly skipNarrative?: boolean
    readonly prefixMessages?: readonly DndOutboxCommand[]
    readonly dmNotice?: string
  },
): { state: DndCampaignState; messages: DndOutboxCommand[] } {
  if (!state.groupJid) return { state, messages: [...(options?.prefixMessages ?? [])] }
  const rev = nextRev(state)
  const menuCode = makeCode('G', rev)
  const menuOptions = buildMenuOptions(state)
  const durationMs = options?.turnRemainingMs ?? DND_TURN_TIMEOUT_MS
  const decisionKey = `turn:${state.campaignId}:${state.turnSeq}:${menuCode}`
  // Record displayed base targets for any check options whose numeric target was explicitly shown,
  // unless an unreserved DM difficulty override is active (which shows "target saat dipilih").
  const ov = state.dm.difficultyOverride
  const hasUnreservedOverride = Boolean(ov && !ov.used && !ov.reservedActionKey)
  const nextAnnounced = { ...state.announcedTargetsByTurn }
  for (const opt of menuOptions) {
    if (!opt.actionId) continue
    const opp = LONCENG_KABUT_TEMPLATE.opportunities.find((o) => o.id === opt.actionId)
    if (!opp || opp.kind !== 'check' || !opp.baseTarget) continue
    const key = `${state.turnSeq}:${opp.id}`
    if (nextAnnounced[key] === undefined && !hasUnreservedOverride) {
      nextAnnounced[key] = opp.baseTarget
    }
  }
  const nextState: DndCampaignState = {
    ...state,
    revision: rev,
    activeMenuCode: menuCode,
    activeMenuOptions: menuOptions,
    announcedTargetsByTurn: nextAnnounced,
    draft: undefined,
    clock: {
      activeDecisionKey: decisionKey,
      activeKind: 'turn',
      startedAt: null,
      deadlineAt: null,
      remainingMs: durationMs,
      reminderSent: false,
      turnReminderSent: false,
    },
    lastActivityAt: now,
  }
  const menuText = (options?.dmNotice ? `${options.dmNotice}\n\n` : '') + renderMainMenuText(nextState, options?.skipNarrative)
  const messages: DndOutboxCommand[] = [
    ...(options?.prefixMessages ?? []),
    {
      destinationKind: 'group',
      targetJid: state.groupJid,
      text: menuText,
      decisionCode: menuCode,
      decisionKind: 'menu',
      startsClockKind: 'turn',
      startsClockDecisionKey: decisionKey,
      clockDurationMs: durationMs,
    },
  ]
  return { state: nextState, messages }
}

function applyDmScheduledBeforeMenu(state: DndCampaignState): { state: DndCampaignState; dmNotice?: string } {
  const notices: string[] = []
  let s = state
  if (s.dm.pendingDialog) {
    notices.push(s.dm.pendingDialog)
    s = { ...s, dm: { ...s.dm, pendingDialog: undefined } }
  }
  if (s.dm.pendingPresenceNpcId) {
    const npc = LONCENG_KABUT_TEMPLATE.npcs[s.dm.pendingPresenceNpcId]
    if (npc && !s.sceneFacts.presentNpcIds.includes(npc.id)) {
      notices.push(`${npc.name} tampak hadir di sekitar rombongan.`)
      s = {
        ...s,
        sceneFacts: {
          ...s.sceneFacts,
          presentNpcIds: [...s.sceneFacts.presentNpcIds, npc.id],
          seenNpcIds: s.sceneFacts.seenNpcIds.includes(npc.id)
            ? s.sceneFacts.seenNpcIds
            : [...s.sceneFacts.seenNpcIds, npc.id],
        },
        dm: { ...s.dm, pendingPresenceNpcId: undefined },
      }
    } else {
      s = { ...s, dm: { ...s.dm, pendingPresenceNpcId: undefined } }
    }
  }
  if (s.dm.pendingEventId) {
    const ev = LONCENG_KABUT_TEMPLATE.dmEvents[s.dm.pendingEventId]
    if (ev && ev.scene === s.phase && (!ev.requiresBoatReady || s.sceneFacts.boatReady)) {
      notices.push(ev.outcomePublic)
      let nextFacts = s.sceneFacts
      if (ev.id === 'warga_tunjuk_tong' && s.sceneFacts.boatReady && !s.sceneFacts.barrelsLost) {
        nextFacts = {
          ...nextFacts,
          barrelsKnown: true,
          revealedClues: nextFacts.revealedClues.includes('tong_dermaga')
            ? nextFacts.revealedClues
            : [...nextFacts.revealedClues, 'tong_dermaga'],
        }
      }
      s = { ...s, sceneFacts: nextFacts, dm: { ...s.dm, pendingEventId: undefined } }
    } else {
      s = { ...s, dm: { ...s.dm, pendingEventId: undefined } }
    }
  }
  // Apply public part of whispers whose trigger matches the current phase
  const updatedWhispers = s.dm.whispers.map((w) => {
    if (w.applied) return w
    if (w.trigger && w.trigger === s.phase) {
      if (w.publicText) notices.push(w.publicText)
      return { ...w, applied: true }
    }
    return w
  })
  if (updatedWhispers.some((w, i) => w !== s.dm.whispers[i])) {
    s = { ...s, dm: { ...s.dm, whispers: updatedWhispers } }
  }
  return { state: s, ...(notices.length > 0 ? { dmNotice: notices.join('\n') } : {}) }
}

function awardActLevel(
  state: DndCampaignState,
  actNumber: 1 | 2,
): { state: DndCampaignState; grants: { actNumber: number; characterId: string }[]; summaryLines: string[] } {
  const grants: { actNumber: number; characterId: string }[] = []
  const summaryLines: string[] = []
  const players = state.players.map((p) => {
    if (!p.presentActs.includes(actNumber) || p.awardedActs.includes(actNumber)) return p
    grants.push({ actNumber, characterId: p.characterId })
    const newMaxHp = p.maxHp + 2
    const newLevel = p.level + 1
    summaryLines.push(`${p.name} naik ke Level ${newLevel} (${newMaxHp}/${newMaxHp} HP)`)
    return {
      ...p,
      level: newLevel,
      maxHp: newMaxHp,
      hp: newMaxHp,
      defense: 10,
      defending: false,
      shieldHp: 0,
      downed: false,
      fled: false,
      abilityUsedAct: null,
      bantuUsedAct: null,
      awardedActs: [...p.awardedActs, actNumber],
    }
  })
  return {
    state: { ...state, players },
    grants,
    summaryLines,
  }
}

function finishAct1ToAct2(
  state: DndCampaignState,
  now: number,
  params: {
    readonly route?: DndRouteId
    readonly medicineFate: DndCampaignState['sceneFacts']['medicineFate']
    readonly debt?: DndCampaignState['sceneFacts']['debt']
    readonly recognizedByRagas: boolean
    readonly grantLetterAndPromise?: boolean
    readonly nextActorId?: string
    readonly resultTexts: readonly string[]
    readonly decisionKey: string
    readonly diceRolls: readonly DndDiceRollRecord[]
  },
): DndEngineResult {
  let s: DndCampaignState = {
    ...state,
    combat: undefined,
    storedBonuses: [],
    helpOffers: [],
    vote: undefined,
    draft: undefined,
    proposalHolds: [],
    actFirstBlockedCharacterIds: [],
    roundActedCharacterIds: [],
    actedInActCharacterIds: [],
    roundTimedOutOnly: true,
    sceneFacts: {
      ...state.sceneFacts,
      ...(params.route ? { chosenRoute: params.route } : {}),
      medicineFate: params.medicineFate,
      ...(params.debt !== undefined ? { debt: params.debt } : {}),
      recognizedByRagas: state.sceneFacts.recognizedByRagas || params.recognizedByRagas,
      ...(params.grantLetterAndPromise
        ? { hasLetter: true, tirsaPromise: 'unpaid' as const }
        : {}),
    },
  }
  const award = awardActLevel(s, 1)
  s = award.state

  // Mark active players present in Act 2
  const updatedPlayers = s.players.map((p) => {
    if (p.status !== 'active') return p
    return {
      ...p,
      presentActs: p.presentActs.includes(2) ? p.presentActs : [...p.presentActs, 2],
      hp: p.maxHp,
      defense: 10,
      defending: false,
      shieldHp: 0,
      downed: false,
      fled: false,
    }
  })

  const fajarStart = s.sceneFacts.recognizedByRagas ? 1 : 0
  const nextActor = params.nextActorId
    ? findPlayerById({ ...s, players: updatedPlayers }, params.nextActorId)
    : undefined
  const fallbackNext = nextCircularPlayer(
    { ...s, players: updatedPlayers },
    state.activeTurnCharacterId,
    (p) => p.status === 'active',
  )
  const chosenNext = nextActor && nextActor.status === 'active' ? nextActor : fallbackNext

  const resultSeq = s.resultSeq + 1
  const transitionLines = [
    ...params.resultTexts,
    `Babak I selesai!${award.summaryLines.length > 0 ? ` ${award.summaryLines.join(', ')}.` : ''}`,
    `Obat: ${params.medicineFate === 'tiba' ? 'tiba di desa' : params.medicineFate}.`,
    ...(s.sceneFacts.debt !== 'none' ? [`Utang tercatat: ${s.sceneFacts.debt}.`] : []),
    ...(s.sceneFacts.hasLetter && s.sceneFacts.tirsaPromise === 'unpaid'
      ? ['Surat tersegel dan janji kepada Tirsa dibawa ke babak II.']
      : []),
    `Ragas ${s.sceneFacts.recognizedByRagas ? 'mengenali rombongan (Fajar mulai 1/4)' : 'belum mengenali rombongan (Fajar mulai 0/4)'}.`,
  ]
  const resultText = transitionLines.join('\n')

  const resultOutbox: DndOutboxCommand[] = s.groupJid
    ? [{ destinationKind: 'group', targetJid: s.groupJid, text: resultText, decisionKind: 'other' }]
    : []

  const ev: DndEngineEvent = {
    decisionKey: params.decisionKey,
    type: 'act1_completed',
    publicText: resultText,
    publicData: { resultSeq, fajarStart, medicineFate: params.medicineFate },
    diceRolls: params.diceRolls,
  }

  s = {
    ...s,
    act: 2,
    phase: 'alun_alun',
    players: updatedPlayers,
    activeTurnCharacterId: chosenNext?.characterId,
    phaseStarterCharacterId: chosenNext?.characterId,
    turnSeq: s.turnSeq + 1,
    resultSeq,
    sceneFacts: {
      ...s.sceneFacts,
      fajar: fajarStart,
      seenNpcIds: [...new Set([...s.sceneFacts.seenNpcIds, 'ragas', 'kepala_desa', 'pencatat', 'mira'])],
      presentNpcIds: [...new Set([...s.sceneFacts.presentNpcIds, 'ragas', 'kepala_desa', 'pencatat', 'mira'])],
    },
    lastActivityAt: now,
  }

  // Optional DM one-time transition hold after Act I rewards
  if (s.dm.transitionHoldAfterAct1 && s.dm.transitionHoldConfirmed) {
    const holdPause: DndPauseRecord = {
      pauseId: `pause_tr_${nextRev(s)}`,
      kind: 'transition_hold',
      requesterJid: s.ownerJid,
      requesterRole: 'owner',
      reasonPublic: 'Transisi ke Babak II ditahan sementara oleh DM.',
      createdAt: now,
    }
    s = {
      ...s,
      revision: nextRev(s),
      pauses: [...s.pauses, holdPause],
      dm: { ...s.dm, transitionHoldAfterAct1: false, transitionHoldConfirmed: false },
      activeMenuCode: undefined,
      activeMenuOptions: [],
      clock: { startedAt: null, deadlineAt: null, remainingMs: null, reminderSent: false, turnReminderSent: false },
    }
    if (s.groupJid) {
      resultOutbox.push({
        destinationKind: 'group',
        targetJid: s.groupJid,
        text: 'Transisi ke Babak II ditahan sementara oleh DM. Hadiah Babak I sudah diberikan sekali.',
        decisionKind: 'other',
      })
    }
    return {
      ok: true,
      state: s,
      events: [ev],
      messages: resultOutbox,
      diceRolls: [...params.diceRolls],
      rewardGrants: award.grants,
      consumedResultSeq: resultSeq,
    }
  }

  // Open Act II directly (no DM needed!)
  if (s.groupJid) {
    resultOutbox.push({
      destinationKind: 'group',
      targetJid: s.groupJid,
      text: LONCENG_KABUT_TEMPLATE.openings.alun_alun,
      decisionKind: 'other',
    })
  }
  const sched = applyDmScheduledBeforeMenu(s)
  const opened = openFreshTurnMenu(sched.state, now, { prefixMessages: resultOutbox, dmNotice: sched.dmNotice })
  return {
    ok: true,
    state: opened.state,
    events: [ev],
    messages: opened.messages,
    diceRolls: [...params.diceRolls],
    rewardGrants: award.grants,
    consumedResultSeq: resultSeq,
    shouldScheduleNarratorForResultSeq: s.dm.takeoverActive ? resultSeq : undefined,
  }
}

function enterCellScene(
  state: DndCampaignState,
  now: number,
  resultText: string,
  decisionKey: string,
  diceRolls: readonly DndDiceRollRecord[],
  medicineLost: boolean,
): DndEngineResult {
  const players = state.players.map((p) => {
    if (p.status !== 'active') return p
    return {
      ...p,
      hp: 1,
      downed: false,
      fled: false,
      defending: false,
      defense: 10,
      shieldHp: 0,
    }
  })
  const firstActive = nextCircularPlayer({ ...state, players }, state.activeTurnCharacterId, (p) => p.status === 'active')
  let s: DndCampaignState = {
    ...state,
    phase: 'sel',
    combat: undefined,
    draft: undefined,
    vote: undefined,
    helpOffers: [],
    proposalHolds: [],
    players,
    activeTurnCharacterId: firstActive?.characterId,
    phaseStarterCharacterId: firstActive?.characterId,
    turnSeq: state.turnSeq + 1,
    resultSeq: state.resultSeq + 1,
    sceneFacts: {
      ...state.sceneFacts,
      medicineFate: medicineLost ? 'hanyut' : 'disita',
      kuitansiConfiscated: state.sceneFacts.hasKuitansi ? true : state.sceneFacts.kuitansiConfiscated,
      recognizedByRagas: true,
      cellEnteredAtLevel: players.find((p) => p.status === 'active')?.level ?? 1,
      seenNpcIds: [...new Set([...state.sceneFacts.seenNpcIds, 'nelayan'])],
      presentNpcIds: [...new Set([...state.sceneFacts.presentNpcIds, 'nelayan'])],
    },
    lastActivityAt: now,
  }
  const prefix: DndOutboxCommand[] = s.groupJid
    ? [
        { destinationKind: 'group', targetJid: s.groupJid, text: resultText, decisionKind: 'other' },
        { destinationKind: 'group', targetJid: s.groupJid, text: LONCENG_KABUT_TEMPLATE.openings.sel, decisionKind: 'other' },
      ]
    : []
  const opened = openFreshTurnMenu(s, now, { prefixMessages: prefix })
  return {
    ok: true,
    state: opened.state,
    events: [{ decisionKey, type: 'entered_cell', publicText: resultText, diceRolls }],
    messages: opened.messages,
    diceRolls: [...diceRolls],
    consumedResultSeq: s.resultSeq,
  }
}

function startCombat(
  state: DndCampaignState,
  now: number,
  triggerKind: 'curiga' | 'opening_attack',
  starterCharacterId: string,
  prefixTexts: readonly string[],
  decisionKey: string,
  diceRolls: readonly DndDiceRollRecord[],
  skipMenuOpen = false,
): { state: DndCampaignState; events: DndEngineEvent[]; messages: DndOutboxCommand[] } {
  const present = activePlayers(state)
  const solo = present.length === 1
  const enemies = [
    {
      id: 'banu' as const,
      name: 'Banu',
      hp: 6,
      maxHp: 6,
      defense: 12,
      attackBonus: 1,
      damage: 3,
      active: true,
      defeated: false,
      lockedNpc: state.dm.lockedNpcs.includes('banu'),
    },
    {
      id: 'tirsa' as const,
      name: 'Tirsa',
      hp: 6,
      maxHp: 6,
      defense: 12,
      attackBonus: 1,
      damage: 3,
      active: !solo,
      defeated: false,
      lockedNpc: state.dm.lockedNpcs.includes('tirsa'),
    },
  ]
  const medicineThreatActive = present.length >= 3 && !state.sceneFacts.raftReady
  const combat: DndCombatState = {
    round: 1,
    initialEnemyCount: solo ? 1 : 2,
    starterCharacterId,
    actedInRound: [],
    enemies,
    medicineThreatActive,
    medicineSecured: state.sceneFacts.raftReady,
    bujukMundurUsed: false,
    enemyPhasePending: false,
  }
  const combatIntro = [
    ...prefixTexts,
    solo
      ? 'Pertarungan pos dimulai! Hanya Banu yang aktif (Tirsa menjaga pos dan menyingkir saat Banu kalah). 0 HP berarti menyerah.'
      : 'Pertarungan pos dimulai! Banu dan Tirsa aktif (HP 6, pertahanan 12, serangan +1, kerusakan 3). 0 HP berarti menyerah.',
    ...(medicineThreatActive ? ['Gerobak obat meluncur ke sungai! Satu aksi pasti dapat mengamankannya sebelum akhir ronde 3.'] : []),
  ].join('\n')

  let s: DndCampaignState = {
    ...state,
    phase: 'pos',
    combat,
    draft: undefined,
    vote: undefined,
    helpOffers: [],
    proposalHolds: [],
    activeTurnCharacterId: starterCharacterId,
    phaseStarterCharacterId: starterCharacterId,
    roundActedCharacterIds: [],
    roundTimedOutOnly: true,
    turnSeq: state.turnSeq + 1,
    resultSeq: state.resultSeq + 1,
    lastActivityAt: now,
  }
  const ev: DndEngineEvent = {
    decisionKey,
    type: 'combat_started',
    publicText: combatIntro,
    publicData: { triggerKind, initialEnemyCount: combat.initialEnemyCount, medicineThreatActive },
    diceRolls,
  }
  if (skipMenuOpen) {
    return {
      state: s,
      events: [ev],
      messages: s.groupJid ? [{ destinationKind: 'group', targetJid: s.groupJid, text: combatIntro, decisionKind: 'other' }] : [],
    }
  }
  const prefix: DndOutboxCommand[] = s.groupJid
    ? [{ destinationKind: 'group', targetJid: s.groupJid, text: combatIntro, decisionKind: 'other' }]
    : []
  const opened = openFreshTurnMenu(s, now, { prefixMessages: prefix })
  return { state: opened.state, events: [ev], messages: opened.messages }
}

function runEnemyPhaseAndAdvance(
  state: DndCampaignState,
  now: number,
  rng: DndRng,
  priorTexts: readonly string[],
  decisionKey: string,
  priorRolls: readonly DndDiceRollRecord[],
): DndEngineResult {
  const combat = state.combat
  if (!combat) {
    return fail(state, 'no_combat', 'Tidak ada pertarungan aktif.')
  }
  const rolls: DndDiceRollRecord[] = [...priorRolls]
  const texts: string[] = [...priorTexts]
  let players = [...state.players]
  let totalRolls = state.totalDiceRolls
  let medicineFate = state.sceneFacts.medicineFate
  let medicineSecured = combat.medicineSecured

  const currentEnemies = combat.enemies.filter((e) => e.active && !e.defeated && e.hp > 0)
  for (const enemy of currentEnemies) {
    // Re-pick present player with lowest positive HP (tie-breaker: earliest join order)
    const targetCandidates = players
      .filter((p) => p.status === 'active' && !p.downed && !p.fled && p.hp > 0)
      .sort((a, b) => a.hp - b.hp || a.joinOrder - b.joinOrder)
    const target = targetCandidates[0]
    if (!target) break

    const raw = rollD20(rng)
    totalRolls += 1
    const total = raw + enemy.attackBonus
    const ac = target.defending ? 12 : target.defense
    const hit = total >= ac
    let actualDmg = 0
    let updatedTarget = target
    if (hit) {
      let dmg = enemy.damage
      if (updatedTarget.defending) {
        dmg = Math.max(0, dmg - 2)
        updatedTarget = { ...updatedTarget, defending: false, defense: 10 }
      }
      if (dmg > 0 && updatedTarget.shieldHp > 0) {
        const absorbed = Math.min(updatedTarget.shieldHp, dmg)
        dmg = Math.max(0, dmg - absorbed)
        updatedTarget = { ...updatedTarget, shieldHp: Math.max(0, updatedTarget.shieldHp - absorbed) }
      }
      actualDmg = dmg
      const newHp = Math.max(0, updatedTarget.hp - actualDmg)
      updatedTarget = { ...updatedTarget, hp: newHp, downed: newHp === 0 }
      players = players.map((p) => (p.characterId === updatedTarget.characterId ? updatedTarget : p))
    }
    rolls.push({
      rollSeq: totalRolls,
      purpose: `serangan_${enemy.id}_ke_${target.characterId}`,
      actorName: enemy.name,
      raw,
      attributeBonus: enemy.attackBonus,
      situationalBonus: 0,
      total,
      target: ac,
      success: hit,
    })
    if (hit) {
      const shieldNote = actualDmg === 0 ? ' (seluruhnya tertahan!)' : ` (-${actualDmg} HP, sisa ${updatedTarget.hp}/${updatedTarget.maxHp})`
      texts.push(`${enemy.name} menyerang ${target.name}: d20 ${raw} + ${enemy.attackBonus} = ${total} vs ${ac} — kena${shieldNote}.${updatedTarget.downed ? ` ${target.name} tumbang!` : ''}`)
    } else {
      texts.push(`${enemy.name} menyerang ${target.name}: d20 ${raw} + ${enemy.attackBonus} = ${total} vs ${ac} — meleset.`)
    }

    // Check end of conflict IMMEDIATELY after EVERY enemy attack!
    const remainingStanding = players.filter((p) => p.status === 'active' && !p.downed && !p.fled && p.hp > 0)
    if (remainingStanding.length === 0) {
      const anyFled = players.some((p) => p.status === 'active' && p.fled)
      const anyActive = players.some((p) => p.status === 'active')
      if (!anyActive) {
        const pauseRec: DndPauseRecord = {
          pauseId: `pause_np_${nextRev(state)}`,
          kind: 'auto_no_players',
          requesterRole: 'system',
          reasonPublic: 'Tidak ada pemain aktif tersisa.',
          createdAt: now,
        }
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), players, totalDiceRolls: totalRolls, pauses: [...state.pauses, pauseRec] },
          events: [{ decisionKey, type: 'combat_paused_no_players', publicText: texts.join('\n'), diceRolls: rolls }],
          messages: state.groupJid ? [{ destinationKind: 'group', targetJid: state.groupJid, text: texts.join('\n'), decisionKind: 'other' }] : [],
          diceRolls: rolls,
        }
      }
      if (anyFled) {
        texts.push('Tidak ada petarung tersisa di pos; rombongan lolos lewat pelarian! Obat tertinggal, warga menyelamatkan lewat saluran air (utang warga).')
        return finishAct1ToAct2(
          { ...state, players, totalDiceRolls: totalRolls },
          now,
          {
            medicineFate: 'tertinggal',
            debt: 'warga',
            recognizedByRagas: false,
            resultTexts: texts,
            decisionKey,
            diceRolls: rolls,
          },
        )
      }
      texts.push('Semua pemain tumbang di pos! Rombongan dibawa ke sel kayu.')
      return enterCellScene(
        { ...state, players, totalDiceRolls: totalRolls },
        now,
        texts.join('\n'),
        decisionKey,
        rolls,
        medicineFate === 'hanyut',
      )
    }
  }

  // After full Round 3 enemy phase, unsecure medicine washes away!
  if (combat.round >= 3 && combat.medicineThreatActive && !medicineSecured) {
    medicineFate = 'hanyut'
    medicineSecured = true
    texts.push('Setelah ronde ketiga selesai, peti obat yang belum diamankan hanyut terbawa arus!')
  }

  // Start next round from the same starter (skipping ineligible)
  const nextRound = combat.round + 1
  const ordered = [...players].sort((a, b) => a.joinOrder - b.joinOrder)
  const starterIdx = ordered.findIndex((p) => p.characterId === combat.starterCharacterId)
  let nextActor: DndPlayerState | undefined
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[(Math.max(0, starterIdx) + i) % ordered.length]
    if (c && c.status === 'active' && !c.downed && !c.fled) {
      nextActor = c
      break
    }
  }
  // Clear defending ONLY for the player whose turn is now starting (spec: until start of own next turn)
  if (nextActor) {
    players = players.map((p) =>
      p.characterId === nextActor!.characterId && p.defending
        ? { ...p, defending: false, defense: 10 }
        : p,
    )
  }

  let s: DndCampaignState = {
    ...state,
    players,
    totalDiceRolls: totalRolls,
    activeTurnCharacterId: nextActor?.characterId,
    turnSeq: state.turnSeq + 1,
    resultSeq: state.resultSeq + 1,
    combat: {
      ...combat,
      round: nextRound,
      actedInRound: [],
      medicineSecured,
      enemyPhasePending: false,
    },
    sceneFacts: {
      ...state.sceneFacts,
      medicineFate,
    },
    lastActivityAt: now,
  }
  const resultText = texts.join('\n')
  const prefix: DndOutboxCommand[] = s.groupJid
    ? [{ destinationKind: 'group', targetJid: s.groupJid, text: resultText, decisionKind: 'other' }]
    : []
  const opened = openFreshTurnMenu(s, now, { prefixMessages: prefix })
  return {
    ok: true,
    state: opened.state,
    events: [{ decisionKey, type: 'combat_enemy_phase', publicText: resultText, diceRolls: rolls }],
    messages: opened.messages,
    diceRolls: rolls,
    consumedResultSeq: s.resultSeq,
  }
}

function advanceCombatAfterPlayerAction(
  state: DndCampaignState,
  actorId: string,
  now: number,
  rng: DndRng,
  priorTexts: readonly string[],
  decisionKey: string,
  priorRolls: readonly DndDiceRollRecord[],
  timedOut: boolean,
): DndEngineResult {
  const combat = state.combat
  if (!combat) return fail(state, 'no_combat', 'Tidak ada pertarungan aktif.')

  const updatedActed = combat.actedInRound.includes(actorId)
    ? combat.actedInRound
    : [...combat.actedInRound, actorId]
  const updatedRoundTimedOutOnly = state.roundTimedOutOnly && timedOut

  // Check if combat already ended (e.g. all fled or all enemies dead)
  const standing = activeFighters(state)
  const enemiesLeft = activeEnemies(combat)
  if (enemiesLeft.length === 0) {
    const medFate = state.sceneFacts.medicineFate === 'hanyut' ? 'hanyut' : 'tiba'
    return finishAct1ToAct2(
      { ...state, combat: { ...combat, actedInRound: updatedActed } },
      now,
      {
        medicineFate: medFate,
        recognizedByRagas: true,
        resultTexts: [...priorTexts, 'Semua penjaga menyerah! Saksi melapor ke Ragas — rombongan dikenali.'],
        decisionKey,
        diceRolls: priorRolls,
      },
    )
  }
  if (standing.length === 0) {
    const anyFled = state.players.some((p) => p.status === 'active' && p.fled)
    const anyActive = state.players.some((p) => p.status === 'active')
    if (!anyActive) {
      const pauseRec: DndPauseRecord = {
        pauseId: `pause_np_${nextRev(state)}`,
        kind: 'auto_no_players',
        requesterRole: 'system',
        reasonPublic: 'Tidak ada pemain aktif tersisa.',
        createdAt: now,
      }
      return {
        ok: true,
        state: { ...state, revision: nextRev(state), pauses: [...state.pauses, pauseRec] },
        events: [{ decisionKey, type: 'combat_paused_no_players', publicText: priorTexts.join('\n'), diceRolls: priorRolls }],
        messages: state.groupJid ? [{ destinationKind: 'group', targetJid: state.groupJid, text: priorTexts.join('\n'), decisionKind: 'other' }] : [],
        diceRolls: [...priorRolls],
      }
    }
    if (anyFled) {
      return finishAct1ToAct2(
        state,
        now,
        {
          medicineFate: 'tertinggal',
          debt: 'warga',
          recognizedByRagas: false,
          resultTexts: [...priorTexts, 'Rombongan melarikan diri! Obat tertinggal, warga menyelamatkan lewat saluran air (utang warga).'],
          decisionKey,
          diceRolls: priorRolls,
        },
      )
    }
    return enterCellScene(state, now, priorTexts.join('\n'), decisionKey, priorRolls, state.sceneFacts.medicineFate === 'hanyut')
  }

  // Find next eligible fighter in this round who hasn't acted yet
  const ordered = [...state.players].sort((a, b) => a.joinOrder - b.joinOrder)
  const actorIdx = ordered.findIndex((p) => p.characterId === actorId)
  let nextFighter: DndPlayerState | undefined
  for (let i = 1; i <= ordered.length; i++) {
    const cand = ordered[(actorIdx + i + ordered.length) % ordered.length]
    if (cand && cand.status === 'active' && !cand.downed && !cand.fled && !updatedActed.includes(cand.characterId)) {
      nextFighter = cand
      break
    }
  }

  if (nextFighter) {
    // Start of next fighter's own turn clears defending
    const players = updatePlayer(state, nextFighter.characterId, (p) =>
      p.defending ? { ...p, defending: false, defense: 10 } : p,
    )
    const s: DndCampaignState = {
      ...state,
      players,
      combat: { ...combat, actedInRound: updatedActed },
      roundTimedOutOnly: updatedRoundTimedOutOnly,
      activeTurnCharacterId: nextFighter.characterId,
      turnSeq: state.turnSeq + 1,
      resultSeq: state.resultSeq + 1,
      draft: undefined,
      helpOffers: [],
      lastActivityAt: now,
    }
    const text = priorTexts.join('\n')
    const prefix: DndOutboxCommand[] = s.groupJid && text
      ? [{ destinationKind: 'group', targetJid: s.groupJid, text, decisionKind: 'other' }]
      : []
    const opened = openFreshTurnMenu(s, now, { prefixMessages: prefix })
    return {
      ok: true,
      state: opened.state,
      events: [{ decisionKey, type: 'combat_turn_advanced', publicText: text, diceRolls: priorRolls }],
      messages: opened.messages,
      diceRolls: [...priorRolls],
      consumedResultSeq: s.resultSeq,
    }
  }

  // End of round: check empty round BEFORE enemy attacks!
  if (updatedRoundTimedOutOnly) {
    const rev = nextRev(state)
    const pauseRec: DndPauseRecord = {
      pauseId: `pause_empty_${rev}`,
      kind: 'auto_empty_round',
      requesterRole: 'system',
      reasonPublic: 'Putaran kosong (semua pemain habis waktu). Permainan dijeda sebelum serangan musuh.',
      createdAt: now,
    }
    const text = [
      ...priorTexts,
      'Putaran kosong: semua petarung hanya habis waktu. Permainan dijeda sebelum serangan musuh. Ketik `!dnd kembali` untuk mengulang kesempatan di ronde ini.',
    ].join('\n')
    return {
      ok: true,
      state: {
        ...state,
        revision: rev,
        combat: { ...combat, actedInRound: updatedActed, enemyPhasePending: true },
        roundTimedOutOnly: true,
        draft: undefined,
        activeMenuCode: undefined,
        activeMenuOptions: [],
        pauses: [...state.pauses, pauseRec],
        clock: { startedAt: null, deadlineAt: null, remainingMs: null, reminderSent: false, turnReminderSent: false },
        lastActivityAt: now,
      },
      events: [{ decisionKey, type: 'paused_empty_round', publicText: text, diceRolls: priorRolls }],
      messages: state.groupJid ? [{ destinationKind: 'group', targetJid: state.groupJid, text, decisionKind: 'other' }] : [],
      diceRolls: [...priorRolls],
    }
  }

  return runEnemyPhaseAndAdvance(
    {
      ...state,
      combat: { ...combat, actedInRound: updatedActed },
      roundTimedOutOnly: true,
    },
    now,
    rng,
    priorTexts,
    decisionKey,
    priorRolls,
  )
}

function advanceNonCombatTurn(
  state: DndCampaignState,
  actorId: string,
  now: number,
  priorTexts: readonly string[],
  decisionKey: string,
  diceRolls: readonly DndDiceRollRecord[],
  timedOut: boolean,
  advanceFajarBy: 0 | 1,
): DndEngineResult {
  const f = state.sceneFacts
  const newFajar = Math.min(f.maxFajar, f.fajar + advanceFajarBy)
  const newHolds = markHoldOpportunityCompleted(state, actorId)
  const newActFirstBlocked = state.actFirstBlockedCharacterIds.filter((id) => id !== actorId)
  const updatedRoundActed = state.roundActedCharacterIds.includes(actorId)
    ? state.roundActedCharacterIds
    : [...state.roundActedCharacterIds, actorId]
  const updatedActedInAct = state.actedInActCharacterIds.includes(actorId)
    ? state.actedInActCharacterIds
    : [...state.actedInActCharacterIds, actorId]
  const updatedTimedOutOnly = state.roundTimedOutOnly && timedOut

  let s: DndCampaignState = {
    ...state,
    proposalHolds: newHolds,
    actFirstBlockedCharacterIds: newActFirstBlocked,
    roundActedCharacterIds: updatedRoundActed,
    actedInActCharacterIds: updatedActedInAct,
    roundTimedOutOnly: updatedTimedOutOnly,
    helpOffers: [],
    draft: undefined,
    sceneFacts: {
      ...f,
      fajar: newFajar,
    },
    resultSeq: state.resultSeq + 1,
    lastActivityAt: now,
  }
  s = { ...s, proposalHolds: reconcileProposalHolds(s) }

  // Check Act II automatic meeting opening at Fajar 4/4!
  if (s.phase === 'alun_alun' && newFajar >= f.maxFajar) {
    return openMeetingScene(s, now, priorTexts, decisionKey, diceRolls)
  }

  // Check empty round outside combat
  const eligible = activePlayers(s)
  const completedFullRound = eligible.length > 0 && eligible.every((p) => updatedRoundActed.includes(p.characterId))
  if (completedFullRound && updatedTimedOutOnly) {
    const rev = nextRev(s)
    const pauseRec: DndPauseRecord = {
      pauseId: `pause_empty_${rev}`,
      kind: 'auto_empty_round',
      requesterRole: 'system',
      reasonPublic: 'Putaran kosong (semua pemain habis waktu).',
      createdAt: now,
    }
    const text = [
      ...priorTexts,
      'Putaran kosong: semua pemain habis waktu. Permainan dijeda. Ketik `!dnd kembali` untuk mengulang kesempatan.',
    ].join('\n')
    return {
      ok: true,
      state: {
        ...s,
        revision: rev,
        roundActedCharacterIds: [],
        roundTimedOutOnly: true,
        activeMenuCode: undefined,
        activeMenuOptions: [],
        pauses: [...s.pauses, pauseRec],
        clock: { startedAt: null, deadlineAt: null, remainingMs: null, reminderSent: false, turnReminderSent: false },
      },
      events: [{ decisionKey, type: 'paused_empty_round', publicText: text, diceRolls }],
      messages: s.groupJid ? [{ destinationKind: 'group', targetJid: s.groupJid, text, decisionKind: 'other' }] : [],
      diceRolls: [...diceRolls],
    }
  }

  if (completedFullRound) {
    s = { ...s, roundActedCharacterIds: [], roundTimedOutOnly: true }
  }

  const nextActor = nextCircularPlayer(s, actorId, (p) => p.status === 'active')
  if (!nextActor) {
    const rev = nextRev(s)
    const pauseRec: DndPauseRecord = {
      pauseId: `pause_np_${rev}`,
      kind: 'auto_no_players',
      requesterRole: 'system',
      reasonPublic: 'Tidak ada pemain aktif tersisa.',
      createdAt: now,
    }
    return {
      ok: true,
      state: { ...s, revision: rev, pauses: [...s.pauses, pauseRec] },
      events: [{ decisionKey, type: 'paused_no_players', publicText: priorTexts.join('\n'), diceRolls }],
      messages: s.groupJid && priorTexts.length > 0 ? [{ destinationKind: 'group', targetJid: s.groupJid, text: priorTexts.join('\n'), decisionKind: 'other' }] : [],
      diceRolls: [...diceRolls],
    }
  }

  s = {
    ...s,
    activeTurnCharacterId: nextActor.characterId,
    turnSeq: s.turnSeq + 1,
  }
  const resultText = priorTexts.join('\n')
  const prefix: DndOutboxCommand[] = s.groupJid && resultText
    ? [{ destinationKind: 'group', targetJid: s.groupJid, text: resultText, decisionKind: 'other' }]
    : []
  const sched = applyDmScheduledBeforeMenu(s)
  const opened = openFreshTurnMenu(sched.state, now, { prefixMessages: prefix, dmNotice: sched.dmNotice })
  return {
    ok: true,
    state: opened.state,
    events: [{ decisionKey, type: 'turn_completed', publicText: resultText, diceRolls }],
    messages: opened.messages,
    diceRolls: [...diceRolls],
    consumedResultSeq: s.resultSeq,
    shouldScheduleNarratorForResultSeq: s.dm.takeoverActive ? s.resultSeq : undefined,
  }
}

function openMeetingScene(
  state: DndCampaignState,
  now: number,
  priorTexts: readonly string[],
  decisionKey: string,
  diceRolls: readonly DndDiceRollRecord[],
): DndEngineResult {
  const rev = nextRev(state)
  const code = makeCode('R', rev)
  const clockKey = `meeting:${state.campaignId}:${code}`
  const s: DndCampaignState = {
    ...state,
    revision: rev,
    phase: 'rapat',
    draft: undefined,
    vote: undefined,
    helpOffers: [],
    activeMenuCode: code,
    activeMenuOptions: [],
    sceneFacts: {
      ...state.sceneFacts,
      meetingRespondedIds: [],
      meetingStatements: {},
    },
    clock: {
      activeDecisionKey: clockKey,
      activeKind: 'meeting',
      startedAt: null,
      deadlineAt: null,
      remainingMs: DND_MEETING_TIMEOUT_MS,
      reminderSent: false,
      turnReminderSent: false,
    },
    lastActivityAt: now,
  }
  const oblig = obligationsWarning(s)
  const text = [
    ...priorTexts,
    LONCENG_KABUT_TEMPLATE.openings.rapat,
    `Bukti: ${evidenceReady(s) ? `siap (${s.sceneFacts.evidenceSource})` : 'belum'} · Saksi: ${s.sceneFacts.witnessReady ? 'hadir' : 'belum'} · Warga: ${s.sceneFacts.citizensSafe ? 'aman' : 'belum aman'}.`,
    ...(oblig ? [oblig] : []),
    `Waktu bicara rapat 60 detik. Balas pesan ini atau ketik \`!dnd jawab ${code} <ucapan atau lewat>\`.`,
  ].join('\n')
  const messages: DndOutboxCommand[] = s.groupJid
    ? [
        {
          destinationKind: 'group',
          targetJid: s.groupJid,
          text,
          decisionCode: code,
          decisionKind: 'meeting',
          startsClockKind: 'meeting',
          startsClockDecisionKey: clockKey,
          clockDurationMs: DND_MEETING_TIMEOUT_MS,
        },
      ]
    : []
  return {
    ok: true,
    state: s,
    events: [{ decisionKey, type: 'meeting_opened', publicText: text, diceRolls }],
    messages,
    diceRolls: [...diceRolls],
  }
}

function resolveMeetingToEpilogue(
  state: DndCampaignState,
  now: number,
  decisionKey: string,
): DndEngineResult {
  const f = state.sceneFacts
  const hasEv = evidenceReady(state)
  const hasWit = f.witnessReady
  let endingKind: DndEndingSummary['endingKind']
  let outcomeText: string
  let awardRes: ReturnType<typeof awardActLevel> | undefined
  let s = state

  if (hasEv && hasWit) {
    endingKind = 'upeti_dicabut'
    outcomeText = 'Hasil rapat: Kepala desa mencabut upeti secara permanen dan mencopot Mandor Ragas.'
    awardRes = awardActLevel(s, 2)
    s = awardRes.state
  } else if (hasEv || hasWit) {
    endingKind = 'beku_sebulan'
    outcomeText = 'Hasil rapat: Pungutan upeti dibekukan satu bulan untuk penyelidikan. Mandor Ragas tetap menjabat.'
  } else {
    endingKind = 'upeti_bertahan'
    outcomeText = 'Hasil rapat: Upeti bertahan. Warga menyimpan kesaksian tentang malam itu.'
  }

  const wargaLine = f.citizensSafe
    ? 'Warga aman: keluarga dapat pulang dengan tenang.'
    : 'Warga belum aman: sebagian keluarga harus mengungsi sementara.'
  const extras: string[] = []
  if (f.debt !== 'none') extras.push(`Utang tersisa: ${f.debt}.`)
  if (f.hasLetter && f.tirsaPromise === 'unpaid') extras.push('Surat kepada Tirsa tidak sempat diantar.')
  const pledgedNames = f.pledgedStayCharacterIds
    .map((id) => findPlayerById(s, id)?.name)
    .filter((n): n is string => Boolean(n))
  if (pledgedNames.length > 0) extras.push(`Janji tinggal sebulan menjaga pengarsip: ${pledgedNames.join(', ')}.`)
  if (f.personalMessage) {
    extras.push(`Titipan pesan dari ${f.personalMessage.characterName}: "${f.personalMessage.text}" (tanpa kepastian hasil pencarian).`)
  }
  if (awardRes && awardRes.summaryLines.length > 0) {
    extras.push(`Hadiah Babak II: ${awardRes.summaryLines.join(', ')}.`)
  }

  const rev = nextRev(s)
  const epCode = makeCode('E', rev)
  const epKey = `epilogue:${s.campaignId}:${epCode}`
  const nextState: DndCampaignState = {
    ...s,
    revision: rev,
    phase: 'epilog',
    activeMenuCode: epCode,
    activeMenuOptions: [],
    sceneFacts: {
      ...s.sceneFacts,
      outcomePublic: `${outcomeText}\n${wargaLine}`,
      epilogueRespondedIds: [],
      epilogueStatements: {},
    },
    clock: {
      activeDecisionKey: epKey,
      activeKind: 'epilogue',
      startedAt: null,
      deadlineAt: null,
      remainingMs: DND_EPILOGUE_TIMEOUT_MS,
      reminderSent: false,
      turnReminderSent: false,
    },
    lastActivityAt: now,
  }
  const summaryText = [outcomeText, wargaLine, ...extras].join('\n')
  const epPrompt = `${LONCENG_KABUT_TEMPLATE.openings.epilog}\nWaktu epilog 60 detik. Balas pesan ini atau ketik \`!dnd jawab ${epCode} <satu kalimat atau lewat>\`.`
  const messages: DndOutboxCommand[] = nextState.groupJid
    ? [
        { destinationKind: 'group', targetJid: nextState.groupJid, text: summaryText, decisionKind: 'other' },
        {
          destinationKind: 'group',
          targetJid: nextState.groupJid,
          text: epPrompt,
          decisionCode: epCode,
          decisionKind: 'epilogue',
          startsClockKind: 'epilogue',
          startsClockDecisionKey: epKey,
          clockDurationMs: DND_EPILOGUE_TIMEOUT_MS,
        },
      ]
    : []
  return {
    ok: true,
    state: nextState,
    events: [{ decisionKey, type: 'meeting_resolved', publicText: summaryText, publicData: { endingKind } }],
    messages,
    diceRolls: [],
    rewardGrants: awardRes?.grants,
  }
}

function archiveCampaign(
  state: DndCampaignState,
  now: number,
  endingKind: DndEndingSummary['endingKind'],
  decisionKey: string,
  noticeText: string,
): DndEngineResult {
  const f = state.sceneFacts
  const pledgedNames = f.pledgedStayCharacterIds
    .map((id) => findPlayerById(state, id)?.name)
    .filter((n): n is string => Boolean(n))
  const ending: DndEndingSummary = {
    endingKind,
    citizensSafe: f.citizensSafe,
    medicineFate: f.medicineFate,
    remainingDebt: f.debt,
    tirsaPromise: f.tirsaPromise,
    evidenceSource: f.evidenceSource,
    witnessReady: f.witnessReady,
    pledgedStayCharacterNames: pledgedNames,
    ...(f.personalMessage ? { personalMessage: `${f.personalMessage.characterName}: ${f.personalMessage.text}` } : {}),
    meetingStatements: { ...f.meetingStatements },
    epilogueStatements: { ...f.epilogueStatements },
    archivedAt: now,
  }
  const epLines = Object.entries(ending.epilogueStatements).map(([id, text]) => {
    const p = findPlayerById(state, id)
    return `${p?.name ?? 'Pemain'}: "${text}"`
  })
  const finalText = [
    noticeText,
    `Ringkasan arsip (${state.displayCode}): ${endingKind}.`,
    ...(epLines.length > 0 ? ['Epilog:', ...epLines] : []),
    'Campaign diarsipkan dan grup dibebaskan.',
  ].join('\n')

  const nextState: DndCampaignState = {
    ...state,
    revision: nextRev(state),
    phase: 'archived',
    activeMenuCode: undefined,
    activeMenuOptions: [],
    draft: undefined,
    vote: undefined,
    helpOffers: [],
    pauses: [],
    clock: { startedAt: null, deadlineAt: null, remainingMs: null, reminderSent: false, turnReminderSent: false },
    ending,
    lastActivityAt: now,
  }
  const messages: DndOutboxCommand[] = state.groupJid
    ? [{ destinationKind: 'group', targetJid: state.groupJid, text: finalText, decisionKind: 'other' }]
    : []
  return {
    ok: true,
    state: nextState,
    events: [{ decisionKey, type: 'campaign_archived', publicText: finalText, publicData: { endingKind } }],
    messages,
    diceRolls: [],
  }
}

function rollD20(rng: DndRng): number {
  const val = rng.rollD20()
  if (!Number.isInteger(val) || val < 1 || val > 20) {
    throw new Error(`Invalid d20 roll: ${val}`)
  }
  return val
}

function freezeClock(state: DndCampaignState, now: number): DndCampaignState['clock'] {
  const c = state.clock
  if (c.deadlineAt !== null) {
    return {
      ...c,
      deadlineAt: null,
      remainingMs: Math.max(0, c.deadlineAt - now),
    }
  }
  return c
}

function resumeMessagesAfterPauseClear(state: DndCampaignState, now: number): { state: DndCampaignState; messages: DndOutboxCommand[] } {
  // Check eligible players first!
  const elig = activePlayers(state)
  if (elig.length === 0 && ['jembatan', 'pos', 'sel', 'alun_alun', 'rapat', 'epilog'].includes(state.phase)) {
    const rev = nextRev(state)
    const pauseRec: DndPauseRecord = {
      pauseId: `pause_np_${rev}`,
      kind: 'auto_no_players',
      requesterRole: 'system',
      reasonPublic: 'Tidak ada pemain aktif tersisa.',
      createdAt: now,
    }
    return {
      state: { ...state, revision: rev, pauses: [pauseRec] },
      messages: state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: 'Tidak ada pemain aktif tersisa. Permainan tetap dijeda otomatis.', decisionKind: 'other' }]
        : [],
    }
  }

  // Resume active vote with exact remainingMs and fresh code
  if (state.vote && state.groupJid) {
    const rev = nextRev(state)
    const newCode = makeCode('V', rev)
    const remaining = state.clock.remainingMs ?? state.vote.durationMs
    const clockKey = `vote:${state.campaignId}:${newCode}`
    const vote: DndVoteState = { ...state.vote, code: newCode, startedAt: null, deadlineAt: null, revision: rev }
    const nextState: DndCampaignState = {
      ...state,
      revision: rev,
      vote,
      clock: {
        activeDecisionKey: clockKey,
        activeKind: 'vote',
        startedAt: null,
        deadlineAt: null,
        remainingMs: remaining,
        reminderSent: false,
        turnReminderSent: state.clock.turnReminderSent,
      },
      lastActivityAt: now,
    }
    return {
      state: nextState,
      messages: [
        {
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: renderVoteText(nextState, vote),
          decisionCode: newCode,
          decisionKind: 'vote',
          startsClockKind: 'vote',
          startsClockDecisionKey: clockKey,
          clockDurationMs: remaining,
        },
      ],
    }
  }

  // Resume active draft
  if (state.draft && state.groupJid) {
    const rev = nextRev(state)
    const newCode = makeCode('P', rev)
    const remaining = state.clock.remainingMs ?? DND_TURN_TIMEOUT_MS
    const clockKey = `turn:${state.campaignId}:${state.turnSeq}:${newCode}`
    const draft: DndActionDraft = { ...state.draft, code: newCode, revision: rev }
    const nextState: DndCampaignState = {
      ...state,
      revision: rev,
      draft,
      clock: {
        ...state.clock,
        activeDecisionKey: clockKey,
        activeKind: 'turn',
        startedAt: null,
        deadlineAt: null,
        remainingMs: remaining,
      },
      lastActivityAt: now,
    }
    return {
      state: nextState,
      messages: [
        {
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: renderDraftText(nextState, draft),
          decisionCode: newCode,
          decisionKind: 'draft',
          startsClockKind: 'turn',
          startsClockDecisionKey: clockKey,
          clockDurationMs: remaining,
        },
      ],
    }
  }

  // Resume meeting or epilogue
  if ((state.phase === 'rapat' || state.phase === 'epilog') && state.groupJid) {
    const rev = nextRev(state)
    const code = makeCode(state.phase === 'rapat' ? 'R' : 'E', rev)
    const kind = state.phase === 'rapat' ? 'meeting' : 'epilogue'
    const remaining = state.clock.remainingMs ?? DND_MEETING_TIMEOUT_MS
    const clockKey = `${kind}:${state.campaignId}:${code}`
    const nextState: DndCampaignState = {
      ...state,
      revision: rev,
      activeMenuCode: code,
      clock: {
        activeDecisionKey: clockKey,
        activeKind: kind,
        startedAt: null,
        deadlineAt: null,
        remainingMs: remaining,
        reminderSent: false,
        turnReminderSent: false,
      },
      lastActivityAt: now,
    }
    return {
      state: nextState,
      messages: [
        {
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: `Jeda selesai. Melanjutkan ${state.phase === 'rapat' ? 'rapat' : 'epilog'} dengan sisa waktu ${Math.ceil(remaining / 1000)} detik. Balas atau ketik \`!dnd jawab ${code} <ucapan atau lewat>\`.`,
          decisionCode: code,
          decisionKind: kind,
          startsClockKind: kind,
          startsClockDecisionKey: clockKey,
          clockDurationMs: remaining,
        },
      ],
    }
  }

  // Resume normal turn menu (picking next eligible if active left)
  let s = state
  const currentActor = s.activeTurnCharacterId ? findPlayerById(s, s.activeTurnCharacterId) : undefined
  if (!currentActor || currentActor.status !== 'active' || (s.phase === 'pos' && (currentActor.downed || currentActor.fled))) {
    const fallback = nextCircularPlayer(
      s,
      s.activeTurnCharacterId,
      (p) => p.status === 'active' && (s.phase !== 'pos' || (!p.downed && !p.fled)),
    )
    if (fallback) {
      s = { ...s, activeTurnCharacterId: fallback.characterId }
    }
  }
  const remaining = s.clock.remainingMs ?? DND_TURN_TIMEOUT_MS
  const opened = openFreshTurnMenu(s, now, { turnRemainingMs: remaining })
  return opened
}

function renderVoteText(state: DndCampaignState, vote: DndVoteState): string {
  const proposer = findPlayerById(state, vote.proposerCharacterId)
  const required = vote.kind === 'cell_bad_end' ? vote.eligibleVoterIds.length : Math.floor(vote.eligibleVoterIds.length / 2) + 1
  const yesCount = Object.values(vote.votes).filter((v) => v === 'yes').length
  const lines = [
    `*Suara Kelompok ${vote.code}* · Usulan ${proposer?.name ?? 'Pemain'}`,
    vote.summaryPublic,
    `Biaya/risiko: ${vote.costPublic}`,
    `Syarat: ${yesCount}/${required} (${vote.kind === 'cell_bad_end' ? 'bulat' : 'mayoritas mutlak'}) · Batas 30 detik (diam = abstain).`,
    '1. Setuju',
    '2. Tolak',
  ]
  if (vote.actFirstEligibleIds.length > 0) {
    lines.push('3. Bertindak dulu (tahan keberangkatan sampai giliranmu selesai)')
  }
  lines.push(`Balas pesan ini atau ketik \`!dnd jawab ${vote.code} setuju|tolak${vote.actFirstEligibleIds.length > 0 ? '|bertindak dulu' : ''}\`.`)
  return lines.join('\n')
}

function openVote(
  state: DndCampaignState,
  now: number,
  params: {
    readonly proposer: DndPlayerState
    readonly kind: DndVoteState['kind']
    readonly routeId?: DndRouteId
    readonly targetId?: string
    readonly summaryPublic: string
    readonly costPublic: string
  },
): DndEngineResult {
  const proposalKey = proposalKeyFor(state.act || 1, state.phase, params.kind, params.routeId ?? params.targetId)
  const holds = reconcileProposalHolds(state)
  const held = holds.find((h) => h.proposalKey === proposalKey)
  if (held) {
    return fail(
      { ...state, proposalHolds: holds },
      'proposal_held',
      'Usulan ini baru saja ditolak dan kondisinya belum berubah. Tunggu hingga setiap pemilih mendapat satu kesempatan giliran atau kondisi yang memengaruhi usulan berubah.',
      state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
    )
  }

  // Check act-first block for departure routes
  if (params.kind === 'route') {
    const blocked = state.actFirstBlockedCharacterIds.filter((id) => {
      const p = findPlayerById(state, id)
      return p && p.status === 'active'
    })
    if (blocked.length > 0) {
      return fail(
        state,
        'act_first_blocked',
        'Keberangkatan masih ditahan karena ada pemain yang meminta bertindak dulu dan belum mendapat gilirannya.',
        state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
      )
    }
  }

  const eligibleVoters = activeVoters(state)
  const voterIds = eligibleVoters.map((p) => p.characterId)
  const cond = computeProposalCondition(state, params.kind, params.routeId, params.targetId)
  if (!cond.eligible) {
    return fail(state, 'vote_not_eligible', 'Usulan itu saat ini tidak sah.')
  }

  const actFirstEligibleIds =
    params.kind === 'route'
      ? voterIds.filter((id) => id !== params.proposer.characterId && !state.actedInActCharacterIds.includes(id))
      : []

  const frozenMs = state.clock.deadlineAt !== null
    ? Math.max(0, state.clock.deadlineAt - now)
    : (state.clock.remainingMs ?? DND_TURN_TIMEOUT_MS)

  const rev = nextRev(state)
  const code = makeCode('V', rev)
  const vote: DndVoteState = {
    voteId: `vote_${rev}`,
    code,
    proposalKey,
    kind: params.kind,
    targetId: params.targetId,
    routeId: params.routeId,
    proposerCharacterId: params.proposer.characterId,
    eligibleVoterIds: voterIds,
    actFirstEligibleIds,
    votes: { [params.proposer.characterId]: 'yes' },
    conditionSnapshot: cond,
    summaryPublic: params.summaryPublic,
    costPublic: params.costPublic,
    frozenTurnRemainingMs: frozenMs,
    startedAt: null,
    deadlineAt: null,
    durationMs: DND_VOTE_TIMEOUT_MS,
    revision: rev,
  }

  const nextState: DndCampaignState = {
    ...state,
    revision: rev,
    proposalHolds: holds,
    vote,
    draft: undefined,
    clock: {
      activeDecisionKey: `vote:${state.campaignId}:${code}`,
      activeKind: 'vote',
      startedAt: null,
      deadlineAt: null,
      remainingMs: DND_VOTE_TIMEOUT_MS,
      reminderSent: false,
      turnReminderSent: state.clock.turnReminderSent,
    },
    lastActivityAt: now,
  }

  // If 1/1 solo vote and no act-first voters waiting -> resolve immediately!
  const required = vote.kind === 'cell_bad_end' ? voterIds.length : Math.floor(voterIds.length / 2) + 1
  if (voterIds.length === 1 && required === 1) {
    return resolveVoteOutcome(nextState, true, now, `vote_auto:${state.campaignId}:${code}`)
  }

  const msg: DndOutboxCommand[] = state.groupJid
    ? [
        {
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: renderVoteText(nextState, vote),
          decisionCode: code,
          decisionKind: 'vote',
          startsClockKind: 'vote',
          startsClockDecisionKey: `vote:${state.campaignId}:${code}`,
          clockDurationMs: DND_VOTE_TIMEOUT_MS,
        },
      ]
    : []
  return {
    ok: true,
    state: nextState,
    events: [{ decisionKey: `vote_open:${state.campaignId}:${code}`, type: 'vote_opened', publicText: vote.summaryPublic }],
    messages: msg,
    diceRolls: [],
  }
}

function resolveVoteOutcome(
  state: DndCampaignState,
  approved: boolean,
  now: number,
  decisionKey: string,
): DndEngineResult {
  const vote = state.vote
  if (!vote) return fail(state, 'no_vote', 'Tidak ada suara aktif.')
  const proposer = findPlayerById(state, vote.proposerCharacterId)
  if (!approved) {
    const hold: DndProposalHold = {
      proposalKey: vote.proposalKey,
      act: state.act || 1,
      scene: state.phase,
      kind: vote.kind,
      targetId: vote.routeId ?? vote.targetId,
      condition: vote.conditionSnapshot,
      completedVoterIds: [],
      rejectedAt: now,
    }
    const baseState: DndCampaignState = {
      ...state,
      vote: undefined,
      proposalHolds: [...state.proposalHolds.filter((h) => h.proposalKey !== hold.proposalKey), hold],
      lastActivityAt: now,
    }
    const prefix: DndOutboxCommand[] = state.groupJid
      ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `Usulan ${vote.code} ditolak. Giliran ${proposer?.name ?? 'pengusul'} dilanjutkan tanpa biaya.`, decisionKind: 'other' }]
      : []
    const opened = openFreshTurnMenu(baseState, now, {
      turnRemainingMs: vote.frozenTurnRemainingMs,
      prefixMessages: prefix,
    })
    return {
      ok: true,
      state: opened.state,
      events: [{ decisionKey, type: 'vote_rejected', publicText: `Usulan ${vote.code} ditolak.` }],
      messages: opened.messages,
      diceRolls: [],
    }
  }

  // Approved vote!
  const cleared: DndCampaignState = { ...state, vote: undefined }
  if (vote.kind === 'route' && vote.routeId) {
    const r = vote.routeId
    if (r === 'sungai') {
      return finishAct1ToAct2(cleared, now, {
        route: 'sungai',
        medicineFate: state.sceneFacts.raftReady ? 'tiba' : 'tertinggal',
        recognizedByRagas: false,
        resultTexts: [state.sceneFacts.raftReady ? 'Rombongan berangkat lewat sungai bersama rakit obat.' : 'Rombongan berangkat lewat sungai tanpa peti obat.'],
        decisionKey,
        diceRolls: [],
      })
    }
    if (r === 'izin_tirsa') {
      return finishAct1ToAct2(cleared, now, {
        route: 'izin_tirsa',
        medicineFate: 'tiba',
        recognizedByRagas: false,
        grantLetterAndPromise: true,
        resultTexts: ['Rombongan berangkat lewat izin Tirsa bersama obat dan membawa surat tersegel.'],
        decisionKey,
        diceRolls: [],
      })
    }
    if (r === 'titian') {
      return finishAct1ToAct2(cleared, now, {
        route: 'titian',
        medicineFate: 'tiba',
        debt: 'warga',
        recognizedByRagas: false,
        resultTexts: ['Rombongan berangkat lewat titian bersama obat (utang bantuan warga tercatat).'],
        decisionKey,
        diceRolls: [],
      })
    }
    return finishAct1ToAct2(cleared, now, {
      route: 'kuitansi',
      medicineFate: 'tiba',
      recognizedByRagas: true,
      resultTexts: ['Rombongan berangkat lewat jalur kuitansi bersama obat. Ragas mengenali rombongan.'],
      decisionKey,
      diceRolls: [],
    })
  }

  if (vote.kind === 'opening_attack') {
    if (!proposer) return fail(cleared, 'missing_proposer', 'Pengusul tidak ditemukan.')
    const targetId = vote.targetId === 'tirsa' ? 'tirsa' : 'banu'
    const baseTarget = getTargetForAction(cleared, 'serang', 12)
    const attrInfo = bestAttackAttribute(proposer)
    const rev = nextRev(cleared)
    const draftCode = makeCode('P', rev)
    const draft: DndActionDraft = {
      draftId: `draft_${rev}`,
      code: draftCode,
      actorCharacterId: proposer.characterId,
      turnSeq: cleared.turnSeq,
      actionId: 'opening_attack_roll',
      targetId,
      label: `Serangan pembuka ke ${targetId === 'banu' ? 'Banu' : 'Tirsa'}`,
      kind: 'check',
      attribute: attrInfo.attr,
      targetDifficulty: baseTarget.target,
      usesDifficultyOverride: false,
      previewPublic: 'Pertarungan pos dimulai hanya setelah lemparan ini dikunci. Ganti atau batal menggugurkan persetujuan.',
      options: buildConfirmationDraftOptions(cleared, proposer, 'serang', targetId, attrInfo.attr, cleared.helpOffers),
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = {
      ...cleared,
      revision: rev,
      draft,
      clock: {
        ...cleared.clock,
        activeDecisionKey: `turn:${cleared.campaignId}:${cleared.turnSeq}:${draftCode}`,
        activeKind: 'turn',
        startedAt: null,
        deadlineAt: null,
        remainingMs: vote.frozenTurnRemainingMs,
      },
      lastActivityAt: now,
    }
    const msg: DndOutboxCommand[] = cleared.groupJid
      ? [
          {
            destinationKind: 'group',
            targetJid: cleared.groupJid,
            text: `Suara serangan pembuka disetujui!\n${renderDraftText(nextState, draft)}`,
            decisionCode: draftCode,
            decisionKind: 'draft',
            startsClockKind: 'turn',
            startsClockDecisionKey: `turn:${cleared.campaignId}:${cleared.turnSeq}:${draftCode}`,
            clockDurationMs: vote.frozenTurnRemainingMs,
          },
        ]
      : []
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'opening_attack_approved', publicText: 'Suara serangan pembuka disetujui; menunggu konfirmasi lempar.' }],
      messages: msg,
      diceRolls: [],
    }
  }

  if (vote.kind === 'cell_debt') {
    return finishAct1ToAct2(cleared, now, {
      medicineFate: state.sceneFacts.medicineFate,
      debt: 'nelayan',
      recognizedByRagas: true,
      resultTexts: ['Nelayan membebaskan rombongan dari sel dengan syarat utang bantuan.'],
      decisionKey,
      diceRolls: [],
    })
  }

  if (vote.kind === 'cell_unlock') {
    if (!proposer) return fail(cleared, 'missing_proposer', 'Pengusul tidak ditemukan.')
    const targetInfo = getTargetForAction(cleared, 'sel_buka_kunci', 12)
    const rev = nextRev(cleared)
    const draftCode = makeCode('P', rev)
    const actionKey = `${cleared.turnSeq}:sel_buka_kunci`
    const announced = { ...cleared.announcedTargetsByTurn, [actionKey]: targetInfo.target }
    const dmOv = targetInfo.usesOverride && cleared.dm.difficultyOverride
      ? { ...cleared.dm.difficultyOverride, reservedActionKey: actionKey, reservedTurnSeq: cleared.turnSeq }
      : cleared.dm.difficultyOverride
    const draft: DndActionDraft = {
      draftId: `draft_${rev}`,
      code: draftCode,
      actorCharacterId: proposer.characterId,
      turnSeq: cleared.turnSeq,
      actionId: 'sel_buka_kunci',
      label: 'Buka kunci sel',
      kind: 'check',
      attribute: 'gesit',
      targetDifficulty: targetInfo.target,
      usesDifficultyOverride: targetInfo.usesOverride,
      previewPublic: 'Risiko gagal sudah disetujui kelompok: berhasil bebas tanpa utang; gagal bebas dengan utang nelayan (tanpa suara kedua). Ragas tetap mengenali rombongan.',
      options: buildConfirmationDraftOptions(cleared, proposer, 'sel_buka_kunci', undefined, 'gesit', cleared.helpOffers),
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = {
      ...cleared,
      revision: rev,
      announcedTargetsByTurn: announced,
      dm: { ...cleared.dm, difficultyOverride: dmOv },
      draft,
      clock: {
        ...cleared.clock,
        activeDecisionKey: `turn:${cleared.campaignId}:${cleared.turnSeq}:${draftCode}`,
        activeKind: 'turn',
        startedAt: null,
        deadlineAt: null,
        remainingMs: vote.frozenTurnRemainingMs,
      },
      lastActivityAt: now,
    }
    const msg: DndOutboxCommand[] = cleared.groupJid
      ? [
          {
            destinationKind: 'group',
            targetJid: cleared.groupJid,
            text: `Suara risiko buka kunci sel disetujui!\n${renderDraftText(nextState, draft)}`,
            decisionCode: draftCode,
            decisionKind: 'draft',
            startsClockKind: 'turn',
            startsClockDecisionKey: `turn:${cleared.campaignId}:${cleared.turnSeq}:${draftCode}`,
            clockDurationMs: vote.frozenTurnRemainingMs,
          },
        ]
      : []
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'cell_unlock_approved', publicText: 'Suara buka kunci sel disetujui; menunggu konfirmasi lempar.' }],
      messages: msg,
      diceRolls: [],
    }
  }

  if (vote.kind === 'cell_bad_end') {
    return archiveCampaign(
      cleared,
      now,
      'akhir_buruk_sel',
      decisionKey,
      'Persetujuan bulat tercapai. Cerita berakhir di dalam sel tanpa hadiah atau rapat.',
    )
  }

  // early_meeting
  return openMeetingScene(cleared, now, ['Suara mayoritas menyetujui rapat dimulai lebih awal. Seluruh persiapan ditutup.'], decisionKey, [])
}

function handleActionSelection(
  state: DndCampaignState,
  actor: DndPlayerState,
  option: DndDecisionOption,
  now: number,
  rng: DndRng,
  freeText: string | undefined,
  decisionKey: string,
): DndEngineResult {
  const f = state.sceneFacts
  const actionId = option.actionId
  if (!actionId) return fail(state, 'invalid_option', 'Pilihan tidak memiliki aksi.')

  // Ability sub-menu
  if (actionId === '__ability_menu__') {
    if (actor.abilityUsedAct === state.act) {
      return fail(state, 'ability_used', 'Kemampuanmu sudah dipakai pada babak ini.')
    }
    const abilityOpts = availableClueOptionsForAbility(state, actor)
    if (abilityOpts.length === 0) {
      return fail(state, 'no_relevant_clue', 'Tidak ada petunjuk relevan saat ini; kemampuanmu tidak dihabiskan.')
    }
    const rev = nextRev(state)
    const draftCode = makeCode('A', rev)
    const dOpts: DndDecisionOption[] = []
    let num = 1
    if (LONCENG_KABUT_TEMPLATE.roles[actor.roleId].abilityId === 'lindungi') {
      for (const recipient of activePlayers(state)) {
        dOpts.push({
          num: num++,
          kind: 'ability_option',
          actionId: '__shield__',
          targetId: recipient.characterId,
          label: `Perisai 3 HP untuk ${recipient.name}`,
        })
      }
      for (const ao of abilityOpts.filter((a) => !a.allowedActionIds.includes('__shield__'))) {
        for (const recipient of activePlayers(state)) {
          dOpts.push({
            num: num++,
            kind: 'ability_option',
            actionId: ao.allowedActionIds[0],
            targetId: recipient.characterId,
            label: `${ao.label} → ${recipient.name}`,
          })
        }
      }
    } else {
      for (const ao of abilityOpts) {
        for (const recipient of activePlayers(state)) {
          dOpts.push({
            num: num++,
            kind: 'ability_option',
            actionId: ao.clueId,
            targetId: recipient.characterId,
            description: ao.allowedActionIds.join(','),
            label: `${ao.label} → penerima: ${recipient.name}`,
          })
        }
      }
    }
    dOpts.push({ num: num++, kind: 'cancel', label: 'Batal (kembali ke menu)' })
    const draft: DndActionDraft = {
      draftId: `ability_${rev}`,
      code: draftCode,
      actorCharacterId: actor.characterId,
      turnSeq: state.turnSeq,
      actionId: '__ability_menu__',
      label: `Pilih sasaran ${LONCENG_KABUT_TEMPLATE.roles[actor.roleId].abilityLabel}`,
      kind: 'certain',
      previewPublic: 'Pilih penerima dan kegunaan kemampuan (sekali per babak, gratis — tidak memakan aksi utama).',
      options: dOpts,
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = { ...state, revision: rev, draft, lastActivityAt: now }
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'ability_menu_opened' }],
      messages: state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: renderDraftText(nextState, draft), decisionCode: draftCode, decisionKind: 'draft' }]
        : [],
      diceRolls: [],
    }
  }

  // Free action: periksa_dermaga
  if (actionId === 'periksa_dermaga') {
    if (!f.boatReady) return fail(state, 'boat_not_ready', 'Perahu belum siap.')
    const text = f.barrelsLost
      ? 'Dermaga diperiksa: tong kosong sudah hanyut terbawa arus.'
      : 'Dermaga diperiksa: dua tong kosong masih ada di dekat perahu dan bisa dipakai membuat rakit (gratis, tidak memakan giliran).'
    const s: DndCampaignState = {
      ...state,
      sceneFacts: {
        ...f,
        barrelsKnown: f.barrelsLost ? f.barrelsKnown : true,
        revealedClues:
          !f.barrelsLost && !f.revealedClues.includes('tong_dermaga')
            ? [...f.revealedClues, 'tong_dermaga']
            : f.revealedClues,
      },
      lastActivityAt: now,
    }
    const remaining = s.clock.deadlineAt !== null ? Math.max(0, s.clock.deadlineAt - now) : (s.clock.remainingMs ?? DND_TURN_TIMEOUT_MS)
    const opened = openFreshTurnMenu(s, now, {
      turnRemainingMs: remaining,
      prefixMessages: s.groupJid ? [{ destinationKind: 'group', targetJid: s.groupJid, text, decisionKind: 'other' }] : [],
    })
    return {
      ok: true,
      state: opened.state,
      events: [{ decisionKey, type: 'dock_inspected', publicText: text }],
      messages: opened.messages,
      diceRolls: [],
    }
  }

  // Pass turn
  if (actionId === 'lewat') {
    if (state.phase === 'pos') {
      return advanceCombatAfterPlayerAction(state, actor.characterId, now, rng, [`${actor.name} memilih lewat.`], decisionKey, [], false)
    }
    const advanceFajar = state.phase === 'alun_alun' ? 1 : 0
    return advanceNonCombatTurn(
      state,
      actor.characterId,
      now,
      [`${actor.name} memilih lewat.${advanceFajar ? ` Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.` : ''}`],
      decisionKey,
      [],
      false,
      advanceFajar,
    )
  }

  // Certain action: tunjukkan_kuitansi_tenang
  if (actionId === 'tunjukkan_kuitansi_tenang') {
    if (!f.hasKuitansi || f.kuitansiConfiscated) return fail(state, 'no_kuitansi', 'Tidak ada kuitansi yang bisa ditunjukkan.')
    const s: DndCampaignState = {
      ...state,
      sceneFacts: {
        ...f,
        openRoutes: f.openRoutes.includes('kuitansi') ? f.openRoutes : [...f.openRoutes, 'kuitansi'],
      },
    }
    return advanceNonCombatTurn(
      s,
      actor.characterId,
      now,
      [`${actor.name} menunjukkan kuitansi. Rute jalur kuitansi kini terbuka (belum berpindah, belum dikenali Ragas). Ambil rute ini lewat suara pada giliran berikutnya.`],
      decisionKey,
      [],
      false,
      0,
    )
  }

  // Certain action in combat: tunjukkan_kuitansi_laga
  if (actionId === 'tunjukkan_kuitansi_laga') {
    if (!f.hasKuitansi || f.kuitansiConfiscated) return fail(state, 'no_kuitansi', 'Tidak ada kuitansi yang bisa ditunjukkan.')
    const medFate = f.medicineFate === 'hanyut' ? 'hanyut' : 'tiba'
    return finishAct1ToAct2(state, now, {
      route: 'kuitansi',
      medicineFate: medFate,
      recognizedByRagas: true,
      resultTexts: [`${actor.name} menunjukkan kuitansi! Penjaga langsung menghentikan serangan tanpa serangan lanjutan. Kuitansi tetap dipegang dan Ragas mengenali rombongan.`],
      decisionKey,
      diceRolls: [],
    })
  }

  // Certain action in combat: bertahan
  if (actionId === 'bertahan') {
    const players = updatePlayer(state, actor.characterId, (p) => ({ ...p, defending: true, defense: 12 }))
    return advanceCombatAfterPlayerAction(
      { ...state, players },
      actor.characterId,
      now,
      rng,
      [`${actor.name} mengambil sikap bertahan (pertahanan 12, -2 kerusakan pukulan pertama).`],
      decisionKey,
      [],
      false,
    )
  }

  // Certain action in combat: amankan_obat
  if (actionId === 'amankan_obat' && state.combat) {
    return advanceCombatAfterPlayerAction(
      {
        ...state,
        combat: { ...state.combat, medicineSecured: true },
        sceneFacts: { ...f, medicineFate: 'rakit' },
      },
      actor.characterId,
      now,
      rng,
      [`${actor.name} mengamankan peti obat dari tepi sungai!`],
      decisionKey,
      [],
      false,
    )
  }

  // Act II certain actions
  if (actionId === 'ajukan_dokumen') {
    if (evidenceReady(state)) return fail(state, 'evidence_already_ready', 'Bukti sudah siap dan sumbernya tidak dapat diganti.')
    const usableKuitansi = f.hasKuitansi && !f.kuitansiConfiscated
    if (!option.targetId) {
      if (f.hasLetter && usableKuitansi) {
        return fail(
          state,
          'disambiguation_required',
          'Pilih dokumen yang akan diajukan:\n1. Ajukan surat · Bukti siap, janji lunas (+1 Fajar)\n2. Ajukan kuitansi · Bukti saja, surat masih harus diantar (+1 Fajar)',
          state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
        )
      }
      const chosen = f.hasLetter ? 'surat' : usableKuitansi ? 'kuitansi' : undefined
      if (!chosen) return fail(state, 'no_document', 'Tidak ada dokumen yang bisa diajukan.')
      return handleActionSelection(state, actor, { ...option, targetId: chosen }, now, rng, freeText, decisionKey)
    }
    if (option.targetId === 'surat') {
      if (!f.hasLetter) return fail(state, 'no_letter', 'Surat Tirsa tidak tersedia.')
      const s: DndCampaignState = {
        ...state,
        sceneFacts: {
          ...f,
          evidenceSource: 'surat',
          hasLetter: false,
          tirsaPromise: 'paid',
          completedPrepActions: [...f.completedPrepActions, 'ajukan_dokumen'],
        },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [`${actor.name} mengajukan surat Tirsa! Bukti siap (sumber: surat) dan janji kepada Tirsa lunas. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
        decisionKey,
        [],
        false,
        1,
      )
    }
    if (option.targetId === 'kuitansi') {
      if (!usableKuitansi) return fail(state, 'no_kuitansi', 'Kuitansi tidak tersedia.')
      const s: DndCampaignState = {
        ...state,
        sceneFacts: {
          ...f,
          evidenceSource: 'kuitansi',
          completedPrepActions: [...f.completedPrepActions, 'ajukan_dokumen'],
        },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [`${actor.name} mengajukan kuitansi! Bukti siap (sumber: kuitansi).${f.hasLetter && f.tirsaPromise === 'unpaid' ? ' Surat Tirsa masih harus diantar secara terpisah.' : ''} Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
        decisionKey,
        [],
        false,
        1,
      )
    }
    return fail(state, 'invalid_document', 'Pilihan dokumen tidak dikenali.')
  }

  if (actionId === 'antar_surat') {
    if (!evidenceReady(state) || !f.hasLetter || f.tirsaPromise !== 'unpaid') {
      return fail(state, 'cannot_deliver_letter', 'Antar surat hanya tersedia jika Bukti sudah siap, surat masih dipegang, dan janji Tirsa belum lunas.')
    }
    const s: DndCampaignState = {
      ...state,
      sceneFacts: {
        ...f,
        hasLetter: false,
        tirsaPromise: 'paid',
        completedPrepActions: [...f.completedPrepActions, 'antar_surat'],
      },
    }
    return advanceNonCombatTurn(
      s,
      actor.characterId,
      now,
      [`${actor.name} mengantar surat kepada kepala desa. Janji kepada Tirsa lunas (sumber Bukti tetap: ${f.evidenceSource}). Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
      decisionKey,
      [],
      false,
      1,
    )
  }

  if (actionId === 'jemput_mira') {
    if (!medicineArrived(state) || f.witnessReady) return fail(state, 'cannot_fetch_mira', 'Tabib Mira belum bisa dijemput.')
    const s: DndCampaignState = {
      ...state,
      sceneFacts: { ...f, witnessReady: true, completedPrepActions: [...f.completedPrepActions, 'jemput_mira'] },
    }
    return advanceNonCombatTurn(
      s,
      actor.characterId,
      now,
      [`${actor.name} menjemput Tabib Mira. Saksi hadir! Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
      decisionKey,
      [],
      false,
      1,
    )
  }

  if (actionId === 'bayar_utang') {
    if (f.debt === 'none') return fail(state, 'no_debt', 'Tidak ada utang yang perlu dibayar.')
    const paidDebt = f.debt
    const s: DndCampaignState = {
      ...state,
      sceneFacts: {
        ...f,
        debt: 'none',
        citizensSafe: true,
        completedPrepActions: [...f.completedPrepActions, 'bayar_utang'],
      },
    }
    return advanceNonCombatTurn(
      s,
      actor.characterId,
      now,
      [`${actor.name} mengangkut karung untuk melunasi utang (${paidDebt}). Warga membantu memasang palang — warga aman! Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
      decisionKey,
      [],
      false,
      1,
    )
  }

  if (actionId === 'jaminan_pribadi') {
    if (f.completedPrepActions.includes('jaminan_pribadi')) {
      return fail(state, 'jaminan_used', 'Jaminan pribadi sudah dipakai kelompok.')
    }
    const targetKind = option.targetId === 'saksi' ? 'saksi' : option.targetId === 'bukti' ? 'bukti' : undefined
    if (!targetKind || (targetKind === 'bukti' && evidenceReady(state)) || (targetKind === 'saksi' && f.witnessReady)) {
      return fail(state, 'invalid_jaminan_target', 'Pilih tepat satu kebutuhan yang masih kurang (Bukti atau Saksi).')
    }
    const rev = nextRev(state)
    const code = makeCode('P', rev)
    const oblig = f.fajar === f.maxFajar - 1 ? ` ${obligationsWarning(state)}` : ''
    const draft: DndActionDraft = {
      draftId: `draft_${rev}`,
      code,
      actorCharacterId: actor.characterId,
      turnSeq: state.turnSeq,
      actionId: 'jaminan_pribadi',
      targetId: targetKind,
      label: `Jaminan pribadi untuk ${targetKind === 'bukti' ? 'Bukti' : 'Saksi'}`,
      kind: 'certain',
      previewPublic: `Biaya pribadi: ${actor.name} berjanji tinggal sebulan menjaga pengarsip, +1 Fajar, sekali untuk kelompok. Tidak melindungi warga.${oblig}`,
      options: [
        { num: 1, kind: 'confirm', actionId: 'jaminan_pribadi', targetId: targetKind, label: 'Setuju tinggal sebulan menjaga pengarsip dan konfirmasi' },
        { num: 2, kind: 'cancel', label: 'Batal' },
      ],
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = { ...state, revision: rev, draft, lastActivityAt: now }
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'jaminan_preview_opened' }],
      messages: state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: renderDraftText(nextState, draft), decisionCode: code, decisionKind: 'draft' }]
        : [],
      diceRolls: [],
    }
  }

  if (actionId === 'titip_urusan') {
    if (!isAct2AllThreeReady(state) || f.fajar >= f.maxFajar || f.completedPrepActions.includes('titip_urusan')) {
      return fail(state, 'titip_not_available', 'Titip urusan pribadi belum tersedia.')
    }
    const msgText = (freeText ?? f.pendingPersonalMessageDraft?.text ?? '').trim()
    if (!msgText) {
      return fail(
        state,
        'personal_message_needed',
        'Kirim isi pesan yang ingin dititipkan kepada tokoh yang ada (contoh: `!dnd pesan <isi pesan>`). Menitipkan kabar tidak menjamin hasil pencarian.',
        state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
      )
    }
    const rev = nextRev(state)
    const code = makeCode('P', rev)
    const oblig = f.fajar === f.maxFajar - 1 ? ` ${obligationsWarning(state)}` : ''
    const draft: DndActionDraft = {
      draftId: `draft_${rev}`,
      code,
      actorCharacterId: actor.characterId,
      turnSeq: state.turnSeq,
      actionId: 'titip_urusan',
      targetId: option.targetId ?? 'mira',
      label: 'Titip urusan pribadi kepada Tabib Mira',
      kind: 'certain',
      previewPublic: `Pesan: "${msgText}" · Memakai 1 langkah (+1 Fajar). Menitipkan kabar tidak menjamin orang, barang, atau hewan yang dicari ditemukan.${oblig}`,
      options: [
        { num: 1, kind: 'confirm', actionId: 'titip_urusan', targetId: option.targetId ?? 'mira', description: msgText, label: 'Konfirmasi titip pesan (+1 Fajar)' },
        { num: 2, kind: 'cancel', label: 'Batal' },
      ],
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = {
      ...state,
      revision: rev,
      draft,
      sceneFacts: { ...f, pendingPersonalMessageDraft: { characterId: actor.characterId, text: msgText } },
      lastActivityAt: now,
    }
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'titip_preview_opened' }],
      messages: state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: renderDraftText(nextState, draft), decisionCode: code, decisionKind: 'draft' }]
        : [],
      diceRolls: [],
    }
  }

  // Vote-requiring proposals
  if (actionId.startsWith('berangkat_')) {
    const route = actionId.slice('berangkat_'.length) as DndRouteId
    if (!f.openRoutes.includes(route)) return fail(state, 'route_not_open', 'Rute itu belum terbuka.')
    const obatNote = route === 'sungai' ? (f.raftReady ? 'obat ikut bersama rakit' : 'obat TIDAK ikut') : 'obat ikut'
    const costNote =
      route === 'sungai'
        ? 'Tanpa utang, belum dikenali Ragas.'
        : route === 'izin_tirsa'
          ? 'Menerima surat tersegel dan janji mengantar kepada kepala desa. Belum dikenali Ragas.'
          : route === 'titian'
            ? 'Mencatat utang bantuan kepada warga. Belum dikenali Ragas.'
            : 'Kuitansi tetap dipegang; Ragas mengenali rombongan (Fajar mulai 1/4).'
    return openVote(state, now, {
      proposer: actor,
      kind: 'route',
      routeId: route,
      summaryPublic: `Berangkat menuju desa lewat ${routeDisplayName(route)} (${obatNote}).`,
      costPublic: costNote,
    })
  }

  if (actionId === 'serang_pembuka') {
    const targetId = option.targetId === 'tirsa' ? 'tirsa' : 'banu'
    return openVote(state, now, {
      proposer: actor,
      kind: 'opening_attack',
      targetId,
      summaryPublic: `Menyerang ${targetId === 'banu' ? 'Banu' : 'Tirsa'} lebih dulu untuk membuka pertarungan pos.`,
      costPublic: 'Jika disetujui, lanjut ke konfirmasi lempar. Laga baru dimulai saat lemparan dikunci.',
    })
  }

  if (actionId === 'sel_utang') {
    return openVote(state, now, {
      proposer: actor,
      kind: 'cell_debt',
      summaryPublic: 'Bebas dari sel dengan bantuan nelayan.',
      costPublic: 'Mencatat utang bantuan kepada nelayan. Ragas mengenali rombongan (Fajar mulai 1/4).',
    })
  }

  if (actionId === 'sel_buka_kunci') {
    return openVote(state, now, {
      proposer: actor,
      kind: 'cell_unlock',
      summaryPublic: 'Membuka kunci sel (Gesit 12).',
      costPublic: 'Berhasil: bebas tanpa utang. Gagal: nelayan membebaskan dengan utang bantuan (tanpa suara kedua). Ragas tetap mengenali rombongan.',
    })
  }

  if (actionId === 'sel_akhir_buruk') {
    return openVote(state, now, {
      proposer: actor,
      kind: 'cell_bad_end',
      summaryPublic: 'Mengakhiri cerita di dalam sel.',
      costPublic: 'Butuh persetujuan bulat seluruh pemain hadir. Tanpa hadiah level atau rapat.',
    })
  }

  if (actionId === 'rapat_dini') {
    const oblig = obligationsWarning(state)
    return openVote(state, now, {
      proposer: actor,
      kind: 'early_meeting',
      summaryPublic: 'Menutup persiapan dan memulai rapat lebih awal.',
      costPublic: `Seluruh aksi persiapan ditutup termasuk antar surat.${oblig ? ` ${oblig}` : ''}`,
    })
  }

  // Risky check actions -> create confirmation draft (NEVER roll before confirmation!)
  const opp = LONCENG_KABUT_TEMPLATE.opportunities.find((o) => o.id === actionId)
  if (opp && (opp.kind === 'check' || opp.kind === 'combat')) {
    if (opp.id === 'bujuk_mundur') {
      if (
        (f.hasKuitansi && !f.kuitansiConfiscated) ||
        !state.combat ||
        state.combat.initialEnemyCount !== 2 ||
        activeEnemies(state.combat).length !== 1 ||
        state.combat.bujukMundurUsed
      ) {
        return fail(state, 'bujuk_not_available', 'Bujuk mundur tidak tersedia saat ini.')
      }
    }
    if (opp.id === 'serang') {
      const targetEnemy = state.combat?.enemies.find((e) => e.id === option.targetId && e.active && !e.defeated)
      if (!targetEnemy) return fail(state, 'invalid_target', 'Sasaran serangan tidak aktif.')
    }
    const attr: DndAttribute = opp.attribute ?? bestAttackAttribute(actor).attr
    const targetInfo = opp.id === 'serang'
      ? { target: 12 as DndCheckTarget, usesOverride: false }
      : getTargetForAction(state, opp.id, opp.baseTarget ?? 12)
    const actionKey = `${state.turnSeq}:${opp.id}`
    const announced = opp.id === 'serang'
      ? state.announcedTargetsByTurn
      : { ...state.announcedTargetsByTurn, [actionKey]: targetInfo.target }
    const dmOv = targetInfo.usesOverride && state.dm.difficultyOverride
      ? { ...state.dm.difficultyOverride, reservedActionKey: actionKey, reservedTurnSeq: state.turnSeq }
      : state.dm.difficultyOverride

    const applicableHelp = state.helpOffers.filter(
      (h) =>
        h.receiverCharacterId === actor.characterId &&
        h.turnSeq === state.turnSeq &&
        h.actionId === opp.id &&
        (!h.targetId || h.targetId === option.targetId),
    )

    const rev = nextRev(state)
    const draftCode = makeCode('P', rev)
    let previewText = opp.previewPublic
    if (opp.scene === 'jembatan' && opp.kind === 'check') {
      previewText = `${opp.previewPublic} (Curiga saat ini ${f.curiga}/${f.maxCuriga}).`
    }
    if (opp.id === 'apungkan_peti' && (!f.boatReady || !f.barrelsKnown || f.barrelsLost)) {
      return fail(state, 'raft_prereq_missing', 'Rakit membutuhkan perahu siap dan dua tong yang diketahui serta belum hanyut.')
    }
    if (opp.scene === 'alun_alun' && f.fajar === f.maxFajar - 1) {
      const oblig = obligationsWarning(state)
      if (oblig) previewText = `${previewText} ${oblig}`
    }

    const draft: DndActionDraft = {
      draftId: `draft_${rev}`,
      code: draftCode,
      actorCharacterId: actor.characterId,
      turnSeq: state.turnSeq,
      actionId: opp.id,
      targetId: option.targetId,
      label: option.targetId && opp.id === 'serang' ? `Serang ${option.targetId === 'banu' ? 'Banu' : 'Tirsa'}` : opp.label,
      kind: 'check',
      attribute: attr,
      targetDifficulty: targetInfo.target,
      usesDifficultyOverride: targetInfo.usesOverride,
      previewPublic: previewText,
      options: buildConfirmationDraftOptions(state, actor, opp.id, option.targetId, attr, applicableHelp),
      revision: rev,
      createdAt: now,
      locked: false,
    }
    const nextState: DndCampaignState = {
      ...state,
      revision: rev,
      announcedTargetsByTurn: announced,
      dm: { ...state.dm, difficultyOverride: dmOv },
      draft,
      lastActivityAt: now,
    }
    return {
      ok: true,
      state: nextState,
      events: [{ decisionKey, type: 'check_preview_opened', publicText: previewText }],
      messages: state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: renderDraftText(nextState, draft), decisionCode: draftCode, decisionKind: 'draft' }]
        : [],
      diceRolls: [],
    }
  }

  return fail(state, 'unsupported_action', 'Aksi itu belum tersedia di adegan ini.')
}

function executeLockedCheck(
  state: DndCampaignState,
  draft: DndActionDraft,
  chosenOpt: DndDecisionOption,
  now: number,
  rng: DndRng,
  decisionKey: string,
): DndEngineResult {
  const actor = findPlayerById(state, draft.actorCharacterId)
  if (!actor) return fail(state, 'missing_actor', 'Pemain tidak ditemukan.')

  const attr = draft.attribute ?? bestAttackAttribute(actor).attr
  const attrBonus = attributeBonus(actor, attr)
  let sitBonus = 0
  let sitSource: string | undefined
  let nextBonuses = state.storedBonuses
  let nextPlayers = state.players

  if (chosenOpt.kind === 'roll_ability' && chosenOpt.bonusId) {
    const bonus = state.storedBonuses.find((b) => b.bonusId === chosenOpt.bonusId)
    if (!bonus) return fail(state, 'bonus_unavailable', 'Bonus kemampuan tidak tersedia.')
    sitBonus = bonus.value
    sitSource = bonus.source
    nextBonuses = state.storedBonuses.filter((b) => b.bonusId !== bonus.bonusId)
  } else if (chosenOpt.kind === 'roll_help' && chosenOpt.offerId) {
    const offer = state.helpOffers.find((h) => h.offerId === chosenOpt.offerId)
    if (!offer) return fail(state, 'help_unavailable', 'Tawaran Bantu tidak tersedia.')
    const giver = findPlayerById(state, offer.giverCharacterId)
    if (!giver || giver.status !== 'active' || giver.downed || giver.fled || giver.bantuUsedAct === state.act) {
      return fail(state, 'help_giver_ineligible', 'Pemberi Bantu tidak lagi memenuhi syarat.')
    }
    sitBonus = offer.value
    sitSource = `bantu:${giver.name}`
    nextPlayers = updatePlayer(state, giver.characterId, (p) => ({ ...p, bantuUsedAct: state.act }))
  }

  const raw = rollD20(rng)
  const totalRolls = state.totalDiceRolls + 1
  const total = raw + attrBonus + sitBonus
  const target = draft.targetDifficulty ?? 12
  const success = total >= target
  const rollRec: DndDiceRollRecord = {
    rollSeq: totalRolls,
    purpose: draft.actionId,
    actorCharacterId: actor.characterId,
    actorName: actor.name,
    raw,
    attribute: attr,
    attributeBonus: attrBonus,
    situationalBonus: sitBonus,
    ...(sitSource ? { situationalSource: sitSource } : {}),
    total,
    target,
    success,
  }

  // Consume DM difficulty override if used on this roll
  const nextDm = draft.usesDifficultyOverride && state.dm.difficultyOverride
    ? { ...state.dm, difficultyOverride: undefined }
    : state.dm

  const rollLine = `${actor.name} · ${draft.label}: d20 ${raw} + ${attrBonus}${sitBonus > 0 ? ` + ${sitBonus}` : ''} = ${total} vs ${target} (${success ? 'BERHASIL' : 'GAGAL'}).`

  let s: DndCampaignState = {
    ...state,
    players: nextPlayers,
    storedBonuses: nextBonuses,
    helpOffers: [],
    draft: undefined,
    dm: nextDm,
    totalDiceRolls: totalRolls,
    lastActivityAt: now,
  }

  const f = s.sceneFacts

  // --- Act I bridge checks ---
  if (draft.actionId === 'menyelinap') {
    const attempted = [...f.attemptedActions, 'menyelinap']
    if (success) {
      s = {
        ...s,
        sceneFacts: {
          ...f,
          attemptedActions: attempted,
          boatReady: true,
          openRoutes: f.openRoutes.includes('sungai') ? f.openRoutes : [...f.openRoutes, 'sungai'],
        },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [rollLine, 'Perahu siap untuk semua orang. Peti obat tidak muat bersama mereka.'],
        decisionKey,
        [rollRec],
        false,
        0,
      )
    }
    const curiga = Math.min(f.maxCuriga, f.curiga + 1)
    s = {
      ...s,
      sceneFacts: {
        ...f,
        attemptedActions: attempted,
        curiga,
        hasKuitansi: true,
      },
    }
    const texts = [rollLine, `Dayung berbunyi! Banu menjatuhkan kuitansi palsu dan rombongan mengambilnya. Curiga ${curiga}/${f.maxCuriga}.`]
    if (curiga >= f.maxCuriga) {
      const nextStarter = nextCircularPlayer(s, actor.characterId, (p) => p.status === 'active') ?? actor
      const started = startCombat(s, now, 'curiga', nextStarter.characterId, texts, decisionKey, [rollRec])
      return { ok: true, state: started.state, events: started.events, messages: started.messages, diceRolls: [rollRec], consumedResultSeq: started.state.resultSeq }
    }
    return advanceNonCombatTurn(s, actor.characterId, now, texts, decisionKey, [rollRec], false, 0)
  }

  if (draft.actionId === 'minta_izin') {
    const attempted = [...f.attemptedActions, 'minta_izin']
    if (success) {
      s = {
        ...s,
        sceneFacts: {
          ...f,
          attemptedActions: attempted,
          openRoutes: f.openRoutes.includes('izin_tirsa') ? f.openRoutes : [...f.openRoutes, 'izin_tirsa'],
        },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [rollLine, 'Tirsa membuka pilihan lewat jembatan bersama obat dengan syarat mengantar surat tersegel kepada kepala desa.'],
        decisionKey,
        [rollRec],
        false,
        0,
      )
    }
    const curiga = Math.min(f.maxCuriga, f.curiga + 1)
    s = { ...s, sceneFacts: { ...f, attemptedActions: attempted, curiga } }
    const texts = [
      rollLine,
      `Negosiasi biasa tertutup. Curiga ${curiga}/${f.maxCuriga}.${f.hasKuitansi && !f.kuitansiConfiscated ? ' Jalur kuitansi masih bisa ditunjukkan.' : ''}`,
    ]
    if (curiga >= f.maxCuriga) {
      const nextStarter = nextCircularPlayer(s, actor.characterId, (p) => p.status === 'active') ?? actor
      const started = startCombat(s, now, 'curiga', nextStarter.characterId, texts, decisionKey, [rollRec])
      return { ok: true, state: started.state, events: started.events, messages: started.messages, diceRolls: [rollRec], consumedResultSeq: started.state.resultSeq }
    }
    return advanceNonCombatTurn(s, actor.characterId, now, texts, decisionKey, [rollRec], false, 0)
  }

  if (draft.actionId === 'angkat_gerobak') {
    const attempted = [...f.attemptedActions, 'angkat_gerobak']
    if (success) {
      s = {
        ...s,
        sceneFacts: {
          ...f,
          attemptedActions: attempted,
          openRoutes: f.openRoutes.includes('titian') ? f.openRoutes : [...f.openRoutes, 'titian'],
        },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [rollLine, 'Warga menawarkan titian bersama obat dengan imbalan janji membantu nanti (utang warga).'],
        decisionKey,
        [rollRec],
        false,
        0,
      )
    }
    const curiga = Math.min(f.maxCuriga, f.curiga + 1)
    s = { ...s, sceneFacts: { ...f, attemptedActions: attempted, curiga } }
    const texts = [rollLine, `Roda patah, titian tertutup. Warga tetap bisa memanggul peti lewat jalur lain. Curiga ${curiga}/${f.maxCuriga}.`]
    if (curiga >= f.maxCuriga) {
      const nextStarter = nextCircularPlayer(s, actor.characterId, (p) => p.status === 'active') ?? actor
      const started = startCombat(s, now, 'curiga', nextStarter.characterId, texts, decisionKey, [rollRec])
      return { ok: true, state: started.state, events: started.events, messages: started.messages, diceRolls: [rollRec], consumedResultSeq: started.state.resultSeq }
    }
    return advanceNonCombatTurn(s, actor.characterId, now, texts, decisionKey, [rollRec], false, 0)
  }

  if (draft.actionId === 'apungkan_peti') {
    const attempted = [...f.attemptedActions, 'apungkan_peti']
    if (success) {
      s = {
        ...s,
        sceneFacts: { ...f, attemptedActions: attempted, raftReady: true, medicineFate: 'rakit' },
      }
      return advanceNonCombatTurn(
        s,
        actor.characterId,
        now,
        [rollLine, 'Rakit terikat kuat. Obat kini bisa ikut lewat sungai!'],
        decisionKey,
        [rollRec],
        false,
        0,
      )
    }
    const curiga = Math.min(f.maxCuriga, f.curiga + 1)
    s = { ...s, sceneFacts: { ...f, attemptedActions: attempted, barrelsLost: true, curiga } }
    const texts = [rollLine, `Tong hanyut! Perahu tetap siap. Curiga ${curiga}/${f.maxCuriga}.`]
    if (curiga >= f.maxCuriga) {
      const nextStarter = nextCircularPlayer(s, actor.characterId, (p) => p.status === 'active') ?? actor
      const started = startCombat(s, now, 'curiga', nextStarter.characterId, texts, decisionKey, [rollRec])
      return { ok: true, state: started.state, events: started.events, messages: started.messages, diceRolls: [rollRec], consumedResultSeq: started.state.resultSeq }
    }
    return advanceNonCombatTurn(s, actor.characterId, now, texts, decisionKey, [rollRec], false, 0)
  }

  // --- Opening attack roll (starts combat with attacker having acted in Round 1!) ---
  if (draft.actionId === 'opening_attack_roll') {
    const started = startCombat(s, now, 'opening_attack', actor.characterId, ['Serangan pembuka dimulai!'], decisionKey, [rollRec], true)
    s = started.state
    const targetId = draft.targetId === 'tirsa' ? 'tirsa' : 'banu'
    const combat = s.combat!
    const enemies = combat.enemies.map((e) => {
      if (e.id !== targetId || !success) return e
      const newHp = Math.max(0, e.hp - 3)
      return { ...e, hp: newHp, defeated: newHp === 0 }
    })
    const hitEnemy = enemies.find((e) => e.id === targetId)!
    const texts = [
      started.messages[0]?.text ?? '',
      rollLine,
      success ? `${hitEnemy.name} terkena 3 kerusakan (sisa ${hitEnemy.hp}/${hitEnemy.maxHp} HP)${hitEnemy.defeated ? ' dan menyerah!' : '.'}` : 'Serangan meleset.',
    ].filter(Boolean)
    return advanceCombatAfterPlayerAction(
      { ...s, combat: { ...combat, enemies } },
      actor.characterId,
      now,
      rng,
      texts,
      decisionKey,
      [rollRec],
      false,
    )
  }

  // --- Combat checks ---
  if (draft.actionId === 'serang' && s.combat) {
    const targetId = draft.targetId === 'tirsa' ? 'tirsa' : 'banu'
    const enemies = s.combat.enemies.map((e) => {
      if (e.id !== targetId || !success) return e
      const newHp = Math.max(0, e.hp - 3)
      return { ...e, hp: newHp, defeated: newHp === 0 }
    })
    const hitEnemy = enemies.find((e) => e.id === targetId)!
    const texts = [
      rollLine,
      success
        ? `${hitEnemy.name} terkena 3 kerusakan (sisa ${hitEnemy.hp}/${hitEnemy.maxHp} HP)${hitEnemy.defeated ? ' dan menyerah!' : '.'}`
        : 'Serangan meleset.',
    ]
    return advanceCombatAfterPlayerAction(
      { ...s, combat: { ...s.combat, enemies } },
      actor.characterId,
      now,
      rng,
      texts,
      decisionKey,
      [rollRec],
      false,
    )
  }

  if (draft.actionId === 'kabur' && s.combat) {
    if (success) {
      const players = updatePlayer(s, actor.characterId, (p) => ({ ...p, fled: true }))
      return advanceCombatAfterPlayerAction(
        { ...s, players },
        actor.characterId,
        now,
        rng,
        [rollLine, `${actor.name} berhasil kabur ke tempat aman sampai laga selesai.`],
        decisionKey,
        [rollRec],
        false,
      )
    }
    return advanceCombatAfterPlayerAction(
      s,
      actor.characterId,
      now,
      rng,
      [rollLine, `${actor.name} gagal kabur.`],
      decisionKey,
      [rollRec],
      false,
    )
  }

  if (draft.actionId === 'bujuk_mundur' && s.combat) {
    const combat = { ...s.combat, bujukMundurUsed: true }
    if (success) {
      const medFate = f.medicineFate === 'hanyut' ? 'hanyut' : 'tiba'
      return finishAct1ToAct2(
        { ...s, combat },
        now,
        {
          medicineFate: medFate,
          recognizedByRagas: true,
          resultTexts: [rollLine, 'Penjaga yang tersisa bersedia mundur tanpa serangan lanjutan! Ragas akan mengenali rombongan.'],
          decisionKey,
          diceRolls: [rollRec],
        },
      )
    }
    return advanceCombatAfterPlayerAction(
      { ...s, combat },
      actor.characterId,
      now,
      rng,
      [rollLine, 'Bujukan gagal dan kesempatan membujuk ditutup.'],
      decisionKey,
      [rollRec],
      false,
    )
  }

  // --- Cell unlock check ---
  if (draft.actionId === 'sel_buka_kunci') {
    if (success) {
      return finishAct1ToAct2(s, now, {
        medicineFate: f.medicineFate,
        debt: 'none',
        recognizedByRagas: true,
        resultTexts: [rollLine, 'Kunci terbuka! Rombongan bebas dari sel tanpa utang.'],
        decisionKey,
        diceRolls: [rollRec],
      })
    }
    return finishAct1ToAct2(s, now, {
      medicineFate: f.medicineFate,
      debt: 'nelayan',
      recognizedByRagas: true,
      resultTexts: [rollLine, 'Kunci macet. Sesuai risiko yang disetujui, nelayan membebaskan rombongan dengan utang bantuan (tanpa suara kedua).'],
      decisionKey,
      diceRolls: [rollRec],
    })
  }

  // --- Act II checks ---
  if (draft.actionId === 'salin_piagam') {
    const completed = [...f.completedPrepActions, 'salin_piagam']
    if (success) {
      s = { ...s, sceneFacts: { ...f, evidenceSource: 'piagam', completedPrepActions: completed } }
      return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Piagam berhasil disalin! Bukti siap (sumber: piagam). Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
    }
    s = { ...s, sceneFacts: { ...f, completedPrepActions: completed } }
    return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Tangga ditarik sebelum piagam tersalin. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
  }

  if (draft.actionId === 'bujuk_pencatat') {
    const completed = [...f.completedPrepActions, 'bujuk_pencatat']
    if (success) {
      s = { ...s, sceneFacts: { ...f, witnessReady: true, completedPrepActions: completed } }
      return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Pencatat upeti bersedia menjadi Saksi! Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
    }
    s = { ...s, sceneFacts: { ...f, completedPrepActions: completed } }
    return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Pencatat upeti memilih bersembunyi. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
  }

  if (draft.actionId === 'lindungi_warga') {
    const completed = [...f.completedPrepActions, 'lindungi_warga']
    if (success) {
      s = { ...s, sceneFacts: { ...f, citizensSafe: true, completedPrepActions: completed } }
      return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Palang kokoh terpasang! Warga aman. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
    }
    s = { ...s, sceneFacts: { ...f, completedPrepActions: completed } }
    return advanceNonCombatTurn(s, actor.characterId, now, [rollLine, `Kayu patah saat dipasang. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`], decisionKey, [rollRec], false, 1)
  }

  return fail(state, 'unknown_check_action', 'Aksi uji tidak dikenali.')
}

function handleAbilityActivation(
  state: DndCampaignState,
  actor: DndPlayerState,
  chosenOpt: DndDecisionOption,
  now: number,
  decisionKey: string,
): DndEngineResult {
  if (actor.abilityUsedAct === state.act) {
    return fail(state, 'ability_used', 'Kemampuanmu sudah dipakai pada babak ini.')
  }
  const recipient = chosenOpt.targetId ? findPlayerById(state, chosenOpt.targetId) : actor
  if (!recipient || recipient.status !== 'active') {
    return fail(state, 'invalid_recipient', 'Penerima tidak aktif.')
  }
  const ability = LONCENG_KABUT_TEMPLATE.roles[actor.roleId].abilityId
  let nextPlayers = updatePlayer(state, actor.characterId, (p) => ({ ...p, abilityUsedAct: state.act }))
  let nextBonuses = state.storedBonuses
  let nextFacts = state.sceneFacts
  let notice = ''

  if (ability === 'lindungi' && chosenOpt.actionId === '__shield__') {
    nextPlayers = nextPlayers.map((p) => (p.characterId === recipient.characterId ? { ...p, shieldHp: 3 } : p))
    notice = `${actor.name} mengaktifkan Lindungi pada ${recipient.name} (perisai 3 poin kerusakan berikutnya).`
  } else if (ability === 'lindungi' && chosenOpt.actionId) {
    const bonus: DndStoredBonus = {
      bonusId: `b_${nextRev(state)}`,
      source: 'lindungi',
      providerCharacterId: actor.characterId,
      recipientCharacterId: recipient.characterId,
      act: state.act,
      value: 2,
      allowedActionIds: [chosenOpt.actionId],
      label: `Lindungi (+2 ${chosenOpt.actionId})`,
    }
    nextBonuses = [...nextBonuses, bonus]
    notice = `${actor.name} mengaktifkan Lindungi (+2 Kuat ${chosenOpt.actionId}) untuk ${recipient.name}.`
  } else if (chosenOpt.actionId) {
    const clueId = chosenOpt.actionId as DndClueId
    const clue = LONCENG_KABUT_TEMPLATE.clues[clueId]
    if (!clue) return fail(state, 'invalid_clue', 'Petunjuk tidak dikenal.')
    const allowedActionIds = chosenOpt.description ? chosenOpt.description.split(',').filter(Boolean) : [...clue.appliesTo]
    const allowedTargetIds =
      clueId === 'sikap_penjaga_banu'
        ? ['banu']
        : clueId === 'sikap_penjaga_tirsa'
          ? ['tirsa']
          : undefined
    const bonus: DndStoredBonus = {
      bonusId: `b_${nextRev(state)}`,
      source: ability,
      providerCharacterId: actor.characterId,
      recipientCharacterId: recipient.characterId,
      act: state.act,
      value: 2,
      allowedActionIds,
      ...(allowedTargetIds ? { allowedTargetIds } : {}),
      clueId,
      label: `${ability === 'intai' ? 'Intai' : 'Telaah'} (+2 ${allowedActionIds.join('/')})`,
    }
    nextBonuses = [...nextBonuses, bonus]
    const revealed = nextFacts.revealedClues.includes(clueId)
      ? nextFacts.revealedClues
      : [...nextFacts.revealedClues, clueId]
    nextFacts = {
      ...nextFacts,
      revealedClues: revealed,
      ...(clueId === 'arus_dan_tong' && !nextFacts.barrelsLost ? { barrelsKnown: true } : {}),
    }
    notice = `${actor.name} mengaktifkan ${ability === 'intai' ? 'Intai' : 'Telaah'}: ${clue.publicSummary} Bonus +2 untuk ${recipient.name} siap dipakai.`
  }

  const remaining = state.clock.deadlineAt !== null ? Math.max(0, state.clock.deadlineAt - now) : (state.clock.remainingMs ?? DND_TURN_TIMEOUT_MS)
  const s: DndCampaignState = {
    ...state,
    players: nextPlayers,
    storedBonuses: nextBonuses,
    sceneFacts: nextFacts,
    draft: undefined,
    lastActivityAt: now,
  }
  const opened = openFreshTurnMenu(s, now, {
    turnRemainingMs: remaining,
    prefixMessages: s.groupJid ? [{ destinationKind: 'group', targetJid: s.groupJid, text: notice, decisionKind: 'other' }] : [],
  })
  return {
    ok: true,
    state: opened.state,
    events: [{ decisionKey, type: 'ability_activated', publicText: notice }],
    messages: opened.messages,
    diceRolls: [],
  }
}

// ============================================================
// Main Pure Reducer Entry Point
// ============================================================

export function applyDndAction(
  state: DndCampaignState,
  input: DndActionInput,
  now: number,
  rng: DndRng,
): DndEngineResult {
  // Archive guard: only neutral ignore / no leaks after archive!
  if (state.phase === 'archived') {
    if (input.type === 'pause_release_answer' || input.type === 'pause_release_request') {
      return fail(state, 'neutral_ignored', 'Permintaan tidak berlaku.')
    }
    return fail(state, 'campaign_archived', 'Campaign sudah diarsipkan.')
  }

  switch (input.type) {
    case 'create_draft': {
      return {
        ok: true,
        state: createInitialCampaignState({
          campaignId: state.campaignId,
          displayCode: input.displayCode,
          botAccountId: state.botAccountId,
          ownerJid: input.ownerJid,
          now,
          title: input.title,
          maxPlayers: input.maxPlayers,
          mode: input.mode,
          comfortBounds: input.comfortBounds,
        }),
        events: [{ decisionKey: `create:${state.campaignId}`, type: 'draft_created' }],
        messages: [
          {
            destinationKind: 'owner_pc',
            targetJid: input.ownerJid,
            text:
              input.title && input.maxPlayers && input.mode
                ? `Draf *${input.title}* (${input.displayCode.toUpperCase()}) dibuat.\nBatas: ${input.maxPlayers} · Mode: ${input.mode} · Batas kenyamanan: ${input.comfortBounds ?? 'Tanpa kekerasan grafis.'}\nKirim \`!dnd start ${input.displayCode.toUpperCase()}\` di grup uji untuk membuka antrean.`
                : `Draf (${input.displayCode.toUpperCase()}) dibuat dari templat *Lonceng Kabut*.\nLangkah 1: ketik judul campaign.`,
            decisionKind: 'form',
          },
        ],
        diceRolls: [],
      }
    }

    case 'draft_step': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik draf yang bisa menyunting.')
      if (state.phase !== 'draft') return fail(state, 'not_draft', 'Draf sudah dibuka.')
      const raw = input.text.trim()
      if (raw.toLowerCase() === 'batal') {
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), setup: { ...state.setup, step: 'preview' } },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: state.ownerJid, text: 'Penyuntingan dibatalkan. Draf sebelumnya dipertahankan.', decisionKind: 'form' }],
          diceRolls: [],
        }
      }
      const s = state.setup
      const rev = nextRev(state)
      if (s.step === 'title') {
        const nextSetup = { ...s, title: raw.slice(0, 80) || s.title, step: 'max_players' as const, draftRevision: s.draftRevision + 1 }
        return { ok: true, state: { ...state, revision: rev, setup: nextSetup }, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Langkah 2: pilih batas pemain (1, 2, atau 3).', decisionKind: 'form' }], diceRolls: [] }
      }
      if (s.step === 'max_players') {
        if (!['1', '2', '3'].includes(raw)) return fail(state, 'invalid_max', 'Pilih angka 1, 2, atau 3.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        const nextSetup = { ...s, maxPlayers: Number(raw) as 1 | 2 | 3, step: 'mode' as const, draftRevision: s.draftRevision + 1 }
        return { ok: true, state: { ...state, revision: rev, setup: nextSetup }, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Langkah 3: pilih mode (ketat atau longgar).', decisionKind: 'form' }], diceRolls: [] }
      }
      if (s.step === 'mode') {
        const mode = raw.toLowerCase()
        if (mode !== 'ketat' && mode !== 'longgar') return fail(state, 'invalid_mode', 'Pilih `ketat` atau `longgar`.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        const nextSetup = { ...s, mode: mode as DndMode, step: 'comfort_bounds' as const, draftRevision: s.draftRevision + 1 }
        return { ok: true, state: { ...state, revision: rev, setup: nextSetup }, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Langkah 4: tulis batas kenyamanan meja (atau ketik `lewati`).', decisionKind: 'form' }], diceRolls: [] }
      }
      if (s.step === 'comfort_bounds') {
        const bounds = raw.toLowerCase() === 'lewati' ? 'Tanpa kekerasan grafis, aman untuk meja santai.' : raw.slice(0, 240)
        const nextSetup = { ...s, comfortBounds: bounds, step: 'preview' as const, draftRevision: s.draftRevision + 1 }
        const preview = [
          `*Pratinjau Publik Draf ${state.displayCode}*`,
          `Judul: ${nextSetup.title}`,
          `Templat: Lonceng Kabut v${state.templateVersion}`,
          `Batas: ${nextSetup.maxPlayers} pemain · Mode: ${nextSetup.mode}`,
          `Batas kenyamanan: ${nextSetup.comfortBounds}`,
          `Peran aktif: ${nextSetup.roles.filter((r) => r.enabled).map((r) => `${r.displayName} (asli: ${r.roleId})`).join(', ')}`,
          'Ketik `simpan` atau `!dnd edit <kode> <field> <nilai>`.',
        ].join('\n')
        return { ok: true, state: { ...state, revision: rev, setup: nextSetup }, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: preview, decisionKind: 'form' }], diceRolls: [] }
      }
      if (s.step === 'preview' && raw.toLowerCase() === 'simpan') {
        const nextSetup = { ...s, step: 'done' as const, draftRevision: s.draftRevision + 1 }
        return {
          ok: true,
          state: { ...state, revision: rev, setup: nextSetup },
          events: [{ decisionKey: `draft_saved:${state.campaignId}:${rev}`, type: 'draft_saved' }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Draf *${nextSetup.title}* (${state.displayCode}) tersimpan! Kirim \`!dnd start ${state.displayCode}\` di grup untuk membuka antrean.`, decisionKind: 'form' }],
          diceRolls: [],
        }
      }
      return fail(state, 'invalid_draft_step', 'Ketik `simpan` untuk menyimpan draf, atau `batal` untuk membuang perubahan.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
    }

    case 'edit_draft': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik yang bisa menyunting campaign.')
      if (state.phase === 'queue') {
        if (input.field !== 'max_players') {
          return fail(state, 'queue_only_limit', 'Saat antrean terbuka hanya batas pemain (`limit`) yang bisa diubah.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const n = Number(input.value)
        const currentCount = state.players.filter((p) => p.status === 'reserved' || p.status === 'ready').length
        if (!Number.isInteger(n) || n < 1 || n > 3 || n < currentCount) {
          return fail(state, 'invalid_limit', `Batas pemain harus 1–3 dan minimal sejumlah pendaftar saat ini (${currentCount}).`, { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), setup: { ...state.setup, maxPlayers: n as 1 | 2 | 3, draftRevision: state.setup.draftRevision + 1 }, lastActivityAt: now },
          events: [{ decisionKey: `edit_limit:${state.campaignId}:${nextRev(state)}`, type: 'queue_limit_updated', publicData: { maxPlayers: n } }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Batas pemain diubah menjadi ${n}.`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (state.phase !== 'draft') return fail(state, 'cannot_edit', 'Pengaturan campaign tidak bisa diubah setelah dimulai.')
      const rev = nextRev(state)
      let nextSetup = { ...state.setup, draftRevision: state.setup.draftRevision + 1 }
      if (input.field === 'title') nextSetup = { ...nextSetup, title: input.value.trim().slice(0, 80) || nextSetup.title }
      else if (input.field === 'max_players') {
        const n = Number(input.value)
        if (!Number.isInteger(n) || n < 1 || n > 3) return fail(state, 'invalid_max', 'Batas pemain harus 1–3.')
        nextSetup = { ...nextSetup, maxPlayers: n as 1 | 2 | 3 }
      } else if (input.field === 'mode') {
        const m = input.value.toLowerCase()
        if (m !== 'ketat' && m !== 'longgar') return fail(state, 'invalid_mode', 'Mode harus ketat atau longgar.')
        nextSetup = { ...nextSetup, mode: m }
      } else if (input.field === 'comfort_bounds') {
        nextSetup = { ...nextSetup, comfortBounds: input.value.trim().slice(0, 240) }
      } else if (input.field === 'role') {
        // format: roleId|displayName|description|on/off
        const [rId, disp, desc, flag] = input.value.split('|').map((v) => v.trim())
        if (!['penjaga', 'pengintai', 'cendekiawan'].includes(rId)) return fail(state, 'invalid_role', 'Peran harus penjaga, pengintai, atau cendekiawan.')
        const nextRoles = nextSetup.roles.map((r) =>
          r.roleId === rId
            ? {
                ...r,
                displayName: disp || r.displayName,
                description: desc || r.description,
                enabled: flag ? flag.toLowerCase() !== 'off' : r.enabled,
              }
            : r,
        )
        if (!nextRoles.some((r) => r.enabled)) return fail(state, 'at_least_one_role', 'Sedikitnya satu peran harus tersedia.')
        nextSetup = { ...nextSetup, roles: nextRoles }
      }
      return {
        ok: true,
        state: { ...state, revision: rev, setup: nextSetup, lastActivityAt: now },
        events: [{ decisionKey: `edit_draft:${state.campaignId}:${rev}`, type: 'draft_edited' }],
        messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Draf ${state.displayCode} diperbarui (${input.field}).`, decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'start_group': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik draf yang bisa membuka antrean di grup.')
      if (state.phase !== 'draft') return fail(state, 'not_draft', 'Draf ini sudah dibuka atau berjalan.')
      const rev = nextRev(state)
      if (input.isGroupAdmin) {
        const nextState: DndCampaignState = {
          ...state,
          revision: rev,
          phase: 'queue',
          groupJid: input.groupJid,
          setup: { ...state.setup, pendingStart: undefined },
          lastActivityAt: now,
        }
        const msg = `Pendaftaran *${nextState.setup.title}* (${nextState.displayCode}) dibuka! Slot: 0/${nextState.setup.maxPlayers}.\nKetik \`!dnd join\` untuk memesan slot.`
        return {
          ok: true,
          state: nextState,
          events: [{ decisionKey: `start_group:${state.campaignId}:${rev}`, type: 'queue_opened', publicText: msg }],
          messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: msg, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      const approveCode = makeCode('K', rev)
      const nextState: DndCampaignState = {
        ...state,
        revision: rev,
        setup: {
          ...state.setup,
          pendingStart: {
            groupJid: input.groupJid,
            code: approveCode,
            draftRevision: state.setup.draftRevision,
            ownerJid: input.ownerJid,
            expiresAt: now + DND_START_APPROVAL_TTL_MS,
          },
        },
        lastActivityAt: now,
      }
      const msg = `Pemilik draf bukan admin grup ini. Admin grup terverifikasi dapat menyetujui pembukaan *${nextState.setup.title}* (${nextState.displayCode}) dalam 5 menit dengan \`!dnd jawab ${approveCode} setuju\` (atau \`tolak\`).`
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `start_approval_req:${state.campaignId}:${rev}`, type: 'start_approval_requested' }],
        messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: msg, decisionCode: approveCode, decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'approve_start': {
      const pending = state.setup.pendingStart
      if (!pending || pending.code !== input.code.toUpperCase() || pending.groupJid !== input.groupJid) {
        return fail(state, 'invalid_approval_code', 'Kode persetujuan tidak cocok.')
      }
      if (!input.isGroupAdmin) return fail(state, 'not_group_admin', 'Hanya admin grup terverifikasi yang dapat menyetujui.')
      if (now >= pending.expiresAt || pending.draftRevision !== state.setup.draftRevision) {
        return fail(
          { ...state, revision: nextRev(state), setup: { ...state.setup, pendingStart: undefined } },
          'approval_expired',
          'Permintaan persetujuan kedaluwarsa atau draf telah berubah.',
          { destinationKind: 'group', targetJid: input.groupJid },
        )
      }
      const rev = nextRev(state)
      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: rev, setup: { ...state.setup, pendingStart: undefined } },
          events: [{ decisionKey: `start_denied:${state.campaignId}:${rev}`, type: 'start_approval_denied' }],
          messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: 'Pembukaan campaign ditolak. Draf tetap tersimpan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      const nextState: DndCampaignState = {
        ...state,
        revision: rev,
        phase: 'queue',
        groupJid: input.groupJid,
        setup: { ...state.setup, pendingStart: undefined },
        lastActivityAt: now,
      }
      const msg = `Disetujui! Pendaftaran *${nextState.setup.title}* (${nextState.displayCode}) dibuka. Slot: 0/${nextState.setup.maxPlayers}. Ketik \`!dnd join\`.`
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `start_approved:${state.campaignId}:${rev}`, type: 'queue_opened', publicText: msg }],
        messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: msg, decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'join': {
      if (state.phase !== 'queue' || state.groupJid !== input.groupJid) {
        return fail(state, 'queue_closed', 'Tidak ada antrean terbuka di grup ini.', { destinationKind: 'group', targetJid: input.groupJid })
      }
      if (input.actorJid === state.ownerJid) {
        return fail(state, 'owner_cannot_join', 'Pemilik campaign tidak boleh ikut sebagai pemain pada campaign miliknya.', { destinationKind: 'group', targetJid: input.groupJid })
      }
      const existing = findPlayerByJid(state, input.actorJid)
      if (existing && (existing.status === 'reserved' || existing.status === 'ready')) {
        const pcText = existing.status === 'ready'
          ? `Karaktermu (${existing.name}) sudah siap di ${state.displayCode}.`
          : `Formulirmu untuk ${state.displayCode} sudah aktif. Balas atau ketik \`!dnd karakter ${state.displayCode}\` di PC.`
        return {
          ok: true,
          state,
          events: [],
          messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: `Slotmu sudah dicadangkan. Chat pribadi ke Chlona dan kirim \`!dnd karakter ${state.displayCode}\`.`, decisionKind: 'other' }, ...(input.canInitiatePc ? [{ destinationKind: 'player_pc' as const, targetJid: input.actorJid, text: pcText, decisionKind: 'form' as const }] : [])],
          diceRolls: [],
        }
      }
      const occupied = state.players.filter((p) => p.status === 'reserved' || p.status === 'ready').length
      if (occupied >= state.setup.maxPlayers) {
        return fail(state, 'queue_full', `Pendaftaran ${state.displayCode} sudah penuh (${occupied}/${state.setup.maxPlayers}).`, { destinationKind: 'group', targetJid: input.groupJid })
      }
      const rev = nextRev(state)
      const nextOrder = state.players.reduce((max, p) => Math.max(max, p.joinOrder), 0) + 1
      const defaultRole = state.setup.roles.find((r) => r.enabled)?.roleId ?? 'penjaga'
      const player: DndPlayerState = {
        characterId: `char_${state.campaignId}_${nextOrder}`,
        accountJid: input.actorJid,
        name: '',
        roleId: defaultRole,
        roleDisplayName: LONCENG_KABUT_TEMPLATE.roles[defaultRole].defaultName,
        joinOrder: nextOrder,
        status: 'reserved',
        level: 1,
        hp: LONCENG_KABUT_TEMPLATE.roles[defaultRole].initialHp,
        maxHp: LONCENG_KABUT_TEMPLATE.roles[defaultRole].initialHp,
        defense: 10,
        defending: false,
        shieldHp: 0,
        downed: false,
        fled: false,
        abilityUsedAct: null,
        bantuUsedAct: null,
        presentActs: [],
        awardedActs: [],
        reservedAt: now,
        formStep: 'name',
        formVersion: 1,
        formLastProgressAt: now,
        formReminderSent: false,
        formDeadlineAt: now + DND_FORM_REMINDER_MS,
        formExpiresAt: now + DND_FORM_TIMEOUT_MS,
      }
      const nextState: DndCampaignState = {
        ...state,
        revision: rev,
        players: [...state.players, player],
        lastActivityAt: now,
      }
      const msgs: DndOutboxCommand[] = [
        {
          destinationKind: 'group',
          targetJid: input.groupJid,
          text: `Satu slot dicadangkan (${occupied + 1}/${state.setup.maxPlayers}). Chat pribadi ke Chlona dan kirim \`!dnd karakter ${state.displayCode}\`.`,
          decisionKind: 'other',
        },
      ]
      if (input.canInitiatePc) {
        msgs.push({
          destinationKind: 'player_pc',
          targetJid: input.actorJid,
          text: `Halo! Untuk *${state.setup.title}* (${state.displayCode}), tulis nama karaktermu (yang mudah dibedakan). Ketik \`batal\` untuk menutup sementara.`,
          decisionKind: 'form',
        })
      }
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `join:${state.campaignId}:${input.actorJid}:${rev}`, type: 'player_joined' }],
        messages: msgs,
        diceRolls: [],
      }
    }

    case 'form_input': {
      const player = findPlayerByJid(state, input.actorJid)
      if (!player || (player.status !== 'reserved' && player.status !== 'ready')) {
        return fail(state, 'not_in_campaign', 'Kamu tidak memiliki formulir karakter aktif.')
      }
      if (player.status === 'ready') {
        const card = [
          `*Kartu Karaktermu (${state.displayCode})*`,
          `Nama: ${player.name}`,
          `Peran: ${player.roleDisplayName} (${player.roleId})`,
          `Level ${player.level} · HP ${player.hp}/${player.maxHp} · Pertahanan ${player.defense}`,
          `Kuat +${LONCENG_KABUT_TEMPLATE.roles[player.roleId].kuat} · Gesit +${LONCENG_KABUT_TEMPLATE.roles[player.roleId].gesit} · Akal +${LONCENG_KABUT_TEMPLATE.roles[player.roleId].akal}`,
          ...(player.privateReason ? [`Alasan pribadi (rahasia): ${player.privateReason}`] : []),
        ].join('\n')
        return { ok: true, state, events: [], messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: card, decisionKind: 'form' }], diceRolls: [] }
      }
      const raw = input.text.trim()
      if (raw.toLowerCase() === 'batal') {
        // Closing form keeps slot reservation until leave or timeout!
        return {
          ok: true,
          state,
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: `Formulir ditutup sementara. Slotmu di ${state.displayCode} tetap dicadangkan sampai keluar atau habis waktu 20 menit.`, decisionKind: 'form' }],
          diceRolls: [],
        }
      }
      if (raw.toLowerCase() === 'kembali') {
        const prevStep =
          player.formStep === 'role'
            ? 'name'
            : player.formStep === 'reason'
              ? 'role'
              : player.formStep === 'preview'
                ? 'reason'
                : 'name'
        const updated = { ...player, formStep: prevStep as typeof player.formStep, formLastProgressAt: now, formReminderSent: false, formDeadlineAt: now + DND_FORM_REMINDER_MS, formExpiresAt: now + DND_FORM_TIMEOUT_MS, formVersion: player.formVersion + 1 }
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), players: updatePlayer(state, player.characterId, () => updated) },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: `Kembali ke langkah ${prevStep}.`, decisionKind: 'form' }],
          diceRolls: [],
        }
      }

      const rev = nextRev(state)
      const enabledRoles = state.setup.roles.filter((r) => r.enabled)

      if (player.formStep === 'name') {
        const cleanName = raw.slice(0, 40)
        if (!cleanName) return fail(state, 'empty_name', 'Tulis nama karakter terlebih dahulu.', { destinationKind: 'player_pc', targetJid: input.actorJid })
        const duplicate = state.players.some(
          (p) => p.characterId !== player.characterId && (p.name.toLowerCase() === cleanName.toLowerCase() || (p.formDraftName?.toLowerCase() === cleanName.toLowerCase())),
        )
        if (duplicate) return fail(state, 'duplicate_name', 'Nama itu sudah dipakai pemain lain. Pilih nama yang mudah dibedakan.', { destinationKind: 'player_pc', targetJid: input.actorJid })
        const updated: DndPlayerState = {
          ...player,
          formDraftName: cleanName,
          formStep: 'role',
          formVersion: player.formVersion + 1,
          formLastProgressAt: now,
          formReminderSent: false,
          formDeadlineAt: now + DND_FORM_REMINDER_MS,
          formExpiresAt: now + DND_FORM_TIMEOUT_MS,
        }
        const roleList = enabledRoles
          .map((r, i) => {
            const st = LONCENG_KABUT_TEMPLATE.roles[r.roleId]
            return `${i + 1}. ${r.displayName} (asli: ${st.defaultName}) — HP ${st.initialHp}, Kuat +${st.kuat}, Gesit +${st.gesit}, Akal +${st.akal}`
          })
          .join('\n')
        return {
          ok: true,
          state: { ...state, revision: rev, players: updatePlayer(state, player.characterId, () => updated) },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: `Pilih peran untuk *${cleanName}*:\n${roleList}`, decisionKind: 'form' }],
          diceRolls: [],
        }
      }

      if (player.formStep === 'role') {
        const lower = raw.toLowerCase()
        const byNum = /^\d+$/.test(lower) ? enabledRoles[Number(lower) - 1] : undefined
        const byName = enabledRoles.find((r) => r.roleId === lower || r.displayName.toLowerCase() === lower || LONCENG_KABUT_TEMPLATE.roles[r.roleId].defaultName.toLowerCase() === lower)
        const chosen = byNum ?? byName
        if (!chosen) return fail(state, 'invalid_role', 'Pilih nomor atau nama peran yang tersedia.', { destinationKind: 'player_pc', targetJid: input.actorJid })
        const updated: DndPlayerState = {
          ...player,
          formDraftRoleId: chosen.roleId,
          formStep: 'reason',
          formVersion: player.formVersion + 1,
          formLastProgressAt: now,
          formReminderSent: false,
          formDeadlineAt: now + DND_FORM_REMINDER_MS,
          formExpiresAt: now + DND_FORM_TIMEOUT_MS,
        }
        return {
          ok: true,
          state: { ...state, revision: rev, players: updatePlayer(state, player.characterId, () => updated) },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: 'Tulis alasan pribadi karaktermu datang ke desa (opsional/privat — ketik `lewati` untuk melewati).', decisionKind: 'form' }],
          diceRolls: [],
        }
      }

      if (player.formStep === 'reason') {
        const reason = raw.toLowerCase() === 'lewati' ? undefined : raw.slice(0, 240)
        const rId = player.formDraftRoleId ?? enabledRoles[0]?.roleId ?? 'penjaga'
        const rCust = state.setup.roles.find((r) => r.roleId === rId)
        const st = LONCENG_KABUT_TEMPLATE.roles[rId]
        const updated: DndPlayerState = {
          ...player,
          formDraftReason: reason,
          formStep: 'preview',
          formVersion: player.formVersion + 1,
          formLastProgressAt: now,
          formReminderSent: false,
          formDeadlineAt: now + DND_FORM_REMINDER_MS,
          formExpiresAt: now + DND_FORM_TIMEOUT_MS,
        }
        const preview = [
          `*Pratinjau Karakter (${state.displayCode})*`,
          `Nama: ${updated.formDraftName ?? player.name}`,
          `Peran: ${rCust?.displayName ?? st.defaultName} (HP ${st.initialHp}, Kuat +${st.kuat}, Gesit +${st.gesit}, Akal +${st.akal})`,
          ...(reason ? [`Alasan pribadi (privat, tidak dikirim ke grup): ${reason}`] : ['Alasan pribadi: (dilewati)']),
          '1. Simpan\n2. Ubah',
        ].join('\n')
        return {
          ok: true,
          state: { ...state, revision: rev, players: updatePlayer(state, player.characterId, () => updated) },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: preview, decisionKind: 'form' }],
          diceRolls: [],
        }
      }

      // preview step
      const lower = raw.toLowerCase()
      if (lower === '2' || lower === 'ubah') {
        const updated: DndPlayerState = {
          ...player,
          formStep: 'name',
          formVersion: player.formVersion + 1,
          formLastProgressAt: now,
          formReminderSent: false,
          formDeadlineAt: now + DND_FORM_REMINDER_MS,
          formExpiresAt: now + DND_FORM_TIMEOUT_MS,
        }
        return {
          ok: true,
          state: { ...state, revision: rev, players: updatePlayer(state, player.characterId, () => updated) },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: 'Ubah karakter: tulis ulang nama karaktermu.', decisionKind: 'form' }],
          diceRolls: [],
        }
      }
      if (lower === '1' || lower === 'simpan') {
        const rId = player.formDraftRoleId ?? enabledRoles[0]?.roleId ?? 'penjaga'
        const rCust = state.setup.roles.find((r) => r.roleId === rId)
        const st = LONCENG_KABUT_TEMPLATE.roles[rId]
        const finalName = player.formDraftName || 'Petualang'
        const updated: DndPlayerState = {
          ...player,
          name: finalName,
          roleId: rId,
          roleDisplayName: rCust?.displayName ?? st.defaultName,
          privateReason: player.formDraftReason,
          hp: st.initialHp,
          maxHp: st.initialHp,
          status: 'ready',
          formStep: 'done',
          formVersion: player.formVersion + 1,
          formDeadlineAt: null,
          formExpiresAt: null,
        }
        const nextState: DndCampaignState = {
          ...state,
          revision: rev,
          players: updatePlayer(state, player.characterId, () => updated),
          lastActivityAt: now,
        }
        const msgs: DndOutboxCommand[] = [
          { destinationKind: 'player_pc', targetJid: input.actorJid, text: `Karakter *${finalName}* (${updated.roleDisplayName}) tersimpan dan siap bermain di ${state.displayCode}!`, decisionKind: 'form' },
        ]
        // Group gets name + role + ready status, NEVER privateReason!
        if (state.groupJid) {
          msgs.push({
            destinationKind: 'group',
            targetJid: state.groupJid,
            text: `${finalName} (${updated.roleDisplayName}) siap bermain!`,
            decisionKind: 'other',
          })
        }
        return {
          ok: true,
          state: nextState,
          events: [{ decisionKey: `char_saved:${state.campaignId}:${player.characterId}:${rev}`, type: 'character_ready', publicText: `${finalName} siap bermain.` }],
          messages: msgs,
          diceRolls: [],
        }
      }
      return fail(state, 'invalid_preview_reply', 'Balas `1` (Simpan) atau `2` (Ubah).', { destinationKind: 'player_pc', targetJid: input.actorJid })
    }

    case 'form_remind': {
      const p = findPlayerByJid(state, input.actorJid)
      if (!p || p.status !== 'reserved' || p.formReminderSent) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      const nextState: DndCampaignState = {
        ...state,
        players: updatePlayer(state, p.characterId, (x) => ({ ...x, formReminderSent: true })),
      }
      return {
        ok: true,
        state: nextState,
        events: [],
        messages: [
          { destinationKind: 'player_pc', targetJid: p.accountJid, text: `Pengingat: selesaikan formulir karaktermu untuk ${state.displayCode} dalam 10 menit lagi sebelum slot dilepas.`, decisionKind: 'form' },
        ],
        diceRolls: [],
      }
    }

    case 'form_expire': {
      const p = findPlayerByJid(state, input.actorJid)
      if (!p || p.status !== 'reserved') return { ok: true, state, events: [], messages: [], diceRolls: [] }
      const nextState: DndCampaignState = {
        ...state,
        revision: nextRev(state),
        players: state.players.filter((x) => x.characterId !== p.characterId),
        lastActivityAt: now,
      }
      const msgs: DndOutboxCommand[] = [
        { destinationKind: 'player_pc', targetJid: p.accountJid, text: `Slotmu di ${state.displayCode} dilepas karena formulir karakter tidak selesai dalam 20 menit.`, decisionKind: 'form' },
      ]
      if (state.groupJid) {
        msgs.push({ destinationKind: 'group', targetJid: state.groupJid, text: `Satu slot di ${state.displayCode} dilepas karena formulir belum selesai.`, decisionKind: 'other' })
      }
      return { ok: true, state: nextState, events: [{ decisionKey: `form_expired:${state.campaignId}:${p.characterId}`, type: 'slot_released' }], messages: msgs, diceRolls: [] }
    }

    case 'leave_queue': {
      if (state.phase !== 'queue') return fail(state, 'not_queue', 'Campaign tidak sedang dalam antrean.')
      const p = findPlayerByJid(state, input.actorJid)
      if (!p || (p.status !== 'reserved' && p.status !== 'ready')) return fail(state, 'not_joined', 'Kamu belum terdaftar di antrean ini.')
      const nextState: DndCampaignState = {
        ...state,
        revision: nextRev(state),
        players: state.players.filter((x) => x.characterId !== p.characterId),
        lastActivityAt: now,
      }
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `leave_queue:${state.campaignId}:${p.characterId}:${nextRev(state)}`, type: 'queue_left' }],
        messages: state.groupJid
          ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `${p.name || 'Satu peserta'} melepas slot dari antrean ${state.displayCode}.`, decisionKind: 'other' }]
          : [],
        diceRolls: [],
      }
    }

    case 'cancel_queue_request': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik campaign yang dapat membatalkan antrean.')
      if (state.phase !== 'queue') return fail(state, 'not_queue', 'Antrean tidak sedang terbuka.')
      const rev = nextRev(state)
      const code = makeCode('K', rev)
      return {
        ok: true,
        state: { ...state, revision: rev, pendingCancelQueueConfirm: { code, ownerJid: input.ownerJid, createdAt: now } },
        events: [],
        messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Konfirmasi pembatalan antrean ${state.displayCode}: ketik \`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'cancel_queue_confirm': {
      const pending = state.pendingCancelQueueConfirm
      if (!pending || pending.ownerJid !== input.ownerJid || pending.code !== input.code.toUpperCase()) {
        return fail(state, 'invalid_code', 'Kode konfirmasi tidak cocok.')
      }
      const rev = nextRev(state)
      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: rev, pendingCancelQueueConfirm: undefined },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Pembatalan antrean dibatalkan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      const msgs: DndOutboxCommand[] = [
        { destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Antrean ${state.displayCode} dibatalkan dan dikembalikan ke draf.`, decisionKind: 'other' },
      ]
      for (const p of state.players) {
        msgs.push({ destinationKind: 'player_pc', targetJid: p.accountJid, text: `Antrean ${state.displayCode} dibatalkan oleh pemilik. Formulir aktif dicabut.`, decisionKind: 'form' })
      }
      if (state.groupJid) {
        msgs.push({ destinationKind: 'group', targetJid: state.groupJid, text: `Antrean ${state.displayCode} dibatalkan.`, decisionKind: 'other' })
      }
      return {
        ok: true,
        state: {
          ...state,
          revision: rev,
          phase: 'draft',
          groupJid: undefined,
          players: [],
          pendingCancelQueueConfirm: undefined,
          lastActivityAt: now,
        },
        events: [{ decisionKey: `cancel_queue:${state.campaignId}:${rev}`, type: 'queue_cancelled' }],
        messages: msgs,
        diceRolls: [],
      }
    }

    case 'start_campaign': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik campaign yang dapat memulai permainan.', { destinationKind: 'group', targetJid: input.groupJid })
      if (state.phase !== 'queue' || state.groupJid !== input.groupJid) return fail(state, 'not_queue', 'Tidak ada antrean siap dimulai di grup ini.', { destinationKind: 'group', targetJid: input.groupJid })
      const registered = state.players.filter((p) => p.status === 'reserved' || p.status === 'ready')
      const waiting = registered.filter((p) => p.status === 'reserved')
      if (registered.length === 0) {
        return fail(state, 'no_players', 'Belum ada peserta terdaftar. Minimal 1 peserta siap untuk mulai.', { destinationKind: 'group', targetJid: input.groupJid })
      }
      if (waiting.length > 0) {
        const names = waiting.map((p) => p.formDraftName || p.name || `Peserta #${p.joinOrder}`).join(', ')
        return fail(
          state,
          'players_not_ready',
          `Belum bisa mulai: ${waiting.length} dari ${registered.length} peserta belum menyimpan karakter (${names}).`,
          { destinationKind: 'group', targetJid: input.groupJid },
        )
      }
      const ordered = [...registered]
        .sort((a, b) => a.joinOrder - b.joinOrder)
        .map((p) => ({ ...p, status: 'active' as const, presentActs: [1] }))
      const first = ordered[0]!
      const s: DndCampaignState = {
        ...state,
        phase: 'jembatan',
        act: 1,
        players: ordered,
        activeTurnCharacterId: first.characterId,
        phaseStarterCharacterId: first.characterId,
        turnSeq: 1,
        roundActedCharacterIds: [],
        roundTimedOutOnly: true,
        lastActivityAt: now,
      }
      const opened = openFreshTurnMenu(s, now)
      return {
        ok: true,
        state: opened.state,
        events: [{ decisionKey: `campaign_started:${state.campaignId}`, type: 'campaign_started', publicText: `Petualangan ${state.setup.title} dimulai!` }],
        messages: opened.messages,
        diceRolls: [],
      }
    }

    case 'bantu_offer': {
      if (!['jembatan', 'pos', 'sel', 'alun_alun'].includes(state.phase)) {
        return fail(state, 'bantu_wrong_phase', 'Bantu tidak tersedia di fase ini.')
      }
      if (state.pauses.length > 0) {
        return fail(state, 'game_paused', 'Permainan sedang dijeda.')
      }
      const giver = findPlayerByJid(state, input.actorJid)
      if (!giver || giver.status !== 'active' || giver.downed || giver.fled) {
        return fail(state, 'giver_ineligible', 'Kamu tidak memenuhi syarat memberi Bantu saat ini.')
      }
      if (giver.bantuUsedAct === state.act) {
        return fail(state, 'bantu_spent', 'Jatah Bantu babak ini sudah terpakai.')
      }
      const receiver = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
      if (!receiver || receiver.characterId === giver.characterId || receiver.status !== 'active') {
        return fail(state, 'cannot_bantu_self_or_missing', 'Tidak bisa memberi Bantu kepada diri sendiri.')
      }

      // Case A: Bantu offered against active preview draft!
      if (state.draft && !state.draft.locked && state.draft.kind === 'check' && (!input.code || input.code.toUpperCase() === state.draft.code)) {
        const draft = state.draft
        if (state.helpOffers.some((h) => h.giverCharacterId === giver.characterId && h.draftId === draft.draftId)) {
          return { ok: true, state, events: [], messages: [], diceRolls: [] }
        }
        const offer: DndHelpOffer = {
          offerId: `help_${nextRev(state)}`,
          giverCharacterId: giver.characterId,
          receiverCharacterId: receiver.characterId,
          turnSeq: state.turnSeq,
          actionId: draft.actionId,
          targetId: draft.targetId,
          draftId: draft.draftId,
          description: input.description,
          value: 2,
        }
        const rev = nextRev(state)
        const newCode = makeCode('P', rev)
        const attr = draft.attribute ?? bestAttackAttribute(receiver).attr
        const baseAttrBonus = attributeBonus(receiver, attr)
        // CRITICAL (Uji E P21 -> P22): Copy OLD numbers WITHOUT changing their meaning, append new Bantu at END!
        const nextOptions: DndDecisionOption[] = [
          ...draft.options,
          {
            num: draft.options.length + 1,
            kind: 'roll_help',
            offerId: offer.offerId,
            label: `Terima Bantu ${giver.name} dan lempar · d20 + ${baseAttrBonus + 2}`,
          },
        ]
        const updatedDraft: DndActionDraft = {
          ...draft,
          code: newCode,
          revision: rev,
          options: nextOptions,
        }
        const nextState: DndCampaignState = {
          ...state,
          revision: rev,
          helpOffers: [...state.helpOffers, offer],
          draft: updatedDraft,
          clock: {
            ...state.clock,
            activeDecisionKey: `turn:${state.campaignId}:${state.turnSeq}:${newCode}`,
          },
          lastActivityAt: now,
        }
        // Notice: does NOT reset turn clock (no startsClockKind)!
        return {
          ok: true,
          state: nextState,
          events: [{ decisionKey: `bantu_draft:${state.campaignId}:${rev}`, type: 'bantu_offered', publicText: `${giver.name} menawarkan Bantu.` }],
          messages: state.groupJid
            ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `Tawaran Bantu dari ${giver.name} masuk! Kode konfirmasi diperbarui ke ${newCode} (nomor lama tetap sama, opsi Bantu ditambahkan di akhir).\n${renderDraftText(nextState, updatedDraft)}`, decisionCode: newCode, decisionKind: 'draft' }]
            : [],
          diceRolls: [],
        }
      }

      // Case B: Bantu offered against active main menu option (before receiver selects draft)
      if (!input.code || input.code.toUpperCase() !== state.activeMenuCode) {
        return fail(state, 'stale_bantu_code', 'Kode menu/pratinjau untuk Bantu tidak aktif atau sudah terkunci (tidak ada biaya).')
      }
      const targetOpt = input.optionNum !== undefined ? state.activeMenuOptions.find((o) => o.num === input.optionNum) : undefined
      if (!targetOpt || !targetOpt.actionId) {
        return fail(state, 'bantu_target_unclear', 'Sebutkan nomor aksi uji yang ingin dibantu, misalnya `!dnd bantu <kode> 1`.')
      }
      const opp = LONCENG_KABUT_TEMPLATE.opportunities.find((o) => o.id === targetOpt.actionId)
      if (!opp || (opp.kind !== 'check' && opp.kind !== 'combat')) {
        return fail(state, 'bantu_only_for_checks', 'Bantu hanya berlaku untuk uji d20 (bukan aksi pasti atau suara).')
      }
      if (state.helpOffers.some((h) => h.giverCharacterId === giver.characterId && h.actionId === targetOpt.actionId && h.turnSeq === state.turnSeq)) {
        return { ok: true, state, events: [], messages: [], diceRolls: [] }
      }
      const offer: DndHelpOffer = {
        offerId: `help_${nextRev(state)}`,
        giverCharacterId: giver.characterId,
        receiverCharacterId: receiver.characterId,
        turnSeq: state.turnSeq,
        actionId: targetOpt.actionId,
        targetId: targetOpt.targetId,
        description: input.description,
        value: 2,
      }
      const nextState: DndCampaignState = {
        ...state,
        revision: nextRev(state),
        helpOffers: [...state.helpOffers, offer],
        lastActivityAt: now,
      }
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `bantu_menu:${state.campaignId}:${nextState.revision}`, type: 'bantu_offered' }],
        messages: state.groupJid
          ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `${giver.name} siap memberi Bantu (+2) untuk *${targetOpt.label}*. Jatah baru terpakai jika dipilih saat konfirmasi lempar.`, decisionKind: 'other' }]
          : [],
        diceRolls: [],
      }
    }

    case 'pass_turn': {
      if (state.pauses.length > 0) return fail(state, 'game_paused', 'Permainan sedang dijeda.')
      const actor = findPlayerByJid(state, input.actorJid)
      if (!actor || actor.characterId !== state.activeTurnCharacterId) {
        return fail(state, 'not_your_turn', 'Bukan giliranmu.')
      }
      if (input.code.toUpperCase() !== state.activeMenuCode && input.code.toUpperCase() !== state.draft?.code) {
        return fail(state, 'stale_code', 'Kode keputusan tidak aktif atau sudah kedaluwarsa.')
      }
      if (state.phase === 'pos') {
        return advanceCombatAfterPlayerAction(state, actor.characterId, now, rng, [`${actor.name} memilih lewat.`], `pass:${state.campaignId}:${state.turnSeq}`, [], false)
      }
      const advanceFajar = state.phase === 'alun_alun' ? 1 : 0
      return advanceNonCombatTurn(
        state,
        actor.characterId,
        now,
        [`${actor.name} memilih lewat.${advanceFajar ? ` Fajar ${Math.min(state.sceneFacts.maxFajar, state.sceneFacts.fajar + 1)}/${state.sceneFacts.maxFajar}.` : ''}`],
        `pass:${state.campaignId}:${state.turnSeq}`,
        [],
        false,
        advanceFajar,
      )
    }

    case 'select_option': {
      if (state.pauses.length > 0) return fail(state, 'game_paused', 'Permainan sedang dijeda.')
      const upperCode = input.code.toUpperCase()

      // 1. Vote answer
      if (state.vote && state.vote.code === upperCode) {
        const voter = findPlayerByJid(state, input.actorJid)
        if (!voter || !state.vote.eligibleVoterIds.includes(voter.characterId)) {
          return fail(state, 'not_eligible_voter', 'Kamu tidak termasuk daftar pemilih suara ini.')
        }
        if (voter.characterId in state.vote.votes) {
          return fail(state, 'vote_already_cast', 'Suara pertamamu sudah terkunci.')
        }
        const ch = input.choice.trim().toLowerCase()
        let voteVal: 'yes' | 'no' | 'act_first' | undefined
        if (ch === '1' || ch === 'setuju' || ch === 'ya') voteVal = 'yes'
        else if (ch === '2' || ch === 'tolak' || ch === 'tidak') voteVal = 'no'
        else if ((ch === '3' || ch === 'bertindak dulu') && state.vote.actFirstEligibleIds.includes(voter.characterId)) voteVal = 'act_first'
        if (!voteVal) return fail(state, 'invalid_vote', 'Balas `setuju` (1), `tolak` (2), atau `bertindak dulu` (3) jika berhak.')

        if (voteVal === 'act_first') {
          const frozenMs = state.vote.frozenTurnRemainingMs
          const proposer = findPlayerById(state, state.vote.proposerCharacterId)
          const baseState: DndCampaignState = {
            ...state,
            vote: undefined,
            actFirstBlockedCharacterIds: state.actFirstBlockedCharacterIds.includes(voter.characterId)
              ? state.actFirstBlockedCharacterIds
              : [...state.actFirstBlockedCharacterIds, voter.characterId],
            lastActivityAt: now,
          }
          const prefix: DndOutboxCommand[] = state.groupJid
            ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `${voter.name} meminta bertindak dulu! Usulan dibatalkan; sisa giliran ${proposer?.name ?? 'pengusul'} dipulihkan dan keberangkatan ditahan sampai ${voter.name} mendapat kesempatan.`, decisionKind: 'other' }]
            : []
          const opened = openFreshTurnMenu(baseState, now, { turnRemainingMs: frozenMs, prefixMessages: prefix })
          return {
            ok: true,
            state: opened.state,
            events: [{ decisionKey: `vote_act_first:${state.campaignId}:${state.vote.code}:${voter.characterId}`, type: 'vote_act_first' }],
            messages: opened.messages,
            diceRolls: [],
          }
        }

        const nextVotes = { ...state.vote.votes, [voter.characterId]: voteVal }
        const updatedVote: DndVoteState = { ...state.vote, votes: nextVotes }
        const totalVoters = updatedVote.eligibleVoterIds.length
        const required = updatedVote.kind === 'cell_bad_end' ? totalVoters : Math.floor(totalVoters / 2) + 1
        const yesCount = Object.values(nextVotes).filter((v) => v === 'yes').length
        const noCount = Object.values(nextVotes).filter((v) => v === 'no').length
        const remaining = totalVoters - Object.keys(nextVotes).length
        const actFirstWaiting = updatedVote.actFirstEligibleIds.some((id) => !(id in nextVotes))

        const midState: DndCampaignState = { ...state, vote: updatedVote, lastActivityAt: now }
        // Early fail when remaining votes can't reach required (or any 'no' in unanimous vote)
        if (yesCount + remaining < required || (updatedVote.kind === 'cell_bad_end' && noCount > 0)) {
          return resolveVoteOutcome(midState, false, now, `vote_fail:${state.campaignId}:${updatedVote.code}`)
        }
        // Early win ONLY if majority reached AND no act-first voter still pending!
        if (yesCount >= required && !actFirstWaiting) {
          return resolveVoteOutcome(midState, true, now, `vote_pass:${state.campaignId}:${updatedVote.code}`)
        }
        return {
          ok: true,
          state: midState,
          events: [{ decisionKey: `vote_cast:${state.campaignId}:${updatedVote.code}:${voter.characterId}`, type: 'vote_cast' }],
          messages: state.groupJid
            ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `${voter.name} memberi suara (${yesCount}/${required}${actFirstWaiting ? ', menunggu hak bertindak dulu' : ''}).`, decisionKind: 'other' }]
            : [],
          diceRolls: [],
        }
      }

      // 2. Draft confirmation answer (including stale code redirect!)
      if (state.draft) {
        if (upperCode === state.draft.code) {
          const actor = findPlayerByJid(state, input.actorJid)
          if (!actor || actor.characterId !== state.draft.actorCharacterId) {
            return fail(state, 'not_your_draft', 'Hanya pemain aktif yang bisa mengonfirmasi aksi ini.')
          }
          const ch = input.choice.trim().toLowerCase()
          const chosen = state.draft.options.find(
            (o) => String(o.num) === ch || (ch === 'batal' && o.kind === 'cancel') || (ch === 'ganti' && o.kind === 'change'),
          )
          if (!chosen) return fail(state, 'invalid_choice', 'Pilihan konfirmasi tidak valid.')

          if (chosen.kind === 'cancel' || chosen.kind === 'change') {
            const remaining = state.clock.deadlineAt !== null ? Math.max(0, state.clock.deadlineAt - now) : (state.clock.remainingMs ?? DND_TURN_TIMEOUT_MS)
            const s: DndCampaignState = { ...state, draft: undefined, helpOffers: [], lastActivityAt: now }
            const opened = openFreshTurnMenu(s, now, { turnRemainingMs: remaining })
            return {
              ok: true,
              state: opened.state,
              events: [{ decisionKey: `draft_cancel:${state.campaignId}:${state.draft.code}`, type: 'draft_cancelled' }],
              messages: opened.messages,
              diceRolls: [],
            }
          }

          if (state.draft.actionId === '__ability_menu__' && chosen.kind === 'ability_option') {
            return handleAbilityActivation(state, actor, chosen, now, `ability:${state.campaignId}:${state.draft.code}`)
          }

          if (chosen.kind === 'confirm' && state.draft.actionId === 'jaminan_pribadi') {
            const f = state.sceneFacts
            const targetKind = chosen.targetId === 'saksi' ? 'saksi' : 'bukti'
            const s: DndCampaignState = {
              ...state,
              draft: undefined,
              sceneFacts: {
                ...f,
                ...(targetKind === 'bukti' ? { evidenceSource: 'jaminan' as const } : { witnessReady: true }),
                pledgedStayCharacterIds: [...f.pledgedStayCharacterIds, actor.characterId],
                completedPrepActions: [...f.completedPrepActions, 'jaminan_pribadi'],
              },
            }
            return advanceNonCombatTurn(
              s,
              actor.characterId,
              now,
              [`${actor.name} memberikan jaminan pribadi (tinggal sebulan menjaga pengarsip) untuk memperoleh ${targetKind === 'bukti' ? 'Bukti' : 'Saksi'}. Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
              `jaminan:${state.campaignId}:${state.draft.code}`,
              [],
              false,
              1,
            )
          }

          if (chosen.kind === 'confirm' && state.draft.actionId === 'titip_urusan') {
            const f = state.sceneFacts
            const msgText = chosen.description ?? f.pendingPersonalMessageDraft?.text ?? ''
            const s: DndCampaignState = {
              ...state,
              draft: undefined,
              sceneFacts: {
                ...f,
                personalMessage: {
                  characterId: actor.characterId,
                  characterName: actor.name,
                  recipientNpcId: chosen.targetId ?? 'mira',
                  text: msgText,
                },
                pendingPersonalMessageDraft: undefined,
                completedPrepActions: [...f.completedPrepActions, 'titip_urusan'],
              },
            }
            return advanceNonCombatTurn(
              s,
              actor.characterId,
              now,
              [`${actor.name} menitipkan pesan pribadi kepada Tabib Mira: "${msgText}" (tanpa kepastian hasil pencarian). Fajar ${Math.min(f.maxFajar, f.fajar + 1)}/${f.maxFajar}.`],
              `titip:${state.campaignId}:${state.draft.code}`,
              [],
              false,
              1,
            )
          }

          if (chosen.kind === 'roll_ability' || chosen.kind === 'roll_help' || chosen.kind === 'roll_plain') {
            return executeLockedCheck(state, state.draft, chosen, now, rng, `roll:${state.campaignId}:${state.draft.code}`)
          }
          return fail(state, 'invalid_draft_action', 'Opsi konfirmasi tidak dikenali.')
        }
        // Stale draft code redirect (e.g. P21 -> P22 after Bantu arrived!)
        if (upperCode.startsWith('P') && upperCode !== state.draft.code) {
          return fail(
            state,
            'stale_code_redirect',
            `Kode ${upperCode} sudah diganti karena ada pembaruan. Gunakan kode aktif *${state.draft.code}*.`,
            state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
          )
        }
      }

      // 3. Meeting / Epilogue statement via select_option
      if ((state.phase === 'rapat' || state.phase === 'epilog') && state.activeMenuCode === upperCode) {
        return applyDndAction(
          state,
          { type: 'statement_reply', actorJid: input.actorJid, chatJid: input.chatJid, code: upperCode, text: input.freeText ?? input.choice },
          now,
          rng,
        )
      }

      // 4. Main turn menu
      if (state.activeMenuCode !== upperCode) {
        return fail(state, 'stale_menu_code', 'Kode menu sudah tidak aktif atau kedaluwarsa.')
      }
      const actor = findPlayerByJid(state, input.actorJid)
      if (!actor || actor.characterId !== state.activeTurnCharacterId) {
        return fail(state, 'not_your_turn', 'Bukan giliranmu.')
      }
      const ch = input.choice.trim().toLowerCase()
      if (ch === 'lewat') {
        return handleActionSelection(state, actor, { num: 0, kind: 'pass', actionId: 'lewat', label: 'Lewat' }, now, rng, input.freeText, `act:${state.campaignId}:${upperCode}`)
      }
      const actionMatches = state.activeMenuOptions.filter((o) => o.actionId === ch)
      if (actionMatches.length > 1) {
        const list = actionMatches.map((o, i) => `${i + 1}. ${o.label}`).join('\n')
        return fail(
          state,
          'disambiguation_required',
          `Pilihan masih ambigu. Sebutkan nomor yang tepat:\n${list}`,
          state.groupJid ? { destinationKind: 'group', targetJid: state.groupJid } : undefined,
        )
      }
      const chosen = state.activeMenuOptions.find((o) => String(o.num) === ch) ?? actionMatches[0]
      if (!chosen) return fail(state, 'invalid_menu_choice', 'Nomor pilihan tidak ada di menu ini.')
      return handleActionSelection(state, actor, chosen, now, rng, input.freeText, `act:${state.campaignId}:${upperCode}:${chosen.num}`)
    }

    case 'statement_reply': {
      if (state.pauses.length > 0) return fail(state, 'game_paused', 'Permainan sedang dijeda.')
      if (state.phase !== 'rapat' && state.phase !== 'epilog') return fail(state, 'wrong_phase', 'Tidak sedang dalam rapat atau epilog.')
      if (input.code.toUpperCase() !== state.activeMenuCode) return fail(state, 'stale_code', 'Kode rapat/epilog sudah kedaluwarsa.')
      const actor = findPlayerByJid(state, input.actorJid)
      if (!actor || actor.status !== 'active') return fail(state, 'not_eligible', 'Hanya pemain hadir yang dapat menjawab.')
      const isPass = input.text.trim().toLowerCase() === 'lewat'
      const clean = isPass ? '' : input.text.trim().slice(0, 240)
      const eligible = activePlayers(state)

      if (state.phase === 'rapat') {
        if (state.sceneFacts.meetingRespondedIds.includes(actor.characterId)) {
          return fail(state, 'already_responded', 'Kamu sudah menyampaikan pernyataan di rapat.')
        }
        const responded = [...state.sceneFacts.meetingRespondedIds, actor.characterId]
        const statements = clean
          ? { ...state.sceneFacts.meetingStatements, [actor.characterId]: clean }
          : state.sceneFacts.meetingStatements
        const nextState: DndCampaignState = {
          ...state,
          revision: nextRev(state),
          sceneFacts: { ...state.sceneFacts, meetingRespondedIds: responded, meetingStatements: statements },
          lastActivityAt: now,
        }
        if (eligible.every((p) => responded.includes(p.characterId))) {
          return resolveMeetingToEpilogue(nextState, now, `meeting_closed:${state.campaignId}`)
        }
        return { ok: true, state: nextState, events: [], messages: [], diceRolls: [] }
      }

      // Epilogue
      if (state.sceneFacts.epilogueRespondedIds.includes(actor.characterId)) {
        return fail(state, 'already_responded', 'Kamu sudah menulis epilog.')
      }
      const responded = [...state.sceneFacts.epilogueRespondedIds, actor.characterId]
      const statements = clean
        ? { ...state.sceneFacts.epilogueStatements, [actor.characterId]: clean }
        : state.sceneFacts.epilogueStatements
      const nextState: DndCampaignState = {
        ...state,
        revision: nextRev(state),
        sceneFacts: { ...state.sceneFacts, epilogueRespondedIds: responded, epilogueStatements: statements },
        lastActivityAt: now,
      }
      if (eligible.every((p) => responded.includes(p.characterId))) {
        const endingKind =
          evidenceReady(nextState) && nextState.sceneFacts.witnessReady
            ? 'upeti_dicabut'
            : evidenceReady(nextState) || nextState.sceneFacts.witnessReady
              ? 'beku_sebulan'
              : 'upeti_bertahan'
        return archiveCampaign(nextState, now, endingKind, `epilogue_closed:${state.campaignId}`, 'Semua epilog selesai dicatat.')
      }
      return { ok: true, state: nextState, events: [], messages: [], diceRolls: [] }
    }

    case 'pause_request': {
      const isOwner = input.requesterRole === 'owner' && input.actorJid === state.ownerJid
      const player = findPlayerByJid(state, input.actorJid)
      if (!isOwner && (!player || player.status !== 'active')) {
        return fail(state, 'cannot_pause', 'Hanya pemain aktif atau pemilik yang dapat menjeda meja.')
      }
      // At most 1 active comfort pause per requester per campaign!
      if (state.pauses.some((p) => p.kind === 'comfort' && p.requesterJid === input.actorJid)) {
        return {
          ok: true,
          state,
          events: [],
          messages: state.groupJid
            ? [{ destinationKind: 'group', targetJid: state.groupJid, text: 'Jeda kenyamananmu sudah aktif.', decisionKind: 'other' }]
            : [],
          diceRolls: [],
        }
      }
      const rev = nextRev(state)
      const pauseRec: DndPauseRecord = {
        pauseId: `pause_c_${rev}`,
        kind: 'comfort',
        requesterJid: input.actorJid,
        requesterRole: isOwner ? 'owner' : 'player',
        reasonPublic: 'Jeda kenyamanan diminta.',
        createdAt: now,
      }
      const frozenClock = freezeClock(state, now)
      const nextState: DndCampaignState = {
        ...state,
        revision: rev,
        pauses: [...state.pauses, pauseRec],
        clock: frozenClock,
        lastActivityAt: now,
      }
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `pause:${state.campaignId}:${rev}`, type: 'paused_comfort' }],
        messages: state.groupJid
          ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `Meja dijeda. Semua jam dibekukan. Peminta jeda dapat membalas pesan ini dengan \`!dnd siap\` atau memakai \`!dnd siap ${state.displayCode}\` di PC.`, decisionKind: 'other', pauseId: pauseRec.pauseId }]
          : [],
        diceRolls: [],
      }
    }

    case 'leave_play_request': {
      const player = findPlayerByJid(state, input.actorJid)
      if (!player || player.status === 'left_permanently' || player.status === 'reserved') {
        return fail(state, 'not_active_player', 'Kamu tidak sedang bermain dalam campaign ini.')
      }
      const rev = nextRev(state)
      const code = makeCode('K', rev)
      const nextState: DndCampaignState = {
        ...state,
        revision: rev,
        pendingLeaveConfirm: {
          ...(state.pendingLeaveConfirm ?? {}),
          [player.characterId]: { code, createdAt: now },
        },
        lastActivityAt: now,
      }
      return {
        ok: true,
        state: nextState,
        events: [],
        messages: [
          {
            destinationKind: 'player_pc',
            targetJid: player.accountJid,
            text: `Konfirmasi keluar permanen dari *${state.setup.title}* (${state.displayCode})?\nKarakter dan riwayat akan disimpan, tetapi hak bermainmu dicabut.\n1. Ya, keluar permanen\n2. Batal\nBalas atau ketik \`!dnd jawab ${code} 1|2\`.`,
            decisionCode: code,
            decisionKind: 'leave_confirm',
          },
        ],
        diceRolls: [],
      }
    }

    case 'leave_play_confirm': {
      const player = findPlayerByJid(state, input.actorJid)
      if (!player) return fail(state, 'not_found', 'Peserta tidak ditemukan.')
      const pending = state.pendingLeaveConfirm?.[player.characterId]
      if (!pending || pending.code !== input.code.toUpperCase()) {
        return fail(state, 'invalid_leave_code', 'Kode konfirmasi keluar tidak valid atau kedaluwarsa.')
      }
      const remainingPending = { ...(state.pendingLeaveConfirm ?? {}) }
      delete remainingPending[player.characterId]

      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), pendingLeaveConfirm: remainingPending },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: player.accountJid, text: 'Keluar permanen dibatalkan. Keanggotaanmu tidak berubah.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }

      const rev = nextRev(state)
      const updatedPlayers = updatePlayer(state, player.characterId, (p) => ({ ...p, status: 'left_permanently' }))
      // Cancel active draft if leaving player held turn
      const clearDraft = state.draft?.actorCharacterId === player.characterId ? undefined : state.draft
      // Cancel open vote if voter list changed (WITHOUT penalty/hold!)
      const voteCancelled = Boolean(state.vote && state.vote.eligibleVoterIds.includes(player.characterId))
      const frozenMsFromVote = voteCancelled && state.vote ? state.vote.frozenTurnRemainingMs : undefined
      const nextVote = voteCancelled ? undefined : state.vote
      const nextActFirst = state.actFirstBlockedCharacterIds.filter((id) => id !== player.characterId)

      let nextPauses = [...state.pauses]
      const msgs: DndOutboxCommand[] = [
        {
          destinationKind: 'player_pc',
          targetJid: player.accountJid,
          text: `Kamu telah keluar permanen dari ${state.displayCode}. Karakter dan riwayat tetap tersimpan.`,
          decisionKind: 'other',
        },
      ]

      // CRITICAL (F01–F04): If leaving player holds a comfort pause, KEEP IT and issue a release card in PC!
      const heldPauseIdx = nextPauses.findIndex((p) => p.kind === 'comfort' && p.requesterJid === player.accountJid)
      if (heldPauseIdx >= 0) {
        const held = nextPauses[heldPauseIdx]!
        const jCode = makeCode('J', rev)
        const cardRev = (held.releaseCardRevision ?? 0) + 1
        nextPauses[heldPauseIdx] = {
          ...held,
          releaseCardCode: jCode,
          releaseCardRevision: cardRev,
          releaseCardFailed: false,
        }
        msgs.push({
          destinationKind: 'player_pc',
          targetJid: player.accountJid,
          text: `Jeda kenyamananmu pada ${state.displayCode} tetap aktif.\n1. Pertahankan jedaku\n2. Izinkan lanjut tanpa aku\nBalas kartu ini atau ketik \`!dnd jawab ${jCode} 1|2\`.`,
          decisionCode: jCode,
          decisionKind: 'pause_release',
          pauseId: held.pauseId,
        })
      }

      if (state.groupJid) {
        msgs.push({
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: `${player.name} telah keluar permanen dari permainan.${heldPauseIdx >= 0 ? ' Status jeda tetap dipertahankan.' : ''}`,
          decisionKind: 'other',
        })
      }

      let nextState: DndCampaignState = {
        ...state,
        revision: rev,
        players: updatedPlayers,
        draft: clearDraft,
        vote: nextVote,
        actFirstBlockedCharacterIds: nextActFirst,
        pendingLeaveConfirm: remainingPending,
        pauses: nextPauses,
        helpOffers: state.helpOffers.filter((h) => h.giverCharacterId !== player.characterId && h.receiverCharacterId !== player.characterId),
        clock: frozenMsFromVote !== undefined ? { ...state.clock, remainingMs: frozenMsFromVote, deadlineAt: null } : state.clock,
        lastActivityAt: now,
      }
      nextState = { ...nextState, proposalHolds: reconcileProposalHolds(nextState) }

      // If no active players remain and not already paused -> auto pause! (F04: no auto win/loss/flee)
      const remainingActive = activePlayers(nextState)
      if (remainingActive.length === 0 && !nextState.pauses.some((p) => p.kind === 'auto_no_players')) {
        nextState = {
          ...nextState,
          pauses: [
            ...nextState.pauses,
            {
              pauseId: `pause_np_${rev}`,
              kind: 'auto_no_players',
              requesterRole: 'system',
              reasonPublic: 'Tidak ada pemain aktif tersisa.',
              createdAt: now,
            },
          ],
          clock: freezeClock(nextState, now),
        }
        if (state.groupJid) {
          msgs.push({ destinationKind: 'group', targetJid: state.groupJid, text: 'Tidak ada pemain aktif tersisa. Permainan dijeda otomatis.', decisionKind: 'other' })
        }
      } else if (nextState.pauses.length === 0 && (voteCancelled || state.activeTurnCharacterId === player.characterId)) {
        const resumed = resumeMessagesAfterPauseClear(nextState, now)
        nextState = resumed.state
        msgs.push(...resumed.messages)
      }

      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `leave_perm:${state.campaignId}:${player.characterId}:${rev}`, type: 'player_left_permanently' }],
        messages: msgs,
        diceRolls: [],
      }
    }

    case 'pause_release_request': {
      // Strictly check requester owns an active comfort pause in THIS campaign!
      const pauseIdx = state.pauses.findIndex((p) => p.kind === 'comfort' && p.requesterJid === input.actorJid)
      if (pauseIdx < 0) {
        return fail(state, 'neutral_ignored', 'Permintaan tidak berlaku.')
      }
      const pause = state.pauses[pauseIdx]!
      const player = findPlayerByJid(state, input.actorJid)
      const isLeft = player?.status === 'left_permanently'

      // In group, only allowed if still active AND quoting own pause notice
      if (!input.inPc) {
        if (isLeft || !input.quotedPauseId || input.quotedPauseId !== pause.pauseId) {
          return fail(state, 'use_pc_card', `Untuk mengelola jeda kenyamananmu, kirim \`!dnd siap ${state.displayCode}\` di chat pribadi (PC).`)
        }
        // Direct quoted `!dnd siap` in group by active player releases their own comfort pause!
        const remainingPauses = state.pauses.filter((p) => p.pauseId !== pause.pauseId)
        let nextState: DndCampaignState = { ...state, revision: nextRev(state), pauses: remainingPauses, lastActivityAt: now }
        const msgs: DndOutboxCommand[] = state.groupJid
          ? [{ destinationKind: 'group', targetJid: state.groupJid, text: remainingPauses.length === 0 ? 'Jeda kenyamanan dicabut. Permainan dilanjutkan.' : 'Jeda kenyamananmu dicabut. Masih ada alasan jeda lain yang aktif.', decisionKind: 'other' }]
          : []
        if (remainingPauses.length === 0) {
          const resumed = resumeMessagesAfterPauseClear(nextState, now)
          nextState = resumed.state
          msgs.push(...resumed.messages)
        }
        return { ok: true, state: nextState, events: [{ decisionKey: `pause_rel_grp:${state.campaignId}:${pause.pauseId}`, type: 'pause_released' }], messages: msgs, diceRolls: [] }
      }

      // In PC: ALWAYS issue a fresh release card (closes any previous card!) — NEVER lifts pause directly!
      const rev = nextRev(state)
      const jCode = makeCode('J', rev)
      const cardRev = (pause.releaseCardRevision ?? 0) + 1
      const updatedPauses = [...state.pauses]
      updatedPauses[pauseIdx] = {
        ...pause,
        releaseCardCode: jCode,
        releaseCardRevision: cardRev,
        releaseCardFailed: false,
      }
      const option2Label = isLeft ? 'Izinkan lanjut tanpa aku' : 'Cabut jedaku'
      const cardText = [
        `Kartu jeda kenyamanan (${state.displayCode}):`,
        '1. Pertahankan jedaku',
        `2. ${option2Label}`,
        `Balas kartu ini atau ketik \`!dnd jawab ${jCode} 1|2\`.`,
      ].join('\n')
      return {
        ok: true,
        state: { ...state, revision: rev, pauses: updatedPauses, lastActivityAt: now },
        events: [],
        messages: [
          {
            destinationKind: 'player_pc',
            targetJid: input.actorJid,
            text: cardText,
            decisionCode: jCode,
            decisionKind: 'pause_release',
            pauseId: pause.pauseId,
          },
        ],
        diceRolls: [],
      }
    }

    case 'pause_release_answer': {
      const pauseIdx = state.pauses.findIndex(
        (p) =>
          p.kind === 'comfort' &&
          p.requesterJid === input.actorJid &&
          p.releaseCardCode &&
          p.releaseCardCode === input.code.toUpperCase(),
      )
      if (pauseIdx < 0) {
        return fail(state, 'neutral_ignored', 'Permintaan tidak berlaku.')
      }
      const pause = state.pauses[pauseIdx]!
      const rev = nextRev(state)
      if (input.choice === '1') {
        const updatedPauses = [...state.pauses]
        updatedPauses[pauseIdx] = { ...pause, releaseCardCode: undefined }
        return {
          ok: true,
          state: { ...state, revision: rev, pauses: updatedPauses },
          events: [],
          messages: [{ destinationKind: 'player_pc', targetJid: input.actorJid, text: 'Jeda kenyamananmu tetap dipertahankan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      // Choice 2: release pause atomically and close card!
      const remainingPauses = state.pauses.filter((p) => p.pauseId !== pause.pauseId)
      let nextState: DndCampaignState = { ...state, revision: rev, pauses: remainingPauses, lastActivityAt: now }
      const msgs: DndOutboxCommand[] = [
        {
          destinationKind: 'player_pc',
          targetJid: input.actorJid,
          text: 'Persetujuan diterima. Jeda kenyamananmu dicabut.',
          decisionKind: 'other',
        },
      ]
      if (state.groupJid) {
        msgs.push({
          destinationKind: 'group',
          targetJid: state.groupJid,
          text: remainingPauses.length === 0 ? 'Jeda kenyamanan dicabut. Permainan dilanjutkan.' : 'Satu jeda kenyamanan dicabut. Masih ada penahanan lain yang aktif.',
          decisionKind: 'other',
        })
      }
      if (remainingPauses.length === 0) {
        const resumed = resumeMessagesAfterPauseClear(nextState, now)
        nextState = resumed.state
        msgs.push(...resumed.messages)
      }
      return {
        ok: true,
        state: nextState,
        events: [{ decisionKey: `pause_rel:${state.campaignId}:${pause.pauseId}`, type: 'pause_released' }],
        messages: msgs,
        diceRolls: [],
      }
    }

    case 'member_left_group_verified': {
      if (state.groupJid !== input.groupJid) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      if (state.phase === 'queue') {
        return applyDndAction(state, { type: 'leave_queue', actorJid: input.actorJid }, now, rng)
      }
      const player = findPlayerByJid(state, input.actorJid)
      if (!player || player.status !== 'active') return { ok: true, state, events: [], messages: [], diceRolls: [] }
      const rev = nextRev(state)
      const players = updatePlayer(state, player.characterId, (p) => ({ ...p, status: 'absent' }))
      const voteCancelled = Boolean(state.vote && state.vote.eligibleVoterIds.includes(player.characterId))
      const frozenMsFromVote = voteCancelled && state.vote ? state.vote.frozenTurnRemainingMs : undefined
      const clearDraft = state.draft?.actorCharacterId === player.characterId ? undefined : state.draft
      let nextState: DndCampaignState = {
        ...state,
        revision: rev,
        players,
        draft: clearDraft,
        vote: voteCancelled ? undefined : state.vote,
        actFirstBlockedCharacterIds: state.actFirstBlockedCharacterIds.filter((id) => id !== player.characterId),
        helpOffers: state.helpOffers.filter((h) => h.giverCharacterId !== player.characterId),
        clock: frozenMsFromVote !== undefined ? { ...state.clock, remainingMs: frozenMsFromVote, deadlineAt: null } : state.clock,
        lastActivityAt: now,
      }
      nextState = { ...nextState, proposalHolds: reconcileProposalHolds(nextState) }
      const msgs: DndOutboxCommand[] = state.groupJid
        ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `${player.name} meninggalkan grup dan ditandai absen (karakter tersimpan).${voteCancelled ? ' Suara kelompok dibatalkan karena daftar pemilih berubah.' : ''}`, decisionKind: 'other' }]
        : []
      if (activePlayers(nextState).length === 0) {
        nextState = {
          ...nextState,
          pauses: [
            ...nextState.pauses,
            {
              pauseId: `pause_np_${rev}`,
              kind: 'auto_no_players',
              requesterRole: 'system',
              reasonPublic: 'Tidak ada pemain aktif tersisa.',
              createdAt: now,
            },
          ],
          clock: freezeClock(nextState, now),
        }
      } else if (nextState.pauses.length === 0 && (voteCancelled || state.activeTurnCharacterId === player.characterId)) {
        const resumed = resumeMessagesAfterPauseClear(nextState, now)
        nextState = resumed.state
        msgs.push(...resumed.messages)
      }
      return { ok: true, state: nextState, events: [{ decisionKey: `member_absent:${state.campaignId}:${player.characterId}:${rev}`, type: 'player_absent' }], messages: msgs, diceRolls: [] }
    }

    case 'return_play': {
      const player = findPlayerByJid(state, input.actorJid)
      if (!player || player.status === 'left_permanently') {
        return fail(state, 'cannot_return', 'Pemain yang sudah keluar permanen tidak dapat kembali bermain.')
      }
      if (!input.isGroupMember) {
        return fail(state, 'not_group_member', 'Keanggotaan grup terverifikasi diperlukan untuk kembali bermain.')
      }
      let nextState = state
      let msgs: DndOutboxCommand[] = []
      if (player.status === 'absent') {
        nextState = {
          ...nextState,
          revision: nextRev(nextState),
          players: updatePlayer(nextState, player.characterId, (p) => ({ ...p, status: 'active' })),
          lastActivityAt: now,
        }
        if (nextState.groupJid) {
          msgs.push({ destinationKind: 'group', targetJid: nextState.groupJid, text: `${player.name} kembali hadir dan akan ikut pada awal giliran/ronde berikutnya.`, decisionKind: 'other' })
        }
      }
      // Lift auto pauses (auto_empty_round / auto_no_players) — NOT comfort or owner manual pauses!
      const hadAutoEmpty = nextState.pauses.some((p) => p.kind === 'auto_empty_round')
      const remainingPauses = nextState.pauses.filter((p) => p.kind !== 'auto_empty_round' && p.kind !== 'auto_no_players')
      if (remainingPauses.length !== nextState.pauses.length) {
        nextState = {
          ...nextState,
          revision: nextRev(nextState),
          pauses: remainingPauses,
          // On empty round repeat: keep round number, spent resources, shields, HP; reset roundActed!
          ...(hadAutoEmpty && nextState.combat
            ? {
                combat: { ...nextState.combat, actedInRound: [], enemyPhasePending: false },
                roundTimedOutOnly: true,
                activeTurnCharacterId: nextState.combat.starterCharacterId,
              }
            : hadAutoEmpty
              ? { roundActedCharacterIds: [], roundTimedOutOnly: true }
              : {}),
        }
        if (remainingPauses.length === 0) {
          const resumed = resumeMessagesAfterPauseClear(nextState, now)
          nextState = resumed.state
          msgs.push(...resumed.messages)
        }
      }
      return { ok: true, state: nextState, events: [{ decisionKey: `return:${state.campaignId}:${player.characterId}:${nextState.revision}`, type: 'player_returned' }], messages: msgs, diceRolls: [] }
    }

    case 'clock_reminder': {
      if (state.pauses.length > 0) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      if (state.clock.activeDecisionKey !== input.decisionKey || state.clock.activeKind !== 'turn' || state.clock.turnReminderSent) {
        return { ok: true, state, events: [], messages: [], diceRolls: [] }
      }
      const actor = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
      return {
        ok: true,
        state: { ...state, clock: { ...state.clock, turnReminderSent: true } },
        events: [],
        messages: state.groupJid
          ? [{ destinationKind: 'group', targetJid: state.groupJid, text: `Pengingat 60 detik: masih menunggu giliran ${actor?.name ?? 'pemain aktif'} (kode ${state.draft?.code ?? state.activeMenuCode ?? ''}).`, decisionKind: 'other' }]
          : [],
        diceRolls: [],
      }
    }

    case 'clock_timeout': {
      if (state.pauses.length > 0) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      if (state.clock.activeDecisionKey !== input.decisionKey) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      if (input.expectedRevision !== undefined && state.revision !== input.expectedRevision) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      if (state.clock.deadlineAt === null || now < state.clock.deadlineAt) {
        return { ok: true, state, events: [], messages: [], diceRolls: [] }
      }

      if (state.clock.activeKind === 'vote' && state.vote) {
        const v = state.vote
        const required = v.kind === 'cell_bad_end' ? v.eligibleVoterIds.length : Math.floor(v.eligibleVoterIds.length / 2) + 1
        const yesCount = Object.values(v.votes).filter((val) => val === 'yes').length
        const approved = yesCount >= required && (v.kind !== 'cell_bad_end' || yesCount === v.eligibleVoterIds.length)
        return resolveVoteOutcome(state, approved, now, `vote_timeout:${state.campaignId}:${v.code}`)
      }

      if (state.clock.activeKind === 'meeting' && state.phase === 'rapat') {
        return resolveMeetingToEpilogue(state, now, `meeting_timeout:${state.campaignId}`)
      }

      if (state.clock.activeKind === 'epilogue' && state.phase === 'epilog') {
        const endingKind =
          evidenceReady(state) && state.sceneFacts.witnessReady
            ? 'upeti_dicabut'
            : evidenceReady(state) || state.sceneFacts.witnessReady
              ? 'beku_sebulan'
              : 'upeti_bertahan'
        return archiveCampaign(state, now, endingKind, `epilogue_timeout:${state.campaignId}`, 'Waktu epilog berakhir.')
      }

      // Turn timeout: discard draft, NO roll, NO Bertahan, NO bonus, NO Fajar advance!
      const actor = state.activeTurnCharacterId ? findPlayerById(state, state.activeTurnCharacterId) : undefined
      if (!actor) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      const cleared: DndCampaignState = { ...state, draft: undefined, helpOffers: [] }
      if (cleared.phase === 'pos') {
        return advanceCombatAfterPlayerAction(cleared, actor.characterId, now, rng, [`Waktu habis untuk ${actor.name}. Draf digugurkan tanpa lemparan atau perlindungan.`], `timeout:${state.campaignId}:${state.turnSeq}`, [], true)
      }
      return advanceNonCombatTurn(cleared, actor.characterId, now, [`Waktu habis untuk ${actor.name}. Giliran berpindah tanpa memajukan Fajar.`], `timeout:${state.campaignId}:${state.turnSeq}`, [], true, 0)
    }

    case 'skip_narrative': {
      const player = findPlayerByJid(state, input.actorJid)
      if (input.actorJid !== state.ownerJid && (!player || player.status !== 'active')) {
        return fail(state, 'forbidden', 'Hanya peserta aktif atau pemilik yang dapat meminta ringkasan singkat.')
      }
      if (!['jembatan', 'pos', 'sel', 'alun_alun'].includes(state.phase)) return { ok: true, state, events: [], messages: [], diceRolls: [] }
      const shortText = renderMainMenuText(state, true)
      return {
        ok: true,
        state,
        events: [],
        messages: state.groupJid ? [{ destinationKind: 'group', targetJid: state.groupJid, text: shortText, decisionKind: 'other' }] : [],
        diceRolls: [],
      }
    }

    case 'dm_command': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'neutral_ignored', 'Perintah tidak tersedia.')
      const sub = input.subcommand.toLowerCase()
      const rev = nextRev(state)

      if (sub === 'batal') {
        return applyDndAction(state, { type: 'cancel_queue_request', ownerJid: input.ownerJid }, now, rng)
      }
      if (sub === 'selesai') {
        return applyDndAction(state, { type: 'early_end_request', ownerJid: input.ownerJid }, now, rng)
      }
      if (sub === 'jeda') {
        if (state.pauses.some((p) => p.kind === 'owner_manual')) {
          return { ok: true, state, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Jeda manual pemilik sudah aktif.', decisionKind: 'other' }], diceRolls: [] }
        }
        const pauseRec: DndPauseRecord = {
          pauseId: `pause_dm_${rev}`,
          kind: 'owner_manual',
          requesterJid: input.ownerJid,
          requesterRole: 'owner',
          reasonPublic: 'Permainan dijeda sementara oleh DM.',
          createdAt: now,
        }
        return {
          ok: true,
          state: { ...state, revision: rev, pauses: [...state.pauses, pauseRec], clock: freezeClock(state, now), lastActivityAt: now },
          events: [{ decisionKey: `dm_jeda:${state.campaignId}:${rev}`, type: 'dm_paused' }],
          messages: [
            { destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Campaign ${state.displayCode} dijeda manual.`, decisionKind: 'other' },
            ...(state.groupJid ? [{ destinationKind: 'group' as const, targetJid: state.groupJid, text: 'Permainan dijeda sementara oleh DM.', decisionKind: 'other' as const }] : []),
          ],
          diceRolls: [],
        }
      }
      if (sub === 'lanjut') {
        // Only lifts owner_manual and transition_hold — NEVER comfort pauses (even owner's own)!
        const remaining = state.pauses.filter((p) => p.kind !== 'owner_manual' && p.kind !== 'transition_hold')
        let nextState: DndCampaignState = { ...state, revision: rev, pauses: remaining, lastActivityAt: now }
        const msgs: DndOutboxCommand[] = [
          {
            destinationKind: 'owner_pc',
            targetJid: input.ownerJid,
            text: remaining.length === 0 ? 'Jeda manual dicabut. Permainan dilanjutkan.' : 'Jeda manual dicabut, tetapi jeda lain (mis. jeda kenyamanan) masih aktif.',
            decisionKind: 'other',
          },
        ]
        if (remaining.length === 0) {
          const resumed = resumeMessagesAfterPauseClear(nextState, now)
          nextState = resumed.state
          msgs.push(...resumed.messages)
        }
        return { ok: true, state: nextState, events: [{ decisionKey: `dm_lanjut:${state.campaignId}:${rev}`, type: 'dm_resumed' }], messages: msgs, diceRolls: [] }
      }
      if (sub === 'babak') {
        const verb = (input.args[0] ?? '').toLowerCase()
        if (verb === 'buka') {
          const remaining = state.pauses.filter((p) => p.kind !== 'transition_hold')
          if (remaining.length === state.pauses.length) {
            return { ok: true, state, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Tidak ada penahanan transisi aktif. Posisi saat ini: babak ${state.act}, fase ${state.phase}.`, decisionKind: 'other' }], diceRolls: [] }
          }
          let nextState: DndCampaignState = { ...state, revision: rev, pauses: remaining, lastActivityAt: now }
          const msgs: DndOutboxCommand[] = [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: remaining.length === 0 ? 'Penahanan transisi dilepas. Babak II dibuka tanpa hadiah ulang.' : 'Penahanan transisi dilepas, tetapi jeda lain masih aktif.', decisionKind: 'other' }]
          if (remaining.length === 0) {
            if (nextState.groupJid) msgs.push({ destinationKind: 'group', targetJid: nextState.groupJid, text: LONCENG_KABUT_TEMPLATE.openings.alun_alun, decisionKind: 'other' })
            const opened = openFreshTurnMenu(nextState, now)
            nextState = opened.state
            msgs.push(...opened.messages)
          }
          return { ok: true, state: nextState, events: [{ decisionKey: `dm_babak_buka:${state.campaignId}:${rev}`, type: 'transition_hold_released' }], messages: msgs, diceRolls: [] }
        }
        // babak tutup
        if (state.phase === 'pos') {
          return fail(state, 'cannot_close_in_combat', 'Tidak bisa menutup babak saat pertarungan sedang berlangsung.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        if (state.act === 1) {
          return fail(state, 'act1_not_met', 'Syarat penutupan Babak I belum tercapai (rombongan harus mencapai desa lewat rute/laga/sel).', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        if (state.act === 2 && state.sceneFacts.fajar < state.sceneFacts.maxFajar) {
          return fail(state, 'act2_not_met', `Syarat penutupan Babak II belum tercapai (Fajar ${state.sceneFacts.fajar}/${state.sceneFacts.maxFajar}).`, { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        return { ok: true, state, events: [], messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Posisi saat ini: babak ${state.act}, fase ${state.phase}.`, decisionKind: 'other' }], diceRolls: [] }
      }
      if (sub === 'suasana') {
        const mood = (input.args[0] ?? '').toLowerCase()
        if (mood !== 'tenang' && mood !== 'tegang') {
          return fail(state, 'invalid_mood', 'Pilih `!dm suasana tenang` atau `!dm suasana tegang`.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        return {
          ok: true,
          state: { ...state, revision: rev, dm: { ...state.dm, mood } },
          events: [{ decisionKey: `dm_mood:${state.campaignId}:${rev}`, type: 'dm_mood_changed', publicData: { mood } }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Suasana diatur ke *${mood}* (tidak mengubah HP, giliran, atau suara).`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'fokus') {
        const npcId = (input.args[0] ?? '').toLowerCase()
        if (!npcId || !state.sceneFacts.seenNpcIds.includes(npcId)) {
          return fail(state, 'npc_not_seen', 'Tokoh belum terlihat di adegan publik.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        return {
          ok: true,
          state: { ...state, revision: rev, dm: { ...state.dm, focusedNpcId: npcId } },
          events: [{ decisionKey: `dm_focus:${state.campaignId}:${rev}`, type: 'dm_focus_changed' }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Sorotan diarahkan ke *${LONCENG_KABUT_TEMPLATE.npcs[npcId]?.name ?? npcId}*.`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'dialog') {
        const dialogId = (input.args[0] ?? '').toLowerCase()
        const dialog = LONCENG_KABUT_TEMPLATE.dmDialogs[dialogId]
        const text = dialog?.text ?? input.args.join(' ').trim()
        if (!text) {
          const list = Object.keys(LONCENG_KABUT_TEMPLATE.dmDialogs).join(', ')
          return fail(state, 'missing_dialog', `Pilih ID dialog (${list}) atau tulis satu kalimat dialog publik.`, { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const code = makeCode('D', rev)
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            pendingDmActionConfirm: { code, ownerJid: input.ownerJid, kind: 'dialog', publicPreview: text, payload: { text }, createdAt: now },
          },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Pratinjau publik dialog:\n"${text}"\nKonfirmasi: \`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'hadir') {
        const npcId = (input.args[0] ?? '').toLowerCase()
        const npc = LONCENG_KABUT_TEMPLATE.npcs[npcId]
        if (!npc || !npc.sceneIds.includes(state.phase)) {
          return fail(state, 'npc_not_allowed', 'Tokoh itu tidak diizinkan hadir pada adegan saat ini.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const code = makeCode('D', rev)
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            pendingDmActionConfirm: { code, ownerJid: input.ownerJid, kind: 'hadir', publicPreview: `${npc.name} tampak hadir di sekitar rombongan.`, payload: { npcId }, createdAt: now },
          },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Pratinjau hadir: ${npc.name}.\nKonfirmasi: \`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'kejadian') {
        const evId = (input.args[0] ?? '').toLowerCase()
        const ev = LONCENG_KABUT_TEMPLATE.dmEvents[evId]
        if (!ev || ev.scene !== state.phase || (ev.requiresBoatReady && !state.sceneFacts.boatReady)) {
          return fail(state, 'event_not_available', 'Kejadian belum memenuhi syarat adegan saat ini.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const code = makeCode('D', rev)
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            pendingDmActionConfirm: { code, ownerJid: input.ownerJid, kind: 'kejadian', publicPreview: ev.previewPublic, payload: { eventId: evId }, createdAt: now },
          },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Pratinjau kejadian:\n${ev.previewPublic}\nKonfirmasi: \`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'adegan') {
        if (input.args[0]?.toLowerCase() === 'tahan_transisi') {
          const code = makeCode('D', rev)
          return {
            ok: true,
            state: {
              ...state,
              revision: rev,
              pendingTransitionHoldConfirm: { code, ownerJid: input.ownerJid, createdAt: now },
            },
            events: [],
            messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Konfirmasi jadwalkan jeda manual sekali setelah hadiah Babak I dan sebelum membuka Babak II?\n\`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
            diceRolls: [],
          }
        }
        return {
          ok: true,
          state,
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Adegan aktif: babak ${state.act}, fase ${state.phase}. Untuk menahan transisi Babak I→II sekali, ketik \`!dm adegan tahan_transisi\`.`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'bisik') {
        // Format: !dm bisik <privat> || <publik opsional>
        const joined = input.args.join(' ')
        const [privPart, pubPart] = joined.split('||').map((s) => s.trim())
        if (!privPart) return fail(state, 'missing_whisper', 'Format: `!dm bisik <catatan privat>` atau `!dm bisik <privat> || <bagian publik>`.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        const code = makeCode('D', rev)
        const pubPreview = pubPart || '(tidak ada teks publik)'
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            pendingDmActionConfirm: {
              code,
              ownerJid: input.ownerJid,
              kind: 'bisik',
              publicPreview: pubPreview,
              payload: { privateText: privPart, publicText: pubPart ?? '', trigger: state.phase },
              createdAt: now,
            },
          },
          events: [],
          messages: [
            {
              destinationKind: 'owner_pc',
              targetJid: input.ownerJid,
              text: `Pratinjau publik saja (catatan privat tidak dikirim ke grup atau narator):\n${pubPreview}\nKonfirmasi: \`!dnd jawab ${code} setuju\` atau \`tolak\`.`,
              decisionCode: code,
              decisionKind: 'other',
            },
          ],
          diceRolls: [],
        }
      }
      if (sub === 'kunci' || sub === 'buka') {
        const npcId = (input.args[0]?.toLowerCase() === 'tokoh' ? input.args[1] : input.args[0])?.toLowerCase()
        const npc = npcId ? LONCENG_KABUT_TEMPLATE.npcs[npcId] : undefined
        if (!npc) return fail(state, 'unknown_npc', 'Tokoh tidak dikenali.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        if (sub === 'buka' && npc.invariantLocked) {
          return fail(state, 'invariant_locked', `${npc.name} memiliki batas tetap templat yang tidak dapat dilepas lewat perintah ini.`, { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const locked = sub === 'kunci'
          ? [...new Set([...state.dm.lockedNpcs, npc.id])]
          : state.dm.lockedNpcs.filter((id) => id !== npc.id)
        return {
          ok: true,
          state: { ...state, revision: rev, dm: { ...state.dm, lockedNpcs: locked } },
          events: [{ decisionKey: `dm_lock:${state.campaignId}:${rev}`, type: sub === 'kunci' ? 'npc_locked' : 'npc_unlocked' }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Kunci tambahan ${npc.name} ${sub === 'kunci' ? 'diaktifkan' : 'dilepas'} (0 HP tetap kalah).`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'sulit') {
        const diff = (input.args[0] ?? '').toLowerCase() as DndDifficulty
        if (!(diff in DIFFICULTY_TARGET)) {
          return fail(state, 'invalid_difficulty', 'Pilih `mudah` (8), `biasa` (12), atau `sulit` (16).', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        // Can correct only BEFORE first preview uses it!
        if (state.dm.difficultyOverride?.reservedActionKey && !state.dm.difficultyOverride.used) {
          return fail(state, 'override_already_reserved', 'Arahan kesulitan sudah dipakai pada pratinjau aktif dan tidak bisa dikoreksi.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
        }
        const target = DIFFICULTY_TARGET[diff]
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            dm: {
              ...state.dm,
              difficultyOverride: {
                directiveId: `diff_${rev}`,
                difficulty: diff,
                target,
                used: false,
              },
            },
          },
          events: [{ decisionKey: `dm_diff:${state.campaignId}:${rev}`, type: 'dm_difficulty_set', publicData: { difficulty: diff, target } }],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Kesulitan *${diff}* (${target}) disimpan untuk satu uji kemampuan berikut yang targetnya belum diumumkan (tidak berlaku pada serangan/pertahanan/aksi pasti).`, decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'takeover') {
        return {
          ok: true,
          state: { ...state, revision: rev, dm: { ...state.dm, takeoverActive: true } },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Takeover narasi aktif untuk satu hasil berikutnya. Kamu punya 15 detik sejak hasil tersimpan untuk mengirim teks publik.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      if (sub === 'auto') {
        return {
          ok: true,
          state: { ...state, revision: rev, dm: { ...state.dm, takeoverActive: false, takeoverPending: undefined } },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Narasi kembali otomatis (templat).', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      return fail(state, 'unknown_dm_command', 'Perintah DM tidak dikenali.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
    }

    case 'dm_confirm': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik yang dapat mengonfirmasi.')
      const upper = input.code.toUpperCase()
      if (state.pendingTransitionHoldConfirm && state.pendingTransitionHoldConfirm.code === upper) {
        const rev = nextRev(state)
        return {
          ok: true,
          state: {
            ...state,
            revision: rev,
            pendingTransitionHoldConfirm: undefined,
            dm: {
              ...state.dm,
              transitionHoldAfterAct1: input.approved,
              transitionHoldConfirmed: input.approved,
            },
          },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: input.approved ? 'Jeda manual transisi Babak I→II dijadwalkan sekali.' : 'Penjadwalan jeda transisi dibatalkan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      const pend = state.pendingDmActionConfirm
      if (!pend || pend.ownerJid !== input.ownerJid || pend.code !== upper) {
        return fail(state, 'invalid_dm_confirm', 'Kode konfirmasi DM tidak valid.')
      }
      const rev = nextRev(state)
      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: rev, pendingDmActionConfirm: undefined },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Arahan DM dibatalkan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      let nextDm = { ...state.dm }
      let immediateMsgs: DndOutboxCommand[] = [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Arahan ${pend.kind} dikonfirmasi.`, decisionKind: 'other' }]
      let nextFacts = state.sceneFacts
      if (pend.kind === 'bisik') {
        nextDm = {
          ...nextDm,
          whispers: [
            ...nextDm.whispers,
            {
              id: `w_${rev}`,
              privateText: pend.payload.privateText ?? '',
              publicText: pend.payload.publicText || undefined,
              trigger: pend.payload.trigger,
              applied: Boolean(!pend.payload.publicText),
              createdAt: now,
            },
          ],
        }
      } else if (pend.kind === 'dialog') {
        nextDm = { ...nextDm, pendingDialog: pend.payload.text }
      } else if (pend.kind === 'hadir') {
        nextDm = { ...nextDm, pendingPresenceNpcId: pend.payload.npcId }
      } else if (pend.kind === 'kejadian') {
        const ev = LONCENG_KABUT_TEMPLATE.dmEvents[pend.payload.eventId ?? '']
        if (ev && ev.scene === state.phase && (!ev.requiresBoatReady || state.sceneFacts.boatReady)) {
          nextDm = { ...nextDm, pendingEventId: ev.id }
          // Apply immediately on safe boundary if no active draft/vote
          if (!state.draft && !state.vote) {
            const sched = applyDmScheduledBeforeMenu({ ...state, dm: nextDm })
            nextDm = sched.state.dm
            nextFacts = sched.state.sceneFacts
            if (sched.dmNotice && state.groupJid) {
              immediateMsgs.push({ destinationKind: 'group', targetJid: state.groupJid, text: sched.dmNotice, decisionKind: 'other' })
            }
          }
        }
      }
      return {
        ok: true,
        state: { ...state, revision: rev, dm: nextDm, sceneFacts: nextFacts, pendingDmActionConfirm: undefined, lastActivityAt: now },
        events: [{ decisionKey: `dm_apply:${state.campaignId}:${rev}`, type: 'dm_action_confirmed' }],
        messages: immediateMsgs,
        diceRolls: [],
      }
    }

    case 'dm_takeover_reply': {
      const pend = state.dm.takeoverPending
      if (input.ownerJid !== state.ownerJid || !pend || pend.status !== 'waiting' || pend.resultSeq !== input.resultSeq) {
        return fail(state, 'takeover_stale', 'Jendela takeover tidak aktif atau sudah kedaluwarsa.')
      }
      if (now >= pend.expiresAt) {
        return {
          ok: true,
          state: { ...state, dm: { ...state.dm, takeoverActive: false, takeoverPending: { ...pend, status: 'expired' } } },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Waktu takeover 15 detik habis; memakai templat standar.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      const cleanText = input.text.trim()
      // Reject leaking whispers or private reasons via takeover
      const secrets = [...state.dm.whispers.map((w) => w.privateText), ...state.players.map((p) => p.privateReason ?? '').filter(Boolean)]
      if (secrets.some((sec) => sec.length >= 3 && cleanText.toLowerCase().includes(sec.toLowerCase()))) {
        return fail(state, 'takeover_leak_blocked', 'Teks takeover ditolak karena memuat catatan privat. Memakai templat standar.', { destinationKind: 'owner_pc', targetJid: input.ownerJid })
      }
      return {
        ok: true,
        state: { ...state, revision: nextRev(state), dm: { ...state.dm, takeoverActive: false, takeoverPending: { ...pend, status: 'confirmed' } } },
        events: [{ decisionKey: `takeover_ok:${state.campaignId}:${pend.resultSeq}`, type: 'dm_takeover_applied', publicText: cleanText }],
        messages: state.groupJid ? [{ destinationKind: 'group', targetJid: state.groupJid, text: cleanText, decisionKind: 'other' }] : [],
        diceRolls: [],
      }
    }

    case 'dm_takeover_expire': {
      const pend = state.dm.takeoverPending
      if (!pend || pend.status !== 'waiting' || pend.resultSeq !== input.resultSeq) {
        return { ok: true, state, events: [], messages: [], diceRolls: [] }
      }
      return {
        ok: true,
        state: { ...state, revision: nextRev(state), dm: { ...state.dm, takeoverActive: false, takeoverPending: { ...pend, status: 'expired' } } },
        events: [{ decisionKey: `takeover_exp:${state.campaignId}:${pend.resultSeq}`, type: 'dm_takeover_expired' }],
        messages: [{ destinationKind: 'owner_pc', targetJid: state.ownerJid, text: 'Batas 15 detik takeover habis. Kembali ke mode otomatis dengan templat standar.', decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'early_end_request': {
      if (input.ownerJid !== state.ownerJid) return fail(state, 'forbidden', 'Hanya pemilik yang dapat mengakhiri campaign lebih awal.')
      const rev = nextRev(state)
      const code = makeCode('S', rev)
      return {
        ok: true,
        state: { ...state, revision: rev, pendingEarlyEndConfirm: { code, ownerJid: input.ownerJid, createdAt: now, revision: rev } },
        events: [],
        messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: `Konfirmasi akhiri *${state.setup.title}* (${state.displayCode}) lebih awal tanpa bonus tambahan?\nKetik \`!dnd jawab ${code} setuju\` atau \`tolak\`.`, decisionCode: code, decisionKind: 'other' }],
        diceRolls: [],
      }
    }

    case 'early_end_confirm': {
      const pend = state.pendingEarlyEndConfirm
      if (!pend || pend.ownerJid !== input.ownerJid || pend.code !== input.code.toUpperCase()) {
        return fail(state, 'invalid_code', 'Kode konfirmasi pengakhiran dini tidak valid.')
      }
      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), pendingEarlyEndConfirm: undefined },
          events: [],
          messages: [{ destinationKind: 'owner_pc', targetJid: input.ownerJid, text: 'Pengakhiran dini dibatalkan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      return archiveCampaign(state, now, 'dihentikan_dini', `early_end:${state.campaignId}:${nextRev(state)}`, 'Campaign dihentikan lebih awal oleh pemilik tanpa bonus tambahan.')
    }

    case 'abandon_archive_request': {
      if (!input.isGroupAdmin || state.groupJid !== input.groupJid) {
        return fail(state, 'not_group_admin', 'Hanya admin grup terverifikasi yang dapat mengajukan arsip meja telantar.')
      }
      if (input.abandonedTimeoutMs <= 0) {
        return fail(state, 'abandon_disabled', 'Jalur arsip meja telantar belum dikonfigurasi oleh pemilik bot.')
      }
      if (now - state.lastActivityAt < input.abandonedTimeoutMs) {
        return fail(state, 'not_abandoned_yet', 'Masa tidak aktif campaign belum terpenuhi.')
      }
      const rev = nextRev(state)
      const code = makeCode('X', rev)
      return {
        ok: true,
        state: {
          ...state,
          revision: rev,
          pendingAbandonArchiveConfirm: {
            code,
            groupJid: input.groupJid,
            requestedByJid: input.actorJid,
            revision: state.revision,
            createdAt: now,
          },
        },
        events: [],
        messages: [
          {
            destinationKind: 'group',
            targetJid: input.groupJid,
            text: `Konfirmasi arsip meja telantar *${state.setup.title}* (${state.displayCode}, revisi ${state.revision})?\nAdmin grup ketik \`!dnd jawab ${code} setuju\` atau \`tolak\`. Tanpa hadiah tambahan atau isi PC.`,
            decisionCode: code,
            decisionKind: 'other',
          },
        ],
        diceRolls: [],
      }
    }

    case 'abandon_archive_confirm': {
      const pend = state.pendingAbandonArchiveConfirm
      if (!pend || pend.code !== input.code.toUpperCase() || pend.groupJid !== input.groupJid) {
        return fail(state, 'invalid_code', 'Kode konfirmasi arsip telantar tidak cocok.')
      }
      if (!input.isGroupAdmin) return fail(state, 'not_group_admin', 'Hanya admin grup terverifikasi yang dapat mengonfirmasi.')
      if (!input.approved) {
        return {
          ok: true,
          state: { ...state, revision: nextRev(state), pendingAbandonArchiveConfirm: undefined },
          events: [],
          messages: [{ destinationKind: 'group', targetJid: input.groupJid, text: 'Permintaan arsip meja telantar dibatalkan.', decisionKind: 'other' }],
          diceRolls: [],
        }
      }
      // Recheck inactivity AND revision! Any newer valid game activity invalidates the request!
      if (state.lastActivityAt > pend.createdAt || state.revision > pend.revision + 1 || now - state.lastActivityAt < input.abandonedTimeoutMs) {
        return fail(
          { ...state, revision: nextRev(state), pendingAbandonArchiveConfirm: undefined },
          'activity_resumed',
          'Permintaan arsip telantar digugurkan karena ada aktivitas permainan yang lebih baru atau masa tidak aktif belum terpenuhi.',
          { destinationKind: 'group', targetJid: input.groupJid },
        )
      }
      return archiveCampaign(state, now, 'arsip_telantar', `abandon_archive:${state.campaignId}:${nextRev(state)}`, 'Meja telantar diarsipkan oleh admin grup tanpa hadiah tambahan atau membuka isi PC.')
    }

    case 'personal_message_text': {
      const actor = findPlayerByJid(state, input.actorJid)
      if (!actor || actor.characterId !== state.activeTurnCharacterId) {
        return fail(state, 'not_your_turn', 'Bukan giliranmu.')
      }
      return handleActionSelection(state, actor, { num: 0, kind: 'action', actionId: 'titip_urusan', targetId: 'mira', label: 'Titip urusan pribadi' }, now, rng, input.text, `titip_req:${state.campaignId}:${state.turnSeq}`)
    }

    case 'personal_message_confirm': {
      return applyDndAction(state, { type: 'select_option', actorJid: input.actorJid, chatJid: state.groupJid ?? '', code: input.code, choice: input.approved ? '1' : '2' }, now, rng)
    }

    case 'dm_creative_accept': {
      const offer = state.dm.pendingCreativeOffer
      if (!offer || !input.approved || offer.turnSeq !== state.turnSeq || offer.scene !== state.phase) {
        return {
          ok: true,
          state: { ...state, dm: { ...state.dm, pendingCreativeOffer: undefined } },
          events: [],
          messages: [],
          diceRolls: [],
        }
      }
      const actor = findPlayerById(state, offer.targetCharacterId)
      if (!actor || actor.accountJid !== input.actorJid) {
        return fail(state, 'not_target', 'Hanya pengusul terkait yang dapat menyetujui usulan ini.')
      }
      const cleared: DndCampaignState = { ...state, dm: { ...state.dm, pendingCreativeOffer: undefined } }
      return handleActionSelection(cleared, actor, { num: 0, kind: 'action', actionId: offer.actionId, targetId: offer.targetId, label: offer.label }, now, rng, undefined, `creative:${state.campaignId}:${offer.offerId}`)
    }
  }
}

export function buildPublicSummary(state: DndCampaignState): string {
  const f = state.sceneFacts
  const lines = [
    `Campaign: ${state.setup.title} (${state.displayCode})`,
    `Fase: ${state.phase} · Babak: ${state.act}`,
    `Curiga: ${f.curiga}/${f.maxCuriga} · Fajar: ${f.fajar}/${f.maxFajar}`,
    `Obat: ${f.medicineFate} · Bukti: ${evidenceReady(state) ? f.evidenceSource : 'belum'} · Saksi: ${f.witnessReady ? 'hadir' : 'belum'} · Warga: ${f.citizensSafe ? 'aman' : 'belum aman'}`,
    ...(f.debt !== 'none' ? [`Utang: ${f.debt}`] : []),
    ...(f.hasLetter && f.tirsaPromise === 'unpaid' ? ['Janji Tirsa: belum lunas'] : []),
    ...(f.tirsaPromise === 'paid' ? ['Janji Tirsa: lunas'] : []),
  ]
  if (state.ending) {
    lines.push(`Akhir: ${state.ending.endingKind}`)
  }
  return lines.join('\n')
}
