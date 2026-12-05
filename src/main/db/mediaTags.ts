import { getDb } from './connection'

/** A dedicated edit avoids sending stale title/category fields from the player. */
export function setMediaTags(id: string, value: unknown): void {
  if (typeof id !== 'string' || !Array.isArray(value) || value.length > 200 ||
      value.some(tag => typeof tag !== 'string' || tag.length > 200 || /[\x00-\x1f\x7f]/.test(tag))) {
    throw new Error('Ungültige Tags (höchstens 200 Tags mit je 200 Zeichen).')
  }
  const tags = new Map<string, string>()
  for (const input of value as string[]) {
    const tag = input.trim().normalize('NFC')
    if (tag && !tags.has(tag.toLocaleLowerCase('de'))) tags.set(tag.toLocaleLowerCase('de'), tag)
  }
  const db = getDb()
  db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM media WHERE id = ?').get(id)) throw new Error('Medium ist nicht mehr verfügbar.')
    db.prepare('DELETE FROM media_tags WHERE media_id = ?').run(id)
    const insert = db.prepare('INSERT INTO media_tags (media_id, tag) VALUES (?, ?)')
    for (const tag of tags.values()) insert.run(id, tag)
  })()
}
