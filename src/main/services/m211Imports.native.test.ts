import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fsp, rmSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import type { ImportProgress } from '../../shared/types'
import { getDb } from '../db/connection'
import { registerLibraryIpc } from '../ipc/library'
import { switchToProfile } from '../ipc/profiles'
import { gate, makeTree, mediaPathsIn, setupProfiles } from '../test/fixtures'
import { currentActionGeneration } from './profileSession'
import { trackedImportFolders } from './import'
import { addIgnored } from './config'
import { stopWatcher } from './watcher'
import '../../preload/index'

const trees: string[] = []
const releases: (() => void)[] = []
let off: (() => void) | undefined
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  off?.(); off = undefined
  await stopWatcher(); vi.restoreAllMocks()
  for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fixture(spec: Record<string, string>) {
  const root = makeTree(spec); trees.push(root)
  const profiles = setupProfiles(['A', 'B'])
  const events: ImportProgress[] = [], rendered: ImportProgress[] = []
  const win = { isDestroyed: () => false, webContents: { send: (channel: string, p: ImportProgress) => {
    if (channel !== 'import:progress') return
    events.push(p)
    ;(globalThis as any).__gtIpcEvents.get(channel)?.({}, p)
  } } } as unknown as BrowserWindow
  registerLibraryIpc(() => win)
  window.api.session.setProfile('A', { __profile: 'A', __generation: currentActionGeneration() })
  off = window.api.onImportProgress(p => rendered.push(p))
  return { root, ...profiles, events, rendered, win,
    run: (paths: string[]) => window.api.library.importPaths(paths) }
}
const zero = { discovered: 0, attempted: 0, imported: 0, indexed: 0, ignored: 0, duplicates: 0, skipped: 0, filesystemErrors: 0, databaseErrors: 0 }

describe('M2.1.1 real IPC import outcomes and renderer delivery', () => {
  it('counts a normal import and delivers exactly one terminal event to the actual preload subscriber', async () => {
    const t = fixture({ 'one.mp4': 'one' })
    await t.run([join(t.root, 'one.mp4')])
    expect(t.events.at(-1)).toMatchObject({ status: 'completed', done: 1, processed: 1, total: null,
      counts: { ...zero, discovered: 1, attempted: 1, imported: 1 } })
    expect(t.rendered.filter(p => p.status !== 'running')).toHaveLength(1)
    expect(t.rendered.at(-1)).toEqual(t.events.at(-1))
    await new Promise(r => setTimeout(r, 250))
    expect(t.rendered.filter(p => p.status !== 'running')).toHaveLength(1)
  })
  it('accounts for a missing supported selection before the first stat', async () => {
    const t = fixture({}), path = join(t.root, 'missing.mp4')
    await t.run([path])
    expect(t.events.at(-1)).toMatchObject({ status: 'partial', done: 0, processed: 1, total: null,
      counts: { ...zero, attempted: 1, skipped: 1, filesystemErrors: 1 }, error: { stage: 'filesystem', code: 'ENOENT', path } })
  })
  it('reports an unreadable supported selection without inventing a successful import', async () => {
    const t = fixture({ 'denied.mp4': 'denied' }), path = join(t.root, 'denied.mp4'), stat = fsp.stat.bind(fsp)
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === path) throw Object.assign(new Error('injected denied stat'), { code: 'EACCES' })
      return stat(...args as [any])
    }) as typeof fsp.stat)
    await t.run([path])
    expect(t.events.at(-1)).toMatchObject({ status: 'partial', counts: { ...zero, attempted: 1, skipped: 1, filesystemErrors: 1 },
      error: { code: 'EACCES' } })
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([])
  })
  it('keeps successful files in a mixed import and explains the missing file', async () => {
    const t = fixture({ 'good.mp4': 'good' })
    await t.run([join(t.root, 'good.mp4'), join(t.root, 'missing.mp4')])
    expect(t.events.at(-1)).toMatchObject({ status: 'partial', done: 1, processed: 2,
      counts: { ...zero, discovered: 1, attempted: 2, imported: 1, skipped: 1, filesystemErrors: 1 } })
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([join(t.root, 'good.mp4')])
  })
  it('counts no successful rows from a rolled-back two-file transaction', async () => {
    const t = fixture({ 'first.mp4': 'first', 'second.mp4': 'different-length' })
    getDb().exec("CREATE TRIGGER fail_second BEFORE INSERT ON media WHEN NEW.path LIKE '%second.mp4' BEGIN SELECT RAISE(ABORT, 'rollback batch'); END")
    await expect(t.run([join(t.root, 'first.mp4'), join(t.root, 'second.mp4')])).rejects.toThrow('rollback batch')
    expect(t.events.at(-1)).toMatchObject({ status: 'failed', done: 2, processed: 2,
      counts: { ...zero, discovered: 2, attempted: 2, databaseErrors: 2 }, error: { stage: 'database' } })
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([])
    expect(t.rendered.filter(p => p.status === 'failed')).toHaveLength(1)
  })
  it('preserves the previous committed batch when a later batch fails', async () => {
    const t = fixture(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`f${i}.mp4`, 'x'.repeat(i + 1)])))
    getDb().exec("CREATE TRIGGER fail_last BEFORE INSERT ON media WHEN NEW.path LIKE '%f500.mp4' BEGIN SELECT RAISE(ABORT, 'last batch'); END")
    await expect(t.run(Array.from({ length: 501 }, (_, i) => join(t.root, `f${i}.mp4`)))).rejects.toThrow('last batch')
    expect(t.events.at(-1)).toMatchObject({ status: 'failed', done: 501, processed: 501,
      counts: { ...zero, discovered: 501, attempted: 501, imported: 500, databaseErrors: 1 } })
    expect(mediaPathsIn(t.dbPath('A'))).toHaveLength(500)
  })
  it('distinguishes indexed paths, separate identical copies and ignored discoveries', async () => {
    const t = fixture({ 'one.mp4': 'equal', 'copy.mp4': 'equal', 'ignored.mp4': 'ignored-longer' })
    await t.run([join(t.root, 'one.mp4')])
    t.events.length = 0
    await t.run([join(t.root, 'one.mp4'), join(t.root, 'one.mp4'), join(t.root, 'copy.mp4')])
    expect(t.events.at(-1)).toMatchObject({ status: 'completed', counts: { ...zero, discovered: 2, attempted: 2,
      indexed: 1, imported: 1, duplicates: 0, skipped: 0 } })
    addIgnored('A', [join(t.root, 'ignored.mp4')])
    const progress: ImportProgress[] = []
    await trackedImportFolders([t.root], 'A', p => progress.push(p))
    expect(progress.at(-1)).toMatchObject({ status: 'completed', counts: { ...zero, discovered: 3, attempted: 3,
      indexed: 2, ignored: 1, duplicates: 0, skipped: 1 } })
  })
  it('counts a discovered directory entry whose stat fails, without allowing prune', async () => {
    const t = fixture({ 'denied.mp4': 'denied' }), path = join(t.root, 'denied.mp4'), stat = fsp.stat.bind(fsp)
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === path) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return stat(...args as [any])
    }) as typeof fsp.stat)
    const progress: ImportProgress[] = []
    const result = await trackedImportFolders([t.root], 'A', p => progress.push(p))
    expect(result.roots[0].failedFiles).toEqual([{ path, code: 'EACCES' }])
    expect(progress.at(-1)).toMatchObject({ status: 'partial', counts: { ...zero, discovered: 1, attempted: 1,
      skipped: 1, filesystemErrors: 1 } })
  })
  it('cancels after discovery, preserves truthful attempts and drops the old terminal event after a profile switch', async () => {
    const t = fixture({ 'one.mp4': 'one' }), path = join(t.root, 'one.mp4'), stat = fsp.stat.bind(fsp), held = gate()
    releases.push(held.open)
    let entered = false, calls = 0
    vi.spyOn(fsp, 'stat').mockImplementation((async (...args: any[]) => {
      if (String(args[0]) === path && ++calls === 2) { entered = true; await held.promise }
      return stat(...args as [any])
    }) as typeof fsp.stat)
    const importing = t.run([path])
    const { until } = await import('../test/fixtures'); await until(() => entered)
    window.api.session.setProfile('')
    const switching = switchToProfile('B', () => t.win)
    await new Promise(r => setTimeout(r, 10)); held.open()
    await importing; expect((await switching).ok).toBe(true)
    expect(t.events.at(-1)).toMatchObject({ status: 'cancelled', done: 1, processed: 1,
      counts: { ...zero, discovered: 1, attempted: 1 } })
    expect(t.rendered.some(p => p.status === 'cancelled')).toBe(false)
    expect(mediaPathsIn(t.dbPath('A'))).toEqual([])
    expect(mediaPathsIn(t.dbPath('B'))).toEqual([])
  })
})
