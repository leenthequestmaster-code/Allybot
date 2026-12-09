import type { Logger } from 'pino'
import type { Service, ServiceContext, ServiceRegistryLike } from '../framework/contracts.js'
import { initSqliteDatabase, type DatabaseInstance } from '../storage-helpers.js'

// Pengaturan stiker per-user (Vallen 2026-12-09 19:23 WIB): toggle autocrop
// itu pribadi per user, BUKAN per grup. Satu orang = satu setting walau
// JID-nya tampil sebagai LID di satu tempat dan nomor telepon di tempat
// lain — kunci kanonik di bawah ini memakai pemetaan LID<->telepon yang
// sudah ada (gatekeeper live + tabel user_identities), bukan skema baru.
export const USER_STICKER_SETTINGS_DEFAULT_AUTOCROP = true

export class UserStickerSettingsService implements Service {
  readonly name = 'user-sticker-settings'
  private readonly db: DatabaseInstance
  private readonly logger: Logger
  private services: ServiceRegistryLike | undefined

  constructor(databasePath: string, logger: Logger) {
    this.db = initSqliteDatabase(databasePath)
    this.logger = logger.child({ service: 'user-sticker-settings' })
    this.migrate()
  }

  initialize(context?: ServiceContext): void {
    // Registry opsional: beberapa harness memanggil initialize() tanpa
    // context; lookup gatekeeper tetap lazy dan terjaga (lihat di bawah).
    this.services = context?.services
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_sticker_settings (
        user_jid TEXT PRIMARY KEY,
        autocrop INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );
    `)
  }

  isAutocropEnabled(userJid?: string): boolean {
    if (!userJid) return USER_STICKER_SETTINGS_DEFAULT_AUTOCROP
    try {
      const row = this.db
        .prepare('SELECT autocrop FROM user_sticker_settings WHERE user_jid = ?')
        .get(this.canonicalUserJid(userJid)) as { autocrop: number } | undefined
      if (!row) return USER_STICKER_SETTINGS_DEFAULT_AUTOCROP
      return row.autocrop !== 0
    } catch (err) {
      this.logger.warn({ err }, 'failed to read user sticker settings, using default')
      return USER_STICKER_SETTINGS_DEFAULT_AUTOCROP
    }
  }

  setAutocropEnabled(userJid: string, enabled: boolean): void {
    const canonical = this.canonicalUserJid(userJid)
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO user_sticker_settings (user_jid, autocrop, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_jid) DO UPDATE SET autocrop = excluded.autocrop, updated_at = excluded.updated_at`,
      )
      .run(canonical, enabled ? 1 : 0, now)
  }

  canonicalUserJid(value: string): string {
    const cleaned = value.trim().split(':')[0]
    const aliases = new Set<string>([cleaned])
    // Tabel suite-local (dibuat moderation-suite di DB yang sama; mungkin
    // belum ada bila suite belum pernah jalan — bungkus try/catch).
    try {
      if (cleaned.endsWith('@lid')) {
        const rows = this.db
          .prepare('SELECT phone_jid FROM user_identities WHERE lid = ?')
          .all(cleaned) as Array<{ phone_jid: string }>
        for (const row of rows) {
          aliases.add(row.phone_jid)
          aliases.add(row.phone_jid.replace('@s.whatsapp.net', ''))
        }
      } else {
        const phone = cleaned.includes('@') ? cleaned : `${cleaned}@s.whatsapp.net`
        aliases.add(phone)
        const rows = this.db
          .prepare('SELECT lid FROM user_identities WHERE phone_jid = ?')
          .all(phone) as Array<{ lid: string }>
        for (const row of rows) aliases.add(row.lid)
      }
    } catch {
      // Fallback ke gatekeeper / JID mentah di bawah.
    }
    // Peta live gatekeeper (sumber kebenaran LID<->telepon, T7).
    if (this.services && typeof this.services.has === 'function' && this.services.has('gatekeeper')) {
      try {
        const gatekeeper = this.services.get<{
          readonly name: string
          getIdentityAliases?: (jid?: string) => string[]
        }>('gatekeeper')
        for (const alias of gatekeeper.getIdentityAliases?.(value) ?? []) {
          if (!alias) continue
          aliases.add(alias)
        }
      } catch {
        // Fallback ke alias yang sudah terkumpul.
      }
    }
    // Kanonik = nomor telepon bila dikenal, else LID, else JID mentah.
    for (const alias of aliases) {
      if (alias.endsWith('@s.whatsapp.net')) return alias
    }
    for (const alias of aliases) {
      if (alias.endsWith('@lid')) return alias
    }
    return cleaned
  }
}
