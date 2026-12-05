import { useEffect, useRef, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { useBatch } from '@/stores/batch'
import { useAudio } from '@/stores/audio'
import { useContextMenu } from '@/stores/contextMenu'
import { useVirtualGrid } from '@/lib/useVirtualGrid'
import { fmtDateTime, fmtDur } from '@/lib/format'

function CoverTile(): JSX.Element {
  return (
    <div
      className="w-10 h-10 rounded grid place-items-center shrink-0"
      style={{ background: 'var(--color-panel2, #1d222a)' }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e8edf2" strokeWidth="1.7">
        <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
      </svg>
    </div>
  )
}

const ROW_H = 52

interface Props {
  items: MediaItem[]
  /** True total row count for a paginated source — defaults to items.length. */
  totalCount?: number
  onNeedMore?: (nearIndex: number) => void
}

/**
 * Row-virtualized sound list: reuses useVirtualGrid forced to a single column
 * (minColWidth larger than any real container width always yields exactly one
 * column) rather than a second, parallel windowing implementation. A large
 * sound library therefore keeps a bounded DOM node count exactly like the
 * video/image grid, instead of one real <tr> per loaded row.
 */
export function SoundList({ items, totalCount, onNeedMore }: Props): JSX.Element {
  const batchActive = useBatch(s => s.active)
  const selected = useBatch(s => s.selected)
  const toggleSelection = useBatch(s => s.toggle)
  const current = useAudio((s) => s.current)
  const playing = useAudio((s) => s.playing)
  const playList = useAudio((s) => s.playList)
  const toggle = useAudio((s) => s.toggle)
  const openCtx = useContextMenu((s) => s.open)
  const [durations, setDurations] = useState<Record<string, number | null>>({})
  const scrollRef = useRef<HTMLDivElement>(null)

  const itemCount = totalCount ?? items.length
  const { cells, totalHeight } = useVirtualGrid(scrollRef, {
    itemCount,
    minColWidth: 1_000_000,
    gap: 0,
    infoHeight: ROW_H,
    aspect: 0,
    overscanRows: 6
  })

  const lastIndex = cells.length ? cells[cells.length - 1].index : -1
  useEffect(() => {
    if (!onNeedMore) return
    if (lastIndex >= items.length && items.length < itemCount) onNeedMore(lastIndex)
  }, [lastIndex, items.length, itemCount, onNeedMore])

  // Lazily fill in durations for the currently visible rows only — not the
  // whole (potentially huge) loaded list.
  useEffect(() => {
    let alive = true
    const visible = cells.map((c) => items[c.index]).filter((i): i is MediaItem => !!i)
    const missing = visible.filter((i) => i.durationSecs == null && !(i.id in durations))
    missing.forEach((i) => {
      void window.api.content.ensureDuration(i.id, i.path).then((d) => {
        if (alive) setDurations((prev) => ({ ...prev, [i.id]: d }))
      })
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cells, items])

  const durOf = (i: MediaItem): number | null => i.durationSecs ?? durations[i.id] ?? null

  if (itemCount === 0)
    return (
      <div className="h-full grid place-items-center text-center text-dim">
        <div>
          <div className="text-base mb-1">Noch keine Sounds</div>
          <div className="text-sm opacity-70">Füge einen Ordner mit Audiodateien hinzu.</div>
        </div>
      </div>
    )

  return (
    <div ref={scrollRef} className="h-full overflow-auto">
      <div className="grid grid-cols-[32px_minmax(0,1fr)_56px] xl:grid-cols-[32px_minmax(0,1fr)_140px_160px_56px] gap-2 px-3 py-2 text-dim text-xs border-b border-line sticky top-0 bg-bg z-10">
        <span className="text-right">#</span>
        <span>Titel</span>
        <span className="hidden xl:inline">Kategorie</span>
        <span className="hidden xl:inline">Hinzugefügt</span>
        <span className="text-right">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="inline"><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 16 14" /></svg>
        </span>
      </div>
      <div className="relative" style={{ height: totalHeight }}>
        {cells.map((cell) => {
          const item = items[cell.index]
          if (!item) {
            return (
              <div
                key={`pending:${cell.index}`}
                className="absolute left-0 right-0 animate-pulse bg-panel/40"
                style={{ transform: `translateY(${cell.y}px)`, height: ROW_H }}
              />
            )
          }
          const active = current?.id === item.id
          return (
            <div
              key={item.id}
              data-media-id={item.id}
              role="button"
              tabIndex={0}
              aria-label={`${batchActive ? 'Auswählen' : 'Abspielen'}: ${item.title}`}
              aria-pressed={batchActive ? selected.has(item.id) : active && playing}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (batchActive) toggleSelection(item.id); else if (active) toggle(); else playList(items, cell.index, { paginated: true }) }
                if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); openCtx(item, r.left + 20, r.top) }
              }}
              onClick={() => { if (batchActive) toggleSelection(item.id); else if (active) toggle(); else playList(items, cell.index, { paginated: true }) }}
              onContextMenu={(e) => {
                e.preventDefault()
                openCtx(item, e.clientX, e.clientY)
              }}
              className={`group absolute left-0 right-0 grid grid-cols-[32px_minmax(0,1fr)_56px] xl:grid-cols-[32px_minmax(0,1fr)_140px_160px_56px] gap-2 items-center px-3 cursor-pointer border-b border-line/40 ${selected.has(item.id) ? 'bg-accent/15 ring-1 ring-inset ring-accent' : active ? 'bg-panel2' : 'hover:bg-panel'}`}
              style={{ transform: `translateY(${cell.y}px)`, height: ROW_H }}
            >
              <span className="text-right text-dim font-mono text-sm">
                <span className="group-hover:hidden">{batchActive ? (selected.has(item.id) ? '✓' : '□') : active && playing ? '▶' : cell.index + 1}</span>
                <span className="hidden group-hover:inline text-accent">
                  {active && playing ? '❚❚' : '▶'}
                </span>
              </span>
              <div className="flex items-center gap-3 min-w-0">
                <CoverTile />
                <span className={`truncate text-sm ${active ? 'text-accent' : 'text-text'}`}>{item.title}</span>
              </div>
              <span className="text-dim truncate hidden xl:inline text-sm">{item.category}</span>
              <span className="text-dim font-mono hidden xl:inline text-sm">{fmtDateTime(item.filedate)}</span>
              <span className="text-right text-dim font-mono text-sm">{fmtDur(durOf(item))}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
