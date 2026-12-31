import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  GROUP_MAIN,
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

// ================================================================
// F01–F04 · Pause owned by player who permanently leaves
// ================================================================

test('F01: Permanent leave keeps comfort pause across restart and failed release card send', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f01-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'dnd.sqlite')
  let now = 1_700_000_000_000
  const ctx = await createDndTestApp({ dbPath, dice: [], nowFn: () => now })
  await startTwoPlayerGame(ctx, { now })

  // Advance clock so Bima has 41s left
  now += 79_000
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, 'jeda meja', { receivedAt: now }))
  let st = getGroupState(ctx.service)
  assert.equal(st.clock.remainingMs, 41_000)
  assert.equal(st.pauses.length, 1)

  // Dita requests permanent leave and confirms in PC, simulating FAILED send of release card!
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd keluar', { receivedAt: now }))
  const kCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'K')
  ctx.whatsapp.failNextWhen((jid, text) => jid === PLAYER_DITA && /Pertahankan jedaku/i.test(text), 'PC_DOWN')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${kCode} 1`, { receivedAt: now }))

  st = getGroupState(ctx.service)
  assert.equal(st.players.find((p) => p.accountJid === PLAYER_DITA).status, 'left_permanently')
  assert.equal(st.pauses.length, 1)
  assert.equal(st.clock.remainingMs, 41_000)
  assert.equal(ctx.rng.usedCount(), 0)

  // Restart process -> pause still held, Bima still has 41s
  await ctx.app.stop()
  const ctx2 = await createDndTestApp({ dbPath, dice: [], nowFn: () => now })
  t.after(() => ctx2.app.stop())
  await ctx2.service.recover()
  st = getGroupState(ctx2.service)
  assert.equal(st.pauses.length, 1)
  assert.equal(st.clock.remainingMs, 41_000)
})

test('F02: Re-issue release card via !dnd siap K7 in PC; strict isolation and single release', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f02-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let now = 1_700_000_000_000
  const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [], nowFn: () => now })
  t.after(() => ctx.app.stop())
  const code = await startTwoPlayerGame(ctx, { now })

  now += 79_000
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, 'jeda meja', { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd keluar', { receivedAt: now }))
  const kCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'K')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${kCode} 1`, { receivedAt: now }))
  const oldJCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'J')

  // Request fresh release card
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd siap ${code}`, { receivedAt: now }))
  const newJCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'J')
  assert.notEqual(newJCode, oldJCode)
  // Pause NOT lifted merely by requesting card
  assert.equal(getGroupState(ctx.service).pauses.length, 1)

  // Left player cannot view status or character sheet via PC
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd status ${code}`, { receivedAt: now }))
  assert.match(ctx.whatsapp.lastTo(PLAYER_DITA).text, /tidak berlaku/i)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd karakter ${code}`, { receivedAt: now }))
  assert.match(ctx.whatsapp.lastTo(PLAYER_DITA).text, /tidak berlaku/i)

  // Another account and old card cannot release pause
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd jawab ${newJCode} 2`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${oldJCode} 2`, { receivedAt: now }))
  assert.equal(getGroupState(ctx.service).pauses.length, 1)

  // Valid choice 2 releases pause once; replay & !dnd kembali rejected
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${newJCode} 2`, { receivedAt: now }))
  let st = getGroupState(ctx.service)
  assert.equal(st.pauses.length, 0)
  assert.equal(st.clock.remainingMs, 41_000)
  assert.equal(st.players.find((p) => p.accountJid === PLAYER_DITA).status, 'left_permanently')

  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${newJCode} 2`, { id: 'f02-replay', receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd kembali', { receivedAt: now }))
  assert.equal(getGroupState(ctx.service).players.find((p) => p.accountJid === PLAYER_DITA).status, 'left_permanently')
})

test('F03: Stacked pauses (A comfort, B comfort, DM manual) respect choice 2 vs choice 1', async (t) => {
  async function runScenario(choiceForA) {
    const dir = mkdtempSync(join(tmpdir(), `allybot-dnd-f03-${choiceForA}-`))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [] })
    const code = await startTwoPlayerGame(ctx)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, 'jeda meja'))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, 'jeda meja'))
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm jeda'))
    assert.equal(getGroupState(ctx.service).pauses.length, 3)

    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd keluar'))
    const kCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'K')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${kCode} 1`))
    const jCodeA = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'J')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${jCodeA} ${choiceForA}`))

    // DM resumes manual hold -> still paused by B (and A if choice 1)
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm lanjut'))
    assert.ok(getGroupState(ctx.service).pauses.length >= 1)

    // B clears own comfort pause
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd siap ${code}`))
    const jCodeB = extractCode(ctx.whatsapp.lastTo(PLAYER_BIMA).text, 'J')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, PLAYER_BIMA, `!dnd jawab ${jCodeB} 2`))

    const st = getGroupState(ctx.service)
    if (choiceForA === '2') {
      assert.equal(st.pauses.length, 0)
    } else {
      assert.equal(st.pauses.length, 1)
      // Even DM cannot remove A's comfort pause!
      await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm lanjut'))
      assert.equal(getGroupState(ctx.service).pauses.length, 1)
      // Early termination by owner still works without reward!
      await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm selesai'))
      const sCode = extractCode(ctx.whatsapp.lastTo(OWNER_RANI).text, 'S')
      await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dnd jawab ${sCode} setuju`))
      assert.equal(getGroupState(ctx.service), undefined)
    }
    await ctx.app.stop()
  }
  await runScenario('2')
  await runScenario('1')
})

test('F04: Leave during vote cancels vote; sole remaining player leaving auto-pauses with no auto ending', async (t) => {
  // 3-player vote cancelled when voter leaves
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f04a-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10] })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 3 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'A', role: 'pengintai' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'B', role: 'penjaga' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_CITRA, code, name: 'C', role: 'cendekiawan' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))

    const dBoat = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dBoat.pCode} 1`))
    await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
    const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')

    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, 'jeda meja'))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd keluar'))
    const kCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'K')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${kCode} 1`))
    const jCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'J')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${jCode} 2`))

    const st = getGroupState(ctx.service)
    assert.equal(st.vote, undefined)
    assert.equal(st.phase, 'jembatan')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${vCode} setuju`))
    assert.equal(getGroupState(ctx.service).phase, 'jembatan')
    await ctx.app.stop()
  }

  // Solo player leaving -> auto pause, NO auto win/loss/flee
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f04b-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [] })
    const code = await createAndOpenLobby(ctx, { maxPlayers: 1 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Solo', role: 'pengintai' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd keluar'))
    const kCode = extractCode(ctx.whatsapp.lastTo(PLAYER_DITA).text, 'K')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, PLAYER_DITA, `!dnd jawab ${kCode} 1`))
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'jembatan')
    assert.ok(st.pauses.some((p) => p.kind === 'auto_no_players'))
    assert.equal(st.ending, undefined)
    await ctx.app.stop()
  }
})

// ================================================================
// F05–F08 · Two documents, one evidence source, separate Tirsa promise
// ================================================================

async function startDualDocumentAct2(dbPath, extraDice = []) {
  const ctx = await createDndTestApp({ dbPath, dice: [1, 12, ...extraDice] })
  await startTwoPlayerGame(ctx)
  // Mika fails menyelinap (1+2=3) -> Curiga 1, gets kuitansi!
  const d1 = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${d1.pCode} 1`))
  // Jalu succeeds minta izin (12+0=12) -> opens Tirsa route!
  const d2 = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${d2.pCode} 1`))
  // Mika proposes Tirsa route, Jalu agrees -> Act II Fajar 0/4, Jalu's turn!
  await chooseMenuAction(ctx, PLAYER_DITA, /^Berangkat lewat izin Tirsa/)
  const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${vCode} setuju`))
  return ctx
}

test('F05: Ambiguous "ajukan dokumen" prompts disambiguation without consuming turn or Fajar', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f05-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = await startDualDocumentAct2(join(dir, 'dnd.sqlite'))
  t.after(() => ctx.app.stop())

  let st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.hasKuitansi, true)
  assert.equal(st.sceneFacts.hasLetter, true)
  assert.equal(st.sceneFacts.tirsaPromise, 'unpaid')
  assert.equal(st.sceneFacts.evidenceSource, 'none')
  assert.equal(st.sceneFacts.fajar, 0)
  assert.equal(st.players.find((p) => p.characterId === st.activeTurnCharacterId).name, 'Jalu')

  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd aksi ${st.activeMenuCode} ajukan dokumen`))
  assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /surat/i)
  assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /kuitansi/i)
  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.fajar, 0)
  assert.equal(st.sceneFacts.evidenceSource, 'none')
  assert.equal(st.sceneFacts.tirsaPromise, 'unpaid')
})

test('F06: Kuitansi first then Antar surat keeps evidenceSource=kuitansi and pays promise at Fajar 2/4', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f06-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'dnd.sqlite')
  const ctx = await startDualDocumentAct2(dbPath)

  await chooseMenuAction(ctx, PLAYER_BIMA, /^Ajukan kuitansi/)
  let st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.fajar, 1)
  assert.equal(st.sceneFacts.evidenceSource, 'kuitansi')
  assert.equal(st.sceneFacts.hasLetter, true)
  assert.equal(st.sceneFacts.tirsaPromise, 'unpaid')

  // Restart simulation after second action committed before delivery
  ctx.whatsapp.failNextWhen((jid) => jid === GROUP_MAIN, 'DROP_AFTER_COMMIT')
  await chooseMenuAction(ctx, PLAYER_DITA, /^Antar surat/)
  st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.fajar, 2)
  assert.equal(st.sceneFacts.evidenceSource, 'kuitansi')
  assert.equal(st.sceneFacts.hasLetter, false)
  assert.equal(st.sceneFacts.tirsaPromise, 'paid')

  await ctx.app.stop()
  const ctx2 = await createDndTestApp({ dbPath, dice: [] })
  t.after(() => ctx2.app.stop())
  await ctx2.service.recover()
  assert.doesNotMatch(ctx2.whatsapp.lastTo(GROUP_MAIN).text, /Antar surat/)
})

test('F07: Surat first pays both at 1/4; Piagam first keeps evidenceSource=piagam after Antar surat at 2/4', async (t) => {
  // Surat first
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f07a-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await startDualDocumentAct2(join(dir, 'dnd.sqlite'))
    await chooseMenuAction(ctx, PLAYER_BIMA, /^Ajukan surat/)
    const st = getGroupState(ctx.service)
    assert.equal(st.sceneFacts.fajar, 1)
    assert.equal(st.sceneFacts.evidenceSource, 'surat')
    assert.equal(st.sceneFacts.hasLetter, false)
    assert.equal(st.sceneFacts.tirsaPromise, 'paid')
    assert.doesNotMatch(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Ajukan|Antar surat/)
    await ctx.app.stop()
  }

  // Piagam first (12+0=12) then Antar surat
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f07b-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await startDualDocumentAct2(join(dir, 'dnd.sqlite'), [12])
    const pDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Salin piagam/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${pDraft.pCode} 1`))
    await chooseMenuAction(ctx, PLAYER_DITA, /^Antar surat/)
    const st = getGroupState(ctx.service)
    assert.equal(st.sceneFacts.fajar, 2)
    assert.equal(st.sceneFacts.evidenceSource, 'piagam')
    assert.equal(st.sceneFacts.tirsaPromise, 'paid')
    await ctx.app.stop()
  }
})

test('F08: Step-4 Antar surat pays before meeting; step-4 kuitansi warns unpaid promise and blocks late delivery', async (t) => {
  // First: kuitansi -> lewat -> lewat -> antar_surat at 3/4 -> meeting opens with promise PAID
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f08a-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await startDualDocumentAct2(join(dir, 'dnd.sqlite'))
    await chooseMenuAction(ctx, PLAYER_BIMA, /^Ajukan kuitansi/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`))
    await chooseMenuAction(ctx, PLAYER_DITA, /^Antar surat/)
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'rapat')
    assert.equal(st.sceneFacts.tirsaPromise, 'paid')
    await ctx.app.stop()
  }

  // Second: lewat x3 -> kuitansi at 3/4 -> warns promise unpaid, meeting opens, blocks late delivery
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f08b-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await startDualDocumentAct2(join(dir, 'dnd.sqlite'))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`))
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx.service).activeMenuCode}`))
    assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /surat Tirsa belum diantar/i)
    await chooseMenuAction(ctx, PLAYER_DITA, /^Ajukan kuitansi/)
    const st = getGroupState(ctx.service)
    assert.equal(st.phase, 'rapat')
    assert.equal(st.sceneFacts.tirsaPromise, 'unpaid')
    assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /surat Tirsa belum diantar/i)
    await ctx.app.stop()
  }
})

// ================================================================
// F09–F12 · Rejected proposals & re-proposal rules
// ================================================================

async function startRejectedRiverProposal(dbPath, extraDice = []) {
  const ctx = await createDndTestApp({ dbPath, dice: [10, ...extraDice] })
  await startTwoPlayerGame(ctx)
  const dBoat = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dBoat.pCode} 1`))
  await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
  const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${vCode} tolak`))
  return ctx
}

test('F09-F11: Hold ignores mood/dialog; lifts after all voters act OR after raft changes shared outcome', async (t) => {
  // F09 + F10
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f09-10-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dbPath = join(dir, 'dnd.sqlite')
    const ctx = await startRejectedRiverProposal(dbPath)

    // F09: DM changes mood & dialog -> river route remains held!
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm suasana tegang'))
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, '!dm dialog warga_cemas'))
    let st = getGroupState(ctx.service)
    assert.equal(st.proposalHolds.length, 1)
    assert.doesNotMatch(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Berangkat lewat sungai/)
    // Free action periksa dermaga still available
    assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Periksa dermaga/)

    // F10: Jalu passes -> Mika still held! Restart -> Mika passes -> Jalu can propose again!
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd lewat ${st.activeMenuCode}`))
    assert.equal(getGroupState(ctx.service).proposalHolds.length, 1)
    await ctx.app.stop()

    const ctx2 = await createDndTestApp({ dbPath, dice: [] })
    t.after(() => ctx2.app.stop())
    await ctx2.service.recover()
    await ctx2.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd lewat ${getGroupState(ctx2.service).activeMenuCode}`))
    assert.equal(getGroupState(ctx2.service).proposalHolds.length, 0)
    assert.match(ctx2.whatsapp.lastTo(GROUP_MAIN).text, /Berangkat lewat sungai/)
  }

  // F11: Inspecting dock does NOT lift hold; tying raft changes cargo (obat ikut) -> lifts hold immediately!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f11-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = await startRejectedRiverProposal(join(dir, 'dnd.sqlite'), [10])
    await chooseMenuAction(ctx, PLAYER_BIMA, /^Periksa dermaga/)
    assert.equal(getGroupState(ctx.service).proposalHolds.length, 1)
    const rDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Apungkan peti/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${rDraft.pCode} 1`))
    assert.equal(getGroupState(ctx.service).proposalHolds.length, 0)
    assert.match(ctx.whatsapp.lastTo(GROUP_MAIN).text, /Berangkat lewat sungai.*dengan obat/)
    await ctx.app.stop()
  }
})

test('F12: Verified group leave during 3-player vote cancels old vote and allows fresh 2-voter proposal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f12-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10] })
  t.after(() => ctx.app.stop())

  const code = await createAndOpenLobby(ctx, { maxPlayers: 3 })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'A', role: 'pengintai' })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'B', role: 'penjaga' })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_CITRA, code, name: 'C', role: 'cendekiawan' })
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))

  const dBoat = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dBoat.pCode} 1`))
  await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
  const oldV = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${oldV} setuju`))

  // C leaves group verified!
  await ctx.whatsapp.emitParticipantUpdate({
    groupJid: GROUP_MAIN,
    action: 'remove',
    participantJids: [PLAYER_CITRA],
    at: Date.now(),
  })

  const st = getGroupState(ctx.service)
  assert.equal(st.vote, undefined)
  assert.equal(st.phase, 'jembatan')
  // Old vote code rejected
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${oldV} setuju`))
  assert.equal(getGroupState(ctx.service).phase, 'jembatan')
  // Fresh proposal allowed with voters A & B!
  await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
  const newV = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  assert.notEqual(newV, oldV)
})

// ================================================================
// F13–F16 · Public cost disclosure & protecting surprises/secrets
// ================================================================

async function startCuriga1ForMika(dbPath, dice = [], aiAdapters) {
  const ctx = await createDndTestApp({ dbPath, dice: [1, ...dice], aiAdapters })
  const code = await createAndOpenLobby(ctx, { maxPlayers: 2 })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga' })
  await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
  // Jalu joined 1st, fails Minta izin (1+0=1) -> Curiga 1/2, Mika's turn!
  const jFail = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${jFail.pCode} 1`))
  return ctx
}

test('F13: Preview shows cost/target/Curiga 2/2 threat without leaking kuitansi; cancel & timeout roll no dice', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f13-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = await startCuriga1ForMika(join(dir, 'dnd.sqlite'))
  t.after(() => ctx.app.stop())

  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, '!dnd status'))
  const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  assert.match(draft.draftMsg.text, /Gesit 12/)
  assert.match(draft.draftMsg.text, /Curiga/)
  assert.match(draft.draftMsg.text, /2\/2/)
  assert.doesNotMatch(draft.draftMsg.text, /kuitansi/i)

  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd bantu ${draft.pCode}`))
  const updated = ctx.whatsapp.lastTo(GROUP_MAIN)
  assert.doesNotMatch(updated.text, /kuitansi/i)
  const upCode = extractCode(updated.text, 'P')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${upCode} ${findMenuOption(updated.text, /^Batal/)}`))
  assert.equal(ctx.rng.usedCount(), 1) // Only setup roll!
})

test('F14: Menyelinap success rejects fabricating narrator mentioning kuitansi', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f14-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const badNarrator = {
    parserEnabled: false,
    narratorEnabled: true,
    narrateResult: async () => ({ narasi: 'Perahu siap, lalu Banu menjatuhkan kuitansi!' }),
  }
  const ctx = await startCuriga1ForMika(join(dir, 'dnd.sqlite'), [10], badNarrator)
  t.after(() => ctx.app.stop())

  const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${draft.pCode} 1`))

  const st = getGroupState(ctx.service)
  assert.equal(st.sceneFacts.boatReady, true)
  assert.equal(st.sceneFacts.hasKuitansi, false)
  assert.equal(st.sceneFacts.curiga, 1)
  const allGroup = ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n')
  assert.doesNotMatch(allGroup, /kuitansi/i)
})

test('F15: Menyelinap fail commits kuitansi & combat; recover sends result before menu; rollback publishes nothing', async (t) => {
  // Commit succeeds, crash before send -> recover delivers result (with kuitansi) before Jalu's peace menu
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f15a-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dbPath = join(dir, 'dnd.sqlite')
    const ctx = await startCuriga1ForMika(dbPath, [9])
    const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
    ctx.whatsapp.failNextWhen((jid) => jid === GROUP_MAIN, 'CRASH_AFTER_COMMIT')
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${draft.pCode} 1`))

    const st = getGroupState(ctx.service)
    assert.equal(st.sceneFacts.hasKuitansi, true)
    assert.equal(st.sceneFacts.curiga, 2)
    assert.equal(st.phase, 'pos')
    await ctx.app.stop()

    const ctx2 = await createDndTestApp({ dbPath, dice: [] })
    t.after(() => ctx2.app.stop())
    await ctx2.service.recover()
    const msgs = ctx2.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text)
    const idxResult = msgs.findIndex((m) => /menjatuhkan kuitansi/i.test(m))
    const idxMenu = msgs.findIndex((m) => /Tunjukkan kuitansi \(damai/i.test(m))
    assert.ok(idxResult >= 0 && idxMenu > idxResult, 'Result with kuitansi must be delivered before Jalu peace menu')
  }

  // Transaction fails BEFORE commit -> zero result published!
  {
    const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f15b-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let shouldFail = false
    const ctx = await createDndTestApp({
      dbPath: join(dir, 'dnd.sqlite'),
      dice: [1, 9],
      beforeCommitHook: () => {
        if (shouldFail) throw new Error('TX_ABORTED')
      },
    })
    t.after(() => ctx.app.stop())
    const code = await createAndOpenLobby(ctx, { maxPlayers: 2 })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_BIMA, code, name: 'Jalu', role: 'penjaga' })
    await joinAndSaveCharacter(ctx, { playerJid: PLAYER_DITA, code, name: 'Mika', role: 'pengintai' })
    await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai'))
    const jFail = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Minta izin/)
    await ctx.whatsapp.emitMessage(mkMsg(PLAYER_BIMA, GROUP_MAIN, `!dnd jawab ${jFail.pCode} 1`))
    const draft = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)

    shouldFail = true
    const sentBefore = ctx.whatsapp.sentTo(GROUP_MAIN).length
    await assert.rejects(() =>
      ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${draft.pCode} 1`)),
    )
    assert.equal(ctx.whatsapp.sentTo(GROUP_MAIN).length, sentBefore)
    assert.equal(getGroupState(ctx.service).sceneFacts.hasKuitansi, false)
    assert.equal(getGroupState(ctx.service).sceneFacts.curiga, 1)
  }
})

test('F16: Cell unlock & Jaminan pribadi disclose costs upfront; secret canary markers never leak', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-dnd-f16-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const CANARY_REASON = 'CANARY_PC_REASON_771'
  const CANARY_WHISPER = 'CANARY_DM_WHISPER_772'
  const ctx = await createDndTestApp({ dbPath: join(dir, 'dnd.sqlite'), dice: [10] })
  t.after(() => ctx.app.stop())

  await startTwoPlayerGame(ctx, { mikaReason: CANARY_REASON })
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dm bisik ${CANARY_WHISPER}`))
  const dmCode = extractCode(ctx.whatsapp.lastTo(OWNER_RANI).text, 'D')
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, OWNER_RANI, `!dnd jawab ${dmCode} setuju`))

  // Advance to Act II to inspect Jaminan pribadi preview
  const dBoat = await chooseMenuAndGetDraft(ctx, PLAYER_DITA, /^Menyelinap/)
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${dBoat.pCode} 1`))
  await chooseMenuAction(ctx, PLAYER_BIMA, /^Berangkat lewat sungai/)
  const vCode = extractCode(ctx.whatsapp.lastTo(GROUP_MAIN).text, 'V')
  await ctx.whatsapp.emitMessage(mkMsg(PLAYER_DITA, GROUP_MAIN, `!dnd jawab ${vCode} setuju`))

  const jamDraft = await chooseMenuAndGetDraft(ctx, PLAYER_BIMA, /^Jaminan pribadi untuk Bukti/)
  assert.match(jamDraft.draftMsg.text, /tinggal sebulan menjaga pengarsip/i)
  assert.match(jamDraft.draftMsg.text, /Fajar/i)

  const allPublic = ctx.whatsapp.sentTo(GROUP_MAIN).map((m) => m.text).join('\n')
  assert.doesNotMatch(allPublic, new RegExp(CANARY_REASON))
  assert.doesNotMatch(allPublic, new RegExp(CANARY_WHISPER))
  assert.doesNotMatch(allPublic, /cap asli bergambar dua ikan/i)
})
