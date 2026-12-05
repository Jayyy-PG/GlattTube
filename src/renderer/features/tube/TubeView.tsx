import { useEffect, useRef } from 'react'
import type { LibraryFilter, MediaItem, MediaType } from '@shared/types'
import { useLibrary, wireLibraryEvents, initializeLibraryForProfile } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { useProfiles } from '@/stores/profiles'
import { useTasks } from '@/stores/tasks'
import { usePlayer } from '@/stores/player'
import { useAudio } from '@/stores/audio'
import { useBatch } from '@/stores/batch'
import { IconRail } from '@/components/IconRail'
import { MediaGrid } from '@/components/MediaGrid'
import { SortBar } from '@/components/SortBar'
import { BatchBar } from '@/components/BatchBar'
import { AppIcon } from '@/components/AppIcon'
import { ScanProgress } from '@/components/TaskStatus'
import { CategoriesView } from './CategoriesView'
import { HistoryView } from './HistoryView'
import { PlaylistsView } from './PlaylistsView'
import { SoundList } from './SoundList'
import { CloudView } from '@/features/cloud/CloudView'

const TABS: { type: MediaType; label: string; key: 'video' | 'image' | 'sound' }[] = [
  { type: 'video', label: 'Videos', key: 'video' },
  { type: 'image', label: 'Bilder', key: 'image' },
  { type: 'sound', label: 'Sounds', key: 'sound' }
]

const VIEW_TITLE: Record<string, string> = {
  home: 'Mediathek',
  liked: 'Favoriten',
  history: 'Verlauf',
  playlists: 'Playlists',
  categories: 'Kategorien'
}

export function TubeView(): JSX.Element {
  const items = useLibrary((s) => s.items)
  const type = useLibrary((s) => s.type)
  const hasFilters = useLibrary(s => !!(s.search || s.folder || s.folders.length || s.directory || s.category || s.srcCategory))
  const error = useLibrary(s => s.error)
  const loading = useLibrary((s) => s.loading)
  const addFolders = useLibrary((s) => s.addFolders)
  const addFiles = useLibrary((s) => s.addFiles)
  const refresh = useLibrary((s) => s.refresh)
  const setLikedOnly = useLibrary((s) => s.setLikedOnly)
  const rescan = useLibrary((s) => s.rescan)
  const totalCount = useLibrary((s) => s.totalCount)
  const loadMore = useLibrary((s) => s.loadMore)
  const activeProfileId = useProfiles((s) => s.activeId)
  const profileGeneration = useProfiles((s) => s.generation)
  const switching = useProfiles((s) => s.switching)
  // The Main registry owns scan lifetime, including remounts and operations
  // absent from the current task page. Renderer view refreshes are separate.
  const scanning = useTasks(s => !switching && s.snapshot?.context.__profile === activeProfileId &&
    s.snapshot.context.__generation === profileGeneration && s.snapshot.summary.rescanning)

  const doRescan = async (): Promise<void> => {
    if (scanning) return
    const action = window.api.session.bind()
    try {
      await rescan()
    } catch (error) {
      if (action.isCurrent()) useLibrary.setState({ error: (error as Error).message || 'Scan konnte nicht abgeschlossen werden.' })
    }
  }
  const view = useUi((s) => s.view)
  const startupScanScheduled = useRef(false)
  const openInPlayer = usePlayer((s) => s.openMedia)
  const playList = useAudio((s) => s.playList)
  const batchActive = useBatch((s) => s.active)
  const toggleBatch = useBatch((s) => s.toggleActive)

  // Watcher/task delivery stays connected immediately, independently of the
  // first read, which needs the confirmed initial profile/session context.
  useEffect(() => wireLibraryEvents(), [])
  useEffect(() => {
    void initializeLibraryForProfile(activeProfileId, profileGeneration)
  }, [activeProfileId, profileGeneration])

  useEffect(() => {
    const action = window.api.session.bind()
    if (!activeProfileId || !action.isCurrent() || startupScanScheduled.current) return
    startupScanScheduled.current = true
    // Capture the initial session before scheduling background filesystem work.
    const scan = (): void => { if (action.isCurrent()) void useLibrary.getState().rescan(true) }
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(scan, { timeout: 4000 })
      : window.setTimeout(scan, 2000)
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle as number)
      else clearTimeout(idle as number)
    }
  }, [activeProfileId, profileGeneration])

  // Home and Favoriten share the grid; only the liked filter differs.
  useEffect(() => {
    if (view === 'home' || view === 'liked') setLikedOnly(view === 'liked')
  }, [view, setLikedOnly])

  const playbackSequence = useRef(0)
  const openMedia = async (item: MediaItem): Promise<void> => {
    const sequence = ++playbackSequence.current
    const action = window.api.session.bind()
    const idx = items.findIndex((i) => i.id === item.id)
    if (item.type === 'video' || item.type === 'image') {
      const state = useLibrary.getState()
      if (state.type !== 'all') {
        // Dedicated media views retain the accepted M3 library paging source.
        openInPlayer(items, idx >= 0 ? idx : 0, { paginated: true })
      } else {
        // Resolve the authoritative visual rank rather than stepping through
        // potentially thousands of audio-only pages in the mixed library.
        const filter: LibraryFilter = { types: ['video', 'image'], folder: state.folder || undefined, folders: state.folders.length ? state.folders : undefined, directory: state.directory || undefined, category: state.category || undefined, srcCategory: state.srcCategory || undefined, search: state.search || undefined, likedOnly: state.likedOnly || undefined, sort: state.sort, dir: state.dir }
        try {
          const result = await action.library.playbackView(filter, item.id)
          if (!action.isCurrent() || sequence !== playbackSequence.current) return
          const index = result.items.findIndex(media => media.id === item.id)
          if (index >= 0) openInPlayer(result.items, index, { paginatedSource: { offset: result.offset, totalCount: result.totalCount, load: async offset => (await action.library.playbackView({ ...filter, offset })).items, reload: async offset => action.library.playbackView({ ...filter, offset }) } })
        } catch (error) { if (action.isCurrent()) useLibrary.setState({ error: (error as Error).message || 'Medien konnten nicht geladen werden.' }) }
      }
    } else {
      const state = useLibrary.getState()
      const filter: LibraryFilter = { type: 'sound', folder: state.folder || undefined, folders: state.folders.length ? state.folders : undefined, directory: state.directory || undefined, category: state.category || undefined, srcCategory: state.srcCategory || undefined, search: state.search || undefined, likedOnly: state.likedOnly || undefined, sort: state.sort, dir: state.dir }
      try {
        const result = await action.library.playbackView(filter, item.id)
        if (!action.isCurrent() || sequence !== playbackSequence.current) return
        const index = result.items.findIndex(media => media.id === item.id)
        if (index >= 0) playList(result.items, index, { paginatedSource: { offset: result.offset, totalCount: result.totalCount, load: async offset => (await action.library.playbackView({ ...filter, offset })).items, reload: async offset => action.library.playbackView({ ...filter, offset }) } })
      } catch (error) { if (action.isCurrent()) useLibrary.setState({ error: (error as Error).message || 'Audio konnte nicht geladen werden.' }) }
    }
  }

  const showGrid = view === 'home' || view === 'liked'

  if (view === 'cloud') {
    return (
      <div className="flex h-full">
        <IconRail />
        <div className="flex-1 min-w-0 overflow-hidden">
          <CloudView />
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full">
      <IconRail />
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        <header className="flex flex-wrap items-center gap-3 px-5 py-4 border-b border-line">
          <div className="min-w-0 flex-1 basis-48">
            <h1 className="page-heading">{view === 'home' ? (type === 'all' ? 'Mediathek' : TABS.find(t => t.type === type)?.label) : VIEW_TITLE[view]}</h1>
            <p className="text-xs text-dim mt-1">{showGrid ? `${totalCount.toLocaleString('de-CH')} Medien · Deine lokale Mediathek` : view === 'categories' ? 'Medien ordnen und Kategorien verwalten' : view === 'playlists' ? 'Sammlungen für deine Medien' : 'Zuletzt abgespielte Medien'}</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {showGrid && <button type="button" onClick={toggleBatch} aria-pressed={batchActive} className={`btn ${batchActive ? 'btn-primary' : 'btn-secondary'}`}><AppIcon name="check" />Auswählen</button>}
            <button type="button" onClick={() => void doRescan()} disabled={scanning} aria-label="Neu scannen" title="Nach neuen Ordnern und Dateien suchen" className="btn btn-secondary"><AppIcon name="history" />{scanning ? 'Scan läuft…' : 'Neu scannen'}</button>
            <button type="button" onClick={() => void addFolders()} className="btn btn-primary"><AppIcon name="folder" />Ordner importieren</button>
            <button type="button" onClick={() => void addFiles()} className="btn btn-secondary"><AppIcon name="plus" />Dateien</button>
          </div>
        </header>
        <ScanProgress />
        {showGrid && <SortBar />}
        {showGrid && error && <div role="alert" className="flex items-center flex-wrap gap-2 px-5 py-2 bg-panel2 text-sm text-red-300">{error}<button type="button" className="btn btn-secondary" onClick={() => void refresh()}>Erneut versuchen</button></div>}

        <div className="flex-1 min-h-0">
          {!showGrid ? (
            // Keyed by profile generation: after a switch these views start
            // from scratch (reloaded lists, no open playlist/export dialog of
            // the previous profile, late old-profile responses discarded).
            view === 'categories' ? (
              <CategoriesView key={profileGeneration} />
            ) : view === 'history' ? (
              <HistoryView key={profileGeneration} />
            ) : (
              <PlaylistsView key={profileGeneration} />
            )
          ) : loading && items.length === 0 ? (
            <div className="h-full grid place-items-center text-dim">Lädt…</div>
          ) : items.length === 0 ? (
            <div className="h-full grid place-items-center text-center">
              <div className="text-dim">
                <div className="text-base mb-1">
                  {hasFilters ? 'Keine Treffer für die aktiven Filter' : view === 'liked' ? 'Noch keine Favoriten' : 'Noch keine Medien'}
                </div>
                <div className="text-sm opacity-70">
                  {hasFilters ? 'Passe Suche, Ordner oder Kategorie an, um andere Medien zu sehen.' : view === 'liked' ? 'Markiere Medien als Favorit, um sie hier zu sehen.' : 'Importiere einen Ordner oder ziehe Dateien ins Fenster.'}
                  {hasFilters && <div className="mt-3"><button type="button" className="btn btn-secondary" onClick={() => useLibrary.getState().setFilters({ folder: '', directory: '', folders: [], volumeId: '', category: '', srcCategory: '', search: '' })}>Filter löschen</button></div>}
                </div>
              </div>
            </div>
          ) : type === 'sound' ? (
            <SoundList items={items} totalCount={totalCount} onNeedMore={loadMore} />
          ) : (
            <MediaGrid items={items} onOpen={item => void openMedia(item)} totalCount={totalCount} onNeedMore={loadMore} />
          )}
        </div>

        {showGrid && <BatchBar key={`batch-${profileGeneration}`} />}
      </div>
    </div>
  )
}
