import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, linkSync, mkdirSync, promises as fs, renameSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { closeDb, getDb, switchProfileDb } from '../db/connection'
import { countEffectiveMedia, getMedia, migrateMediaRefs, setLiked, updateMedia } from '../db/queries'
import { gate, makeTree, setupProfiles, until } from '../test/fixtures'
import { getActiveProfile } from './config'
import { importFolders } from './import'
import { rescanProfile } from './maintenance'

const trees: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true }) })
function tree(files: Record<string, string>): string { const root = makeTree(files); trees.push(root); return root }
const rows = () => getDb().prepare('SELECT * FROM media ORDER BY path').all() as { id: string; path: string; title: string; liked: number; category: string; thumb_path: string | null }[]
const scan = (roots: string[]) => rescanProfile(getActiveProfile(), roots, true)
async function library(files: Record<string, string>) {
  const root = tree(files)
  const profiles = setupProfiles(['A', 'B'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  return { root, ...profiles }
}

describe('Batch 2 real filesystem library reconciliation', () => {
  it('retires the last file from a verified reachable unchanged root, retaining history', async () => {
    const { root } = await library({ 'race.mp4': 'race' })
    const old = rows()[0]; setLiked(old.id, true)
    unlinkSync(old.path)
    expect((await scan([root])).removed).toBe(1)
    expect(rows()).toHaveLength(0)
    expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(old.id)).toEqual({ liked: 1 })
  })

  it('moves into a new nested directory and renames with stable identity and metadata after DB reopen', async () => {
    const { root, dbPath } = await library({ 'race.mp4': 'race' })
    const old = rows()[0]
    updateMedia(old.id, { title: old.title, category: 'Manual', tags: ['F1'], description: 'remember' }); setLiked(old.id, true)
    getDb().prepare("INSERT INTO history VALUES (?, '2026-01-01')").run(old.id)
    getDb().prepare("INSERT INTO playlist_items VALUES ('p', ?, 0)").run(old.id)
    getDb().prepare("UPDATE media SET thumb_path = 'old.jpg' WHERE id = ?").run(old.id)
    mkdirSync(join(root, 'Clips', 'F1'), { recursive: true })
    const destination = join(root, 'Clips', 'F1', 'renamed.mp4')
    renameSync(old.path, destination)
    closeDb(); switchProfileDb(dbPath('A'))
    await scan([root])
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ id: old.id, path: destination, title: 'renamed', liked: 1, category: 'Manual', thumb_path: null })
    expect(getMedia(old.id)?.tags).toEqual(['F1'])
    expect(getDb().prepare('SELECT media_id FROM history').get()).toEqual({ media_id: old.id })
    expect(getDb().prepare('SELECT media_id FROM playlist_items').get()).toEqual({ media_id: old.id })
  })

  it('moves several files between registered roots without losing custom titles or source history', async () => {
    const { root } = await library({ 'a.mp4': 'a', 'b.mp4': 'bb', 'c.mp4': 'ccc' })
    const destination = tree({})
    const originals = rows()
    updateMedia(originals[0].id, { title: 'Custom title', category: originals[0].category, tags: [] })
    for (const row of originals) renameSync(row.path, join(destination, row.path.split(/[\\/]/).at(-1)!))
    await scan([destination, root])
    expect(rows()).toHaveLength(3)
    expect(new Set(rows().map(r => r.id))).toEqual(new Set(originals.map(r => r.id)))
    expect(getMedia(originals[0].id)?.title).toBe('Custom title')
  })

  it('keeps separate byte-identical files, then conservatively retires copy-delete history', async () => {
    const { root } = await library({ 'original.mp4': 'identical bytes' })
    const old = rows()[0]; setLiked(old.id, true)
    const copy = join(root, 'copy.mp4'); copyFileSync(old.path, copy)
    await scan([root])
    expect(rows()).toHaveLength(2)
    unlinkSync(old.path)
    await scan([root])
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ path: copy, liked: 0 })
    expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(old.id)).toEqual({ liked: 1 })
  })

  it('queries nested physical folders through overlapping roots and only walks the tree once', async () => {
    const { root } = await library({ 'Clips/F1/deep/race.mp4': 'r', 'elsewhere.mp4': 'e' })
    const nested = join(root, 'Clips')
    const reads = vi.spyOn(fs, 'readdir')
    await importFolders([root, nested], 'A')
    expect(countEffectiveMedia({ folder: root, directory: nested }, {})).toBe(1)
    expect(countEffectiveMedia({ folder: nested }, {})).toBe(1)
    expect(rows()).toHaveLength(2)
    expect(reads.mock.calls.filter(([path]) => String(path) === nested)).toHaveLength(1)
  })

  it('keeps offline roots and their metadata intact', async () => {
    const { root } = await library({ 'race.mp4': 'r' })
    const original = fs.readdir.bind(fs)
    vi.spyOn(fs, 'readdir').mockImplementation((async (path: string, opts: never) => {
      if (String(path).startsWith(root)) throw Object.assign(new Error('offline'), { code: 'EIO' })
      return original(path, opts)
    }) as never)
    expect((await scan([root])).removed).toBe(0)
    expect(rows()).toHaveLength(1)
  })

  it('keeps a moved identity when the original path is reused, including retired moves', async () => {
    const { root } = await library({ 'a.mp4': 'original' })
    const original = rows()[0]; setLiked(original.id, true)
    renameSync(original.path, join(root, 'b.mp4')); await scan([root])
    writeFileSync(original.path, 'new file at reused path')
    await scan([root])
    expect(rows()).toHaveLength(2)
    expect(getMedia(original.id)).toMatchObject({ path: join(root, 'b.mp4'), liked: true })
    expect(rows().find(row => row.path === original.path)?.liked).toBe(0)
    unlinkSync(join(root, 'b.mp4')); await scan([root])
    unlinkSync(original.path); await scan([root])
    writeFileSync(original.path, 'returning path'); await scan([root])
    expect(rows()[0].id).not.toBe(original.id)
    expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(original.id)).toEqual({ liked: 1 })
  })

  it('never treats a substituted root directory as proof of deletion', async () => {
    const { root } = await library({ 'original.mp4': 'original' })
    const displaced = root + '-displaced'; trees.push(displaced)
    renameSync(root, displaced); mkdirSync(root); writeFileSync(join(root, 'other.mp4'), 'other')
    const result = await scan([root])
    expect(result.removed).toBe(0)
    expect(result.incompleteRoots).toBe(1)
    expect(rows()).toHaveLength(2)
  })

  it('does not infer a move while hardlinked paths coexist', async () => {
    const { root } = await library({ 'original.mp4': 'original' })
    const original = rows()[0]; setLiked(original.id, true)
    linkSync(original.path, join(root, 'linked.mp4'))
    await scan([root])
    expect(rows()).toHaveLength(2)
    expect(rows().find(row => row.path.endsWith('linked.mp4'))?.liked).toBe(0)
  })

  it('serializes overlapping imports instead of concurrently walking the same HDD', async () => {
    const { root } = await library({ 'a.mp4': 'a' })
    let active = 0, peak = 0
    const original = fs.readdir.bind(fs)
    vi.spyOn(fs, 'readdir').mockImplementation((async (path: string, opts: never) => {
      active++; peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 20))
      try { return await original(path, opts) } finally { active-- }
    }) as never)
    await Promise.all([importFolders([root], 'A'), importFolders([root], 'A')])
    expect(peak).toBe(1)
  })

  it('keeps identity observations and history isolated across profile switches', async () => {
    const { root, dbPath } = await library({ 'a.mp4': 'a' })
    const old = rows()[0]; setLiked(old.id, true)
    renameSync(old.path, join(root, 'b.mp4'))
    switchProfileDb(dbPath('B')); await importFolders([root], 'B')
    expect(rows()).toHaveLength(1); expect(rows()[0].liked).toBe(0)
    switchProfileDb(dbPath('A')); await scan([root])
    expect(rows()).toHaveLength(1); expect(rows()[0]).toMatchObject({ id: old.id, liked: 1 })
  })

  it('reconciles a move occurring during an in-flight scan on the next complete snapshot', async () => {
    const { root } = await library({ 'A/a.mp4': 'a', 'Z/z.mp4': 'z' })
    const old = rows()[0]; setLiked(old.id, true)
    const held = gate(); let entered = false
    const stat = fs.stat.bind(fs)
    vi.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
      if (String(args[0]).endsWith('z.mp4')) { entered = true; await held.promise }
      return stat(...args)
    }) as typeof fs.stat)
    const running = scan([root]); await until(() => entered)
    mkdirSync(join(root, 'New')); renameSync(old.path, join(root, 'New', 'race.mp4'))
    held.open(); await running; vi.restoreAllMocks()
    await scan([root])
    expect(rows()).toHaveLength(2)
    expect(getMedia(old.id)).toMatchObject({ path: join(root, 'New', 'race.mp4'), liked: true })
  })

  it('an explicit later move cannot overwrite an identity retained from an external move', async () => {
    const { root } = await library({ 'a.mp4': 'a', 'c.mp4': 'ccc' })
    const original = rows()[0]; setLiked(original.id, true)
    renameSync(original.path, join(root, 'b.mp4')); await scan([root])
    renameSync(join(root, 'c.mp4'), original.path)
    migrateMediaRefs(join(root, 'c.mp4'), original.path)
    await scan([root])
    expect(rows()).toHaveLength(2)
    expect(getMedia(original.id)).toMatchObject({ path: join(root, 'b.mp4'), liked: true })
    expect(rows().find(row => row.path === original.path)?.liked).toBe(0)
  })

  it.each([500, 2000])('measures unchanged %i-file scans and avoids metadata writes', async count => {
    const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}.mp4`, 'x'.repeat(i + 1)]))
    const { root } = await library(files)
    const changes = () => (getDb().prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const reads = vi.spyOn(fs, 'readdir'); const stats = vi.spyOn(fs, 'stat'); const opens = vi.spyOn(fs, 'open')
    let previousTick = performance.now(), maxDriftMs = 0
    const pulse = setInterval(() => { const now = performance.now(); maxDriftMs = Math.max(maxDriftMs, now - previousTick - 10); previousTick = now }, 10)
    const before = changes(); const start = performance.now()
    await scan([root])
    clearInterval(pulse)
    const writes = changes() - before
    console.log(JSON.stringify({ benchmark: 'unchanged', count, ms: Math.round(performance.now() - start), readdir: reads.mock.calls.length, stat: stats.mock.calls.length, open: opens.mock.calls.length, writes, maxEventLoopDriftMs: Math.round(maxDriftMs) }))
    expect(writes).toBe(0)
    expect(rows()).toHaveLength(count)
    for (const added of [1, 100]) {
      for (let i = 0; i < added; i++) writeFileSync(join(root, `new${added}-${i}.mp4`), `new-content-${added}-${i}`)
      reads.mockClear(); stats.mockClear(); opens.mockClear()
      const start = performance.now(), before = changes()
      await scan([root])
      console.log(JSON.stringify({ benchmark: 'new-files', count, added, ms: Math.round(performance.now() - start), readdir: reads.mock.calls.length, stat: stats.mock.calls.length, open: opens.mock.calls.length, writes: changes() - before }))
      expect(rows()).toHaveLength(count + (added === 1 ? 1 : 101))
    }
  })

  it('renames a 500-file subfolder with stable IDs and records actual reconciliation operations', async () => {
    const { root } = await library(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`Old/f${i}.mp4`, String(i)])))
    const ids = rows().map(row => row.id).sort()
    renameSync(join(root, 'Old'), join(root, 'Renamed'))
    const stats = vi.spyOn(fs, 'stat'), reads = vi.spyOn(fs, 'readdir'), opens = vi.spyOn(fs, 'open')
    const start = performance.now(); await scan([root])
    console.log(JSON.stringify({ benchmark: 'rename-folder', count: 500, ms: Math.round(performance.now() - start), stat: stats.mock.calls.length, readdir: reads.mock.calls.length, open: opens.mock.calls.length }))
    expect(rows().map(row => row.id).sort()).toEqual(ids)
    expect(rows().every(row => row.path.includes('Renamed'))).toBe(true)
  })
})
