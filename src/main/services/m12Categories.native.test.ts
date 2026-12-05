import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { getMedia, renameCategory as renameRoot, retireMediaByPath, upsertMedia } from '../db/queries'
import { applySchema } from '../db/schema'
import { mergeCategories, renameCategory } from './categories'
import { dedupeLibrary } from './dedupe'
import { importFolders } from './import'
import { saveProfileSettings } from './config'
import { makeTree, setupProfiles } from '../test/fixtures'

const trees: string[] = []
afterEach(() => { for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true }) })
function row(path: string, category: string, sourceCategory = 'Folder') {
  upsertMedia({ id: mediaId(path), path, category, sourceCategory, title: 'clip', type: 'video', root: '',
    added: '2020', filedate: '2020', size: readFileSync(path).length })
}
describe('M1.2 historical categories', () => {
  it.each([false, true])('keeps conflicting unlocked legacy categories (pre-lock migration: %s)', async (legacy) => {
    setupProfiles(['A'])
    const t = makeTree({ 'a/clip.mp4': 'SAME', 'b/clip.mp4': 'SAME' }); trees.push(t)
    const a = join(t, 'a', 'clip.mp4'), b = join(t, 'b', 'clip.mp4')
    row(a, 'Manual A'); row(b, 'Manual B')
    if (legacy) {
      getDb().exec('ALTER TABLE media DROP COLUMN category_locked')
      getDb().pragma('user_version = 1')
    }
    applySchema(getDb())
    expect((await dedupeLibrary()).removed).toBe(0)
    expect(getMedia(mediaId(a))?.category).toBe('Manual A')
    expect(getMedia(mediaId(b))?.category).toBe('Manual B')
  })
  it.each([0, 1])('restores a retired category through rename/merge chains (lock %i)', async (lock) => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    setupProfiles(['A'], { A: { folders: [t] } })
    await importFolders([t], 'A')
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    getDb().prepare('UPDATE media SET category = ?, category_locked = ? WHERE id = ?').run('Manual', lock, id)
    retireMediaByPath(path)
    renameCategory('Manual', 'Renamed')
    mergeCategories(['Renamed'], 'Merged')
    renameCategory('Merged', 'Final')
    await importFolders([t], 'A')
    expect(getMedia(id)?.category).toBe('Final')
  })
  it('applies a root-specific rename to retired rows in that root only', async () => {
    const t = makeTree({ 'one/Folder/clip.mp4': 'ONE', 'two/Folder/clip.mp4': 'TWO' }); trees.push(t)
    const one = join(t, 'one'), two = join(t, 'two')
    setupProfiles(['A'])
    await importFolders([one, two], 'A')
    const a = join(one, 'Folder', 'clip.mp4'), b = join(two, 'Folder', 'clip.mp4')
    retireMediaByPath(a); retireMediaByPath(b)
    renameRoot(one, 'Folder', 'Current')
    await importFolders([one, two], 'A')
    expect(getMedia(mediaId(a))?.category).toBe('Current')
    expect(getMedia(mediaId(b))?.category).toBe('Folder')
  })

  it('migrates an old rootless tombstone and resolves aliases already persisted before M1.2', async () => {
    const t = makeTree({ 'Folder/clip.mp4': 'DATA' }); trees.push(t)
    setupProfiles(['A'])
    await importFolders([t], 'A')
    const path = join(t, 'Folder', 'clip.mp4'), id = mediaId(path)
    retireMediaByPath(path)
    getDb().exec('ALTER TABLE media_retired DROP COLUMN root')
    applySchema(getDb()); applySchema(getDb())
    saveProfileSettings('A', { folders: [t], categoryAliases: { Folder: 'Middle', Middle: 'Final' } })
    await importFolders([t], 'A')
    expect(getMedia(id)?.category).toBe('Final')
    expect(getDb().prepare('SELECT * FROM media_retired').all()).toEqual([])
  })
})
