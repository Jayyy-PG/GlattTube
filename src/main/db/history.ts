import type { MediaItem } from '../../shared/types'
import { getDb } from './connection'
import { listMediaByIds } from './queries'

const MAX_HISTORY = 100

/** Record a play; keeps only the most recent entry per media and trims to a cap. */
export function recordHistory(mediaId: string): void {
  const db = getDb()
  const now = new Date().toISOString()
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM history WHERE media_id = ?').run(mediaId)
    db.prepare('INSERT INTO history (media_id, at) VALUES (?, ?)').run(mediaId, now)
    db.prepare(
      `DELETE FROM history WHERE media_id IN (
         SELECT media_id FROM history ORDER BY at DESC LIMIT -1 OFFSET ?
       )`
    ).run(MAX_HISTORY)
  })
  tx()
}

/** Media in history, most recent first (skips entries whose file is gone). */
export function listHistory(): MediaItem[] {
  const rows = getDb()
    .prepare('SELECT media_id FROM history ORDER BY at DESC')
    .all() as { media_id: string }[]
  return listMediaByIds(rows.map((r) => r.media_id))
}

export function clearHistory(): void {
  getDb().prepare('DELETE FROM history').run()
}
