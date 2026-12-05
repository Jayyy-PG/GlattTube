import { useEffect, useState } from 'react'
import { usePopupMenu } from './usePopupMenu'

interface Props {
  sinkId: string
  onPick: (deviceId: string) => void
  /** Render direction for the dropdown. */
  up?: boolean
}

/** Speaker button with a dropdown of audio output devices (setSinkId). */
export function AudioOutputMenu({ sinkId, onPick, up }: Props): JSX.Element {
  const popup = usePopupMenu()
  const { open, setOpen } = popup
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])

  useEffect(() => {
    if (!open) return
    let alive = true
    void navigator.mediaDevices.enumerateDevices()
      .then(all => { if (alive) setDevices(all.filter(device => device.kind === 'audiooutput')) })
      .catch(() => { if (alive) setDevices([]) })
    return () => { alive = false }
  }, [open])

  const pick = (id: string): void => {
    onPick(id)
    popup.close()
  }

  return (
    <div className="relative" ref={popup.ref} data-popup-open={open} onKeyDown={popup.onKeyDown} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false) }}>
      <button
        type="button"
        ref={popup.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={popup.id}
        onClick={() => setOpen((o) => !o)}
        title="Audioausgabe"
        aria-label="Audioausgabe wählen"
        className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </svg>
      </button>
      {open && (
        <div
          ref={popup.menu} id={popup.id} role="menu" aria-label="Audioausgabe"
          className={`absolute right-0 ${up ? 'bottom-10' : 'top-10'} z-[80] w-60 max-h-72 overflow-auto bg-panel border border-line rounded-lg shadow-2xl p-1`}
        >
          <div className="px-2 py-1 text-[11px] uppercase tracking-wide text-dim">Ausgabegerät</div>
          <button
            type="button"
            role="menuitemradio" aria-checked={sinkId === ''} tabIndex={-1}
            onClick={() => pick('')}
            className={`w-full text-left px-3 py-2 rounded-md text-sm truncate ${sinkId === '' ? 'text-accent' : 'text-text hover:bg-panel2'}`}
          >
            Systemstandard
          </button>
          {devices.map((d) => (
            <button
              key={d.deviceId}
              role="menuitemradio" aria-checked={sinkId === d.deviceId} tabIndex={-1}
              type="button"
              onClick={() => pick(d.deviceId)}
              className={`w-full text-left px-3 py-2 rounded-md text-sm truncate ${
                sinkId === d.deviceId ? 'text-accent' : 'text-text hover:bg-panel2'
              }`}
              title={d.label || d.deviceId}
            >
              {d.label || 'Audiogerät'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
