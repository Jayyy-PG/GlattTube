import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fsp, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import type { Worker } from 'worker_threads'
import type { ImportProgress } from '../../shared/types'
import { getDb } from '../db/connection'
import { registerLibraryIpc } from '../ipc/library'
import { gate, ipc, makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'
import { importFolders, trackedImportFolders } from './import'
import { startWatcher, stopWatcher, getWatcherStatus } from './watcher'
import { WatcherTransport, watcherWorkerCount } from './watcherTransport'
import { pauseInitialListing } from '../test/watcherFaults'

const trees: string[] = []
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const thread = (transport: WatcherTransport): Worker => (transport as unknown as { worker: Worker }).worker
afterEach(async () => {
  await stopWatcher(); vi.restoreAllMocks()
  for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true })
})
function capture(): ImportProgress[] {
  const events: ImportProgress[] = []
  registerLibraryIpc(() => ({ isDestroyed: () => false, webContents: { send: (channel: string, p: ImportProgress) => {
    if (channel === 'import:progress') events.push(p)
  } } } as unknown as BrowserWindow))
  return events
}

describe('M2.1.1 independent acceptance reproductions', () => {
  it('F1 discovers File A before Ready and File B after Ready following a completed initial scan', async () => {
    const root = makeTree(Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`padding/f${i}.txt`, 'padding'])))
    trees.push(root); const { dbPath } = setupProfiles(['A'], { A: { folders: [root] } })
    await trackedImportFolders([root], 'A')
    const before = join(root, 'before.mp4'), during = join(root, 'file-a.mp4'), after = join(root, 'file-b.mp4')
    writeFileSync(before, 'before')
    const pause = pauseInitialListing(root)
    startWatcher([root], win, 'A')
    const nested = join(root, 'nested', 'deep', 'arrival.mp4')
    try {
      await until(pause.entered)
      expect(getWatcherStatus().status).toBe('starting')
      writeFileSync(during, 'during-init')
      mkdirSync(join(root, 'nested', 'deep'), { recursive: true })
      writeFileSync(nested, 'nested-during-init')
    } finally { pause.release() }
    await until(() => getWatcherStatus().status === 'ready', 10000)
    writeFileSync(after, 'after-registration')
    await until(() => mediaPathsIn(dbPath('A')).includes(after), 6000)
    await until(() => mediaPathsIn(dbPath('A')).includes(during), 4000)
    expect(mediaPathsIn(dbPath('A'))).toEqual([before, during, after, nested].sort())
  })

  it('F2 retains a second crash request while Recovery A is paused after its snapshot', async () => {
    const root = makeTree({}); trees.push(root); const { dbPath } = setupProfiles(['A'])
    const transport = new WatcherTransport([root]), release = gate()
    let armed = false, snapshots = 0
    transport.on('error', () => {})
    transport.on('reconcile', async () => {
      if (!armed) return
      await importFolders([root], 'A')
      snapshots++
      if (snapshots === 1) await release.promise
    })
    try {
      await until(() => transport.status === 'ready'); await sleep(100); armed = true
      await thread(transport).terminate()
      await until(() => snapshots === 1, 5000)
      await thread(transport).terminate()
      const second = join(root, 'during-second-restart.mp4'); writeFileSync(second, 'second-crash-content')
      await until(() => transport.status === 'ready', 5000)
      release.open()
      await until(() => mediaPathsIn(dbPath('A')).includes(second), 4000)
      expect(snapshots).toBe(2)
      expect(mediaPathsIn(dbPath('A'))).toEqual([second])
    } finally { release.open(); await transport.close() }
  })

  it('F3A reports a vanished supported selection as partial with explicit error accounting', async () => {
    const root = makeTree({ 'vanished.mp4': 'selected' }); trees.push(root); setupProfiles(['A'])
    const file = join(root, 'vanished.mp4'), original = fsp.stat.bind(fsp)
    let checks = 0
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === file && ++checks === 2) unlinkSync(file)
      return original(...args as [any])
    }) as typeof fsp.stat)
    const events = capture()
    await ipc('library:importPaths', [file], { __profile: 'A' })
    expect(events.at(-1)).toMatchObject({ status: 'partial', done: 1, total: null,
      counts: { discovered: 1, attempted: 1, imported: 0, indexed: 0, ignored: 0, skipped: 1, filesystemErrors: 1, databaseErrors: 0 } })
  })

  it('F3B reports discovered and attempted media when the SQLite transaction fails', async () => {
    const root = makeTree({ 'failed.mp4': 'selected' }); trees.push(root); const { dbPath } = setupProfiles(['A'])
    getDb().exec("CREATE TRIGGER fail_write BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'injected DB failure'); END")
    const events = capture()
    await expect(ipc('library:importPaths', [join(root, 'failed.mp4')], { __profile: 'A' })).rejects.toThrow('injected DB failure')
    expect(events.at(-1)).toMatchObject({ status: 'failed', done: 1, total: null,
      counts: { discovered: 1, attempted: 1, imported: 0, indexed: 0, ignored: 0, skipped: 0, filesystemErrors: 0, databaseErrors: 1 } })
    expect(mediaPathsIn(dbPath('A'))).toEqual([])
  })

  it('double stop returns the same unsettled shutdown to both callers', async () => {
    const root = makeTree({}); trees.push(root); setupProfiles(['A'])
    startWatcher([root], win, 'A'); await until(() => getWatcherStatus().status === 'ready')
    const first = stopWatcher(), second = stopWatcher()
    expect(second).toBe(first)
    await second
    expect(watcherWorkerCount()).toBe(0)
  })
})
