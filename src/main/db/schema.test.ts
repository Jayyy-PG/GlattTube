import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { SCHEMA_SQL } from './schema'

const schemaSourcePath = join(dirname(fileURLToPath(import.meta.url)), 'schema.ts')
const schemaSource = readFileSync(schemaSourcePath, 'utf8')

// Note: better-sqlite3 in node_modules is compiled for the Electron ABI (so the
// app works in dev/build). vitest runs under Node's ABI, so we cannot instantiate
// the native driver here. We assert the DDL is structurally complete instead; the
// live DB is integrity-checked at app startup (connection.ts) and verified manually.

describe('SCHEMA_SQL', () => {
  const tables = [
    'media',
    'media_tags',
    'categories',
    'playlists',
    'playlist_items',
    'comments',
    'history',
    'download_history'
  ]

  it('declares every expected table', () => {
    for (const t of tables) {
      expect(SCHEMA_SQL).toContain(`CREATE TABLE IF NOT EXISTS ${t} `)
    }
  })

  it('indexes the hot media columns present on every schema generation', () => {
    for (const col of ['type', 'category', 'filedate', 'root', 'size']) {
      expect(SCHEMA_SQL).toContain(`ON media(${col})`)
    }
  })

  it('idx_media_source_category is NOT created by SCHEMA_SQL itself', () => {
    // A pre-existing database (from before this column existed) runs
    // CREATE TABLE IF NOT EXISTS as a no-op — it does NOT retroactively add
    // the new column. If this index were created as part of the same
    // db.exec(SCHEMA_SQL) call, that CREATE INDEX would run against a table
    // that doesn't have the column yet and crash startup with
    // "SqliteError: no such column: source_category". This happened once and
    // must not happen again — the index has to be created separately, AFTER
    // migrate() has guaranteed the column exists (see the ordering test below).
    // (SCHEMA_SQL is still allowed to mention the name in an explanatory
    // comment — only an actual CREATE INDEX statement for it is forbidden.)
    expect(SCHEMA_SQL).not.toMatch(/CREATE INDEX (IF NOT EXISTS )?idx_media_source_category\b/)
  })

  it('applySchema() creates idx_media_source_category strictly AFTER migrate()', () => {
    const applySchemaBody = schemaSource.slice(schemaSource.indexOf('export function applySchema'))
    const migrateCallPos = applySchemaBody.indexOf('migrate(db)')
    const indexCreatePos = applySchemaBody.indexOf('idx_media_source_category')
    expect(migrateCallPos).toBeGreaterThan(-1)
    expect(indexCreatePos).toBeGreaterThan(-1)
    expect(migrateCallPos).toBeLessThan(indexCreatePos)
  })

  it('keeps media.id as primary key and path unique', () => {
    expect(SCHEMA_SQL).toMatch(/id\s+TEXT PRIMARY KEY/)
    expect(SCHEMA_SQL).toMatch(/path\s+TEXT UNIQUE/)
  })

  it('has a source_category column, independent of the editable/aliased category', () => {
    expect(SCHEMA_SQL).toMatch(/source_category\s+TEXT NOT NULL DEFAULT ''/)
  })

  it('the type/filedate composite index includes id as a tiebreaker (pagination correctness)', () => {
    expect(SCHEMA_SQL).toContain('ON media(type, filedate DESC, id DESC)')
  })

  it('indexes playlist_items by media_id for the smart-search playlist EXISTS (F04)', () => {
    expect(SCHEMA_SQL).toMatch(/CREATE INDEX IF NOT EXISTS idx_playlist_items_media_playlist\s+ON playlist_items\(media_id, playlist_id\)/)
  })

  it('category_locked is additive (DEFAULT 0) and added by migrate() for databases that predate it (F08)', () => {
    expect(SCHEMA_SQL).toMatch(/category_locked INTEGER NOT NULL DEFAULT 0/)
    expect(SCHEMA_SQL).not.toMatch(/CREATE INDEX[^;]*category_locked/)
    const migrateBody = schemaSource.slice(schemaSource.indexOf('function migrate('))
    expect(migrateBody.indexOf('addCategoryLock(db)')).toBeGreaterThan(-1)
    expect(schemaSource).toMatch(/ADD COLUMN category_locked INTEGER NOT NULL DEFAULT 0/)
  })
})
