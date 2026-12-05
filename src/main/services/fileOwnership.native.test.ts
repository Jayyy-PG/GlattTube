import { afterEach, expect, it, vi } from 'vitest'
import { copyFileSync, promises as fs, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { closeDb, getDb, switchProfileDb } from '../db/connection'
import { getMedia, retireMediaByPath, setLiked, updateMedia, upsertMedia } from '../db/queries'
import { makeTree, setupProfiles } from '../test/fixtures'
import { getActiveProfile } from './config'
import { importFolders, importPaths } from './import'
import { rescanProfile } from './maintenance'

const trees: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const root of trees.splice(0)) rmSync(root, { recursive: true, force: true }) })
const scan = (roots: string[]) => rescanProfile(getActiveProfile(), roots, true)

it.each(['replacement-first', 'original-first'] as const)('keeps metadata on the physical original when its path is reused before scanning: %s', async order => {
  const root = makeTree({ 'a.mp4': 'ORIGINAL synthetic bytes' }); trees.push(root)
  const { dbPath } = setupProfiles(['A', 'B'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  const a = join(root, 'a.mp4'), b = join(root, 'b.mp4')
  const id = (getDb().prepare('SELECT id FROM media WHERE path = ?').get(a) as { id: string }).id
  updateMedia(id, { title: 'Authored title', category: 'Manual category', tags: ['Original tag'], description: 'Keep me' })
  setLiked(id, true)
  getDb().prepare("INSERT INTO history VALUES (?, '2026-01-01')").run(id)
  getDb().prepare("INSERT INTO playlist_items VALUES ('original-list', ?, 0)").run(id)
  getDb().prepare("UPDATE media SET thumb_path = 'original-only.jpg' WHERE id = ?").run(id)
  const identity = statSync(a, { bigint: true }).ino
  renameSync(a, b)
  writeFileSync(a, 'INDEPENDENT replacement bytes')
  expect(statSync(b, { bigint: true }).ino).toBe(identity)
  expect(statSync(a, { bigint: true }).ino).not.toBe(identity)
  const readdir = fs.readdir.bind(fs)
  vi.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
    const entries = await readdir(...args)
    return String(args[0]) === root ? [...entries].sort((x, y) => {
      const name = (entry: unknown) => typeof entry === 'string' ? entry : (entry as { name: string }).name
      return name(x).localeCompare(name(y)) * (order === 'replacement-first' ? 1 : -1)
    }) : entries
  }) as typeof fs.readdir)
  for (let pass = 0; pass < 3; pass++) {
    if (pass === 2) { closeDb(); switchProfileDb(dbPath('A')) }
    await scan([root])
    expect(getMedia(id)).toMatchObject({ path: b, title: 'Authored title', liked: true,
      category: 'Manual category', tags: ['Original tag'], description: 'Keep me', thumbPath: null })
    const replacement = getDb().prepare('SELECT id,liked,category,thumb_path FROM media WHERE path = ?').get(a) as { id: string }
    expect(replacement.id).not.toBe(id)
    expect(getMedia(replacement.id)).toMatchObject({ liked: false, tags: [], thumbPath: null })
    expect(getMedia(replacement.id)?.category).not.toBe('Manual category')
    expect(getDb().prepare('SELECT media_id FROM history').all()).toEqual([{ media_id: id }])
    expect(getDb().prepare('SELECT media_id FROM playlist_items').all()).toEqual([{ media_id: id }])
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({ n: 2 })
    expect(getDb().pragma('integrity_check', { simple: true })).toBe('ok')
  }
  expect(readFileSync(b, 'utf8')).toBe('ORIGINAL synthetic bytes')
  expect(readFileSync(a, 'utf8')).toBe('INDEPENDENT replacement bytes')
})

async function original(files: Record<string, string> = { 'a.mp4': 'original bytes' }) {
  const root = makeTree(files); trees.push(root)
  const profiles = setupProfiles(['A', 'B'], { A: { folders: [root] } })
  await importFolders([root], 'A')
  const rows = getDb().prepare('SELECT id,path FROM media ORDER BY path').all() as { id: string; path: string }[]
  for (const row of rows) {
    setLiked(row.id, true)
    updateMedia(row.id, { title: 'Manual ' + row.id, category: 'Original category', tags: ['tag-' + row.id] })
  }
  return { root, rows, ...profiles }
}

it.each([false, true])('retains identity across separate import batches, initially retired=%s', async retired => {
  const { root, rows: [old] } = await original()
  const b = join(root, 'b.mp4')
  renameSync(old.path, b)
  if (retired) retireMediaByPath(old.path)
  writeFileSync(old.path, 'unrelated replacement')
  await importPaths([old.path], 'A')
  const replacement = getDb().prepare('SELECT id FROM media WHERE path = ?').get(old.path) as { id: string }
  expect(replacement.id).not.toBe(old.id)
  expect(getMedia(replacement.id)).toMatchObject({ liked: false, tags: [] })
  expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(old.id)).toEqual({ liked: 1 })
  await importPaths([b], 'A')
  await scan([root])
  expect(getMedia(old.id)).toMatchObject({ path: b, liked: true, category: 'Original category', tags: ['tag-' + old.id] })
  expect(getMedia(replacement.id)?.path).toBe(old.path)
})

it('reconciles multiple replacements under overlapping roots and preserves independent identical bytes', async () => {
  const { root, rows, dbPath } = await original({ 'Clips/a.mp4': 'same bytes', 'Clips/c.mp4': 'same bytes' })
  const nested = join(root, 'Clips')
  for (const row of rows) {
    renameSync(row.path, row.path.replace('.mp4', '-moved.mp4'))
    writeFileSync(row.path, 'same bytes')
  }
  await scan([nested, root]); closeDb(); switchProfileDb(dbPath('A')); await scan([root, nested])
  expect(getDb().prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS ids FROM media').get()).toEqual({ n: 4, ids: 4 })
  for (const row of rows) expect(getMedia(row.id)).toMatchObject({ path: row.path.replace('.mp4', '-moved.mp4'), liked: true, tags: ['tag-' + row.id] })
  const replacements = getDb().prepare('SELECT id FROM media WHERE path IN (?, ?)').all(...rows.map(row => row.path)) as { id: string }[]
  for (const row of replacements) expect(getMedia(row.id)).toMatchObject({ liked: false, tags: [] })
})

it('does not transfer ownership for copy/delete with a different device identity', async () => {
  const { root, rows: [old] } = await original()
  const b = join(root, 'b.mp4')
  copyFileSync(old.path, b); unlinkSync(old.path); writeFileSync(old.path, 'replacement')
  // The bytes/filesystem are real and disposable. Only the target device ID is
  // fault-injected; no second personal volume is accessed for this test.
  const stat = fs.stat.bind(fs)
  vi.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
    const result = await stat(...args)
    if (String(args[0]) === b && typeof result.dev === 'bigint') Object.defineProperty(result, 'dev', { value: result.dev + 100n })
    return result
  }) as typeof fs.stat)
  await scan([root]); await scan([root])
  expect(getMedia(old.id)).toBeNull()
  expect(getDb().prepare('SELECT liked FROM media_retired WHERE id = ?').get(old.id)).toEqual({ liked: 1 })
  for (const row of getDb().prepare('SELECT id FROM media').all() as { id: string }[]) expect(getMedia(row.id)).toMatchObject({ liked: false, tags: [] })
  expect(readFileSync(b, 'utf8')).toBe('original bytes')
})

it('keeps conflicting historical observations separate instead of donating either history', async () => {
  const { root, rows } = await original({ 'a.mp4': 'original', 'c.mp4': 'different' })
  const observation = getDb().prepare('SELECT identity FROM scan_file_state WHERE media_id = ?').get(rows[0].id) as { identity: string }
  getDb().prepare('UPDATE scan_file_state SET identity = ? WHERE media_id = ?').run(observation.identity, rows[1].id)
  renameSync(rows[0].path, join(root, 'b.mp4')); unlinkSync(rows[1].path)
  retireMediaByPath(rows[0].path); retireMediaByPath(rows[1].path)
  writeFileSync(rows[0].path, 'replacement')
  await scan([root]); await scan([root])
  for (const row of getDb().prepare('SELECT id FROM media').all() as { id: string }[]) expect(getMedia(row.id)).toMatchObject({ liked: false, tags: [] })
  expect(getDb().prepare('SELECT COUNT(*) AS n FROM media_retired WHERE liked = 1').get()).toEqual({ n: 2 })
})

it.each(['offline', 'unknown-root', 'unknown-file'] as const)('defers unsafe replacement when evidence is %s', async fault => {
  const { root, rows: [old] } = await original()
  renameSync(old.path, join(root, 'b.mp4')); writeFileSync(old.path, 'replacement')
  if (fault === 'unknown-root') getDb().prepare('DELETE FROM scan_root_state').run()
  const stat = fs.stat.bind(fs), readdir = fs.readdir.bind(fs)
  if (fault === 'unknown-file') vi.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
    const result = await stat(...args)
    if (String(args[0]) === old.path && typeof result.ino === 'bigint') Object.defineProperty(result, 'ino', { value: 0n })
    return result
  }) as typeof fs.stat)
  if (fault === 'offline') vi.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
    if (String(args[0]) === root) throw Object.assign(new Error('offline fixture'), { code: 'EIO' })
    return readdir(...args)
  }) as typeof fs.readdir)
  await scan([root])
  expect(getMedia(old.id)).toMatchObject({ path: old.path, liked: true, tags: ['tag-' + old.id] })
  expect(getDb().prepare('SELECT identity FROM scan_file_state WHERE media_id = ?').get(old.id)).toBeDefined()
  expect(readFileSync(old.path, 'utf8')).toBe('replacement')
})

it('rejects a stale target observation and converges on a subsequent complete scan', async () => {
  const { root, rows: [old] } = await original()
  const b = join(root, 'b.mp4'), c = join(root, 'c.mp4')
  renameSync(old.path, b); writeFileSync(old.path, 'replacement')
  const stat = fs.stat.bind(fs); let seen = 0
  const fault = vi.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
    if (String(args[0]) === b && ++seen === 2) { renameSync(b, c); writeFileSync(b, 'racing replacement') }
    return stat(...args)
  }) as typeof fs.stat)
  await scan([root]); fault.mockRestore()
  await scan([root]); await scan([root])
  expect(getMedia(old.id)).toMatchObject({ path: c, liked: true, tags: ['tag-' + old.id] })
  for (const path of [old.path, b]) {
    const row = getDb().prepare('SELECT id FROM media WHERE path = ?').get(path) as { id: string }
    expect(getMedia(row.id)).toMatchObject({ liked: false, tags: [] })
  }
  expect(readFileSync(c, 'utf8')).toBe('original bytes')
})

it.each(['displacement', 'restoration'] as const)('rolls back %s without losing either owner on a database failure', async phase => {
  const { root, rows: [old] } = await original()
  const b = join(root, 'b.mp4')
  renameSync(old.path, b); writeFileSync(old.path, 'replacement')
  if (phase === 'restoration') await importPaths([old.path], 'A')
  const before = {
    live: getDb().prepare('SELECT * FROM media ORDER BY id').all(),
    retired: getDb().prepare('SELECT * FROM media_retired ORDER BY id').all(),
    observations: getDb().prepare('SELECT * FROM scan_file_state ORDER BY media_id').all()
  }
  const trigger = phase === 'displacement' ? `BEFORE DELETE ON media WHEN OLD.id = '${old.id}'` : `BEFORE INSERT ON media WHEN NEW.id = '${old.id}'`
  getDb().exec(`CREATE TRIGGER reject_change ${trigger} BEGIN SELECT RAISE(ABORT, 'injected ownership failure'); END`)
  await expect(importPaths([phase === 'displacement' ? old.path : b], 'A')).rejects.toThrow(/injected ownership failure/)
  expect(getDb().prepare('SELECT * FROM media ORDER BY id').all()).toEqual(before.live)
  expect(getDb().prepare('SELECT * FROM media_retired ORDER BY id').all()).toEqual(before.retired)
  expect(getDb().prepare('SELECT * FROM scan_file_state ORDER BY media_id').all()).toEqual(before.observations)
  expect(getDb().prepare('SELECT COUNT(*) AS n FROM media_tags').get()).toEqual({ n: 1 })
  getDb().exec('DROP TRIGGER reject_change')
  await scan([root])
  expect(getMedia(old.id)?.path).toBe(b)
})
it('does not retire unseen historical media in an unreadable subtree during path reuse', async () => {
  const { root, rows } = await original({ 'a.mp4': 'A', 'blocked/keep.mp4': 'keep' })
  const a = rows.find(row => row.path === join(root, 'a.mp4'))!
  const keep = rows.find(row => row.id !== a.id)!
  renameSync(a.path, join(root, 'b.mp4')); writeFileSync(a.path, 'new A')
  const readdir = fs.readdir.bind(fs)
  vi.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
    if (String(args[0]) === join(root, 'blocked')) throw Object.assign(new Error('fixture denied'), { code: 'EACCES' })
    return readdir(...args)
  }) as typeof fs.readdir)
  const result = await scan([root])
  expect(result.incompleteRoots).toBeGreaterThan(0)
  expect(getMedia(keep.id)).toMatchObject({ path: keep.path, liked: true })
  expect(getMedia(a.id)).toMatchObject({ path: join(root, 'b.mp4'), liked: true })
})

it('restores the verified original rather than an unobserved legacy tombstone at the destination', async () => {
  const { root, rows: [old] } = await original()
  const b = join(root, 'b.mp4')
  upsertMedia({ id: 'legacy-destination', path: b, root, type: 'video', title: 'Legacy title', category: 'Legacy category', sourceCategory: 'Legacy category', added: '2020', filedate: '2020', size: 1 })
  retireMediaByPath(b)
  renameSync(old.path, b); retireMediaByPath(old.path); writeFileSync(old.path, 'replacement')
  await scan([root]); await scan([root])
  expect(getMedia(old.id)).toMatchObject({ path: b, liked: true, title: 'Manual ' + old.id, tags: ['tag-' + old.id] })
  expect(getDb().prepare('SELECT title FROM media_retired WHERE id = ?').get('legacy-destination')).toEqual({ title: 'Legacy title' })
})

it('does not use an occupied preferred ID as permission to move metadata', async () => {
  const { root, rows: [old] } = await original()
  const identity = (getDb().prepare('SELECT identity FROM scan_file_state WHERE media_id = ?').get(old.id) as { identity: string }).identity
  const id = upsertMedia({ id: old.id, path: join(root, 'other.mp4'), root, type: 'video', title: 'Other', category: 'Other', sourceCategory: 'Other', added: '2026', filedate: '2026', size: 1, fileIdentity: identity })
  expect(id).not.toBe(old.id)
  expect(getMedia(id)).toMatchObject({ liked: false, tags: [] })
  expect(getMedia(old.id)).toMatchObject({ path: old.path, liked: true })
})
