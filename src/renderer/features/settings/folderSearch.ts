export interface FolderMatch {
  path: string
  children: FolderMatch[]
}

export const folderKey = (path: string): string => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
export const folderName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

/** Build only the visible matching branches; preserve every matched node's ancestors. */
export function searchFolders(roots: string[], indexed: Record<string, string[]>, query: string, limit: number) {
  const term = folderKey(query.trim())
  let count = 0
  const matches: FolderMatch[] = []
  for (const root of roots) {
    const base = folderKey(root)
    const rootNode: FolderMatch = { path: root, children: [] }
    const nodes = new Map([[base, rootNode]])
    const add = (path: string): FolderMatch => {
      const key = folderKey(path)
      const existing = nodes.get(key)
      if (existing) return existing
      const node: FolderMatch = { path, children: [] }
      nodes.set(key, node)
      add(path.slice(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')))).children.push(node)
      return node
    }
    let visible = false
    for (const path of [root, ...(indexed[root] ?? [])]) {
      const key = folderKey(path)
      if (key !== base && !key.startsWith(base + '/')) continue
      if (!key.includes(term)) continue
      if (++count <= limit) { visible = true; add(path) }
    }
    if (visible) matches.push(rootNode)
  }
  return { count, roots: matches }
}
