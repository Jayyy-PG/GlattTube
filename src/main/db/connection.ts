import Database from 'better-sqlite3'
import { paths } from '../services/paths'
import { applySchema } from './schema'

let db: Database.Database | null = null
/** The db filename (relative to userData) the current connection was opened against. */
let currentDbFile: string | null = null
/**
 * Prepared statements are bound to a connection, so they live and die with it.
 * Caching them avoids re-parsing the same SQL on every list/filter/file event.
 */
const stmtCache = new Map<string, Database.Statement>()

/** Lazily open the singleton library DB (default profile file), applying the schema on first open. */
export function getDb(): Database.Database {
  if (db) return db
  return openDb(paths.dbFile())
}

/** Open + migrate a connection without touching the current one; closes it again on failure. */
function openConnection(file: string): Database.Database {
  const conn = new Database(file)
  try {
    applySchema(conn)
    // Integrity check — surfaces a corrupt DB early instead of mid-query.
    const ok = conn.pragma('integrity_check', { simple: true })
    if (ok !== 'ok') {
      console.error('[GlattTube] DB integrity_check failed:', ok)
    }
    return conn
  } catch (e) {
    conn.close()
    throw e
  }
}

function openDb(file: string): Database.Database {
  db = openConnection(file)
  currentDbFile = file
  return db
}

/** Absolute path of the file the currently-open connection points at, if any. */
export function getCurrentDbFile(): string | null {
  return currentDbFile
}

/** Prepare once per SQL text, reusing the statement for the connection's life. */
export function prepareCached(sql: string): Database.Statement {
  let s = stmtCache.get(sql)
  if (!s) {
    s = getDb().prepare(sql)
    stmtCache.set(sql, s)
  }
  return s
}

export function closeDb(): void {
  // Drop cached statements first — they reference the connection being closed.
  stmtCache.clear()
  db?.close()
  db = null
  currentDbFile = null
}

/**
 * Switch the active connection to a different profile's database file. A
 * no-op if that file is already open (avoids an unnecessary close/reopen when
 * "switching" to the profile that's already active).
 *
 * Atomic: the new file is opened and migrated BEFORE the old connection is
 * closed. If that fails (locked, corrupt, unreadable) this throws and the
 * previous connection stays open and current — never a closed/null connection
 * that getDb() would silently replace with the default profile's file. The
 * statement cache is cleared with the old connection, so it can never hold a
 * statement bound to the wrong file.
 */
export function switchProfileDb(absoluteFile: string): void {
  if (currentDbFile === absoluteFile) return
  const next = openConnection(absoluteFile)
  closeDb()
  db = next
  currentDbFile = absoluteFile
}
