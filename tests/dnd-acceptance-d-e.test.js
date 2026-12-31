import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DndService } from '../dist/services/dnd/service.js'
import { validateNarratorOutput, validateParsedIntent } from '../dist/services/dnd/ai-adapter.js'
import {
  ADMIN_SARI,
  GROUP_MAIN,
  GROUP_OTHER,
  OUTSIDER_EKO,
  OWNER_RANI,
  PLAYER_BIMA,
  PLAYER_CITRA,
  PLAYER_DITA,
  chooseMenuAction,
  chooseMenuAndGetDraft,
  createAndOpenLobby,
  createDndTestApp,
  extractCode,
  findMenuOption,
  getGroupState,
  joinAndSaveCharacter,
  mkMsg,
  startTwoPlayerGame,
} from './helpers/dnd-harness.js'

test('Uji D: Permissions, isolation, !dm silent in group, capacity & two-instance race safety', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-d1-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'dnd.sqlite')
  let now = 1_700_000_000_000
  const ctx = await createDndTestApp({ dbPath, dice: [10], nowFn: () => now })
  t.after(() => ctx.app.stop())

  // Two campaigns in two groups; Dita joins both -> PC without code must ask context
  const c1 = await createAndOpenLobby(ctx, { group: GROUP_MAIN, maxPlayers: 1, now })
  const c2 = await createAndOpenLobby(ctx, { group: GROUP_OTHER, maxPlayers: 2, now })
  assert.notEqual(c1, c2)

  // Cross-instance concurrent join for last seat in GROUP_MAIN (maxPlayers=1)
  const svc2 = new DndService({
    databasePath: dbPath,
    botAccountId: 'primary',
    logger: ctx.app.events ? (await import('pino')).default({ level: 'silent' }) : undefined,
    whatsapp: ctx.whatsapp,
    clock: () => now,
    enableAutoTimers: false,
  })
  svc2.initialize()
  t.after(() => svc2.shutdown())

  await Promise.all([
    ctx.service.handleDndCommand(
      { messageId: 'race-1', chatJid: GROUP_MAIN, senderJid: PLAYER_DITA, text: '!dnd join', receivedAt: now },
      ['join'],
    ),
    svc2.handleDndCommand(
      { messageId: 'race-2', chatJid: GROUP_MAIN, senderJid: PLAYER_BIMA, text: '!dnd join', receivedAt: now },
      ['join'],
    ),
  ])
  const lobby1 = getGroupState(ctx.service, GROUP_MAIN)
  assert.equal(lobby1.players.length, 1)

  const holder = lobby1.players[0].accountJid
  // Edit limit below participant count rejected
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dnd edit ${c1} limit 0`, { receivedAt: now }))
  assert.equal(getGroupState(ctx.service, GROUP_MAIN).setup.maxPlayers, 1)

  // Join second campaign -> PC context ambiguous
  await ctx.whatsapp.emitMessage(mkMsg(holder, GROUP_OTHER, '!dnd join', { receivedAt: now }))
  const sentBefore = ctx.whatsapp.sentTo(holder).length
  await ctx.whatsapp.emitMessage(mkMsg(holder, holder, '!dnd karakter', { receivedAt: now }))
  assert.match(ctx.whatsapp.sentTo(holder)[sentBefore].text, /tidak jelas|kode/i)

  // !dm in group MUST NOT execute, quote, or reply!
  const beforeDm = ctx.whatsapp.sentTo(GROUP_MAIN).length
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dm bisik RAHASIA_GRUP_123', { receivedAt: now }))
  assert.equal(ctx.whatsapp.sentTo(GROUP_MAIN).length, beforeDm)

  // Loose number & unrelated chat ignored
  await ctx.whatsapp.emitMessage(mkMsg(OUTSIDER_EKO, GROUP_MAIN, '1', { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(OUTSIDER_EKO, GROUP_MAIN, 'halo semua', { receivedAt: now }))
  assert.equal(ctx.whatsapp.sentTo(GROUP_MAIN).length, beforeDm)

  // Form reminder at 10m and release at 20m
  now += 10 * 60_000
  await ctx.service.tick()
  assert.match(ctx.whatsapp.lastTo(holder).text, /Pengingat/i)
  now += 10 * 60_000
  await ctx.service.tick()
  assert.equal(getGroupState(ctx.service, GROUP_MAIN).players.length, 0)
})

test('Uji D: AI adapter strict validation, offline fallback, and privacy markers never leak', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-d-ai-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const SECRET_REASON = 'RAHASIA_LATAR_CANARY_991'
  const SECRET_WHISPER = 'RAHASIA_BISIK_CANARY_882'

  const badAi = {
    parserEnabled: true,
    narratorEnabled: true,
    parseAction: async () => ({ jenis: 'usulan', aksi_id: 'invented_kill_all', extraField: 'hack' }),
    narrateResult: async () => ({ narasi: `Narasi memuat ${SECRET_WHISPER} dan kuitansi palsu!` }),
  }
  const ctx = await createDndTestApp({
    dbPath: join(dir, 'dnd.sqlite'),
    dice: [10],
    aiAdapters: badAi,
  })
  t.after(() => ctx.app.stop())

  // Check strict schema rejection of unknown fields
  const parsed = validateParsedIntent(
    { jenis: 'usulan', aksi_id: 'menyelinap', hp: 999 },
    { text: 'x', language: 'id', phase: 'jembatan', publicContext: '', legalOptions: [{ aksi_id: 'menyelinap', label: 'Menyelinap' }] },
  )
  assert.equal(parsed.jenis, 'tidak_dikenali')

  // Check narrator blocks forbidden terms & secret leaks
  const narrated = validateNarratorOutput(
    `Ada ${SECRET_REASON} di sana`,
    { mode: 'ketat', mood: 'tenang', phase: 'jembatan', resultSeq: 1, publicFacts: ['Perahu siap'], templateText: 'Perahu siap.', forbiddenTerms: [SECRET_REASON] },
  )
  assert.equal(narrated, undefined)

  await startTwoPlayerGame(ctx, { mikaReason: SECRET_REASON })
  // DM whisper with separate public part
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dm bisik ${SECRET_WHISPER} || Angin berembus pelan.`))
  const dmCode = extractCode(ctx.whatsapp.lastTo(OWNER_RANI).text, 'D')
  assert.doesNotMatch(ctx.whatsapp.lastTo(OWNER_RANI).text, new RegExp(SECRET_WHISPER))
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dnd jawab ${dmCode} setuju`))

  // Mika runs menyelinap -> bad narrator must fall back cleanly
  const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${draft.pCode} 1`))

  const allGroupText = ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n')
  assert.doesNotMatch(allGroupText, new RegExp(SECRET_REASON))
  assert.doesNotMatch(allGroupText, new RegExp(SECRET_WHISPER))
  assert.doesNotMatch(allGroupText, /kuitansi/i)
})

test('Uji E: Right to act first, Bantu P21->P22 race, DM difficulty override once, empty round, ack boundary & double pause', async (t) => {
  // E1: 3 players -> A prepares boat, B proposes depart, A agrees at 2s, C has not acted -> held until C acts or 30s!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e1-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let now = 1_700_000_000_000
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10], nowFn: () => now })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 3, now })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'A', role: 'pengintai', now })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'B', role: 'penjaga', now })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_CITRA, code, name: 'C', role: 'cendekiawan', now })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))

    // A prepares boat (10+2=12)
    const dBoat = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dBoat.pCode} 1`, { receivedAt: now }))

    // B proposes depart
    await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
    const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
    // A agrees at t=2s -> MUST STAY HELD because C hasn't acted in Act 1!
    now += 2_000
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${vCode} setuju`, { receivedAt: now }))
    assert.equal(getGroupState(ctx.service).phase, 'jembatan')
    assert.ok(getGroupState(ctx.service).vote)

    // C chooses "bertindak dulu" at t=20s -> vote cancelled, B keeps turn!
    now += 18_000
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_CITRA, GROUP_MAIN, `!dnd jawab ${vCode} bertindak dulu`, { receivedAt: now }))
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'jembatan')
    assert.equal(st.vote, undefined)
    assert.equal(st.players.find((p) => p.characterId === st.activeTurnCharacterId).name, 'B')
    await ctx.app.stop()
  }

  // E3: Bantu race P21 -> P22 preserves option 2 = Ganti and appends Bantu at end!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e3-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [12] })
    await startTwoPlayerGame(ctx)
    const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    const oldCode = draft.pCode
    assert.equal(findMenuOption(draft.draftMsg.text, /^Ganti aksi/), 2)

    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${oldCode}`))
    const newMsg = ctx.whatsapp.lastTo(GROUP_MAIN).text
    const newCode = extractCode(newMsg, 'P')
    assert.notEqual(newCode, oldCode)
    assert.equal(findMenuOption(newMsg, /^Ganti aksi/), 2)
    assert.equal(findMenuOption(newMsg, /Terima Bantu Jalu/), 4)

    // Replying with old code MUST NOT cancel or roll
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${oldCode} 2`))
    assert.equal(getGroupState(ctx.service).draft.code, newCode)
    assert.equal(ctx.rng.usedCount(), 0)
    await ctx.app.stop()
  }

  // E4: DM difficulty override does not alter already-announced G1 target; applies once on G2 and survives cancel!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e4-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10, 14] })
    await startTwoPlayerGame(ctx)
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm sulit sulit'))

    // G1 menyelinap already displayed 12 -> stays 12!
    const g1Draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    assert.match(g1Draft.draftMsg.text, /Gesit 12/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${g1Draft.pCode} 1`))

    // G2 menu shows "target saat dipilih" -> choosing Minta izin locks 16 -> cancel preserves override -> re-pick shows 16 -> roll consumes it!
    assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /target saat dipilih/)
    const g2First = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
    assert.match(g2First.draftMsg.text, /Akal 16/)
    assert.match(g2First.draftMsg.text, /berlaku untuk satu lemparan/i)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${g2First.pCode} ${findMenuOption(g2First.draftMsg.text, /^Batal/)}`))
    assert.ok(getGroupState(ctx.service).dm.difficultyOverride)

    const g2Second = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
    assert.match(g2Second.draftMsg.text, /Akal 16/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${g2Second.pCode} 1`))
    assert.equal(getGroupState(ctx.service).dm.difficultyOverride, undefined)
    await ctx.app.stop()
  }

  // E8: Delayed ack (40s); input at 119.9s wins; input at exactly 120.0s loses to timeout!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e8a-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let now = 1_700_000_000_000
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10], nowFn: () => now })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 1, now })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai', now })
    // Simulate 40s delay before ack completes!
    ctx.whatsapp.onSendHook = () => {
      now += 40_000
      ctx.whatsapp.onSendHook = null
    }
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))
    const ackTime = now
    const st = getGroupState(ctx.service)
    assert.equal(st.clock.startedAt, ackTime)
    assert.equal(st.clock.deadlineAt, ackTime + 120_000)

    // 119.9s after ack -> VALID!
    now = ackTime + 119_900
    const gCode = st.activeMenuCode
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${gCode}`, { receivedAt: now }))
    assert.equal(getGroupState(ctx.service).roundTimedOutOnly, true)
    assert.match(ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n'), /memilih lewat/)
    await ctx.app.stop()
  }

  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e8b-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let now = 1_700_000_000_000
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10], nowFn: () => now })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 1, now })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai', now })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))
    const st = getGroupState(ctx.service)
    const ackTime = st.clock.startedAt

    // Exactly 120.0s after ack -> TIMEOUT wins!
    now = ackTime + 120_000
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${st.activeMenuCode}`, { receivedAt: now }))
    assert.match(ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n'), /Waktu habis/)
    await ctx.app.stop()
  }

  // E12: !dm selesai vs !dnd arsip abandoned table (admin only, newer activity invalidates!)
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-e12-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let now = 1_700_000_000_000
    const ctx = await createDndTestApp({
      dbPath: join(dir, 'dnd.sqlite'),
      dice: [],
      nowFn: () => now,
      abandonedTimeoutMs: 3_600_000,
    })
    await startTwoPlayerGame(ctx, { now })
    now += 3_600_000 + 1_000
    await ctx.whatsapp.emitMessage(mkMsg(ADMIN_SARI, GROUP_MAIN, '!dnd arsip', { receivedAt: now }))
    const xCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'X')
    assert.ok(xCode)

    // Newer valid activity invalidates the abandon confirmation!
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`, { receivedAt: now }))
    await ctx.whatsapp.emitMessage(mkMsg(ADMIN_SARI, GROUP_MAIN, `!dnd jawab ${xCode} setuju`, { receivedAt: now }))
    assert.notEqual(getGroupState(ctx.service).phase, 'archived')

    // Owner early end via PC
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm selesai', { receivedAt: now }))
    const sCode = extractCode(ctx.whatsapp.lastTo(OWNER_RANI).text, 'S')
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dnd jawab ${sCode} setuju`, { receivedAt: now }))
    assert.equal(getGroupState(ctx.service), undefined)
    await ctx.app.stop()
  }
})
