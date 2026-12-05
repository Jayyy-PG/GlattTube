import type { Database } from 'better-sqlite3'

import { srcCategoryOf } from '../services/scanner'

/** Full DDL for the GlattTube library database. Idempotent (IF NOT EXISTS). */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS media (
  id              TEXT PRIMARY KEY,
  path            TEXT UNIQUE NOT NULL,
  type            TEXT NOT NULL,            -- 'video' | 'image' | 'sound'
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL DEFAULT 'Allgemein',
  source_category TEXT NOT NULL DEFAULT '', -- raw folder-derived category, independent of alias/merge
  category_derived INTEGER NOT NULL DEFAULT 0, -- 1 only when authored by a provenance-aware scan; legacy is unknown
  root            TEXT NOT NULL DEFAULT '', -- watched root folder this file came from
  liked           INTEGER NOT NULL DEFAULT 0,
  added           TEXT NOT NULL,            -- ISO timestamp added to library
  filedate        TEXT NOT NULL,            -- ISO file mtime
  size            INTEGER NOT NULL DEFAULT 0,
  duration_secs   REAL,
  thumb_path      TEXT,
  category_locked INTEGER NOT NULL DEFAULT 0 -- 1 = explicit or conservatively protected category; scans never overwrite it
);

CREATE INDEX IF NOT EXISTS idx_media_type
  ON media(type);

CREATE INDEX IF NOT EXISTS idx_media_category
  ON media(category);

CREATE INDEX IF NOT EXISTS idx_media_filedate
  ON media(filedate);

-- Complete pagination order, including the stable tiebreaker. Additive: older
-- application versions can continue using this database without migration loss.
CREATE INDEX IF NOT EXISTS idx_media_filedate_id ON media(filedate, id);
CREATE INDEX IF NOT EXISTS idx_media_title_id ON media(title, id);
CREATE INDEX IF NOT EXISTS idx_media_added_id ON media(added, id);

CREATE INDEX IF NOT EXISTS idx_media_root
  ON media(root);
CREATE INDEX IF NOT EXISTS idx_media_path_nocase ON media(path COLLATE NOCASE);

-- IMPORTANT:
-- idx_media_source_category is intentionally NOT created here.
-- Existing GlattTube databases do not have source_category yet.
-- The index is created in applySchema() only AFTER migrate() has
-- guaranteed that the column exists.

-- The grid filters by type and commonly sorts by filedate with id as a
-- stable tiebreaker. Including id allows SQLite to satisfy the complete
-- ordering directly from the index for this query shape.
CREATE INDEX IF NOT EXISTS idx_media_type_filedate_id
  ON media(type, filedate DESC, id DESC);

-- Import-time duplicate detection filters by exact byte size for every
-- scanned file. Without this index, that lookup becomes a table scan.
CREATE INDEX IF NOT EXISTS idx_media_size
  ON media(size);

-- Library rows retired because their file was PROVEN missing (rescan prune,
-- watcher unlink). They keep the user-authored metadata so a file that comes
-- back at the same path (drive reconnected, folder restored, file undeleted)
-- gets it back on its next import — see queries.ts#upsertMedia. Manual
-- removal and trash delete for real. Never read by browsing/count queries.
CREATE TABLE IF NOT EXISTS media_retired (
  id              TEXT PRIMARY KEY,
  path            TEXT NOT NULL,
  root            TEXT,
  source_category TEXT,
  category_derived INTEGER,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL,
  category_locked INTEGER NOT NULL DEFAULT 0,
  liked           INTEGER NOT NULL DEFAULT 0,
  added           TEXT NOT NULL,
  duration_secs   REAL,
  retired_at      TEXT NOT NULL,
  reason          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_tags (
  media_id TEXT NOT NULL,
  tag      TEXT NOT NULL,
  PRIMARY KEY (media_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_media_retired_path_nocase ON media_retired(path COLLATE NOCASE);

-- Read-only filesystem observations, independent of user metadata. Retain
-- identity across retirement so delayed watcher add/unlink ordering is safe.
CREATE TABLE IF NOT EXISTS scan_file_state (
  media_id TEXT PRIMARY KEY,
  identity TEXT NOT NULL,
  version TEXT NOT NULL,
  mpeg_probed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_scan_file_identity ON scan_file_state(identity);
CREATE TABLE IF NOT EXISTS mpeg_type_override (
  media_id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('sound','video'))
);
CREATE TABLE IF NOT EXISTS scan_root_state (
  root TEXT PRIMARY KEY,
  identity TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_tags_tag
  ON media_tags(tag);

CREATE TABLE IF NOT EXISTS categories (
  name       TEXT PRIMARY KEY,
  group_name TEXT,
  cover_path TEXT,
  is_custom  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS playlists (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id TEXT NOT NULL,
  media_id    TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (playlist_id, media_id)
);

-- Smart search asks, per media row, "is it in a playlist whose name
-- matches?" (correlated EXISTS on pi.media_id). The primary key starts with
-- playlist_id, so without this index EVERY media row scanned all of
-- playlist_items (~9 s for one search COUNT over 100k media). These columns
-- exist in every schema generation, so this is safe for old databases too.
CREATE INDEX IF NOT EXISTS idx_playlist_items_media_playlist
  ON playlist_items(media_id, playlist_id);

CREATE TABLE IF NOT EXISTS comments (
  id       TEXT PRIMARY KEY,
  media_id TEXT NOT NULL,
  text     TEXT NOT NULL,
  at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_media
  ON comments(media_id);

CREATE TABLE IF NOT EXISTS history (
  media_id TEXT NOT NULL,
  at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS download_history (
  url    TEXT NOT NULL,
  format TEXT NOT NULL,
  dir    TEXT NOT NULL,
  title  TEXT NOT NULL,
  at     TEXT NOT NULL
);
`

/** Current schema generation. Bump when adding a versioned migration below. */
export const SCHEMA_VERSION = 3

/** True if `media` already has the named column. */
function hasColumn(db: Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return rows.some((r) => r.name === column)
}

/**
 * Ensure `source_category` exists and backfill missing values from the already
 * stored path/root combination using the same derivation as the scanner.
 *
 * This function is intentionally idempotent:
 * - old DB: adds the column and fills it
 * - partially migrated DB: fills any remaining empty values
 * - already migrated DB: does nothing
 *
 * It never modifies the editable `category` field and never touches files.
 */
function backfillSourceCategory(db: Database): void {
  if (!hasColumn(db, 'media', 'source_category')) {
    db.exec(`
      ALTER TABLE media
      ADD COLUMN source_category TEXT NOT NULL DEFAULT ''
    `)
  }

  const rows = db
    .prepare(`
      SELECT id, path, root
      FROM media
      WHERE source_category = ''
    `)
    .all() as {
      id: string
      path: string
      root: string
    }[]

  if (!rows.length) return

  const update = db.prepare(`
    UPDATE media
    SET source_category = ?
    WHERE id = ?
  `)

  const tx = db.transaction((items: typeof rows) => {
    for (const row of items) {
      update.run(srcCategoryOf(row.path, row.root), row.id)
    }
  })

  tx(rows)
}

/**
 * Ensure `category_locked` exists (added in schema 3). Additive and
 * idempotent; every existing row starts at 0 ("not explicitly locked") and
 * nothing is backfilled, so no stored category is ever rewritten here. Rows
 * whose category was edited before this column existed stay protected by the
 * upsert's same-source-folder rule (see queries.ts#upsertStmt).
 */
function addCategoryLock(db: Database): void {
  if (!hasColumn(db, 'media', 'category_locked')) {
    db.exec(`
      ALTER TABLE media
      ADD COLUMN category_locked INTEGER NOT NULL DEFAULT 0
    `)
  }
}

/**
 * Drop the superseded (type, filedate) index in favour of the newer
 * (type, filedate, id) index.
 *
 * Safe to call repeatedly.
 */
function dropSupersededFiledateIndex(db: Database): void {
  db.exec(`
    DROP INDEX IF EXISTS idx_media_type_filedate
  `)
}

/**
 * Run schema migrations.
 *
 * Structural checks are deliberately not based only on user_version:
 * if a previous startup was interrupted or a DB somehow has an incorrect
 * version marker, backfillSourceCategory() can repair the actual schema.
 */
function migrate(db: Database): void {
  const current = db.pragma('user_version', { simple: true }) as number

  // Always run these idempotent structural migrations.
  // This guarantees source_category exists before dependent indexes are created.
  backfillSourceCategory(db)
  addCategoryLock(db)
  if (!hasColumn(db, 'media', 'category_derived')) {
    // Do not infer authorship from the backfilled folder name. SQLite's added
    // constant default preserves legacy uncertainty without rewriting rows.
    db.exec('ALTER TABLE media ADD COLUMN category_derived INTEGER NOT NULL DEFAULT 0')
  }
  // Older tombstones did not record their root. NULL means unknown: never
  // guess a root from a prefix and apply a root-scoped rename to another root.
  if (!hasColumn(db, 'media_retired', 'root')) {
    db.exec('ALTER TABLE media_retired ADD COLUMN root TEXT')
  }
  if (!hasColumn(db, 'media_retired', 'source_category')) {
    // NULL preserves uncertainty: old tombstones do not prove derivation.
    db.exec('ALTER TABLE media_retired ADD COLUMN source_category TEXT')
  }
  if (!hasColumn(db, 'media_retired', 'category_derived')) {
    db.exec('ALTER TABLE media_retired ADD COLUMN category_derived INTEGER')
  }
  if (!hasColumn(db, 'scan_file_state', 'mpeg_probed')) {
    db.exec('ALTER TABLE scan_file_state ADD COLUMN mpeg_probed INTEGER NOT NULL DEFAULT 0')
  }

  if (current < 2) {
    dropSupersededFiledateIndex(db)
  }

  if (current < SCHEMA_VERSION) {
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  }
}

export function applySchema(db: Database): void {
  db.pragma('journal_mode = WAL')

  // Create tables and all indexes that are compatible with both old and new DBs.
  db.exec(SCHEMA_SQL)

  // Upgrade existing databases. This guarantees source_category exists.
  migrate(db)

  // This index MUST be created after migrate().
  // Otherwise an old glatttube.db crashes at startup with:
  // SQLiteError: no such column: source_category
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_media_source_category
    ON media(source_category)
  `)
}
