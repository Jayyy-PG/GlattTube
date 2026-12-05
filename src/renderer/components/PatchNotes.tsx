import { useEffect, useState } from 'react'
import { CHANGELOG } from '@/lib/changelog'

const KEY = 'gt.lastVersion'

/** Shows a one-time "what's new" screen on the first launch after an update. */
export function PatchNotes(): JSX.Element | null {
  const [info, setInfo] = useState<{ version: string; items: string[] } | null>(null)

  useEffect(() => {
    void window.api.app.version().then((v) => {
      const last = localStorage.getItem(KEY)
      // First launch: remember the version without opening an overlay.
      // The optional tutorial remains available in Settings.
      if (last === null) {
        localStorage.setItem(KEY, v)
        return
      }
      if (last !== v) {
        const entry = CHANGELOG[v]
        if (entry) setInfo({ version: v, items: entry.items })
        localStorage.setItem(KEY, v)
      }
    })
  }, [])

  if (!info) return null

  return (
    <div
      className="fixed inset-0 z-[90] grid place-items-center bg-black/70 p-6"
      onClick={(e) => e.target === e.currentTarget && setInfo(null)}
    >
      <div className="w-full max-w-lg max-h-[85vh] flex flex-col bg-panel border border-line rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-6 py-5 border-b border-line shrink-0">
          <div>
            <div className="text-xs uppercase tracking-wide text-dim mb-1">Neu in dieser Version</div>
            <div className="text-2xl font-extrabold tracking-tight">
              Glatt<span className="text-accent">Tube</span>
              <span className="ml-2 text-accent font-mono text-lg">{info.version}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setInfo(null)}
            aria-label="Schliessen"
            className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2 shrink-0"
          >
            ✕
          </button>
        </div>
        <ul className="px-6 py-5 flex flex-col gap-3 overflow-auto">
          {info.items.map((it, i) => (
            <li key={i} className="flex items-start gap-3 text-sm text-text">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
              <span>{it}</span>
            </li>
          ))}
        </ul>
        <div className="px-6 py-4 border-t border-line flex justify-end shrink-0">
          <button
            type="button"
            onClick={() => setInfo(null)}
            className="px-4 py-2 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover"
          >
            Los geht's
          </button>
        </div>
      </div>
    </div>
  )
}
