import { useEffect, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { MediaGrid } from '@/components/MediaGrid'
import { openMedia } from '@/lib/open'
import { toast } from '@/stores/toast'

export function HistoryView(): JSX.Element {
  const api = window.api.session.bind()
  const [items, setItems] = useState<MediaItem[]>([])
  const [loading, setLoading] = useState(true)

  const load = (): void => {
    setLoading(true)
    void api.content.history().then((h) => {
      if (!api.isCurrent()) return
      setItems(h)
      setLoading(false)
    })
  }
  useEffect(load, [])

  const clear = async (): Promise<void> => {
    if (!confirm('Wiedergabeverlauf löschen? Die Mediendateien bleiben erhalten.')) return
    await api.content.clearHistory()
    if (!api.isCurrent()) return
    setItems([])
    toast('Verlauf gelöscht')
  }

  if (loading) return <div className="h-full grid place-items-center text-dim">Lädt…</div>
  if (items.length === 0)
    return (
      <div className="h-full grid place-items-center text-center text-dim">
        <div>
          <div className="text-base mb-1">Verlauf ist leer</div>
          <div className="text-sm opacity-70">Abgespielte Medien erscheinen hier.</div>
        </div>
      </div>
    )

  return (
    <div className="h-full flex flex-col">
      <div className="flex justify-end px-5 py-2 border-b border-line">
        <button
          type="button"
          onClick={() => void clear()}
          className="px-3 py-1.5 rounded-md text-sm text-text bg-panel2 border border-line hover:border-red-500/50 hover:text-red-300"
        >
          Verlauf löschen
        </button>
      </div>
      <div className="flex-1 min-h-0">
        <MediaGrid items={items} onOpen={(it) => openMedia(it, items)} />
      </div>
    </div>
  )
}
