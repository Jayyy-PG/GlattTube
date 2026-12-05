import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fsp, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Worker } from 'worker_threads'
import type { BrowserWindow } from 'electron'
import { gate, makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'
import { pauseInitialListing } from '../test/watcherFaults'
import { mediaId } from '../db/id'
import { getMedia, setLiked, upsertMedia } from '../db/queries'
import { switchToProfile } from '../ipc/profiles'
import { listOperations, taskSnapshot } from './profileSession'
import { importFolders, trackedImportFolders } from './import'
import { startWatcher, stopWatcher, getWatcherStatus } from './watcher'
import { WatcherTransport, watcherWorkerCount } from './watcherTransport'
import * as transports from './watcherTransport'

const trees: string[] = [], clients: WatcherTransport[] = [], releases: (() => void)[] = []
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
const thread = (t: WatcherTransport) => (t as unknown as { worker: Worker }).worker
function root(spec: Record<string, string> = {}) { const tree = makeTree(spec); trees.push(tree); return tree }
function client(path: string) {
  const transport = new WatcherTransport([path]); clients.push(transport)
  transport.on('error', () => {})
  return transport
}
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await stopWatcher(); await Promise.all(clients.splice(0).map(t => t.close()))
  await until(() => listOperations().length === 0)
  vi.restoreAllMocks()
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

describe('M2.1.1 watcher lifecycle and recovery boundaries', () => {
  it('reports the actual missing registered folder, retains the good root and preserves historical media', async () => {
    const base = root({ 'Connected/clip.mp4': 'clip' })
    const connected = join(base, 'Connected'), missing = join(base, 'Disconnected')
    setupProfiles(['A'], { A: { folders: [connected, missing] } })
    const file = join(missing, 'historical.mp4')
    const id = mediaId(file)
    upsertMedia({ id, path: file, root: missing, type: 'video', title: 'Keep', category: 'Archive',
      sourceCategory: 'Allgemein', added: '2020', filedate: '2020', size: 1 })
    startWatcher([connected, missing], win, 'A')
    await until(() => getWatcherStatus().reconciliation === 'degraded')
    const monitor = taskSnapshot('A').monitor
    expect(monitor?.watcher?.folders).toEqual([
      { path: connected, status: 'current' }, { path: missing, status: 'offline', code: 'ENOENT' }
    ])
    expect(taskSnapshot('A').summary.attention).toBeGreaterThan(0)
    expect(getMedia(id)?.title).toBe('Keep')
  })
  it('coalesces requests received during one snapshot into one later pass without simultaneous scans', async () => {
    const path = root(), t = client(path), held = gate(); releases.push(held.open)
    let calls = 0, active = 0, peak = 0
    t.on('reconcile', async () => { calls++; peak = Math.max(peak, ++active); if (calls === 1) await held.promise; active-- })
    await until(() => calls === 1)
    for (let i = 0; i < 50; i++) t.requestReconciliation('add-only')
    expect(t.reconciliation).toBe('running')
    held.open(); await until(() => t.reconciliation === 'complete')
    expect(calls).toBe(2); expect(peak).toBe(1)
  })
  it('survives three crashes during Recovery A and discovers files from the final registration gap', async () => {
    const path = root(); const { dbPath } = setupProfiles(['A']); const t = client(path), held = gate(); releases.push(held.open)
    let armed = false, snapshots = 0
    t.on('reconcile', async () => { if (!armed) return; await importFolders([path], 'A'); snapshots++; if (snapshots === 1) await held.promise })
    await until(() => t.reconciliation === 'complete'); armed = true
    for (let i = 0; i < 3; i++) {
      await thread(t).terminate()
      if (i === 0) await until(() => snapshots === 1, 5000)
      const file = join(path, `gap${i}.mp4`); writeFileSync(file, 'x'.repeat(i + 1))
      await until(() => t.status === 'ready', 5000)
    }
    held.open(); await until(() => t.reconciliation === 'complete', 5000)
    expect(snapshots).toBe(2)
    expect(mediaPathsIn(dbPath('A'))).toEqual([join(path, 'gap0.mp4'), join(path, 'gap1.mp4'), join(path, 'gap2.mp4')])
    expect(watcherWorkerCount()).toBe(1)
  })
  it('keeps a failed request pending for retry and never marks the failed snapshot complete', async () => {
    const t = client(root()), held = gate(); releases.push(held.open)
    let calls = 0
    t.on('reconcile', async () => { if (++calls === 1) throw new Error('snapshot failed'); await held.promise })
    await until(() => t.reconciliation === 'degraded')
    expect(calls).toBe(1)
    await until(() => calls === 2, 3000)
    expect(t.reconciliation).toBe('running')
    held.open(); await until(() => t.reconciliation === 'complete')
  })
  it('bounds repeated recovery failures and remains visibly degraded instead of retrying forever', async () => {
    const t = client(root()); let calls = 0
    t.on('reconcile', async () => { calls++; throw new Error('persistent unavailable root') })
    await until(() => calls === 4, 6000)
    await sleep(600)
    expect(calls).toBe(4); expect(t.reconciliation).toBe('degraded')
    t.requestReconciliation(); await sleep(100)
    expect(calls).toBe(4); expect(t.reconciliation).toBe('degraded')
  })
  it('stops with recovery requests pending and cannot publish completion after close', async () => {
    const t = client(root()), held = gate(); releases.push(held.open)
    let calls = 0
    t.on('reconcile', async () => { calls++; await held.promise })
    await until(() => calls === 1)
    t.requestReconciliation(); const first = t.close(), second = t.close()
    expect(second).toBe(first); await second
    held.open(); await sleep(50)
    expect(calls).toBe(1); expect(t.reconciliation).toBe('stopped'); expect(watcherWorkerCount()).toBe(0)
  })
  it('initial recovery retires proven missing paths and duplicate events preserve stable metadata', async () => {
    const path = root({ 'present.mp4': 'present' }), file = join(path, 'present.mp4'), missing = join(path, 'historical.mp4')
    const { dbPath } = setupProfiles(['A']); const id = mediaId(file)
    for (const p of [file, missing]) upsertMedia({ id: mediaId(p), path: p, root: path, type: 'video', title: 'User title',
      category: 'User category', sourceCategory: 'Allgemein', added: '2020', filedate: '2020', size: 7 })
    setLiked(id, true)
    let transport!: WatcherTransport; const original = transports.createWatcher
    vi.spyOn(transports, 'createWatcher').mockImplementation(roots => (transport = original(roots)))
    startWatcher([path], win, 'A')
    await until(() => getWatcherStatus().status === 'ready')
    await Promise.all(transport.listeners('add').map(listener => listener(file)))
    await until(() => getWatcherStatus().reconciliation === 'complete')
    expect(mediaPathsIn(dbPath('A'))).toEqual([file])
    expect(getMedia(id)).toMatchObject({ id, title: 'User title', liked: true, category: 'User category' })
  })
  it('cancels startup recovery on A-to-B switch without cross-profile writes', async () => {
    const path = root({ 'held.mp4': 'held' }), file = join(path, 'held.mp4'), held = gate(); releases.push(held.open)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [path] } })
    const stat = fsp.stat.bind(fsp); let entered = false
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === file) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fsp.stat)
    startWatcher([path], win, 'A'); await until(() => entered)
    expect(getWatcherStatus().reconciliation).toBe('running')
    const switching = switchToProfile('B', () => win)
    await sleep(10); held.open(); expect((await switching).ok).toBe(true)
    await until(() => watcherWorkerCount() === 0)
    expect(mediaPathsIn(dbPath('A'))).toEqual([]); expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })
  it('invalidates A before registration completes and leaves archive B without a worker or scan', async () => {
    const path = root({ 'a.mp4': 'a' }), pause = pauseInitialListing(path); releases.push(pause.release)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [path] } })
    startWatcher([path], win, 'A'); await until(pause.entered)
    expect((await switchToProfile('B', () => win)).ok).toBe(true)
    pause.release(); await stopWatcher()
    startWatcher([path], win, 'B', { archiveMode: true }); await sleep(100)
    expect(getWatcherStatus()).toMatchObject({ status: 'stopped', reconciliation: 'stopped', workers: 0 })
    expect(mediaPathsIn(dbPath('A'))).toEqual([]); expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })
  it('defers the initial pass behind an existing scan instead of starting overlapping root traversals', async () => {
    const path = root({ 'held.mp4': 'held' }), file = join(path, 'held.mp4'), held = gate(); releases.push(held.open)
    setupProfiles(['A']); const stat = fsp.stat.bind(fsp); let checks = 0
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === file) { checks++; if (checks === 1) await held.promise }
      return stat(...args as [any])
    }) as typeof fsp.stat)
    const scanning = trackedImportFolders([path], 'A')
    await until(() => checks === 1)
    startWatcher([path], win, 'A'); await until(() => getWatcherStatus().status === 'ready')
    await sleep(50); expect(checks).toBe(1)
    held.open(); await scanning; await until(() => getWatcherStatus().reconciliation === 'complete')
    expect(checks).toBe(2) // one pre-Ready snapshot and one required post-Ready snapshot
  })
  it('keeps an unavailable root intact and reports degraded recovery after a restart', async () => {
    const path = root(), unavailable = join(path, 'offline'), t = client(unavailable)
    setupProfiles(['A']); let calls = 0
    t.on('reconcile', async () => { calls++; const result = await importFolders([unavailable], 'A');
      if (!result.roots[0].complete) throw new Error('unavailable') })
    await until(() => t.status === 'ready'); await thread(t).terminate()
    await until(() => t.status === 'ready', 5000)
    await until(() => calls === 4 && t.reconciliation === 'degraded', 7000)
    expect(t.reconciliation).toBe('degraded')
  })
})
