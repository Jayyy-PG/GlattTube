import { hasOpenDialog, ownsArrowKeys, useDialogLayer } from '@/components/dialogFocus'
import { useEffect, useMemo, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { usePlayer, visualCandidate } from '@/stores/player'
import { useCloud } from '@/stores/cloud'
import { fileUrl } from '@/lib/url'

function NavBtn({
  dir,
  onClick,
  disabled
}: {
  dir: 'left' | 'right'
  onClick: () => void
  disabled: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={dir === 'left' ? 'Vorheriges' : 'Nächstes'}
      className={`absolute top-1/2 -translate-y-1/2 ${
        dir === 'left' ? 'left-4' : 'right-4'
      } z-10 w-11 h-11 grid place-items-center rounded-full bg-panel/80 border border-line text-text disabled:opacity-30 hover:enabled:border-accent/60`}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {dir === 'left' ? <polyline points="15 18 9 12 15 6" /> : <polyline points="9 18 15 12 9 6" />}
      </svg>
    </button>
  )
}

export function ImageViewer(): JSX.Element | null {
  const open = usePlayer((s) => s.open)
  const queue = usePlayer((s) => s.queue)
  const index = usePlayer((s) => s.index)
  const cloud = usePlayer((s) => s.cloud)
  const source = usePlayer(s => s.paginatedSource)
  const paginated = usePlayer(s => s.paginated)
  const libraryHasMore = useLibrary(s => s.hasMore)
  const hasPrevious = useMemo(() => queue.some((entry, i) => i < index && visualCandidate(entry)) || !!(source && source.offset > 0), [queue, index, source])
  const hasNext = useMemo(() => queue.some((entry, i) => i > index && visualCandidate(entry)) || !!(source && source.offset + queue.length < source.totalCount) || (paginated && libraryHasMore), [queue, index, source, paginated, libraryHasMore])
  const close = usePlayer((s) => s.close)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const myMarked = useCloud((s) => s.myMarked)
  const toggleMark = useCloud((s) => s.toggleMark)

  const item: MediaItem | null = open && index >= 0 ? queue[index] ?? null : null
  const [failed, setFailed] = useState(false)

  useEffect(() => setFailed(false), [item?.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!open || item?.type !== 'image' || e.defaultPrevented || hasOpenDialog()) return
      if (ownsArrowKeys(e.target)) return
      if (e.key === 'ArrowRight') { e.preventDefault(); next() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prev() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, item?.type, close, next, prev])

  const { ref: overlayRef, dismiss: dismissOverlay } = useDialogLayer({ enabled: !!item && item.type === 'image', priority: 0, onClose: close })

  if (!item || item.type !== 'image') return null

  return (
    <div ref={overlayRef} role="dialog" aria-modal="true" aria-label="Bildbetrachter" tabIndex={-1} className="fixed inset-0 z-[65] bg-bg flex flex-col" onClick={(e) => e.target === e.currentTarget && dismissOverlay()}>
      <div className="flex items-center gap-3 px-4 py-3 shrink-0 flex-wrap border-b border-line bg-panel">
        <div className="text-sm text-text font-semibold truncate flex-1 min-w-[180px]">{item.title}</div>
        {cloud && (
          <button
            type="button"
            aria-pressed={myMarked.has(item.path)}
            onClick={() => void toggleMark(item)}
            className={`px-3 py-1.5 rounded-md text-sm border flex items-center gap-1.5 ${
              myMarked.has(item.path) ? 'bg-accent text-on-accent border-accent' : 'bg-panel2 border-line text-text hover:border-accent/50'
            }`}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill={myMarked.has(item.path) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2"><polygon points="12 2 15 9 22 9.3 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.3 9 9 12 2" /></svg>
            {myMarked.has(item.path) ? 'Markierung entfernen' : 'Markieren'}
          </button>
        )}
        <button type="button" onClick={() => void window.api.shell.openFile(item.path)} className="btn btn-secondary">Öffnen</button>
        <button type="button" onClick={() => void window.api.shell.openWithNative(item.path)} className="btn btn-secondary">Öffnen in…</button>
        <button type="button" onClick={() => void window.api.shell.showInFolder(item.path)} className="btn btn-secondary">Im Explorer</button>
        <button type="button" onClick={close} aria-label="Schliessen" className="w-9 h-9 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">✕</button>
      </div>

      <div className="relative flex-1 min-h-0 flex items-center justify-center px-16 py-4" onClick={(e) => e.target === e.currentTarget && dismissOverlay()}>
        <NavBtn dir="left" onClick={prev} disabled={!hasPrevious} />
        {failed ? (
          <div className="flex flex-col items-center gap-3 text-center max-w-sm">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-red-300" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
            <div className="text-text font-medium">Dieses Bild kann nicht angezeigt werden</div>
            <div className="text-sm text-dim">Das Format wird nicht unterstützt oder die Datei ist beschädigt.</div>
            <button type="button" onClick={() => void window.api.shell.openWithNative(item.path)} className="mt-1 btn btn-primary">Extern öffnen</button>
          </div>
        ) : (
          <img
            src={fileUrl(item.path)}
            alt={item.title}
            onError={() => setFailed(true)}
            className="max-h-full max-w-full w-auto h-auto object-contain rounded-lg"
          />
        )}
        <NavBtn dir="right" onClick={next} disabled={!hasNext} />
      </div>
    </div>
  )
}
