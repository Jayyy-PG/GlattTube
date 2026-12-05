import { useCallback, useEffect, useRef } from 'react'
import type { MediaItem } from '@shared/types'
import type { CtxPlaylist } from '@/stores/contextMenu'
import { useVirtualGrid } from '@/lib/useVirtualGrid'
import { MediaCard } from './MediaCard'

interface Props {
  items: MediaItem[]
  onOpen: (item: MediaItem) => void
  cloud?: boolean
  markable?: boolean
  markedPaths?: Set<string>
  onToggleMark?: (item: MediaItem) => void
  /** When shown inside a playlist, enables "remove from this playlist" on right-click. */
  playlist?: CtxPlaylist
  /**
   * True total row count for a paginated source (e.g. the Home/Favourites
   * grid backed by useLibrary's growing, appended list). Defaults to
   * items.length, which preserves exact current behavior for the smaller,
   * fully-loaded lists other views (playlists, history, cloud) pass in.
   */
  totalCount?: number
  /** Called with the index the user has scrolled near when more rows than are
   *  currently loaded exist — the caller decides how to fetch them. */
  onNeedMore?: (nearIndex: number) => void
}

const GAP = 16
const MIN_COL = 230
// Card chrome below the thumbnail: 66px info block + 2px card border.
const INFO_H = 68
const ASPECT = 9 / 16

export function MediaGrid({
  items,
  onOpen,
  cloud,
  markable,
  markedPaths,
  onToggleMark,
  playlist,
  totalCount,
  onNeedMore
}: Props): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)

  // Callers pass inline arrows, which would change identity every render and
  // defeat MediaCard's memo. Route them through refs so each card receives a
  // stable function and only re-renders when its own data actually changes.
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  const onToggleMarkRef = useRef(onToggleMark)
  onToggleMarkRef.current = onToggleMark
  const handleOpen = useCallback((it: MediaItem) => onOpenRef.current(it), [])
  const handleToggleMark = useCallback((it: MediaItem) => onToggleMarkRef.current?.(it), [])
  const itemCount = totalCount ?? items.length
  const { totalHeight, cells } = useVirtualGrid(scrollRef, {
    itemCount,
    minColWidth: MIN_COL,
    gap: GAP,
    infoHeight: INFO_H,
    aspect: ASPECT,
    padX: 40
  })

  // The visible window's furthest index tells a paginated source how much of
  // the list it actually needs loaded — fires only when that index would land
  // past what's already loaded, and only when the caller opted in.
  const lastCellIndex = cells.length ? cells[cells.length - 1].index : -1
  useEffect(() => {
    if (!onNeedMore) return
    if (lastCellIndex >= items.length && items.length < itemCount) onNeedMore(lastCellIndex)
  }, [lastCellIndex, items.length, itemCount, onNeedMore])

  return (
    <div ref={scrollRef} data-media-grid aria-label="Medien" style={{ scrollbarGutter: 'stable' }} className="h-full overflow-y-auto overflow-x-hidden px-5 py-4">
      <div className="relative" style={{ height: totalHeight }}>
        {cells.map((cell) => {
          const item = items[cell.index]
          if (!item) {
            // Not loaded yet (paginated source, scrolled ahead of what's
            // fetched so far) — a quiet placeholder, same idea as a thumbnail
            // that hasn't arrived yet, until onNeedMore's fetch lands.
            return (
              <div
                key={`pending:${cell.index}`}
                className="absolute rounded-lg bg-panel border border-line animate-pulse"
                style={{
                  transform: `translate(${cell.x}px, ${cell.y}px)`,
                  width: cell.width,
                  height: cell.thumbHeight + 66
                }}
              />
            )
          }
          return (
            <div
              key={`${item.id}:${item.size}:${item.filedate}`}
              className="absolute"
              style={{ transform: `translate(${cell.x}px, ${cell.y}px)`, width: cell.width }}
            >
              <MediaCard
                item={item}
                width={cell.width}
                thumbHeight={cell.thumbHeight}
                onOpen={handleOpen}
                cloud={cloud}
                markable={markable}
                marked={markedPaths?.has(item.path)}
                onToggleMark={onToggleMark ? handleToggleMark : undefined}
                playlist={playlist}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
