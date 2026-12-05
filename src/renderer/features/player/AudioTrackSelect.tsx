import { useState } from 'react'
import type { AudioTrackInfo } from '@shared/types'
import { Modal } from '@/components/Modal'

interface Props {
  tracks: AudioTrackInfo[]
  /** Called with the chosen audio-stream ordinals (0-based). */
  onConfirm: (ordinals: number[]) => void
  onClose: () => void
  /** Label of the confirm button, e.g. "Zuschneiden" / "Komprimieren". */
  actionLabel: string
}

/** Lets the user pick which audio tracks to keep in an exported/processed clip. */
export function AudioTrackSelect({ tracks, onConfirm, onClose, actionLabel }: Props): JSX.Element {
  const [sel, setSel] = useState<Set<number>>(() => new Set(tracks.map((t) => t.ordinal)))
  const allOn = sel.size === tracks.length

  const toggle = (ord: number): void => {
    setSel((prev) => {
      const next = new Set(prev)
      next.has(ord) ? next.delete(ord) : next.add(ord)
      return next
    })
  }

  const label = (t: AudioTrackInfo): string => t.label || `Spur ${t.ordinal + 1}`

  return (
    <Modal title="Audiospuren wählen" onClose={onClose} width={460}>
      <div className="flex flex-col gap-3">
        <p className="text-xs text-dim">
          Welche Tonspuren sollen im Ergebnis behalten werden? Standard ist das Original mit allen
          Spuren.
        </p>

        <button
          type="button"
          aria-pressed={allOn}
          onClick={() => setSel(allOn ? new Set() : new Set(tracks.map((t) => t.ordinal)))}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm ${
            allOn ? 'border-accent bg-accent/10 text-text' : 'border-line text-dim hover:text-text'
          }`}
        >
          <span className={`w-4 h-4 rounded grid place-items-center border ${allOn ? 'bg-accent border-accent text-on-accent' : 'border-line'}`}>
            {allOn && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>}
          </span>
          Original – alle Spuren
        </button>

        <div className="flex flex-col gap-1">
          {tracks.map((t) => {
            const on = sel.has(t.ordinal)
            return (
              <label key={t.ordinal} className="flex items-center gap-2 px-3 py-2 rounded-md hover:bg-panel2 cursor-pointer">
                <input type="checkbox" checked={on} onChange={() => toggle(t.ordinal)} className="w-4 h-4 accent-accent shrink-0" />
                <span className="text-dim font-mono text-xs">{t.ordinal + 1}.</span>
                <span className="text-sm text-text truncate">{label(t)}</span>
              </label>
            )
          })}
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn btn-secondary">
            Abbrechen
          </button>
          <button
            type="button"
            disabled={sel.size === 0}
            onClick={() => onConfirm([...sel].sort((a, b) => a - b))}
            className="btn btn-primary"
          >
            {actionLabel}
          </button>
        </div>
      </div>
    </Modal>
  )
}
