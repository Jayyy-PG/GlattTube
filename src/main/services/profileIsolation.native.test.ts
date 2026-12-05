/**
 * Checkpoint A (F01/F02) against real better-sqlite3 profile databases:
 * overlapping scans, switches during scans/file operations, failed DB opens,
 * serialized switches and removal of the active profile — asserting that no
 * row ever lands in the wrong profile's DB file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, promises as fsp, rmSync } from 'fs'
import type { BrowserWindow } from 'electron'
import { getCurrentDbFile } from '../db/connection'
import { getCounts, upsertMedia } from '../db/queries'
import { getActiveProfileId, getProfiles } from './config'
import { trackedImportFolders } from './import'
import { listOperations, OperationRejectedError, runProfileOperation, waitForOperations } from './profileSession'
import { removeProfileSafely, switchToProfile } from '../ipc/profiles'
import { startWatcher, stopWatcher } from './watcher'
import { gate, makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'

vi.mock('./watcher', () => ({ startWatcher: vi.fn(), stopWatcher: vi.fn() }))

const fakeWin = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
const getWin = (): BrowserWindow => fakeWin
const trees: string[] = []

function row(path: string): Parameters<typeof upsertMedia>[0] {
  return {
    id: path.toLowerCase(),
    path,
    type: 'video',
    title: path,
    category: 'Allgemein',
    sourceCategory: 'Allgemein',
    root: '',
    added: new Date().toISOString(),
    filedate: new Date().toISOString(),
    size: 1
  }
}

/** Hold fs.promises.readdir for any directory whose path contains `marker` until released. */
function blockReaddir(marker: string): { reached: () => number; release: () => void } {
  const g = gate()
  let reached = 0
  const original = fsp.readdir.bind(fsp)
  vi.spyOn(fsp, 'readdir').mockImplementation((async (dir: string, opts?: unknown) => {
    if (String(dir).includes(marker)) {
      reached++
      await g.promise
    }
    return original(dir, opts as never)
  }) as never)
  return { reached: () => reached, release: g.open }
}

beforeEach(() => {
  vi.mocked(startWatcher).mockClear()
  vi.mocked(stopWatcher).mockClear()
})

afterEach(async () => {
  vi.restoreAllMocks()
  expect((await waitForOperations(3000)).settled).toBe(true)
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

describe('F01 — overlapping scans and profile switches', () => {
  it('two overlapping scans are both cancelled and awaited; nothing lands in B or in A after cancellation', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const rootA1 = makeTree({ 'ok/one.mp4': '1', 'blocked/two.mp4': '2', 'blocked/three.mp4': '3' })
    const rootA2 = makeTree({ 'ok/four.mp4': '4', 'blocked/five.mp4': '5' })
    trees.push(rootA1, rootA2)
    const block = blockReaddir('blocked')

    const scan1 = trackedImportFolders([rootA1], 'A')
    const scan2 = trackedImportFolders([rootA2], 'A')
    // Recursive traversal is serialized: the second operation is registered,
    // but must not start HDD work while the first one is blocked.
    try {
      await until(() => block.reached() === 1)
    } catch (error) {
      block.release()
      await Promise.allSettled([scan1, scan2])
      throw error
    }
    expect(listOperations().filter((o) => o.kind === 'import')).toHaveLength(2)

    const switching = switchToProfile('B', getWin)
    await new Promise((r) => setTimeout(r, 50))
    // The first scan is in readdir, the second is queued; both must be drained.
    expect(getActiveProfileId()).toBe('A')
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    expect(listOperations().every((o) => o.cancelRequested)).toBe(true)

    block.release()
    const [r1, r2] = await Promise.all([scan1, scan2])
    const res = await switching
    expect(res.ok).toBe(true)
    expect(r1.cancelled).toBe(true)
    expect(r2.cancelled).toBe(true)
    expect(listOperations()).toEqual([])
    expect(getActiveProfileId()).toBe('B')
    expect(getCurrentDbFile()).toBe(dbPath('B'))
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
    // Batches discovered before cancellation were dropped, not written anywhere.
    expect(mediaPathsIn(dbPath('A'))).toEqual([])
  })

  it('a completed scan writes only to its own profile; a scan for an inactive profile is refused', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const root = makeTree({ 'x/a.mp4': 'a', 'b.mp4': 'b' })
    trees.push(root)
    const res = await trackedImportFolders([root], 'A')
    expect(res.cancelled).toBe(false)
    expect(mediaPathsIn(dbPath('A'))).toHaveLength(2)

    expect((await switchToProfile('B', getWin)).ok).toBe(true)
    await expect(trackedImportFolders([root], 'A')).rejects.toBeInstanceOf(OperationRejectedError)
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })

  it('a slow non-cancellable file operation finishes its DB write in A before the switch opens B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const g = gate()
    const move = runProfileOperation('fileop', 'A', async (op) => {
      await g.promise
      op.assertWritable()
      upsertMedia(row('C:\\moved\\clip.mp4'))
    })
    const switching = switchToProfile('B', getWin)
    await new Promise((r) => setTimeout(r, 50))
    expect(getCurrentDbFile()).toBe(dbPath('A')) // waiting, not switched
    g.open()
    await move
    expect((await switching).ok).toBe(true)
    expect(mediaPathsIn(dbPath('A'))).toEqual(['C:\\moved\\clip.mp4'])
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })

  it('simultaneous switch requests are serialized and end consistent', async () => {
    const { dbPath } = setupProfiles(['A', 'B', 'C'])
    const results = await Promise.all([
      switchToProfile('B', getWin),
      switchToProfile('C', getWin),
      switchToProfile('A', getWin),
      switchToProfile('C', getWin)
    ])
    expect(results.every((r) => r.ok)).toBe(true)
    expect(getActiveProfileId()).toBe('C')
    expect(getCurrentDbFile()).toBe(dbPath('C'))
    // Exactly one stop per real change and the last watcher started is C's.
    expect(vi.mocked(startWatcher).mock.calls.at(-1)?.[2]).toBe('C')
    expect(vi.mocked(stopWatcher)).toHaveBeenCalledTimes(4)
  })

  it('a profile DB that cannot be opened leaves A open, active and queryable', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    upsertMedia(row('C:\\a\\only-in-a.mp4'))
    // Make B's DB path unopenable: a directory where the file should be.
    rmSync(dbPath('B'), { force: true })
    mkdirSync(dbPath('B'))

    const res = await switchToProfile('B', getWin)
    expect(res.ok).toBe(false)
    expect(res.activeId).toBe('A')
    expect(res.error).toMatch(/Datenbank/)
    expect(getActiveProfileId()).toBe('A')
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    expect(getCounts().video).toBe(1) // the open connection still works and is A's
    expect(vi.mocked(startWatcher).mock.calls.at(-1)?.[2]).toBe('A') // A's watcher restored
    rmSync(dbPath('B'), { recursive: true, force: true })
  })
})

describe('F02 — removing the active profile', () => {
  it('switches config, DB, queries and watcher to B before removing A; never deletes A’s DB file', async () => {
    const { dbPath } = setupProfiles(['A', 'B'], { B: { folders: ['D:\\B-Clips'] } })
    upsertMedia(row('C:\\a\\1.mp4'))
    expect((await switchToProfile('B', getWin)).ok).toBe(true)
    upsertMedia(row('D:\\b\\1.mp4'))
    upsertMedia(row('D:\\b\\2.mp4'))
    expect((await switchToProfile('A', getWin)).ok).toBe(true)
    vi.mocked(startWatcher).mockClear()

    const res = await removeProfileSafely('A', getWin)
    expect(res).toMatchObject({ ok: true, switched: true, activeId: 'B' })
    expect(res.counts?.video).toBe(2)
    expect(getProfiles().map((p) => p.id)).toEqual(['B'])
    expect(getActiveProfileId()).toBe('B')
    expect(getCurrentDbFile()).toBe(dbPath('B'))
    expect(getCounts().video).toBe(2)
    expect(vi.mocked(startWatcher)).toHaveBeenCalledWith(['D:\\B-Clips'], fakeWin, 'B', { archiveMode: false })
    expect(existsSync(dbPath('A'))).toBe(true) // profile DB file kept
    expect(mediaPathsIn(dbPath('A'))).toEqual(['C:\\a\\1.mp4']) // and untouched
  })

  it('refuses to remove the last remaining profile', async () => {
    setupProfiles(['A'])
    const res = await removeProfileSafely('A', getWin)
    expect(res.ok).toBe(false)
    expect(getProfiles().map((p) => p.id)).toEqual(['A'])
  })

  it('refuses (and removes nothing) when the switch away from the active profile fails', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    rmSync(dbPath('B'), { force: true })
    mkdirSync(dbPath('B'))
    const res = await removeProfileSafely('A', getWin)
    expect(res.ok).toBe(false)
    expect(res.switched).toBe(false)
    expect(getProfiles().map((p) => p.id)).toEqual(['A', 'B'])
    expect(getActiveProfileId()).toBe('A')
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    rmSync(dbPath('B'), { recursive: true, force: true })
  })

  it('removing a non-active profile does not touch the open DB or watcher', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const res = await removeProfileSafely('B', getWin)
    expect(res).toMatchObject({ ok: true, switched: false, activeId: 'A' })
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    expect(vi.mocked(stopWatcher)).not.toHaveBeenCalled()
  })

  it('an operation started for A cannot write once A was removed and B is active', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const g = gate()
    let attempted = false
    const stale = runProfileOperation(
      'import',
      'A',
      async (op) => {
        await g.promise // ignores cancellation on purpose
        attempted = true
        op.assertWritable()
        upsertMedia(row('C:\\late\\write.mp4'))
      },
      { cancellable: true }
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const removing = removeProfileSafely('A', getWin)
    await vi.advanceTimersByTimeAsync(61_000) // both switch phases time out → refused
    const res = await removing
    vi.useRealTimers()
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/abgebrochen/)
    expect(getProfiles().map((p) => p.id)).toEqual(['A', 'B']) // nothing removed
    expect(getCurrentDbFile()).toBe(dbPath('A'))

    g.open()
    await expect(stale).rejects.toThrow(/nicht mehr aktiven Profil/)
    expect(attempted).toBe(true)
    expect(mediaPathsIn(dbPath('A'))).toEqual([]) // the epoch moved on: even A refuses the late write
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })
})

describe('profile switch result', () => {
  it('rejects an unknown profile id without changing anything', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const res = await switchToProfile('nope', getWin)
    expect(res).toMatchObject({ ok: false, activeId: 'A' })
    expect(getCurrentDbFile()).toBe(dbPath('A'))
  })
})
