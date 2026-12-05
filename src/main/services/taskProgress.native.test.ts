import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, rmSync, writeFileSync } from 'fs'
import { dialog } from 'electron'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { registerLibraryIpc } from '../ipc/library'
import { registerTasksIpc } from '../ipc/tasks'
import { gate, makeTree, setupProfiles, until } from '../test/fixtures'
import { currentActionGeneration, runProfileOperation, taskSnapshot, waitForOperations } from './profileSession'
import { startWatcher, stopWatcher } from './watcher'
import { getDb } from '../db/connection'
import { ingestBatch } from './import'
import { updateProfileSettings } from './config'
import '../../preload/index'
import { useLibrary } from '../../renderer/stores/library'
import { connectTasks, useTasks } from '../../renderer/stores/tasks'

const trees: string[] = [], releases: (() => void)[] = []
afterEach(async () => { releases.splice(0).forEach(r => r()); await stopWatcher(); await waitForOperations(5000); vi.restoreAllMocks(); for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true }) })
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
function fixture(files: Record<string, string>) {
  const root = makeTree(files); trees.push(root); setupProfiles(['A', 'B'])
  registerLibraryIpc(() => win); registerTasksIpc(() => win)
  window.api.session.setProfile('A', { __profile: 'A', __generation: currentActionGeneration() })
  return { root, run: () => window.api.library.importPaths([root]), latest: () => taskSnapshot('A').tasks.find(t => t.kind === 'import')! }
}
describe('M2.2 committed cumulative progress through production IPC/SQLite', () => {
  it('recovers a lost terminal notification before renderer metadata refresh finishes', async () => {
    const t = fixture({ 'held.mp4': 'held' }), held = gate(), metadata = gate()
    releases.push(held.open, metadata.open)
    updateProfileSettings('A', settings => ({ ...settings, folders: [t.root] }))
    const stat = fs.stat.bind(fs); let entered = false, refreshing = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'held.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    const original = useLibrary.getState()
    useLibrary.setState({ refreshCategories: async () => { refreshing = true; await metadata.promise }, refresh: async () => {} })
    const disconnect = connectTasks(window.api.session.bind())
    const job = useLibrary.getState().rescan(true)
    try {
      await until(() => entered)
      useTasks.getState().refresh()
      await until(() => useTasks.getState().snapshot?.summary.rescanning === true)
      held.open(); await until(() => refreshing)
      // win.send deliberately delivers neither progress nor tasks:changed.
      expect(taskSnapshot('A').summary.rescanning).toBe(false)
      await until(() => useTasks.getState().snapshot?.summary.rescanning === false)
    } finally { held.open(); metadata.open(); await job; disconnect(); useLibrary.setState(original) }
  })
  it('retains finite scan activity outside the visible task page and clears it without progress delivery', async () => {
    const t = fixture({ 'held.mp4': 'held' }), held = gate(), others = gate()
    releases.push(held.open, others.open)
    updateProfileSettings('A', settings => ({ ...settings, folders: [t.root] }))
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'held.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    const job = window.api.library.rescanAll(false); await until(() => entered)
    const background = Array.from({ length: 35 }, () => runProfileOperation('fileop', 'A', () => others.promise))
    try {
      expect(taskSnapshot('A', 0, 1).tasks[0].kind).toBe('fileop')
      expect(taskSnapshot('A', 0, 1).summary).toMatchObject({ rescanning: true })
      held.open(); await job
      expect(taskSnapshot('A', 0, 1).summary).toMatchObject({ rescanning: false })
      expect(taskSnapshot('B').summary).toMatchObject({ rescanning: false })
      expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 1 })
    } finally { held.open(); others.open(); await job; await Promise.all(background) }
  })
  it('leaves the permanent watcher idle after a finite pass and still imports new files automatically', async () => {
    const t = fixture({ 'initial.mp4': 'initial' })
    startWatcher([t.root], win, 'A')
    const monitor = () => taskSnapshot('A').tasks.find(task => task.watcher && !task.completedAt)!
    await until(() => monitor()?.watcher?.reconciliation === 'complete')
    expect(taskSnapshot('A').summary).toMatchObject({ rescanning: false, busy: false })
    expect(monitor()).toMatchObject({ state: 'idle', counts: { files: 1, directories: 1, imported: 1 } })
    writeFileSync(join(t.root, 'automatic.mp4'), 'automatic new content')
    await until(() => (getDb().prepare('SELECT COUNT(*) AS n FROM media').get() as { n: number }).n === 2, 5000)
    expect(taskSnapshot('A').summary).toMatchObject({ rescanning: false, busy: false })
    expect(monitor().state).toBe('idle')
  })
  it('distinguishes completed traversal from conservatively incomplete final reconciliation', async () => {
    const t = fixture({})
    updateProfileSettings('A', settings => ({ ...settings, folders: [t.root] }))
    ingestBatch([{ path: join(t.root, 'gone.mp4'), root: t.root, name: 'gone.mp4', ext: 'mp4', type: 'video',
      category: 'Allgemein', size: 10, mtime: new Date().toISOString() }], 'A')
    await window.api.library.rescanAll(true)
    const task = taskSnapshot('A').tasks.find(t => t.kind === 'rescan')!
    expect(task).toMatchObject({ state: 'partial', counts: { rootsCompleted: 0, rootsIncomplete: 1 }, result: { allRootsProcessed: false },
      issues: [expect.objectContaining({ code: 'ROOT_IDENTITY_UNVERIFIED', count: 1 })] })
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 1 })
  })
  it('makes an empty root a truthful completed zero-item scan', async () => {
    const t = fixture({}); await t.run()
    expect(t.latest()).toMatchObject({ state: 'completed', knownTotal: null, counts: { imported: 0, files: 0, directories: 1, rootsCompleted: 1 }, result: { allRootsProcessed: true } })
  })
  it('knows a file-picker phase total while preserving the original selection across awaits', async () => {
    const t = fixture({ 'held.mp4': 'held' }), held = gate(); releases.push(held.open)
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [join(t.root, 'held.mp4')] })
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'held.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    const job = window.api.library.addFiles(); await until(() => entered)
    // The coalesced Main snapshot advances at the accepted progress cadence.
    await until(() => t.latest().knownTotal === 1)
    expect(t.latest()).toMatchObject({ state: 'running', counts: { imported: 0 } })
    held.open(); await job
    expect(t.latest()).toMatchObject({ state: 'completed', knownTotal: 1, counts: { imported: 1 } })
  })
  it('aggregates 301 vanished selections without an unbounded error payload', async () => {
    const t = fixture({})
    await window.api.library.importPaths(Array.from({ length: 301 }, (_, i) => join(t.root, `missing${i}.mp4`)))
    expect(t.latest()).toMatchObject({ state: 'partial', counts: { attempted: 301, skipped: 301, filesystemErrors: 301, imported: 0 }, issues: [{ kind: 'missingFile', code: 'ENOENT', count: 301 }] })
    expect(JSON.stringify(t.latest()).length).toBeLessThan(5000)
  })
  it('acknowledges cancellation after a committed batch and preserves exactly those 500 rows', async () => {
    const t = fixture(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`${String(i).padStart(4, '0')}.mp4`, 'x'.repeat(i + 1)])))
    const held = gate(); releases.push(held.open)
    const stat = fs.stat.bind(fs); let checks = 0, entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]).endsWith('.mp4') && ++checks === 501) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    const job = t.run(); await until(() => entered)
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 500 })
    expect(await window.api.tasks.cancel(t.latest().id)).toBe(true)
    held.open(); await job
    expect(t.latest()).toMatchObject({ state: 'partial', counts: { imported: 500 }, result: { cancelled: true, allRootsProcessed: false } })
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 500 })
  })
  it('separates new, unchanged and updated metadata with actual directory/file/root counters', async () => {
    const t = fixture({ 'a.mp4': 'aaa', 'sub/b.mp4': 'bbbb', 'note.txt': 'unsupported' })
    const reads = vi.spyOn(fs, 'readdir')
    await t.run()
    expect(t.latest()).toMatchObject({ state: 'completed', counts: { imported: 2, updated: 0, alreadyPresent: 0, skipped: 1, directories: 2, files: 3, roots: 1, rootsCompleted: 1, rootsIncomplete: 0 }, result: { allRootsProcessed: true } })
    expect(reads.mock.calls.map(([path]) => String(path)).sort()).toEqual([t.root, join(t.root, 'sub')].sort())
    await t.run()
    expect(t.latest().counts).toMatchObject({ imported: 0, updated: 0, alreadyPresent: 2, indexed: 2 })
    writeFileSync(join(t.root, 'a.mp4'), 'changed data')
    await t.run()
    expect(t.latest().counts).toMatchObject({ imported: 0, updated: 1, alreadyPresent: 1, indexed: 2 })
  })
  it('keeps recursive discovery indeterminate and cancellation pending until held filesystem work drains', async () => {
    const t = fixture({ 'held.mp4': 'held' }), held = gate(); releases.push(held.open)
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'held.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    const job = t.run(); await until(() => entered)
    const task = t.latest(); expect(task.knownTotal).toBeNull()
    expect(await window.api.tasks.cancel(task.id)).toBe(true)
    expect(t.latest()).toMatchObject({ state: 'running', cancelRequested: true })
    held.open(); await job
    expect(t.latest()).toMatchObject({ state: 'cancelled', counts: { imported: 0 }, result: { cancelled: true, allRootsProcessed: false } })
  })
  it('aggregates missing-root errors and never reports a complete root', async () => {
    const t = fixture({})
    await window.api.library.importPaths([join(t.root, 'offline'), join(t.root, 'offline2')])
    expect(t.latest()).toMatchObject({ state: 'partial', counts: { filesystemErrors: 2 }, issues: [{ kind: 'offline', code: 'ENOENT', count: 2 }] })
  })
  it('reports rolled-back SQLite writes without successful counters', async () => {
    const t = fixture({ 'a.mp4': 'a' })
    getDb().exec("CREATE TRIGGER task_reject BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'task fixture failure'); END")
    await expect(t.run()).rejects.toThrow('task fixture failure')
    expect(t.latest()).toMatchObject({ state: 'failed', counts: { imported: 0, updated: 0, alreadyPresent: 0, databaseErrors: 1 }, issues: [{ kind: 'database', count: 1 }] })
  })
  it('shows archive disablement without warnings and never starts a worker', () => {
    const t = fixture({ 'a.mp4': 'a' })
    startWatcher([t.root], win, 'A', { archiveMode: true })
    const task = taskSnapshot('A').tasks.find(t => t.kind === 'watcher' && !t.completedAt)
    expect(task).toMatchObject({ state: 'idle', issues: [], watcher: { mode: 'archive', registration: 'stopped', reconciliation: 'stopped' } })
  })
})
