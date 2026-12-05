import type { MediaItem, MediaType, PlaylistSummary, PlaylistView, PlaylistViewFilter } from '../../shared/types'
import { getDb } from './connection'
import { listMediaByIds } from './queries'
import { uid } from '../util'

const unicodeSearchConnections = new WeakSet<object>()

interface PlaylistRow {
  id: string
  name: string
  created: string
  count: number
  cover: string | null
  duration: number
  typesCsv: string | null
}

export function listPlaylists(): PlaylistSummary[] {
  const rows = getDb()
    .prepare(
      `SELECT p.id, p.name, p.created,
        (SELECT COUNT(*) FROM playlist_items pi
           JOIN media m ON m.id = pi.media_id
           WHERE pi.playlist_id = p.id) AS count,
        (SELECT m.thumb_path FROM playlist_items pi
           JOIN media m ON m.id = pi.media_id
           WHERE pi.playlist_id = p.id AND m.thumb_path IS NOT NULL
           ORDER BY pi.position LIMIT 1) AS cover,
        (SELECT COALESCE(SUM(m.duration_secs), 0) FROM playlist_items pi
           JOIN media m ON m.id = pi.media_id
           WHERE pi.playlist_id = p.id) AS duration,
        (SELECT GROUP_CONCAT(DISTINCT m.type) FROM playlist_items pi
           JOIN media m ON m.id = pi.media_id
           WHERE pi.playlist_id = p.id) AS typesCsv
       FROM playlists p
       ORDER BY p.created DESC`
    )
    .all() as PlaylistRow[]
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    created: r.created,
    count: r.count,
    cover: r.cover,
    duration: r.duration ?? 0,
    types: (r.typesCsv ? r.typesCsv.split(',') : []) as MediaType[]
  }))
}

export function createPlaylist(name: string): PlaylistSummary {
  const id = uid()
  const created = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO playlists (id, name, created) VALUES (?, ?, ?)')
    .run(id, name, created)
  return { id, name, created, count: 0, cover: null, duration: 0, types: [] }
}

export function renamePlaylist(id: string, name: string): void {
  const value = name.trim()
  if (!value) throw new Error('Bitte einen Namen eingeben.')
  getDb().prepare('UPDATE playlists SET name = ? WHERE id = ?').run(value, id)
}

export function deletePlaylist(id: string): void {
  const db = getDb()
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(id)
    db.prepare('DELETE FROM playlists WHERE id = ?').run(id)
  })
  tx()
}

export function addToPlaylist(playlistId: string, mediaId: string): void {
  const db = getDb()
  const max = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS m FROM playlist_items WHERE playlist_id = ?')
    .get(playlistId) as { m: number }
  db.prepare(
    'INSERT OR IGNORE INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, ?)'
  ).run(playlistId, mediaId, max.m + 1)
}

export function removeFromPlaylist(playlistId: string, mediaId: string): void {
  getDb()
    .prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND media_id = ?')
    .run(playlistId, mediaId)
}

export function getPlaylistItems(playlistId: string): MediaItem[] {
  const rows = getDb()
    .prepare('SELECT media_id FROM playlist_items WHERE playlist_id = ? ORDER BY position')
    .all(playlistId) as { media_id: string }[]
  return listMediaByIds(rows.map((r) => r.media_id))
}

/** Bounded detail source. Existing export/full-list callers retain their original API. */
export function getPlaylistView(playlistId: string, filter: PlaylistViewFilter = {}): PlaylistView {
  const db = getDb()
  const where = ['pi.playlist_id = ?'], params: unknown[] = [playlistId]
  const search = filter.search?.trim().toLowerCase()
  if (search) {
    // Match the previous renderer's full JavaScript Unicode lowercase/includes
    // semantics. SQLite LOWER alone only folds ASCII. Registration is connection
    // local, lazy and does not modify the database or the global search builder.
    if (!unicodeSearchConnections.has(db)) {
      db.function('gt_playlist_lower', { deterministic: true }, (value: unknown) => String(value ?? '').toLowerCase())
      unicodeSearchConnections.add(db)
    }
    where.push('instr(gt_playlist_lower(m.title), ?) > 0')
    params.push(search)
  }
  const types = (filter.types ?? []).filter(t => ['video','image','sound'].includes(t))
  if (types.length) { where.push(`m.type IN (${types.map(() => '?').join(',')})`); params.push(...types) }
  const from = `FROM playlist_items pi JOIN media m ON m.id = pi.media_id WHERE ${where.join(' AND ')}`
  const order = { order: 'pi.position ASC, m.id ASC', date: 'm.filedate DESC, pi.position ASC', length: 'COALESCE(m.duration_secs,0) DESC, pi.position ASC', name: 'm.title COLLATE NOCASE ASC, pi.position ASC' }[filter.sort ?? 'order'] ?? 'pi.position ASC, m.id ASC'
  const totalCount = (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params) as { n: number }).n
  const limit = Math.max(1, Math.min(500, Number.isFinite(filter.limit) ? Math.floor(filter.limit!) : 500))
  let offset = Math.max(0, Number.isFinite(filter.offset) ? Math.floor(filter.offset!) : 0)
  if (filter.anchorId) {
    const row = db.prepare(`SELECT n FROM (SELECT m.id, ROW_NUMBER() OVER (ORDER BY ${order}) - 1 AS n ${from}) WHERE id = ?`).get(...params, filter.anchorId) as {n:number} | undefined
    if (row) offset = Math.floor(row.n / limit) * limit
  }
  const rows = db.prepare(`SELECT m.id ${from} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset) as {id:string}[]
  return { items: listMediaByIds(rows.map(r => r.id)), totalCount, offset }
}
