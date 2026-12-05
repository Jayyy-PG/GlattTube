import { memo, useEffect, useRef, useState } from 'react'
import type { MediaItem, ProfileContext } from '@shared/types'
import { fileUrlBust } from '@/lib/url'
import { cloudThumb } from '@/lib/cloudThumb'
import { fmtDur, fmtDateTime } from '@/lib/format'
import { useBatch } from '@/stores/batch'
import { useContextMenu, type CtxPlaylist } from '@/stores/contextMenu'
import { AppIcon } from './AppIcon'
import { useLibrary } from '@/stores/library'
import { previewAllowed, usePreview } from '@/stores/preview'
import { HoverPreview } from './HoverPreview'
import { recordPreview } from '@/lib/previewDiagnostics'

interface Props {
  item: MediaItem
  width: number
  thumbHeight: number
  onOpen: (item: MediaItem) => void
  /** Cloud context: browser-side thumbnails + "mark for everyone" star. */
  cloud?: boolean
  markable?: boolean
  marked?: boolean
  onToggleMark?: (item: MediaItem) => void
  playlist?: CtxPlaylist
}

function SoundArt({ height }: { height: number }): JSX.Element {
  return (
    <div
      className="w-full grid place-items-center"
      style={{ height, background: 'var(--color-panel2, #1d222a)' }}
    >
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    </div>
  )
}

function MediaCardBase({ item, width, thumbHeight, onOpen, cloud, markable, marked, onToggleMark, playlist }: Props): JSX.Element {
  const liked = useLibrary(s => s.likedById[item.id] ?? item.liked)
  const [src, setSrc] = useState<string | null>(() =>
    cloud ? null : item.thumbPath ? fileUrlBust(item.thumbPath, item.size) : null
  )
  const [failed, setFailed] = useState(false)
  const [duration, setDuration] = useState<number | null>(item.durationSecs)
  const reqRef = useRef(false)
  const validatedItem = useRef<MediaItem | null>(null)
  const retriedRef = useRef(false)
  const previewUnsupported = useRef(false)
  const cardRef = useRef<HTMLDivElement>(null)
  // Only the globally active card decodes a preview.
  const preview = usePreview((s) => s.activeId === item.id)
  const previewPreference = usePreview((s) => s.preference)
  const setActivePreview = usePreview((s) => s.setActive)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverToken = useRef(''), hoverContext = useRef<ProfileContext | null>(null)
  const inViewport = useRef(true)
  const batchActive = useBatch((s) => s.active)
  const selected = useBatch((s) => s.selected.has(item.id))
  const toggleSel = useBatch((s) => s.toggle)
  const openCtx = useContextMenu((s) => s.open)

  const handleClick = (): void => {
    onLeave()
    if (batchActive) toggleSel(item.id)
    else if (item.type === 'unknown' && !cloud && cardRef.current) {
      const rect = cardRef.current.getBoundingClientRect()
      openCtx(item, rect.left + 12, rect.top + 20, playlist)
    }
    else onOpen(item)
  }

  // Right-click actions apply to the local library only (cloud originals are read-only).
  const handleContext = (e: React.MouseEvent): void => {
    if (cloud) return
    e.preventDefault()
    openCtx(item, e.clientX, e.clientY, playlist)
  }

  const onEnter = (): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    if (item.type !== 'video' || batchActive || previewUnsupported.current) return
    const context = window.api.session.bind()
    const token = crypto.randomUUID(); hoverToken.current = token; hoverContext.current = context.context
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const allowed = previewAllowed(usePreview.getState().preference, reduced)
    recordPreview(token, allowed ? 'hover-enter' : 'suppressed-preference', { reducedMotion: reduced, preference: usePreview.getState().preference }, context.context)
    if (!allowed) return
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null
      recordPreview(token, 'hover-timer', { current: context.isCurrent(), inViewport: inViewport.current, hidden: document.hidden }, context.context)
      if (context.isCurrent() && inViewport.current && !document.hidden && previewAllowed(usePreview.getState().preference, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)) setActivePreview(item.id)
    }, 450)
  }
  const onLeave = (): void => {
    if (hoverToken.current) recordPreview(hoverToken.current, 'hover-leave', {}, hoverContext.current)
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = null
    // Only release the slot if we own it, so a card we just left cannot cancel
    // the preview of the card the pointer has already moved onto.
    if (usePreview.getState().activeId === item.id) setActivePreview(null)
  }

  // A card scrolled out of view while previewing must not keep decoding.
  useEffect(() => {
    const release = (): void => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current)
      hoverTimer.current = null
      if (usePreview.getState().activeId === item.id) usePreview.getState().setActive(null)
    }
    const observer = new IntersectionObserver(entries => {
      inViewport.current = entries.some(entry => entry.isIntersecting)
      if (!inViewport.current) release()
    })
    if (cardRef.current) observer.observe(cardRef.current)
    const visibility = (): void => { if (document.hidden) release() }
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const motionChanged = (): void => { if (!previewAllowed(usePreview.getState().preference, motion?.matches ?? false)) release() }
    document.addEventListener('visibilitychange', visibility)
    motion?.addEventListener('change', motionChanged)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      motion?.removeEventListener('change', motionChanged)
      release()
    }
  }, [item.id, item.path])

  useEffect(() => { if (batchActive) onLeave() }, [batchActive])
  useEffect(() => { onLeave() }, [previewPreference])
  useEffect(() => { previewUnsupported.current = false }, [item.path, item.size, item.filedate])

  useEffect(() => {
    // A refreshed row can represent changed bytes with unchanged size/mtime.
    // Validate visible local cache entries against the filesystem's ctime too.
    if (validatedItem.current !== item) {
      validatedItem.current = item
      reqRef.current = false
      retriedRef.current = false
    }
    if ((cloud && src) || reqRef.current) return
    if (item.type === 'sound' || item.type === 'unknown') return
    const api = window.api.session.bind()
    let alive = true
    const demandId = crypto.randomUUID()
    let visible = false
    const observer = !cloud && cardRef.current ? new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting)
      if (reqRef.current) void api.thumb.demand(demandId, visible ? 'visible' : 'background').catch(() => {})
    }) : null
    if (observer && cardRef.current) observer.observe(cardRef.current)

    const request = (): void => {
      if (!cloud && !api.isCurrent()) return
      reqRef.current = true
      if (cloud) {
        void cloudThumb(item.path, item.type).then((res) => {
          if (!alive || (!cloud && !api.isCurrent())) return
          if (res.thumb) setSrc(res.thumb)
          else if (!src) setFailed(true)
          if (res.duration != null) setDuration(res.duration)
        })
      } else {
        // Both videos and images get a downscaled, cached thumbnail (huge photos
        // would otherwise be loaded full-size and can crash the app).
        void api.thumb.ensure(item.id, item.path, retriedRef.current, { id: demandId, priority: visible ? 'visible' : 'background' }).then((res) => {
          if (!alive || (!cloud && !api.isCurrent())) return
          if (res.thumb) setSrc(fileUrlBust(res.thumb, item.size))
          else if (!src) setFailed(true)
          if (res.duration != null) setDuration(res.duration)
        }).catch(() => {})
      }
    }

    // Settle before asking: a fast scroll mounts and unmounts hundreds of cards,
    // and requests may need decoding. Cards gone within this window never
    // request at all; valid cached entries only need asynchronous validation.
    const start = setTimeout(request, 130)
    return () => {
      alive = false
      clearTimeout(start)
      observer?.disconnect()
      if (!cloud) void api.thumb.demand(demandId, null).catch(() => {})
    }
  }, [item, src, cloud])

  return (
    <div
      ref={cardRef}
      role="group"
      aria-label={item.title}
      data-media-id={item.id}
      onContextMenu={handleContext}
      onKeyDown={(e) => { if (!cloud && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); openCtx(item, r.left + 12, r.top + 20, playlist) } }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ width }}
      className={`group relative text-left focus-within:border-accent rounded-lg overflow-hidden bg-panel border transition-[transform,border-color]
                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                   selected
                     ? 'border-accent ring-2 ring-accent'
                     : 'border-line hover:border-accent/60 '
                 }`}
    >
      <button type="button" aria-label={`${batchActive ? (selected ? 'Abwählen' : 'Auswählen') : 'Öffnen'}: ${item.title}`} aria-pressed={batchActive ? selected : undefined} onClick={handleClick} className="block w-full text-left">
      <div className="relative" style={{ height: thumbHeight }}>
        {batchActive && (
          <span
            className={`absolute top-1.5 left-1.5 z-30 w-5 h-5 rounded-md grid place-items-center border ${
              selected ? 'bg-accent border-accent text-on-accent' : 'bg-black/50 border-white/40 text-transparent'
            }`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
          </span>
        )}
        {preview && item.type === 'video' && (
          <HoverPreview token={hoverToken.current} src={fileUrlBust(item.path, item.size)} format={/\.([a-z0-9]{1,10})$/i.exec(item.path)?.[1].toLowerCase() ?? 'unknown'} onFailure={() => { previewUnsupported.current = true; onLeave() }}/>
        )}
        {item.type === 'sound' ? (
          <SoundArt height={thumbHeight} />
        ) : src && !failed ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            onError={() => {
              if (cloud || retriedRef.current) { setFailed(true); return }
              retriedRef.current = true
              reqRef.current = false
              setSrc(null)
            }}
            className="w-full h-full object-cover bg-panel2"
            style={{ height: thumbHeight }}
          />
        ) : (
          <div className="w-full h-full grid place-items-center bg-panel2" style={{ height: thumbHeight }}>
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#3a4651" strokeWidth="1.6">
              {item.type === 'image' ? (
                <>
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <polyline points="21 15 16 10 5 21" />
                </>
              ) : (
                <>
                  <rect x="2" y="4" width="20" height="16" rx="2" />
                  <polygon points="10 9 15 12 10 15 10 9" fill="#3a4651" />
                </>
              )}
            </svg>
          </div>
        )}

        {item.type === 'video' && duration != null && (
          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/75 text-[11px] font-medium tabular-nums tracking-tight text-white z-20">
            {fmtDur(duration)}
          </span>
        )}
        {liked && !markable && (
          <span className="absolute top-1.5 right-1.5 grid place-items-center w-6 h-6 rounded-full bg-black/55">
            <svg className="text-brand" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2">
              <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 1 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z" />
            </svg>
          </span>
        )}

      </div>

      <div className="h-[66px] px-2.5 py-2 flex flex-col justify-between overflow-hidden">
        <div className="text-[13px] font-medium text-text leading-snug tracking-[-0.01em] truncate pr-16">{item.title}</div>
        <div className="flex items-center justify-between text-[11px] text-dim gap-2">
          <span className="truncate">{{ video: 'Video', image: 'Bild', sound: 'Audio', unknown: 'Format unklar' }[item.type]}{item.category ? ` · ${item.category}` : ''}</span>
          <span className="shrink-0 tabular-nums">{fmtDateTime(item.filedate)}</span>
        </div>
      </div>
      </button>
      {!cloud && <div className="absolute right-1 top-auto flex bottom-7">
        <button type="button" className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-accent hover:bg-panel2" aria-label={liked ? `Favorit entfernen: ${item.title}` : `Als Favorit: ${item.title}`} aria-pressed={liked} onClick={() => void useLibrary.getState().toggleLiked(item.id)}><AppIcon name="heart" /></button>
        <button type="button" className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2" aria-label={`Aktionen: ${item.title}`} aria-haspopup="menu" onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openCtx(item, r.right - 220, r.bottom, playlist) }}><AppIcon name="more" /></button>
      </div>}
        {markable && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onToggleMark?.(item)
            }}
            title={marked ? 'Markierung entfernen' : 'Für alle markieren'}
            aria-label={marked ? 'Markierung entfernen' : 'Für alle markieren'}
            className={`absolute top-1.5 right-1.5 z-30 grid place-items-center w-7 h-7 rounded-full transition-colors ${
              marked ? 'bg-accent text-on-accent' : 'bg-black/55 text-white '
            }`}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill={marked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="12 2 15 9 22 9.3 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.3 9 9 12 2" />
            </svg>
          </button>
        )}
    </div>
  )
}

/**
 * Cards are pure w.r.t. their props, and a large library keeps ~30 of them
 * mounted. Memoizing lets a grid re-render (row window moved, sibling updated)
 * skip every card whose props are unchanged — the main scroll frame-time win.
 */
export const MediaCard = memo(MediaCardBase)
