import { afterEach, expect, it } from 'vitest'
import { renameSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb } from '../db/connection'
import { getMedia, updateMedia } from '../db/queries'
import { makeTree, setupProfiles } from '../test/fixtures'
import { importFolders } from './import'

let root = ''
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })
it('updates a case-only filename without replacing its ID or an explicitly edited title', async () => {
  root = makeTree({ 'clip.mp4': 'synthetic', 'custom.mp4': 'other synthetic' })
  setupProfiles(['A'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  const rows = getDb().prepare('SELECT id,path FROM media ORDER BY path').all() as {id:string;path:string}[]
  updateMedia(rows[1].id, { title: 'Authored title', category: 'Manual', tags: ['Keep'] })
  renameSync(join(root, 'clip.mp4'), join(root, 'CLIP.mp4'))
  renameSync(join(root, 'custom.mp4'), join(root, 'CUSTOM.mp4'))
  await importFolders([root], 'A')
  expect(getMedia(rows[0].id)).toMatchObject({ path: join(root, 'CLIP.mp4'), title: 'CLIP' })
  expect(getMedia(rows[1].id)).toMatchObject({ path: join(root, 'CUSTOM.mp4'), title: 'Authored title', category: 'Manual', tags: ['Keep'] })
})
