import { beforeAll, expect, it } from 'vitest'
import { registerContentIpc } from '../ipc/content'
import { getDb, switchProfileDb, closeDb } from '../db/connection'
import { countEffectiveMedia, getMedia, upsertMedia } from '../db/queries'
import { ipc, setupProfiles } from '../test/fixtures'
import { switchToProfile } from '../ipc/profiles'

beforeAll(() => registerContentIpc())
function seed() {
  upsertMedia({ id: 'shared', path: 'C:\\fixture\\clip.mp4', title: 'Title', category: 'Manual',
    sourceCategory: 'Folder', type: 'video', root: 'C:\\fixture', added: '2020', filedate: '2020', size: 1 })
  getDb().exec("UPDATE media SET category_locked=1, liked=1, description='Keep' WHERE id='shared'")
}
it('changes tags alone, deduplicates and persists across SQLite reopen', async () => {
  const { dbPath } = setupProfiles(['A']); seed()
  const before = getMedia('shared')!
  await ipc('media:setTags', 'shared', [' F1 ', 'f1', 'Race', ''], { __profile: 'A' })
  closeDb(); switchProfileDb(dbPath('A'))
  expect(getMedia('shared')).toEqual({ ...before, tags: ['F1', 'Race'] })
  expect(countEffectiveMedia({ search: 'F1' }, {})).toBe(1)
  expect(getDb().prepare("SELECT category_locked FROM media WHERE id='shared'").get()).toEqual({ category_locked: 1 })
})
it('rejects a delayed A tag edit after switch to B, including identical IDs', async () => {
  const { dbPath } = setupProfiles(['A', 'B']); seed()
  await switchToProfile('B', () => null); seed()
  await expect(ipc('media:setTags', 'shared', ['Wrong'], { __profile: 'A' })).rejects.toThrow(/Profil/)
  expect(getMedia('shared')!.tags).toEqual([])
  switchProfileDb(dbPath('A')); expect(getMedia('shared')!.tags).toEqual([])
})
it('rejects malformed edits and missing media without creating orphan tags', async () => {
  setupProfiles(['A']); seed()
  await expect(ipc('media:setTags', 'shared', ['valid', 42], { __profile: 'A' })).rejects.toThrow()
  await expect(ipc('media:setTags', 'missing', ['valid'], { __profile: 'A' })).rejects.toThrow()
  expect(getDb().prepare('SELECT * FROM media_tags').all()).toEqual([])
})
