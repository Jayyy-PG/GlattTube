import type {
  CategoryTile,
  LibraryFilter,
  MediaCounts,
  MediaItem,
  MediaType,
  SortDir,
  SortField
} from '../../shared/types'
import { getDb, prepareCached } from './connection'
import { mediaId } from './id'
import { srcCategoryOf } from '../services/scanner'
import { randomUUID } from 'crypto'

const SORT_COLUMNS: Record<SortField, string> = {
  filedate: 'filedate',
  added: 'added',
  title: 'title',
  size: 'size'
}

/**
 * Convert a German date query into an ISO date fragment matched against filedate.
 * "30.06.2026" → "2026-06-30", "30.06" → "-06-30", "2026" → "2026-". Else null.
 */
export function dateSearchFragment(q: string): string | null {
  const dmy = q.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  const dm = q.match(/^(\d{1,2})\.(\d{1,2})\.?$/)
  if (dm) return `-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`
  const y = q.match(/^(\d{4})$/)
  if (y) return `${y[1]}-`
  return null
}

/**
 * A subfolder ('' = the whole root) hidden from the effective/visible query.
 * Mirrors AppConfig's hiddenKey encoding but as structured data so the SQL
 * builder stays pure and testable (no string-splitting inside the builder).
 */
export interface HiddenRootCategory {
  root: string
  /** '' means the entire root is hidden, not just one subfolder. */
  category: string
}

/**
 * Everything that narrows "all rows" down to "what the user should currently
 * see", beyond the explicit LibraryFilter. Kept separate from LibraryFilter
 * because these come from profile config, not from the grid's own filter UI.
 */
export interface EffectiveVisibility {
  hidden?: HiddenRootCategory[]
  /** Categories hidden from the general grid — ignored while filter.category targets one of them. */
  hiddenCategories?: string[]
  hiddenPaths?: string[]
}

/** Shared WHERE-fragment builder used by both buildListQuery and buildEffectiveQuery. */
function buildFilterWhere(filter: LibraryFilter): { where: string[]; params: unknown[] } {
  const where: string[] = []
  const params: unknown[] = []

  if (filter.type) {
    where.push('type = ?')
    params.push(filter.type)
  }
  if (filter.types !== undefined) {
    const types = [...new Set(Array.isArray(filter.types) ? filter.types.filter(type => ['video', 'image', 'sound'].includes(type)) : [])]
    // An explicit empty/invalid set matches nothing rather than broadening it.
    where.push(types.length ? `type IN (${types.map(() => '?').join(',')})` : '0')
    params.push(...types)
  }
  if (filter.category) {
    where.push('category = ?')
    params.push(filter.category)
  }
  if (filter.srcCategory) {
    where.push('source_category = ?')
    params.push(filter.srcCategory)
  }
  const descendantPattern = (path: string): string => {
    const dir = path.replace(/[\\/]+$/, '')
    return (dir + (dir.includes('\\') ? '\\' : '/')).replace(/[\\%_]/g, '\\$&') + '%'
  }
  if (filter.folder && !filter.directory) {
    where.push("(root = ? OR path LIKE ? ESCAPE '\\')")
    params.push(filter.folder, descendantPattern(filter.folder))
  }
  if (filter.folders !== undefined) {
    const folders = [...new Set(filter.folders)]
    where.push(folders.length ? `(${folders.map(() => "(root = ? OR path LIKE ? ESCAPE '\\')").join(' OR ')})` : '0')
    for (const folder of folders) params.push(folder, descendantPattern(folder))
  }
  if (filter.directory) {
    // Include descendants only at a separator boundary; LIKE metacharacters
    // in real Windows filenames must never widen the selected subtree.
    const directory = filter.directory.replace(/[\\/]+$/, '')
    const separator = directory.includes('\\') ? '\\' : '/'
    const escaped = (directory + separator).replace(/[\\%_]/g, '\\$&')
    where.push("path LIKE ? ESCAPE '\\'")
    params.push(escaped + '%')
  }
  if (filter.search && filter.search.trim()) {
    // Smart search: title, description, category, folder/game (root), date, tags, playlist.
    const q = filter.search.trim()
    const like = `%${q}%`
    const frag = dateSearchFragment(q)
    const dateLike = frag ? `%${frag}%` : like
    // Global substring search used to repeat both joins for every media row.
    // Materialize matching IDs once. Selective folder/category/type filters keep
    // indexed correlated lookups: scanning all tags is slower for small subsets.
    const selective = filter.category || filter.srcCategory || filter.folder || filter.type || filter.types?.length || filter.likedOnly
    const tags = selective
      ? 'EXISTS (SELECT 1 FROM media_tags mt WHERE mt.media_id = media.id AND mt.tag LIKE ?)'
      : 'id IN (SELECT mt.media_id FROM media_tags mt WHERE mt.tag LIKE ?)'
    const playlists = selective
      ? `EXISTS (SELECT 1 FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id
                   WHERE pi.media_id = media.id AND p.name LIKE ?)`
      : 'id IN (SELECT pi.media_id FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id WHERE p.name LIKE ?)'
    where.push(
      `(title LIKE ? OR description LIKE ? OR category LIKE ? OR root LIKE ? OR filedate LIKE ?
        OR ${tags} OR ${playlists})`
    )
    params.push(like, like, like, like, dateLike, like, like)
  }
  if (filter.likedOnly) {
    where.push('liked = 1')
  }

  return { where, params }
}

/**
 * Pure SQL builder for listing media. Separated from execution so it can be
 * unit-tested without the native driver. Sort field & direction are whitelisted.
 */
export function buildListQuery(filter: LibraryFilter): { sql: string; params: unknown[] } {
  const { where, params } = buildFilterWhere(filter)

  const sortCol = SORT_COLUMNS[filter.sort as SortField] ?? 'filedate'
  const dir: SortDir = filter.dir === 'asc' ? 'asc' : 'desc'

  let sql = 'SELECT * FROM media'
  if (where.length) sql += ' WHERE ' + where.join(' AND ')
  sql += ` ORDER BY ${sortCol} ${dir.toUpperCase()}, id ${dir.toUpperCase()}`

  if (typeof filter.limit === 'number') {
    sql += ' LIMIT ?'
    params.push(filter.limit)
    if (typeof filter.offset === 'number') {
      sql += ' OFFSET ?'
      params.push(filter.offset)
    }
  }

  return { sql, params }
}

/**
 * Adds the visibility exclusions (hidden folders/roots/categories/media) that
 * ipc/library.ts previously applied AFTER the SQL result, in JavaScript. That
 * was incompatible with LIMIT/OFFSET pagination: a page of N SQL rows could
 * shrink after JS filtering, so offsets no longer lined up with what the user
 * actually sees and COUNT/SELECT could disagree. Folding the same predicates
 * into SQL makes buildEffectiveCountQuery and buildEffectiveListQuery agree
 * exactly, by construction — the same WHERE clause both places.
 */
function buildVisibilityWhere(
  filter: LibraryFilter,
  visibility: EffectiveVisibility
): { where: string[]; params: unknown[] } {
  const where: string[] = []
  const params: unknown[] = []

  const hidden = visibility.hidden ?? []
  if (hidden.length) {
    const clauses: string[] = []
    for (const h of hidden) {
      if (h.category === '') {
        clauses.push('root = ?')
        params.push(h.root)
      } else {
        clauses.push('(root = ? AND category = ?)')
        params.push(h.root, h.category)
      }
    }
    where.push(`NOT (${clauses.join(' OR ')})`)
  }

  // Hidden categories are excluded from the general grid, but still viewable
  // when the user explicitly opens that category (matches existing behavior).
  const hiddenCategories = visibility.hiddenCategories ?? []
  if (hiddenCategories.length && !filter.category) {
    where.push(`category NOT IN (${hiddenCategories.map(() => '?').join(',')})`)
    params.push(...hiddenCategories)
  }

  const hiddenPaths = visibility.hiddenPaths ?? []
  if (hiddenPaths.length) {
    where.push(`path NOT IN (${hiddenPaths.map(() => '?').join(',')})`)
    params.push(...hiddenPaths)
  }

  return { where, params }
}

/** The canonical "what the user currently sees" query — used by both count and list. */
function buildEffectiveWhere(
  filter: LibraryFilter,
  visibility: EffectiveVisibility
): { where: string[]; params: unknown[] } {
  const a = buildFilterWhere(filter)
  const b = buildVisibilityWhere(filter, visibility)
  return { where: [...a.where, ...b.where], params: [...a.params, ...b.params] }
}

/** Paginated SELECT honoring the exact same predicates countEffectiveMedia uses. */
export function buildEffectiveListQuery(
  filter: LibraryFilter,
  visibility: EffectiveVisibility
): { sql: string; params: unknown[] } {
  const { where, params } = buildEffectiveWhere(filter, visibility)
  const sortCol = SORT_COLUMNS[filter.sort as SortField] ?? 'filedate'
  const dir: SortDir = filter.dir === 'asc' ? 'asc' : 'desc'

  let sql = 'SELECT * FROM media'
  if (where.length) sql += ' WHERE ' + where.join(' AND ')
  // `id` is a stable tiebreaker: without it, rows with an identical sort value
  // (e.g. same filedate) can be ordered inconsistently between the COUNT-driven
  // page math and two separate SELECTs, which would show holes/duplicates while
  // scrolling a paginated grid.
  sql += ` ORDER BY ${sortCol} ${dir.toUpperCase()}, id ${dir.toUpperCase()}`
  sql += ' LIMIT ? OFFSET ?'
  return { sql, params: [...params, filter.limit ?? -1, filter.offset ?? 0] }
}

/** Exact visible-row count for the same filter+visibility buildEffectiveListQuery uses. */
export function buildEffectiveCountQuery(
  filter: LibraryFilter,
  visibility: EffectiveVisibility
): { sql: string; params: unknown[] } {
  const { where, params } = buildEffectiveWhere(filter, visibility)
  let sql = 'SELECT COUNT(*) AS n FROM media'
  if (where.length) sql += ' WHERE ' + where.join(' AND ')
  return { sql, params }
}

export interface MediaRow {
  id: string
  path: string
  type: MediaType
  title: string
  description: string
  category: string
  source_category: string
  root: string
  liked: number
  added: string
  filedate: string
  size: number
  duration_secs: number | null
  thumb_path: string | null
  category_locked: number
}

export function rowToMedia(row: MediaRow, tags: string[]): MediaItem {
  return {
    id: row.id,
    path: row.path,
    type: row.type,
    title: row.title,
    description: row.description,
    category: row.category,
    root: row.root,
    liked: row.liked === 1,
    added: row.added,
    filedate: row.filedate,
    size: row.size,
    durationSecs: row.duration_secs,
    thumbPath: row.thumb_path,
    tags
  }
}

/**
 * Bulk-load tags for EXACTLY the given media ids — never the whole tag table.
 *
 * Previously any page over 200 rows read every tag in the database (the
 * default 500-row grid page always did: ~250 ms at 300k tags, for a page
 * whose own tags take ~1 ms). Now the ids travel as ONE JSON-array parameter
 * and json_each drives primary-key lookups on media_tags(media_id, tag):
 * constant statement text (prepared once, cached), cost proportional to the
 * page, and no SQLite variable limit whatever the page size.
 *
 * Tags come back alphabetically (BINARY, i.e. the media_tags primary-key
 * order) for every page size — the order small queries always returned before
 * M1, now deterministic for large pages too. Duplicate ids are fine.
 */
export const TAGS_BY_IDS_SQL = `SELECT mt.media_id, mt.tag
  FROM json_each(?) AS j CROSS JOIN media_tags AS mt ON mt.media_id = j.value
 ORDER BY mt.media_id, mt.tag`

function tagsFor(ids: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  if (!ids.length) return map
  const rows = prepareCached(TAGS_BY_IDS_SQL).all(JSON.stringify([...new Set(ids)])) as {
    media_id: string
    tag: string
  }[]
  for (const r of rows) {
    const list = map.get(r.media_id)
    if (list) list.push(r.tag)
    else map.set(r.media_id, [r.tag])
  }
  return map
}

export function listMedia(filter: LibraryFilter): MediaItem[] {
  const { sql, params } = buildListQuery(filter)
  const rows = prepareCached(sql).all(...params) as MediaRow[]
  const tagMap = tagsFor(rows.map((r) => r.id))
  return rows.map((r) => rowToMedia(r, tagMap.get(r.id) ?? []))
}

/**
 * The canonical "what the grid should show" query: filter + visibility
 * (hidden folders/roots/categories/media) applied entirely in SQL, so a page
 * of `limit` rows always corresponds to `limit` VISIBLE rows, and a separate
 * countEffectiveMedia() call with the same arguments always agrees with it —
 * required for correct pagination (see buildEffectiveListQuery's doc comment).
 */
export function listEffectiveMedia(
  filter: LibraryFilter,
  visibility: EffectiveVisibility
): MediaItem[] {
  const { sql, params } = buildEffectiveListQuery(filter, visibility)
  const rows = prepareCached(sql).all(...params) as MediaRow[]
  const tagMap = tagsFor(rows.map((r) => r.id))
  return rows.map((r) => rowToMedia(r, tagMap.get(r.id) ?? []))
}

/** Exact total row count for the same filter+visibility listEffectiveMedia() uses. */
export function countEffectiveMedia(filter: LibraryFilter, visibility: EffectiveVisibility): number {
  const { sql, params } = buildEffectiveCountQuery(filter, visibility)
  const row = prepareCached(sql).get(...params) as { n: number }
  return row.n
}

/**
 * Source-folder chips for a (possibly merged) category: counts grouped by the
 * persisted, alias-independent `source_category` column directly in SQL — no
 * per-row JS derivation and no materialising the whole category as MediaItem[].
 */
export function categorySourceCounts(category: string): { name: string; count: number }[] {
  return prepareCached(
    'SELECT source_category AS name, COUNT(*) AS count FROM media WHERE category = ? GROUP BY source_category ORDER BY source_category COLLATE NOCASE'
  ).all(category) as { name: string; count: number }[]
}

/**
 * One random id matching the filter/visibility, excluding ids already played
 * this shuffle round. Used for shuffle over a paginated library, where
 * materialising every matching id just to pick one at random would defeat the
 * whole point of pagination at 100k+ rows.
 */
export function randomEffectiveMediaId(
  filter: LibraryFilter,
  visibility: EffectiveVisibility,
  excludeIds: string[]
): string | null {
  const { where, params } = buildEffectiveWhere(filter, visibility)
  const clauses = [...where]
  if (excludeIds.length) {
    clauses.push(`id NOT IN (${excludeIds.map(() => '?').join(',')})`)
  }
  let sql = 'SELECT id FROM media'
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ')
  sql += ' ORDER BY RANDOM() LIMIT 1'
  const row = getDb()
    .prepare(sql)
    .get(...params, ...excludeIds) as { id: string } | undefined
  return row?.id ?? null
}

/**
 * Fetch media by ids, preserving the given id order; missing ids are skipped.
 * Ids are bound as one JSON array (like tagsFor), so a playlist larger than
 * SQLite's variable limit still loads.
 */
export function listMediaByIds(ids: string[]): MediaItem[] {
  if (!ids.length) return []
  const rows = prepareCached(
    'SELECT m.* FROM json_each(?) AS j CROSS JOIN media AS m ON m.id = j.value'
  ).all(JSON.stringify([...new Set(ids)])) as MediaRow[]
  const tagMap = tagsFor(rows.map((r) => r.id))
  const byId = new Map(rows.map((r) => [r.id, rowToMedia(r, tagMap.get(r.id) ?? [])]))
  return ids.map((id) => byId.get(id)).filter((m): m is MediaItem => Boolean(m))
}

export function getMedia(id: string): MediaItem | null {
  const db = getDb()
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(id) as MediaRow | undefined
  if (!row) return null
  return rowToMedia(row, tagsFor([id]).get(id) ?? [])
}

export function getAllTags(): string[] {
  const rows = getDb()
    .prepare('SELECT DISTINCT tag FROM media_tags ORDER BY tag COLLATE NOCASE')
    .all() as { tag: string }[]
  return rows.map((r) => r.tag)
}

export function getRoots(): { root: string; count: number }[] {
  return getDb()
    .prepare('SELECT root, COUNT(*) AS count FROM media GROUP BY root ORDER BY root COLLATE NOCASE')
    .all() as { root: string; count: number }[]
}

export function getSubfolders(root: string): { category: string; count: number }[] {
  return getDb()
    .prepare(
      'SELECT category, COUNT(*) AS count FROM media WHERE root = ? GROUP BY category ORDER BY category COLLATE NOCASE'
    )
    .all(root) as { category: string; count: number }[]
}

/** Rename (or merge into) a category within one root. */
export function renameCategory(root: string, oldName: string, newName: string): void {
  if (oldName === newName) return
  const db = getDb()
  db.transaction(() => {
    // A root-specific edit is explicit user intent, even when it restores the
    // original folder name. Persist that intent for live and retired rows so
    // restoration cannot reapply an older global alias to the chosen name.
    db.prepare('UPDATE media SET category = ?, category_locked = 1, category_derived = 0 WHERE root = ? AND category = ?')
      .run(newName, root, oldName)
    db.prepare('UPDATE media_retired SET category = ?, category_locked = 1, category_derived = 0 WHERE root = ? AND category = ?')
      .run(newName, root, oldName)
  })()
}

/** Rename (or merge into) a category across ALL roots. */
export function renameCategoryGlobal(oldName: string, newName: string): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('UPDATE media SET category = ? WHERE category = ?').run(newName, oldName)
    db.prepare('UPDATE media_retired SET category = ? WHERE category = ?').run(newName, oldName)
  })()
}

export function getCategoryTiles(): CategoryTile[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT m.category AS name, COUNT(*) AS count,
        (SELECT m2.thumb_path FROM media m2
         WHERE m2.category = m.category AND m2.thumb_path IS NOT NULL
         LIMIT 1) AS cover
       FROM media m
       GROUP BY m.category
       ORDER BY m.category COLLATE NOCASE`
    )
    .all() as CategoryTile[]
}

export function getCounts(): MediaCounts {
  const db = getDb()
  const rows = db.prepare('SELECT type, COUNT(*) AS n FROM media GROUP BY type').all() as {
    type: MediaType
    n: number
  }[]
  const counts: MediaCounts = { video: 0, image: 0, sound: 0 }
  for (const r of rows) if (r.type !== 'unknown') counts[r.type] = r.n
  return counts
}

/**
 * Re-scans never overwrite the category of an existing row when either
 *  - the user set it explicitly (category_locked = 1), or
 *  - the row's folder-derived source is unchanged — its category is then
 *    already what a scan would produce, or a deliberate edit of it (per-file
 *    edit made before category_locked existed, per-root or global rename,
 *    merge, dissolve). Re-deriving it would silently undo those edits (F08).
 * Only an UNLOCKED row whose source folder genuinely changed (e.g. its root
 * was re-configured) picks up the newly derived category.
 */
const upsertStmt = `
INSERT INTO media (id, path, type, title, description, category, source_category, category_derived, root, liked, added, filedate, size, duration_secs, thumb_path)
VALUES (@id, @path, @type, @title, @description, @category, @source_category, 1, @root, @liked, @added, @filedate, @size, @duration_secs, @thumb_path)
ON CONFLICT(id) DO UPDATE SET
  path=excluded.path, type=excluded.type,
  category = CASE
    WHEN media.category_locked = 1 OR media.category_derived = 0 OR media.source_category = excluded.source_category THEN media.category
    ELSE excluded.category
  END,
  category_derived = CASE
    WHEN media.category_locked = 1 OR media.category_derived = 0 OR media.source_category = excluded.source_category THEN media.category_derived
    ELSE 1
  END,
  source_category=excluded.source_category, root=excluded.root,
  thumb_path = CASE WHEN media.size != excluded.size OR media.filedate != excluded.filedate THEN NULL ELSE media.thumb_path END,
  duration_secs = CASE WHEN media.size != excluded.size OR media.filedate != excluded.filedate THEN NULL ELSE media.duration_secs END,
  filedate=excluded.filedate, size=excluded.size
`

/** Resolve path ownership before allocating a legacy hash, which may now belong to a moved file. */
function availableMediaId(path: string, preferred = mediaId(path), identity?: string, restoreIdentity = false): string {
  const owners = prepareCached(`SELECT m.id, s.identity, 1 AS active FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.path = ? COLLATE NOCASE
    UNION ALL SELECT m.id, s.identity, 0 AS active FROM media_retired m LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.path = ? COLLATE NOCASE`).all(path, path) as { id: string; identity: string | null; active: number }[]
  if (owners.some(owner => owner.active && owner.identity && owner.identity !== identity)) {
    throw new Error('FILE_IDENTITY_CONFLICT: path owner must be reconciled before upsert')
  }
  const compatible = owners.filter(owner => !owner.identity || owner.identity === identity)
  // An active replacement outranks old tombstones at the same name. Multiple
  // compatible historical owners are ambiguous and must not donate metadata.
  const atPath = compatible.find(owner => owner.active) ?? (compatible.length === 1 ? compatible[0] : undefined)
  if (atPath && !restoreIdentity) return atPath.id
  const occupied = prepareCached(`SELECT m.path, s.identity FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.id = ?
    UNION ALL SELECT m.path, s.identity FROM media_retired m LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.id = ? LIMIT 1`).get(preferred, preferred) as { path: string; identity: string | null } | undefined
  if (restoreIdentity && identity && occupied?.identity === identity) return preferred
  if (restoreIdentity) throw new Error('FILE_IDENTITY_CONFLICT: restoration identity changed')
  return occupied ? randomUUID() : preferred
}

/** Insert a scanned/added media row, preserving user edits (title/desc/liked/category) on re-scan. */
export function upsertMedia(item: {
  id: string
  path: string
  type: MediaType
  title: string
  category: string
  /** Raw folder-derived category BEFORE alias/merge resolution — see media.source_category. */
  sourceCategory: string
  root: string
  added: string
  filedate: string
  size: number
  fileIdentity?: string
  /** Only identity reconciliation may authorize restoration at another path. */
  restoreIdentity?: boolean
}, resolveRetiredCategory: (category: string) => string = (category) => category): string {
  const db = getDb()
  // Existing paths may retain IDs across external moves. Reusing the original
  // path must not overwrite the moved file (or its tombstone) via its old hash.
  item = { ...item, id: availableMediaId(item.path, item.id, item.fileIdentity, item.restoreIdentity) }
  const existed = !!prepareCached('SELECT 1 FROM media WHERE id = ?').get(item.id)
  const { fileIdentity: _identity, restoreIdentity: _restore, ...values } = item
  prepareCached(upsertStmt).run({
    description: '',
    liked: 0,
    duration_secs: null,
    thumb_path: null,
    ...values,
    source_category: item.sourceCategory
  })
  // A file that was retired as missing (see retireMediaByPath) and is back at
  // the same path gets its user-authored metadata back.
  const retired = prepareCached('SELECT * FROM media_retired WHERE id = ?').get(item.id) as RetiredRow | undefined
  if (!retired) return item.id
  if (!existed) {
    const derived = !retired.category_locked && retired.category_derived === 1 &&
      retired.source_category != null && retired.category === retired.source_category
    db.prepare(
      `UPDATE media SET title = ?, description = ?, category = ?, category_locked = ?, category_derived = ?, liked = ?, added = ?,
         duration_secs = COALESCE(duration_secs, ?)
       WHERE id = ?`
    ).run(
      retired.title,
      retired.description,
      // Explicit choices outrank aliases that may predate the user's choice.
      // An unlocked legacy value is not proof of derivation either. Resolve
      // only a recorded, raw derived category; explicit rename operations
      // already update both live and retired categories transactionally.
      derived ? resolveRetiredCategory(retired.category) : retired.category,
      // Preserve uncertainty across future retirement cycles too: a fresh scan
      // must not turn unknown historical authorship into proven derivation.
      derived ? 0 : 1,
      retired.category_derived ?? 0,
      retired.liked,
      retired.added,
      retired.duration_secs,
      item.id
    )
  }
  prepareCached('DELETE FROM media_retired WHERE id = ?').run(item.id)
  return item.id
}

interface RetiredRow {
  title: string
  description: string
  category: string
  category_locked: number
  source_category: string | null
  category_derived: number | null
  liked: number
  added: string
  duration_secs: number | null
}

/**
 * Take a library entry whose file was PROVEN missing (prune / watcher
 * unlink) out of the library WITHOUT losing what the user wrote: title,
 * description, category (+ lock), like, added date and duration move to
 * media_retired; playlist memberships, tags, comments and history stay keyed
 * by the stable id. If the file reappears at the same path, its next import
 * restores everything (upsertMedia). Deliberate removals use
 * removeMediaByPath instead. Call inside the caller's transaction for batches.
 */
export function retireMediaByPath(path: string, reason = 'missing'): void {
  prepareCached(
    `INSERT OR REPLACE INTO media_retired
       (id, path, root, source_category, category_derived, title, description, category, category_locked, liked, added, duration_secs, retired_at, reason)
     SELECT id, path, root, source_category, category_derived, title, description, category, category_locked, liked, added, duration_secs, ?, ?
       FROM media WHERE path = ?`
  ).run(new Date().toISOString(), reason, path)
  prepareCached('DELETE FROM media WHERE path = ?').run(path)
}

/** Paths of library entries with the same byte size (excluding one path). */
export function findSameSizePaths(size: number, excludePath: string): string[] {
  const rows = getDb()
    .prepare('SELECT path FROM media WHERE size = ? AND path != ?')
    .all(size, excludePath) as { path: string }[]
  return rows.map((r) => r.path)
}

/** Minimal rows for whole-library duplicate scanning. */
export function listForDedupe(): { id: string; path: string; size: number; added: string; root: string }[] {
  return getDb()
    .prepare('SELECT id, path, size, added, root FROM media ORDER BY size')
    .all() as { id: string; path: string; size: number; added: string; root: string }[]
}

/** Title lookup for a set of paths (for the "hidden files" list). */
export function getMediaByPaths(paths: string[]): { path: string; title: string }[] {
  if (!paths.length) return []
  const db = getDb()
  const ph = paths.map(() => '?').join(',')
  return db
    .prepare(`SELECT path, title FROM media WHERE path IN (${ph})`)
    .all(...paths) as { path: string; title: string }[]
}

/** True if this path was retired as missing and may come back (see retireMediaByPath). */
export function isRetiredPath(path: string): boolean {
  return !!prepareCached('SELECT 1 FROM media_retired WHERE path = ? COLLATE NOCASE').get(path)
}

/** True if a file path is already tracked in the library. */
export function mediaExistsByPath(path: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM media WHERE path = ?').get(path)
}

/** How many library files live under a directory prefix (exact prefix, no wildcards). */
export function countMediaUnderDir(dirPrefix: string): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS c FROM media WHERE substr(path, 1, ?) = ?')
    .get(dirPrefix.length, dirPrefix) as { c: number }
  return row.c
}

/**
 * Remove a media entry from the library — for DELIBERATE removals (user
 * removed it, trashed the file, removed its folder). A file that merely went
 * missing is retired instead (retireMediaByPath), keeping its metadata.
 *
 * DATA-SAFETY: we delete ONLY the media row and intentionally KEEP its playlist
 * memberships, tags, comments and history. The id is derived from the file path,
 * so if the same file comes back (a transient filesystem drop, a rescan, or a
 * manual re-add) it rejoins its playlists automatically — no data loss. Dangling
 * rows for files that never return are harmless (filtered out on read).
 */
export function removeMediaByPath(path: string): void {
  getDb().prepare('DELETE FROM media WHERE path = ?').run(path)
}

/**
 * Re-point every per-media reference (playlists, tags, comments, history)
 * from one id to another. Call inside a transaction. Merge-safe: if `toId`
 * already has some of the same references they are kept once.
 */
function moveMediaRefs(fromId: string, toId: string): void {
  const db = getDb()
  db.prepare(
    'INSERT OR IGNORE INTO playlist_items (playlist_id, media_id, position) SELECT playlist_id, ?, position FROM playlist_items WHERE media_id = ?'
  ).run(toId, fromId)
  db.prepare('DELETE FROM playlist_items WHERE media_id = ?').run(fromId)
  db.prepare('INSERT OR IGNORE INTO media_tags (media_id, tag) SELECT ?, tag FROM media_tags WHERE media_id = ?').run(
    toId,
    fromId
  )
  db.prepare('DELETE FROM media_tags WHERE media_id = ?').run(fromId)
  // Comment ids are global primary keys, so comments are re-pointed IN PLACE.
  // (Copying them with INSERT OR IGNORE collided with the very rows being
  // copied — every copy was ignored and the DELETE that followed destroyed
  // all comments of a moved/renamed file: F09.)
  db.prepare('UPDATE comments SET media_id = ? WHERE media_id = ?').run(toId, fromId)
  db.prepare('UPDATE history SET media_id = ? WHERE media_id = ?').run(toId, fromId)
  // History keeps one entry per media (see recordHistory): keep the newest.
  db.prepare(
    'DELETE FROM history WHERE media_id = ? AND rowid NOT IN (SELECT rowid FROM history WHERE media_id = ? ORDER BY at DESC LIMIT 1)'
  ).run(toId, toId)
}

/**
 * Move a media entry to a new path (real rename/move). The id is a hash of the
 * path, so ALL references (playlists, tags, comments, history) are carried
 * from the old id to the new one in one transaction — all or nothing. A row
 * the watcher may already have created for the new path is replaced by the
 * old row's metadata (its references are merged, not lost).
 *
 * A category the user locked survives the move; an unlocked one follows
 * `patch.category` (the destination folder) like a fresh scan would.
 */
export function migrateMediaRefs(
  oldPath: string,
  newPath: string,
  patch: { category?: string; root?: string; title?: string } = {}
): void {
  const db = getDb()
  const old = db.prepare('SELECT * FROM media WHERE path = ?').get(oldPath) as MediaRow | undefined
  if (!old) return
  const oldId = old.id
  const newId = availableMediaId(newPath)
  const tx = db.transaction(() => {
    const newRoot = patch.root ?? old.root
    // Bind columns explicitly (better-sqlite3 rejects unused named params).
    db.prepare(
      `INSERT OR REPLACE INTO media
        (id, path, type, title, description, category, source_category, root, liked, added, filedate, size, duration_secs, thumb_path, category_locked)
       VALUES (@id,@path,@type,@title,@description,@category,@source_category,@root,@liked,@added,@filedate,@size,@duration_secs,NULL,@category_locked)`
    ).run({
      id: newId,
      path: newPath,
      type: old.type,
      title: patch.title ?? old.title,
      description: old.description,
      category: old.category_locked ? old.category : (patch.category ?? old.category),
      // The file physically lives under a new folder now — recompute from the
      // new path/root the same way the scanner would (deterministic, no alias
      // applied), so it stays in sync with reality after a real move/rename.
      source_category: srcCategoryOf(newPath, newRoot),
      root: newRoot,
      liked: old.liked,
      added: old.added,
      filedate: old.filedate,
      size: old.size,
      duration_secs: old.duration_secs,
      category_locked: old.category_locked
    })
    if (newId !== oldId) {
      moveMediaRefs(oldId, newId)
      db.prepare('UPDATE OR REPLACE scan_file_state SET media_id = ? WHERE media_id = ?').run(newId, oldId)
      db.prepare('UPDATE OR REPLACE mpeg_type_override SET media_id = ? WHERE media_id = ?').run(newId, oldId)
      // Whatever was once retired at the destination path was a different file.
      db.prepare('DELETE FROM media_retired WHERE id = ?').run(newId)
      db.prepare('DELETE FROM media WHERE id = ?').run(oldId)
    }
  })
  tx()
}

/** Filename without its extension — the title a scan gives a new file (see import.ts). */
export function titleFromName(name: string): string {
  const i = name.lastIndexOf('.')
  return i <= 0 ? name : name.slice(0, i)
}

function fileNameOf(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}

export type MergeOutcome = 'merged' | 'missing' | 'conflict'

/**
 * Fold a byte-identical duplicate library entry into the entry that is kept.
 * Files on disk are never touched. One transaction, all or nothing.
 *
 * Both rows are RE-READ inside the transaction: if either vanished (or the
 * ids no longer belong to the same content size) nothing happens —
 * 'missing'. Metadata policy (conservative, nothing user-authored is lost):
 *  - playlists, tags, comments, history: union — moved to the kept entry;
 *  - like: kept if either is liked;
 *  - title / description: an empty or default
 *    value on the kept entry is filled from the duplicate; if BOTH carry
 *    different user-authored values the entries are NOT merged — 'conflict',
 *    both rows stay and the user can decide;
 *  - category: any difference preserves both rows, because a zero lock does
 *    not establish scanner authorship in legacy databases.
 * Only after all of that is the duplicate ROW deleted.
 */
export function mergeDuplicateInto(dupId: string, keepId: string): MergeOutcome {
  if (dupId === keepId) return 'missing'
  const db = getDb()
  return db.transaction((): MergeOutcome => {
    const read = db.prepare('SELECT * FROM media WHERE id = ?')
    const dup = read.get(dupId) as MediaRow | undefined
    const keep = read.get(keepId) as MediaRow | undefined
    if (!dup || !keep || dup.size !== keep.size) return 'missing'

    const customTitle = (r: MediaRow): string | null => (r.title !== titleFromName(fileNameOf(r.path)) ? r.title : null)
    const dupTitle = customTitle(dup)
    const keepTitle = customTitle(keep)
    if (dupTitle !== null && keepTitle !== null && dupTitle !== keepTitle) return 'conflict'
    if (dup.description && keep.description && dup.description !== keep.description) return 'conflict'
    // A zero lock is not proof of scanner authorship: legacy edits, root
    // renames and merges also have zero locks. No category provenance exists
    // that would justify discarding either value. Keep both rows on ANY
    // difference, including categories that happen to match folder names.
    if (dup.category !== keep.category) return 'conflict'

    db.prepare(
      `UPDATE media SET liked = MAX(liked, ?), title = ?, description = ?,
         category = ?, category_locked = MAX(category_locked, ?)
       WHERE id = ?`
    ).run(
      dup.liked,
      keepTitle ?? dupTitle ?? keep.title,
      keep.description || dup.description,
      keep.category_locked ? keep.category : dup.category_locked ? dup.category : keep.category,
      dup.category_locked,
      keepId
    )
    moveMediaRefs(dupId, keepId)
    db.prepare('DELETE FROM media WHERE id = ?').run(dupId)
    return 'merged'
  })()
}

/** All distinct directories that currently hold library media (move/copy targets). */
export function listDestFolders(): { label: string; dir: string }[] {
  const rows = getDb().prepare('SELECT DISTINCT path FROM media').all() as { path: string }[]
  const sep = process.platform === 'win32' ? '\\' : '/'
  const dirs = new Set<string>()
  for (const r of rows) {
    const i = r.path.lastIndexOf(sep)
    if (i > 0) dirs.add(r.path.slice(0, i))
  }
  return [...dirs]
    .sort((a, b) => a.localeCompare(b))
    .map((dir) => ({ dir, label: dir.slice(dir.lastIndexOf(sep) + 1) || dir }))
}

/** After an in-place edit (e.g. trim overwrite): refresh size + duration, drop the
 *  cached thumbnail reference so it regenerates from the new content. */
export function markMediaEdited(path: string, size: number, durationSecs: number): void {
  getDb()
    .prepare('UPDATE media SET size = ?, duration_secs = ?, thumb_path = NULL WHERE path = ?')
    .run(size, durationSecs, path)
}

/**
 * Explicit per-file category edit. A real change also sets category_locked,
 * so later scans never re-derive this file's category from its folder (F08).
 */
export function setCategory(id: string, category: string): void {
  getDb()
    .prepare(
      'UPDATE media SET category = ?, category_locked = CASE WHEN category <> ? THEN 1 ELSE category_locked END WHERE id = ?'
    )
    .run(category, category, id)
}

export function updateMedia(
  id: string,
  edit: { title: string; description?: string; category: string; tags: string[] }
): void {
  const db = getDb()
  const tx = db.transaction(() => {
    // Only touch description when the caller actually supplies one. Callers that
    // work from a list view would otherwise have to echo a value they never
    // display — and a stale echo silently overwrites the stored text.
    // The editor always sends the category; it only counts as an explicit
    // override (category_locked) when it actually differs from the stored one.
    const lock = 'category_locked = CASE WHEN category <> ? THEN 1 ELSE category_locked END'
    if (edit.description === undefined) {
      db.prepare(`UPDATE media SET title = ?, category = ?, ${lock} WHERE id = ?`).run(
        edit.title,
        edit.category,
        edit.category,
        id
      )
    } else {
      db.prepare(`UPDATE media SET title = ?, description = ?, category = ?, ${lock} WHERE id = ?`).run(
        edit.title,
        edit.description,
        edit.category,
        edit.category,
        id
      )
    }
    db.prepare('DELETE FROM media_tags WHERE media_id = ?').run(id)
    const ins = db.prepare('INSERT OR IGNORE INTO media_tags (media_id, tag) VALUES (?, ?)')
    for (const tag of edit.tags) {
      const t = tag.trim()
      if (t) ins.run(id, t)
    }
  })
  tx()
}

export function setLiked(id: string, liked: boolean): void {
  getDb()
    .prepare('UPDATE media SET liked = ? WHERE id = ?')
    .run(liked ? 1 : 0, id)
}

export function setThumb(id: string, thumbPath: string): void {
  getDb().prepare('UPDATE media SET thumb_path = ? WHERE id = ?').run(thumbPath, id)
}

export function setDuration(id: string, secs: number): void {
  getDb().prepare('UPDATE media SET duration_secs = ? WHERE id = ?').run(secs, id)
}

export function getDuration(id: string): number | null {
  const row = getDb().prepare('SELECT duration_secs FROM media WHERE id = ?').get(id) as
    | { duration_secs: number | null }
    | undefined
  return row?.duration_secs ?? null
}
