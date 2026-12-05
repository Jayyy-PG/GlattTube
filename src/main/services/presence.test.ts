import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, promises as fsPromises, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createPresenceProbe } from './presence'

let work: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'gt-presence-'))
  mkdirSync(join(work, 'clips'))
  writeFileSync(join(work, 'clips', 'here.mp4'), 'x')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(work, { recursive: true, force: true })
})

function readdirFails(match: (p: string) => boolean, code: string): void {
  const original = fsPromises.readdir.bind(fsPromises)
  vi.spyOn(fsPromises, 'readdir').mockImplementation((async (p: string, o: never) => {
    if (match(String(p))) throw Object.assign(new Error(code), { code })
    return original(p, o)
  }) as never)
}

describe('createPresenceProbe().isProvablyMissing', () => {
  it('an existing file is not missing', async () => {
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'clips', 'here.mp4'))).toBe(false)
  })

  it('a deleted file in a listable folder is provably missing', async () => {
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'clips', 'gone.mp4'))).toBe(true)
  })

  it('a file inside a deleted folder is provably missing (the parent listing lacks the folder)', async () => {
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'deleted-folder', 'x', 'y.mp4'))).toBe(true)
  })

  it('EACCES on the folder means unknown — never "deleted"', async () => {
    readdirFails((p) => p.endsWith('clips'), 'EACCES')
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'clips', 'gone.mp4'))).toBe(false)
  })

  it('an offline drive (nothing listable up to the drive root) means unknown', async () => {
    readdirFails(() => true, 'ENOENT')
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'clips', 'gone.mp4'))).toBe(false)
  })

  it('I/O errors further up (sleeping disk / dropped share) mean unknown', async () => {
    readdirFails((p) => p.endsWith('clips') || p === work, 'EIO')
    expect(await createPresenceProbe().isProvablyMissing(join(work, 'clips', 'sub', 'gone.mp4'))).toBe(false)
  })

  it('lists each folder once per probe', async () => {
    const spy = vi.spyOn(fsPromises, 'readdir')
    const probe = createPresenceProbe()
    await Promise.all(['a', 'b', 'c', 'here'].map((n) => probe.isProvablyMissing(join(work, 'clips', `${n}.mp4`))))
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
