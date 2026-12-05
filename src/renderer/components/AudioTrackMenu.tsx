import { useEffect, useState } from 'react'
import { usePopupMenu } from './usePopupMenu'
import type { AudioTrackInfo } from '@shared/types'

interface Props {
  path: string
  currentOrdinal: number
  onPick: (ordinal: number) => void
}

/** Lists the embedded audio tracks of a video (probed via ffmpeg) and switches between them. */
export function AudioTrackMenu({ path, currentOrdinal, onPick }: Props): JSX.Element | null {
  const popup = usePopupMenu()
  const { open, setOpen } = popup
  const [tracks, setTracks] = useState<AudioTrackInfo[]>([])
  const [loaded, setLoaded] = useState(false)

  // Probe once per file so the icon can hide when there's nothing to switch.
  useEffect(() => {
    let alive = true
    const api = window.api.session.bind()
    setLoaded(false)
    void api.mediaOps.audioTracks(path).then((t) => {
      if (alive && api.isCurrent()) {
        setTracks(t)
        setLoaded(true)
      }
    }).catch(() => { if (alive && api.isCurrent()) setLoaded(true) })
    return () => {
      alive = false
    }
  }, [path])

  // Only worth showing when there's a real choice.
  if (!loaded || tracks.length <= 1) return null

  return (
    <div className="relative" ref={popup.ref} data-popup-open={open} onKeyDown={popup.onKeyDown} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false) }}>
      <button
        type="button"
        ref={popup.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={popup.id}
        onClick={() => setOpen((o) => !o)}
        title="Audiospur"
        aria-label="Audiospur wählen"
        className="w-9 h-9 grid place-items-center rounded-md bg-black/45 text-white hover:bg-black/70"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
        </svg>
      </button>
      {open && (
        <div ref={popup.menu} id={popup.id} role="menu" aria-label="Audiospur" className="absolute right-0 top-11 z-[80] w-60 max-h-72 overflow-auto bg-panel border border-line rounded-lg shadow-2xl p-1">
          <div className="px-2 py-1 text-[11px] uppercase tracking-wide text-dim">Audiospur</div>
          {tracks.map((t) => (
            <button
              key={t.ordinal}
              role="menuitemradio"
              aria-checked={t.ordinal === currentOrdinal}
              tabIndex={-1}
              type="button"
              onClick={() => {
                onPick(t.ordinal)
                popup.close()
              }}
              className={`w-full text-left px-3 py-2 rounded-md text-sm truncate ${
                t.ordinal === currentOrdinal ? 'text-accent' : 'text-text hover:bg-panel2'
              }`}
              title={t.label || `Spur ${t.ordinal + 1}`}
            >
              <span className="text-dim font-mono mr-1.5">{t.ordinal + 1}.</span>
              {t.label || `Spur ${t.ordinal + 1}`}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
