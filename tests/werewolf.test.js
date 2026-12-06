import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  WerewolfEngine,
  WEREWOLF_BANNERS,
  allocateWerewolfRoles,
} from '../dist/services/arcade/werewolf.js'
import { ArcadeService } from '../dist/services/arcade/arcade-service.js'
import { createArcadePlugin, isArcadeMoveOrDm } from '../dist/framework/plugins/arcade.js'

const GROUP = '120363999000111@g.us'
const P = [
  { jid: '62811100001@s.whatsapp.net', name: 'Raka', joinedAt: 1000 },
  { jid: '62811100002@s.whatsapp.net', name: 'Selene', joinedAt: 1001 },
  { jid: '62811100003@s.whatsapp.net', name: 'Vexen', joinedAt: 1002 },
  { jid: '62811100004@s.whatsapp.net', name: 'Nadia', joinedAt: 1003 },
  { jid: '62811100005@s.whatsapp.net', name: 'Kaelen', joinedAt: 1004 },
  { jid: '62811100006@s.whatsapp.net', name: 'Arion', joinedAt: 1005 },
  { jid: '62811100007@s.whatsapp.net', name: 'Lira', joinedAt: 1006 },
  { jid: '62811100008@s.whatsapp.net', name: 'Damar', joinedAt: 1007 },
]

function startEngineGame(engine, playerCount = 5, seed = 42) {
  let state = engine.createInitialState({
    gameId: 'WW-TEST-1',
    groupJid: GROUP,
    host: P[0],
    customConfig: { seed },
  })
  for (let i = 1; i < playerCount; i++) {
    const joined = engine.processAction(state, {
      type: 'JOIN',
      playerJid: P[i].jid,
      payload: { playerName: P[i].name },
    })
    assert.equal(joined.success, true)
    state = joined.state
  }
  const started = engine.processAction(state, {
    type: 'START',
    playerJid: P[0].jid,
  })
  assert.equal(started.success, true)
  return started
}

test('allocateWerewolfRoles scales wolf count cleanly across player counts', () => {
  const r4 = allocateWerewolfRoles(4, 101).roles
  assert.equal(r4.filter((r) => r === 'werewolf').length, 1)
  assert.equal(r4.filter((r) => r === 'seer').length, 1)
  assert.equal(r4.filter((r) => r === 'guardian').length, 1)
  assert.equal(r4.filter((r) => r === 'villager').length, 1)

  const r8 = allocateWerewolfRoles(8, 202).roles
  assert.equal(r8.filter((r) => r === 'werewolf').length, 2)
  assert.equal(r8.filter((r) => r === 'seer').length, 1)
  assert.equal(r8.filter((r) => r === 'guardian').length, 1)
  assert.equal(r8.filter((r) => r === 'villager').length, 4)

  const r12 = allocateWerewolfRoles(12, 303).roles
  assert.equal(r12.filter((r) => r === 'werewolf').length, 3)
})

test('full classic round: role DMs + Guardian save + Seer reveal + daytime lynch -> Villagers Win', () => {
  const engine = new WerewolfEngine()
  const started = startEngineGame(engine, 5, 1337)
  let state = started.state

  assert.equal(state.status, 'night')
  assert.equal(state.day, 1)
  assert.equal(started.bannerAsset, WEREWOLF_BANNERS.night)
  assert.equal(started.directMessages?.length, 5)

  const wolf = state.players.find((p) => p.role === 'werewolf')
  const seer = state.players.find((p) => p.role === 'seer')
  const guard = state.players.find((p) => p.role === 'guardian')
  const villager = state.players.find((p) => p.role === 'villager')
  assert.ok(wolf && seer && guard && villager)

  // Verify role DM image assets
  const wolfDm = started.directMessages.find((d) => d.recipientJid === wolf.jid)
  const seerDm = started.directMessages.find((d) => d.recipientJid === seer.jid)
  assert.equal(wolfDm?.imageAsset, WEREWOLF_BANNERS.roles.werewolf)
  assert.equal(seerDm?.imageAsset, WEREWOLF_BANNERS.roles.seer)

  // Night 1: Wolf targets villager, Guardian saves same villager, Seer inspects wolf
  const rWolf = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  })
  assert.equal(rWolf.success, true)
  assert.equal(rWolf.broadcastMessage, '') // no spoiler in group
  state = rWolf.state

  const rGuard = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  })
  assert.equal(rGuard.success, true)
  assert.equal(rGuard.broadcastMessage, '')
  state = rGuard.state

  // Final night actor triggers immediate dawn resolution
  const rSeer = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { targetNumber: wolf.seat },
  })
  assert.equal(rSeer.success, true)
  state = rSeer.state
  assert.equal(state.status, 'day_discussion')
  assert.equal(rSeer.bannerAsset, WEREWOLF_BANNERS.dawn) // saved!
  assert.equal(state.players.find((p) => p.jid === villager.jid)?.isEliminated, false)
  // Seer received inspection DM identifying werewolf
  const inspectDm = rSeer.directMessages?.find(
    (d) => d.recipientJid === seer.jid && d.text.includes('WEREWOLF'),
  )
  assert.ok(inspectDm)

  // Open voting and lynch the werewolf -> Villagers Win!
  const opened = engine.processAction(state, { type: 'OPEN_VOTE', playerJid: P[0].jid })
  assert.equal(opened.success, true)
  state = opened.state
  assert.equal(state.status, 'day_vote')

  let lastVoteRes = null
  for (const pl of state.players) {
    lastVoteRes = engine.processAction(state, {
      type: 'VOTE',
      playerJid: pl.jid,
      payload: { targetNumber: pl.jid === wolf.jid ? villager.seat : wolf.seat },
    })
    assert.equal(lastVoteRes.success, true)
    state = lastVoteRes.state
  }

  assert.equal(lastVoteRes.isGameOver, true)
  assert.equal(state.status, 'finished')
  assert.equal(state.winnerFaction, 'villagers')
  assert.equal(lastVoteRes.bannerAsset, WEREWOLF_BANNERS.winVillagers)
  assert.equal(lastVoteRes.winnerJids?.includes(wolf.jid), false)
  assert.equal(lastVoteRes.winnerJids?.length, 4)
})

test('night kill + guardian consecutive-night restriction + Werewolves Win condition', () => {
  const engine = new WerewolfEngine()
  const started = startEngineGame(engine, 4, 77)
  let state = started.state

  const wolf = state.players.find((p) => p.role === 'werewolf')
  const seer = state.players.find((p) => p.role === 'seer')
  const guard = state.players.find((p) => p.role === 'guardian')
  const villager = state.players.find((p) => p.role === 'villager')

  // Night 1: Wolf kills villager, Guardian protects seer, Seer skips
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: villager.seat },
  }).state
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  }).state
  const dawn = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: seer.jid,
    isDirectMessage: true,
    payload: { skip: true },
  })
  assert.equal(dawn.bannerAsset, WEREWOLF_BANNERS.kill)
  state = dawn.state
  assert.equal(state.players.find((p) => p.jid === villager.jid)?.isEliminated, true)
  assert.equal(state.status, 'day_discussion')

  // Day 1 timeout -> opens day_vote; Day 1 vote timeout (0 votes) -> tie/skip -> Night 2
  const voteOpen = engine.handleTurnTimeout(state)
  assert.equal(voteOpen.state.status, 'day_vote')
  const night2 = engine.handleTurnTimeout(voteOpen.state)
  assert.equal(night2.state.status, 'night')
  assert.equal(night2.state.day, 2)
  assert.equal(night2.bannerAsset, WEREWOLF_BANNERS.night)
  state = night2.state

  // Guardian cannot protect Seer twice in a row!
  const blockedGuard = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: guard.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  })
  assert.equal(blockedGuard.success, false)

  // Night 2: Wolf kills Seer -> 1 wolf vs 1 guardian alive -> Werewolves Win!
  state = engine.processAction(state, {
    type: 'NIGHT_ACTION',
    playerJid: wolf.jid,
    isDirectMessage: true,
    payload: { targetNumber: seer.seat },
  }).state
  const night2End = engine.handleTurnTimeout(state)
  assert.equal(night2End.isGameOver, true)
  assert.equal(night2End.state.winnerFaction, 'werewolves')
  assert.equal(night2End.bannerAsset, WEREWOLF_BANNERS.winWerewolves)
  assert.deepEqual(night2End.winnerJids, [wolf.jid])
})

test('ArcadeService resolves LID <-> phone aliases for Werewolf secret DMs and skips Satori render', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-ww-'))
  try {
    const lidJid = '268848477552831@lid'
    const phoneJid = '62811100001@s.whatsapp.net'

    const svc = new ArcadeService({
      dbPath: join(dir, 'arcade.sqlite'),
      enableAutoTimers: false,
    })
    svc.setIdentityAliasResolver((jid) => {
      if (jid === lidJid || jid === phoneJid) return [lidJid, phoneJid]
      return [jid]
    })

    const startOut = await svc.startGame({
      groupJid: GROUP,
      gameType: 'werewolf',
      hostJid: phoneJid,
      hostName: 'Raka',
      customConfig: { seed: 99 },
    })
    assert.equal(startOut.handled, true)
    assert.equal(startOut.boardPng, undefined) // no Satori slop!
    assert.equal(startOut.result.bannerAsset, WEREWOLF_BANNERS.start)

    for (let i = 1; i < 5; i++) {
      await svc.dispatchAction({
        groupJid: GROUP,
        action: { type: 'JOIN', playerJid: P[i].jid, payload: { playerName: P[i].name } },
      })
    }

    const begun = await svc.dispatchAction({
      groupJid: GROUP,
      action: { type: 'START', playerJid: phoneJid },
    })
    assert.equal(begun.result.success, true)
    assert.equal(begun.boardPng, undefined)

    // Verify LID alias finds the active DM session
    const dmSession = svc.getActiveSessionForPlayerDm(lidJid)
    assert.ok(dmSession)
    assert.equal(dmSession.gameType, 'werewolf')
    assert.equal(
      isArcadeMoveOrDm(svc, {
        remoteJid: lidJid,
        senderJid: lidJid,
        text: '2',
        isDirectMessage: true,
      }),
      true,
    )

    // Ensure Werewolf actor can submit DM action via LID alias or phone JID
    const actor = begun.result.state.players.find(
      (p) => p.role === 'werewolf' || p.role === 'seer' || p.role === 'guardian',
    )
    const senderForDm = actor.jid === phoneJid ? lidJid : actor.jid
    const dmOut = await svc.dispatchDirectMessageAction({
      senderJid: senderForDm,
      text: 'skip',
    })
    assert.equal(dmOut.handled, true)
    assert.equal(dmOut.result.success, true)
    assert.equal(dmOut.result.broadcastMessage, '')
    assert.equal(dmOut.result.directMessages?.length, 1)

    // Verify plugin registers werewolf command cleanly
    const registered = []
    const plugin = createArcadePlugin(
      { isConnected: true, onMessage: () => () => {}, onGroupParticipantUpdate: () => () => {}, onConnectionState: () => () => {}, sendText: async () => {} },
      { service: svc },
    )
    await plugin.load({
      commands: { register: (def) => registered.push(def) },
      events: { on: () => {} },
      services: { has: () => false, get: () => undefined },
      config: { commandPrefix: '!' },
    })
    const wwCmd = registered.find((c) => c.name === 'werewolf')
    assert.ok(wwCmd)
    assert.ok(wwCmd.aliases?.includes('ww'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
