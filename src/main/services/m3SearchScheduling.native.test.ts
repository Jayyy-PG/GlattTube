import { afterEach, expect, it, vi } from 'vitest'
import * as threads from 'worker_threads'
vi.mock('worker_threads', async original => ({ ...await original<typeof import('worker_threads')>() }))
afterEach(async () => { await (await import('./searchRead')).stopSearchReads(); (await import('../db/connection')).closeDb(); vi.restoreAllMocks() })

it('B2 reuses a SQLite worker for independent reads without retaining its database connection', async () => {
  vi.resetModules()
  const { setupProfiles, ipc } = await import('../test/fixtures')
  const { getDb, closeDb } = await import('../db/connection')
  const { registerLibraryIpc } = await import('../ipc/library')
  const { stopSearchReads } = await import('./searchRead')
  setupProfiles(['A']); registerLibraryIpc(() => null)
  getDb().exec('DELETE FROM media')
  getDb().exec("INSERT INTO media(id,path,type,title,added,filedate) VALUES('one','one','video','Clip','2024','2024')")
  const RealWorker = threads.Worker
  const launches = vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) { return new RealWorker(source, options) }) as never)
  try {
    expect(await ipc('library:count', { search: 'clip' })).toBe(1)
    expect(await ipc('library:list', { search: 'clip', limit: 500 })).toMatchObject([{ id: 'one' }])
    expect(launches).toHaveBeenCalledTimes(1)
  } finally { await stopSearchReads(); closeDb() }
})

it('B2 drops obsolete pending UI queries but completes independent requests and the latest exact page', async () => {
  vi.resetModules()
  const { setupProfiles, ipc } = await import('../test/fixtures')
  const { getDb, closeDb } = await import('../db/connection')
  const { registerLibraryIpc } = await import('../ipc/library')
  const { stopSearchReads } = await import('./searchRead')
  const { listEffectiveMedia, countEffectiveMedia } = await import('../db/queries')
  setupProfiles(['A']); registerLibraryIpc(() => null)
  getDb().exec('DELETE FROM media')
  const db = getDb()
  db.transaction(() => {
    const insert = db.prepare("INSERT INTO media(id,path,type,title,category,added,filedate) VALUES(?,?,'video','Clip','Folder','2024','2024')")
    for (let n = 0; n < 1600; n++) { insert.run(`m${n}`, `path${n}`); db.prepare('INSERT INTO media_tags VALUES(?,?)').run(`m${n}`, 'tag') }
  })()
  const RealWorker = threads.Worker, barrier = new Int32Array(new SharedArrayBuffer(4))
  const launches = vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) { return new RealWorker(`Atomics.wait(require('worker_threads').workerData.barrier,0,0,5000);\n${source}`, { ...options, workerData: { ...options.workerData, barrier } }) }) as never)
  const independent = ipc('library:count', { search: 'clip' })
  const old = Array.from({ length: 30 }, (_, n) => ipc('library:view', { search: `old-${n}` }, { __profile: 'A' }))
  const filter = { search: 'tag', category: 'Folder', sort: 'title' as const, dir: 'asc' as const, offset: 1000, limit: 500 }
  const expected = { items: listEffectiveMedia(filter, {}), totalCount: countEffectiveMedia(filter, {}) }
  const latest = ipc('library:view', filter, { __profile: 'A' })
  Atomics.store(barrier, 0, 1); Atomics.notify(barrier, 0)
  try {
    expect(await independent).toBe(1600)
    expect(await Promise.all(old)).toEqual(Array.from({ length: 30 }, () => ({ items: [], totalCount: 0 })))
    expect(await latest).toEqual(expected)
    expect(launches).toHaveBeenCalledTimes(1)
    expect((await ipc<{ items: unknown[] }>('library:view', { ...filter, offset: 1500 }, { __profile: 'A' })).items).toHaveLength(100)
  } finally { await stopSearchReads(); closeDb() }
})

it('B2 worker failure rejects its read, recovers subsequent work and refuses delayed foreign-profile UI delivery', async () => {
  vi.resetModules()
  const { setupProfiles, ipc } = await import('../test/fixtures')
  const { getDb, closeDb, switchProfileDb } = await import('../db/connection')
  const { registerLibraryIpc } = await import('../ipc/library')
  const { stopSearchReads } = await import('./searchRead')
  const { performSwitch } = await import('./profileSession')
  const { setActiveProfileId } = await import('./config')
  const { dbPath } = setupProfiles(['A', 'B']); registerLibraryIpc(() => null)
  getDb().exec('DELETE FROM media')
  getDb().exec("INSERT INTO media(id,path,type,title,added,filedate) VALUES('one','one','video','Clip','2024','2024')")
  const RealWorker = threads.Worker
  let crash = true
  vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) {
    const script = crash ? "throw new Error('injected search loss')" : source; crash = false
    return new RealWorker(script, options)
  }) as never)
  try {
    await expect(ipc('library:count', { search: 'clip' })).rejects.toThrow('injected search loss')
    expect(await ipc('library:count', { search: 'clip' })).toBe(1)
    const old = ipc('library:view', { search: 'clip' }, { __profile: 'A' })
    await performSwitch('B', { stopWatcher: () => {}, openDb: id => switchProfileDb(dbPath(id)), persistActive: setActiveProfileId, startWatcher: () => {} })
    expect(await old).toEqual({ items: [], totalCount: 0 })
    expect(await ipc('library:view', { search: 'clip' }, { __profile: 'A' })).toEqual({ items: [], totalCount: 0 })
    expect(await ipc('library:count', { search: 'clip' })).toBe(0)
  } finally { await stopSearchReads(); closeDb() }
})

it('B2 does not repeat a full count scan when the first positive-size page proves there are no matches', async () => {
  vi.resetModules()
  const { setupProfiles, ipc } = await import('../test/fixtures')
  const { getDb } = await import('../db/connection')
  const { registerLibraryIpc } = await import('../ipc/library')
  setupProfiles(['A']); registerLibraryIpc(() => null); getDb().exec('DELETE FROM media')
  const RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) {
    const worker = new RealWorker(source, options), post = worker.postMessage.bind(worker)
    worker.postMessage = job => { if (job.count) job.count.sql = 'SELECT nonexistent_count_function()'; post(job) }
    return worker
  }) as never)
  expect(await ipc('library:view', { search: 'no-match', offset: 0, limit: 500 }, { __profile: 'A' })).toEqual({ items: [], totalCount: 0 })
  // A deep empty page or limit zero proves nothing about the matching total.
  await expect(ipc('library:view', { search: 'no-match', offset: 500, limit: 500 }, { __profile: 'A' })).rejects.toThrow('nonexistent_count_function')
  await expect(ipc('library:view', { search: 'no-match', offset: 0, limit: 0 }, { __profile: 'A' })).rejects.toThrow('nonexistent_count_function')
})

it('B2 refuses excess independent requests explicitly instead of evicting an admitted count', async () => {
  vi.resetModules()
  const { setupProfiles, ipc } = await import('../test/fixtures')
  const { getDb } = await import('../db/connection')
  const { registerLibraryIpc } = await import('../ipc/library')
  setupProfiles(['A']); registerLibraryIpc(() => null); getDb().exec("DELETE FROM media; INSERT INTO media(id,path,type,title,added,filedate) VALUES('one','one','video','Clip','2024','2024')")
  const RealWorker = threads.Worker, barrier = new Int32Array(new SharedArrayBuffer(4))
  vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) { return new RealWorker(`Atomics.wait(require('worker_threads').workerData.barrier,0,0,5000);\n${source}`, { ...options, workerData: { ...options.workerData, barrier } }) }) as never)
  const admitted = Array.from({ length: 16 }, () => ipc('library:count', { search: 'clip' }))
  try { await expect(ipc('library:count', { search: 'clip' })).rejects.toThrow('Search queue full') }
  finally { Atomics.store(barrier, 0, 1); Atomics.notify(barrier, 0) }
  expect(await Promise.all(admitted)).toEqual(Array(16).fill(1))
})
