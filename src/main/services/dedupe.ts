import { constants, openSync, readSync, closeSync, promises as fsp } from 'fs'
import { createHash } from 'crypto'
import { findSameSizePaths, listForDedupe, mergeDuplicateInto } from '../db/queries'
import type { ProfileOperation } from './profileSession'

const CHUNK = 262144 // 256 KB sampled from the head and tail
const COMPARE_CHUNK = 1048576 // 1 MB per read when verifying full content
// Windows libuv UV_FS_O_EXLOCK (uv/win.h): open the existing file with CreateFileW share mode 0.
// Node passes numeric open flags through but does not expose this constant.
const WINDOWS_EXCLUSIVE_READ = constants.O_RDONLY | 0x10000000

async function openForComparison(path: string): Promise<import('fs/promises').FileHandle | null> {
  if (process.platform !== 'win32') return fsp.open(path, 'r')
  try {
    return await fsp.open(path, WINDOWS_EXCLUSIVE_READ)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EBUSY') return null
    throw error
  }
}

/**
 * Cheap content fingerprint: byte size + SHA-1 of the first and last 256 KB.
 * It is ONLY a candidate filter — two different files of equal size whose
 * difference lies entirely in the unsampled middle get the same fingerprint
 * (F07). Nothing is ever treated as a duplicate on a fingerprint match alone;
 * see sameContent().
 */
export function fileFingerprint(path: string, size: number): string {
  const fd = openSync(path, 'r')
  try {
    const h = createHash('sha1')
    const headLen = Math.min(CHUNK, size)
    if (headLen > 0) {
      const head = Buffer.alloc(headLen)
      readSync(fd, head, 0, headLen, 0)
      h.update(head)
    }
    if (size > CHUNK) {
      const tailLen = Math.min(CHUNK, size)
      const tail = Buffer.alloc(tailLen)
      readSync(fd, tail, 0, tailLen, size - tailLen)
      h.update(tail)
    }
    return `${size}:${h.digest('hex')}`
  } finally {
    closeSync(fd)
  }
}

/** Same value as fileFingerprint(), read asynchronously (never blocks the main process). */
export async function fileFingerprintAsync(path: string, size: number): Promise<string> {
  const fh = await fsp.open(path, 'r')
  try {
    const h = createHash('sha1')
    const headLen = Math.min(CHUNK, size)
    if (headLen > 0) {
      const head = Buffer.alloc(headLen)
      await fh.read(head, 0, headLen, 0)
      h.update(head)
    }
    if (size > CHUNK) {
      const tailLen = Math.min(CHUNK, size)
      const tail = Buffer.alloc(tailLen)
      await fh.read(tail, 0, tailLen, size - tailLen)
      h.update(tail)
    }
    return `${size}:${h.digest('hex')}`
  } finally {
    await fh.close()
  }
}

/** Everything that changes when a file is modified or replaced. */
function stamp(st: import('fs').BigIntStats): string {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
}

/** Read exactly `len` bytes at `pos` (looping over short reads); returns how many were available. */
async function readFull(fh: import('fs/promises').FileHandle, buf: Buffer, len: number, pos: number): Promise<number> {
  let got = 0
  while (got < len) {
    const { bytesRead } = await fh.read(buf, got, len - got, pos + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return got
}

/**
 * Full byte-for-byte equality, streamed in 1 MB chunks: bounded memory and
 * async, so even multi-GB files never block the Electron main process.
 *
 * On Windows, exclusive handles prevent concurrent content writes and file
 * replacement. An open writer can delay timestamp updates, so matching times
 * alone cannot prove equality. Busy files are left alone.
 * Compare identity, size and both timestamps on the handles and the paths
 * before and after reading, including on platforms without exclusive opens.
 * Short reads are completed; a premature end of file means "changed".
 * Also false when `shouldStop()` turns true. Read errors are thrown —
 * callers treat them as "not proven equal".
 */
export async function sameContent(a: string, b: string, shouldStop?: () => boolean): Promise<boolean> {
  const fa = await openForComparison(a)
  if (!fa) return false
  try {
    const fb = await openForComparison(b)
    if (!fb) return false
    try {
      const snapshot = async (): Promise<string[]> => {
        const [ha, hb, pa, pb] = await Promise.all([
          fa.stat({ bigint: true }),
          fb.stat({ bigint: true }),
          fsp.stat(a, { bigint: true }),
          fsp.stat(b, { bigint: true })
        ])
        return [stamp(ha), stamp(hb), stamp(pa), stamp(pb)]
      }
      const before = await snapshot()
      // The handles must be the files at the paths, and the sizes must match.
      if (before[0] !== before[2] || before[1] !== before[3]) return false
      const size = Number((await fa.stat({ bigint: true })).size)
      if (size !== Number((await fb.stat({ bigint: true })).size)) return false
      const bufA = Buffer.alloc(Math.min(COMPARE_CHUNK, Math.max(1, size)))
      const bufB = Buffer.alloc(bufA.length)
      let pos = 0
      while (pos < size) {
        if (shouldStop?.()) return false
        const want = Math.min(bufA.length, size - pos)
        const [ra, rb] = await Promise.all([readFull(fa, bufA, want, pos), readFull(fb, bufB, want, pos)])
        if (ra !== want || rb !== want) return false // shrank while reading
        if (!bufA.subarray(0, want).equals(bufB.subarray(0, want))) return false
        pos += want
      }
      if (shouldStop?.()) return false
      const after = await snapshot()
      return after.every((s, i) => s === before[i])
    } finally {
      await fb.close()
    }
  } finally {
    await fa.close()
  }
}

/** Fingerprint pre-filter, then full verification. Any read error → not proven identical. */
async function provenIdentical(
  path: string,
  fingerprint: string,
  other: string,
  size: number,
  shouldStop?: () => boolean
): Promise<boolean> {
  try {
    if ((await fileFingerprintAsync(other, size)) !== fingerprint) return false
    return await sameContent(path, other, shouldStop)
  } catch {
    return false
  }
}

/**
 * Which of `items` — NEW files about to be imported — are exact content
 * duplicates of a file already in the library (e.g. a playlist export copied
 * into a watched folder) or of an earlier item in the same batch. Only files
 * with an equal-size candidate are read at all; every fingerprint hit is
 * verified byte for byte. An unreadable file is never called a duplicate: it
 * gets imported rather than silently hidden.
 */
export async function findContentDuplicates(
  items: { path: string; size: number }[],
  op?: ProfileOperation
): Promise<Set<string>> {
  const duplicates = new Set<string>()
  const accepted = new Map<number, string[]>() // earlier batch items that will be imported, by size
  const stop = (): boolean => !!op?.isStale()
  for (const it of items) {
    if (stop()) break
    const candidates = [...findSameSizePaths(it.size, it.path), ...(accepted.get(it.size) ?? [])]
    let dup = false
    if (candidates.length) {
      let fp: string | null = null
      try {
        fp = await fileFingerprintAsync(it.path, it.size)
      } catch {
        fp = null
      }
      for (const other of fp ? candidates : []) {
        if (await provenIdentical(it.path, fp!, other, it.size, stop)) {
          dup = true
          break
        }
      }
    }
    if (dup) duplicates.add(it.path)
    else accepted.set(it.size, [...(accepted.get(it.size) ?? []), it.path])
  }
  return duplicates
}

/**
 * Remove duplicate LIBRARY ENTRIES (byte-identical file content), keeping the
 * oldest entry of each identical group. Files on disk are never touched. The
 * removed entry's playlists/tags/comments/history/like are merged into the
 * kept one (mergeDuplicateInto), so nothing the user attached is orphaned;
 * entries whose user-authored metadata conflicts are left alone (counted in
 * `conflicts`), as are entries that vanished meanwhile.
 *
 * Equal size + equal fingerprint only nominates candidates; an entry is
 * removed only after a full byte-for-byte comparison with the entry it is
 * folded into. Unreadable files are always kept. Async throughout, and stops
 * (keeping everything not yet processed) as soon as `op` is cancelled.
 */
export async function dedupeLibrary(op?: ProfileOperation): Promise<{ removed: number; conflicts: number }> {
  const rows = listForDedupe()
  const bySize = new Map<number, typeof rows>()
  for (const r of rows) {
    const g = bySize.get(r.size)
    if (g) g.push(r)
    else bySize.set(r.size, [r])
  }

  const stop = (): boolean => !!op?.isStale()
  let removed = 0
  let conflicts = 0
  for (const group of bySize.values()) {
    if (group.length < 2) continue
    if (stop()) break
    const byFp = new Map<string, typeof group>()
    for (const r of group) {
      let fp: string
      try {
        fp = await fileFingerprintAsync(r.path, r.size)
      } catch {
        continue // unreadable/offline — never a removal candidate
      }
      const g = byFp.get(fp)
      if (g) g.push(r)
      else byFp.set(fp, [r])
    }
    for (const members of byFp.values()) {
      if (members.length < 2) continue
      // Keep the oldest (the original was added before any exported copy).
      members.sort((a, b) => a.added.localeCompare(b.added))
      // Cluster by VERIFIED equality: a fingerprint collision between
      // different contents simply yields separate clusters, nothing removed.
      const keepers: typeof members = []
      for (const m of members) {
        let keeper: (typeof members)[number] | null = null
        for (const k of keepers) {
          let same = false
          try {
            same = await sameContent(k.path, m.path, stop)
          } catch {
            same = false
          }
          if (same) {
            keeper = k
            break
          }
        }
        if (stop()) return { removed, conflicts }
        if (!keeper) {
          keepers.push(m)
          continue
        }
        op?.assertWritable()
        const outcome = mergeDuplicateInto(m.id, keeper.id)
        if (outcome === 'merged') removed++
        else if (outcome === 'conflict') conflicts++
      }
    }
  }
  return { removed, conflicts }
}
