import { promises as fsp } from 'fs'
import { basename, dirname } from 'path'

const caseInsensitive = process.platform === 'win32'
const norm = (s: string): string => (caseInsensitive ? s.toLowerCase() : s)

type Listing = { names: Set<string> } | { missing: true } | { error: string }

/**
 * Proof-based absence checks for prune/unlink reconciliation.
 *
 * `existsSync(path) === false` is NOT proof that a file was deleted: it is
 * just as false for an offline or still-sleeping drive, a dropped network
 * share, a disconnected USB disk, or a folder the user may not read (EACCES).
 * Here a path counts as missing only if its nearest LISTABLE ancestor was
 * listed successfully and does not contain the next path component. Every
 * other outcome — a permission/IO error anywhere on the way, or reaching an
 * unlistable drive/share root — means "unknown", and the caller must keep the
 * library entry.
 *
 * Directory listings are cached for the lifetime of one probe (one prune pass
 * / one removal flush), so N candidates in one folder cost one readdir.
 */
export function createPresenceProbe(): { isProvablyMissing: (path: string) => Promise<boolean> } {
  const cache = new Map<string, Promise<Listing>>()

  const list = (dir: string): Promise<Listing> => {
    const key = norm(dir)
    let listing = cache.get(key)
    if (!listing) {
      listing = fsp.readdir(dir).then(
        (names): Listing => ({ names: new Set(names.map(norm)) }),
        (e: NodeJS.ErrnoException): Listing =>
          e.code === 'ENOENT' || e.code === 'ENOTDIR' ? { missing: true } : { error: e.code ?? 'UNKNOWN' }
      )
      cache.set(key, listing)
    }
    return listing
  }

  const isProvablyMissing = async (path: string): Promise<boolean> => {
    let child = path
    let dir = dirname(path)
    for (;;) {
      // Reached a drive/share root that could not be listed: unknown, keep.
      if (dir === child) return false
      const listing = await list(dir)
      if ('names' in listing) return !listing.names.has(norm(basename(child)))
      if ('error' in listing) return false
      // `dir` itself is gone — that is only proven by ITS parent's listing.
      child = dir
      dir = dirname(dir)
    }
  }

  return { isProvablyMissing }
}
