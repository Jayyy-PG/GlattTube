import { create } from 'zustand'
import type { MediaItem } from '@shared/types'
import { useLibrary } from './library'
import type { PaginatedMediaSource } from '@/lib/paginatedMedia'
import { toast } from './toast'

let queueVersion = 0
let navigationSequence = 0
const droppedIds = new Set<string>()
const movedPaths = new Set<string>()
export const visualCandidate = (item: MediaItem): boolean => (item.type === 'video' || item.type === 'image') && !droppedIds.has(item.id) && !movedPaths.has(item.path)
function freshLibraryRows(queue: MediaItem[]): MediaItem[] {
  const known = new Set(queue.map(item => item.id))
  return useLibrary.getState().items.filter(item => !known.has(item.id) && !droppedIds.has(item.id) && !movedPaths.has(item.path))
}

interface MiniState {
  item: MediaItem
  time: number
}

interface PlayerState {
  queue: MediaItem[]
  index: number
  open: boolean
  /** Cloud mode hides trim/compress/favorite and enables shared marking. */
  cloud: boolean
  /** True when this queue is the (paginated) Home/Favourites grid — next() may
   *  need to fetch more of the library rather than just moving an index. */
  paginated: boolean
  paginatedSource: PaginatedMediaSource | null
  mini: MiniState | null
  /** When set, the player should seek here once the video loads. */
  resumeTime: number | null
  openMedia: (
    queue: MediaItem[],
    index: number,
    opts?: { cloud?: boolean; paginated?: boolean; paginatedSource?: PaginatedMediaSource }
  ) => void
  close: () => void
  next: () => void
  prev: () => void
  /** Replace the item at the current index (after like/edit). */
  replaceCurrent: (item: MediaItem) => void
  /** Remove the current item from the queue and show the next (close if none). */
  dropCurrent: (opts?: { movedPath?: string }) => Promise<void>
  /** Collapse the open video into the floating mini player. */
  minimize: (time: number) => void
  /** Restore the mini player back into the full overlay. */
  expandMini: (time: number) => void
  closeMini: () => void
  clearResume: () => void
  current: () => MediaItem | null
}

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  index: -1,
  open: false,
  cloud: false,
  paginated: false,
  paginatedSource: null,
  mini: null,
  resumeTime: null,
  openMedia: (queue, index, opts) => {
    queueVersion++; navigationSequence++; droppedIds.clear(); movedPaths.clear()
    const cloud = opts?.cloud ?? false
    set({ queue, index, open: true, cloud, paginated: opts?.paginated ?? false, paginatedSource: opts?.paginatedSource ?? null, mini: null, resumeTime: null })
    const item = queue[index]
    if (item && !cloud) void window.api.content.recordHistory(item.id)
  },
  close: () => { queueVersion++; navigationSequence++; set({ open: false }) },
  next: () => {
    const api = window.api.session.bind()
    const version = queueVersion, sequence = ++navigationSequence
    const valid = (): boolean => api.isCurrent() && version === queueVersion && sequence === navigationSequence && get().open
    void (async () => {
      const { index, cloud, paginated } = get()
      let queue = get().queue, source = get().paginatedSource, target = index + 1
      // Keep legacy queue offsets intact while excluding audio and rows which
      // this playback session has explicitly removed or moved away.
      for (;;) {
        while (target < queue.length) {
          if (visualCandidate(queue[target])) {
            set({ queue, index: target, paginatedSource: source })
            if (!cloud) void api.content.recordHistory(queue[target].id)
            return
          }
          target++
        }
        if (source && source.offset + queue.length < source.totalCount) {
          const offset = source.offset + queue.length
          const items = await source.load(offset)
          if (!valid() || !items.length) return
          source = { ...source, offset }; queue = items; target = 0
        } else if (paginated) {
          const extra = freshLibraryRows(queue)
          if (extra.length) { queue = [...queue, ...extra]; continue }
          const library = useLibrary.getState()
          if (!library.hasMore) return
          const before = library.items.length
          await library.loadMore()
          if (!valid() || useLibrary.getState().items.length <= before) return
        } else return
      }
    })().catch(error => { if (valid()) toast(String(error), 'error') })
  },
  prev: () => {
    const api = window.api.session.bind()
    const version = queueVersion, sequence = ++navigationSequence
    const valid = (): boolean => api.isCurrent() && version === queueVersion && sequence === navigationSequence && get().open
    const { index, cloud } = get()
    let queue = get().queue, source = get().paginatedSource, target = index - 1
    void (async () => {
      for (;;) {
        while (target >= 0) {
          if (visualCandidate(queue[target])) {
            set({ queue, index: target, paginatedSource: source })
            if (!cloud) void api.content.recordHistory(queue[target].id)
            return
          }
          target--
        }
        if (!source || source.offset <= 0) return
        const offset = Math.max(0, source.offset - 500)
        const items = await source.load(offset)
        if (!valid() || !items.length) return
        target = Math.min(items.length - 1, source.offset - offset - 1)
        source = { ...source, offset }; queue = items
      }
    })().catch(error => { if (valid()) toast(String(error), 'error') })
  },
  replaceCurrent: (item) => {
    const { queue, index } = get()
    const next = queue.slice()
    next[index] = item
    set({ queue: next })
  },
  dropCurrent: async (opts) => {
    const api = window.api.session.bind()
    const version = ++queueVersion, sequence = ++navigationSequence
    const valid = (): boolean => api.isCurrent() && version === queueVersion && sequence === navigationSequence
    const { queue, index, cloud, paginated } = get()
    if (!queue[index]) return
    droppedIds.add(queue[index].id)
    if (opts?.movedPath) movedPaths.add(opts.movedPath)
    let next = queue.slice(), source = get().paginatedSource
    next.splice(index, 1)
    const forward = (items: MediaItem[], start: number): number => items.findIndex((item, position) => position >= start && visualCandidate(item))
    const backward = (items: MediaItem[], start = items.length - 1): number => {
      for (let position = Math.min(start, items.length - 1); position >= 0; position--) if (visualCandidate(items[position])) return position
      return -1
    }
    const commit = (items: MediaItem[], position: number): void => {
      if (!valid()) return
      if (position < 0) { set({ open: false, queue: [], index: -1, resumeTime: null, paginatedSource: null }); return }
      set({ queue: items, index: position, resumeTime: null, paginatedSource: source })
      if (!cloud) void api.content.recordHistory(items[position].id)
    }
    try {
      if (source?.reload) {
        // A move may still match this source under a migrated ID/path. Never guess
        // the count or rank: the captured source query provides authoritative metadata.
        const rank = source.offset + index
        let result = await source.reload(rank)
        if (!valid()) return
        source = { ...source, offset: result.offset, totalCount: result.totalCount }
        let position = forward(result.items, 0)
        if (position < 0 && result.totalCount > 0) {
          const offset = Math.max(0, Math.min(rank - 500, result.totalCount - 500))
          result = await source.reload!(offset)
          if (!valid()) return
          source = { ...source, offset: result.offset, totalCount: result.totalCount }
          position = backward(result.items, rank - result.offset - 1)
        }
        commit(result.items, position)
        return
      }
      if (source) source = { ...source, totalCount: Math.max(0, source.totalCount - (opts?.movedPath ? 0 : 1)) }
      const localNext = forward(next, index)
      if (localNext >= 0) { commit(next, localNext); return }
      if (source && source.offset + next.length < source.totalCount) {
        const offset = source.offset + next.length
        const items = await source.load(offset)
        if (!valid()) return
        const position = forward(items, 0)
        if (position >= 0) { source = { ...source, offset }; commit(items, position); return }
      } else if (source && source.offset > 0 && backward(next) < 0) {
        const offset = Math.max(0, source.offset - 500)
        const items = await source.load(offset)
        if (!valid()) return
        source = { ...source, offset }; commit(items, backward(items)); return
      }
      if (paginated) {
        // Main already refreshed the library before this call. Join its prefix by
        // identity, including refilled rows, while keeping its own raw SQL offsets.
        for (;;) {
          const extra = freshLibraryRows(next)
          if (extra.length) next = [...next, ...extra]
          const position = forward(next, index)
          if (position >= 0) { commit(next, position); return }
          const library = useLibrary.getState()
          if (!library.hasMore) break
          const before = library.items.length
          await library.loadMore()
          if (!valid()) return
          if (useLibrary.getState().items.length <= before) break
        }
      }
      commit(next, backward(next, index - 1))
    } catch (error) {
      if (!valid()) return
      commit(next, backward(next))
      toast(String(error), 'error')
    }
  },
  minimize: (time) => {
    queueVersion++; navigationSequence++
    const item = get().current()
    if (!item) return
    set({ mini: { item, time }, open: false })
  },
  expandMini: (time) => {
    queueVersion++; navigationSequence++; droppedIds.clear(); movedPaths.clear()
    const { mini } = get()
    if (!mini) return
    set({ queue: [mini.item], index: 0, open: true, mini: null, resumeTime: time, paginatedSource: null, paginated: false })
  },
  closeMini: () => set({ mini: null }),
  clearResume: () => set({ resumeTime: null }),
  current: () => {
    const { open, queue, index } = get()
    return open && index >= 0 ? (queue[index] ?? null) : null
  }
}))
