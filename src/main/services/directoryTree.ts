import { lstat, readdir } from 'fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'path'
import type { DirectoryChildren } from '../../shared/types'

/** Metadata only. No recursive walk, file opens, import or movement. */
export async function readDirectoryChildren(roots: string[], root: string, directory: string): Promise<DirectoryChildren> {
  const unavailable = (error: string): DirectoryChildren => ({ available: false, children: [], error })
  const base = resolve(root), target = resolve(directory), rel = relative(base, target)
  if (!roots.some(r => resolve(r) === base) || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || resolve(base, rel) !== target) return unavailable('Ordner liegt ausserhalb der Mediathek.')
  try {
    // Reject links at every segment, including junctions that would leave a root.
    const parts = rel ? rel.split(sep) : []
    for (let n = 0; n <= parts.length; n++) {
      const stat = await lstat(resolve(base, ...parts.slice(0, n)))
      if (stat.isSymbolicLink() || !stat.isDirectory()) return unavailable('Ordner ist nicht verfügbar.')
    }
    const entries = await readdir(target, { withFileTypes: true })
    return { available: true, children: entries.filter(e => e.isDirectory() && !e.isSymbolicLink()).map(e => ({ root, path: resolve(target, e.name), name: e.name })).sort((a,b) => a.name.localeCompare(b.name, 'de', { numeric: true })) }
  } catch { return unavailable(`${basename(target) || target} ist nicht verfügbar oder nicht lesbar.`) }
}
