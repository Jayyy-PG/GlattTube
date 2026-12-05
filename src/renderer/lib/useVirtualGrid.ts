import { useEffect, useMemo, useState, type RefObject } from 'react'

export interface VirtualGridOptions {
  itemCount: number
  minColWidth: number
  gap: number
  /** Card chrome below the thumbnail (title + meta), in px. */
  infoHeight: number
  /** Thumbnail aspect ratio (height / width). */
  aspect: number
  /** Horizontal padding of the scroll container (sum of left+right), in px. */
  padX?: number
  overscanRows?: number
}

export interface VirtualCell {
  index: number
  x: number
  y: number
  width: number
  thumbHeight: number
}

export interface VirtualGridResult {
  columns: number
  cardWidth: number
  rowHeight: number
  totalHeight: number
  cells: VirtualCell[]
}

/**
 * Windowing grid: measures the scroll container, computes a uniform column
 * layout, and returns only the cells currently visible (plus overscan).
 * Keeps the DOM small for large libraries (perf — spec §5.1).
 *
 * Scrolling itself is done natively by the browser (cells sit at absolute
 * offsets in a tall spacer), so React only has to re-render when the visible
 * ROW WINDOW changes. We therefore coalesce scroll events into one rAF and
 * store the top row index rather than the raw pixel offset: scrolling within a
 * row commits no state at all, which keeps frame times flat on large libraries.
 */
export function useVirtualGrid(
  scrollRef: RefObject<HTMLElement>,
  opts: VirtualGridOptions
): VirtualGridResult {
  const { itemCount, minColWidth, gap, infoHeight, aspect, padX = 0, overscanRows = 2 } = opts
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [topRow, setTopRow] = useState(0)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = (): void => {
      setWidth(el.clientWidth)
      setHeight(el.clientHeight)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
  }, [scrollRef])

  const inner = Math.max(0, width - padX)
  const columns = Math.max(1, Math.floor((inner + gap) / (minColWidth + gap)))
  const cardWidth = columns > 0 ? Math.floor((inner - gap * (columns - 1)) / columns) : minColWidth
  const thumbHeight = Math.round(cardWidth * aspect)
  const rowHeight = thumbHeight + infoHeight + gap
  const rowCount = Math.ceil(itemCount / columns)
  const totalHeight = rowCount * rowHeight

  // One state commit per crossed row (not per scroll event), coalesced into a
  // frame so a burst of wheel/touch events can never queue multiple renders.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || rowHeight <= 0) return
    let raf = 0
    const read = (): void => {
      raf = 0
      const row = Math.max(0, Math.floor(el.scrollTop / rowHeight))
      setTopRow((prev) => (prev === row ? prev : row))
    }
    const onScroll = (): void => {
      if (raf) return
      raf = requestAnimationFrame(read)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    read()
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [scrollRef, rowHeight])

  // Clamp: switching to a smaller result set while scrolled deep would otherwise
  // leave the window past the end until the browser happens to fire a scroll.
  const maxRow = Math.max(0, rowCount - 1)
  const top = Math.min(topRow, maxRow)
  const firstRow = Math.max(0, top - overscanRows)
  const lastRow = Math.min(maxRow, top + Math.ceil(height / Math.max(1, rowHeight)) + overscanRows)

  // Stable identity while the window is unchanged, so memoized cards bail out.
  const cells = useMemo(() => {
    const out: VirtualCell[] = []
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = 0; col < columns; col++) {
        const index = row * columns + col
        if (index >= itemCount) break
        out.push({
          index,
          x: col * (cardWidth + gap),
          y: row * rowHeight,
          width: cardWidth,
          thumbHeight
        })
      }
    }
    return out
  }, [firstRow, lastRow, columns, itemCount, cardWidth, gap, rowHeight, thumbHeight])

  return { columns, cardWidth, rowHeight, totalHeight, cells }
}
