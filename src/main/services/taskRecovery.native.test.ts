import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, rmSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { getDb } from '../db/connection'
import { registerLibraryIpc } from '../ipc/library'
import { registerTasksIpc } from '../ipc/tasks'
import { switchToProfile } from '../ipc/profiles'
import { gate, ipc, makeTree, setupProfiles, until } from '../test/fixtures'
import { currentActionGeneration, runExclusive, taskSnapshot, waitForOperations } from './profileSession'
import { getWatcherStatus, startWatcher, stopWatcher } from './watcher'
import { pauseInitialListing } from '../test/watcherFaults'
import * as transports from './watcherTransport'
import type { Worker } from 'worker_threads'
import '../../preload/index'
const trees: string[] = [], releases: (() => void)[] = []
const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
afterEach(async () => { releases.splice(0).forEach(r => r()); await stopWatcher(); await waitForOperations(5000); vi.restoreAllMocks(); for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true }) })
function fixture(spec: Record<string, string> = {}) {
  const root = makeTree(spec); trees.push(root); setupProfiles(['A', 'B'], { A: { folders: [root] } })
  registerLibraryIpc(() => win); registerTasksIpc(() => win)
  window.api.session.setProfile('A', { __profile: 'A', __generation: currentActionGeneration() })
  return { root, monitor: () => taskSnapshot('A').tasks.find(t => t.watcher && !t.completedAt)! }
}
describe('M2.2 real watcher cancellation and recovery', () => {
  it('makes a real worker crash observable and returns to synchronized idle after recovery', async () => {
    const t = fixture({ 'a.mp4': 'a' })
    const original = transports.createWatcher; let transport!: transports.WatcherTransport
    vi.spyOn(transports, 'createWatcher').mockImplementation(roots => (transport = original(roots)))
    startWatcher([t.root], win, 'A'); await until(() => t.monitor().watcher?.reconciliation === 'complete')
    const id = t.monitor().id
    await (transport as unknown as { worker: Worker }).worker.terminate()
    await until(() => t.monitor().watcher?.registration === 'failed')
    expect(t.monitor().watcher?.reconciliation).not.toBe('complete')
    expect(t.monitor().issues.some(i => i.kind === 'worker')).toBe(true)
    await until(() => t.monitor().watcher?.reconciliation === 'complete', 5000)
    expect(t.monitor()).toMatchObject({ id, state: 'idle', watcher: { pass: 2 }, counts: { imported: 0, alreadyPresent: 1 } })
  })
  it('separates registration from reconciliation and pauses cancelled recovery until explicit retry', async () => {
    const t = fixture({ 'held.mp4': 'held' }), held = gate(); releases.push(held.open)
    const stat = fs.stat.bind(fs); let entered = false
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === join(t.root, 'held.mp4')) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fs.stat)
    startWatcher([t.root], win, 'A'); await until(() => entered)
    expect(t.monitor()).toMatchObject({ state: 'running', watcher: { registration: 'ready', reconciliation: 'running' } })
    expect(await window.api.tasks.cancel(t.monitor().id)).toBe(true)
    expect(t.monitor()).toMatchObject({ state: 'running', cancelRequested: true })
    held.open(); await until(() => t.monitor().watcher?.reconciliation === 'cancelled')
    await new Promise(r => setTimeout(r, 750))
    expect(getWatcherStatus().recoveryPasses).toBe(1)
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 0 })
    expect(await window.api.tasks.retryWatcher(t.monitor().id)).toBe(true)
    await until(() => t.monitor().watcher?.reconciliation === 'complete')
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 1 })
  })
  it('reports bounded exhausted recovery and offline roots without inventing synchronization', async () => {
    const t = fixture(); startWatcher([join(t.root, 'offline')], win, 'A')
    await until(() => t.monitor()?.watcher?.retriesExhausted === true, 7000)
    expect(t.monitor()).toMatchObject({ state: 'failed', watcher: { registration: 'ready', reconciliation: 'degraded' },
      issues: expect.arrayContaining([expect.objectContaining({ kind: 'offline', count: 1 })]) })
    const passes = getWatcherStatus().recoveryPasses
    await new Promise(r => setTimeout(r, 600)); expect(getWatcherStatus().recoveryPasses).toBe(passes)
  })
  it('revalidates the original profile before executing a queued retry after A-to-B switch', async () => {
    const t = fixture(); startWatcher([join(t.root, 'offline')], win, 'A')
    await until(() => t.monitor()?.watcher?.retriesExhausted === true, 7000)
    const id = t.monitor().id, token = window.api.session.capture()!, held = gate(); releases.push(held.open)
    const blocked = runExclusive(() => held.promise)
    const switching = switchToProfile('B', () => win)
    const retry = ipc<boolean>('tasks:retryWatcher', id, token)
    held.open(); await blocked; expect((await switching).ok).toBe(true)
    expect(await retry).toBe(false)
    expect(getWatcherStatus().profileId).toBe('B')
    expect(taskSnapshot('B').tasks.filter(t => t.watcher && !t.completedAt)).toHaveLength(1)
  })
  it('keeps initialization observable without claiming that the worker is registered', async () => {
    const t = fixture(), pause = pauseInitialListing(t.root); releases.push(pause.release)
    startWatcher([t.root], win, 'A'); await until(pause.entered)
    expect(t.monitor()).toMatchObject({ state: 'running', phase: 'initializingWatcher', watcher: { registration: 'starting', reconciliation: 'pending' } })
    pause.release(); await until(() => t.monitor().watcher?.reconciliation === 'complete')
    expect(t.monitor().state).toBe('idle')
  })
})
