/**
 * Unit tests untuk UserStickerSettingsService (toggle !autocrop per-user).
 *
 * Mock-free kecuali gatekeeper (stub registry): SQLite asli di temp dir.
 * Covered:
 * 1. Default ON untuk user yang belum pernah set (termasuk sender kosong).
 * 2. set off/on tersimpan dan terbaca kembali; persisten antar instance.
 * 3. Isolasi dua user.
 * 4. Alias-aware LID<->telepon via gatekeeper: set lewat nomor, baca lewat
 *    LID (dan sebaliknya) mengenai baris yang sama; kanonik = nomor telepon.
 * 5. Tanpa gatekeeper: JID polos (angka saja) dibaca sebagai nomor yang sama.
 * 6. DB segar tanpa tabel user_identities: tidak throw, default ON.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test, afterEach } from 'vitest'
import pino from 'pino'
import { UserStickerSettingsService } from '../src/services/user-sticker-settings-service.js'
import type { FrameworkConfig, ServiceRegistryLike } from '../src/framework/contracts.js'

const logger = pino({ level: 'silent' })
const PHONE = '6281200000001@s.whatsapp.net'
const PHONE_2 = '6281200000002@s.whatsapp.net'
const LID = '123456789012345@lid'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function makeService() {
  const dir = mkdtempSync(join(tmpdir(), 'allybot-autocrop-'))
  dirs.push(dir)
  const dbPath = join(dir, 'test.sqlite')
  return { dir, dbPath, service: new UserStickerSettingsService(dbPath, logger) }
}

function gatekeeperRegistry(): ServiceRegistryLike {
  const gatekeeper = {
    name: 'gatekeeper',
    getIdentityAliases: (jid?: string) => (jid === LID ? [LID, PHONE] : [jid ?? '']),
  }
  return {
    has: (name: string) => name === 'gatekeeper',
    get: () => gatekeeper,
    register: () => {},
    list: () => ['gatekeeper'],
    initialize: async () => {},
    shutdown: async () => {},
  } as unknown as ServiceRegistryLike
}

describe('UserStickerSettingsService', () => {
  test('default ON untuk user baru dan sender kosong', () => {
    const { service } = makeService()
    assert.equal(service.isAutocropEnabled(PHONE), true)
    assert.equal(service.isAutocropEnabled(LID), true)
    assert.equal(service.isAutocropEnabled(undefined), true)
    assert.equal(service.isAutocropEnabled(''), true)
  })

  test('set off lalu on tersimpan dan persisten antar instance', () => {
    const { dbPath, service } = makeService()
    service.setAutocropEnabled(PHONE, false)
    assert.equal(service.isAutocropEnabled(PHONE), false)
    service.setAutocropEnabled(PHONE, true)
    assert.equal(service.isAutocropEnabled(PHONE), true)
    service.setAutocropEnabled(PHONE, false)
    const reopened = new UserStickerSettingsService(dbPath, logger)
    assert.equal(reopened.isAutocropEnabled(PHONE), false)
  })

  test('dua user terisolasi', () => {
    const { service } = makeService()
    service.setAutocropEnabled(PHONE, false)
    assert.equal(service.isAutocropEnabled(PHONE), false)
    assert.equal(service.isAutocropEnabled(PHONE_2), true)
  })

  test('alias-aware: set lewat nomor, baca lewat LID (gatekeeper)', () => {
    const { service } = makeService()
    service.initialize({ logger, config: {} as unknown as FrameworkConfig, services: gatekeeperRegistry() })
    assert.equal(service.canonicalUserJid(LID), PHONE)
    service.setAutocropEnabled(PHONE, false)
    assert.equal(service.isAutocropEnabled(LID), false)
    service.setAutocropEnabled(LID, true)
    assert.equal(service.isAutocropEnabled(PHONE), true)
  })

  test('tanpa gatekeeper: angka polos = nomor yang sama', () => {
    const { service } = makeService()
    service.setAutocropEnabled('6281200000001', false)
    assert.equal(service.isAutocropEnabled(PHONE), false)
    assert.equal(service.isAutocropEnabled('6281200000001@s.whatsapp.net'), false)
    assert.equal(service.canonicalUserJid('6281200000001'), PHONE)
  })

  test('DB segar tanpa tabel user_identities: tidak throw, default ON', () => {
    const { service } = makeService()
    assert.equal(service.canonicalUserJid(LID), LID)
    assert.equal(service.isAutocropEnabled(LID), true)
  })
})
