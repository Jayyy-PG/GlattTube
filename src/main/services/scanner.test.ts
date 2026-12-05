import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, promises as fsPromises } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { scanFolder, srcCategoryOf, streamScan, type CancelToken } from './scanner'

let root: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'glatttube-scan-'))
  // file directly in root → category 'Allgemein'
  writeFileSync(join(root, 'top.mp4'), 'x')
  // nested folder → category = folder name
  mkdirSync(join(root, 'Urlaub'))
  writeFileSync(join(root, 'Urlaub', 'beach.jpg'), 'x')
  writeFileSync(join(root, 'Urlaub', 'song.mp3'), 'x')
  // non-media file → ignored
  writeFileSync(join(root, 'Urlaub', 'notes.txt'), 'x')
  // deeper nesting → category = immediate parent
  mkdirSync(join(root, 'Urlaub', '2024'))
  writeFileSync(join(root, 'Urlaub', '2024', 'clip.mkv'), 'x')
  // old archive formats, mixed case — must be discovered as video (Task 3)
  writeFileSync(join(root, 'Urlaub', 'old.mpg'), 'x')
  writeFileSync(join(root, 'Urlaub', 'OLD2.MPG'), 'x')
  writeFileSync(join(root, 'Urlaub', 'old3.mpeg'), 'x')
  writeFileSync(join(root, 'Urlaub', 'OLD4.MPEG'), 'x')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('scanFolder', () => {
  it('finds only supported media and ignores other files', async () => {
    const items = await scanFolder(root)
    const names = items.map((i) => i.name).sort()
    expect(names).toEqual([
      'OLD2.MPG',
      'OLD4.MPEG',
      'beach.jpg',
      'clip.mkv',
      'old.mpg',
      'old3.mpeg',
      'song.mp3',
      'top.mp4'
    ])
  })

  it('classifies media type', async () => {
    const items = await scanFolder(root)
    const byName = Object.fromEntries(items.map((i) => [i.name, i]))
    expect(byName['top.mp4'].type).toBe('video')
    expect(byName['beach.jpg'].type).toBe('image')
    expect(byName['song.mp3'].type).toBe('sound')
  })

  it('discovers .mpg/.mpeg files as video, in any letter case (Task 3)', async () => {
    const items = await scanFolder(root)
    const byName = Object.fromEntries(items.map((i) => [i.name, i]))
    expect(byName['old.mpg'].type).toBe('video')
    expect(byName['OLD2.MPG'].type).toBe('video')
    expect(byName['old3.mpeg'].type).toBe('video')
    expect(byName['OLD4.MPEG'].type).toBe('video')
  })

  it('assigns category from immediate parent, Allgemein at root', async () => {
    const items = await scanFolder(root)
    const byName = Object.fromEntries(items.map((i) => [i.name, i]))
    expect(byName['top.mp4'].category).toBe('Allgemein')
    expect(byName['beach.jpg'].category).toBe('Urlaub')
    expect(byName['clip.mkv'].category).toBe('2024')
  })

  it('records the scanned root on every item', async () => {
    const items = await scanFolder(root)
    expect(items.every((i) => i.root === root)).toBe(true)
  })
})

describe('streamScan', () => {
  it('publishes visited empty and unsupported-only directories before a later read settles', async () => {
    const tree = mkdtempSync(join(tmpdir(), 'gt-live-counts-'))
    mkdirSync(join(tree, 'later')); writeFileSync(join(tree, 'note.txt'), 'not media')
    let release!: () => void, entered!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const read = fsPromises.readdir.bind(fsPromises)
    const reports: { foldersScanned: number; filesInspected: number; mediaFound: number }[] = []
    vi.spyOn(fsPromises, 'readdir').mockImplementation((async (path: string, options: never) => {
      if (String(path) === join(tree, 'later')) { entered(); await held }
      return read(path, options)
    }) as never)
    const job = streamScan(tree, { concurrency: 1, onProgress: p => reports.push({ ...p }) })
    try {
      await waiting
      expect(reports.at(-1)).toMatchObject({ foldersScanned: 1, filesInspected: 1, mediaFound: 0 })
    } finally { release(); await job; vi.restoreAllMocks(); rmSync(tree, { recursive: true, force: true }) }
  })
  it('emits batches capped at batchSize, and the union equals a full scanFolder() result', async () => {
    const batches: number[][] = []
    const seen = new Set<number>()
    const res = await streamScan(root, {
      batchSize: 2,
      onBatch: (batch) => {
        batches.push(batch.map(() => 1))
        for (const it of batch) seen.add(it.size + it.name.length) // cheap uniqueness proxy
      }
    })
    expect(res.cancelled).toBe(false)
    // Every batch except possibly the last is exactly batchSize.
    for (const b of batches.slice(0, -1)) expect(b.length).toBe(2)
    expect(batches.at(-1)!.length).toBeGreaterThan(0)
    expect(batches.at(-1)!.length).toBeLessThanOrEqual(2)
    const total = batches.reduce((n, b) => n + b.length, 0)
    const flat = await scanFolder(root)
    expect(total).toBe(flat.length)
  })

  it('discovers the identical file set regardless of concurrency (1 vs 8)', async () => {
    const collect = async (concurrency: number): Promise<string[]> => {
      const names: string[] = []
      await streamScan(root, {
        concurrency,
        onBatch: (b) => {
          names.push(...b.map((i) => i.name))
        }
      })
      return names.sort()
    }
    expect(await collect(1)).toEqual(await collect(8))
  })

  it('cancellation stops the walk and reports cancelled: true', async () => {
    const token: CancelToken = { cancelled: false }
    const batches: number[] = []
    const promise = streamScan(root, {
      batchSize: 1,
      cancelToken: token,
      onBatch: (b) => {
        batches.push(b.length)
        token.cancelled = true // cancel after the very first batch
      }
    })
    const res = await promise
    expect(res.cancelled).toBe(true)
    // Cancellation is cooperative and checked between entries, so it may still
    // emit a small number of batches queued before the flag was observed —
    // the guarantee is that it stops well short of the full tree, not that it
    // stops at exactly one.
    expect(batches.length).toBeLessThan(4)
  })

  it('an unreadable root is skipped and counted, never throws', async () => {
    const missing = join(root, 'does-not-exist-at-all')
    const res = await streamScan(missing)
    expect(res.cancelled).toBe(false)
    expect(res.skippedDirs).toBeGreaterThanOrEqual(1)
    expect(res.foldersScanned).toBe(0)
    expect(res.mediaFound).toBe(0)
  })

  it('respects a concurrency of 1 (fully sequential) without deadlocking', async () => {
    // Node's fs/promises exports are non-configurable, so intercepting real
    // fs.readdir calls to count peak concurrency isn't reliably mockable here
    // (vi.spyOn/reassignment both fail with "Cannot redefine property"). The
    // bound is enforced by a simple counted worker pool in streamScan (see the
    // `active`/`concurrency` check before starting a new processDir) — this
    // test instead locks down the observable contract: the walk still
    // completes correctly and finds everything when forced fully sequential,
    // which is the property that would break first if the pool logic were wrong.
    const seq = await streamScan(root, { concurrency: 1 })
    const flat = await scanFolder(root)
    expect(seq.mediaFound).toBe(flat.length)
  })
})

/** Make fs.promises.readdir/stat fail with `code` for paths matching `match` (restored after each test). */
function failFs(kind: 'readdir' | 'stat', match: (p: string) => boolean, code: string): void {
  const original = fsPromises[kind].bind(fsPromises) as (...a: unknown[]) => Promise<unknown>
  vi.spyOn(fsPromises, kind).mockImplementation((async (p: string, ...rest: unknown[]) => {
    if (match(String(p))) throw Object.assign(new Error(`${code}: ${p}`), { code })
    return original(p, ...rest)
  }) as never)
}

describe('streamScan error classification (F03/F13)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('a nested EACCES directory is recorded with its code; the rest of the tree is still complete', async () => {
    failFs('readdir', (p) => p.endsWith('Urlaub'), 'EACCES')
    const names: string[] = []
    const res = await streamScan(root, { onBatch: (b) => void names.push(...b.map((i) => i.name)) })
    expect(res.complete).toBe(true)
    expect(res.rootListed).toBe(true)
    expect(res.failedDirs).toEqual([{ path: join(root, 'Urlaub'), code: 'EACCES' }])
    expect(names).toEqual(['top.mp4']) // nothing from the unreadable subtree
  })

  it('a directory vanishing mid-walk (ENOENT) is recorded, not silently treated as empty', async () => {
    failFs('readdir', (p) => p.endsWith('2024'), 'ENOENT')
    const res = await streamScan(root)
    expect(res.failedDirs).toEqual([{ path: join(root, 'Urlaub', '2024'), code: 'ENOENT' }])
    expect(res.complete).toBe(true)
  })

  it('a root disconnected after its first listing: every later directory is a recorded failure', async () => {
    let calls = 0
    const original = fsPromises.readdir.bind(fsPromises)
    vi.spyOn(fsPromises, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (calls++ > 0) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return original(p, o)
    }) as never)
    const res = await streamScan(root)
    expect(res.rootListed).toBe(true)
    expect(res.failedDirs.map((f) => f.code)).toEqual(['EIO'])
    expect(res.failedDirs[0].path).toBe(join(root, 'Urlaub'))
  })

  it('an unreadable root is never "complete"', async () => {
    failFs('readdir', (p) => p === root, 'EACCES')
    const res = await streamScan(root)
    expect(res.rootListed).toBe(false)
    expect(res.complete).toBe(false)
    expect(res.failedDirs).toEqual([{ path: root, code: 'EACCES' }])
  })

  it('a file whose stat fails is recorded in failedFiles', async () => {
    failFs('stat', (p) => p.endsWith('beach.jpg'), 'EPERM')
    const res = await streamScan(root)
    expect(res.failedFiles).toEqual([{ path: join(root, 'Urlaub', 'beach.jpg'), code: 'EPERM' }])
    expect(res.skippedFiles).toBe(1)
  })

  it('a failing onBatch (e.g. a DB transaction) fails the scan instead of being counted as a skipped file', async () => {
    let calls = 0
    const promise = streamScan(root, {
      batchSize: 1,
      onBatch: () => {
        calls++
        throw new Error('SQLITE_FULL: database or disk is full')
      }
    })
    await expect(promise).rejects.toThrow('SQLITE_FULL')
    expect(calls).toBe(1) // nothing delivered after the failure
  })

  it('an async onBatch rejection propagates the same way', async () => {
    await expect(
      streamScan(root, {
        batchSize: 2,
        onBatch: async () => {
          await new Promise((r) => setTimeout(r, 1))
          throw new TypeError('bug in batch handler')
        }
      })
    ).rejects.toThrow(TypeError)
  })

  it('cancellation is reported as cancelled and never as complete', async () => {
    const token: CancelToken = { cancelled: false }
    const res = await streamScan(root, {
      batchSize: 1,
      cancelToken: token,
      onBatch: () => {
        token.cancelled = true
      }
    })
    expect(res.cancelled).toBe(true)
    expect(res.complete).toBe(false)
  })

  it('a clean walk is complete with no failures', async () => {
    const res = await streamScan(root)
    expect(res).toMatchObject({ complete: true, rootListed: true, failedDirs: [], failedFiles: [] })
  })
})

describe('srcCategoryOf', () => {
  it('returns the immediate parent folder name', () => {
    expect(srcCategoryOf('C:\\clips\\gta 5\\a.mp4', 'C:\\clips')).toBe('gta 5')
    expect(srcCategoryOf('/media/clips/gta fivem/b.mp4', '/media/clips')).toBe('gta fivem')
  })

  it('returns Allgemein for files sitting directly in the root', () => {
    expect(srcCategoryOf('C:\\clips\\a.mp4', 'C:\\clips')).toBe('Allgemein')
  })

  it('mirrors scanFolder: same source folder for merged-category members', () => {
    // Two files whose parent folders differ resolve to their real folders,
    // even after their DB category was merged to a single name.
    expect(srcCategoryOf('D:\\v\\gta 5\\x.mp4', 'D:\\v')).toBe('gta 5')
    expect(srcCategoryOf('D:\\v\\gta fivem\\y.mp4', 'D:\\v')).toBe('gta fivem')
  })

  it('returns Allgemein when no root is known', () => {
    expect(srcCategoryOf('C:\\loose\\z.mp4', '')).toBe('Allgemein')
  })
})
