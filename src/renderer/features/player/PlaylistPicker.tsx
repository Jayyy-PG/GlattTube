import { useEffect, useState } from 'react'
import type { MediaItem, PlaylistSummary } from '@shared/types'
import { Modal } from '@/components/Modal'
import { toast } from '@/stores/toast'

interface Props {
  item: MediaItem
  onClose: () => void
}

export function PlaylistPicker({ item, onClose }: Props): JSX.Element {
  const api = window.api.session.bind()
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const requestClose = (): void => { if (!busy && (!name.trim() || confirm('Ungespeicherten Playlistnamen verwerfen?'))) onClose() }

  const load = (): void => {
    void api.content.playlists().then(value => { if (api.isCurrent()) setPlaylists(value) }).catch(() => undefined)
  }
  useEffect(load, [])

  const addTo = async (pid: string, pname: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await api.content.addToPlaylist(pid, item.id)
      if (!api.isCurrent()) return
      toast(`Zu „${pname}“ hinzugefügt`); onClose()
    } catch (error) { if (api.isCurrent()) toast(String(error), 'error') }
    finally { if (api.isCurrent()) setBusy(false) }
  }
  const createAndAdd = async (): Promise<void> => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    try {
      const pl = await api.content.createPlaylist(n)
      if (!api.isCurrent()) return
      await api.content.addToPlaylist(pl.id, item.id)
      if (!api.isCurrent()) return
      toast(`Playlist „${n}“ erstellt`); onClose()
    } catch (error) { if (api.isCurrent()) toast(String(error), 'error') }
    finally { if (api.isCurrent()) setBusy(false) }
  }

  return (
    <Modal title="Zu Playlist hinzufügen" onClose={requestClose} dismissible={!busy} width={420}>
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <input
            aria-label="Name der neuen Playlist"
            disabled={busy}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void createAndAdd()}
            placeholder="Neue Playlist…"
            className="flex-1 bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent"
          />
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void createAndAdd()}
            className="btn btn-primary"
          >
            Erstellen
          </button>
        </div>

        {playlists.length > 0 && (
          <div className="flex flex-col gap-1 max-h-72 overflow-auto">
            {playlists.map((p) => (
              <button
                key={p.id}
                disabled={busy}
                type="button"
                onClick={() => void addTo(p.id, p.name)}
                className="flex items-center justify-between px-3 py-2 rounded-md text-sm text-text bg-panel2 border border-line hover:border-accent"
              >
                <span className="truncate">{p.name}</span>
                <span className="text-xs text-dim font-mono shrink-0 ml-2">{p.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
