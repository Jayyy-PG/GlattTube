/**
 * Watcher isolation (Checkpoint A/B/E): late chokidar events and the delayed
 * (400 ms) unlink flush must never touch a profile other than the one the
 * watcher was started for, and an unlink is only applied with proof of deletion.
 */
import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, promises as fsp, renameSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { getMedia, setLiked, upsertMedia } from '../db/queries'
import { startWatcher, stopWatcher } from './watcher'
import { importFolders } from './import'
import { makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'

const fake = vi.hoisted(() => ({ emitter: null as null | import('events').EventEmitter }))
vi.mock('./watcherTransport', () => ({
  watcherWorkerCount: () => 0,
  createWatcher: () => {
      const em = new EventEmitter() as EventEmitter & { close: () => Promise<void> }
      em.close = async () => undefined
      fake.emitter = em
      return em
    }
}))

const sent: { channel: string; payload: unknown }[] = []
const win = {
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: unknown) => void sent.push({ channel, payload }) }
} as unknown as BrowserWindow
const trees: string[] = []

afterEach(() => {
  vi.useRealTimers()
  stopWatcher()
  vi.restoreAllMocks()
  sent.length = 0
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

function row(path: string, root: string): Parameters<typeof upsertMedia>[0] {
  return {
    id: mediaId(path), path, type: 'video', title: 't', category: 'Allgemein', sourceCategory: 'Allgemein',
    root, added: '2020-01-01', filedate: '2020-01-01', size: 1
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('watcher unlink reconciliation', () => {
  it.each(['replacement-first', 'original-first'])('keeps physical metadata ownership across %s watcher events', async order => {
    const root = makeTree({ 'a.mp4': 'original' }); trees.push(root)
    setupProfiles(['A'], { A: { folders: [root] } })
    await importFolders([root], 'A')
    const a = join(root, 'a.mp4'), b = join(root, 'b.mp4'), id = mediaId(a)
    setLiked(id, true); startWatcher([root], win, 'A')
    renameSync(a, b); writeFileSync(a, 'replacement')
    for (const path of order === 'replacement-first' ? [a, b] : [b, a]) {
      await Promise.all(fake.emitter!.listeners(path === a ? 'change' : 'add').map(listener => listener(path)))
    }
    // A delayed unlink for the old name must not retire its new owner.
    fake.emitter!.emit('unlink', a); await sleep(450)
    expect(getMedia(id)).toMatchObject({ path: b, liked: true })
    await Promise.all(fake.emitter!.listeners('change').map(listener => listener(a)))
    expect(getMedia(id)).toMatchObject({ path: b, liked: true })
  })

  it('notifies the view after a case-only rename, without announcing a new file', async () => {
    const root = makeTree({ 'clip.mp4': 'race' }); trees.push(root)
    setupProfiles(['A'], { A: { folders: [root] } })
    await importFolders([root], 'A'); startWatcher([root], win, 'A')
    const destination = join(root, 'CLIP.mp4')
    renameSync(join(root, 'clip.mp4'), destination)
    await Promise.all(fake.emitter!.listeners('change').map(listener => listener(destination)))
    await until(() => sent.some(event => event.channel === 'files:removed' && Array.isArray(event.payload) && event.payload.length === 0))
    expect(sent.filter(event => event.channel === 'files:new')).toHaveLength(0)
  })
  it.each(['add-first', 'unlink-first'])('preserves external rename history with %s ordering', async order => {
    const root = makeTree({ 'original.mp4': 'race' }); trees.push(root)
    const { dbPath } = setupProfiles(['A'], { A: { folders: [root] } })
    const original = join(root, 'original.mp4'), destination = join(root, 'renamed.mp4')
    await importFolders([root], 'A'); const id = mediaId(original); setLiked(id, true)
    startWatcher([root], win, 'A'); renameSync(original, destination)
    if (order === 'unlink-first') {
      fake.emitter!.emit('unlink', original)
      await until(() => mediaPathsIn(dbPath('A')).length === 0)
    }
    await Promise.all(fake.emitter!.listeners('add').map(listener => listener(destination)))
    if (order === 'add-first') {
      fake.emitter!.emit('unlink', original)
      await sleep(450)
    }
    expect(mediaPathsIn(dbPath('A'))).toEqual([destination])
    expect(getMedia(id)).toMatchObject({ path: destination, liked: true, title: 'renamed' })
  })

  it('retains ambiguous empty-root history and reports incomplete reconciliation', async () => {
    const root = makeTree({}); trees.push(root)
    const { dbPath } = setupProfiles(['A'])
    upsertMedia(row(join(root, 'ambiguous.mp4'), root))
    startWatcher([root], win, 'A')
    await expect(Promise.all(fake.emitter!.listeners('reconcile').map(listener => listener('add-only')))).rejects.toThrow(/incomplete/)
    await expect(Promise.all(fake.emitter!.listeners('reconcile').map(listener => listener('recovery')))).rejects.toThrow(/incomplete/)
    expect(mediaPathsIn(dbPath('A'))).toEqual([join(root, 'ambiguous.mp4')])
  })
  it('explicit overflow recovery imports missed additions and retires proven missing paths', async () => {
    const root = makeTree({ 'kept.mp4': 'kept', 'gone.mp4': 'gone' }); trees.push(root)
    const { dbPath } = setupProfiles(['A'])
    upsertMedia(row(join(root, 'kept.mp4'), root)); upsertMedia(row(join(root, 'gone.mp4'), root))
    startWatcher([root], win, 'A')
    await Promise.all(fake.emitter!.listeners('reconcile').map(listener => listener('add-only')))
    unlinkSync(join(root, 'gone.mp4')); writeFileSync(join(root, 'missed.mp4'), 'missed')
    await Promise.all(fake.emitter!.listeners('reconcile').map(listener => listener()))
    expect(mediaPathsIn(dbPath('A'))).toEqual([join(root, 'kept.mp4'), join(root, 'missed.mp4')].sort())
  })
  it('removes a genuinely deleted file after the debounce (positive control)', async () => {
    const root = makeTree({ 'A/clip.mp4': 'x' })
    trees.push(root)
    const { dbPath } = setupProfiles(['A'])
    const file = join(root, 'A', 'clip.mp4')
    upsertMedia(row(file, root))
    await importFolders([root], 'A') // Persist the root's physical identity before deletion.
    startWatcher([root], win, 'A')
    unlinkSync(file)
    fake.emitter!.emit('unlink', file)
    await sleep(600)
    expect(mediaPathsIn(dbPath('A'))).toEqual([])
    expect(sent).toEqual([{ channel: 'files:removed', payload: [file] }])
  })

  it('keeps the entry when the folder is unreadable/offline (no proof of deletion)', async () => {
    const root = makeTree({ 'A/clip.mp4': 'x' })
    trees.push(root)
    const { dbPath } = setupProfiles(['A'])
    const file = join(root, 'A', 'clip.mp4')
    upsertMedia(row(file, root))
    const original = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (String(p).startsWith(root)) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return original(p, o)
    }) as never)
    startWatcher([root], win, 'A')
    fake.emitter!.emit('unlink', file) // e.g. drive went to sleep / USB unplugged
    await sleep(600)
    expect(mediaPathsIn(dbPath('A'))).toEqual([file])
  })

  it('a pending removal flush from profile A can never delete rows in profile B', async () => {
    const root = makeTree({ 'A/clip.mp4': 'x' })
    trees.push(root)
    const { dbPath } = setupProfiles(['A', 'B'])
    const file = join(root, 'A', 'clip.mp4')
    upsertMedia(row(file, root)) // in A
    switchProfileDb(dbPath('B'))
    upsertMedia(row(file, root)) // B tracks the same physical file
    switchProfileDb(dbPath('A'))

    startWatcher([root], win, 'A')
    unlinkSync(file)
    fake.emitter!.emit('unlink', file) // queued, flush due in 400 ms
    // Profile switch: stop the watcher, then open B (what performSwitch does).
    stopWatcher()
    switchProfileDb(dbPath('B'))
    await sleep(600)
    expect(mediaPathsIn(dbPath('B'))).toEqual([file]) // untouched
    expect(sent).toEqual([])
  })

  it('late events from a stopped watcher are ignored', async () => {
    const root = makeTree({ 'new.mp4': 'x' })
    trees.push(root)
    const { dbPath } = setupProfiles(['A', 'B'])
    startWatcher([root], win, 'A')
    const old = fake.emitter!
    stopWatcher()
    switchProfileDb(dbPath('B'))
    old.emit('add', join(root, 'new.mp4'))
    old.emit('unlink', join(root, 'whatever.mp4'))
    await sleep(500)
    expect(mediaPathsIn(dbPath('A'))).toEqual([])
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })
})

describe('M1.1 G — events arriving during a profile-switch attempt', () => {
  /** Keep a switch in its quiescing phase with a slow non-cancellable op; returns release. */
  async function quiescing(): Promise<{ release: () => void; switching: Promise<{ ok: boolean }>; finish: (ms: number) => Promise<void> }> {
    const { runProfileOperation, isSwitching } = await import('./profileSession')
    const { switchToProfile } = await import('../ipc/profiles')
    const g = (await import('../test/fixtures')).gate()
    const op = runProfileOperation('fileop', 'A', () => g.promise)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const switching = switchToProfile('B', () => win)
    await vi.advanceTimersByTimeAsync(5)
    expect(isSwitching()).toBe(true)
    return {
      release: g.open,
      switching,
      finish: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms)
        vi.useRealTimers()
        g.open()
        await op
      }
    }
  }

  it('add + addDir + unlink during a REFUSED switch are all processed exactly once in A, nothing in B', async () => {
    const root = makeTree({ 'gone.mp4': 'G' })
    trees.push(root)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] } })
    upsertMedia(row(join(root, 'gone.mp4'), root))
    await importFolders([root], 'A')
    startWatcher([root], win, 'A')
    const s = await quiescing()
    writeFileSync(join(root, 'new.mp4'), 'N')
    mkdirSync(join(root, 'Neu'))
    writeFileSync(join(root, 'Neu', 'inner.mp4'), 'I')
    unlinkSync(join(root, 'gone.mp4'))
    fake.emitter!.emit('add', join(root, 'new.mp4'))
    fake.emitter!.emit('add', join(root, 'new.mp4')) // a duplicate event
    fake.emitter!.emit('addDir', join(root, 'Neu'))
    fake.emitter!.emit('unlink', join(root, 'gone.mp4'))
    await s.finish(31_000) // switch refused: the file op took too long
    expect((await s.switching).ok).toBe(false)
    await until(() => {
      const paths = mediaPathsIn(dbPath('A'))
      return paths.includes(join(root, 'Neu', 'inner.mp4')) && paths.includes(join(root, 'new.mp4')) && !paths.includes(join(root, 'gone.mp4'))
    }, 4000)
    expect(mediaPathsIn(dbPath('A'))).toEqual([join(root, 'Neu', 'inner.mp4'), join(root, 'new.mp4')].sort())
    expect(sent.filter((m) => m.channel === 'files:new')).toHaveLength(1)
    expect(sent.filter((m) => m.channel === 'files:removed')).toEqual([{ channel: 'files:removed', payload: [join(root, 'gone.mp4')] }])
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })

  it('after a SUCCESSFUL switch, events of A’s watcher are dropped — never written into B', async () => {
    const root = makeTree({})
    trees.push(root)
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] } })
    startWatcher([root], win, 'A')
    const s = await quiescing()
    writeFileSync(join(root, 'late.mp4'), 'L')
    fake.emitter!.emit('add', join(root, 'late.mp4'))
    await s.finish(10)
    expect((await s.switching).ok).toBe(true)
    await sleep(300)
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
    expect(mediaPathsIn(dbPath('A'))).toEqual([]) // A's next rescan picks it up
  })
})
