import { afterEach, describe, expect, it } from 'vitest'
import { rmSync } from 'fs'
import { join } from 'path'
import { closeDb, getDb, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { getMedia, retireMediaByPath, setCategory } from '../db/queries'
import { applySchema } from '../db/schema'
import { renameCategory } from './categories'
import { saveProfileSettings } from './config'
import { importFolders } from './import'
import { makeTree, setupProfiles } from '../test/fixtures'

const trees: string[] = []
afterEach(() => { for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true }) })
describe('M1.3 F4 explicit category intent', () => {
  it.each([false, true])('preserves a later explicit choice through retirement, repeated scans and restart=%s', async (restart) => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    const { dbPath } = setupProfiles(['A'])
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    await importFolders([t], 'A')
    renameCategory('Folder', 'Renamed'); renameCategory('Renamed', 'Final')
    setCategory(id, 'Folder')
    retireMediaByPath(path)
    if (restart) { closeDb(); switchProfileDb(dbPath('A')) }
    for (let i = 0; i < 3; i++) await importFolders([t], 'A')
    expect(getMedia(id)).toMatchObject({ id, path, category: 'Folder' })
    expect(getDb().prepare('SELECT category_locked FROM media WHERE id = ?').get(id)).toEqual({ category_locked: 1 })
  })

  it('preserves unknown legacy category authorship instead of applying an older alias', async () => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    setupProfiles(['A'])
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    await importFolders([t], 'A')
    retireMediaByPath(path)
    const columns = getDb().prepare('PRAGMA table_info(media_retired)').all() as { name: string }[]
    if (columns.some((c) => c.name === 'source_category')) getDb().exec('ALTER TABLE media_retired DROP COLUMN source_category')
    applySchema(getDb()); applySchema(getDb())
    saveProfileSettings('A', { folders: [t], categoryAliases: { Folder: 'Historical alias' } })
    for (let cycle = 0; cycle < 3; cycle++) {
      await importFolders([t], 'A')
      expect(getMedia(id)?.category).toBe('Folder')
      retireMediaByPath(path)
    }
  })

  it('does not treat a backfilled legacy source category as proof of automatic authorship', async () => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    setupProfiles(['A'])
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    await importFolders([t], 'A')
    const columns = getDb().prepare('PRAGMA table_info(media)').all() as { name: string }[]
    if (columns.some((c) => c.name === 'category_derived')) getDb().exec('ALTER TABLE media DROP COLUMN category_derived')
    getDb().exec('DROP INDEX idx_media_source_category; ALTER TABLE media DROP COLUMN source_category')
    applySchema(getDb()); applySchema(getDb()) // raw folder can be reconstructed; user intent cannot
    saveProfileSettings('A', { folders: [t], categoryAliases: { Folder: 'Older alias' } })
    for (let cycle = 0; cycle < 3; cycle++) {
      retireMediaByPath(path)
      await importFolders([t], 'A')
      expect(getMedia(id)).toMatchObject({ id, category: 'Folder' })
    }
  })

  it('keeps explicit choices isolated across profiles with identical paths and category names', async () => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    const { dbPath } = setupProfiles(['A', 'B'])
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    for (const profile of ['A', 'B']) {
      switchProfileDb(dbPath(profile))
      saveProfileSettings(profile, { folders: [t], categoryAliases: { Folder: `Alias ${profile}` } })
      await importFolders([t], profile)
      setCategory(id, 'Folder'); retireMediaByPath(path)
    }
    for (const profile of ['B', 'A']) {
      switchProfileDb(dbPath(profile)); await importFolders([t], profile)
      expect(getMedia(id)?.category).toBe('Folder')
    }
  })
})
