import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { startWatcher, stopWatcher, getWatcherStatus } from './watcher'
import { WatcherTransport, watcherWorkerCount } from './watcherTransport'
import { switchToProfile } from '../ipc/profiles'
import { getMedia, upsertMedia } from '../db/queries'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { ingestBatch } from './import'
import { makeTree, setupProfiles, until, mediaPathsIn } from '../test/fixtures'

const trees: string[] = []
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
afterEach(async () => {
  await stopWatcher()
  await sleep(100)
  vi.restoreAllMocks()
  for (const root of trees.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
describe('M2.1 real watcher regressions', () => {
  it('never installs per-file native watches on Main while initializing a synthetic tree', async () => {
    const root = makeTree(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`folder/clip${i}.mp4`, `${i}`])))
    trees.push(root); setupProfiles(['A'])
    const watch = vi.spyOn(fs, 'watch')
    startWatcher([root], win, 'A')
    await sleep(2000)
    expect(watch.mock.calls.length).toBe(0)
  })
  it('refreshes metadata when an existing file changes after readiness', async () => {
    const root = makeTree({ 'clip.mp4': 'old' }); trees.push(root); setupProfiles(['A'])
    const path = join(root, 'clip.mp4'), id = mediaId(path)
    upsertMedia({ id, path, root, type: 'video', title: 'Kept', category: 'Allgemein', sourceCategory: 'Allgemein', added: '2020', filedate: '2020', size: 3 })
    startWatcher([root], win, 'A')
    await until(() => getWatcherStatus().status === 'ready')
    fs.writeFileSync(path, 'changed content')
    await sleep(2500)
    expect(getMedia(id)).toMatchObject({ id, title: 'Kept', size: 15 })
  })
  it('initializes and reconciles 20,000 indexed entries without blocking the Main heartbeat', async () => {
    const root = makeTree(Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`folder${i % 100}/clip${i}.mp4`, `${i}`])))
    trees.push(root); const { dbPath } = setupProfiles(['A'])
    ingestBatch(Array.from({ length: 20000 }, (_, i) => ({ path: join(root, `folder${i % 100}`, `clip${i}.mp4`),
      name: `clip${i}.mp4`, root, ext: '.mp4', type: 'video', category: 'Allgemein', size: 0, mtime: '2020' })), 'A')
    const watch = vi.spyOn(fs, 'watch')
    const db = getDb()
    // Count actual scan-state writes in one event-loop turn, regardless of runner speed.
    let turnWrites = 0, maxTurnWrites = 0
    db.function('record_scan_write', () => {
      if (turnWrites === 0) setImmediate(() => { turnWrites = 0 })
      maxTurnWrites = Math.max(maxTurnWrites, ++turnWrites)
      return null
    })
    db.exec('CREATE TEMP TRIGGER scan_write AFTER INSERT ON scan_file_state BEGIN SELECT record_scan_write(); END')
    let last = performance.now(), worst = 0, ticks = 0
    const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; ticks++ }, 20)
    try {
      startWatcher([root], win, 'A')
      await until(() => getWatcherStatus().status === 'ready', 60000)
      await until(() => getWatcherStatus().reconciliation === 'complete', 60000)
      expect(watch).not.toHaveBeenCalled()
      expect(ticks).toBeGreaterThan(5)
      console.log('M21 watcher 20000 heartbeat', { worst, ticks, maxTurnWrites })
      expect(worst).toBeLessThan(500)
      expect(maxTurnWrites).toBeGreaterThan(0)
      expect(maxTurnWrites).toBeLessThanOrEqual(64)
      expect(mediaPathsIn(dbPath('A'))).toHaveLength(20000)
    } finally { clearInterval(timer) }
  }, 90000)
  it('detects creation, nested files, rename, deletion and a rapid burst', async () => {
    const root = makeTree({}); trees.push(root); const { dbPath } = setupProfiles(['A'])
    startWatcher([root], win, 'A'); await until(() => getWatcherStatus().status === 'ready')
    fs.writeFileSync(join(root, 'first.mp4'), 'first')
    await until(() => mediaPathsIn(dbPath('A')).length === 1, 5000)
    fs.mkdirSync(join(root, 'new', 'nested'), { recursive: true })
    fs.writeFileSync(join(root, 'new', 'nested', 'nested.mp4'), 'nested')
    for (let i = 0; i < 40; i++) fs.writeFileSync(join(root, `burst${i}.mp4`), `unique-${i}`)
    await until(() => mediaPathsIn(dbPath('A')).length === 42, 10000)
    fs.renameSync(join(root, 'first.mp4'), join(root, 'renamed.mp4'))
    await until(() => mediaPathsIn(dbPath('A')).includes(join(root, 'renamed.mp4')) && !mediaPathsIn(dbPath('A')).includes(join(root, 'first.mp4')), 8000)
    fs.unlinkSync(join(root, 'renamed.mp4'))
    await until(() => mediaPathsIn(dbPath('A')).length === 41, 5000)
  })
  it('switches during initialization and repeatedly stops without leaking workers or cross-profile rows', async () => {
    const root = makeTree(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`clip${i}.mp4`, 'a'.repeat(i + 1)])))
    const rootB = makeTree(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`clip${i}.mp4`, 'b'.repeat(i + 1)])))
    trees.push(root, rootB); const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] }, B: { folders: [rootB] } })
    startWatcher([root], win, 'A')
    expect((await switchToProfile('B', () => win)).ok).toBe(true)
    await until(() => getWatcherStatus().status === 'ready', 10000)
    await until(() => getWatcherStatus().reconciliation === 'complete', 10000)
    fs.writeFileSync(join(rootB, 'only-b.mp4'), 'new-in-b')
    await until(() => mediaPathsIn(dbPath('B')).length === 1001, 5000)
    expect(mediaPathsIn(dbPath('A'))).toEqual([])
    const switchMs: number[] = []
    for (const profile of ['A', 'B', 'A', 'B']) {
      const started = performance.now()
      expect((await switchToProfile(profile, () => win)).ok).toBe(true)
      switchMs.push(performance.now() - started)
      await until(() => getWatcherStatus().status === 'ready', 10000)
      await until(() => getWatcherStatus().reconciliation === 'complete', 10000)
      expect(getWatcherStatus()).toMatchObject({ profileId: profile, workers: 1 })
    }
    console.log('M21 repeated production profile switches', { switchMs })
    expect(mediaPathsIn(dbPath('A'))).toHaveLength(1000)
    expect(mediaPathsIn(dbPath('A')).every(path => path.startsWith(root))).toBe(true)
    expect(mediaPathsIn(dbPath('B')).every(path => path.startsWith(rootB))).toBe(true)
    for (let i = 0; i < 5; i++) { startWatcher([rootB], win, 'B'); await stopWatcher() }
    expect(watcherWorkerCount()).toBe(0)
  })
  it('recovers watching A after the target database fails to open', async () => {
    const root = makeTree({}); trees.push(root)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] } })
    fs.unlinkSync(dbPath('B')); fs.mkdirSync(dbPath('B')) // disposable target deliberately invalid
    startWatcher([root], win, 'A')
    expect((await switchToProfile('B', () => win)).ok).toBe(false)
    await until(() => getWatcherStatus().status === 'ready')
    fs.writeFileSync(join(root, 'recovered.mp4'), 'recovered')
    await until(() => mediaPathsIn(dbPath('A')).length === 1, 5000)
    expect(getWatcherStatus()).toMatchObject({ profileId: 'A', workers: 1 })
  })
  it('keeps archive profiles unwatched and unavailable-root records intact', async () => {
    const root = makeTree({}); trees.push(root); setupProfiles(['A'])
    startWatcher([root], win, 'A', { archiveMode: true }); await sleep(100)
    expect(getWatcherStatus()).toMatchObject({ status: 'stopped', workers: 0 })
    const path = join(root, 'unavailable', 'kept.mp4'), id = mediaId(path)
    upsertMedia({ id, path, root, type: 'video', title: 'Kept', category: 'Allgemein', sourceCategory: 'Allgemein', added: '2020', filedate: '2020', size: 3 })
    startWatcher([join(root, 'unavailable')], win, 'A')
    await until(() => getWatcherStatus().status === 'ready')
    expect(getMedia(id)?.title).toBe('Kept')
  })
  it('observes an actual worker exit, restarts, requests reconciliation and releases handles', async () => {
    const root = makeTree({}); trees.push(root)
    const transport = new WatcherTransport([root]), errors = vi.fn(), reconcile = vi.fn()
    transport.on('error', errors); transport.on('reconcile', reconcile)
    try {
      await until(() => transport.status === 'ready')
      await until(() => transport.reconciliation === 'complete')
      // Fault injection only: terminate the real thread, not a mocked lifecycle.
      await (transport as unknown as { worker: import('worker_threads').Worker }).worker.terminate()
      await until(() => reconcile.mock.calls.length === 2, 5000)
      expect(errors).toHaveBeenCalled()
      expect(watcherWorkerCount()).toBe(1)
    } finally { await transport.close() }
    expect(watcherWorkerCount()).toBe(0)
  })
  it('signals reconciliation after a real event burst overflows behind a blocked consumer', async () => {
    const root = makeTree({}); trees.push(root)
    const transport = new WatcherTransport([root]), reconcile = vi.fn()
    let release!: () => void, entered = false
    const blocked = new Promise<void>(resolve => { release = resolve })
    transport.on('error', error => { throw error })
    transport.on('reconcile', reconcile)
    transport.on('add', async () => { entered = true; await blocked })
    try {
      await until(() => transport.status === 'ready')
      await until(() => transport.reconciliation === 'complete')
      const initialCalls = reconcile.mock.calls.length
      fs.writeFileSync(join(root, 'held.mp4'), 'held')
      await until(() => entered, 5000)
      for (let i = 0; i < 1300; i++) fs.writeFileSync(join(root, `burst${i}.mp4`), `${i}`)
      await sleep(3000)
      release()
      await until(() => reconcile.mock.calls.length > initialCalls, 5000)
      expect(transport.queuePeak).toBe(1024)
    } finally { release(); await transport.close() }
    expect(watcherWorkerCount()).toBe(0)
  })
})
