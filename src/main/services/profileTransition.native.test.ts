/**
 * M1.1 Checkpoint B: admission/transition state. Drives the real IPC handlers
 * (registered by the real register*Ipc functions) against real profile DBs;
 * only FFmpeg is replaced by controllable promises.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync, statSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { getCurrentDbFile, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { upsertMedia } from '../db/queries'
import { currentPhase, isSwitching, listOperations, runProfileOperation, waitForOperations } from './profileSession'
import { switchToProfile } from '../ipc/profiles'
import { registerContentIpc } from '../ipc/content'
import { registerFileOpsIpc } from '../ipc/fileops'
import { registerLibraryIpc } from '../ipc/library'
import { registerMediaIpc } from '../ipc/media'
import { gate, ipc, makeTree, queryFile, setupProfiles, until } from '../test/fixtures'

const ff = vi.hoisted(() => ({
  owned: new Map<string,{path:string;ino:bigint;dev:bigint}>(),
  probe: null as null | (() => Promise<number | null>),
  trim: null as null | ((out: string) => Promise<void>)
}))
vi.mock('./ffmpeg', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ffmpeg')>()
  return {
    ...real,
    probeDuration: () => (ff.probe ? ff.probe() : Promise.resolve(null)),
    mediaOutputIdentity:(file:string)=>ff.owned.get(file),
    cleanupMediaOutput:async(file:string)=>{const id=ff.owned.get(file);if(!id)return false;return (await import('./fileTransferIo')).removeOwnedFile(id).then(r=>r==='removed')},
    runFfmpeg: (args: string[]) => {
      const out = args.find((a) => a.endsWith('.gtttrim.tmp'))!
      return { promise: ff.trim ? ff.trim(out).then(()=>{const st=statSync(out,{bigint:true});ff.owned.set(out,{path:out,ino:st.ino,dev:st.dev})}) : Promise.resolve(), cancel: () => undefined }
    }
  }
})
vi.mock('./watcher', () => ({ startWatcher: vi.fn(), stopWatcher: vi.fn() }))

const win = { isDestroyed: () => false, webContents: { send: () => undefined } } as unknown as BrowserWindow
const getWin = (): BrowserWindow => win
const A = { __profile: 'A' }
const B = { __profile: 'B' }
const trees: string[] = []

beforeAll(() => {
  registerContentIpc()
  registerFileOpsIpc()
  registerLibraryIpc(getWin)
  registerMediaIpc(getWin)
})
afterEach(async () => {
  ff.probe = ff.trim = null
  vi.useRealTimers()
  expect((await waitForOperations(5000)).settled).toBe(true)
  expect(currentPhase()).toBe('active')
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

/** The same physical file tracked in both profiles (ids are path hashes). */
function sharedRow(path: string, dbPath: (id: string) => string): string {
  const id = mediaId(path)
  const r = { id, path, type: 'video' as const, title: 't', category: 'K', sourceCategory: 'K', root: '', added: 'x', filedate: 'y', size: 1 }
  switchProfileDb(dbPath('B'))
  upsertMedia(r)
  switchProfileDb(dbPath('A'))
  upsertMedia(r)
  return id
}
const durationIn = (file: string, id: string): unknown => queryFile(file, 'SELECT duration_secs AS d FROM media WHERE id = ?', id)[0]

describe('admission during a switch', () => {
  it('every profile-bound call is refused while quiescing — nothing reaches A or B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const id = sharedRow('C:\\s\\a.mp4', dbPath)
    const g = gate()
    const hold = runProfileOperation('fileop', 'A', () => g.promise)
    const switching = switchToProfile('B', getWin)
    await until(() => isSwitching())
    expect(await ipc('media:ensureDuration', id, 'C:\\s\\a.mp4', A)).toBeNull()
    await expect(ipc('library:setLiked', id, true, A)).rejects.toThrow(/Profilwechsel läuft/)
    await expect(ipc('media:update', id, { title: 'neu', category: 'K', tags: [] }, A)).rejects.toThrow(/Profilwechsel/)
    expect(await ipc('fileops:trash', id, A)).toMatchObject({ ok: false })
    expect(await ipc('media:trimOverwrite', { input: 'x', start: 0, end: 1 }, A)).toMatchObject({ success: false })
    g.open()
    await hold
    expect((await switching).ok).toBe(true)
    for (const db of [dbPath('A'), dbPath('B')]) {
      expect(queryFile(db, 'SELECT title, liked, duration_secs AS d FROM media WHERE id = ?', id)).toEqual([{ title: 't', liked: 0, d: null }])
    }
  })

  it('a probe admitted in A that finishes after B is active writes nowhere', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const id = sharedRow('C:\\s\\late.mp4', dbPath)
    const probe = gate()
    ff.probe = async () => {
      await probe.promise
      return 99
    }
    const dur = ipc('media:ensureDuration', id, 'C:\\s\\late.mp4', A) // admitted while A is active
    expect((await switchToProfile('B', getWin)).ok).toBe(true) // probes don't hold a switch up
    probe.open()
    expect(await dur).toBe(99)
    expect(durationIn(dbPath('B'), id)).toEqual({ d: null })
    expect(durationIn(dbPath('A'), id)).toEqual({ d: null })
  })

  it('a delayed call from A’s UI after B became active is refused, not redirected to B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const id = sharedRow('C:\\s\\same.mp4', dbPath)
    expect((await switchToProfile('B', getWin)).ok).toBe(true)
    await expect(ipc('library:setLiked', id, true, A)).rejects.toThrow(/anderen Profil/)
    await expect(ipc('library:remove', id, A)).rejects.toThrow(/anderen Profil/)
    expect(await ipc('media:ensureDuration', id, 'C:\\s\\same.mp4', A)).toBeNull()
    expect(queryFile(dbPath('B'), 'SELECT liked FROM media WHERE id = ?', id)).toEqual([{ liked: 0 }])
    // The same call made from B's UI works.
    await ipc('library:setLiked', id, true, B)
    expect(queryFile(dbPath('B'), 'SELECT liked FROM media WHERE id = ?', id)).toEqual([{ liked: 1 }])
  })

  it('a call without any profile context is refused', async () => {
    const { dbPath } = setupProfiles(['A'])
    const id = sharedRow('C:\\s\\x.mp4', () => dbPath('A'))
    await expect(ipc('library:setLiked', id, true)).rejects.toThrow(/Profilkontext fehlt/)
  })

  it('a refused switch (timeout) re-opens admission in A; a late probe of the old epoch writes nothing', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const id = sharedRow('C:\\s\\t.mp4', dbPath)
    const probe = gate()
    ff.probe = async () => {
      await probe.promise
      return 5
    }
    const dur = ipc('media:ensureDuration', id, 'C:\\s\\t.mp4', A)
    const stuck = gate()
    const scan = runProfileOperation('import', 'A', () => stuck.promise, { cancellable: true }) // ignores cancel
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const switching = switchToProfile('B', getWin)
    await vi.advanceTimersByTimeAsync(31_000)
    vi.useRealTimers()
    expect((await switching).ok).toBe(false)
    expect(currentPhase()).toBe('active')
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    probe.open()
    await dur
    expect(durationIn(dbPath('A'), id)).toEqual({ d: null }) // admitted before the epoch bump → stale
    stuck.open()
    await scan
    // New work after the failed switch is admitted normally and lands in A.
    ff.probe = async () => 6
    expect(await ipc('media:ensureDuration', id, 'C:\\s\\t.mp4', A)).toBe(6)
    expect(durationIn(dbPath('A'), id)).toEqual({ d: 6 })
    expect(durationIn(dbPath('B'), id)).toEqual({ d: null })
  })
})

describe('trimOverwrite is a tracked physical operation', () => {
  it('blocks the switch until the file is replaced and A’s row describes the new file; nothing in B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const dir = makeTree({})
    trees.push(dir)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'v.mp4')
    writeFileSync(file, Buffer.alloc(8000, 1))
    const id = sharedRow(file, dbPath)
    const done = gate()
    ff.trim = async (out) => {
      await done.promise
      writeFileSync(out, Buffer.alloc(2048, 3))
    }
    const trim = ipc<{ success: boolean; size: number }>('media:trimOverwrite', { input: file, start: 1, end: 4 }, A)
    await until(() => listOperations().some((o) => o.kind === 'trim'))
    const switching = switchToProfile('B', getWin)
    await new Promise((r) => setTimeout(r, 50))
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    done.open()
    expect(await trim).toMatchObject({ success: true, size: 2048 })
    expect((await switching).ok).toBe(true)
    expect(queryFile(dbPath('A'), 'SELECT size, duration_secs AS d FROM media WHERE id = ?', id)).toEqual([{ size: 2048, d: 3 }])
    expect(queryFile(dbPath('B'), 'SELECT size, duration_secs AS d FROM media WHERE id = ?', id)).toEqual([{ size: 1, d: null }])
  })

  it('a trim that outlasts the switch budget makes the switch refuse — the trim still completes in A', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const dir = makeTree({})
    trees.push(dir)
    const file = join(dir, 'w.mp4')
    writeFileSync(file, Buffer.alloc(8000, 1))
    const id = sharedRow(file, dbPath)
    const done = gate()
    ff.trim = async (out) => {
      await done.promise
      writeFileSync(out, Buffer.alloc(3000, 3))
    }
    const trim = ipc<{ success: boolean }>('media:trimOverwrite', { input: file, start: 0, end: 2 }, A)
    await until(() => listOperations().some((o) => o.kind === 'trim'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const switching = switchToProfile('B', getWin)
    await vi.advanceTimersByTimeAsync(30_100)
    vi.useRealTimers()
    const r = await switching
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/trim/)
    done.open()
    expect((await trim).success).toBe(true)
    expect(queryFile(dbPath('A'), 'SELECT size FROM media WHERE id = ?', id)).toEqual([{ size: 3000 }])
  })
})
