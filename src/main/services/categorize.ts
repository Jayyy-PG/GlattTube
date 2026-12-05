import { basename, dirname, normalize, sep } from 'path'

/** Find which watched root a file lives under, or null if none. */
export function findRoot(filePath: string, roots: string[]): string | null {
  const f = normalize(filePath).toLowerCase()
  let best: string | null = null
  for (const r of roots) {
    const rn = normalize(r).toLowerCase()
    const prefix = rn.endsWith(sep) ? rn : rn + sep
    if (f.startsWith(prefix) && (!best || r.length > best.length)) best = r
  }
  return best
}

/**
 * Category for a single file: immediate parent folder name, or 'Allgemein'
 * when the file sits directly in the given root.
 */
export function categoryForFile(filePath: string, root: string): string {
  const parent = dirname(filePath)
  if (normalize(parent).toLowerCase() === normalize(root).toLowerCase()) return 'Allgemein'
  return basename(parent)
}
