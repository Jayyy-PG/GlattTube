import { expect, it } from 'vitest'
import { getDb, switchProfileDb } from '../db/connection'
import { listEffectiveMedia, countEffectiveMedia } from '../db/queries'
import { setActiveProfileId } from './config'
import { performSwitch } from './profileSession'
import { registerLibraryIpc } from '../ipc/library'
import { setupProfiles, ipc } from '../test/fixtures'
import type { MediaItem } from '../../shared/types'

it('keeps production search IPC dispatch responsive at 100k media and 300k tags', async () => {
  setupProfiles(['A']); registerLibraryIpc(() => null)
  const db = getDb()
  db.transaction(() => {
    const media = db.prepare(`INSERT INTO media(id,path,type,title,added,filedate) VALUES(?,?,'video',?,'2024','2024')`)
    const tag = db.prepare('INSERT INTO media_tags VALUES(?,?)')
    for (let n = 0; n < 100000; n++) {
      media.run(`m${n}`, `synthetic/${n}`, `Clip ${n}`)
      for (let k = 0; k < 3; k++) tag.run(`m${n}`, `Tag${k}`)
    }
  })()
  const start = performance.now()
  const job = ipc<MediaItem[]>('library:list', { type: 'video', search: 'kein-treffer-xyz', limit: 500 })
  const dispatchMs = performance.now() - start
  expect(await job).toEqual([])
  console.log('M3_SEARCH_DISPATCH', { dispatchMs, totalMs: performance.now() - start })
  expect(dispatchMs).toBeLessThan(50)
}, 30000)

it('matches row enrichment/counts and discards a delayed A read after switching to B', async () => {
  const { dbPath } = setupProfiles(['A', 'B']); registerLibraryIpc(() => null)
  for (const profile of ['B', 'A']) {
    switchProfileDb(dbPath(profile))
    getDb().prepare("INSERT INTO media(id,path,type,title,category,root,added,filedate,liked) VALUES('same',?,'video','Clip','Folder','root','2024','2024',1)").run(profile)
    for (const tag of ['z', 'a', profile]) getDb().prepare("INSERT INTO media_tags VALUES('same',?)").run(tag)
  }
  const filter = { search: 'clip', limit: 500 }
  expect(await ipc('library:list', filter)).toEqual(listEffectiveMedia(filter, {}))
  expect(await ipc('library:count', filter)).toBe(countEffectiveMedia(filter, {}))
  const lateA = ipc<MediaItem[]>('library:list', filter)
  await performSwitch('B', { stopWatcher: () => {}, openDb: id => switchProfileDb(dbPath(id)), persistActive: setActiveProfileId, startWatcher: () => {} })
  expect(await lateA).toEqual([])
  expect(await ipc<MediaItem[]>('library:list', filter)).toMatchObject([{ id: 'same', path: 'B', liked: true, tags: ['B', 'a', 'z'] }])
})
