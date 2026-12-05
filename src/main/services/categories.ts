import { updateActiveProfileSettings } from './config'
import { renameCategoryGlobal as dbRenameCategory } from '../db/queries'

export type AliasMap = Record<string, string>

/**
 * Resolve a category name through the alias map, following chains with a cycle
 * guard. Returns the final target (or the name itself if not aliased).
 */
export function resolveCategory(name: string, aliases: AliasMap): string {
  let cur = name
  const seen = new Set<string>()
  while (aliases[cur] && aliases[cur] !== cur && !seen.has(cur)) {
    seen.add(cur)
    cur = aliases[cur]
  }
  return cur
}

/**
 * Pure: return a new alias map after renaming `from` → `to`. Re-points any alias
 * that targeted `from` to `to`, and prunes identity aliases (source == target).
 */
export function renameAliases(aliases: AliasMap, from: string, to: string): AliasMap {
  const next: AliasMap = { ...aliases }
  for (const k of Object.keys(next)) {
    if (next[k] === from) next[k] = to
  }
  if (from !== to) next[from] = to
  else delete next[from]
  for (const k of Object.keys(next)) {
    if (next[k] === k) delete next[k]
  }
  return next
}

/** Pure: apply Rename for each source into `target`. */
export function mergeAliases(aliases: AliasMap, sources: string[], target: string): AliasMap {
  let next = aliases
  for (const s of sources) {
    if (s !== target) next = renameAliases(next, s, target)
  }
  return next
}

// ── High-level ops: persist alias + hidden list (active profile), and update DB rows ─

/** Rename (or merge) a category everywhere in the active profile — persistent and immediate. */
export function renameCategory(from: string, to: string): void {
  const t = to.trim()
  if (!from || !t || from === t) return
  updateActiveProfileSettings((s) => {
    const categoryAliases = renameAliases(s.categoryAliases ?? {}, from, t)
    const hiddenCategories = s.hiddenCategories?.includes(from)
      ? [...new Set(s.hiddenCategories.map((h) => (h === from ? t : h)))]
      : s.hiddenCategories
    const pinnedCategories = s.pinnedCategories?.includes(from)
      ? [...new Set(s.pinnedCategories.map((p) => (p === from ? t : p)))]
      : s.pinnedCategories
    return { ...s, categoryAliases, hiddenCategories, pinnedCategories }
  })
  dbRenameCategory(from, t) // UPDATE media SET category=t WHERE category=from (active profile's DB)
}

/** Merge several categories into a target (existing name or a new one). */
export function mergeCategories(sources: string[], target: string): void {
  const t = target.trim()
  if (!t) return
  for (const s of sources) if (s !== t) renameCategory(s, t)
}

export function hideCategory(name: string): void {
  updateActiveProfileSettings((s) => {
    const set = new Set(s.hiddenCategories ?? [])
    set.add(name)
    return { ...s, hiddenCategories: [...set] }
  })
}

export function showCategory(name: string): void {
  updateActiveProfileSettings((s) => ({
    ...s,
    hiddenCategories: (s.hiddenCategories ?? []).filter((h) => h !== name)
  }))
}

/** Dissolve ("delete"): move the category's clips to "Allgemein". */
export function dissolveCategory(name: string): void {
  if (name === 'Allgemein') return
  showCategory(name) // in case it was hidden
  renameCategory(name, 'Allgemein')
}

export function pinCategory(name: string): void {
  updateActiveProfileSettings((s) => {
    const set = new Set(s.pinnedCategories ?? [])
    set.add(name)
    return { ...s, pinnedCategories: [...set] }
  })
}

export function unpinCategory(name: string): void {
  updateActiveProfileSettings((s) => ({
    ...s,
    pinnedCategories: (s.pinnedCategories ?? []).filter((p) => p !== name)
  }))
}
