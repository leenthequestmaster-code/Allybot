import { test } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { utilityPlugin } from '../dist/framework/plugins/utility.js'
import { COMMAND_HELP_MAP } from '../dist/framework/command-help-registry.js'

const logger = pino({ level: 'silent' })

function fakeWhatsapp() {
  return {
    isConnected: true,
    userJid: 'bot@s.whatsapp.net',
    sent: [],
    onMessage() { return () => {} },
    onGroupParticipantUpdate() { return () => {} },
    onConnectionState() { return () => {} },
    async sendText(remoteJid, text) { this.sent.push({ remoteJid, text }) },
    async start() {},
    async close() {},
  }
}

function message(index, text, overrides = {}) {
  return {
    id: `utility-${index}`,
    remoteJid: '120363000000000001@g.us',
    senderJid: `628120000000${index}@s.whatsapp.net`,
    text,
    timestamp: Date.now(),
    fromMe: false,
    ...overrides,
  }
}

function createRegistry(whatsapp) {
  const events = new EventBus(logger)
  const services = new ServiceRegistry(logger)
  const config = { commandPrefix: '!', defaultCooldownMs: 0 }
  const registry = new CommandRegistry(config, logger, whatsapp, services, events, undefined, [])
  utilityPlugin.load?.({ logger, config, events, commands: registry, services })
  return registry
}

test('utility module split preserves canonical command registration parity', () => {
  const registry = createRegistry(fakeWhatsapp())
  assert.deepEqual(registry.list().map((command) => command.name), [
    'commands', 'searchcmd', 'about', 'version', 'support',
    'time', 'date', 'donasi', 'setdonasi', 'listdonatur', 'label', 'random', 'choose', 'flip', 'roll', 'truth', 'dare', 'rps', '8ball', 'potret', 'stikerchlona',
  ])
  assert.deepEqual(registry.get('dice')?.aliases, ['dice'])
  assert.deepEqual(registry.get('suit')?.aliases, ['suit'])
})

test('utility command index and search expose registered commands without hidden entries', async () => {
  const whatsapp = fakeWhatsapp()
  const registry = createRegistry(whatsapp)

  await registry.dispatch(message(4, '!commands'))
  assert.match(whatsapp.sent[0].text, /Command Allybot yang tersedia/)
  assert.match(whatsapp.sent[0].text, /!searchcmd/)

  await registry.dispatch(message(5, '!searchcmd random'))
  assert.match(whatsapp.sent[1].text, /!random/)
  assert.doesNotMatch(whatsapp.sent[1].text, /menu-reply/)
})

test('timezone utility validates input and returns bounded output', async () => {
  const whatsapp = fakeWhatsapp()
  const registry = createRegistry(whatsapp)

  await registry.dispatch(message(7, '!time Not/AZone'))
  assert.match(whatsapp.sent[0].text, /tidak dikenali/)
})

test('fun commands stay within bounded ranges and reject malformed dice', async () => {
  const whatsapp = fakeWhatsapp()
  const registry = createRegistry(whatsapp)

  await registry.dispatch(message(8, '!random 1 3'))
  assert.match(whatsapp.sent[0].text, /Angka acaknya: \*[1-3]\*/)

  await registry.dispatch(message(9, '!choose teh | kopi'))
  assert.match(whatsapp.sent[1].text, /Pilihanku: \*(teh|kopi)\*/)

  await registry.dispatch(message(10, '!roll 2d6'))
  assert.match(whatsapp.sent[2].text, /2d6/)

  await registry.dispatch(message(11, '!roll 99d999'))
  assert.match(whatsapp.sent[3].text, /Format:/)

  await registry.dispatch(message(12, '!8ball apakah aman?'))
  assert.match(whatsapp.sent[4].text, /apakah aman\?/)

  await registry.dispatch(message(13, '!truth'))
  assert.match(whatsapp.sent[5].text, /Truth:/)

  await registry.dispatch(message(14, '!dare'))
  assert.match(whatsapp.sent[6].text, /Dare:/)

  const challenger = '628120000001@s.whatsapp.net'
  const challenged = '628120000002@s.whatsapp.net'
  await registry.dispatch(message(15, '!rps challenge @pemain', {
    remoteJid: 'rps-group@g.us',
    senderJid: challenger,
    mentionedJids: [challenged],
  }))
  // The challenge is announced in the group and relayed to both players in PM.
  const challengeMessages = whatsapp.sent.slice(-3)
  assert.equal(challengeMessages.length, 3)
  assert.match(challengeMessages[0].text, /Tantangan Suit PvP/)
  assert.deepEqual(
    challengeMessages.slice(1).map((entry) => entry.remoteJid).sort(),
    [challenged, challenger].sort(),
  )

  await registry.dispatch(message(16, '!rps accept', {
    remoteJid: challenged,
    senderJid: challenged,
  }))
  assert.match(whatsapp.sent.at(-1).text, /Tantangan diterima/)

  await new Promise((resolve) => setTimeout(resolve, 1_600))
  await registry.dispatch(message(17, '!rps batu', {
    remoteJid: challenger,
    senderJid: challenger,
  }))
  assert.match(whatsapp.sent.at(-1).text, /Pilihan.*batu.*dicatat/)

  await registry.dispatch(message(18, '!rps laser', {
    remoteJid: challenged,
    senderJid: challenged,
  }))
  assert.match(whatsapp.sent.at(-1).text, /Format:/)
})


test('command-help-registry covers all 23 fun commands with valid metadata', () => {
  const funCommands = [
    'catur', 'review', 'leaderboardchess', 'elochess',
    'connect4', 'random', 'choose', 'tictactoe', 'dam', 'flip', 'roll', 'truth', 'dare', 'rps', '8ball',
    'wordle', 'lms', 'blackjack', 'uno', 'cashguns', 'ludo', 'werewolf', 'arcade',
  ]
  assert.equal(funCommands.length, 23)
  for (const name of funCommands) {
    const entry = COMMAND_HELP_MAP[name]
    assert.ok(entry, `missing COMMAND_HELP_MAP entry for fun command: ${name}`)
    assert.ok(entry.summary.trim().length > 0, `empty summary for ${name}`)
    assert.ok(entry.description.trim().length > 0, `empty description for ${name}`)
    assert.ok(entry.usage.trim().length > 0, `empty usage for ${name}`)
    assert.ok(Array.isArray(entry.examples) && entry.examples.length > 0, `missing examples for ${name}`)
    assert.ok(['Q', 'R', 'N', 'C'].includes(entry.type), `invalid type for ${name}: ${entry.type}`)
  }
})
