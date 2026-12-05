import { useCallback, useEffect, useState } from 'react'
import type { CloudBrowse, CloudFolderEntry, MediaItem, MediaType } from '@shared/types'
import { useCloud } from '@/stores/cloud'
import { useUi } from '@/stores/ui'
import { MediaGrid } from '@/components/MediaGrid'
import { openMedia } from '@/lib/open'
import { CloudSettings } from './CloudSettings'

type SortField = 'filedate' | 'title' | 'size' | 'duration'
type SortDir = 'asc' | 'desc'

const TYPE_TABS: { type: MediaType; label: string }[] = [
  { type: 'video', label: 'Videos' },
  { type: 'image', label: 'Bilder' },
  { type: 'sound', label: 'Sounds' }
]
const SORTS: { field: SortField; label: string }[] = [
  { field: 'filedate', label: 'Neueste' },
  { field: 'title', label: 'Name' },
  { field: 'size', label: 'Grösse' },
  { field: 'duration', label: 'Dauer' }
]

function sortItems(items: MediaItem[], field: SortField, dir: SortDir): MediaItem[] {
  const s = [...items].sort((a, b) => {
    let r = 0
    if (field === 'title') r = a.title.localeCompare(b.title)
    else if (field === 'size') r = a.size - b.size
    else if (field === 'duration') r = (a.durationSecs ?? -1) - (b.durationSecs ?? -1)
    else r = a.filedate < b.filedate ? -1 : a.filedate > b.filedate ? 1 : 0
    return dir === 'asc' ? r : -r
  })
  return s
}

function FolderTile({
  entry,
  onOpen,
  onHide
}: {
  entry: CloudFolderEntry
  onOpen: () => void
  onHide: () => void
}): JSX.Element {
  return (
    <div className="group relative flex items-center gap-3 rounded-lg border border-line bg-panel pl-3 pr-2 py-3 hover:border-accent/60 transition-colors">
      <button type="button" onClick={onOpen} className="flex items-center gap-3 text-left min-w-0 flex-1">
        <span className="grid place-items-center w-10 h-10 rounded-md bg-accent/15 text-accent shrink-0">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        </span>
        <span className="text-sm text-text truncate">{entry.name}</span>
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onHide()
        }}
        title="Diesen Ordner ausblenden (nur für dich)"
        aria-label="Ordner ausblenden"
        className="opacity-0 group-hover:opacity-100 w-7 h-7 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2 shrink-0"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </svg>
      </button>
    </div>
  )
}

export function CloudView(): JSX.Element {
  const { info, marks, myMarked, loadInfo, setFolder, toggleMark } = useCloud()
  const cloudTab = useUi((s) => s.cloudTab)
  const setCloudSettingsOpen = useUi((s) => s.setCloudSettingsOpen)

  const [rel, setRel] = useState('')
  const [data, setData] = useState<CloudBrowse>({ rel: '', folders: [], media: [] })
  const [flat, setFlat] = useState<MediaItem[]>([])
  const [recent, setRecent] = useState<MediaItem[]>([])
  const [structure, setStructure] = useState<'folders' | 'flat'>('folders')
  const [type, setType] = useState<MediaType>('video')
  const [sort, setSort] = useState<SortField>('filedate')
  const [dir, setDir] = useState<SortDir>('desc')
  const [pins, setPins] = useState<string[]>([])
  const [hidden, setHidden] = useState<string[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    void loadInfo()
  }, [loadInfo])

  // Switching the active drive → back to its root.
  useEffect(() => {
    setRel('')
  }, [info.folder])

  const loadPrefs = useCallback(async () => {
    const cfg = await window.api.config.load()
    setPins(cfg.cloudPins ?? [])
    setHidden(cfg.cloudHidden ?? [])
  }, [])
  useEffect(() => {
    void loadPrefs()
  }, [loadPrefs])

  const fetchData = useCallback(async () => {
    if (!info.folder) return
    setLoading(true)
    if (cloudTab === 'browse') {
      if (structure === 'folders') setData(await window.api.cloud.browse(rel))
      else setFlat(await window.api.cloud.flat(rel))
    } else if (cloudTab === 'recent') {
      setRecent(await window.api.cloud.recent())
    }
    setLoading(false)
  }, [info.folder, cloudTab, rel, structure])

  useEffect(() => {
    void fetchData()
  }, [fetchData])

  const connect = async (): Promise<void> => {
    await setFolder()
  }

  if (!info.folder) {
    return (
      <>
        <div className="h-full grid place-items-center text-center px-6">
          <div className="max-w-md">
            <div className="text-4xl mb-3">☁️</div>
            <h2 className="text-lg font-semibold text-text mb-1">Glatt Cloud</h2>
            <p className="text-sm text-dim mb-5">
              Verbinde euren geteilten Ordner – idealerweise ein <b>Netzlaufwerk</b> (vom NAS), ein
              normaler Ordner geht aber auch. Du siehst dann alle Ordner eures Teams, kannst Videos
              ansehen und einzelne <b>für alle markieren</b>. Originaldateien bleiben immer unverändert.
            </p>
            <button type="button" onClick={() => void connect()} className="px-4 py-2 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover">
              Ordner verbinden
            </button>
            <p className="text-xs text-dim mt-3">Netzlaufwerk empfohlen – lokaler Ordner als Alternative möglich.</p>
          </div>
        </div>
        <CloudSettings onChanged={loadPrefs} />
      </>
    )
  }

  // Personal pin/hide applies to folders at any level (by full rel path).
  let folders = data.folders.filter((f) => !hidden.includes(f.rel))
  folders = [...folders].sort((a, b) => {
    const pa = pins.includes(a.rel) ? 0 : 1
    const pb = pins.includes(b.rel) ? 0 : 1
    return pa - pb || a.name.localeCompare(b.name)
  })

  const hideFolder = async (relPath: string): Promise<void> => {
    const cfg = await window.api.config.load()
    const next = [...new Set([...(cfg.cloudHidden ?? []), relPath])]
    await window.api.config.save({ ...cfg, cloudHidden: next })
    await loadPrefs()
  }
  const showFolders = cloudTab === 'browse' && structure === 'folders' && folders.length > 0

  const rawItems =
    cloudTab === 'marked'
      ? marks.map((m) => m.media)
      : cloudTab === 'recent'
        ? recent
        : structure === 'folders'
          ? data.media
          : flat
  const gridItems = sortItems(
    rawItems.filter((i) => i.type === type),
    sort,
    dir
  )

  const segments = rel ? rel.split('/') : []

  return (
    <div className="flex flex-col h-full">
      {/* header: breadcrumb / title + actions */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-line">
        {cloudTab === 'browse' ? (
          <div className="flex items-center gap-1 text-sm min-w-0">
            <button type="button" onClick={() => setRel('')} className={`px-1.5 py-0.5 rounded ${rel === '' ? 'text-text font-semibold' : 'text-dim hover:text-text'}`}>Cloud</button>
            {segments.map((seg, i) => {
              const target = segments.slice(0, i + 1).join('/')
              return (
                <span key={target} className="flex items-center gap-1 min-w-0">
                  <span className="text-dim">/</span>
                  <button type="button" onClick={() => setRel(target)} className={`px-1.5 py-0.5 rounded truncate ${i === segments.length - 1 ? 'text-text font-semibold' : 'text-dim hover:text-text'}`}>{seg}</button>
                </span>
              )
            })}
          </div>
        ) : (
          <h1 className="text-[15px] font-semibold text-text">
            {cloudTab === 'marked' ? '★ Markiert' : 'Zuletzt hinzugefügt'}
            {cloudTab === 'marked' && <span className="ml-2 text-xs text-dim font-mono">{marks.length}</span>}
          </h1>
        )}
        <div className="flex-1" />
        {cloudTab === 'browse' && (
          <div className="flex rounded-md border border-line overflow-hidden text-xs">
            <button type="button" onClick={() => setStructure('folders')} className={`px-2.5 py-1 ${structure === 'folders' ? 'bg-accent text-on-accent' : 'bg-panel2 text-dim hover:text-text'}`}>Ordner</button>
            <button type="button" onClick={() => setStructure('flat')} className={`px-2.5 py-1 ${structure === 'flat' ? 'bg-accent text-on-accent' : 'bg-panel2 text-dim hover:text-text'}`}>Alle Medien</button>
          </div>
        )}
        {info.myFolder && <span className="text-xs text-dim ml-1">Dein Ordner: <b className="text-text">{info.myFolder}</b></span>}
        <button type="button" onClick={() => void fetchData()} title="Aktualisieren" className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" /></svg>
        </button>
        <button type="button" onClick={() => setCloudSettingsOpen(true)} title="Cloud-Einstellungen" className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
        </button>
      </div>

      {/* type tabs */}
      <div className="flex items-center gap-1.5 px-5 py-2 border-b border-line">
        {TYPE_TABS.map((t) => (
          <button key={t.type} type="button" onClick={() => setType(t.type)} className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${type === t.type ? 'bg-accent text-on-accent' : 'bg-panel2 text-dim hover:text-text'}`}>
            {t.label}
          </button>
        ))}
        <div className="flex-1" />
        <span className="text-xs text-dim mr-1">Sortieren</span>
        {SORTS.map((s) => (
          <button key={s.field} type="button" onClick={() => setSort(s.field)} className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${sort === s.field ? 'bg-panel2 text-accent' : 'text-dim hover:text-text'}`}>
            {s.label}
          </button>
        ))}
        <button type="button" onClick={() => setDir(dir === 'desc' ? 'asc' : 'desc')} title="Richtung" className="w-7 h-7 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: dir === 'asc' ? 'rotate(180deg)' : 'none' }}>
            <line x1="12" y1="5" x2="12" y2="19" /><polyline points="6 13 12 19 18 13" />
          </svg>
        </button>
      </div>

      {/* body */}
      <div className="flex-1 min-h-0 flex flex-col">
        {showFolders && (
          <div className="grid gap-2.5 p-4 border-b border-line max-h-[42%] overflow-auto" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
            {folders.map((f) => (
              <FolderTile key={f.rel} entry={f} onOpen={() => setRel(f.rel)} onHide={() => void hideFolder(f.rel)} />
            ))}
          </div>
        )}

        <div className="flex-1 min-h-0">
          {loading && gridItems.length === 0 ? (
            <div className="h-full grid place-items-center text-dim">Lädt…</div>
          ) : gridItems.length === 0 ? (
            <div className="h-full grid place-items-center text-center text-dim">
              <div>
                <div className="text-base mb-1">
                  {cloudTab === 'marked' ? 'Noch nichts markiert' : 'Keine Medien'}
                </div>
                <div className="text-sm opacity-70">
                  {cloudTab === 'marked'
                    ? 'Markiere Clips mit dem Stern – alle sehen sie hier.'
                    : showFolders
                      ? 'Öffne einen Ordner oben oder wechsle auf „Alle Medien".'
                      : 'Hier liegen aktuell keine Medien dieses Typs.'}
                </div>
              </div>
            </div>
          ) : (
            <MediaGrid items={gridItems} onOpen={(it) => openMedia(it, gridItems, true)} cloud markable markedPaths={myMarked} onToggleMark={(it) => void toggleMark(it)} />
          )}
        </div>
      </div>

      <CloudSettings onChanged={loadPrefs} />
    </div>
  )
}
