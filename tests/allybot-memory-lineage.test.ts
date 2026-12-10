/**
 * Unit tests for P2-1 lineage columns (PR feat/ltm-lineage-columns).
 *
 * The memory service has no seam for injecting a Postgres client, so
 * tests install a fake `sql` client on the private field (cast) and
 * assert on the SQL text + bound values it receives. No live database
 * is needed; the DDL itself is additionally verified against a scratch
 * Postgres (see the PR report, not this file).
 *
 * Covered:
 * 1. `buildLineageMigrationSql`: one idempotent ALTER per table (5
 *    columns x 5 tables), CHECK constraints with distinct names,
 *    legacy `episodic_memories` untouched.
 * 2. `ensureSchema`: runs the migration SQL after the CREATE TABLEs,
 *    fresh-install DDL already contains the lineage columns, and the
 *    whole migration is re-runnable (same statements, no throw).
 * 3. `saveEpisodicMemory`: writes source_event_ids as a JSON string,
 *    `supersedes_id`/`valid_to` NULL, `valid_from` now(), status
 *    'active'; NULL when no source is known (gap case).
 * 4. `setUserSlot`: same lineage columns on INSERT, refreshed on
 *    ON CONFLICT upsert.
 * 5. `toSourceEventIdsJson` (via the methods): blank entries dropped,
 *    capped at 300 ids.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  AllybotMemoryService,
  MEMORY_LINEAGE_STATUSES,
  MEMORY_LINEAGE_TABLES,
  buildLineageMigrationSql,
} from '../src/services/allybot-memory-service.js'
import type { Sql } from 'postgres'

type SqlCall =
  | { kind: 'tag'; strings: readonly string[]; values: readonly unknown[] }
  | { kind: 'unsafe'; text: string }
  | { kind: 'ident'; name: string }

const FAKE_ID = '11111111-1111-1111-1111-111111111111'

function makeFakeSql() {
  const calls: SqlCall[] = []
  const fn = ((first: unknown, ...rest: unknown[]) => {
    if (typeof first === 'string') {
      calls.push({ kind: 'ident', name: first })
      return { __pgIdent: first }
    }
    calls.push({ kind: 'tag', strings: first as readonly string[], values: rest })
    return Promise.resolve([{ id: FAKE_ID }])
  }) as unknown as Sql
  const withUnsafe = fn as unknown as { unsafe: (text: string) => Promise<never[]> }
  withUnsafe.unsafe = async (text: string) => {
    calls.push({ kind: 'unsafe', text })
    return []
  }
  return { fn, calls }
}

function makeService() {
  const svc = new AllybotMemoryService({ postgresUrl: 'postgres://test:test@127.0.0.1:5432/test' })
  const { fn, calls } = makeFakeSql()
  ;(svc as unknown as { sql: unknown }).sql = fn
  return { svc, calls }
}

async function runEnsureSchema(svc: AllybotMemoryService): Promise<void> {
  await (svc as unknown as { ensureSchema(): Promise<void> }).ensureSchema()
}

function tagCall(calls: readonly SqlCall[], index = 0) {
  const tags = calls.filter((c): c is Extract<SqlCall, { kind: 'tag' }> => c.kind === 'tag')
  assert.ok(tags[index], `expected tag call #${index}`)
  return tags[index]
}

function unsafeTexts(calls: readonly SqlCall[]): string[] {
  return calls.filter((c): c is Extract<SqlCall, { kind: 'unsafe' }> => c.kind === 'unsafe').map((c) => c.text)
}

const PUBLIC_GROUP_JID = '120363400000000000@g.us'

describe('buildLineageMigrationSql', () => {
  test('covers 5 tables x 5 columns, all IF NOT EXISTS', () => {
    const sql = buildLineageMigrationSql()
    assert.deepEqual([...MEMORY_LINEAGE_TABLES], [
      'allybot_memory.user_memory_slots',
      'allybot_memory.public_episodic_memories',
      'allybot_memory.pillar_episodic_memories',
      'allybot_memory.ops_episodic_memories',
      'allybot_memory.dm_episodic_memories',
    ])
    for (const table of MEMORY_LINEAGE_TABLES) {
      assert.ok(sql.includes(`ALTER TABLE ${table}`), `missing ALTER for ${table}`)
      for (const col of ['source_event_ids JSONB', 'supersedes_id UUID', 'valid_from TIMESTAMPTZ NOT NULL DEFAULT now()', 'valid_to TIMESTAMPTZ', "status TEXT NOT NULL DEFAULT 'active'"]) {
        assert.ok(sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`), `missing ${col} on ${table}`)
      }
      assert.ok(sql.includes(`chk_${table.replace('allybot_memory.', '')}_lineage_status`), `missing CHECK name for ${table}`)
    }
    assert.equal(sql.match(/ADD COLUMN IF NOT EXISTS/g)?.length, 25)
    assert.ok(sql.includes("CHECK (status IN ('active', 'superseded', 'contested', 'deleted'))"))
  })

  test('does not touch the frozen legacy episodic table', () => {
    const sql = buildLineageMigrationSql()
    assert.ok(!sql.includes('TABLE allybot_memory.episodic_memories'))
    assert.ok(!sql.includes("'allybot_memory.episodic_memories'"))
  })

  test('status set is exactly the four eling statuses', () => {
    assert.deepEqual([...MEMORY_LINEAGE_STATUSES], ['active', 'superseded', 'contested', 'deleted'])
  })
})

describe('ensureSchema', () => {
  test('fresh-install DDL contains the lineage columns', async () => {
    const { svc, calls } = makeService()
    await runEnsureSchema(svc)
    const [ddl] = unsafeTexts(calls)
    assert.ok(ddl, 'expected the CREATE TABLE unsafe call')
    for (const table of MEMORY_LINEAGE_TABLES) {
      assert.ok(ddl.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `missing CREATE for ${table}`)
    }
    assert.ok(ddl.includes('source_event_ids JSONB'))
    assert.ok(ddl.includes('supersedes_id UUID'))
    assert.ok(ddl.includes('valid_from TIMESTAMPTZ NOT NULL DEFAULT now()'))
    assert.ok(ddl.includes('valid_to TIMESTAMPTZ'))
    assert.ok(ddl.includes("status TEXT NOT NULL DEFAULT 'active'"))
    assert.ok(ddl.includes('chk_dm_episodic_memories_lineage_status'))
  })

  test('runs the migration SQL after the DDL, and it is re-runnable', async () => {
    const { svc, calls } = makeService()
    await runEnsureSchema(svc)
    const firstRun = unsafeTexts(calls)
    assert.ok(firstRun.length >= 2, 'expected DDL + migration unsafe calls')
    assert.equal(firstRun[1], buildLineageMigrationSql())
    // Second run (fresh schemaReady flag): same statements, no throw.
    ;(svc as unknown as { schemaReady: boolean }).schemaReady = false
    calls.length = 0
    await runEnsureSchema(svc)
    const secondRun = unsafeTexts(calls)
    assert.deepEqual(secondRun, firstRun)
  })
})

describe('saveEpisodicMemory lineage', () => {
  test('writes source_event_ids JSON + active lineage for a group summary', async () => {
    const { svc, calls } = makeService()
    const sourceEventIds = [`${PUBLIC_GROUP_JID}:ABC123`, `${PUBLIC_GROUP_JID}:DEF456`]
    const id = await svc.saveEpisodicMemory({
      scopeType: 'group',
      scopeJid: PUBLIC_GROUP_JID,
      summary: 'Ringkasan tes lineage konsolidasi grup.',
      importance: 0.7,
      confidence: 0.85,
      sourceEventIds,
    })
    assert.equal(id, FAKE_ID)
    const ident = calls.find((c): c is Extract<SqlCall, { kind: 'ident' }> => c.kind === 'ident')
    assert.equal(ident?.name, 'allybot_memory.public_episodic_memories')
    const call = tagCall(calls)
    const sqlText = call.strings.join('')
    assert.ok(sqlText.includes('source_event_ids, supersedes_id, valid_from, valid_to, status'))
    assert.ok(sqlText.includes("'active'"))
    assert.equal(call.values[7], JSON.stringify(sourceEventIds))
  })

  test('writes NULL source_event_ids when no source is known (gap)', async () => {
    const { svc, calls } = makeService()
    const id = await svc.saveEpisodicMemory({
      scopeType: 'dm',
      scopeJid: '6281234567890@s.whatsapp.net',
      summary: 'Ringkasan tes lineage DM tanpa sumber arsip.',
    })
    assert.equal(id, FAKE_ID)
    const call = tagCall(calls)
    assert.equal(call.values[7], null)
  })

  test('drops blank ids and caps at 300', async () => {
    const { svc, calls } = makeService()
    const ids = ['  ', '', 'a:b', ' c:d ', ...Array.from({ length: 305 }, (_, i) => `g:m${i}`)]
    await svc.saveEpisodicMemory({
      scopeType: 'group',
      scopeJid: PUBLIC_GROUP_JID,
      summary: 'Ringkasan tes batas lineage.',
      sourceEventIds: ids,
    })
    const call = tagCall(calls)
    const parsed = JSON.parse(String(call.values[7])) as string[]
    assert.equal(parsed.length, 300)
    assert.deepEqual(parsed.slice(0, 2), ['a:b', 'c:d'])
  })
})

describe('setUserSlot lineage', () => {
  test('writes lineage on insert and refreshes it on upsert', async () => {
    const { svc, calls } = makeService()
    const sourceEventIds = [`${PUBLIC_GROUP_JID}:ABC123`]
    const ok = await svc.setUserSlot('6281234567890@s.whatsapp.net', 'nickname', 'Kaze', 'consolidation', sourceEventIds)
    assert.equal(ok, true)
    const call = tagCall(calls)
    const sqlText = call.strings.join('')
    assert.ok(sqlText.includes('source_event_ids, supersedes_id, valid_from, valid_to, status'))
    assert.ok(sqlText.includes('source_event_ids = EXCLUDED.source_event_ids'))
    assert.ok(sqlText.includes('valid_from = EXCLUDED.valid_from'))
    assert.ok(sqlText.includes('status = EXCLUDED.status'))
    assert.equal(call.values[5], JSON.stringify(sourceEventIds))
  })

  test('writes NULL source_event_ids when no source is known (gap)', async () => {
    const { svc, calls } = makeService()
    const ok = await svc.setUserSlot('6281234567890@s.whatsapp.net', 'nickname', 'Kaze', 'agent')
    assert.equal(ok, true)
    const call = tagCall(calls)
    assert.equal(call.values[5], null)
  })
})
