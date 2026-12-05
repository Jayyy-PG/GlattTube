import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fsp, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { transferFile } from './fileOps'
import { makeTree } from '../test/fixtures'
import * as io from './fileTransferIo'
import { exportPlaylist } from './exportPlaylist'
import { addToPlaylist, createPlaylist } from '../db/playlists'
import { upsertMedia } from '../db/queries'
import { mediaId } from '../db/id'
import { setupProfiles } from '../test/fixtures'
import { until } from '../test/fixtures'
import * as dispatch from './transferDispatch'

const trees: string[] = []
function scene() {
  const src = makeTree({ 'clip.mp4': 'SOURCE' })
  const dest = makeTree({})
  trees.push(src, dest)
  return { src: join(src, 'clip.mp4'), dest }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

describe('M1.2 filesystem acceptance blockers', () => {
  it('fails closed when links are unsupported; a foreign replacement of a reservation survives', async () => {
    const { src, dest } = scene()
    // Retain the M1.1 fault seam too, so this same regression still reproduces
    // the unsafe reservation fallback when run against the saved local input.
    vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('links unsupported'), { code: 'ENOTSUP' }))
    vi.spyOn(io, 'linkOwned').mockImplementation(async (_file, target) => {
      writeFileSync(target, 'FOREIGN', { flag: 'wx' })
      throw Object.assign(new Error('links unsupported'), { code: 'ENOTSUP' })
    })
    const rename = fsp.rename.bind(fsp)
    vi.spyOn(fsp, 'rename').mockImplementation(async (s, d) => {
      unlinkSync(d)
      writeFileSync(d, 'FOREIGN')
      return rename(s, d)
    })
    const r = await transferFile(src, dest, 'copy')
    expect(r.ok).toBe(false)
    const candidate = join(dest, 'clip.mp4')
    if (existsSync(candidate)) expect(readFileSync(candidate, 'utf8')).toBe('FOREIGN')
    expect(readFileSync(src, 'utf8')).toBe('SOURCE')
  })

  it('does not delete a foreign replacement between lstat ownership check and unlink', async () => {
    const { src, dest } = scene()
    const remove = io.removeOwnedFile
    let published = ''
    const lstat = fsp.lstat.bind(fsp)
    vi.spyOn(fsp, 'lstat').mockImplementation((async (path: string, options: any) => {
      const stat = await lstat(path, options)
      if (path === published) { renameSync(path, path + '.ours'); writeFileSync(path, 'FOREIGN') }
      return stat
    }) as never)
    vi.spyOn(io, 'removeOwnedFile').mockImplementation(async (file, witness) => {
      if (file.path === published) {
        renameSync(file.path, file.path + '.ours') // retain inode; place foreign file before native verification
        writeFileSync(file.path, 'FOREIGN')
      }
      return remove(file, witness)
    })
    const r = await transferFile(src, dest, 'move', (p) => {
      published = p
      throw new Error('database refused')
    })
    expect(r.ok).toBe(false)
    expect(readFileSync(published, 'utf8')).toBe('FOREIGN')
    expect(readFileSync(src, 'utf8')).toBe('SOURCE')
  })

  it('reports a published copy with failed temporary cleanup as partial, without republishing', async () => {
    const { src, dest } = scene()
    const unlink = fsp.unlink.bind(fsp)
    vi.spyOn(fsp, 'unlink').mockImplementation(async (path) => {
      if (String(path).endsWith('.gtpart')) throw Object.assign(new Error('cleanup denied'), { code: 'EPERM' })
      return unlink(path)
    })
    const remove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation(async (file, witness) => {
      if (file.path.endsWith('.gtpart')) throw Object.assign(new Error('cleanup denied'), { code: 'EPERM' })
      return remove(file, witness)
    })
    const r = await transferFile(src, dest, 'copy')
    expect(r).toMatchObject({ ok: true, moved: false, partial: true, dest: join(dest, 'clip.mp4') })
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('SOURCE')
    expect(readdirSync(dest).filter((p) => p.endsWith('.mp4'))).toEqual(['clip.mp4'])
  })

  it.each(['copy', 'move'] as const)('propagates temporary cleanup failure through %s export counts', async (mode) => {
    const { src, dest } = scene()
    setupProfiles(['A'])
    upsertMedia({ id: mediaId(src), path: src, title: 'clip', type: 'video', category: 'C', sourceCategory: 'C', root: '', added: '2020', filedate: '2020', size: 6 })
    const pl = createPlaylist('P'); addToPlaylist(pl.id, mediaId(src))
    const remove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation(async (file, witness) => {
      if (file.path.endsWith('.gtpart')) throw new Error('cleanup denied')
      return remove(file, witness)
    })
    const result = await exportPlaylist(pl.id, dest, mode)
    expect(result).toMatchObject({ copied: 0, moved: 0, partial: 1, failed: 0 })
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('SOURCE')
  })

  it('preserves a source replaced immediately before removal', async () => {
    const { src, dest } = scene()
    const remove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation(async (file, witness) => {
      if (file.path === src) { renameSync(src, src + '.ours'); writeFileSync(src, 'FOREIGN') }
      return remove(file, witness)
    })
    expect(await transferFile(src, dest, 'move')).toMatchObject({ ok: true, moved: false, partial: true })
    expect(readFileSync(src, 'utf8')).toBe('FOREIGN')
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('SOURCE')
  })

  it('keeps the source if the published destination is replaced before source removal', async () => {
    const { src, dest } = scene()
    const result = await transferFile(src, dest, 'move', (published) => {
      renameSync(published, published + '.ours')
      writeFileSync(published, 'FOREIGN')
    })
    expect(result).toMatchObject({ moved: false, partial: true })
    expect(readFileSync(src, 'utf8')).toBe('SOURCE')
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('FOREIGN')
  })

  it.each(['link', 'remove'] as const)('Windows holds the identity lock across the native %s operation', async (action) => {
    const { src, dest } = scene()
    const handle = await fsp.open(src, 'r')
    const stat = await handle.stat({ bigint: true })
    const file = { path: src, ino: stat.ino, dev: stat.dev }
    const ready = join(dest, 'ready'), release = join(dest, 'release')
    const target = join(dest, 'clip.mp4')
    const exec = dispatch.dispatchTransfer
    // Test-only barrier inserted into the actual native implementation after
    // identity verification. No production test hooks or fake filesystem.
    vi.spyOn(dispatch, 'dispatchTransfer').mockImplementation(command => {
      const args = command.args
      const encoded = args.at(-1)!
      const script = Buffer.from(encoded, 'base64').toString('utf16le')
      const barrier = `System.IO.File.WriteAllText(${JSON.stringify(ready)}, "ready");
        while (!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5);`
      const injected = script.replace('if (action == "link") {', `${barrier}\n      if (action == "link") {`)
      return exec({ ...command, args: [...args.slice(0, -1), Buffer.from(injected, 'utf16le').toString('base64')] })
    })
    const pending = (action === 'link' ? io.linkOwned(file, target) : io.removeOwnedFile(file))
      .then(() => 'done', () => 'refused')
    try {
      await until(() => existsSync(ready), 10000)
      expect(() => renameSync(src, src + '.old')).toThrow()
      const foreign = join(dest, 'foreign')
      writeFileSync(foreign, 'FOREIGN')
      expect(() => renameSync(foreign, src)).toThrow()
      if (action === 'link') writeFileSync(target, 'FOREIGN')
      writeFileSync(release, 'continue')
      expect(await pending).toBe(action === 'link' ? 'refused' : 'done')
      expect(readFileSync(foreign, 'utf8')).toBe('FOREIGN')
      if (action === 'link') expect(readFileSync(target, 'utf8')).toBe('FOREIGN')
    } finally {
      writeFileSync(release, 'continue')
      await pending
      await handle.close()
    }
  })

  it('preserves Unicode and quoted paths across the native boundary', async () => {
    const source = makeTree({ "Grüsse 'clip'.mp4": 'UNICODE' }), dest = makeTree({})
    trees.push(source, dest)
    const src = join(source, "Grüsse 'clip'.mp4")
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ ok: true, moved: true })
    expect(readFileSync(result.dest!, 'utf8')).toBe('UNICODE')
    expect(existsSync(src)).toBe(false)
  })
})
