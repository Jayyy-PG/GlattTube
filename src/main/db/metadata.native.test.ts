/**
 * Checkpoint C (F08/F09/F07) against a real DB: user categories survive
 * rescans, references survive moves/renames, and only byte-identical files
 * are ever de-duplicated.
 */
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getCurrentDbFile, getDb, switchProfileDb } from './connection'
import { mediaId } from './id'
import { addToPlaylist, createPlaylist, getPlaylistItems } from './playlists'
import { recordHistory } from './history'
import { getMedia, migrateMediaRefs, setCategory, setLiked, updateMedia } from './queries'
import { getActiveProfile, getProfileSettings, saveProfileSettings } from '../services/config'
import { renameCategory as renameCategoryEverywhere } from '../services/categories'
import { dedupeLibrary, fileFingerprint } from '../services/dedupe'
import { importFolders } from '../services/import'
import { rescanProfile } from '../services/maintenance'
import { makeTree, setupProfiles, userDataDir } from '../test/fixtures'

const trees: string[] = []
afterEach(() => {
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

async function library(spec: Record<string, string | Buffer>): Promise<string> {
  const root = makeTree({})
  trees.push(root)
  for (const [rel, content] of Object.entries(spec)) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  setupProfiles(['A'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  return root
}
const rescan = (root: string): ReturnType<typeof rescanProfile> => rescanProfile(getActiveProfile(), [root], true)
const categoryOf = (path: string): string => getMedia(mediaId(path))!.category

function addComment(mediaKey: string, id: string, text: string, at: string): void {
  getDb().prepare('INSERT INTO comments (id, media_id, text, at) VALUES (?, ?, ?, ?)').run(id, mediaKey, text, at)
}
function commentsOf(mediaKey: string): { id: string; text: string; at: string }[] {
  return getDb().prepare('SELECT id, text, at FROM comments WHERE media_id = ? ORDER BY id').all(mediaKey) as never
}
function tagsOf(mediaKey: string): string[] {
  return (getDb().prepare('SELECT tag FROM media_tags WHERE media_id = ? ORDER BY tag').all(mediaKey) as { tag: string }[]).map((r) => r.tag)
}

describe('F08 — user-edited categories survive rescans', () => {
  it('a category set via "Kategorie ändern" survives a full rescan (and the id stays stable)', async () => {
    const root = await library({ 'Valorant/ace.mp4': 'v' })
    const path = join(root, 'Valorant', 'ace.mp4')
    const id = mediaId(path)
    setCategory(id, 'Best of')
    await rescan(root)
    await rescan(root)
    expect(categoryOf(path)).toBe('Best of')
    expect(getMedia(id)!.id).toBe(id)
    const row = getDb().prepare('SELECT source_category, category_locked FROM media WHERE id = ?').get(id)
    expect(row).toEqual({ source_category: 'Valorant', category_locked: 1 })
  })

  it('a category edited in the media editor survives; a title-only edit does not lock it', async () => {
    const root = await library({ 'A/x.mp4': '1', 'A/y.mp4': '2' })
    const x = join(root, 'A', 'x.mp4')
    const y = join(root, 'A', 'y.mp4')
    updateMedia(mediaId(x), { title: 'X', category: 'Eigene', tags: ['t'] })
    updateMedia(mediaId(y), { title: 'Y neu', category: 'A', tags: [] }) // category unchanged
    await rescan(root)
    expect(categoryOf(x)).toBe('Eigene')
    expect(getMedia(mediaId(y))!.title).toBe('Y neu')
    const locked = getDb().prepare('SELECT category_locked AS l FROM media WHERE id = ?')
    expect(locked.get(mediaId(x))).toEqual({ l: 1 })
    expect(locked.get(mediaId(y))).toEqual({ l: 0 })
  })

  it('persistent alias renames still apply, to existing AND newly added files', async () => {
    const root = await library({ 'gta5/a.mp4': '1' })
    renameCategoryEverywhere('gta5', 'GTA V')
    writeFileSync(join(root, 'gta5', 'b.mp4'), '2')
    await rescan(root)
    expect(categoryOf(join(root, 'gta5', 'a.mp4'))).toBe('GTA V')
    expect(categoryOf(join(root, 'gta5', 'b.mp4'))).toBe('GTA V')
    expect(getProfileSettings('A').categoryAliases).toEqual({ gta5: 'GTA V' })
  })

  it('an edit made before category_locked existed (legacy, unlocked) survives too — same source folder', async () => {
    const root = await library({ 'Clips/old.mp4': '1' })
    const path = join(root, 'Clips', 'old.mp4')
    getDb().prepare('UPDATE media SET category = ? WHERE path = ?').run('Handverlesen', path) // as old builds did
    await rescan(root)
    expect(categoryOf(path)).toBe('Handverlesen')
  })

  it('an UNLOCKED row whose folder-derived source really changed is re-derived; a locked one is kept', async () => {
    const outer = await library({ 'Sub/u.mp4': '1', 'Sub/l.mp4': '2' })
    setCategory(mediaId(join(outer, 'Sub', 'l.mp4')), 'Gesperrt')
    // The user now ALSO watches the subfolder itself as a root → source becomes 'Allgemein'.
    await importFolders([join(outer, 'Sub')], 'A')
    expect(categoryOf(join(outer, 'Sub', 'u.mp4'))).toBe('Allgemein')
    expect(categoryOf(join(outer, 'Sub', 'l.mp4'))).toBe('Gesperrt')
  })
})

describe('schema migration (old databases)', () => {
  it('adds category_locked + source_category to a legacy DB idempotently, without touching categories', () => {
    setupProfiles(['A'])
    const legacyFile = join(userDataDir(), `legacy-${Date.now()}.db`)
    const legacy = new Database(legacyFile)
    legacy.exec(`CREATE TABLE media (
      id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Allgemein',
      root TEXT NOT NULL DEFAULT '', liked INTEGER NOT NULL DEFAULT 0, added TEXT NOT NULL,
      filedate TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, duration_secs REAL, thumb_path TEXT);
      CREATE TABLE playlist_items (playlist_id TEXT NOT NULL, media_id TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (playlist_id, media_id));`)
    legacy
      .prepare("INSERT INTO media (id, path, type, title, category, root, added, filedate) VALUES ('m1', 'C:\\r\\Ordner\\a.mp4', 'video', 'a', 'Meine Kategorie', 'C:\\r', 'x', 'y')")
      .run()
    legacy.close()

    switchProfileDb(legacyFile) // applySchema + migrate
    switchProfileDb(join(userDataDir(), `other-${Date.now()}.db`))
    switchProfileDb(legacyFile) // second open: must be a no-op
    expect(getCurrentDbFile()).toBe(legacyFile)
    const row = getDb().prepare('SELECT category, source_category, category_locked FROM media').get()
    expect(row).toEqual({ category: 'Meine Kategorie', source_category: 'Ordner', category_locked: 0 })
    expect(getDb().pragma('user_version', { simple: true })).toBe(3)
    const indexes = (getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name)
    expect(indexes).toContain('idx_media_source_category')
    expect(indexes).toContain('idx_playlist_items_media_playlist')
  })
})

describe('F09 — references survive move/rename (migrateMediaRefs)', () => {
  function seed(path: string): string {
    const id = mediaId(path)
    getDb()
      .prepare(
        `INSERT INTO media (id, path, type, title, description, category, source_category, root, liked, added, filedate, size, duration_secs)
         VALUES (?, ?, 'video', 'Titel', 'Beschreibung', 'Kat', 'Ordner', 'C:\\r', 1, '2020-01-01', '2019-05-05', 42, 12.5)`
      )
      .run(id, path)
    return id
  }

  it('keeps one comment, many comments, tags, playlists (with position), history and all user metadata', () => {
    setupProfiles(['A'])
    const from = 'C:\\r\\Ordner\\clip.mp4'
    const to = 'C:\\r\\Neu\\clip.mp4'
    const oldId = seed(from)
    addComment(oldId, 'c1', 'erster', '2024-01-01')
    addComment(oldId, 'c2', 'zweiter', '2024-01-02')
    addComment(oldId, 'c3', 'dritter', '2024-01-03')
    updateMedia(oldId, { title: 'Titel', category: 'Kat', tags: ['b', 'a'] })
    const pl = createPlaylist('Liste')
    addToPlaylist(pl.id, mediaId('C:\\r\\other.mp4'))
    addToPlaylist(pl.id, oldId)
    recordHistory(oldId)

    migrateMediaRefs(from, to, { category: 'Neu', root: 'C:\\r' })
    const newId = mediaId(to)
    expect(commentsOf(newId)).toEqual([
      { id: 'c1', text: 'erster', at: '2024-01-01' },
      { id: 'c2', text: 'zweiter', at: '2024-01-02' },
      { id: 'c3', text: 'dritter', at: '2024-01-03' }
    ])
    expect(commentsOf(oldId)).toEqual([])
    expect(tagsOf(newId)).toEqual(['a', 'b'])
    expect(getDb().prepare('SELECT media_id, position FROM playlist_items WHERE playlist_id = ? ORDER BY position').all(pl.id)).toEqual([
      { media_id: mediaId('C:\\r\\other.mp4'), position: 0 },
      { media_id: newId, position: 1 }
    ])
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM history WHERE media_id = ?').get(newId)).toEqual({ n: 1 })
    expect(getDb().prepare('SELECT title, description, liked, added, filedate, size, duration_secs FROM media WHERE id = ?').get(newId)).toEqual({
      title: 'Titel', description: 'Beschreibung', liked: 1, added: '2020-01-01', filedate: '2019-05-05', size: 42, duration_secs: 12.5
    })
    expect(getMedia(oldId)).toBeNull()
  })

  it('rename keeps comments too', () => {
    setupProfiles(['A'])
    const oldId = seed('C:\\r\\Ordner\\a.mp4')
    addComment(oldId, 'k1', 'notiz', '2024-02-02')
    migrateMediaRefs('C:\\r\\Ordner\\a.mp4', 'C:\\r\\Ordner\\b.mp4', { title: 'b' })
    expect(commentsOf(mediaId('C:\\r\\Ordner\\b.mp4'))).toEqual([{ id: 'k1', text: 'notiz', at: '2024-02-02' }])
  })

  it('target row already present (watcher was faster): references are merged, nothing lost', () => {
    setupProfiles(['A'])
    const oldId = seed('C:\\r\\Ordner\\m.mp4')
    const targetId = seed('C:\\r\\Ziel\\m.mp4')
    addComment(oldId, 'old-1', 'von alt', '2024-01-01')
    addComment(targetId, 'tgt-1', 'vom Ziel', '2024-01-02')
    updateMedia(oldId, { title: 'Titel', category: 'Kat', tags: ['x', 'shared'] })
    updateMedia(targetId, { title: 'Titel', category: 'Kat', tags: ['shared'] })
    const pl = createPlaylist('P')
    addToPlaylist(pl.id, oldId)
    addToPlaylist(pl.id, targetId)

    migrateMediaRefs('C:\\r\\Ordner\\m.mp4', 'C:\\r\\Ziel\\m.mp4')
    expect(commentsOf(targetId).map((c) => c.id)).toEqual(['old-1', 'tgt-1'])
    expect(tagsOf(targetId)).toEqual(['shared', 'x'])
    expect(getPlaylistItems(pl.id).map((m) => m.id)).toEqual([targetId])
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 1 })
  })

  it('is all-or-nothing: a failure mid-transaction leaves the old row and its comments intact', () => {
    setupProfiles(['A'])
    const oldId = seed('C:\\r\\Ordner\\t.mp4')
    addComment(oldId, 'z1', 'bleibt', '2024-03-03')
    getDb().exec(`CREATE TEMP TRIGGER boom BEFORE DELETE ON media BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`)
    try {
      expect(() => migrateMediaRefs('C:\\r\\Ordner\\t.mp4', 'C:\\r\\Neu\\t.mp4')).toThrow('simulated failure')
    } finally {
      getDb().exec('DROP TRIGGER boom')
    }
    expect(getMedia(oldId)?.path).toBe('C:\\r\\Ordner\\t.mp4')
    expect(getMedia(mediaId('C:\\r\\Neu\\t.mp4'))).toBeNull()
    expect(commentsOf(oldId)).toEqual([{ id: 'z1', text: 'bleibt', at: '2024-03-03' }])
  })

  it('a locked category survives a move; an unlocked one follows the destination folder', () => {
    setupProfiles(['A'])
    const lockedId = seed('C:\\r\\Ordner\\l.mp4')
    seed('C:\\r\\Ordner\\u.mp4')
    setCategory(lockedId, 'Persönlich')
    migrateMediaRefs('C:\\r\\Ordner\\l.mp4', 'C:\\r\\Ziel\\l.mp4', { category: 'Ziel', root: 'C:\\r' })
    migrateMediaRefs('C:\\r\\Ordner\\u.mp4', 'C:\\r\\Ziel\\u.mp4', { category: 'Ziel', root: 'C:\\r' })
    expect(getMedia(mediaId('C:\\r\\Ziel\\l.mp4'))!.category).toBe('Persönlich')
    expect(getMedia(mediaId('C:\\r\\Ziel\\u.mp4'))!.category).toBe('Ziel')
  })
})

describe('F07 — only byte-identical files are de-duplicated', () => {
  const SAMPLE = 262144
  function sameEnds(middle: string): Buffer {
    const buf = Buffer.alloc(SAMPLE * 3, 0x41)
    buf.write(middle, SAMPLE + 100) // differs only in the unsampled middle
    return buf
  }

  it('equal size + equal sampled ends + different middle: same fingerprint, but NOT deduplicated', async () => {
    const root = await library({ 'a/one.mp4': sameEnds('ONE'), 'b/two.mp4': sameEnds('TWO') })
    const one = join(root, 'a', 'one.mp4')
    const two = join(root, 'b', 'two.mp4')
    expect(fileFingerprint(one, statSync(one).size)).toBe(fileFingerprint(two, statSync(two).size))
    // Both were imported (the second was not mistaken for a duplicate at import time)…
    expect(getMedia(mediaId(one))).not.toBeNull()
    expect(getMedia(mediaId(two))).not.toBeNull()
    // …and the whole-library dedupe removes nothing.
    expect(await dedupeLibrary()).toEqual({ removed: 0, conflicts: 0 })
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 2 })
    expect(readFileSync(two).includes('TWO')).toBe(true) // files untouched
  })

  it('true duplicates: the newer entry is folded into the original, its metadata merged, both files kept', async () => {
    const root = await library({ 'orig/clip.mp4': sameEnds('SAME') })
    const orig = join(root, 'orig', 'clip.mp4')
    // An exported copy that ended up in the library by an older build (no import-time check).
    const copy = join(root, 'export', 'clip.mp4')
    mkdirSync(join(root, 'export'))
    writeFileSync(copy, sameEnds('SAME'))
    getDb()
      .prepare(
        `INSERT INTO media (id, path, type, title, category, source_category, root, added, filedate, size)
         VALUES (?, ?, 'video', 'Kopie', 'orig', 'export', ?, '2999-01-01', 'x', ?)`
      )
      .run(mediaId(copy), copy, root, statSync(copy).size)
    const pl = createPlaylist('Export')
    addToPlaylist(pl.id, mediaId(copy))
    addComment(mediaId(copy), 'dup-c', 'am Duplikat', '2024-01-01')
    setLiked(mediaId(copy), true)

    expect(await dedupeLibrary()).toEqual({ removed: 1, conflicts: 0 })
    expect(getMedia(mediaId(copy))).toBeNull()
    const kept = getMedia(mediaId(orig))!
    expect(kept.liked).toBe(true)
    expect(getPlaylistItems(pl.id).map((m) => m.id)).toEqual([kept.id])
    expect(commentsOf(kept.id).map((c) => c.id)).toEqual(['dup-c'])
    expect(statSync(copy).size).toBe(statSync(orig).size) // never deletes files
  })

  it('a duplicate whose file is unreadable/missing is kept', async () => {
    const root = await library({ 'a/x.mp4': sameEnds('Q'), 'b/y.mp4': sameEnds('R') })
    rmSync(join(root, 'b', 'y.mp4'))
    expect(await dedupeLibrary()).toEqual({ removed: 0, conflicts: 0 })
  })

  it('import-time: separate identical and look-alike files are both indexed', async () => {
    const root = await library({ 'a/orig.mp4': sameEnds('ORIG') })
    writeFileSync(join(root, 'a', 'exact-copy.mp4'), sameEnds('ORIG'))
    writeFileSync(join(root, 'a', 'lookalike.mp4'), sameEnds('DIFF'))
    await importFolders([root], 'A')
    expect(getMedia(mediaId(join(root, 'a', 'exact-copy.mp4')))).not.toBeNull()
    expect(getMedia(mediaId(join(root, 'a', 'lookalike.mp4')))).not.toBeNull()
  })
})

describe('M1.1 D — dedupe merge safety and conflict policy', () => {
  async function twins(): Promise<{ orig: string; copy: string; origId: string; copyId: string }> {
    const root = await library({ 'a/orig.mp4': 'SAME-CONTENT', 'b/copy.mp4': 'OTHER-CONTENT-' })
    const orig = join(root, 'a', 'orig.mp4')
    const copy = join(root, 'b', 'copy.mp4')
    writeFileSync(copy, 'SAME-CONTENT') // now identical; row for copy predates the change (older build)
    getDb().prepare('UPDATE media SET size = ?, added = ? WHERE path = ?').run(12, '2999-01-01', copy)
    return { orig, copy, origId: mediaId(orig), copyId: mediaId(copy) }
  }

  it('the kept entry vanishing between comparison and merge: nothing removed, nothing moved', async () => {
    const { origId, copyId } = await twins()
    addComment(copyId, 'c-dup', 'am Duplikat', '2024-01-01')
    let fired = false
    const op = {
      isStale: () => {
        if (!fired) {
          fired = true
          getDb().prepare('DELETE FROM media WHERE id = ?').run(origId) // e.g. pruned meanwhile
        }
        return false
      },
      assertWritable: () => undefined
    }
    expect(await dedupeLibrary(op as never)).toEqual({ removed: 0, conflicts: 0 })
    expect(getMedia(copyId)).not.toBeNull()
    expect(commentsOf(copyId).map((c) => c.id)).toEqual(['c-dup']) // not moved to a missing id
    expect(commentsOf(origId)).toEqual([])
  })

  it('conflicting descriptions or locked categories: both entries are kept', async () => {
    const { origId, copyId } = await twins()
    updateMedia(origId, { title: 'orig', description: 'Text A', category: 'a', tags: [] })
    updateMedia(copyId, { title: 'copy', description: 'Text B', category: 'b', tags: [] })
    expect(await dedupeLibrary()).toEqual({ removed: 0, conflicts: 1 })
    getDb().prepare("UPDATE media SET description = '' WHERE id = ?").run(copyId)
    setCategory(origId, 'Kat A')
    setCategory(copyId, 'Kat B')
    expect(await dedupeLibrary()).toEqual({ removed: 0, conflicts: 1 })
    expect(getMedia(origId)?.category).toBe('Kat A')
    expect(getMedia(copyId)?.category).toBe('Kat B')
  })

  it('compatible metadata is merged without loss: custom title, description, locked category, tags, like', async () => {
    const { origId, copyId } = await twins()
    updateMedia(copyId, { title: 'Mein Titel', description: 'Notiz', category: 'Eigene', tags: ['t1'] })
    // Compatible categories must actually agree: unlocked legacy values are
    // not proof that a category is disposable (M1.2).
    updateMedia(origId, { title: 'orig', category: 'Eigene', tags: ['t0'] })
    setLiked(copyId, true)
    expect(await dedupeLibrary()).toEqual({ removed: 1, conflicts: 0 })
    expect(getMedia(origId)).toMatchObject({
      title: 'Mein Titel', description: 'Notiz', category: 'Eigene', liked: true, tags: ['t0', 't1']
    })
  })

  it('an ignored file never suppresses an identical allowed file in a LATER batch either', async () => {
    const root = await library({ 'a/allowed-later.txt': 'x' })
    writeFileSync(join(root, 'a', 'ignored.mp4'), 'IDENTICAL')
    const s = getProfileSettings('A')
    saveProfileSettings('A', { ...s, ignoredPaths: [join(root, 'a', 'ignored.mp4')] })
    await importFolders([root], 'A')
    writeFileSync(join(root, 'a', 'allowed.mp4'), 'IDENTICAL')
    await importFolders([root], 'A')
    expect(getMedia(mediaId(join(root, 'a', 'allowed.mp4')))).not.toBeNull()
  })
})
