import { create } from 'zustand'
import type {
  ImportProgress,
  LibraryFilter,
  MediaCounts,
  MediaItem,
  MediaType,
  SortDir,
  SortField
} from '@shared/types'
import { toast } from './toast'
import { useTasks } from './tasks'

const sumCounts = (c: MediaCounts): number => c.video + c.image + c.sound

/**
 * How many rows a page fetches. Chosen so a single fetch comfortably covers a
 * full screen's worth of grid rows plus overscan without materialising a huge
 * library at once — see docs/profiles-design.md's renderer-loading section.
 */
const PAGE_SIZE = 500

// Monotonic id for list requests. Switching tabs/categories quickly fires several
// overlapping library:list calls, each returning the whole (large) list; without
// this an older, slower response could land last and overwrite the current view.
let listSeq = 0
let inputInvalidated = false
let profileViewEpoch = 0
let manualImportId = 0
const manualImports = new Set<number>()

export type LibraryType = MediaType | 'all'
export interface LibraryFilters { type: LibraryType; category: string; srcCategory: string; folder: string; directory: string; folders: string[]; volumeId: string; search: string; likedOnly: boolean }

interface LibraryState {
  items: MediaItem[]
  /** Sparse, profile-scoped edits also update playlist/history cards without a full refetch. */
  likedById: Record<string, boolean>
  error: string
  counts: MediaCounts
  categories: string[]
  type: LibraryType
  directory: string
  folders: string[]
  volumeId: string
  category: string
  /** Within a merged category: filter to one original source folder ('' = all). */
  srcCategory: string
  folder: string
  search: string
  /** Explicit navigation clear, including uncommitted debounced input. */
  searchResetVersion: number
  likedOnly: boolean
  sort: SortField
  dir: SortDir
  loading: boolean
  /** Exact count of rows matching the current filter (from library:count). */
  totalCount: number
  /** True while items.length < totalCount — more pages exist. */
  hasMore: boolean
  /** True while a loadMore() fetch is in flight (distinct from the initial `loading`). */
  loadingMore: boolean
  /** True while a folder/file import is running; drives the import overlay. */
  importing: boolean
  importProgress: ImportProgress | null
  /** Bumped on structural changes (folders reordered/removed) to refresh nav. */
  version: number

  bump: () => void
  /** Replace one item in place, leaving every other item referentially identical. */
  patchItem: (id: string, patch: Partial<MediaItem>) => void
  /** Drop one item from the current list without refetching the library. */
  dropItem: (id: string) => void
  refresh: () => Promise<void>
  /** Invalidate obsolete UI work immediately; the input debounce sends its replacement later. */
  cancelPendingView: () => void
  /**
   * Drop every loaded row and invalidate all in-flight list requests (a
   * profile switch starts). Responses for the old profile that arrive later
   * are discarded by the listSeq check instead of re-populating the grid.
   */
  clearForProfileChange: () => void
  /**
   * Fetch more rows, appending to `items`. Safe to call repeatedly (re-entrant
   * calls while one is already in flight are ignored). The legacy minCount
   * argument is ignored; each request stays bounded.
   */
  loadMore: (minCount?: number) => Promise<void>
  refreshCounts: () => Promise<void>
  refreshCategories: () => Promise<void>
  setFilters: (patch: Partial<LibraryFilters>) => void
  setVolume: (id: string, roots: string[]) => void
  setDirectory: (root: string, directory: string) => void
  setType: (type: LibraryType) => void
  setCategory: (category: string) => void
  setSrcCategory: (srcCategory: string) => void
  setFolder: (folder: string) => void
  setSearch: (search: string) => void
  setLikedOnly: (likedOnly: boolean) => void
  setSort: (sort: SortField, dir?: SortDir) => void
  /** Clear folder/category/search filters (e.g. when clicking the logo/Home). */
  resetFilters: () => Promise<void>
  /** Re-scan all watched folders for new subfolders/files. Silent = only toast on finds. */
  rescan: (silent?: boolean) => Promise<void>

  addFolders: () => Promise<void>
  addFiles: () => Promise<void>
  importPaths: (paths: string[]) => Promise<void>
  toggleLiked: (id: string) => Promise<void>
  removeMedia: (id: string) => Promise<void>
}

export const useLibrary = create<LibraryState>((set, get) => ({
  items: [],
  likedById: {},
  error: '',
  counts: { video: 0, image: 0, sound: 0 },
  categories: [],
  type: 'all',
  directory: '',
  folders: [],
  volumeId: '',
  category: '',
  srcCategory: '',
  folder: '',
  search: '',
  searchResetVersion: 0,
  likedOnly: false,
  sort: 'filedate',
  dir: 'desc',
  loading: false,
  totalCount: 0,
  hasMore: false,
  loadingMore: false,
  importing: false,
  importProgress: null,
  version: 0,

  bump: () => set((s) => ({ version: s.version + 1 })),

  // Single-item edits used to trigger a full library:list round trip (SQL + a
  // multi-MB structured clone + a re-render of every visible card) just to flip
  // one field. Patching locally mirrors exactly what the DB write did and keeps
  // all other item objects identical, so only the one affected card re-renders.
  patchItem: (id, patch) =>
    set((s) => {
      const i = s.items.findIndex((m) => m.id === id)
      const likedPatch = patch.liked === undefined ? {} : { likedById: { ...s.likedById, [id]: patch.liked } }
      if (i < 0) return likedPatch
      const next = s.items.slice()
      next[i] = { ...next[i], ...patch }
      return { items: next, ...likedPatch }
    }),
  dropItem: (id) =>
    set((s) => {
      if (!s.items.some((m) => m.id === id)) return {}
      // Dropping from the loaded prefix and decrementing totalCount together
      // keeps `offset = items.length` correct for the NEXT loadMore() call: the
      // underlying SQL order shifts down by exactly one past the removed row,
      // which is exactly what removing one local element also does. No index
      // renumbering of the remaining loaded items is needed.
      return {
        items: s.items.filter((m) => m.id !== id),
        totalCount: Math.max(0, s.totalCount - 1)
      }
    }),

  refresh: async () => {
    inputInvalidated = false
    const { type, category, srcCategory, folder, folders, directory, search, likedOnly, sort, dir } = get()
    const seq = ++listSeq
    // Reset loadingMore too: a stale loadMore() that was in flight when the
    // filter changed will see seq mismatch and bail out below WITHOUT
    // resetting it itself, which would otherwise wedge loadMore() forever.
    set({ loading: true, loadingMore: false, error: '' })
    const filter: LibraryFilter = {
      type: type === 'all' ? undefined : type,
      directory: directory || undefined,
      category: category || undefined,
      srcCategory: srcCategory || undefined,
      folder: folder || undefined,
      folders: folders.length ? folders : undefined,
      search: search || undefined,
      likedOnly: likedOnly || undefined,
      sort,
      dir,
      limit: PAGE_SIZE,
      offset: 0
    }
    let result: Awaited<ReturnType<typeof window.api.library.view>>
    try { result = await window.api.library.view(filter) }
    catch (error) { if (seq === listSeq) set({ loading: false, error: (error as Error).message || 'Medien konnten nicht geladen werden.' }); return }
    const { items, totalCount } = result
    if (seq !== listSeq) return // a newer request already answered
    set({ items, totalCount, hasMore: items.length < totalCount, loading: false })
  },

  cancelPendingView: () => {
    inputInvalidated = true
    listSeq++
    set({ loading: true, loadingMore: false })
    void window.api.library.cancelView().catch(() => {})
  },

  loadMore: async (_minCount) => {
    const { loading, loadingMore, hasMore, items, type, category, srcCategory, folder, folders, directory, search, likedOnly, sort, dir } =
      get()
    // A refresh still displays the old prefix. Its length is not a valid offset
    // for the new view until that first page has settled.
    if (loading || loadingMore || !hasMore) return
    const seq = listSeq // NOT bumped — loadMore appends to whatever refresh() most recently started
    const offset = items.length
    // A scrollbar jump must not request the entire intervening library in one
    // blocking query/IPC payload. The grid asks again as each page arrives.
    const limit = PAGE_SIZE
    set({ loadingMore: true })
    const filter: LibraryFilter = {
      type: type === 'all' ? undefined : type,
      directory: directory || undefined,
      category: category || undefined,
      srcCategory: srcCategory || undefined,
      folder: folder || undefined,
      folders: folders.length ? folders : undefined,
      search: search || undefined,
      likedOnly: likedOnly || undefined,
      sort,
      dir,
      limit,
      offset
    }
    let more: MediaItem[]
    try { more = await window.api.library.list(filter) }
    catch (error) { if (seq === listSeq) set({ loadingMore: false, error: (error as Error).message || 'Weitere Medien konnten nicht geladen werden.' }); return }
    if (seq !== listSeq) return // filter/profile changed while this was in flight — discard
    set((s) => ({
      items: [...s.items, ...more],
      hasMore: s.items.length + more.length < s.totalCount,
      loadingMore: false
    }))
  },

  refreshCounts: async () => {
    const epoch = profileViewEpoch
    const counts = await window.api.library.counts()
    if (epoch === profileViewEpoch) set({ counts })
  },

  refreshCategories: async () => {
    const epoch = profileViewEpoch
    const categories = await window.api.library.categories()
    if (epoch === profileViewEpoch) set({ categories })
  },

  setFilters: (patch) => {
    const unchanged = Object.entries(patch).every(([key, value]) => get()[key as keyof LibraryFilters] === value)
    const clearSearch = patch.search === ''
    if (clearSearch) set(s => ({ searchResetVersion: s.searchResetVersion + 1 }))
    if (unchanged) {
      // A reset must replace a view invalidated by text which never reached the
      // debounce; otherwise its discarded reply would leave loading wedged.
      if (clearSearch && inputInvalidated) void get().refresh()
      return
    }
    set(patch)
    void get().refresh()
  },
  setType: (type) => get().setFilters({ type }),
  setCategory: (category) => get().setFilters({ category, srcCategory: '' }),
  setSrcCategory: (srcCategory) => get().setFilters({ srcCategory }),
  setFolder: (folder) => get().setFilters({ folder, folders: [], volumeId: '', directory: '', category: '', srcCategory: '' }),
  setDirectory: (folder, directory) => get().setFilters({ folder, directory, folders: [], volumeId: '', category: '', srcCategory: '' }),
  setVolume: (volumeId, folders) => get().setFilters({ volumeId, folders: [...folders], folder: '', directory: '', category: '', srcCategory: '' }),
  setSearch: (search) => {
    set({ search })
    void get().refresh()
  },
  setLikedOnly: (likedOnly) => get().setFilters({ likedOnly }),
  setSort: (sort, dir) => {
    set({ sort, dir: dir ?? get().dir })
    void get().refresh()
  },
  clearForProfileChange: () => {
    void window.api.library.cancelView().catch(() => {})
    manualImports.clear()
    inputInvalidated = false
    listSeq++
    profileViewEpoch++
    set({ items: [], likedById: {}, folders: [], volumeId: '', error: '', totalCount: 0, hasMore: false, loading: true, loadingMore: false, importing: false, importProgress: null })
  },
  resetFilters: () => {
    set(s => ({ folder: '', directory: '', folders: [], volumeId: '', category: '', srcCategory: '', search: '', likedOnly: false, searchResetVersion: s.searchResetVersion + 1 }))
    return get().refresh()
  },
  rescan: async (silent) => {
    const api = window.api.session.bind()
    // Manual refresh requests complete evidence reconciliation; unchanged media
    // reuse their indexed versions. Startup work is the conservative silent mode.
    const { counts, added, removed, deduped, incompleteRoots } = await api.library.rescanAll(!silent).finally(() => {
      // Invoke settlement guarantees Main has retained the terminal task.
      // Recover even if its last notification was lost, before slow view reads.
      if (api.isCurrent()) useTasks.getState().refresh()
    })
    if (!api.isCurrent()) return
    set(s => ({ counts, version: s.version + 1 }))
    await get().refreshCategories()
    await get().refresh()
    const parts: string[] = []
    if (added > 0) parts.push(added === 1 ? '1 neu' : `${added} neu`)
    if (removed > 0) parts.push(removed === 1 ? '1 entfernt' : `${removed} entfernt`)
    if (deduped > 0) parts.push(deduped === 1 ? '1 Duplikat' : `${deduped} Duplikate`)
    if (incompleteRoots) {
      parts.push(
        incompleteRoots === 1
          ? '1 Ordner nicht vollständig lesbar (dort nichts entfernt)'
          : `${incompleteRoots} Ordner nicht vollständig lesbar (dort nichts entfernt)`
      )
    }
    if (parts.length) toast(`Aktualisiert · ${parts.join(' · ')}`)
    else if (!silent) toast('Alles aktuell')
  },

  addFolders: async () => {
    const api = window.api.session.bind()
    const before = sumCounts(get().counts)
    const requestId = ++manualImportId
    manualImports.add(requestId)
    set({ importing: true, importProgress: null })
    try {
      const counts = await api.library.addFolders()
      if (!api.isCurrent()) return
      set({ counts })
      await get().refreshCategories()
      await get().refresh()
      const added = sumCounts(counts) - before
      if (added > 0) toast(`Ordner hinzugefügt · ${added} neue Medien`)
    } finally {
      manualImports.delete(requestId)
      if (api.isCurrent() && manualImports.size === 0) set({ importing: false, importProgress: null })
    }
  },
  addFiles: async () => {
    const api = window.api.session.bind()
    const before = sumCounts(get().counts)
    const requestId = ++manualImportId
    manualImports.add(requestId)
    set({ importing: true, importProgress: null })
    try {
      const counts = await api.library.addFiles()
      if (!api.isCurrent()) return
      set({ counts })
      await get().refreshCategories()
      await get().refresh()
      const added = sumCounts(counts) - before
      if (added > 0) toast(added === 1 ? '1 Datei hinzugefügt' : `${added} Dateien hinzugefügt`)
    } finally {
      manualImports.delete(requestId)
      if (api.isCurrent() && manualImports.size === 0) set({ importing: false, importProgress: null })
    }
  },
  importPaths: async (paths) => {
    const api = window.api.session.bind()
    const before = sumCounts(get().counts)
    const requestId = ++manualImportId
    manualImports.add(requestId)
    set({ importing: true, importProgress: null })
    try {
      const counts = await api.library.importPaths(paths)
      if (!api.isCurrent()) return
      set({ counts })
      await get().refreshCategories()
      await get().refresh()
      const added = sumCounts(counts) - before
      if (added > 0) toast(added === 1 ? '1 Datei hinzugefügt' : `${added} Dateien hinzugefügt`)
    } finally {
      manualImports.delete(requestId)
      if (api.isCurrent() && manualImports.size === 0) set({ importing: false, importProgress: null })
    }
  },
  toggleLiked: async (id) => {
    const api = window.api.session.bind()
    const item = get().items.find((i) => i.id === id) ?? await api.library.get(id)
    if (!item || !api.isCurrent()) return
    const liked = !item.liked
    get().patchItem(id, { liked }) // optimistic: the grid updates immediately
    try {
      await api.library.setLiked(id, liked)
    } catch {
      if (!api.isCurrent()) return
      get().patchItem(id, { liked: !liked }) // roll back if the write failed
      return
    }
    // The Favourites view is a filtered list, so an unliked item must leave it.
    if (!api.isCurrent()) return
    if (get().likedOnly && !liked) get().dropItem(id)
  },
  removeMedia: async (id) => {
    const api = window.api.session.bind()
    await api.library.remove(id)
    if (!api.isCurrent()) return
    get().dropItem(id)
    await get().refreshCounts() // counts is a 3-number payload, not the library
  }
}))

// Initial metadata/profile binding is asynchronous. Do not rely on a search
// debounce, a non-idempotent filter setter, or filesystem scans to start the UI.
let initialLibraryReadStarted = false
export async function initializeLibraryForProfile(activeProfileId: string, generation: number): Promise<void> {
  // Later profile switches already reload counts/categories/view in profiles.ts.
  if (initialLibraryReadStarted || !activeProfileId || generation !== 0) return
  const action = window.api.session.bind()
  if (!action.isCurrent() || action.context?.__profile !== activeProfileId) return
  initialLibraryReadStarted = true
  const library = useLibrary.getState()
  try { await Promise.all([library.refreshCounts(), library.refreshCategories(), library.refresh()]) }
  catch (error) {
    if (action.isCurrent()) useLibrary.setState({ error: (error as Error).message || 'Mediathek konnte nicht geladen werden.' })
  }
}

/** Wire filesystem watcher events to the store (call once at app start). */
let disposeLibraryEvents: (() => void) | undefined
export function wireLibraryEvents(): () => void {
  disposeLibraryEvents?.()
  let disposed = false
  let latestOperation = -1
  let contextKey = ''
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const debounce = (fn: () => void, ms: number) => {
    let t: ReturnType<typeof setTimeout> | null = null
    return () => {
      if (disposed) return
      if (t) { clearTimeout(t); timers.delete(t) }
      const epoch = profileViewEpoch
      t = setTimeout(() => { timers.delete(t!); if (!disposed && epoch === profileViewEpoch) fn() }, ms)
      timers.add(t)
    }
  }
  const refreshAll = debounce(() => {
    void useLibrary.getState().refreshCounts()
    void useLibrary.getState().refreshCategories()
    void useLibrary.getState().refresh()
  }, 350)

  // Aggregate auto-detected new files into a single confirmation toast.
  let newCount = 0
  let lastName = ''
  const announce = debounce(() => {
    if (newCount === 1) toast(`„${lastName}" hinzugefügt`)
    else if (newCount > 1) toast(`${newCount} neue Dateien hinzugefügt`)
    newCount = 0
  }, 700)

  const offNew = window.api.onFilesNew((item) => {
    newCount++
    lastName = item.name
    refreshAll()
    announce()
  })
  const offRemoved = window.api.onFilesRemoved(refreshAll)
  const offProgress = window.api.onImportProgress((p) => {
    if (disposed || !p.context || !window.api.session.isCurrent(p.context) || p.operationId === undefined) return
    const key = `${p.context.__profile}:${p.context.__generation}`
    if (key !== contextKey) { contextKey = key; latestOperation = -1 }
    // A late completion of an older concurrent task cannot overwrite the newer task.
    if (p.operationId < latestOperation) return
    latestOperation = p.operationId
    useLibrary.setState({ importProgress: p })
  })
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    for (const t of timers) clearTimeout(t)
    timers.clear(); offNew?.(); offRemoved?.(); offProgress?.()
    if (disposeLibraryEvents === dispose) disposeLibraryEvents = undefined
  }
  disposeLibraryEvents = dispose
  return dispose
}
