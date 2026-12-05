import { create } from 'zustand'
import type { LibraryFilter, MediaItem } from '@shared/types'
import { fileUrl } from '@/lib/url'
import { useMediaPrefs } from './mediaPrefs'
import { useLibrary } from './library'
import type { PaginatedMediaSource } from '@/lib/paginatedMedia'
import { toast } from './toast'
import { isAmbiguousMpeg } from '@shared/mpeg'

let queueVersion = 0
let navigationSequence = 0
let playbackSequence = 0

/** The active library filter, minus pagination — for a DB-level random pick. */
function libraryFilterForAudio(): LibraryFilter {
  const { type, category, srcCategory, folder, folders, directory, search, likedOnly, sort, dir } = useLibrary.getState()
  return {
    type: type === 'all' ? undefined : type,
    category: category || undefined,
    srcCategory: srcCategory || undefined,
    folder: folder || undefined,
    folders: folders.length ? folders : undefined,
    directory: directory || undefined,
    search: search || undefined,
    likedOnly: likedOnly || undefined,
    sort,
    dir
  }
}

export type Repeat = 'off' | 'all' | 'one'

let el: HTMLAudioElement | null = null
function audio(): HTMLAudioElement {
  if (!el) {
    el = new Audio()
    useMediaPrefs.getState().apply(el)
    el.addEventListener('play', () => useAudio.setState({ playing: true }))
    el.addEventListener('pause', () => useAudio.setState({ playing: false }))
    el.addEventListener('timeupdate', () => useAudio.setState({ currentTime: el!.currentTime }))
    el.addEventListener('loadedmetadata', () => useAudio.setState({ duration: el!.duration }))
    el.addEventListener('ended', () => useAudio.getState().handleEnded())
  }
  return el
}

interface AudioState {
  queue: MediaItem[]
  index: number
  current: MediaItem | null
  playing: boolean
  shuffle: boolean
  repeat: Repeat
  currentTime: number
  duration: number
  /** True when this queue is the (paginated) library Sounds view. */
  paginated: boolean
  /** Ids already played this shuffle round, for the DB-level random pick. */
  paginatedSource: PaginatedMediaSource | null
  /** Numeric ranks only; bounded pages never retain previously played media. */
  shuffledPositions: number[]
  shuffledIds: string[]
  playList: (queue: MediaItem[], index: number, opts?: { paginated?: boolean; paginatedSource?: PaginatedMediaSource }) => void
  toggle: () => void
  next: () => void
  prev: () => void
  seek: (t: number) => void
  setVolume: (v: number) => void
  toggleMute: () => void
  setShuffle: (b: boolean) => void
  cycleRepeat: () => void
  setSink: (id: string) => void
  stop: () => void
  handleEnded: () => void
}

function load(state: AudioState, index: number): Partial<AudioState> {
  const item = state.queue[index]
  if (!item) return {}
  const a = audio()
  a.src = fileUrl(item.path)
  const sequence = ++playbackSequence
  if (isAmbiguousMpeg(item.path)) {
    const api = window.api.session.bind()
    const current = (): boolean => sequence === playbackSequence && api.isCurrent()
    void a.play().catch(async (error: unknown) => {
      if (!current() || (error as { name?: string })?.name === 'AbortError') return
      const prepared = await api.mediaOps.prepareMpegAudio(item.path)
      if (!current()) return
      if (!prepared) throw new Error('Audio konnte nicht vorbereitet werden.')
      a.src = fileUrl(prepared)
      await a.play()
    }).catch(() => { if (current()) toast('Diese Audiodatei konnte nicht abgespielt werden.', 'error') })
  } else {
    void a.play().catch(() => { if (sequence === playbackSequence) toast('Diese Audiodatei konnte nicht abgespielt werden.', 'error') })
  }
  void window.api.content.recordHistory(item.id)
  return { index, current: item, currentTime: 0, duration: item.durationSecs ?? 0 }
}

export const useAudio = create<AudioState>((set, get) => ({
  queue: [],
  index: -1,
  current: null,
  playing: false,
  shuffle: false,
  repeat: 'off',
  currentTime: 0,
  duration: 0,
  paginated: false,
  paginatedSource: null,
  shuffledPositions: [],
  shuffledIds: [],

  // Persist the queue too — load() only returns index/current, so without this
  // the store keeps an empty queue and next()/prev()/shuffle do nothing.
  playList: (queue, index, opts) => {
    queueVersion++; navigationSequence++
    set({ queue, paginated: opts?.paginated ?? false, paginatedSource: opts?.paginatedSource ?? null, shuffledPositions: opts?.paginatedSource ? [opts.paginatedSource.offset + index] : [], shuffledIds: [], ...load({ ...get(), queue }, index) })
  },

  toggle: () => {
    const a = audio()
    if (!get().current) return
    a.paused ? void a.play() : a.pause()
  },

  next: () => {
    const api = window.api.session.bind()
    const version = queueVersion, sequence = ++navigationSequence
    const valid = (): boolean => api.isCurrent() && version === queueVersion && sequence === navigationSequence && !!get().current
    void (async () => {
      const { queue, index, shuffle, repeat, paginated, paginatedSource: source } = get()
      if (!queue.length) return

      // Independent playlist sources replace pages; unrelated library filters never affect them.
      if (source) {
        let target = source.offset + index + 1
        let played: Set<number> | null = null
        if (shuffle) {
          const current = source.offset + index
          played = new Set([...get().shuffledPositions, current])
          let restarted = false
          if (played.size >= source.totalCount) {
            if (repeat !== 'all') return
            played.clear(); restarted = true
          }
          // Pick a uniform remaining rank without materializing all media rows.
          const excluded = new Set(played)
          if (restarted && source.totalCount > 1) excluded.add(current)
          const remaining = source.totalCount - excluded.size
          if (remaining <= 0) return
          target = Math.floor(Math.random() * remaining)
          for (const blocked of [...excluded].sort((left, right) => left - right)) {
            if (blocked > target) break
            target++
          }
        } else if (target >= source.totalCount) {
          if (repeat !== 'all') return
          target = 0
        }
        if (target >= source.offset && target < source.offset + queue.length) {
          set({ ...(played ? { shuffledPositions: [...played, target] } : {}), ...load(get(), target - source.offset) }); return
        }
        const offset = Math.floor(target / 500) * 500
        const items = await source.load(offset)
        if (!valid() || !items[target - offset]) return
        set({ queue: items, paginatedSource: { ...source, offset }, ...(played ? { shuffledPositions: [...played, target] } : {}) })
        set(load(get(), target - offset)); return
      }

      // Paginated shuffle: pick a uniform-random row from the WHOLE filtered
      // library via SQL (see queries.ts#randomEffectiveMediaId), not just
      // whatever happens to be loaded — otherwise shuffle would silently only
      // ever cover the first loaded page of a 100k-track library.
      if (shuffle && paginated) {
        const { shuffledIds } = get()
        const played = [...shuffledIds, ...(get().current ? [get().current!.id] : [])]
        const filter = { ...libraryFilterForAudio(), type: 'sound' as const }
        const id = await api.library.randomId(filter, played)
        if (!valid()) return
        if (!id) return // exhausted the round (every matching track already played)
        const item = await api.library.get(id)
        if (!valid()) return
        if (!item) return
        const q = get().queue
        const ni = q.length
        set({ queue: [...q, item], shuffledIds: played })
        set(load(get(), ni))
        return
      }

      let ni: number
      if (shuffle) {
        ni = queue.length === 1 ? index : (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length
      } else {
        ni = index + 1
        if (ni >= queue.length) {
          if (paginated && useLibrary.getState().hasMore) {
            await useLibrary.getState().loadMore()
            if (!valid()) return
            const fresh = useLibrary.getState().items
            const extra = fresh.slice(queue.length)
            if (extra.length) set({ queue: [...queue, ...extra] })
            ni = index + 1
            if (ni >= get().queue.length) return
          } else if (repeat === 'all') {
            ni = 0
          } else {
            return
          }
        }
      }
      set(load(get(), ni))
    })().catch(error => { if (valid()) toast(String(error), 'error') })
  },

  prev: () => {
    const { queue, index, currentTime, paginatedSource: source } = get()
    if (!queue.length) return
    if (currentTime > 3) { audio().currentTime = 0; return }
    const version = queueVersion, sequence = ++navigationSequence
    const visited = source ? new Set([...get().shuffledPositions, source.offset + index]) : null
    if (source && index === 0) {
      const api = window.api.session.bind()
      const target = source.offset > 0 ? source.offset - 1 : source.totalCount - 1
      const offset = Math.floor(target / 500) * 500
      if (offset === source.offset && queue[target - offset]) { visited!.add(target); set({ ...load(get(), target - offset), shuffledPositions: [...visited!] }); return }
      void source.load(offset).then(items => {
        if (!api.isCurrent() || version !== queueVersion || sequence !== navigationSequence || !get().current || !items[target - offset]) return
        visited!.add(target)
        set({ queue: items, paginatedSource: { ...source, offset }, shuffledPositions: [...visited!] })
        set(load(get(), target - offset))
      }).catch(error => { if (api.isCurrent() && version === queueVersion) toast(String(error), 'error') })
      return
    }
    const target = index - 1 < 0 ? queue.length - 1 : index - 1
    if (source) visited!.add(source.offset + target)
    set({ ...load(get(), target), ...(visited ? { shuffledPositions: [...visited] } : {}) })
  },

  seek: (t) => {
    audio().currentTime = t
    set({ currentTime: t })
  },

  setVolume: (v) => {
    const vol = Math.min(1, Math.max(0, v))
    audio().volume = vol
    audio().muted = vol === 0
    useMediaPrefs.getState().setVolume(vol)
    useMediaPrefs.getState().setMuted(vol === 0)
  },

  toggleMute: () => {
    const a = audio()
    a.muted = !a.muted
    useMediaPrefs.getState().setMuted(a.muted)
  },

  setShuffle: (b) => set({ shuffle: b }),
  cycleRepeat: () =>
    set({ repeat: get().repeat === 'off' ? 'all' : get().repeat === 'all' ? 'one' : 'off' }),

  setSink: (id) => {
    useMediaPrefs.getState().setSinkId(id)
    const a = audio() as HTMLAudioElement & { setSinkId?: (i: string) => Promise<void> }
    if (a.setSinkId) void a.setSinkId(id).catch(() => undefined)
  },

  stop: () => {
    playbackSequence++
    queueVersion++; navigationSequence++
    const a = audio()
    a.pause()
    a.src = ''
    set({ current: null, playing: false, queue: [], index: -1, currentTime: 0, duration: 0, paginatedSource: null, paginated: false, shuffledPositions: [], shuffledIds: [] })
  },

  handleEnded: () => {
    const { repeat } = get()
    if (repeat === 'one') {
      audio().currentTime = 0
      void audio().play()
      return
    }
    get().next()
  }
}))
