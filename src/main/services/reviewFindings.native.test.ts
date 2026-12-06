/**
 * Milestone 1.1 — one regression test per finding of the independent review.
 * Every test drives REAL production code (IPC handlers registered by the real
 * register*Ipc functions, real better-sqlite3 profile DBs, real files on the
 * Windows filesystem in temp dirs). Only external processes (FFmpeg) and, where
 * a race must be forced, single fs calls / chokidar are replaced.
 */
import { EventEmitter } from 'events'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync, closeSync } from 'fs'
import { join } from 'path'
import type { BrowserWindow } from 'electron'
import { getCurrentDbFile, getDb, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { addToPlaylist, createPlaylist } from '../db/playlists'
import { getMedia, listEffectiveMedia, mergeDuplicateInto, updateMedia, upsertMedia } from '../db/queries'
import { getActiveProfile, getActiveProfileId, saveProfileSettings, getProfileSettings } from './config'
import { dedupeLibrary, sameContent } from './dedupe'
import { exportPlaylist } from './exportPlaylist'
import { transferFile } from './fileOps'
import * as io from './fileTransferIo'
import { importFolders } from './import'
import { rescanProfile } from './maintenance'
import { isSwitching, listOperations, runProfileOperation, waitForOperations } from './profileSession'
import { startWatcher, stopWatcher } from './watcher'
import { switchToProfile } from '../ipc/profiles'
import { registerContentIpc } from '../ipc/content'
import { registerMediaIpc } from '../ipc/media'
import { registerThumbnailIpc } from '../ipc/thumbnails'
import { paths } from './paths'
import { gate, ipc, makeTree, mediaPathsIn, queryFile, setupProfiles, until } from '../test/fixtures'

// FFmpeg is an external process: replace just the calls these tests drive.
const ff = vi.hoisted(() => ({
  owned: new Map<string,{path:string;ino:bigint;dev:bigint}>(),
  probe: null as null | (() => Promise<number | null>),
  thumb: null as null | ((out: string) => Promise<{ ok: boolean; durationSecs: number | null }>),
  trim: null as null | ((out: string) => Promise<void>)
}))
vi.mock('./ffmpeg', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ffmpeg')>()
  return {
    ...real,
    mediaOutputIdentity:(file:string)=>ff.owned.get(file),
    cleanupMediaOutput:async(file:string)=>{const identity=ff.owned.get(file);if(!identity)return false;return (await import('./fileTransferIo')).removeOwnedFile(identity).then(state=>state==='removed')},
    probeDuration: () => (ff.probe ? ff.probe() : Promise.resolve(null)),
    generateThumb: (_i: string, out: string) => (ff.thumb ? ff.thumb(out) : Promise.resolve({ ok: false, durationSecs: null })),
    runFfmpeg: (args: string[]) => {
      const out = args.find((a) => a.endsWith('.gtttrim.tmp')) ?? args.at(-1)!
      return { promise: ff.trim ? ff.trim(out).then(()=>{const st=statSync(out,{bigint:true});ff.owned.set(out,{path:out,ino:st.ino,dev:st.dev})}) : Promise.resolve(), cancel: () => undefined }
    }
  }
})
const chokidarFake = vi.hoisted(() => ({ emitter: null as null | import('events').EventEmitter }))
vi.mock('./watcherTransport', () => ({
  watcherWorkerCount: () => 0,
  createWatcher: () => {
      const em = new EventEmitter() as EventEmitter & { close: () => Promise<void> }
      em.close = async () => undefined
      chokidarFake.emitter = em
      return em
    }
}))

const win = { isDestroyed: () => false, webContents: { send: () => undefined } } as unknown as BrowserWindow
const getWin = (): BrowserWindow => win
const trees: string[] = []
const tree = (spec: Record<string, string | Buffer>): string => {
  const t = makeTree({})
  trees.push(t)
  for (const [rel, c] of Object.entries(spec)) {
    mkdirSync(join(t, rel, '..'), { recursive: true })
    writeFileSync(join(t, rel), c)
  }
  return t
}
function row(path: string, extra: Partial<Parameters<typeof upsertMedia>[0]> = {}): string {
  const id = mediaId(path)
  upsertMedia({
    id, path, type: 'video', title: 'clip', category: 'Kat', sourceCategory: 'Kat', root: '',
    added: '2020-01-01', filedate: '2020-01-01', size: 1, ...extra
  })
  return id
}

beforeAll(() => {
  registerContentIpc()
  registerMediaIpc(getWin)
  registerThumbnailIpc()
})
afterEach(async () => {
  ff.probe = ff.thumb = ff.trim = null
  stopWatcher()
  vi.restoreAllMocks()
  vi.useRealTimers()
  expect((await waitForOperations(5000)).settled).toBe(true)
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

/** Hold a switch in its waiting phase with a tracked op that ignores cancellation. */
function holdSwitch(profileId: string): { release: () => void } {
  const g = gate()
  void runProfileOperation('import', profileId, () => g.promise, { cancellable: true }).catch(() => undefined)
  return { release: g.open }
}

describe('A (P0) — transferFile never deletes a file it does not own', () => {
  it('unrelated destination survives: source vanishes right before the copy (ENOENT)', async () => {
    const src = tree({ 'clip.mp4': 'SOURCE' })
    const dest = tree({ 'clip.mp4': 'UNRELATED' })
    vi.spyOn(io, 'copyBytes').mockImplementation(async () => {
      unlinkSync(join(src, 'clip.mp4'))
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })
    const r = await transferFile(join(src, 'clip.mp4'), dest, 'move')
    const unrelatedDestinationSurvives = existsSync(join(dest, 'clip.mp4')) && readFileSync(join(dest, 'clip.mp4'), 'utf8') === 'UNRELATED'
    expect(r.ok).toBe(false)
    expect(unrelatedDestinationSurvives).toBe(true)
  })
})

describe('B (P1) — no cross-profile metadata writes during a switch', () => {
  it('a duration probe started while the switch is quiescing never writes into B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const file = 'C:\\shared\\clip.mp4'
    const id = row(file)
    switchProfileDb(dbPath('B'))
    row(file)
    switchProfileDb(dbPath('A'))
    const hold = holdSwitch('A')
    const switching = switchToProfile('B', getWin)
    await until(() => isSwitching())
    await new Promise((r) => setTimeout(r, 20)) // epoch already bumped, still waiting
    const probe = gate()
    ff.probe = async () => {
      await probe.promise
      return 42
    }
    const dur = ipc('media:ensureDuration', id, file, { __profile: 'A' }) // user acted in A's UI
    hold.release()
    expect((await switching).ok).toBe(true)
    expect(getCurrentDbFile()).toBe(dbPath('B'))
    probe.open()
    await dur
    expect(queryFile(dbPath('B'), 'SELECT duration_secs AS d FROM media WHERE id = ?', id)).toEqual([{ d: null }])
  })

  it('a thumbnail job started while quiescing never writes into B', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const file = 'C:\\shared\\thumb.mp4'
    const id = row(file)
    switchProfileDb(dbPath('B'))
    row(file)
    switchProfileDb(dbPath('A'))
    rmSync(join(paths.thumbsDir(), `${id}.jpg`), { force: true })
    const hold = holdSwitch('A')
    const switching = switchToProfile('B', getWin)
    await until(() => isSwitching())
    await new Promise((r) => setTimeout(r, 20))
    const th = gate()
    ff.thumb = async (out) => {
      await th.promise
      writeFileSync(out, 'jpg')
      return { ok: true, durationSecs: 7 }
    }
    const job = ipc('thumb:ensure', id, file, { __profile: 'A' })
    hold.release()
    expect((await switching).ok).toBe(true)
    th.open()
    await job
    expect(queryFile(dbPath('B'), 'SELECT duration_secs AS d, thumb_path AS t FROM media WHERE id = ?', id)).toEqual([{ d: null, t: null }])
  })

  it('trimOverwrite is tracked: the switch waits, and A gets the real result', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const dir = tree({ 'long.mp4': Buffer.alloc(9000, 1) })
    const file = join(dir, 'long.mp4')
    const id = row(file, { size: 9000 })
    const ffDone = gate()
    ff.trim = async (out) => {
      await ffDone.promise
      writeFileSync(out, Buffer.alloc(4096, 2))
    }
    const trim = ipc<{ success: boolean }>('media:trimOverwrite', { input: file, start: 0, end: 3 }, { __profile: 'A' })
    await until(() => listOperations().length > 0 || false, 2000).catch(() => undefined)
    const switching = switchToProfile('B', getWin)
    await new Promise((r) => setTimeout(r, 50))
    expect(getCurrentDbFile()).toBe(dbPath('A')) // must not switch mid-trim
    ffDone.open()
    expect((await trim).success).toBe(true)
    expect((await switching).ok).toBe(true)
    expect(queryFile(dbPath('A'), 'SELECT size, duration_secs AS d FROM media WHERE id = ?', id)).toEqual([{ size: 4096, d: 3 }])
    expect(statSync(file).size).toBe(4096)
  })
})

describe('C (P1) — config persistence failures are never reported as success', () => {
  it('a failing config write fails the switch; memory, disk and DB all stay on A (also after reload)', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const tmp = paths.configFile() + '.tmp'
    mkdirSync(tmp) // writeFileSync(<config>.tmp) now fails with EISDIR — a real fs failure
    try {
      const r = await switchToProfile('B', getWin)
      expect(r.ok).toBe(false)
      expect(getActiveProfileId()).toBe('A')
      expect(getCurrentDbFile()).toBe(dbPath('A'))
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    vi.resetModules() // "restart": a fresh config module re-reads the file from disk
    const fresh = await import('./config')
    expect(fresh.getActiveProfileId()).toBe('A')
  })
})

describe('D (P1) — dedupe integrity', () => {
  it('merge into a vanished target changes nothing', () => {
    setupProfiles(['A'])
    const dup = row('C:\\d\\dup.mp4')
    getDb().prepare("INSERT INTO comments (id, media_id, text, at) VALUES ('c', ?, 't', 'now')").run(dup)
    const merged = mergeDuplicateInto(dup, mediaId('C:\\d\\gone.mp4'))
    expect(merged).toBe('missing')
    expect(getMedia(dup)).not.toBeNull()
    expect(getDb().prepare('SELECT media_id FROM comments').all()).toEqual([{ media_id: dup }])
  })

  it('a file modified during comparison is never reported identical', async () => {
    const big = Buffer.alloc(3 * 1048576, 7)
    const t = tree({ 'a.bin': big, 'b.bin': big })
    let calls = 0, blocked = false
    const same = await sameContent(join(t, 'a.bin'), join(t, 'b.bin'), () => {
      if (++calls === 2) {
        try {
          const fd = openSync(join(t, 'b.bin'), 'r+')
          try { writeSync(fd, Buffer.from([9]), 0, 1, 0) } // change a byte that was already compared
          finally { closeSync(fd) }
        } catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EBUSY') throw error
          blocked = true
        }
      }
      return false
    })
    expect(calls).toBeGreaterThanOrEqual(2)
    if (process.platform === 'win32') {
      expect(blocked).toBe(true)
      expect(same).toBe(true) // The two files remained equal because opening the writer failed.
    } else {
      expect(same).toBe(false)
    }
  })

  it.runIf(process.platform === 'win32')('cannot prove equality while either file has an open writer', async () => {
    const t = tree({ 'a.bin': 'IDENTICAL', 'b.bin': 'IDENTICAL' })
    const a = join(t, 'a.bin'), b = join(t, 'b.bin')
    for (const path of [a, b]) {
      const writer = openSync(path, 'r+')
      try { expect(await sameContent(a, b)).toBe(false) }
      finally { closeSync(writer) }
    }
    expect(await sameContent(a, b)).toBe(true)
  })

  it('an ignored file does not suppress an identical allowed file in the same batch', async () => {
    const t = tree({ 'a/ignored.mp4': 'SAME-BYTES', 'b/allowed.mp4': 'SAME-BYTES' })
    setupProfiles(['A'], { A: { folders: [t], ignoredPaths: [join(t, 'a', 'ignored.mp4')] } })
    await importFolders([t], 'A')
    expect(getMedia(mediaId(join(t, 'b', 'allowed.mp4')))).not.toBeNull()
    expect(getMedia(mediaId(join(t, 'a', 'ignored.mp4')))).toBeNull()
  })

  it('identical files with conflicting user metadata are NOT merged automatically', async () => {
    const t = tree({ 'a/x.mp4': 'IDENTICAL', 'b/y.mp4': 'IDENTICAL' })
    setupProfiles(['A'], { A: { folders: [t] } })
    const x = row(join(t, 'a', 'x.mp4'), { size: 9, root: t, added: '2020-01-01' })
    const y = row(join(t, 'b', 'y.mp4'), { size: 9, root: t, added: '2021-01-01' })
    updateMedia(x, { title: 'Mein Titel X', description: 'Notiz X', category: 'Kat', tags: [] })
    updateMedia(y, { title: 'Ganz anderer Titel', description: 'Notiz Y', category: 'Kat', tags: [] })
    expect((await dedupeLibrary()).removed).toBe(0)
    expect(getMedia(x)?.title).toBe('Mein Titel X')
    expect(getMedia(y)?.description).toBe('Notiz Y')
  })
})

describe('E (P1) — pruning keeps user-authored metadata recoverable', () => {
  it('a file that disappears and returns gets its title/description/category/like back', async () => {
    const t = tree({ 'A/keep.mp4': '1', 'A/clip.mp4': '2' })
    setupProfiles(['A'], { A: { folders: [t] } })
    await importFolders([t], 'A')
    const path = join(t, 'A', 'clip.mp4')
    const id = mediaId(path)
    updateMedia(id, { title: 'Mein Titel', description: 'Beschreibung', category: 'Eigene', tags: ['x'] })
    getDb().prepare('UPDATE media SET liked = 1 WHERE id = ?').run(id)
    // Return the same physical original, not a newly created lookalike.
    renameSync(path, path + '.parked')
    expect((await rescanProfile(getActiveProfile(), [t], true)).removed).toBe(1)
    expect(getMedia(id)).toBeNull()
    renameSync(path + '.parked', path)
    await rescanProfile(getActiveProfile(), [t], true)
    expect(getMedia(id)).toMatchObject({ title: 'Mein Titel', description: 'Beschreibung', category: 'Eigene', liked: true, tags: ['x'] })
  })
})

describe('G — playlist partial results and watcher events', () => {
  it('a move whose source cannot be deleted is reported as partial, not as moved/copied', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const pl = createPlaylist('P')
    addToPlaylist(pl.id, row(join(src, 'a.mp4'), { size: 3 }))
    const realRemove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation((async (file: io.FileIdentity, published?: io.FileIdentity) => {
      const p = file.path
      if (p === join(src, 'a.mp4')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      return realRemove(file, published)
    }) as never)
    const r = await exportPlaylist(pl.id, dest, 'move')
    expect(r).toMatchObject({ moved: 0, copied: 0, partial: 1, failed: 0 })
  })

  it('a watcher event arriving during a REJECTED switch is processed once the original profile resumes', async () => {
    const t = tree({})
    const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [t] } })
    startWatcher([t], win, 'A')
    const g = gate()
    const stuck = runProfileOperation('fileop', 'A', () => g.promise) // non-cancellable
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const switching = switchToProfile('B', getWin)
    await vi.advanceTimersByTimeAsync(10)
    writeFileSync(join(t, 'new.mp4'), 'NEW')
    chokidarFake.emitter!.emit('add', join(t, 'new.mp4')) // arrives while quiescing
    await vi.advanceTimersByTimeAsync(31_000) // switch refused (file op too slow)
    vi.useRealTimers()
    expect((await switching).ok).toBe(false)
    g.open()
    await stuck
    await until(() => mediaPathsIn(dbPath('A')).length === 1, 4000)
    expect(mediaPathsIn(dbPath('A'))).toEqual([join(t, 'new.mp4')])
    expect(mediaPathsIn(dbPath('B'))).toEqual([])
  })
})

describe('H — deterministic alphabetical tag order', () => {
  it('the same media lists its tags alphabetically on a 1-item and a 500-item page', () => {
    setupProfiles(['A'])
    for (let i = 0; i < 500; i++) row(`C:\\t\\${String(i).padStart(3, '0')}.mp4`, { filedate: `2020-01-01T00:00:00.${String(i).padStart(3, '0')}Z` })
    const id = mediaId('C:\\t\\007.mp4')
    updateMedia(id, { title: 't', category: 'Kat', tags: ['zebra', 'Apfel', 'mitte'] })
    expect(getMedia(id)?.tags).toEqual(['Apfel', 'mitte', 'zebra'])
    const page = listEffectiveMedia({ limit: 500, offset: 0 }, {})
    expect(page.find((m) => m.id === id)?.tags).toEqual(['Apfel', 'mitte', 'zebra'])
  })
})

// keep imports used even if a block is skipped while iterating
void [getProfileSettings, saveProfileSettings, statSync]
