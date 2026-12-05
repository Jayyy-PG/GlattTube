import { useEffect, useRef, useState } from 'react'
import type { FolderNewEvent } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { toast } from '@/stores/toast'

function rootName(path: string): string {
  const p = path.replace(/[\\/]+$/, '')
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i < 0 ? p : p.slice(i + 1)
}

/**
 * Small, non-blocking corner notice when a new subfolder appears. It sits in
 * the bottom-right and never forces the user to react — it can just be dismissed.
 */
export function NewFolderPrompt(): JSX.Element | null {
  const [queue, setQueue] = useState<FolderNewEvent[]>([])
  const seen = useRef(new Set<string>())
  const bump = useLibrary((s) => s.bump)
  const refresh = useLibrary((s) => s.refresh)
  const refreshCounts = useLibrary((s) => s.refreshCounts)
  const refreshCategories = useLibrary((s) => s.refreshCategories)

  useEffect(() => {
    window.api.onFolderNew((ev) => {
      if (!window.api.session.isCurrent(ev.context)) return
      const key = `${ev.root} ${ev.category}`
      if (seen.current.has(key)) return
      seen.current.add(key)
      setQueue((q) => [...q, ev])
      void refreshCounts()
      void refreshCategories()
      void refresh()
      bump()
    })
  }, [bump, refresh, refreshCounts, refreshCategories])

  const cur = queue[0]
  if (!cur || !window.api.session.isCurrent(cur.context)) return null

  const dequeue = (): void => setQueue((q) => q.slice(1))

  const hide = async (): Promise<void> => {
    const api = window.api.session.bind(cur.context)
    if (!api.isCurrent()) return
    await api.library.setHidden(cur.root, cur.category, true)
    if (!api.isCurrent()) return
    bump()
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
    toast(`„${cur.category}" ausgeblendet`)
    dequeue()
  }

  return (
    <div className="fixed bottom-4 right-4 z-[55] w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
      <div className="pointer-events-auto rounded-lg border border-line bg-panel shadow-2xl p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-text">
            <span className="grid place-items-center w-6 h-6 rounded-md bg-accent/15 text-accent shrink-0">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
            </span>
            Neuer Ordner erkannt
          </div>
          <button type="button" onClick={dequeue} aria-label="Schliessen" className="text-dim hover:text-text shrink-0">
            ✕
          </button>
        </div>
        <p className="text-xs text-dim mt-1.5 leading-snug">
          In <b className="text-text">{rootName(cur.root)}</b> wurde <b className="text-text">„{cur.category}"</b>{' '}
          hinzugefügt und ist bereits sichtbar.
        </p>
        <div className="flex items-center justify-end gap-2 mt-2">
          {queue.length > 1 && (
            <span className="mr-auto text-[10px] text-dim">+{queue.length - 1} weitere</span>
          )}
          <button
            type="button"
            onClick={() => void hide()}
            className="px-2.5 py-1 rounded-md text-xs bg-panel2 border border-line text-dim hover:text-red-300 hover:border-red-500/40"
          >
            Ausblenden
          </button>
          <button
            type="button"
            onClick={dequeue}
            className="px-2.5 py-1 rounded-md text-xs font-medium bg-accent/90 text-on-accent hover:bg-accent"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  )
}
