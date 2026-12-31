import pino from 'pino'
import { ApplicationFramework } from '../../dist/framework/application.js'
import { menuPlugin } from '../../dist/framework/plugins/menu.js'
import { createDndPlugin } from '../../dist/framework/plugins/dnd.js'
import { DndService } from '../../dist/services/dnd/service.js'

export const OWNER_RANI = '6281100000001@s.whatsapp.net'
export const PLAYER_DITA = '6281100000002@s.whatsapp.net'
export const PLAYER_BIMA = '6281100000003@s.whatsapp.net'
export const PLAYER_CITRA = '6281100000004@s.whatsapp.net'
export const OUTSIDER_EKO = '6281100000005@s.whatsapp.net'
export const ADMIN_SARI = '6281100000006@s.whatsapp.net'
export const GROUP_MAIN = '120363000000000101@g.us'
export const GROUP_OTHER = '120363000000000102@g.us'

export class FakeDndWhatsapp {
  isConnected = false
  userJid = '6281100000099@s.whatsapp.net'
  sent = []
  messageListeners = new Set()
  participantListeners = new Set()
  connectionListeners = new Set()
  groups = new Map()
  failPredicates = []
  onSendHook = null
  msgCounter = 0

  constructor(options = {}) {
    if (options.groups) {
      for (const [jid, meta] of Object.entries(options.groups)) {
        this.groups.set(jid, meta)
      }
    }
  }

  onMessage(listener) {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onGroupParticipantUpdate(listener) {
    this.participantListeners.add(listener)
    return () => this.participantListeners.delete(listener)
  }

  onConnectionState(listener) {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  setGroup(groupJid, participants) {
    this.groups.set(groupJid, {
      jid: groupJid,
      subject: 'Grup Uji D&D',
      participants,
    })
  }

  failNextWhen(predicate, errorCode = 'SEND_FAILED') {
    this.failPredicates.push({ predicate, errorCode })
  }

  async sendText(remoteJid, text, options) {
    for (let i = 0; i < this.failPredicates.length; i++) {
      const rule = this.failPredicates[i]
      if (rule.predicate(remoteJid, text)) {
        this.failPredicates.splice(i, 1)
        const err = new Error(rule.errorCode)
        err.code = rule.errorCode
        throw err
      }
    }
    if (this.onSendHook) {
      await this.onSendHook(remoteJid, text, options)
    }
    const id = `bot-msg-${++this.msgCounter}`
    this.sent.push({ id, remoteJid, text, options })
    return { id, remoteJid, fromMe: true }
  }

  async getGroupMetadata(groupJid) {
    const meta = this.groups.get(groupJid)
    if (!meta) throw new Error('group_not_found')
    return meta
  }

  async start() {
    this.isConnected = true
    await Promise.all([...this.connectionListeners].map((l) => l({ status: 'connected', at: Date.now() })))
  }

  async close() {
    this.isConnected = false
    await Promise.all([...this.connectionListeners].map((l) => l({ status: 'idle', at: Date.now() })))
  }

  async emitMessage(message) {
    for (const l of this.messageListeners) {
      await l(message)
    }
  }

  async emitParticipantUpdate(event) {
    for (const l of this.participantListeners) {
      await l(event)
    }
  }

  sentTo(jid) {
    return this.sent.filter((m) => m.remoteJid === jid)
  }

  lastTo(jid) {
    const list = this.sentTo(jid)
    return list[list.length - 1]
  }
}

export function createControlledRng(values) {
  const queue = [...values]
  let used = 0
  return {
    rollD20() {
      if (queue.length === 0) {
        throw new Error(`Unexpected extra dice roll after ${used} rolls`)
      }
      used += 1
      return queue.shift()
    },
    remaining() {
      return [...queue]
    },
    usedCount() {
      return used
    },
  }
}

let inMsgSeq = 0
export function mkMsg(senderJid, remoteJid, text, overrides = {}) {
  return {
    id: overrides.id ?? `in-${++inMsgSeq}`,
    senderJid,
    remoteJid,
    text,
    timestamp: overrides.timestamp ?? Date.now(),
    receivedAt: overrides.receivedAt ?? Date.now(),
    fromMe: false,
    ...overrides,
  }
}

export async function createDndTestApp({
  dbPath,
  dice = [],
  nowFn,
  aiAdapters,
  canInitiatePc = true,
  abandonedTimeoutMs,
  allowedGroupJids,
  beforeCommitHook,
  whatsapp: providedWhatsapp,
  groups,
  logger,
} = {}) {
  const silentLogger = logger ?? pino({ level: 'silent' })
  const rng = Array.isArray(dice) ? createControlledRng(dice) : dice
  const whatsapp = providedWhatsapp ?? new FakeDndWhatsapp({
    groups: groups ?? {
      [GROUP_MAIN]: {
        jid: GROUP_MAIN,
        subject: 'Grup Uji Utama',
        participants: [
          { jid: OWNER_RANI, role: 'superadmin' },
          { jid: PLAYER_DITA, role: 'member' },
          { jid: PLAYER_BIMA, role: 'member' },
          { jid: PLAYER_CITRA, role: 'member' },
          { jid: ADMIN_SARI, role: 'admin' },
        ],
      },
      [GROUP_OTHER]: {
        jid: GROUP_OTHER,
        subject: 'Grup Uji Lain',
        participants: [
          { jid: OWNER_RANI, role: 'admin' },
          { jid: PLAYER_DITA, role: 'member' },
          { jid: PLAYER_BIMA, role: 'member' },
        ],
      },
    },
  })
  const app = new ApplicationFramework(
    { commandPrefix: '!', defaultCooldownMs: 0, botOwnerJid: undefined },
    silentLogger,
    whatsapp,
  )
  const service = new DndService({
    databasePath: dbPath,
    botAccountId: 'primary',
    logger: silentLogger,
    whatsapp,
    clock: nowFn,
    rng,
    aiAdapters,
    canInitiatePc,
    abandonedTimeoutMs,
    allowedGroupJids,
    beforeCommitHook,
    enableAutoTimers: false,
  })
  app.registerService(service)
  app.registerPlugin(menuPlugin)
  app.registerPlugin(createDndPlugin(whatsapp, { service }))
  await app.start()
  return { app, whatsapp, service, rng }
}

export function extractDisplayCode(text) {
  const m = text.match(/\(([A-Z0-9]{2,5})\)/)
  return m?.[1]
}

export function extractCode(text, prefixLetter) {
  const re = new RegExp(`\\b(${prefixLetter}\\d+)\\b`)
  const m = text.match(re)
  return m?.[1]
}

export function findMenuOption(text, pattern) {
  for (const line of text.split('\n')) {
    const m = line.match(/^(\d+)\.\s+(.+)$/)
    if (m && pattern.test(m[2])) {
      return Number(m[1])
    }
  }
  return undefined
}

export function getGroupState(service, groupJid = GROUP_MAIN) {
  return service.storage.findActiveCampaignByGroup('primary', groupJid)
}

export function getCodeState(service, displayCode) {
  return service.storage.findActiveCampaignByCode('primary', displayCode)
}

export async function createAndOpenLobby(ctx, {
  owner = OWNER_RANI,
  group = GROUP_MAIN,
  title = 'Lonceng Kabut',
  maxPlayers = 3,
  mode = 'ketat',
  bounds = 'Tanpa kekerasan grafis',
  now,
} = {}) {
  await ctx.whatsapp.emitMessage(
    mkMsg(owner, owner, `!dnd create ${title} | ${maxPlayers} | ${mode} | ${bounds}`, { receivedAt: now }),
  )
  const createMsg = ctx.whatsapp.lastTo(owner)
  const code = extractDisplayCode(createMsg.text)
  if (!code) throw new Error(`Failed to extract display code from: ${createMsg.text}`)
  await ctx.whatsapp.emitMessage(mkMsg(owner, group, `!dnd start ${code}`, { receivedAt: now }))
  return code
}

export async function joinAndSaveCharacter(ctx, {
  playerJid,
  group = GROUP_MAIN,
  code,
  name,
  role,
  reason = 'lewati',
  now,
}) {
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, group, '!dnd join', { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, playerJid, `!dnd karakter ${code} ${name}`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, playerJid, `!dnd jawab ${code} ${role}`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, playerJid, `!dnd jawab ${code} ${reason}`, { receivedAt: now }))
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, playerJid, `!dnd jawab ${code} 1`, { receivedAt: now }))
}

export async function startTwoPlayerGame(ctx, {
  maxPlayers = 3,
  mikaReason = 'lewati',
  jaluReason = 'lewati',
  now,
} = {}) {
  const code = await createAndOpenLobby(ctx, { maxPlayers, now })
  await joinAndSaveCharacter(ctx, {
    playerJid: PLAYER_DITA,
    code,
    name: 'Mika',
    role: 'pengintai',
    reason: mikaReason,
    now,
  })
  await joinAndSaveCharacter(ctx, {
    playerJid: PLAYER_BIMA,
    code,
    name: 'Jalu',
    role: 'penjaga',
    reason: jaluReason,
    now,
  })
  await ctx.whatsapp.emitMessage(mkMsg(OWNER_RANI, GROUP_MAIN, '!dnd mulai', { receivedAt: now }))
  return code
}

export async function activateAbility(ctx, playerJid, menuCode, targetPattern) {
  const menuMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  const abNum = findMenuOption(menuMsg.text, /^Kemampuan:/)
  if (!abNum) throw new Error(`Ability option not found in menu:\n${menuMsg.text}`)
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, GROUP_MAIN, `!dnd aksi ${menuCode} ${abNum}`))
  const subMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  const aCode = extractCode(subMsg.text, 'A')
  const optNum = findMenuOption(subMsg.text, targetPattern)
  if (!aCode || !optNum) throw new Error(`Ability target not found in:\n${subMsg.text}`)
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, GROUP_MAIN, `!dnd jawab ${aCode} ${optNum}`))
}

export async function chooseMenuAndGetDraft(ctx, playerJid, pattern) {
  const menuMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  const gCode = extractCode(menuMsg.text, 'G')
  const num = findMenuOption(menuMsg.text, pattern)
  if (!gCode || !num) throw new Error(`Option matching ${pattern} not found in:\n${menuMsg.text}`)
  await ctx.whatsapp.emitMessage(mkMsg(playerJid, GROUP_MAIN, `!dnd aksi ${gCode} ${num}`))
  const draftMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  return { gCode, draftMsg, pCode: extractCode(draftMsg.text, 'P') }
}

export async function chooseMenuAction(ctx, playerJid, pattern, textOverride) {
  const menuMsg = ctx.whatsapp.lastTo(GROUP_MAIN)
  const gCode = extractCode(menuMsg.text, 'G')
  const num = findMenuOption(menuMsg.text, pattern)
  if (!gCode || !num) throw new Error(`Option matching ${pattern} not found in:\n${menuMsg.text}`)
  await ctx.whatsapp.emitMessage(
    mkMsg(playerJid, GROUP_MAIN, textOverride ?? `!dnd aksi ${gCode} ${num}`),
  )
  return gCode
}
