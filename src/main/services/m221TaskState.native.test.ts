import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fs, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { addToPlaylist, createPlaylist, getPlaylistItems } from '../db/playlists'
import { getMedia, setLiked } from '../db/queries'
import { registerContentIpc } from '../ipc/content'
import { switchToProfile } from '../ipc/profiles'
import { gate, ipc, makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'
import { trackedImportFolders } from './import'
import { cancelTask, currentActionGeneration, performSwitch, runProfileOperation, taskSnapshot, waitForOperations } from './profileSession'
import { getWatcherStatus, startWatcher, stopWatcher } from './watcher'
import * as transports from './watcherTransport'

const trees: string[] = [], releases: (() => void)[] = []
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
afterEach(async () => {
  releases.splice(0).forEach(r => r()); await stopWatcher(); await waitForOperations(5000)
  vi.restoreAllMocks(); for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})
function fixture(files: Record<string, string>) {
  const root = makeTree(files), dest = makeTree({}); trees.push(root, dest)
  const profiles = setupProfiles(['A', 'B'], { A: { folders: [root] } })
  let transport!: transports.WatcherTransport
  const original = transports.createWatcher
  vi.spyOn(transports, 'createWatcher').mockImplementation(roots => (transport = original(roots)))
  return { root, dest, ...profiles, transport: () => transport,
    monitor: () => taskSnapshot('A', 0, 50).tasks.find(t => t.watcher && !t.completedAt)! }
}

describe('M2.2.1 original production IPC / SQLite / watcher failures', () => {
  it.each(['before', 'multiple', 'mixed', 'copy'] as const)('B2 actual files and SQLite agree for %s export', async scenario => {
    const t = fixture({ 'a.mp4': 'a', 'b.mp4': 'bb', 'c.mp4': 'ccc' })
    await trackedImportFolders([t.root], 'A')
    const playlist = createPlaylist('boundary cases')
    for (const name of ['a.mp4', 'b.mp4', 'c.mp4']) addToPlaylist(playlist.id, mediaId(join(t.root, name)))
    registerContentIpc()
    const previous = new Set(taskSnapshot('A', 0, 50).tasks.map(t => t.id))
    if (scenario === 'mixed') await fs.unlink(join(t.root, 'a.mp4'))
    if (scenario === 'before') {
      const mkdir = fs.mkdir.bind(fs)
      vi.spyOn(fs, 'mkdir').mockImplementation((async (...args: any[]) => {
        if (String(args[0]) === t.dest) {
          const task = taskSnapshot('A').tasks.find(t => t.kind === 'export' && !t.completedAt)!
          expect(cancelTask('A', task.id)).toBe(true)
        }
        return mkdir(...args as [any])
      }) as typeof fs.mkdir)
    }
    if (scenario === 'multiple') {
      const io = await import('./fileOps'), transfer = io.transferFile; let completed = 0
      vi.spyOn(io, 'transferFile').mockImplementation(async (...args) => {
        const result = await transfer(...args)
        if (++completed === 2) {
          const task = taskSnapshot('A').tasks.find(t => t.kind === 'export' && !t.completedAt)!
          expect(cancelTask('A', task.id)).toBe(true)
        }
        return result
      })
    }
    const result = await ipc('playlist:export', playlist.id, t.dest, scenario === 'copy' ? 'copy' : 'move', { __profile: 'A', __generation: currentActionGeneration() })
    const wanted = scenario === 'before' ? { moved: 0, copied: 0, failed: 3 } : scenario === 'copy' ? { moved: 0, copied: 3, failed: 0 } : { moved: 2, copied: 0, failed: 1 }
    expect(result).toMatchObject(wanted)
    const rows = getPlaylistItems(playlist.id)
    for (const [i, name] of ['a.mp4', 'b.mp4', 'c.mp4'].entries()) {
      const transferred = scenario === 'copy' || scenario === 'multiple' && i < 2 || scenario === 'mixed' && i > 0
      expect(existsSync(join(t.dest, name))).toBe(transferred)
      expect(rows[i].path).toBe(transferred && scenario !== 'copy' ? join(t.dest, name) : join(t.root, name))
      if (transferred) expect(readFileSync(join(t.dest, name), 'utf8')).toBe(name[0].repeat(i + 1))
    }
    const task = taskSnapshot('A', 0, 50).tasks.find(t => !previous.has(t.id) && t.kind === 'export')
    if (scenario === 'copy') expect(task).toMatchObject({state:'completed',result:{...wanted,cancelled:false}}) // B1: native Copy also owns a recovery task.
    else expect(task).toMatchObject({ state: scenario === 'before' ? 'cancelled' : 'partial', result: { ...wanted, cancelled: scenario !== 'mixed' } })
  })

  it('B2 finishes a real final atomic move completely despite a cancellation request during transfer', async () => {
    const t = fixture({ 'a.mp4': 'final-real-transfer' })
    await trackedImportFolders([t.root], 'A')
    const playlist = createPlaylist('single file')
    addToPlaylist(playlist.id, mediaId(join(t.root, 'a.mp4')))
    registerContentIpc()
    const io = await import('./fileOps'), transfer = io.transferFile
    vi.spyOn(io, 'transferFile').mockImplementation(async (...args) => {
      const task = taskSnapshot('A').tasks.find(t => t.kind === 'export' && !t.completedAt)!
      expect(cancelTask('A', task.id)).toBe(true)
      expect(taskSnapshot('A').tasks.find(t => t.id === task.id)).toMatchObject({ state: 'running', cancelRequested: true })
      return transfer(...args)
    })
    expect(await ipc('playlist:export', playlist.id, t.dest, 'move', { __profile: 'A', __generation: currentActionGeneration() }))
      .toMatchObject({ total: 1, moved: 1, failed: 0 })
    expect(existsSync(join(t.root, 'a.mp4'))).toBe(false)
    expect(readFileSync(join(t.dest, 'a.mp4'), 'utf8')).toBe('final-real-transfer')
    expect(getPlaylistItems(playlist.id)[0].path).toBe(join(t.dest, 'a.mp4'))
    expect(taskSnapshot('A').tasks.find(t => t.kind === 'export')).toMatchObject({ state: 'completed', cancelRequested: true, result: { cancelled: false, moved: 1, failed: 0 } })
  })

  it('B2 shows a real moved file as partial after cancellation between two moves', async () => {
    const t = fixture({ 'a.mp4': 'first', 'b.mp4': 'second-content' })
    await trackedImportFolders([t.root], 'A')
    const playlist = createPlaylist('fixture')
    for (const name of ['a.mp4', 'b.mp4']) addToPlaylist(playlist.id, mediaId(join(t.root, name)))
    setLiked(mediaId(join(t.root, 'a.mp4')), true)
    registerContentIpc()
    // Cancel after the first real transfer, from the export's next-file boundary.
    const exportModule = await import('./fileOps')
    const transfer = exportModule.transferFile
    vi.spyOn(exportModule, 'transferFile').mockImplementation(async (...args) => {
      const result = await transfer(...args)
      const task = taskSnapshot('A').tasks.find(t => t.kind === 'export' && !t.completedAt)!
      expect(cancelTask('A', task.id)).toBe(true)
      return result
    })
    const result = await ipc('playlist:export', playlist.id, t.dest, 'move', { __profile: 'A', __generation: currentActionGeneration() })
    expect(result).toMatchObject({ moved: 1, failed: 1, copied: 0 })
    expect(existsSync(join(t.root, 'a.mp4'))).toBe(false)
    expect(readFileSync(join(t.dest, 'a.mp4'), 'utf8')).toBe('first')
    expect(existsSync(join(t.root, 'b.mp4'))).toBe(true)
    expect(getPlaylistItems(playlist.id)[0]).toMatchObject({ path: join(t.dest, 'a.mp4'), liked: true })
    expect(taskSnapshot('A').tasks.find(t => t.kind === 'export')).toMatchObject({ state: 'partial', result: { cancelled: true, moved: 1, failed: 1, copied: 0 } })
  })

  it('B3 preserves a failed SQLite reconciliation when switching A to B', async () => {
    const t = fixture({ 'a.mp4': 'a' })
    getDb().exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON media BEGIN SELECT RAISE(FAIL, 'fixture SQLite insert'); END")
    startWatcher([t.root], win, 'A')
    await until(() => t.monitor()?.watcher?.reconciliation === 'degraded')
    const id = t.monitor().id
    expect(t.monitor().counts.databaseErrors).toBe(1)
    expect((await switchToProfile('B', () => win)).ok).toBe(true)
    await until(() => !!taskSnapshot('A').tasks.find(t => t.id === id)?.completedAt)
    expect(taskSnapshot('A').tasks.find(t => t.id === id)).toMatchObject({ profileId: 'A', state: 'failed', counts: { databaseErrors: 1 }, result: { allRootsProcessed: false } })
    expect(mediaPathsIn(t.dbPath('B'))).toEqual([])
    expect((await switchToProfile('A', () => win)).ok).toBe(true)
    expect(taskSnapshot('A', 0, 50).tasks.find(t => t.id === id)).toMatchObject({ state: 'failed', counts: { databaseErrors: 1 } })
  })

  it('B3 retains partial committed work and the failed batch across shutdown', async () => {
    const t = fixture(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`${String(i).padStart(4, '0')}.mp4`, 'x'.repeat(i + 1)])))
    // Seven batches of 64 commit; the last batch fails on its final insert.
    // All 53 entries in that batch must roll back and count as database errors.
    const counts = { imported: 448, databaseErrors: 53 }
    getDb().exec("CREATE TRIGGER fixture_batch BEFORE INSERT ON media WHEN NEW.path LIKE '%0500.mp4' BEGIN SELECT RAISE(FAIL, 'final batch'); END")
    startWatcher([t.root], win, 'A')
    await until(() => t.monitor()?.watcher?.reconciliation === 'degraded', 6000)
    const id = t.monitor().id
    expect(t.monitor().counts).toMatchObject(counts)
    await stopWatcher()
    expect(taskSnapshot('A', 0, 50).tasks.find(t => t.id === id)).toMatchObject({ state: 'partial', counts, result: { allRootsProcessed: false } })
    expect(mediaPathsIn(t.dbPath('A'))).toHaveLength(counts.imported)
  })

  it('B3 replaces a failed pass only with an actually successful retry, then stops once', async () => {
    const t = fixture({ 'a.mp4': 'a' })
    getDb().exec("CREATE TRIGGER fixture_retry BEFORE INSERT ON media BEGIN SELECT RAISE(FAIL, 'retry fixture'); END")
    startWatcher([t.root], win, 'A')
    await until(() => t.monitor()?.watcher?.reconciliation === 'degraded')
    const id = t.monitor().id
    getDb().exec('DROP TRIGGER fixture_retry')
    await until(() => t.monitor().watcher?.reconciliation === 'complete', 5000)
    expect(t.monitor().counts).toMatchObject({ imported: 1, databaseErrors: 0 })
    const first = stopWatcher(), second = stopWatcher(); await Promise.all([first, second])
    const final = taskSnapshot('A', 0, 50).tasks.filter(t => t.id === id)
    expect(final).toHaveLength(1)
    expect(final[0]).toMatchObject({ state: 'completed', result: { allRootsProcessed: true } })
  })

  it('B4 routes the admission-deferred removal flush error through bounded recovery too', async () => {
    const t = fixture({ 'a.mp4': 'a', 'keep.mp4': 'keep' })
    startWatcher([t.root], win, 'A'); await until(() => t.monitor()?.watcher?.reconciliation === 'complete')
    const held = gate(); releases.push(held.open)
    const writer = runProfileOperation('fileop', 'A', () => held.promise)
    const switchAttempt = performSwitch('B', { stopWatcher: () => { throw new Error('must refuse busy switch') }, openDb: () => {}, persistActive: () => {}, startWatcher: () => {} }, { waitMs: 900 })
    getDb().exec("CREATE TRIGGER fixture_deferred BEFORE INSERT ON media_retired BEGIN SELECT RAISE(FAIL, 'deferred retirement'); END")
    const previous = new Set(taskSnapshot('A', 0, 50).tasks.map(t => t.id))
    await fs.unlink(join(t.root, 'a.mp4'))
    try { expect(await switchAttempt).toMatchObject({ ok: false, reason: 'busy' }) }
    finally { held.open(); await writer }
    await until(() => taskSnapshot('A').tasks.some(t => !previous.has(t.id) && t.state === 'failed' && t.issues.some(i => i.code === 'SQLITE_CONSTRAINT_TRIGGER')))
    await until(() => t.monitor().watcher?.reconciliation !== 'complete')
    getDb().exec('DROP TRIGGER fixture_deferred')
    await until(() => t.monitor().watcher?.reconciliation === 'complete', 5000)
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([join(t.root, 'keep.mp4')])
  })

  it('B4 exhausts a persistent retirement failure and does not launch uncontrolled scans', async () => {
    const t = fixture({ 'a.mp4': 'a', 'keep.mp4': 'keep' })
    startWatcher([t.root], win, 'A'); await until(() => t.monitor()?.watcher?.reconciliation === 'complete')
    getDb().exec("CREATE TRIGGER fixture_permanent BEFORE INSERT ON media_retired BEGIN SELECT RAISE(FAIL, 'permanent retirement'); END")
    await fs.unlink(join(t.root, 'a.mp4'))
    await until(() => t.monitor().watcher?.retriesExhausted === true, 7000)
    expect(t.monitor()).toMatchObject({ state: 'failed', watcher: { reconciliation: 'degraded' }, result: { allRootsProcessed: false } })
    const passes = getWatcherStatus().recoveryPasses
    for (let n = 0; n < 100; n++) t.transport().requestReconciliation()
    await new Promise(r => setTimeout(r, 600))
    expect(getWatcherStatus().recoveryPasses).toBe(passes)
    expect(passes).toBe(5) // initial successful pass plus four bounded recovery failures
    expect(mediaPathsIn(t.dbPath('A'))).toHaveLength(2)
  })

  it('B4 retains pending requests arriving during recovery and never scans concurrently', async () => {
    const t = fixture({ 'a.mp4': 'a', 'keep.mp4': 'keep' })
    startWatcher([t.root], win, 'A'); await until(() => t.monitor()?.watcher?.reconciliation === 'complete')
    const held = gate(); releases.push(held.open)
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'keep.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    t.transport().requestReconciliation(); await until(() => entered)
    getDb().exec("CREATE TRIGGER fixture_overlap BEFORE INSERT ON media_retired BEGIN SELECT RAISE(FAIL, 'overlap retirement'); END")
    await fs.unlink(join(t.root, 'a.mp4'))
    await until(() => taskSnapshot('A').tasks.some(t => t.state === 'failed' && t.issues.some(i => i.detail?.includes('overlap retirement'))))
    getDb().exec('DROP TRIGGER fixture_overlap')
    held.open(); await until(() => t.monitor().watcher?.reconciliation === 'complete', 5000)
    expect(getWatcherStatus().recoveryPasses).toBe(3)
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([join(t.root, 'keep.mp4')])
  })

  it('B4 keeps unreadable scan entries and pending A recovery out of profile B', async () => {
    const t = fixture({ 'a.mp4': 'a', 'keep.mp4': 'keep' })
    startWatcher([t.root], win, 'A'); await until(() => t.monitor()?.watcher?.reconciliation === 'complete')
    const file = join(t.root, 'a.mp4'), held = gate(); releases.push(held.open)
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === file) { entered = true; await held.promise; throw Object.assign(new Error('fixture unavailable'), { code: 'EIO' }) }
      return stat(...args as [any])
    }) as typeof fs.stat)
    t.transport().requestReconciliation(); await until(() => entered)
    held.open(); await until(() => t.monitor().watcher?.reconciliation === 'degraded')
    expect(getMedia(mediaId(file))).not.toBeNull()
    expect(t.monitor().counts.filesystemErrors).toBe(1)
    const id = t.monitor().id
    expect((await switchToProfile('B', () => win)).ok).toBe(true)
    expect(mediaPathsIn(t.dbPath('A'))).toHaveLength(2)
    expect(mediaPathsIn(t.dbPath('B'))).toEqual([])
    expect(taskSnapshot('B').tasks.every(t => !t.issues.length)).toBe(true)
    await until(() => !!taskSnapshot('A', 0, 50).tasks.find(t => t.id === id)?.completedAt)
    expect(taskSnapshot('A', 0, 50).tasks.find(t => t.id === id)).toMatchObject({ profileId: 'A', state: 'partial', counts: { filesystemErrors: 1 }, result: { allRootsProcessed: false } })
  })

  it('B4 invalidates synchronized state and recovers a real failed live deletion', async () => {
    const t = fixture({ 'a.mp4': 'a', 'keep.mp4': 'keep' })
    startWatcher([t.root], win, 'A')
    await until(() => t.monitor()?.watcher?.reconciliation === 'complete')
    const file = join(t.root, 'a.mp4'), id = mediaId(file)
    const previous = new Set(taskSnapshot('A', 0, 50).tasks.map(t => t.id))
    setLiked(id, true)
    getDb().exec("CREATE TRIGGER fixture_retire BEFORE INSERT ON media_retired BEGIN SELECT RAISE(FAIL, 'fixture retirement'); END")
    await fs.unlink(file)
    await until(() => taskSnapshot('A').tasks.some(t => !previous.has(t.id) && t.state === 'failed' && t.issues.some(i => i.kind === 'database')), 3000)
    expect(taskSnapshot('A').tasks.find(t => !previous.has(t.id) && t.state === 'failed')).toMatchObject({ counts: { databaseErrors: 1 } })
    expect(t.monitor().watcher?.reconciliation).not.toBe('complete')
    expect(getMedia(id)).not.toBeNull()
    getDb().exec('DROP TRIGGER fixture_retire')
    await until(() => t.monitor().watcher?.reconciliation === 'complete', 5000)
    expect(getMedia(id)).toBeNull()
    expect(getDb().prepare('SELECT id FROM media_retired WHERE id = ?').get(id)).toEqual({ id })
    await fs.writeFile(file, 'a')
    // A new physical file at the same name must not inherit the deleted
    // original's favourite. Recovery still admits the new file normally.
    await until(() => mediaPathsIn(t.dbPath('A')).includes(file), 5000)
    const replacement = getDb().prepare('SELECT id FROM media WHERE path = ?').get(file) as { id: string }
    expect(replacement.id).not.toBe(id)
    expect(getMedia(replacement.id)?.liked).toBe(false)
    expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(id)).toEqual({ liked: 1 })
    expect(getWatcherStatus().recoveryPasses).toBeLessThanOrEqual(3)
  })
})
