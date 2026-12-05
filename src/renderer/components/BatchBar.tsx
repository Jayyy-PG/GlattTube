import { useEffect, useState } from 'react'
import type { PlaylistSummary } from '@shared/types'
import { useBatch } from '@/stores/batch'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { Modal } from './Modal'
import { DestPicker } from '@/features/edit/DestPicker'
import { toast } from '@/stores/toast'
import { fileOpSummary } from '@/lib/exportSummary'
import { runInProfile } from '@/lib/profileBatch'

export function BatchBar(): JSX.Element | null {
  const api = window.api.session.bind()
  const { active, selected, selectAll, clear, exit } = useBatch()
  const items = useLibrary((s) => s.items)
  const editMode = useUi((s) => s.editMode)
  const refresh = useLibrary((s) => s.refresh)
  const refreshCounts = useLibrary((s) => s.refreshCounts)
  const refreshCategories = useLibrary((s) => s.refreshCategories)

  const [catModal, setCatModal] = useState(false)
  const [plModal, setPlModal] = useState(false)
  const [catName, setCatName] = useState('')
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([])
  const [newPl, setNewPl] = useState('')
  const [destMode, setDestMode] = useState<'move' | 'copy' | null>(null)

  useEffect(() => {
    if (plModal) void api.content.playlists().then(setPlaylists)
  }, [plModal])

  if (!active) return null
  const ids = [...selected]
  /** Told when a batch stopped because the profile changed mid-way (see runInProfile). */
  const abortedNote = (done: number): void =>
    toast(`Profilwechsel – Aktion nach ${done} von ${ids.length} abgebrochen`, 'error')

  const applyCategory = async (): Promise<void> => {
    const c = catName.trim()
    if (!c) return
    const run = await runInProfile(ids, (id) => api.library.setCategory(id, c))
    if (!api.isCurrent()) return
    setCatModal(false)
    setCatName('')
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
    if (run.aborted) abortedNote(run.results.length)
    else toast(`${ids.length} Kategorie geändert zu „${c}"`)
    if (!api.isCurrent()) return
    exit()
  }

  const addToPlaylist = async (pid: string, name: string): Promise<void> => {
    const run = await runInProfile(ids, (id) => api.content.addToPlaylist(pid, id))
    if (!api.isCurrent()) return
    setPlModal(false)
    if (run.aborted) abortedNote(run.results.length)
    else toast(`${ids.length} zu „${name}" hinzugefügt`)
    if (!api.isCurrent()) return
    exit()
  }

  const createAndAdd = async (): Promise<void> => {
    const n = newPl.trim()
    if (!n) return
    const pl = await api.content.createPlaylist(n)
    if (!api.isCurrent()) return
    await addToPlaylist(pl.id, n)
    setNewPl('')
  }

  const removeSelected = async (): Promise<void> => {
    if (!confirm(`${ids.length} Medien aus der Bibliothek entfernen?`)) return
    const run = await runInProfile(ids, (id) => api.library.remove(id))
    if (!api.isCurrent()) return
    exit()
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
    if (run.aborted) abortedNote(run.results.length)
    else toast(`${ids.length} entfernt`)
  }

  const trashSelected = async (): Promise<void> => {
    if (!confirm(`${ids.length} Dateien in den Papierkorb verschieben?`)) return
    const run = await runInProfile(ids, (id) => api.fileops.trash(id))
    const ok = run.results.filter((r) => r.ok).length
    if (!api.isCurrent()) return
    exit()
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
    if (run.aborted) abortedNote(run.results.length)
    else toast(`${ok} in den Papierkorb verschoben`, 'success')
  }

  const onPickDest = async (dir: string): Promise<void> => {
    const mode = destMode
    setDestMode(null)
    const run = await runInProfile(ids, (id) =>
      mode === 'move' ? api.fileops.move(id, dir) : api.fileops.copy(id, dir)
    )
    if (!api.isCurrent()) return
    exit()
    if (run.aborted) abortedNote(run.results.length)
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
    if (run.aborted || !api.isCurrent()) return
    const summary = fileOpSummary(run.results, mode ?? 'copy')
    toast(summary.text, summary.ok ? 'success' : 'error')
  }

  const btn = 'px-3 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-accent/50 disabled:opacity-40'
  const field = 'w-full bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent'

  return (
    <>
      <div className="shrink-0 flex items-center flex-wrap gap-2 px-5 py-2 bg-panel border-t border-line">
        <span className="text-sm text-text font-medium">{ids.length} ausgewählt</span>
        <div className="w-px h-5 bg-line mx-1" />
        <button type="button" className={btn} onClick={() => selectAll(items.map((i) => i.id))}>Geladene auswählen ({items.length})</button>
        <button type="button" className={btn} onClick={clear}>Keine</button>
        <div className="flex-1" />
        <button type="button" className={btn} disabled={!ids.length} onClick={() => setCatModal(true)}>Kategorie ändern</button>
        <button type="button" className={btn} disabled={!ids.length} onClick={() => setPlModal(true)}>Zur Playlist</button>
        {editMode && (
          <>
            <button type="button" className={btn} disabled={!ids.length} onClick={() => setDestMode('move')}>Verschieben…</button>
            <button type="button" className={btn} disabled={!ids.length} onClick={() => setDestMode('copy')}>Kopieren…</button>
            <button
              type="button"
              disabled={!ids.length}
              onClick={() => void trashSelected()}
              className="px-3 py-1.5 rounded-md text-sm font-medium bg-red-600 text-white border border-red-600 hover:bg-red-500 disabled:opacity-40"
            >
              Löschen (Papierkorb)
            </button>
          </>
        )}
        {!editMode && (
          <button
            type="button"
            disabled={!ids.length}
            onClick={() => void removeSelected()}
            className="px-3 py-1.5 rounded-md text-sm bg-panel2 border border-line text-red-300 hover:border-red-500/50 disabled:opacity-40"
          >
            Aus Mediathek entfernen
          </button>
        )}
        <div className="w-px h-5 bg-line mx-1" />
        <button type="button" onClick={exit} aria-label="Batch beenden" className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">✕</button>
      </div>

      {catModal && (
        <Modal title="Kategorie ändern" dirty={!!catName.trim()} onClose={() => setCatModal(false)} width={400}>
          <div className="flex flex-col gap-3">
            <input
              autoFocus
              className={field}
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void applyCategory()}
              placeholder="Kategorie-Name"
            />
            <div className="flex justify-end gap-2">
              <button type="button" className={btn} onClick={() => setCatModal(false)}>Abbrechen</button>
              <button type="button" className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover" onClick={() => void applyCategory()}>Übernehmen</button>
            </div>
          </div>
        </Modal>
      )}

      {destMode && (
        <DestPicker mode={destMode} count={ids.length} onPick={(dir) => void onPickDest(dir)} onClose={() => setDestMode(null)} />
      )}

      {plModal && (
        <Modal title="Zu Playlist hinzufügen" dirty={!!newPl.trim()} onClose={() => setPlModal(false)} width={420}>
          <div className="flex flex-col gap-3">
            <div className="flex gap-2">
              <input className={field} value={newPl} onChange={(e) => setNewPl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void createAndAdd()} placeholder="Neue Playlist…" />
              <button type="button" className="px-3 py-2 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover" onClick={() => void createAndAdd()}>Erstellen</button>
            </div>
            {playlists.length > 0 && (
              <div className="flex flex-col gap-1 max-h-72 overflow-auto">
                {playlists.map((p) => (
                  <button key={p.id} type="button" onClick={() => void addToPlaylist(p.id, p.name)} className="flex items-center justify-between px-3 py-2 rounded-md text-sm text-text bg-panel2 border border-line hover:border-accent">
                    <span className="truncate">{p.name}</span>
                    <span className="text-xs text-dim font-mono shrink-0 ml-2">{p.count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
