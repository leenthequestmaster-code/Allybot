import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  LONCENG_KABUT_TEMPLATE,
  validateTemplate,
} from '../dist/services/dnd/template-lonceng-kabut.js'
import {
  GROUP_MAIN,
  OWNER_RANI,
  PLAYER_BIMA,
  PLAYER_DITA,
  activateAbility,
  chooseMenuAction,
  chooseMenuAndGetDraft,
  createAndOpenLobby,
  createDndTestApp,
  extractCode,
  findMenuOption,
  getGroupState,
  joinAndSaveCharacter,
  mkMsg,
} from './helpers/dnd-harness.js'

test('Template validation passes for Lonceng Kabut v0.3.2', () => {
  const res = validateTemplate(LONCENG_KABUT_TEMPLATE)
  assert.equal(res.valid, true, `Template errors: ${res.errors.join(', ')}`)
})

test('Uji A: Full playthrough without DM after start and without AI (dice [9,17,11,9])', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-a-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let now = 1_700_000_000_000
  const ctx = await createDndTestApp({
    dbPath: join(dir, 'dnd.sqlite'),
    dice: [9, 17, 11, 9],
    nowFn: () => now,
  })
  t.after(() => ctx.app.stop())

  // Rani creates draft (cap 3) and opens lobby in group
  const code = await createAndOpenLobby(ctx, { maxPlayers: 3, now })

  // Dita joins first as Mika (Pengintai) and saves
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai', now })

  // Bima joins second as Jalu (Penjaga), NOT saved yet -> mulai MUST fail
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, '!dnd join', { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))
  assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /belum menyimpan karakter/i)
  assert.equal(getGroupState(ctx.service).phase, 'queue')

  // Save Jalu and start with 1 empty slot
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd karakter ${code} Jalu`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd jawab ${code} penjaga`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd jawab ${code} lewati`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd jawab ${code} 1`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))
  // From here on, NO messages from OWNER_RANI and NO AI calls!
  const campaignId = getGroupState(ctx.service).campaignId

  // G1 Mika: Intai dermaga -> plan minta izin -> Jalu offers Bantu -> Mika switches to perahu + Intai (9+2+2=13)
  let st = getGroupState(ctx.service)
  await activateAbility(ctx, PLAYER_DITA, st.activeMenuCode, /Intai dermaga.*Mika/)
  st = getGroupState(ctx.service)
  const izinDraft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Minta izin/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${izinDraft.pCode}`, { receivedAt: now }))
  const izinUpdated = ctx.whatsapp.lastTo(GROUP_MAIN)
  const izinUpdatedCode = extractCode(izinUpdated.text, 'P')
  const gantiOpt = findMenuOption(izinUpdated.text, /^Ganti aksi/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${izinUpdatedCode} ${gantiOpt}`, { receivedAt: now }))

  const perahuDraft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap ke perahu/)
  const intaiOpt = findMenuOption(perahuDraft.draftMsg.text, /Lempar pakai Intai.*d20 \+ 4/)
  assert.ok(intaiOpt, 'Intai +2 option should be displayed')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${perahuDraft.pCode} ${intaiOpt}`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.boatReady, true)
  assert.equal(st.sceneFacts.barrelsKnown, true)
  assert.equal(st.sceneFacts.curiga, 0)
  assert.equal(st.players.find((p) => p.name === 'Jalu').bantuUsedAct, null)
  assert.match(ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n'), /9 \+ 2 \+ 2 = 13/)

  // G2 Jalu: raft (apungkan peti), Mika helps (17+2+2=21)
  const raftDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Apungkan peti/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd bantu ${raftDraft.pCode}`, { receivedAt: now }))
  const raftUpdated = ctx.whatsapp.lastTo(GROUP_MAIN)
  const raftUpdatedCode = extractCode(raftUpdated.text, 'P')
  const helpMikaOpt = findMenuOption(raftUpdated.text, /Terima Bantu Mika.*d20 \+ 4/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${raftUpdatedCode} ${helpMikaOpt}`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.raftReady, true)
  assert.equal(st.players.find((p) => p.name === 'Mika').bantuUsedAct, 1)

  // G3 Mika: depart via sungai; Jalu approves 2/2 -> Act II Fajar 0/4, Level 2 (Mika 12/12, Jalu 14/14)
  await chooseMenuAction(ctx, PLAYER_DITA, /^Berangkat lewat sungai/)
  const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${vCode} setuju`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.act, 2)
  assert.equal(st.phase, 'alun_alun')
  assert.equal(st.sceneFacts.fajar, 0)
  assert.equal(st.sceneFacts.medicineFate, 'tiba')
  assert.equal(st.sceneFacts.debt, 'none')
  assert.equal(st.sceneFacts.recognizedByRagas, false)
  const mika2 = st.players.find((p) => p.name === 'Mika')
  const jalu2 = st.players.find((p) => p.name === 'Jalu')
  assert.equal(mika2.level, 2)
  assert.equal(mika2.hp, 12)
  assert.equal(jalu2.level, 2)
  assert.equal(jalu2.hp, 14)
  assert.equal(mika2.bantuUsedAct, null)
  assert.equal(mika2.abilityUsedAct, null)

  // G4 Jalu: Lindungi warga without bonus (11+2=13) -> citizens safe, Fajar 1/4
  const wargaDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Lindungi warga/)
  const plainOpt = findMenuOption(wargaDraft.draftMsg.text, /Lempar tanpa bonus/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${wargaDraft.pCode} ${plainOpt}`, { receivedAt: now }))
  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.citizensSafe, true)
  assert.equal(st.sceneFacts.fajar, 1)

  // G5 Mika: Intai menara -> Salin piagam -> Jalu offers Bantu -> Mika picks Intai only (9+2+2=13, NOT +6!)
  await activateAbility(ctx, PLAYER_DITA, st.activeMenuCode, /Intai menara.*Mika/)
  const piagamDraft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Salin piagam/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${piagamDraft.pCode}`, { receivedAt: now }))
  const piagamUpdated = ctx.whatsapp.lastTo(GROUP_MAIN)
  const piagamUpdatedCode = extractCode(piagamUpdated.text, 'P')
  const intaiPiagamOpt = findMenuOption(piagamUpdated.text, /Lempar pakai Intai.*d20 \+ 4/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${piagamUpdatedCode} ${intaiPiagamOpt}`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.evidenceSource, 'piagam')
  assert.equal(st.sceneFacts.fajar, 2)
  assert.equal(st.players.find((p) => p.name === 'Jalu').bantuUsedAct, null)

  // G6 Jalu: Jemput Tabib Mira (certain) -> Fajar 3/4
  await chooseMenuAction(ctx, PLAYER_BIMA, /^Jemput Tabib Mira/)
  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.witnessReady, true)
  assert.equal(st.sceneFacts.fajar, 3)

  // G7 Mika: Titip urusan pribadi looking for Oyen -> Fajar 4/4 -> Meeting opens!
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd pesan Tolong cari kucing Oyenku ya', { receivedAt: now }))
  const titipMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  const titipCode = extractCode(titipMsg.text, 'P')
  assert.doesNotMatch(titipMsg.text, /ditemukan di|berada di dermaga/i)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${titipCode} 1`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.phase, 'rapat')
  assert.equal(st.sceneFacts.fajar, 4)

  // Both speak/pass in meeting -> tribute abolished, Level 3 (Mika 14/14, Jalu 16/16), epilog opens
  const rCode = st.activeMenuCode
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${rCode} Upeti harus dicabut.`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${rCode} lewat`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.phase, 'epilog')
  const eCode = st.activeMenuCode
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${eCode} Aku kembali mencari Oyen.`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${eCode} Aku menjaga jembatan.`, { receivedAt: now }))

  // Archived, group freed, exactly 4 rewards, 4 dice rolls total!
  assert.equal(getGroupState(ctx.service), undefined)
  const archived = ctx.service.storage.loadCampaign(campaignId)
  assert.equal(archived.phase, 'archived')
  assert.equal(archived.ending.endingKind, 'upeti_dicabut')
  assert.equal(archived.ending.citizensSafe, true)
  assert.equal(archived.players.find((p) => p.name === 'Mika').level, 3)
  assert.equal(archived.players.find((p) => p.name === 'Mika').maxHp, 14)
  assert.equal(archived.players.find((p) => p.name === 'Jalu').level, 3)
  assert.equal(archived.players.find((p) => p.name === 'Jalu').maxHp, 16)
  assert.equal(ctx.service.storage.getRewardGrants(campaignId).length, 4)
  assert.equal(ctx.rng.remaining().length, 0)
  assert.equal(ctx.rng.usedCount(), 4)
})

test('Uji B: Combat replay with restart after Round 2 & duplicate confirmations (9 dice [2,13,6,6,11,12,9,3,15])', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-b-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'dnd.sqlite')
  let now = 1_700_000_000_000

  // Initial 2 failed checks are setup conditions (Mika Akal 12 fails, Jalu Kuat 12 fails) -> 2 dice prepend (1, 1)
  const fullDice = [1, 1, 2, 13, 6, 6, 11, 12, 9, 3, 15]
  const ctx = await createDndTestApp({ dbPath, dice: fullDice, nowFn: () => now })
  const code = await createAndOpenLobby(ctx, { maxPlayers: 2, now })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai', now })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga', now })
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))

  // Trigger Curiga 2/2 without kuitansi
  const dMikaFail = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Minta izin/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dMikaFail.pCode} 1`, { receivedAt: now }))
  const dJaluFail = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Angkat gerobak/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${dJaluFail.pCode} 1`, { receivedAt: now }))

  let st = getGroupState(ctx.service)
  assert.equal(st.phase, 'pos')
  assert.equal(st.sceneFacts.hasKuitansi, false)
  assert.equal(st.combat.round, 1)
  assert.equal(st.players.find((p) => p.characterId === st.activeTurnCharacterId).name, 'Mika')

  // Round 1: Mika -> Banu (2+2=4 miss)
  const r1Mika = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Serang Banu/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r1Mika.pCode} 1`, { receivedAt: now }))

  // Round 1: Jalu activates Lindungi on Mika, attacks Banu (13+2=15 hit, Banu 3)
  st = getGroupState(ctx.service)
  await activateAbility(ctx, PLAYER_BIMA, st.activeMenuCode, /Perisai 3 HP untuk Mika/)
  const r1Jalu = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Serang Banu/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r1Jalu.pCode} 1`, { receivedAt: now }))
  // Late Bantu from Mika after locked confirmation -> rejected without cost
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd bantu ${r1Jalu.pCode}`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.combat.enemies.find((e) => e.id === 'banu').hp, 3)
  assert.equal(st.combat.enemies.find((e) => e.id === 'tirsa').hp, 6)
  assert.equal(st.players.find((p) => p.name === 'Mika').hp, 10)
  assert.equal(st.players.find((p) => p.name === 'Mika').shieldHp, 3)
  assert.equal(st.players.find((p) => p.name === 'Mika').bantuUsedAct, null)
  assert.equal(st.players.find((p) => p.name === 'Jalu').hp, 12)
  assert.equal(st.combat.round, 2)

  // Round 2: Mika accepts Bantu Jalu -> Banu (11+2+2=15 hit, Banu 0!)
  const r2Mika = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Serang Banu/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${r2Mika.pCode}`, { receivedAt: now }))
  const r2MikaUp = ctx.whatsapp.lastTo(GROUP_MAIN)
  const r2MikaCode = extractCode(r2MikaUp.text, 'P')
  const helpJaluOpt = findMenuOption(r2MikaUp.text, /Terima Bantu Jalu/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r2MikaCode} ${helpJaluOpt}`, { receivedAt: now }))

  // Bujuk mundur must now appear for Jalu!
  assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Bujuk mundur Tirsa/)

  // Round 2: Jalu chooses to keep fighting Tirsa, accepts Bantu Mika (12+2+2=16 -> Tirsa 3); Tirsa hits Mika (9+1=10), absorbed by shield!
  const r2Jalu = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Serang Tirsa/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd bantu ${r2Jalu.pCode}`, { receivedAt: now }))
  const r2JaluUp = ctx.whatsapp.lastTo(GROUP_MAIN)
  const r2JaluCode = extractCode(r2JaluUp.text, 'P')
  const helpMikaOpt = findMenuOption(r2JaluUp.text, /Terima Bantu Mika/)

  // Simulate crash right after R2 commit, before delivery!
  ctx.whatsapp.failNextWhen((jid) => jid === GROUP_MAIN, 'CRASH_BEFORE_SEND')
  await ctx.whatsapp.emitMessage(
    mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r2JaluCode} ${helpMikaOpt}`, { id: 'r2-confirm-1', receivedAt: now }),
  )

  const preRestart = getGroupState(ctx.service)
  assert.equal(preRestart.combat.round, 3)
  assert.equal(preRestart.combat.enemies.find((e) => e.id === 'tirsa').hp, 3)
  assert.equal(preRestart.players.find((p) => p.name === 'Mika').hp, 10)
  assert.equal(preRestart.players.find((p) => p.name === 'Mika').shieldHp, 0)
  assert.equal(preRestart.players.find((p) => p.name === 'Jalu').hp, 12)

  // Restart with a brand-new service + app sharing same SQLite DB
  await ctx.app.stop()
  const ctx2 = await createDndTestApp({
    dbPath,
    dice: ctx.rng.remaining(),
    nowFn: () => now,
  })
  t.after(() => ctx2.app.stop())
  await ctx2.service.recover()

  // Replay exact same confirmation ID AND a different ID for same turn -> zero extra rolls!
  await ctx2.whatsapp.emitMessage(
    mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r2JaluCode} ${helpMikaOpt}`, { id: 'r2-confirm-1', receivedAt: now }),
  )
  await ctx2.whatsapp.emitMessage(
    mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r2JaluCode} ${helpMikaOpt}`, { id: 'r2-confirm-2', receivedAt: now }),
  )
  assert.equal(ctx2.rng.usedCount(), 0)

  // Round 3: Mika -> Tirsa (3+2=5 miss), Jalu -> Tirsa (15+2=17 -> Tirsa 0, immediate victory, no counterattack!)
  const r3Mika = await chooseMenuAndGetDraft(ctx2, PLAYER_DITA, /^Serang Tirsa/)
  await ctx2.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r3Mika.pCode} 1`, { receivedAt: now }))
  const r3Jalu = await chooseMenuAndGetDraft(ctx2, PLAYER_BIMA, /^Serang Tirsa/)
  await ctx2.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r3Jalu.pCode} 1`, { receivedAt: now }))

  const final = getGroupState(ctx2.service)
  assert.equal(final.act, 2)
  assert.equal(final.phase, 'alun_alun')
  assert.equal(final.sceneFacts.medicineFate, 'tiba')
  assert.equal(final.sceneFacts.recognizedByRagas, true)
  assert.equal(final.sceneFacts.fajar, 1)
  assert.equal(final.players.find((p) => p.name === 'Mika').level, 2)
  assert.equal(final.players.find((p) => p.name === 'Mika').hp, 12)
  assert.equal(final.players.find((p) => p.name === 'Jalu').level, 2)
  assert.equal(final.players.find((p) => p.name === 'Jalu').hp, 14)
  assert.equal(ctx2.rng.remaining().length, 0)
  // Total combat rolls = 9 (plus 2 setup rolls = 11)
  assert.equal(final.totalDiceRolls, 11)
})

test('Uji C1-C6: Peace with and without kuitansi', async (t) => {
  async function runCombatStartB(dbPath, dice, targetPattern = /^Serang Banu/) {
    const ctx = await createDndTestApp({ dbPath, dice })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 2 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    const mFail = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Minta izin/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${mFail.pCode} 1`))
    const jFail = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Angkat gerobak/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${jFail.pCode} 1`))
    const r1m = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, targetPattern)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r1m.pCode} 1`))
    await activateAbility(ctx, PLAYER_BIMA, getGroupState(ctx.service).activeMenuCode, /Perisai 3 HP untuk Mika/)
    const r1j = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, targetPattern)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r1j.pCode} 1`))
    const r2m = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, targetPattern)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${r2m.pCode}`))
    const r2mUp = ctx.whatsapp.lastTo(GROUP_MAIN)
    const r2mCode = extractCode(r2mUp.text, 'P')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r2mCode} ${findMenuOption(r2mUp.text, /Terima Bantu Jalu/)}`))
    return ctx
  }

  // C1: Bujuk mundur Tirsa with 12+0 -> peace, medicine safe, Ragas knows, Fajar 1/4
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c1-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await runCombatStartB(join(dir, 'dnd.sqlite'), [1, 1, 2, 13, 6, 6, 11, 12])
    const bDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Bujuk mundur Tirsa/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${bDraft.pCode} ${findMenuOption(bDraft.draftMsg.text, /Lempar tanpa bonus/)}`))
    const st = getGroupState(ctx.service)
    assert.equal(st.act, 2)
    assert.equal(st.sceneFacts.medicineFate, 'tiba')
    assert.equal(st.sceneFacts.recognizedByRagas, true)
    assert.equal(st.sceneFacts.fajar, 1)
    assert.equal(ctx.rng.remaining().length, 0)
    await ctx.app.stop()
  }

  // C2: Bujuk mundur Tirsa with 11+0 -> fails, closed, 1 enemy attack (9+1) absorbed by Lindungi, R3 Mika
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c2-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await runCombatStartB(join(dir, 'dnd.sqlite'), [1, 1, 2, 13, 6, 6, 11, 11, 9])
    const bDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Bujuk mundur Tirsa/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${bDraft.pCode} ${findMenuOption(bDraft.draftMsg.text, /Lempar tanpa bonus/)}`))
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'pos')
    assert.equal(st.combat.round, 3)
    assert.equal(st.combat.bujukMundurUsed, true)
    assert.equal(st.players.find((p) => p.name === 'Mika').hp, 10)
    assert.equal(st.players.find((p) => p.name === 'Mika').shieldHp, 0)
    assert.equal(st.players.find((p) => p.characterId === st.activeTurnCharacterId).name, 'Mika')
    assert.doesNotMatch(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Bujuk mundur/)
    await ctx.app.stop()
  }

  // C3: Mika fails menyelinap (1) -> kuitansi, Jalu fails izin (1) -> Curiga 2/2; Mika shows kuitansi -> instant peace
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c3-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [1, 1] })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 2 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    const d1 = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${d1.pCode} 1`))
    const d2 = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${d2.pCode} 1`))
    await chooseMenuAction(ctx, PLAYER_DITA, /^Tunjukkan kuitansi/)
    const st = getGroupState(ctx.service)
    assert.equal(st.act, 2)
    assert.equal(st.sceneFacts.hasKuitansi, true)
    assert.equal(st.sceneFacts.recognizedByRagas, true)
    assert.equal(st.sceneFacts.fajar, 1)
    assert.equal(ctx.rng.remaining().length, 0)
    await ctx.app.stop()
  }

  // C4: Same as C3; R1 Mika & Jalu kill Banu (10,10), Tirsa misses (1); R2 Mika shows kuitansi; NO bujuk mundur offered!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c4-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [1, 1, 10, 10, 1] })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 2 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    const d1 = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${d1.pCode} 1`))
    const d2 = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${d2.pCode} 1`))
    const r1m = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Serang Banu/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${r1m.pCode} 1`))
    const r1j = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Serang Banu/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${r1j.pCode} 1`))
    const r2Menu = ctx.whatsapp.lastTo(GROUP_MAIN).text
    assert.doesNotMatch(r2Menu, /Bujuk mundur/)
    await chooseMenuAction(ctx, PLAYER_DITA, /^Tunjukkan kuitansi/)
    assert.equal(getGroupState(ctx.service).act, 2)
    assert.equal(ctx.rng.remaining().length, 0)
    await ctx.app.stop()
  }

  // C5: Target Tirsa instead of Banu -> Tirsa surrenders -> Bujuk mundur Banu succeeds (12)
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c5-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await runCombatStartB(join(dir, 'dnd.sqlite'), [1, 1, 2, 13, 6, 6, 11, 12], /^Serang Tirsa/)
    const bDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Bujuk mundur Banu/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${bDraft.pCode} ${findMenuOption(bDraft.draftMsg.text, /Lempar tanpa bonus/)}`))
    assert.equal(getGroupState(ctx.service).act, 2)
    assert.equal(ctx.rng.remaining().length, 0)
    await ctx.app.stop()
  }

  // C6: Solo Mika opening attack (10) vs Banu (1) -> only Banu active, NO Bujuk mundur in R2
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-c6-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10, 1] })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 1 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    const openAtk = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Serang Banu lebih dulu/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${openAtk.pCode} 1`))
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'pos')
    assert.equal(st.combat.initialEnemyCount, 1)
    assert.equal(st.combat.enemies.find((e) => e.id === 'banu').hp, 3)
    assert.doesNotMatch(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Bujuk mundur/)
    await ctx.app.stop()
  }
})
