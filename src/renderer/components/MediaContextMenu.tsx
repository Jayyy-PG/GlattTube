import { useEffect, useRef, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { useContextMenu } from '@/stores/contextMenu'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { MediaEditor } from '@/features/edit/MediaEditor'
import { DestPicker } from '@/features/edit/DestPicker'
import { PlaylistPicker } from '@/features/player/PlaylistPicker'
import { ShareDialog } from '@/features/player/ShareDialog'
import { TrimDialog } from '@/features/player/TrimDialog'
import { toast } from '@/stores/toast'
import { isAmbiguousMpeg } from '@shared/mpeg'

function MenuItem({
  onClick,
  danger,
  children
}: {
  onClick: () => void
  danger?: boolean
  children: React.ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`w-full text-left px-2.5 py-1.5 rounded text-sm hover:bg-panel2 ${
        danger ? 'text-red-300 hover:text-red-200' : 'text-text'
      }`}
    >
      {children}
    </button>
  )
}

type ModalKind = 'edit' | 'playlist' | 'share' | 'trim' | 'move' | 'copy' | null

/** Right-click menu — viewing actions in normal mode, real file actions in Edit Mode. */
export function MediaContextMenu(): JSX.Element | null {
  const menuRef = useRef<HTMLDivElement>(null)
  const api = window.api.session.bind()
  const { item, x, y, playlist, close } = useContextMenu()
  const likedOverride = useLibrary(s => item ? s.likedById[item.id] : undefined)
  const editMode = useUi((s) => s.editMode)
  const toggleLiked = useLibrary((s) => s.toggleLiked)
  const refresh = useLibrary((s) => s.refresh)
  const refreshCounts = useLibrary((s) => s.refreshCounts)
  const refreshCategories = useLibrary((s) => s.refreshCategories)
  const dropItem = useLibrary((s) => s.dropItem)
  const removeMedia = useLibrary((s) => s.removeMedia)
  const [modal, setModal] = useState<ModalKind>(null)
  const [target, setTarget] = useState<MediaItem | null>(null)

  useEffect(() => {
    if (!item) return
    const trigger = document.activeElement as HTMLElement | null
    const timer = requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus())
    const onClick = (): void => close()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('click', onClick)
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(timer)
      if (trigger?.isConnected) trigger.focus()
      window.removeEventListener('click', onClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [item, close])

  const openModal = (m: ModalKind): void => {
    setTarget(item)
    setModal(m)
    close()
  }

  const refreshAll = async (): Promise<void> => {
    if (!api.isCurrent()) return
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
  }

  const doFav = (): void => {
    if (item) void toggleLiked(item.id)
    close()
  }

  const doHide = (): void => {
    if (item) {
      const id = item.id
      void api.library.hideMedia(id).then(async () => {
        if (!api.isCurrent()) return
        dropItem(id) // local removal — no full library transfer for one file
        await refreshCounts()
        toast('Ausgeblendet — in den Einstellungen wieder einblendbar', 'success')
      })
    }
    close()
  }

  const doRemove = (): void => {
    if (item && confirm(`„${item.title}" aus der Mediathek entfernen?\n\nDie Datei bleibt auf der Festplatte erhalten.`)) {
      void removeMedia(item.id).then(() => {
        if (!api.isCurrent()) return
        toast('Aus der Mediathek entfernt', 'success')
      })
    }
    close()
  }

  const doRemoveFromPlaylist = (): void => {
    if (item && playlist) {
      void api.content.removeFromPlaylist(playlist.id, item.id).then(() => {
        if (!api.isCurrent()) return
        playlist.onChanged()
        toast(`Aus „${playlist.name}" entfernt`)
      })
    }
    close()
  }

  const doTrash = (): void => {
    if (item && confirm(`„${item.title}" in den Papierkorb verschieben?`)) {
      const id = item.id
      void api.fileops.trash(id).then(async (res) => {
        if (!api.isCurrent()) return
        if (res.ok) {
          await refreshAll()
          if (!api.isCurrent()) return
          toast('In den Papierkorb verschoben', 'success')
        } else toast(res.error || 'Löschen fehlgeschlagen', 'error')
      })
    }
    close()
  }

  const onPickDest = (dir: string): void => {
    const it = target
    const kind = modal
    setModal(null)
    if (!it) return
    const op = kind === 'move' ? api.fileops.move(it.id, dir) : api.fileops.copy(it.id, dir)
    void op.then(async (res) => {
        if (!api.isCurrent()) return
      if (res.ok) {
        await refreshAll()
        if (!api.isCurrent()) return
        if (res.partial) toast(res.error || 'Nur teilweise verschoben', 'error')
        else toast(kind === 'move' ? 'Verschoben' : 'Kopiert', 'success')
      } else toast(res.error || 'Fehlgeschlagen', 'error')
    })
  }

  return (
    <>
      {item && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Aktionen: ${item.title}`}
          onKeyDown={(e) => {
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
              e.preventDefault()
              buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
            }
          }}
          className="menu fixed z-[60] w-60 max-h-[calc(100vh-24px)] overflow-y-auto p-1"
          style={{
            left: Math.max(8, Math.min(x, window.innerWidth - 248)),
            top: Math.max(8, Math.min(y, window.innerHeight - (editMode ? 360 : playlist ? 260 : 230)))
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {isAmbiguousMpeg(item.path) && (['sound', 'video', null] as const).map(type =>
            <MenuItem key={type ?? 'auto'} onClick={() => {
              const id = item.id
              close()
              void api.content.setMpegType(id, type).then(async () => {
                if (!api.isCurrent()) return
                await refreshAll()
                playlist?.onChanged()
              }).catch(() => {
                if (api.isCurrent()) {
                  void refreshAll()
                  toast('Die Medienzuordnung konnte nicht abgeschlossen werden.', 'error')
                }
              })
            }}>{type === 'sound' ? 'Als Audio einordnen' : type === 'video' ? 'Als Video einordnen' : 'Medientyp erneut prüfen'}</MenuItem>
          )}
          {editMode ? (
            <>
              <MenuItem onClick={() => openModal('edit')}>Bearbeiten (Name / Kategorie / Tags)</MenuItem>
              <MenuItem onClick={() => openModal('move')}>Verschieben…</MenuItem>
              <MenuItem onClick={() => openModal('copy')}>Kopieren…</MenuItem>
              {item.type === 'video' && <MenuItem onClick={() => openModal('trim')}>Zuschneiden</MenuItem>}
              {item.type === 'video' && <MenuItem onClick={() => openModal('share')}>Teilen…</MenuItem>}
              <MenuItem onClick={doFav}>{(likedOverride ?? item.liked) ? 'Favorit entfernen' : 'Als Favorit'}</MenuItem>
              <div className="my-1 border-t border-line" />
              <MenuItem danger onClick={doTrash}>
                Löschen (Papierkorb)
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem onClick={doFav}>{(likedOverride ?? item.liked) ? 'Favorit entfernen' : 'Als Favorit'}</MenuItem>
              <MenuItem onClick={() => openModal('playlist')}>Zu Playlist hinzufügen</MenuItem>
              {playlist && (
                <>
                  <div className="my-1 border-t border-line" />
                  <MenuItem onClick={doRemoveFromPlaylist}>Aus dieser Playlist entfernen</MenuItem>
                </>
              )}
              <div className="my-1 border-t border-line" />
              <MenuItem onClick={doHide}>Ausblenden</MenuItem>
              <MenuItem danger onClick={doRemove}>
                Aus Mediathek entfernen
              </MenuItem>
            </>
          )}
        </div>
      )}

      {modal === 'edit' && target && <MediaEditor item={target} onClose={() => setModal(null)} />}
      {modal === 'playlist' && target && <PlaylistPicker item={target} onClose={() => setModal(null)} />}
      {modal === 'share' && target && <ShareDialog item={target} onClose={() => setModal(null)} />}
      {modal === 'trim' && target && <TrimDialog item={target} onClose={() => setModal(null)} />}
      {(modal === 'move' || modal === 'copy') && target && (
        <DestPicker mode={modal} count={1} onPick={onPickDest} onClose={() => setModal(null)} />
      )}
    </>
  )
}
