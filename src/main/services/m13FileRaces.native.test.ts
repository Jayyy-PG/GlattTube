import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fsp, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import * as dispatch from './transferDispatch'
import { transferFile } from './fileOps'
import * as io from './fileTransferIo'
import { makeTree, setupProfiles, until } from '../test/fixtures'
import { exportPlaylist } from './exportPlaylist'
import { upsertMedia } from '../db/queries'
import { addToPlaylist, createPlaylist } from '../db/playlists'
import { mediaId } from '../db/id'

const trees: string[] = []
function scene() {
  const from = makeTree({ 'clip.mp4': 'CONTENT-A' }), dest = makeTree({})
  trees.push(from, dest)
  return { src: join(from, 'clip.mp4'), dest, target: join(dest, 'clip.mp4') }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
})

/** Transform only the actual Windows helper for a deterministic native fault. */
function inject(transform: (script: string) => string, afterExit?: () => void) {
  const real = dispatch.dispatchTransfer
  vi.spyOn(dispatch, 'dispatchTransfer').mockImplementation(async command => {
    const script = Buffer.from(command.args.at(-1)!, 'base64').toString('utf16le')
    const result = await real({ ...command, args: [...command.args.slice(0, -1), Buffer.from(transform(script), 'utf16le').toString('base64')] })
    afterExit?.()
    return result
  })
}

describe('M1.3 F1 protected move content', () => {
  it('fails closed when immediate protected unlink is unavailable', async () => {
    const { src, dest } = scene()
    inject((script) => script.replace('byte delete = 1;', 'if (target.Length > 0) throw new Exception("POSIX unlink unavailable"); byte delete = 1;')
      .replace('uint delete = destructive', 'if (destructive) throw new Exception("POSIX unlink unavailable"); uint delete = destructive'))
    expect(await transferFile(src, dest, 'move')).toMatchObject({ ok: true, moved: false, partial: true })
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
  })
  it.each(['source', 'destination', 'both'] as const)('retains recoverable content when %s changes in place after copying', async (changed) => {
    const { src, dest, target } = scene()
    const result = await transferFile(src, dest, 'move', () => {
      if (changed !== 'destination') writeFileSync(src, 'CONTENT-B')
      if (changed !== 'source') writeFileSync(target, 'CONTENT-C')
    })
    expect(result).toMatchObject({ ok: true, moved: false, partial: true })
    expect(readFileSync(src, 'utf8')).toBe(changed === 'destination' ? 'CONTENT-A' : 'CONTENT-B')
    expect(readFileSync(target, 'utf8')).toBe(changed === 'source' ? 'CONTENT-A' : 'CONTENT-C')
  })

  it.each(['source', 'destination'] as const)('refuses deletion while an existing %s writer is open', async (which) => {
    const { src, dest, target } = scene()
    let writer: Awaited<ReturnType<typeof fsp.open>> | undefined
    const remove = io.removeOwnedFile
    vi.spyOn(io, 'removeOwnedFile').mockImplementation(async (file, published) => {
      if (file.path === src) writer = await fsp.open(which === 'source' ? src : target, 'r+')
      return remove(file, published)
    })
    try {
      expect(await transferFile(src, dest, 'move')).toMatchObject({ moved: false, partial: true })
      expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
    } finally { await writer?.close() }
  })

  it('blocks new writers to source AND destination during final verification/deletion', async () => {
    const { src, dest, target } = scene()
    const ready = join(dest, 'ready'), release = join(dest, 'release')
    inject((script) => script.replace(/(?:byte|uint) delete = [^;]+;/, `
      if (!String.IsNullOrEmpty(target)) {
        System.IO.File.WriteAllText(${JSON.stringify(ready)}, "ready");
        while (!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5);
      }
      ${script.match(/(?:byte|uint) delete = [^;]+;/)![0]}`))
    const pending = transferFile(src, dest, 'move')
    let result: Awaited<typeof pending> | undefined
    try {
      await until(() => existsSync(ready), 10000)
      expect(() => writeFileSync(src, 'CONTENT-B')).toThrow()
      expect(() => writeFileSync(target, 'CONTENT-C')).toThrow()
    } finally { writeFileSync(release, 'go'); result = await pending }
    expect(result).toMatchObject({ ok: true, moved: true })
    expect(readFileSync(target, 'utf8')).toBe('CONTENT-A')
  })

  it('removes the source namespace while the destination is still protected', async () => {
    const { src, dest, target } = scene()
    const ready = join(dest, 'closed-source'), release = join(dest, 'release')
    inject((script) => script.replace('return "removed";', `
      if (!String.IsNullOrEmpty(target)) {
        h.Dispose();
        System.IO.File.WriteAllText(${JSON.stringify(ready)}, "ready");
        while (!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5);
      }
      return "removed";`))
    const pending = transferFile(src, dest, 'move')
    try {
      await until(() => existsSync(ready), 10000)
      expect(existsSync(src)).toBe(false)
      expect(() => writeFileSync(src, 'NEW-PATH', { flag: 'wx' })).not.toThrow()
      expect(() => writeFileSync(target, 'CONTENT-C')).toThrow()
    } finally { writeFileSync(release, 'go'); await pending }
  })

  it.each(['source', 'destination'] as const)('refuses an existing writable mapped view of %s even after its writer handle closes', async (which) => {
    const { src, dest } = scene()
    inject((script) => script.replace('uint access =', `
      if (action == "remove" && !String.IsNullOrEmpty(target)) {
        using (var writer = CreateFileW(${which === 'source' ? 'path' : 'target'}, 0xC0000000u, 7u, IntPtr.Zero, 3u, 0u, IntPtr.Zero)) {
          if (writer.IsInvalid) throw Error();
          var map = CreateFileMappingW(writer, IntPtr.Zero, 4u, 0u, 0u, null);
          if (map == IntPtr.Zero) throw Error();
          var view = MapViewOfFile(map, 2u, 0u, 0u, UIntPtr.Zero);
          CloseHandle(map);
          if (view == IntPtr.Zero) throw Error();
          Marshal.ReadByte(view); // view deliberately survives writer.Close until helper exits
        }
      }
      uint access =`).replace('public static class OwnedFileOps {', `public static class OwnedFileOps {
      [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFileMappingW(SafeFileHandle f, IntPtr a, uint p, uint hi, uint lo, string n);
      [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr MapViewOfFile(IntPtr m, uint a, uint hi, uint lo, UIntPtr len);
      [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);`))
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ ok: true, moved: false, partial: true })
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
  })

  it('does not roll back a published copy whose contents changed after publication', async () => {
    const { src, dest, target } = scene()
    const result = await transferFile(src, dest, 'move', () => {
      writeFileSync(target, 'KEEP-THIS')
      throw new Error('DB refused')
    })
    expect(result).toMatchObject({ ok: false, moved: false, partial: true })
    expect(readFileSync(target, 'utf8')).toBe('KEEP-THIS')
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
  })
})

describe('M1.3 F5 helper publication outcomes', () => {
  it.each(['copy', 'move'] as const)('propagates a lost publication receipt through real playlist %s export', async (mode) => {
    const { src, dest, target } = scene()
    setupProfiles(['A'])
    const id = mediaId(src)
    upsertMedia({ id, path: src, type: 'video', title: 'Original', category: 'Folder', sourceCategory: 'Folder', root: '', added: '2020', filedate: '2020', size: 9 })
    const playlist = createPlaylist('Export')
    addToPlaylist(playlist.id, id)
    inject((script) => script.replace('return "linked";', 'throw new Exception("after publication");'))
    const result = await exportPlaylist(playlist.id, dest, mode)
    expect(result).toMatchObject({ moved: 0, copied: 0, partial: 1, failed: 0 })
    expect(result.errors[0]).toContain(target)
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
    expect(readFileSync(target, 'utf8')).toBe('CONTENT-A')
  })
  it('reports nothing published after a confirmed pre-publication failure', async () => {
    const { src, dest, target } = scene()
    inject((script) => script.replace('if (action == "link") {', 'if (action == "link" && target.Length > 0) throw new Exception("before publication"); if (action == "link") {'))
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ ok: false, moved: false })
    expect(result.partial).not.toBe(true)
    expect(result.dest).toBeUndefined()
    expect(existsSync(target)).toBe(false)
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
  })

  it('reports an uncertain outcome if the helper crashes without any receipt', async () => {
    const { src, dest, target } = scene()
    inject((script) => script.replace('if (action == "link") {', 'if (action == "link") { Environment.Exit(73);'))
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ moved: false, partial: true, dest: target, publication: 'uncertain' })
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
  })

  it('reconciles a lost success receipt, including when the process exits normally', async () => {
    const { src, dest, target } = scene()
    inject((script) => script.replace('return "linked";', 'return "";'))
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ moved: false, partial: true, dest: target, publication: 'confirmed' })
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
    expect(readFileSync(target, 'utf8')).toBe('CONTENT-A')
  })

  it.each(['throw new Exception("injected after link");', 'Environment.Exit(73);'])(
    'reports a retained published destination when the helper stops after linking: %s', async (fault) => {
      const { src, dest, target } = scene()
      inject((script) => script.replace('return "linked";', fault.startsWith('throw ') ? fault : `${fault}\nreturn "linked";`))
      const result = await transferFile(src, dest, 'move')
      expect(result).toMatchObject({ moved: false, partial: true, dest: target, publication: 'confirmed' })
      expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
      expect(readFileSync(target, 'utf8')).toBe('CONTENT-A')
    }
  )
  it('reports uncertainty if the published target is replaced before reconciliation', async () => {
    const { src, dest, target } = scene()
    let replaced = false
    inject((script) => script.replace('return "linked";', 'Environment.Exit(73); return "linked";'), () => {
      if (!replaced && existsSync(target)) {
        replaced = true; renameSync(target, target + '.published'); writeFileSync(target, 'FOREIGN')
      }
    })
    const result = await transferFile(src, dest, 'move')
    expect(result).toMatchObject({ moved: false, partial: true, dest: target, publication: 'uncertain' })
    expect(readFileSync(src, 'utf8')).toBe('CONTENT-A')
    expect(readFileSync(target, 'utf8')).toBe('FOREIGN')
  })
})
