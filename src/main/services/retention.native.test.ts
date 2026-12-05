/**
 * M1.1 Checkpoint E: files that go missing are RETIRED, not erased — user
 * metadata comes back when the file does. Real DB, real temp files; chokidar
 * replaced by an emitter where the watcher path is exercised.
 */
import { EventEmitter } from 'events'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fsp, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { getDb, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { addToPlaylist, createPlaylist, getPlaylistItems } from '../db/playlists'
import { getCounts, getMedia, setLiked, updateMedia } from '../db/queries'
import { getActiveProfile, getProfileSettings } from './config'
import { importFolders } from './import'
import { rescanProfile } from './maintenance'
import { startWatcher, stopWatcher } from './watcher'
import { registerLibraryIpc } from '../ipc/library'
import { ipc, makeTree, setupProfiles, until, userDataDir } from '../test/fixtures'

const fake = vi.hoisted(() => ({ emitter: null as null | import('events').EventEmitter }))
vi.mock('./watcherTransport', () => ({
  watcherWorkerCount: () => 0,
  createWatcher: () => {
      const em = new EventEmitter() as EventEmitter & { close: () => Promise<void> }
      em.close = async () => undefined
      fake.emitter = em
      return em
    }
}))

const win = { isDestroyed: () => false, webContents: { send: () => undefined } } as unknown as BrowserWindow
const trees: string[] = []
afterEach(() => {
  stopWatcher()
  vi.restoreAllMocks()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

async function personalized(): Promise<{ root: string; path: string; id: string; bytes: Buffer }> {
  const root = makeTree({ 'Clips/keep.mp4': 'k', 'Clips/mine.mp4': 'MINE' })
  trees.push(root)
  setupProfiles(['A'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  const path = join(root, 'Clips', 'mine.mp4')
  const id = mediaId(path)
  updateMedia(id, { title: 'Mein Titel', description: 'Meine Notiz', category: 'Eigene Kategorie', tags: ['urlaub'] })
  setLiked(id, true)
  const pl = createPlaylist('Lieblinge')
  addToPlaylist(pl.id, id)
  return { root, path, id, bytes: readFileSync(path) }
}
const rescan = (root: string): ReturnType<typeof rescanProfile> => rescanProfile(getActiveProfile(), [root], true)
const expectPersonal = (id: string): void => {
  expect(getMedia(id)).toMatchObject({
    title: 'Mein Titel', description: 'Meine Notiz', category: 'Eigene Kategorie', liked: true, tags: ['urlaub']
  })
  const pl = getDb().prepare('SELECT id FROM playlists').get() as { id: string }
  expect(getPlaylistItems(pl.id).map((m) => m.id)).toEqual([id])
}

describe('retire instead of erase', () => {
  it('missing original: retired with reason/time; the same physical file returns with everything', async () => {
    const { root, path, id } = await personalized()
    renameSync(path, path + '.parked')
    expect((await rescan(root)).removed).toBe(1)
    expect(getMedia(id)).toBeNull()
    expect(getCounts().video).toBe(1)
    const retired = getDb().prepare('SELECT title, reason, retired_at FROM media_retired WHERE id = ?').get(id) as Record<string, string>
    expect(retired).toMatchObject({ title: 'Mein Titel', reason: 'missing' })
    expect(Number.isNaN(Date.parse(retired.retired_at))).toBe(false)
    renameSync(path + '.parked', path)
    await rescan(root)
    expectPersonal(id)
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media_retired').get()).toEqual({ n: 0 })
  })

  it('a drive disconnect + reconnect never loses anything (nothing is even retired)', async () => {
    const { root, id } = await personalized()
    const realReaddir = fsp.readdir.bind(fsp)
    const spy = vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (String(p).startsWith(root)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return realReaddir(p, o)
    }) as never)
    expect((await rescan(root)).removed).toBe(0) // offline
    spy.mockRestore()
    await rescan(root) // online again
    expectPersonal(id)
  })

  it('watcher unlink then the same physical file is put back: metadata restored', async () => {
    const { root, path, id } = await personalized()
    startWatcher([root], win, 'A')
    renameSync(path, path + '.parked')
    fake.emitter!.emit('unlink', path)
    await until(() => getMedia(id) === null, 3000)
    renameSync(path + '.parked', path)
    fake.emitter!.emit('add', path)
    await until(() => getMedia(id) !== null, 3000)
    expectPersonal(id)
  })

  it('a returning file that is identical to another library file is restored, not skipped as a duplicate', async () => {
    const { root, path, id, bytes } = await personalized()
    renameSync(path, path + '.parked')
    await rescan(root)
    writeFileSync(join(root, 'Clips', 'copy-of-mine.mp4'), bytes)
    await rescan(root)
    renameSync(path + '.parked', path)
    await rescan(root)
    expectPersonal(id)
  })

  it('manual "remove from library" still really removes and ignores; re-adding later starts fresh', async () => {
    const { root, path, id } = await personalized()
    registerLibraryIpc(() => win)
    await ipc('library:remove', id, { __profile: 'A' })
    expect(getMedia(id)).toBeNull()
    expect(getProfileSettings('A').ignoredPaths).toContain(path)
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media_retired').get()).toEqual({ n: 0 })
    await rescan(root)
    expect(getMedia(id)).toBeNull() // stays out while ignored
  })
})

describe('migration', () => {
  it('an existing database gains media_retired on open; nothing else changes', () => {
    setupProfiles(['A'])
    const file = join(userDataDir(), `pre-m11-${Date.now()}.db`)
    mkdirSync(userDataDir(), { recursive: true })
    const legacy = new Database(file)
    legacy.exec(`CREATE TABLE media (id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Allgemein', root TEXT NOT NULL DEFAULT '',
      liked INTEGER NOT NULL DEFAULT 0, added TEXT NOT NULL, filedate TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
      duration_secs REAL, thumb_path TEXT);
      INSERT INTO media (id, path, type, title, category, added, filedate) VALUES ('x', 'C:\\a.mp4', 'video', 'Titel', 'K', 'a', 'f');`)
    legacy.close()
    switchProfileDb(file)
    switchProfileDb(file + '.other.db')
    switchProfileDb(file)
    expect(getDb().prepare("SELECT name FROM sqlite_master WHERE name = 'media_retired'").get()).toEqual({ name: 'media_retired' })
    expect(getDb().prepare('SELECT title, category FROM media').all()).toEqual([{ title: 'Titel', category: 'K' }])
  })
})
