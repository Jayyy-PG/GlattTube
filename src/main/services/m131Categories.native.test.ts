import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { closeDb, getDb, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { getMedia } from '../db/queries'
import { applySchema } from '../db/schema'
import { registerCategoriesIpc } from '../ipc/categories'
import { registerContentIpc } from '../ipc/content'
import { registerLibraryIpc } from '../ipc/library'
import { switchToProfile } from '../ipc/profiles'
import { getProfileSettings } from './config'
import { ipc, makeTree, queryFile, setupProfiles } from '../test/fixtures'

const trees: string[] = []
beforeAll(() => {
  registerCategoriesIpc()
  registerContentIpc()
  registerLibraryIpc(() => null)
})
afterEach(() => {
  for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tree(): string {
  // Keep the root nonempty so the real full-sync safety check permits retirement.
  const root = makeTree({ 'Folder/clip.mp4': 'CLIP', 'Other/anchor.mp4': 'ANCHOR' })
  trees.push(root)
  return root
}
const bound = (profile: string, channel: string, ...args: unknown[]) =>
  ipc(channel, ...args, { __profile: profile })
const scan = (profile = 'A') => bound(profile, 'library:rescanAll', true)
async function retire(root: string, profile = 'A'): Promise<void> {
  const path = join(root, 'Folder', 'clip.mp4')
  // Preserve the physical original; a new lookalike must not inherit its metadata.
  renameSync(path, path + '.parked')
  await scan(profile)
  expect(getMedia(mediaId(path))).toBeNull()
  expect(getDb().prepare('SELECT id FROM media_retired WHERE id = ?').get(mediaId(path)))
    .toEqual({ id: mediaId(path) })
}
function metadata(id: string) {
  const db = getDb()
  return {
    media: db.prepare('SELECT id, path, title, description, liked, added, duration_secs FROM media WHERE id = ?').get(id),
    tags: db.prepare('SELECT * FROM media_tags WHERE media_id = ? ORDER BY tag').all(id),
    playlists: db.prepare('SELECT * FROM playlist_items WHERE media_id = ? ORDER BY playlist_id').all(id),
    history: db.prepare('SELECT * FROM history WHERE media_id = ?').all(id)
  }
}
function expectOverride(id: string, category = 'Folder'): void {
  expect(getMedia(id)).toMatchObject({ id, category })
  expect(getDb().prepare('SELECT category_locked, category_derived FROM media WHERE id = ?').get(id))
    .toEqual({ category_locked: 1, category_derived: 0 })
}

describe('M1.3.1 F4 production IPC category preservation', () => {
  it('does not mark unchanged or empty root rename input as a new user decision', async () => {
    const root = tree()
    setupProfiles(['A'], { A: { folders: [root] } })
    await scan()
    const before = getDb().prepare('SELECT * FROM media ORDER BY id').all()
    await bound('A', 'library:renameCategory', root, 'Folder', 'Folder')
    await bound('A', 'library:renameCategory', root, 'Folder', '   ')
    expect(getDb().prepare('SELECT * FROM media ORDER BY id').all()).toEqual(before)
  })

  it.each([
    { retiredRename: false, chain: false },
    { retiredRename: true, chain: false },
    { retiredRename: false, chain: true },
    { retiredRename: true, chain: true }
  ])('preserves explicit root rename after restart and repeated rescans: %j', async ({ retiredRename, chain }) => {
    const root = tree(), otherRoot = tree()
    const { dbPath } = setupProfiles(['A'], { A: { folders: [root, otherRoot] } })
    const path = join(root, 'Folder', 'clip.mp4'), id = mediaId(path)
    await bound('A', 'library:importPaths', [root, otherRoot])
    await bound('A', 'media:update', id, { title: 'My title', description: 'My description', category: 'Folder', tags: ['kept'] })
    await bound('A', 'library:setLiked', id, true)
    const playlist = await ipc<{ id: string }>('playlist:create', 'Saved', { __profile: 'A' })
    await bound('A', 'playlist:addItem', playlist.id, id)
    await bound('A', 'history:record', id)
    const before = metadata(id)
    // The metadata editor echoed the original category; it must not hide F4 by locking it.
    expect(getDb().prepare('SELECT category_locked, category_derived FROM media WHERE id = ?').get(id))
      .toEqual({ category_locked: 0, category_derived: 1 })
    await bound('A', 'categories:rename', 'Folder', 'Renamed')
    if (chain) await bound('A', 'categories:rename', 'Renamed', 'Final')
    const globalName = chain ? 'Final' : 'Renamed'
    if (retiredRename) await retire(root)
    await bound('A', 'library:renameCategory', root, globalName, 'Folder')
    if (!retiredRename) await retire(root)
    closeDb()
    switchProfileDb(dbPath('A'))
    renameSync(path + '.parked', path)
    for (let cycle = 0; cycle < 3; cycle++) {
      await scan()
      // Original F4 assertion: before the fix this is Renamed (or Final).
      expectOverride(id)
      expect(metadata(id)).toEqual(before)
      expect(getMedia(mediaId(join(otherRoot, 'Folder', 'clip.mp4')))?.category).toBe(globalName)
    }
    // A new file still follows the global alias; the override is scoped to existing root rows.
    writeFileSync(join(root, 'Folder', 'new.mp4'), 'NEW CLIP')
    await scan()
    expect(getMedia(mediaId(join(root, 'Folder', 'new.mp4')))?.category).toBe(globalName)
    expect(getProfileSettings('A').categoryAliases?.Folder).toBe(globalName)
  })

  it.each(['locked', 'legacy'])('preserves %s records through explicit root rename and retirement', async (kind) => {
    const root = tree()
    const { dbPath } = setupProfiles(['A'], { A: { folders: [root] } })
    const path = join(root, 'Folder', 'clip.mp4'), id = mediaId(path)
    await scan()
    await bound('A', 'categories:rename', 'Folder', 'Renamed')
    if (kind === 'locked') {
      await bound('A', 'library:setCategory', id, 'Manual')
    } else {
      // Reconstruct a pre-provenance schema and run the real idempotent migration.
      getDb().exec('ALTER TABLE media DROP COLUMN category_derived; ALTER TABLE media_retired DROP COLUMN category_derived')
      applySchema(getDb())
      applySchema(getDb())
      expect(getDb().prepare('SELECT category_derived FROM media WHERE id = ?').get(id)).toEqual({ category_derived: 0 })
    }
    await bound('A', 'library:renameCategory', root, kind === 'locked' ? 'Manual' : 'Renamed', 'Folder')
    await retire(root)
    closeDb()
    switchProfileDb(dbPath('A'))
    renameSync(path + '.parked', path)
    await scan()
    expectOverride(id)
  })

  it('continues applying later explicit global renames and merges to active and retired overrides', async () => {
    const root = tree()
    const { dbPath } = setupProfiles(['A'], { A: { folders: [root] } })
    const path = join(root, 'Folder', 'clip.mp4'), id = mediaId(path)
    await scan()
    await bound('A', 'categories:rename', 'Folder', 'Renamed')
    await bound('A', 'library:renameCategory', root, 'Renamed', 'Folder')
    await bound('A', 'library:renameCategoryGlobal', 'Folder', 'Visible')
    expect(getMedia(id)?.category).toBe('Visible')
    await bound('A', 'categories:rename', 'Visible', 'Later')
    await retire(root)
    await bound('A', 'categories:merge', ['Later'], 'Merged')
    closeDb()
    switchProfileDb(dbPath('A'))
    renameSync(path + '.parked', path)
    await scan()
    expectOverride(id, 'Merged')
  })

  it('isolates identical category names and paths in two real profile databases', async () => {
    const root = tree(), path = join(root, 'Folder', 'clip.mp4'), id = mediaId(path)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] }, B: { folders: [root] } })
    for (const profile of ['A', 'B']) {
      expect((await switchToProfile(profile, () => null)).ok).toBe(true)
      await scan(profile)
      await bound(profile, 'categories:rename', 'Folder', `Renamed ${profile}`)
    }
    expect((await switchToProfile('A', () => null)).ok).toBe(true)
    const beforeB = queryFile(dbPath('B'), 'SELECT * FROM media ORDER BY id')
    const aliasesB = getProfileSettings('B').categoryAliases
    await bound('A', 'library:renameCategory', root, 'Renamed A', 'Folder')
    await retire(root)
    closeDb()
    switchProfileDb(dbPath('A'))
    renameSync(path + '.parked', path)
    await scan('A')
    expectOverride(id)
    expect(queryFile(dbPath('B'), 'SELECT * FROM media ORDER BY id')).toEqual(beforeB)
    expect(getProfileSettings('B').categoryAliases).toEqual(aliasesB)
    expect((await switchToProfile('B', () => null)).ok).toBe(true)
    await retire(root, 'B')
    closeDb()
    switchProfileDb(dbPath('B'))
    renameSync(path + '.parked', path)
    await scan('B')
    expect(getMedia(id)?.category).toBe('Renamed B')
  })
})
