/**
 * Checkpoint B (F03/F13): fail-closed scan reconciliation against a real DB.
 * Zero metadata removal from regions that were not completely and reliably
 * inspected; original media files are never touched.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, promises as fsp, rmSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { setLiked, updateMedia, upsertMedia } from '../db/queries'
import { getActiveProfile } from './config'
import { importFolders } from './import'
import { pruneMissing, rescanProfile } from './maintenance'
import { listOperations, waitForOperations } from './profileSession'
import { gate, makeTree, mediaPathsIn, setupProfiles, until } from '../test/fixtures'

const trees: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  expect((await waitForOperations(3000)).settled).toBe(true)
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

/** Profile A watching `root`, with the tree already imported once. */
async function importedLibrary(spec: Record<string, string>): Promise<{ root: string; db: string }> {
  const root = makeTree(spec)
  trees.push(root)
  const { dbPath } = setupProfiles(['A'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  return { root, db: dbPath('A') }
}

function rescan(root: string): ReturnType<typeof rescanProfile> {
  return rescanProfile(getActiveProfile(), [root], true)
}

function failReaddir(match: (p: string) => boolean, code: string): void {
  const original = fsp.readdir.bind(fsp)
  vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
    if (match(String(p))) throw Object.assign(new Error(code), { code })
    return original(p, o)
  }) as never)
}

describe('prune: proven-complete areas only', () => {
  it('a successful full scan removes exactly the genuinely deleted files', async () => {
    const { root, db } = await importedLibrary({ 'A/keep.mp4': '1', 'A/gone.mp4': '2', 'top.mp4': '3' })
    unlinkSync(join(root, 'A', 'gone.mp4'))
    const res = await rescan(root)
    expect(res.removed).toBe(1)
    expect(res.incompleteRoots).toBe(0)
    expect(mediaPathsIn(db)).toEqual([join(root, 'A', 'keep.mp4'), join(root, 'top.mp4')].sort())
  })

  it('a deleted subfolder is reconciled too (its parent was listed and lacks it)', async () => {
    const { root, db } = await importedLibrary({ 'A/x.mp4': '1', 'B/y.mp4': '2' })
    rmSync(join(root, 'B'), { recursive: true })
    expect((await rescan(root)).removed).toBe(1)
    expect(mediaPathsIn(db)).toEqual([join(root, 'A', 'x.mp4')])
  })

  it('EACCES in one nested folder: its entries survive even though they are not "seen"; the rest reconciles', async () => {
    const { root, db } = await importedLibrary({
      'A/a.mp4': '1',
      'B/b1.mp4': '2',
      'B/b2.mp4': '3',
      'C/c.mp4': '4',
      'C/c-gone.mp4': '5'
    })
    unlinkSync(join(root, 'C', 'c-gone.mp4'))
    failReaddir((p) => p === join(root, 'B'), 'EACCES')
    const res = await rescan(root)
    expect(res.removed).toBe(1) // only the genuinely deleted file in readable C
    expect(res.incompleteRoots).toBe(1)
    expect(mediaPathsIn(db)).toEqual(
      [join(root, 'A', 'a.mp4'), join(root, 'B', 'b1.mp4'), join(root, 'B', 'b2.mp4'), join(root, 'C', 'c.mp4')].sort()
    )
  })

  it('an offline root (drive missing) keeps every entry and is reported', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'b.mp4': '2' })
    failReaddir((p) => p.startsWith(root), 'ENOENT')
    const res = await rescan(root)
    expect(res.removed).toBe(0)
    expect(res.incompleteRoots).toBe(1)
    expect(mediaPathsIn(db)).toHaveLength(2)
  })

  it('a now-empty root with verified unchanged physical identity retires its deleted files', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'b.mp4': '2' })
    rmSync(join(root, 'A'), { recursive: true })
    unlinkSync(join(root, 'b.mp4'))
    const res = await rescan(root)
    expect(res.removed).toBe(2)
    expect(mediaPathsIn(db)).toHaveLength(0)
  })

  it('a root disconnected mid-scan: unreadable subtrees are kept', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'B/b.mp4': '2', 'top.mp4': '3' })
    let calls = 0
    const original = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (String(p).startsWith(root) && calls++ > 0) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return original(p, o)
    }) as never)
    expect((await rescan(root)).removed).toBe(0)
    expect(mediaPathsIn(db)).toHaveLength(3)
  })

  it('a drive disconnecting AFTER the scan but before prune: the presence proof fails, nothing is removed', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'A/gone.mp4': '2' })
    unlinkSync(join(root, 'A', 'gone.mp4'))
    const seenByRoot = new Map([[root, new Set([join(root, 'A', 'a.mp4')])]])
    failReaddir(() => true, 'EIO') // everything unreadable from now on
    const res = await pruneMissing({
      scannedRoots: [root],
      roots: [{ root, complete: true, mediaFound: 1, failedDirs: [], failedFiles: [] }],
      seenByRoot
    })
    expect(res.removed).toBe(0)
    expect(mediaPathsIn(db)).toHaveLength(2)
  })

  it('a file whose stat failed during the scan is not pruned', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'A/locked.mp4': '2' })
    const original = fsp.stat.bind(fsp)
    vi.spyOn(fsp, 'stat').mockImplementation((async (p: string, o: never) => {
      if (String(p).endsWith('locked.mp4')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      return original(p, o)
    }) as never)
    expect((await rescan(root)).removed).toBe(0)
    expect(mediaPathsIn(db)).toHaveLength(2)
  })

  it('loose entries outside every watched root: removed only with proof', async () => {
    const { root, db } = await importedLibrary({ 'a.mp4': '1' })
    const loose = makeTree({ 'dropped/kept.mp4': 'k' })
    trees.push(loose)
    const row = (path: string): Parameters<typeof upsertMedia>[0] => ({
      id: mediaId(path), path, type: 'video', title: 't', category: 'Allgemein', sourceCategory: 'Allgemein',
      root: '', added: '2020-01-01', filedate: '2020-01-01', size: 1
    })
    upsertMedia(row(join(loose, 'dropped', 'kept.mp4')))
    upsertMedia(row(join(loose, 'dropped', 'deleted.mp4'))) // folder listable, file absent → proven
    upsertMedia(row(join(loose, 'locked', 'x.mp4'))) // folder unreadable → unknown
    failReaddir((p) => p === join(loose, 'locked') || p === loose, 'EACCES')
    const res = await rescan(root)
    expect(res.removed).toBe(1)
    expect(mediaPathsIn(db)).toContain(join(loose, 'dropped', 'kept.mp4'))
    expect(mediaPathsIn(db)).toContain(join(loose, 'locked', 'x.mp4'))
    expect(mediaPathsIn(db)).not.toContain(join(loose, 'dropped', 'deleted.mp4'))
  })
})

describe('prune: cancellation and failures never authorize removal', () => {
  it('a cancelled full scan prunes nothing even though files are really missing', async () => {
    const { root, db } = await importedLibrary({ 'A/a.mp4': '1', 'A/gone.mp4': '2', 'Z/z.mp4': '3' })
    unlinkSync(join(root, 'A', 'gone.mp4'))
    const g = gate()
    let reached = false
    const original = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (String(p).endsWith('Z')) {
        reached = true
        await g.promise
      }
      return original(p, o)
    }) as never)
    const running = rescan(root)
    await until(() => reached)
    for (const op of listOperations()) expect(op.kind).toBe('rescan')
    // Cancel the way a profile switch does: through the operation's token.
    const { performSwitch } = await import('./profileSession')
    const switching = performSwitch('nonexistent-target', {
      stopWatcher: () => undefined,
      openDb: () => {
        throw new Error('test: never actually switch')
      },
      persistActive: () => undefined,
      startWatcher: () => undefined
    })
    await new Promise((r) => setTimeout(r, 20))
    g.open()
    const res = await running
    await switching
    expect(res.removed).toBe(0)
    expect(mediaPathsIn(db)).toContain(join(root, 'A', 'gone.mp4'))
  })

  it('a SQLite failure inside a batch rolls the batch back, fails the rescan and prunes nothing', async () => {
    const { root, db } = await importedLibrary({ 'A/old.mp4': '1' })
    unlinkSync(join(root, 'A', 'old.mp4')) // genuinely missing → would be pruned by a good scan
    makeExtra(root, { 'A/new1.mp4': 'n1', 'A/poison.mp4': 'p', 'A/new2.mp4': 'n2' })
    getDb().exec(`CREATE TEMP TRIGGER poison BEFORE INSERT ON media WHEN NEW.path LIKE '%poison%'
                  BEGIN SELECT RAISE(ABORT, 'simulated SQLITE failure'); END`)
    try {
      await expect(rescan(root)).rejects.toThrow('simulated SQLITE failure')
    } finally {
      getDb().exec('DROP TRIGGER IF EXISTS poison')
    }
    // Rolled back as a unit (new1/new2 were in the same batch), and the stale row was NOT pruned.
    expect(mediaPathsIn(db)).toEqual([join(root, 'A', 'old.mp4')])
    expect(existsSync(join(root, 'A', 'new1.mp4'))).toBe(true) // media files untouched
  })

  it('a silent completed rescan also retires files proven missing from a reachable root', async () => {
    const { root, db } = await importedLibrary({ 'gone.mp4': '1', 'keep.mp4': '2' })
    unlinkSync(join(root, 'gone.mp4'))
    const res = await rescanProfile(getActiveProfile(), [root], false)
    expect(res.removed).toBe(1)
    expect(mediaPathsIn(db)).toHaveLength(1)
  })

  it('surviving entries keep their user metadata across a partial rescan', async () => {
    const { root } = await importedLibrary({ 'B/fav.mp4': '1', 'C/c.mp4': '2' })
    const id = mediaId(join(root, 'B', 'fav.mp4'))
    updateMedia(id, { title: 'Mein Titel', description: 'Notiz', category: 'Highlights', tags: ['x'] })
    setLiked(id, true)
    failReaddir((p) => p === join(root, 'B'), 'EACCES')
    await rescan(root)
    const row = getDb().prepare('SELECT title, description, category, liked FROM media WHERE id = ?').get(id)
    expect(row).toEqual({ title: 'Mein Titel', description: 'Notiz', category: 'Highlights', liked: 1 })
  })
})

function makeExtra(root: string, spec: Record<string, string>): void {
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), content)
  }
}
