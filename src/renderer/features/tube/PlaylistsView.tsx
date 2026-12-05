import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExportMode, ExportProgress, MediaItem, MediaType, PlaylistSummary, PlaylistViewFilter } from '@shared/types'
import { MediaGrid } from '@/components/MediaGrid'
import { Modal } from '@/components/Modal'
import { usePlayer } from '@/stores/player'
import { useAudio } from '@/stores/audio'
import { fileUrl } from '@/lib/url'
import { fmtDur } from '@/lib/format'
import { toast } from '@/stores/toast'
import { useUi } from '@/stores/ui'
import { AppIcon } from '@/components/AppIcon'
import { Select } from '@/components/Select'
import { exportSummary } from '@/lib/exportSummary'

type SortKey = 'order' | 'date' | 'length' | 'name'

const TYPE_LABEL: Record<MediaType, string> = { video: 'Videos', image: 'Bilder', sound: 'Sounds', unknown: 'Format unklar' }

interface Ctx {
  x: number
  y: number
  p: PlaylistSummary
}

export function PlaylistsView(): JSX.Element {
  const api = window.api.session.bind()
  const openSeq = useRef(0)
  const playSeq = useRef(0)
  const menuRef = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<PlaylistSummary | null>(null)
  const [renameName, setRenameName] = useState('')
  const [renameError, setRenameError] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([])
  const [selected, setSelected] = useState<PlaylistSummary | null>(null)
  const [items, setItems] = useState<MediaItem[]>([])
  const [offset, setOffset] = useState(0)
  const [totalCount, setTotalCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')

  // Filters INSIDE the opened playlist (over its media).
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('order')
  const [typeFilter, setTypeFilter] = useState<Set<MediaType>>(new Set())

  const [ctx, setCtx] = useState<Ctx | null>(null)
  const [exporting, setExporting] = useState<PlaylistSummary | null>(null)
  const [mode, setMode] = useState<ExportMode>('copy')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const editMode = useUi((s) => s.editMode)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState('')

  const loadPlaylists = (): void => {
    void api.content.playlists().then(value => { if (api.isCurrent()) setPlaylists(value) })
  }
  useEffect(loadPlaylists, [])
  useEffect(() => () => { playSeq.current++ }, [])

  useEffect(() => {
    api.content.onExportProgress(setProgress)
  }, [])

  useEffect(() => {
    const close = (): void => setCtx(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  useEffect(() => {
    if (!ctx) return
    const trigger = document.activeElement as HTMLElement | null
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const closeKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { setCtx(null); trigger?.focus() } }
    window.addEventListener('keydown', closeKey)
    return () => window.removeEventListener('keydown', closeKey)
  }, [ctx])
  const startRename = (p: PlaylistSummary): void => { setRenaming(p); setRenameName(p.name); setRenameError(''); setCtx(null) }
  const rename = async (): Promise<void> => {
    if (!renaming || !renameName.trim() || renameBusy) return
    setRenameBusy(true); setRenameError('')
    try {
      await api.content.renamePlaylist(renaming.id, renameName.trim())
      if (!api.isCurrent()) return
      setSelected(current => current?.id === renaming.id ? { ...current, name: renameName.trim() } : current)
      setRenaming(null); loadPlaylists(); toast('Playlist umbenannt')
    } catch (error) { if (api.isCurrent()) setRenameError((error as Error).message || 'Umbenennen fehlgeschlagen.') }
    finally { if (api.isCurrent()) setRenameBusy(false) }
  }
  const renameDialog = renaming && <Modal title="Playlist umbenennen" dirty={renameName !== renaming.name} dismissible={!renameBusy} onClose={() => !renameBusy && setRenaming(null)} width={420}><label className="text-sm text-dim" htmlFor="playlist-name">Name</label><input id="playlist-name" autoFocus className="field w-full mt-2" value={renameName} onChange={e => setRenameName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void rename() }} />{renameError && <p role="alert" className="text-sm text-red-300 mt-2">{renameError}</p>}<div className="flex justify-end gap-2 mt-4"><button type="button" className="btn btn-secondary" disabled={renameBusy} onClick={() => setRenaming(null)}>Abbrechen</button><button type="button" className="btn btn-primary" disabled={renameBusy || !renameName.trim()} onClick={() => void rename()}>Speichern</button></div></Modal>

  const query = useMemo<PlaylistViewFilter>(() => ({ search: search.trim(), sort, types: [...typeFilter], limit: 500 }), [search, sort, typeFilter])
  useEffect(() => {
    if (!selected) return
    const action = window.api.session.bind(), seq = ++openSeq.current
    let alive = true
    setLoading(true); setLoadError('')
    const timer = setTimeout(() => {
      void action.content.playlistView(selected.id, { ...query, offset }).then(result => {
        if (!alive || !action.isCurrent() || seq !== openSeq.current) return
        setItems(result.items); setTotalCount(result.totalCount); setLoading(false)
      }).catch(error => { if (alive && action.isCurrent() && seq === openSeq.current) { setLoading(false); setLoadError((error as Error).message || 'Playlist konnte nicht geladen werden.') } })
    }, query.search ? 220 : 0)
    return () => { alive = false; clearTimeout(timer) }
  }, [selected?.id, query, offset])
  const openPlaylist = async (p: PlaylistSummary): Promise<void> => {
    openSeq.current++; playSeq.current++; setSelected(p); setItems([]); setTotalCount(p.count)
    setSearch(''); setSort('order'); setTypeFilter(new Set()); setOffset(0)
  }
  const reloadItems = async (id: string): Promise<void> => {
    loadPlaylists()
    if (selected?.id !== id) return
    const seq = ++openSeq.current
    setLoading(true); setLoadError('')
    try {
      const result = await api.content.playlistView(id, { ...query, offset })
      if (!api.isCurrent() || seq !== openSeq.current) return
      if (!result.items.length && offset > 0) { setOffset(Math.max(0, offset - 500)); return }
      setItems(result.items); setTotalCount(result.totalCount)
    } catch (error) { if (api.isCurrent() && seq === openSeq.current) setLoadError((error as Error).message || 'Playlist konnte nicht geladen werden.') }
    finally { if (api.isCurrent() && seq === openSeq.current) setLoading(false) }
  }
  const playItem = async (item: MediaItem): Promise<void> => {
    if (!selected || loading) return
    const action = window.api.session.bind(), id = selected.id, capturedQuery = { ...query }, seq = ++playSeq.current
    if (item.type === 'sound') {
      const soundQuery = { ...capturedQuery, types: ['sound' as const] }
      const result = await action.content.playlistView(id, { ...soundQuery, anchorId: item.id })
      if (!action.isCurrent() || seq !== playSeq.current) return
      const index = result.items.findIndex(i => i.id === item.id)
      if (index < 0) return
      useAudio.getState().playList(result.items, index, { paginatedSource: { offset: result.offset, totalCount: result.totalCount, load: async next => (await action.content.playlistView(id, { ...soundQuery, offset: next })).items, reload: async next => action.content.playlistView(id, { ...soundQuery, offset: next }) } })
    } else {
      const visualTypes = (['video', 'image'] as MediaType[]).filter(type => !capturedQuery.types?.length || capturedQuery.types.includes(type))
      const visualQuery = { ...capturedQuery, types: visualTypes }
      const result = await action.content.playlistView(id, { ...visualQuery, anchorId: item.id })
      if (!action.isCurrent() || seq !== playSeq.current) return
      const index = result.items.findIndex(i => i.id === item.id)
      if (index < 0) return
      usePlayer.getState().openMedia(result.items, index, { paginatedSource: { offset: result.offset, totalCount: result.totalCount, load: async next => (await action.content.playlistView(id, { ...visualQuery, offset: next })).items, reload: async next => action.content.playlistView(id, { ...visualQuery, offset: next }) } })
    }
  }

  const del = async (p: PlaylistSummary): Promise<void> => {
    if (!confirm(`Playlist „${p.name}" löschen?\n\nDie Medien selbst bleiben erhalten.`)) return
    await api.content.deletePlaylist(p.id)
    if (!api.isCurrent()) return
    toast(`„${p.name}" gelöscht`)
    loadPlaylists()
  }

  const createPlaylist = async (): Promise<void> => {
    const n = newName.trim()
    if (!n || createBusy) return
    setCreateBusy(true); setCreateError('')
    try {
      await api.content.createPlaylist(n)
      if (!api.isCurrent()) return
      setNewName(''); setCreating(false); loadPlaylists(); toast(`Playlist „${n}" erstellt`)
    } catch (error) { if (api.isCurrent()) setCreateError((error as Error).message || 'Playlist konnte nicht erstellt werden.') }
    finally { if (api.isCurrent()) setCreateBusy(false) }
  }

  const toggleType = (t: MediaType): void => {
    setOffset(0)
    setTypeFilter((prev) => {
      const next = new Set(prev)
      next.has(t) ? next.delete(t) : next.add(t)
      return next
    })
  }

  const runExport = async (): Promise<void> => {
    if (!exporting) return
    const dir = await api.dialog.pickFolder()
    if (!dir || !api.isCurrent()) return
    setBusy(true)
    setProgress({ done: 0, total: exporting.count, name: '' })
    try {
      const res = await api.content.exportPlaylist(exporting.id, dir, mode)
      if (!api.isCurrent()) return
      const summary = exportSummary(res, mode)
      toast(summary.text, summary.ok ? undefined : 'error')
      setExporting(null)
      if (mode === 'move') void reloadItems(exporting.id)
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  // ---- Playlist detail ----
  if (selected) {
    return (
      <div className="h-full flex flex-col">
        <div className="flex items-center flex-wrap gap-3 px-5 py-2 border-b border-line">
          <button
            type="button"
            onClick={() => { openSeq.current++; playSeq.current++; setSelected(null) }}
            className="px-3 py-1.5 rounded-md text-sm text-text bg-panel2 border border-line hover:border-accent/50"
          >
            ← Playlists
          </button>
          <span className="text-sm font-semibold text-text truncate max-w-64">{selected.name}</span>
          <button type="button" className="btn btn-secondary" onClick={() => startRename(selected)}>Umbenennen</button>
          <span className="text-xs text-dim font-mono">
            {totalCount} Medien
          </span>
        </div>

        {selected.count > 0 && (
          <div className="flex items-center gap-2 px-5 py-2 border-b border-line flex-wrap">
            <input
              value={search}
              onChange={(e) => { openSeq.current++; setSearch(e.target.value); setOffset(0) }}
              aria-label="In Playlist suchen"
              placeholder="In Playlist suchen…"
              className="h-8 w-44 px-3 rounded-md bg-panel2 border border-line text-sm text-text placeholder:text-dim outline-none focus:border-accent"
            />
            <Select label="Sortieren" value={sort} onChange={value => { setSort(value as SortKey); setOffset(0) }} options={[{ value: 'order', label: 'Playlist-Reihenfolge' }, { value: 'date', label: 'Datum' }, { value: 'length', label: 'Länge' }, { value: 'name', label: 'Name' }]}/>
            <div className="w-px h-5 bg-line mx-1" />
            {(['video', 'image', 'sound'] as MediaType[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={typeFilter.has(t)}
                onClick={() => toggleType(t)}
                className={`h-8 px-3 rounded-md text-sm border transition-colors ${
                  typeFilter.has(t) ? 'bg-accent text-on-accent border-accent' : 'bg-panel2 text-dim border-line hover:text-text'
                }`}
              >
                {TYPE_LABEL[t]}
              </button>
            ))}
            {typeFilter.size > 0 && (
              <button type="button" onClick={() => { setTypeFilter(new Set()); setOffset(0) }} className="text-xs text-dim hover:text-text">
                ✕ Filter
              </button>
            )}
          </div>
        )}

        {renameDialog}
        <div className="flex-1 min-h-0">
          {loading ? <div className="h-full grid place-items-center text-dim text-sm" role="status">Playlist laden…</div> : loadError ? <div className="p-5 text-sm text-red-300" role="alert">{loadError}<button type="button" className="btn btn-secondary ml-3" onClick={() => void reloadItems(selected.id)}>Erneut versuchen</button></div> : items.length === 0 ? (
            <div className="h-full grid place-items-center text-dim text-sm">Kein Medium passt zum Filter.</div>
          ) : (
            <MediaGrid
              items={items}
              onOpen={(it) => void playItem(it)}
              playlist={{
                id: selected.id,
                name: selected.name,
                onChanged: () => void reloadItems(selected.id)
              }}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 border-t border-line text-xs text-dim" aria-label="Playlistseiten">
          <span>{totalCount ? `${offset + 1}–${Math.min(offset + items.length, totalCount)} von ${totalCount}` : 'Keine Medien'}</span>
          <div className="flex gap-2"><button type="button" className="btn btn-secondary" disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 500))}>Vorherige Seite</button><button type="button" className="btn btn-secondary" disabled={loading || offset + 500 >= totalCount} onClick={() => setOffset(value => value + 500)}>Nächste Seite</button></div>
        </div>
      </div>
    )
  }

  // ---- Overview ----
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-5 py-2.5 border-b border-line">
        <span className="text-sm text-dim">
          {playlists.length === 0 ? 'Keine Playlists' : `${playlists.length} Playlist${playlists.length === 1 ? '' : 's'}`}
        </span>
        <button
          type="button"
          onClick={() => {
            setNewName('')
            setCreating(true)
          }}
          className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover"
        >
          + Neue Playlist
        </button>
      </div>

      {playlists.length === 0 ? (
        <div className="flex-1 grid place-items-center text-center text-dim">
          <div>
            <div className="text-base mb-1">Noch keine Playlists</div>
            <div className="text-sm opacity-70">Erstelle oben eine Playlist oder füge Medien per Rechtsklick hinzu.</div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-5">
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            {playlists.map((p) => (
              <div
                key={p.id}
                data-playlist-id={p.id}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setCtx({ x: e.clientX, y: e.clientY, p })
                }}
                className="group rounded-xl overflow-hidden border border-line bg-panel hover:border-accent/60 transition-colors"
              >
                <button type="button" onClick={() => void openPlaylist(p)} className="block w-full text-left">
                  <div className="relative h-28" style={{ background: 'var(--color-panel2, #1d222a)' }}>
                    {p.cover && <img src={fileUrl(p.cover)} alt="" className="absolute inset-0 w-full h-full object-cover" />}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/55 to-transparent" />
                    <span className="absolute bottom-2 left-3 right-3 text-text font-semibold truncate drop-shadow">{p.name}</span>
                  </div>
                </button>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-xs text-dim font-mono">
                    {p.count} Medien{p.duration > 0 ? ` · ${fmtDur(p.duration)}` : ''}
                  </span>
                  <button type="button" className="icon-button" aria-label={`Playlistaktionen: ${p.name}`} aria-haspopup="menu" onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setCtx({ x: r.right - 180, y: r.bottom, p }) }}><AppIcon name="more" /></button>
                  {editMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('copy')
                        setExporting(p)
                      }}
                      className="text-xs text-accent hover:brightness-110 px-2 py-1"
                    >
                      Export
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {renameDialog}
      {/* Create playlist */}
      {creating && (
        <Modal title="Neue Playlist" dirty={!!newName.trim()} dismissible={!createBusy} onClose={() => setCreating(false)} width={400}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              disabled={createBusy}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void createPlaylist()}
              aria-label="Name der Playlist"
              placeholder="Name der Playlist…"
              className="w-full bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
            <div className="flex justify-end gap-2">
              <button type="button" disabled={createBusy} onClick={() => setCreating(false)} className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim">
                Abbrechen
              </button>
              <button type="button" disabled={createBusy||!newName.trim()} onClick={() => void createPlaylist()} className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover">
                Erstellen
              </button>
            </div>
            {createError && <p role="alert" className="text-sm text-red-300">{createError}</p>}
          </div>
        </Modal>
      )}

      {/* Right-click menu */}
      {ctx && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Playlistaktionen"
          onKeyDown={e => { if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) { e.preventDefault(); const list=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')]; const index=list.indexOf(document.activeElement as HTMLButtonElement); list[e.key==='Home'?0:e.key==='End'?list.length-1:(index+(e.key==='ArrowDown'?1:-1)+list.length)%list.length]?.focus() } }}
          className="menu fixed z-[90] w-44 p-1"
          style={{ left: Math.max(8, Math.min(ctx.x, window.innerWidth - 190)), top: Math.max(8, Math.min(ctx.y, window.innerHeight - 210)) }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void openPlaylist(ctx.p)
              setCtx(null)
            }}
            className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2"
          >
            Öffnen
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => startRename(ctx.p)}>Umbenennen</button>
          {editMode && (
            <button
              type="button"
            role="menuitem"
              onClick={() => {
                setExporting(ctx.p)
                setMode('copy')
                setCtx(null)
              }}
              className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2"
            >
              Exportieren…
            </button>
          )}
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void del(ctx.p)
              setCtx(null)
            }}
            className="w-full text-left px-2.5 py-1.5 rounded text-sm text-red-300 hover:bg-panel2"
          >
            Löschen
          </button>
        </div>
      )}

      {/* Export dialog */}
      {exporting && (
        <Modal title={`„${exporting.name}" exportieren`} dismissible={!busy} onClose={() => !busy && setExporting(null)} width={480}>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-dim">
              Exportiert alle {exporting.count} Medien (Videos, Bilder, Sounds) in einen von dir gewählten Ordner.
            </p>
            <label className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${mode === 'copy' ? 'border-accent bg-accent/5' : 'border-line'}`}>
              <input type="radio" name="mode" disabled={busy} checked={mode === 'copy'} onChange={() => setMode('copy')} className="mt-0.5 accent-accent" />
              <span>
                <span className="text-sm text-text font-medium">Kopieren (empfohlen)</span>
                <span className="block text-xs text-dim mt-0.5">Originale bleiben unverändert; die Clips werden zusätzlich in den Zielordner kopiert.</span>
              </span>
            </label>
            <label className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${mode === 'move' ? 'border-accent bg-accent/5' : 'border-line'}`}>
              <input type="radio" name="mode" disabled={busy} checked={mode === 'move'} onChange={() => setMode('move')} className="mt-0.5 accent-accent" />
              <span>
                <span className="text-sm text-text font-medium">Verschieben</span>
                <span className="block text-xs text-dim mt-0.5">Clips werden in den Zielordner verschoben. Sicher: erst kopieren + prüfen, Original erst danach entfernen – nie vorher.</span>
              </span>
            </label>

            {busy && progress ? (
              <div>
                <div className="flex justify-between text-xs text-dim mb-1">
                  <span>Exportiere… {progress.name}</span>
                  <span className="font-mono">{progress.done}/{progress.total}</span>
                </div>
                <div className="h-2 rounded-full bg-panel2 overflow-hidden">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-dim">
                🔒 Es wird niemals eine Datei gelöscht, bevor eine geprüfte Kopie existiert. Vorhandene
                Dateien im Zielordner werden nie überschrieben.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" disabled={busy} onClick={() => setExporting(null)} className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim disabled:opacity-50">
                Abbrechen
              </button>
              <button type="button" disabled={busy} onClick={() => void runExport()} className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-50">
                {busy ? 'Exportiere…' : 'Ordner wählen & exportieren'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
