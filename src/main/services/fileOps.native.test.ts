/**
 * Checkpoint C (F10/F11): moves, renames and playlist exports never overwrite
 * unrelated files, never delete a source before the destination is
 * established, keep DB references valid, and report partial results honestly.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { addToPlaylist, createPlaylist, getPlaylistItems } from '../db/playlists'
import { getMedia, updateMedia, upsertMedia } from '../db/queries'
import { exportPlaylist } from './exportPlaylist'
import { moveFile, renameFile, transferFile } from './fileOps'
import * as io from './fileTransferIo'
import { makeTree, setupProfiles } from '../test/fixtures'

const trees: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

function tree(spec: Record<string, string>): string {
  const t = makeTree(spec)
  trees.push(t)
  return t
}
function track(path: string, root = ''): string {
  const id = mediaId(path)
  upsertMedia({
    id, path, type: 'video', title: 'clip', category: 'Kat', sourceCategory: 'Kat', root,
    added: '2020-01-01', filedate: '2020-01-01', size: readFileSync(path).length
  })
  return id
}
function comment(id: string, cid: string): void {
  getDb().prepare("INSERT INTO comments (id, media_id, text, at) VALUES (?, ?, 'txt', 'now')").run(cid, id)
}

describe('F10 — playlist export', () => {
  it('copy export: files copied, library untouched', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'A', 'b.mp4': 'B' })
    const dest = tree({})
    const pl = createPlaylist('P')
    for (const n of ['a.mp4', 'b.mp4']) addToPlaylist(pl.id, track(join(src, n)))
    const r = await exportPlaylist(pl.id, dest, 'copy')
    expect(r).toMatchObject({ copied: 2, moved: 0, failed: 0 })
    expect(getPlaylistItems(pl.id).map((m) => m.path)).toEqual([join(src, 'a.mp4'), join(src, 'b.mp4')])
    expect(readFileSync(join(dest, 'a.mp4'), 'utf8')).toBe('A')
  })

  it('move export: references, playlist membership and metadata follow the file', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const pl = createPlaylist('P')
    const oldId = track(join(src, 'a.mp4'))
    addToPlaylist(pl.id, oldId)
    updateMedia(oldId, { title: 'Mein Clip', description: 'd', category: 'Kat', tags: ['t1'] })
    comment(oldId, 'c1')

    const r = await exportPlaylist(pl.id, dest, 'move')
    expect(r).toMatchObject({ moved: 1, copied: 0, failed: 0 })
    const items = getPlaylistItems(pl.id)
    expect(items.map((m) => m.path)).toEqual([join(dest, 'a.mp4')]) // no stale reference
    expect(items[0]).toMatchObject({ title: 'Mein Clip', description: 'd', tags: ['t1'] })
    expect(getMedia(oldId)).toBeNull()
    expect(getDb().prepare('SELECT media_id FROM comments WHERE id = ?').get('c1')).toEqual({ media_id: items[0].id })
    expect(existsSync(join(src, 'a.mp4'))).toBe(false)
    expect(readFileSync(join(dest, 'a.mp4'), 'utf8')).toBe('AAA')
  })

  it('failure before the copy completes: source + DB untouched, no partial file left', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const pl = createPlaylist('P')
    const id = track(join(src, 'a.mp4'))
    addToPlaylist(pl.id, id)
    vi.spyOn(io, 'copyBytes').mockImplementation(async (_s, d) => {
      await d.writeFile('A') // a few bytes landed, then the disk filled up
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    })
    const r = await exportPlaylist(pl.id, dest, 'move')
    expect(r).toMatchObject({ moved: 0, failed: 1 })
    expect(r.errors[0]).toMatch(/ENOSPC/)
    expect(readFileSync(join(src, 'a.mp4'), 'utf8')).toBe('AAA')
    expect(existsSync(join(dest, 'a.mp4'))).toBe(false)
    expect(getMedia(id)?.path).toBe(join(src, 'a.mp4'))
  })

  it('copy ok but the source cannot be deleted: reported as partial (not moved), DB points at a real file', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const pl = createPlaylist('P')
    addToPlaylist(pl.id, track(join(src, 'a.mp4')))
    const realRemove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation((async (file: io.FileIdentity, published?: io.FileIdentity) => {
      const p = file.path
      if (p === join(src, 'a.mp4')) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      return realRemove(file, published)
    }) as never)
    const r = await exportPlaylist(pl.id, dest, 'move')
    expect(r).toMatchObject({ moved: 0, copied: 0, partial: 1, failed: 0 }) // M1.1: partial, never "moved" or "copied"
    expect(r.errors[0]).toMatch(/beiden Orten/)
    expect(getPlaylistItems(pl.id).map((m) => m.path)).toEqual([join(dest, 'a.mp4')])
    expect(existsSync(join(src, 'a.mp4'))).toBe(true)
  })

  it('several files, some failing: the rest are moved and every reference stays valid', async () => {
    setupProfiles(['A'])
    const src = tree({ 'ok1.mp4': '1', 'gone.mp4': '2', 'ok2.mp4': '3' })
    const dest = tree({})
    const pl = createPlaylist('P')
    for (const n of ['ok1.mp4', 'gone.mp4', 'ok2.mp4']) addToPlaylist(pl.id, track(join(src, n)))
    rmSync(join(src, 'gone.mp4'))
    const r = await exportPlaylist(pl.id, dest, 'move')
    expect(r).toMatchObject({ moved: 2, failed: 1 })
    const paths = getPlaylistItems(pl.id).map((m) => m.path)
    expect(paths).toEqual([join(dest, 'ok1.mp4'), join(src, 'gone.mp4'), join(dest, 'ok2.mp4')])
  })

  it('a DB failure during a move export moves nothing (copy removed, source kept)', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const pl = createPlaylist('P')
    const id = track(join(src, 'a.mp4'))
    addToPlaylist(pl.id, id)
    getDb().exec(`CREATE TEMP TRIGGER nope BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'db down'); END`)
    try {
      const r = await exportPlaylist(pl.id, dest, 'move')
      expect(r).toMatchObject({ moved: 0, failed: 1 })
    } finally {
      getDb().exec('DROP TRIGGER nope')
    }
    expect(existsSync(join(dest, 'a.mp4'))).toBe(false)
    expect(readFileSync(join(src, 'a.mp4'), 'utf8')).toBe('AAA')
    expect(getPlaylistItems(pl.id).map((m) => m.id)).toEqual([id])
  })
})

describe('M1.1 P0 — a transfer never deletes or alters a file it did not create', () => {
  const UNRELATED = Buffer.from('UNRELATED-BYTES-äöü-0123456789')
  /** Destination dir already holding an unrelated clip.mp4; source dir holding clip.mp4. */
  function scene(): { src: string; dest: string; srcFile: string; unrelated: string } {
    const src = tree({ 'clip.mp4': 'SOURCE-CONTENT' })
    const dest = tree({})
    writeFileSync(join(dest, 'clip.mp4'), UNRELATED)
    return { src, dest, srcFile: join(src, 'clip.mp4'), unrelated: join(dest, 'clip.mp4') }
  }
  /** The unrelated file is byte-identical and no temp file of ours is left behind. */
  function assertUntouched(dest: string, unrelated: string, allowTemp = false): void {
    expect(readFileSync(unrelated).equals(UNRELATED)).toBe(true)
    if (!allowTemp) expect(readdirSync(dest).filter((n) => n.endsWith('.gtpart'))).toEqual([])
  }
  function failCopy(code: string, partialBytes?: string): void {
    vi.spyOn(io, 'copyBytes').mockImplementation(async (_s, d) => {
      // The copy now writes via a pinned exclusive handle. Inject I/O failure
      // at that boundary; all bytes/cleanup still use the real filesystem.
      if (partialBytes) await d.writeFile(partialBytes)
      throw Object.assign(new Error(`${code}: simulated`), { code })
    })
  }

  it('source read fails after opening (ENOENT): unrelatedDestinationSurvives', async () => {
    const { dest, srcFile, unrelated } = scene()
    failCopy('ENOENT')
    const r = await transferFile(srcFile, dest, 'move')
    expect(r.ok).toBe(false)
    assertUntouched(dest, unrelated)
  })

  it('ENOSPC mid-copy with a partial file: only our temp file is removed', async () => {
    const { dest, srcFile, unrelated } = scene()
    failCopy('ENOSPC', 'SOU')
    const r = await transferFile(srcFile, dest, 'copy')
    expect(r.error).toMatch(/ENOSPC/)
    assertUntouched(dest, unrelated)
    expect(readFileSync(srcFile, 'utf8')).toBe('SOURCE-CONTENT')
  })

  it('a short (partial) copy is discarded and the unrelated file is untouched', async () => {
    const { dest, srcFile, unrelated } = scene()
    vi.spyOn(io, 'copyBytes').mockImplementation(async (_s, d) => { await d.writeFile('SO') })
    const r = await transferFile(srcFile, dest, 'move')
    expect(r.error).toMatch(/unvollständig/)
    assertUntouched(dest, unrelated)
    expect(existsSync(srcFile)).toBe(true)
  })

  it('EEXIST collision: the copy gets a free name, the existing file is untouched', async () => {
    const { dest, srcFile, unrelated } = scene()
    const r = await transferFile(srcFile, dest, 'copy')
    expect(r).toMatchObject({ ok: true, dest: join(dest, 'clip (2).mp4') })
    expect(readFileSync(r.dest!, 'utf8')).toBe('SOURCE-CONTENT')
    assertUntouched(dest, unrelated)
  })

  it('simultaneous copies of different files with the same name into one folder never clobber each other', async () => {
    const { dest, unrelated } = scene()
    const sources = Array.from({ length: 6 }, (_, i) => {
      const d = tree({ 'clip.mp4': `CONTENT-${i}` })
      return join(d, 'clip.mp4')
    })
    const results = await Promise.all(sources.map((s) => transferFile(s, dest, 'copy')))
    expect(results.every((r) => r.ok)).toBe(true)
    const dests = results.map((r) => r.dest!)
    expect(new Set(dests).size).toBe(6)
    results.forEach((r, i) => expect(readFileSync(r.dest!, 'utf8')).toBe(`CONTENT-${i}`))
    assertUntouched(dest, unrelated)
  })

  it('cleanup failure of our own temp file is reported, never "fixed" by deleting something else', async () => {
    const { dest, srcFile, unrelated } = scene()
    failCopy('EIO', 'x')
    const realRemove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation((async (file: io.FileIdentity, published?: io.FileIdentity) => {
      const p = file.path
      if (String(p).endsWith('.gtpart')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return realRemove(file, published)
    }) as never)
    const r = await transferFile(srcFile, dest, 'copy')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/temporäre Datei .*gtpart.* konnte nicht entfernt werden/)
    assertUntouched(dest, unrelated, true)
  })

  it('source deletion fails after a verified copy: partial, both files intact, unrelated untouched', async () => {
    const { dest, srcFile, unrelated } = scene()
    const realRemove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation((async (file: io.FileIdentity, published?: io.FileIdentity) => {
      const p = file.path
      if (p === srcFile) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      return realRemove(file, published)
    }) as never)
    const r = await transferFile(srcFile, dest, 'move')
    expect(r).toMatchObject({ ok: true, moved: false, partial: true, dest: join(dest, 'clip (2).mp4') })
    expect(readFileSync(srcFile, 'utf8')).toBe('SOURCE-CONTENT')
    assertUntouched(dest, unrelated)
  })

  it('without hard-link support publication fails closed and preserves every existing file', async () => {
    const { dest, srcFile, unrelated } = scene()
    vi.spyOn(io, 'linkOwned').mockImplementation((async () => {
      throw Object.assign(new Error('EPERM: links unsupported'), { code: 'EPERM' })
    }) as never)
    const r = await transferFile(srcFile, dest, 'copy')
    expect(r.ok).toBe(false)
    expect(existsSync(join(dest, 'clip (2).mp4'))).toBe(false)
    assertUntouched(dest, unrelated)
  })

  it('a rolled-back move deletes only its own published copy — not a file that replaced it meanwhile', async () => {
    const { dest, srcFile, unrelated } = scene()
    const r = await transferFile(srcFile, dest, 'move', (published) => {
      unlinkSync(published)
      writeFileSync(published, 'ANOTHER PROGRAM') // someone else now owns that name
      throw new Error('db down')
    })
    expect(r.ok).toBe(false)
    expect(readFileSync(join(dest, 'clip (2).mp4'), 'utf8')).toBe('ANOTHER PROGRAM')
    expect(readFileSync(srcFile, 'utf8')).toBe('SOURCE-CONTENT')
    assertUntouched(dest, unrelated)
  })

  it('a rolled-back move removes its own published copy', async () => {
    const { dest, srcFile, unrelated } = scene()
    const r = await transferFile(srcFile, dest, 'move', () => {
      throw new Error('db down')
    })
    expect(r.ok).toBe(false)
    expect(existsSync(join(dest, 'clip (2).mp4'))).toBe(false)
    expect(readFileSync(srcFile, 'utf8')).toBe('SOURCE-CONTENT')
    assertUntouched(dest, unrelated)
  })
})

describe('F11 — never overwrite, never claim a move that did not happen', () => {
  it('a file that appears at the chosen name right before publication is NOT overwritten', async () => {
    const src = tree({ 'clip.mp4': 'NEW' })
    const dest = tree({})
    const realLink = io.linkOwned
    let first = true
    vi.spyOn(io, 'linkOwned').mockImplementation((async (s: io.FileIdentity, d: string) => {
      if (first) {
        first = false
        writeFileSync(d, 'SOMEONE ELSE') // another program wins the race for this name
      }
      return realLink(s, d)
    }) as never)
    const r = await transferFile(join(src, 'clip.mp4'), dest, 'copy')
    expect(r.ok).toBe(true)
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('SOMEONE ELSE')
    expect(r.dest).toBe(join(dest, 'clip (2).mp4'))
    expect(readFileSync(r.dest!, 'utf8')).toBe('NEW')
  })

  it('moveFile: a short copy is discarded and nothing changes', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'ABCDEF' })
    const dest = tree({})
    const id = track(join(src, 'a.mp4'))
    vi.spyOn(io, 'copyBytes').mockImplementation(async (_s, d) => { await d.writeFile('AB') })
    const r = await moveFile(join(src, 'a.mp4'), dest)
    expect(r.ok).toBe(false)
    expect(existsSync(join(dest, 'a.mp4'))).toBe(false)
    expect(getMedia(id)?.path).toBe(join(src, 'a.mp4'))
  })

  it('moveFile within the library keeps comments and reports a partial move honestly', async () => {
    setupProfiles(['A'])
    const src = tree({ 'a.mp4': 'AAA' })
    const dest = tree({})
    const id = track(join(src, 'a.mp4'))
    comment(id, 'keep-me')
    const realRemove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation((async (file: io.FileIdentity, published?: io.FileIdentity) => {
      const p = file.path
      if (p === join(src, 'a.mp4')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return realRemove(file, published)
    }) as never)
    const r = await moveFile(join(src, 'a.mp4'), dest)
    expect(r).toMatchObject({ ok: true, partial: true, newPath: join(dest, 'a.mp4') })
    expect(getDb().prepare('SELECT media_id FROM comments WHERE id = ?').get('keep-me')).toEqual({ media_id: mediaId(join(dest, 'a.mp4')) })
  })

  it('renameFile never replaces an existing file and keeps comments', async () => {
    setupProfiles(['A'])
    const dir = tree({ 'old.mp4': 'OLD', 'taken.mp4': 'TAKEN' })
    const id = track(join(dir, 'old.mp4'))
    comment(id, 'rc')
    const r = await renameFile(join(dir, 'old.mp4'), 'taken')
    expect(r).toMatchObject({ ok: true, newPath: join(dir, 'taken (2).mp4') })
    expect(readFileSync(join(dir, 'taken.mp4'), 'utf8')).toBe('TAKEN')
    expect(readFileSync(join(dir, 'taken (2).mp4'), 'utf8')).toBe('OLD')
    expect(getDb().prepare('SELECT media_id FROM comments WHERE id = ?').get('rc')).toEqual({ media_id: mediaId(join(dir, 'taken (2).mp4')) })
  })

  it('renameFile: a DB failure puts the file back under its old name', async () => {
    setupProfiles(['A'])
    const dir = tree({ 'old.mp4': 'OLD' })
    const id = track(join(dir, 'old.mp4'))
    getDb().exec(`CREATE TEMP TRIGGER nope BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'db down'); END`)
    try {
      const r = await renameFile(join(dir, 'old.mp4'), 'new')
      expect(r.ok).toBe(false)
    } finally {
      getDb().exec('DROP TRIGGER nope')
    }
    expect(readFileSync(join(dir, 'old.mp4'), 'utf8')).toBe('OLD')
    expect(existsSync(join(dir, 'new.mp4'))).toBe(false)
    expect(getMedia(id)?.path).toBe(join(dir, 'old.mp4'))
  })
})
