/**
 * @module note-service
 * Persistent personal notes/bookmarks service for Allybot using SQLite.
 */

import Database from 'better-sqlite3'
import type { Logger } from 'pino'
import type { Service, ServiceContext } from '../framework/contracts.js'

export interface UserNote {
  readonly id: number
  readonly userJid: string
  readonly title: string
  readonly content: string
  readonly createdAt: number
  readonly updatedAt: number
}

interface NoteRow {
  id: number
  user_jid: string
  title: string
  content: string
  created_at: number
  updated_at: number
}

const MAX_NOTES_PER_USER = 50
const MAX_TITLE_LENGTH = 60
const MAX_CONTENT_LENGTH = 1_500

function mapRow(row: NoteRow): UserNote {
  return {
    id: row.id,
    userJid: row.user_jid,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class NoteService implements Service {
  readonly name = 'note'
  private db: Database.Database | null = null

  constructor(
    private readonly databasePath: string,
    private readonly logger?: Logger,
  ) {}

  initialize(_context?: ServiceContext): void {
    this.db = new Database(this.databasePath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')
    this.db.pragma('busy_timeout = 5000')
    this.ensureSchema()
    this.logger?.info('NoteService initialized successfully')
  }

  private ensureSchema(): void {
    if (!this.db) throw new Error('NoteService database not initialized')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_jid TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_notes_user_updated
        ON user_notes(user_jid, updated_at DESC);
    `)
  }

  private getDb(): Database.Database {
    if (!this.db) throw new Error('NoteService database not initialized')
    return this.db
  }

  saveNote(
    userJid: string,
    rawTitle: string,
    rawContent: string,
  ): { note: UserNote; updated: boolean } | { error: string } {
    const db = this.getDb()
    const title = rawTitle.trim().slice(0, MAX_TITLE_LENGTH)
    const content = rawContent.trim().slice(0, MAX_CONTENT_LENGTH)

    if (!title) return { error: 'Judul catatan tidak boleh kosong.' }
    if (!content) return { error: 'Isi catatan tidak boleh kosong.' }

    const now = Date.now()
    const existing = db
      .prepare('SELECT * FROM user_notes WHERE user_jid = ? AND LOWER(title) = LOWER(?) LIMIT 1')
      .get(userJid, title) as NoteRow | undefined

    if (existing) {
      db.prepare('UPDATE user_notes SET title = ?, content = ?, updated_at = ? WHERE id = ? AND user_jid = ?')
        .run(title, content, now, existing.id, userJid)
      const row = db.prepare('SELECT * FROM user_notes WHERE id = ?').get(existing.id) as NoteRow
      return { note: mapRow(row), updated: true }
    }

    const countRow = db
      .prepare('SELECT COUNT(*) AS total FROM user_notes WHERE user_jid = ?')
      .get(userJid) as { total: number }

    if (countRow.total >= MAX_NOTES_PER_USER) {
      return {
        error: `Batas maksimal ${MAX_NOTES_PER_USER} catatan pribadi sudah tercapai. Hapus catatan lama dengan \`!note del <id>\`.`,
      }
    }

    const info = db
      .prepare('INSERT INTO user_notes (user_jid, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(userJid, title, content, now, now)

    const inserted = db
      .prepare('SELECT * FROM user_notes WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as NoteRow

    return { note: mapRow(inserted), updated: false }
  }

  listNotes(userJid: string, limit = 25): UserNote[] {
    const db = this.getDb()
    const rows = db
      .prepare('SELECT * FROM user_notes WHERE user_jid = ? ORDER BY updated_at DESC LIMIT ?')
      .all(userJid, limit) as NoteRow[]
    return rows.map(mapRow)
  }

  getNote(userJid: string, idOrTitle: string): UserNote | undefined {
    const db = this.getDb()
    const trimmed = idOrTitle.trim()
    if (!trimmed) return undefined

    if (/^#?\d+$/.test(trimmed)) {
      const id = Number(trimmed.replace('#', ''))
      const byId = db
        .prepare('SELECT * FROM user_notes WHERE id = ? AND user_jid = ? LIMIT 1')
        .get(id, userJid) as NoteRow | undefined
      if (byId) return mapRow(byId)
    }

    const exact = db
      .prepare('SELECT * FROM user_notes WHERE user_jid = ? AND LOWER(title) = LOWER(?) LIMIT 1')
      .get(userJid, trimmed) as NoteRow | undefined
    if (exact) return mapRow(exact)

    const partial = db
      .prepare('SELECT * FROM user_notes WHERE user_jid = ? AND LOWER(title) LIKE LOWER(?) ORDER BY updated_at DESC LIMIT 1')
      .get(userJid, `%${trimmed}%`) as NoteRow | undefined
    return partial ? mapRow(partial) : undefined
  }

  searchNotes(userJid: string, keyword: string, limit = 15): UserNote[] {
    const db = this.getDb()
    const needle = `%${keyword.trim()}%`
    const rows = db
      .prepare(
        `SELECT * FROM user_notes
         WHERE user_jid = ? AND (LOWER(title) LIKE LOWER(?) OR LOWER(content) LIKE LOWER(?))
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(userJid, needle, needle, limit) as NoteRow[]
    return rows.map(mapRow)
  }

  deleteNote(userJid: string, idOrTitle: string): UserNote | undefined {
    const db = this.getDb()
    const trimmed = idOrTitle.trim()
    if (!trimmed) return undefined

    let target: NoteRow | undefined
    if (/^#?\d+$/.test(trimmed)) {
      const id = Number(trimmed.replace('#', ''))
      target = db
        .prepare('SELECT * FROM user_notes WHERE id = ? AND user_jid = ? LIMIT 1')
        .get(id, userJid) as NoteRow | undefined
    }

    if (!target) {
      target = db
        .prepare('SELECT * FROM user_notes WHERE user_jid = ? AND LOWER(title) = LOWER(?) LIMIT 1')
        .get(userJid, trimmed) as NoteRow | undefined
    }

    if (!target) return undefined

    db.prepare('DELETE FROM user_notes WHERE id = ? AND user_jid = ?').run(target.id, userJid)
    return mapRow(target)
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
