import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, statSync, rmSync, promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileFingerprint, sameContent } from './dedupe'

let work: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'gt-dedupe-'))
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

const fp = (name: string, content: string): string => {
  const p = join(work, name)
  writeFileSync(p, content)
  return fileFingerprint(p, statSync(p).size)
}

describe('fileFingerprint', () => {
  it('matches for identical content', () => {
    expect(fp('a.mp4', 'same-bytes-here')).toBe(fp('b.mp4', 'same-bytes-here'))
  })

  it('differs for different content of the same length', () => {
    expect(fp('a.mp4', 'AAAAAAAAAA')).not.toBe(fp('b.mp4', 'BBBBBBBBBB'))
  })

  it('differs for different sizes', () => {
    expect(fp('a.mp4', 'short')).not.toBe(fp('b.mp4', 'a-longer-file'))
  })
})

describe('sameContent (M1.1: complete, stable comparisons only)', () => {
  it('completes short reads instead of misjudging them', async () => {
    const big = Buffer.alloc(3 * 1048576 + 17, 5)
    writeFileSync(join(work, 'a.bin'), big)
    writeFileSync(join(work, 'b.bin'), big)
    const fh = await fsp.open(join(work, 'a.bin'), 'r')
    const proto = Object.getPrototypeOf(fh) as { read: (...a: unknown[]) => Promise<unknown> }
    await fh.close()
    const realRead = proto.read
    const spy = vi.spyOn(proto, 'read').mockImplementation(function (this: unknown, buf: unknown, off: number, len: number, pos: number) {
      return realRead.call(this, buf, off, Math.min(len, 4093), pos) // the OS may return fewer bytes
    } as never)
    try {
      expect(await sameContent(join(work, 'a.bin'), join(work, 'b.bin'))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('different content or size is never equal; a stop request means "not proven"', async () => {
    writeFileSync(join(work, 'x.bin'), 'AAAA')
    writeFileSync(join(work, 'y.bin'), 'AAAB')
    writeFileSync(join(work, 'z.bin'), 'AAA')
    expect(await sameContent(join(work, 'x.bin'), join(work, 'y.bin'))).toBe(false)
    expect(await sameContent(join(work, 'x.bin'), join(work, 'z.bin'))).toBe(false)
    writeFileSync(join(work, 'w.bin'), 'AAAA')
    expect(await sameContent(join(work, 'x.bin'), join(work, 'w.bin'))).toBe(true)
    expect(await sameContent(join(work, 'x.bin'), join(work, 'w.bin'), () => true)).toBe(false)
  })
})
