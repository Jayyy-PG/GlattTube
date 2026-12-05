import { hasOpenDialog, isInteractiveTarget, useDialogLayer } from '@/components/dialogFocus'
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { MediaItem } from '@shared/types'
import { usePlayer, visualCandidate } from '@/stores/player'
import { useLibrary } from '@/stores/library'
import { useMediaPrefs } from '@/stores/mediaPrefs'
import { fileUrl, fileUrlBust } from '@/lib/url'
import { fmtDateTime, fmtDur } from '@/lib/format'
import { MediaEditor } from '@/features/edit/MediaEditor'
import { DestPicker } from '@/features/edit/DestPicker'
import { PlaylistPicker } from './PlaylistPicker'
import { PlayerTags } from './PlayerTags'
import { TrimDialog } from './TrimDialog'
import { CompressDialog } from './CompressDialog'
import { ShareDialog } from './ShareDialog'
import { CloudEditModal } from '@/features/cloud/CloudEditModal'
import { AudioTrackMenu } from '@/components/AudioTrackMenu'
import { useCloud } from '@/stores/cloud'
import { useUi } from '@/stores/ui'
import { toast } from '@/stores/toast'

/** Labeled action button: icon + text, tinted in the app accent on hover/active. */
function ToolButton({
  label,
  onClick,
  active,
  editAccent,
  children
}: {
  label: string
  onClick: () => void
  active?: boolean
  editAccent?: boolean
  children: React.ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`${editAccent ? 'edit-accent' : ''} flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-medium whitespace-nowrap transition-colors ${
        active ? 'bg-accent/15 text-accent' : 'text-dim hover:text-text hover:bg-panel2'
      }`}
    >
      {/* Icon always carries the app accent; label stays readable. */}
      <span className="text-accent">{children}</span>
      <span>{label}</span>
    </button>
  )
}

function EdgeArrow({
  dir,
  onClick,
  disabled,
  hidden
}: {
  dir: 'left' | 'right'
  onClick: () => void
  disabled: boolean
  hidden?: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={dir === 'left' ? 'Vorheriges' : 'Nächstes'}
      className={`absolute top-1/2 -translate-y-1/2 ${dir === 'left' ? 'left-3' : 'right-3'} z-10 w-11 h-11 grid place-items-center rounded-full bg-black/45 text-white hover:bg-black/70 disabled:opacity-0 transition-opacity ${
        hidden ? 'opacity-0 pointer-events-none' : ''
      }`}
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {dir === 'left' ? <polyline points="15 18 9 12 15 6" /> : <polyline points="9 18 15 12 9 6" />}
      </svg>
    </button>
  )
}

export function PlayerOverlay(): JSX.Element | null {
  const api = window.api.session.bind()
  const open = usePlayer((s) => s.open)
  const queue = usePlayer((s) => s.queue)
  const index = usePlayer((s) => s.index)
  const cloud = usePlayer((s) => s.cloud)
  const source = usePlayer(s => s.paginatedSource)
  const paginated = usePlayer(s => s.paginated)
  const libraryHasMore = useLibrary(s => s.hasMore)
  const hasPrevious = useMemo(() => queue.some((entry, i) => i < index && visualCandidate(entry)) || !!(source && source.offset > 0), [queue, index, source])
  const hasNext = useMemo(() => queue.some((entry, i) => i > index && visualCandidate(entry)) || !!(source && source.offset + queue.length < source.totalCount) || (paginated && libraryHasMore), [queue, index, source, paginated, libraryHasMore])
  const resumeTime = usePlayer((s) => s.resumeTime)
  const cloudMine = useCloud((s) => s.isMine)
  const myMarked = useCloud((s) => s.myMarked)
  const toggleMark = useCloud((s) => s.toggleMark)
  const close = usePlayer((s) => s.close)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const replaceCurrent = usePlayer((s) => s.replaceCurrent)
  const dropCurrent = usePlayer((s) => s.dropCurrent)
  const minimize = usePlayer((s) => s.minimize)
  const clearResume = usePlayer((s) => s.clearResume)
  const refresh = useLibrary((s) => s.refresh)
  const refreshCounts = useLibrary((s) => s.refreshCounts)
  const refreshCategories = useLibrary((s) => s.refreshCategories)
  const patchItem = useLibrary((s) => s.patchItem)
  const dropItem = useLibrary((s) => s.dropItem)
  const likedOnly = useLibrary((s) => s.likedOnly)
  const editMode = useUi((s) => s.editMode)
  const toggleEditMode = useUi((s) => s.toggleEditMode)
  const applyPrefs = useMediaPrefs((s) => s.apply)
  const setVolume = useMediaPrefs((s) => s.setVolume)
  const setMuted = useMediaPrefs((s) => s.setMuted)
  const volume = useMediaPrefs((s) => s.volume)
  const muted = useMediaPrefs((s) => s.muted)
  const videoRef = useRef<HTMLVideoElement>(null)

  const item: MediaItem | null = open && index >= 0 ? queue[index] ?? null : null

  const [editing, setEditing] = useState(false)
  const [destMode, setDestMode] = useState<'move' | 'copy' | null>(null)
  const [opBusy, setOpBusy] = useState(false)
  const [cloudEditing, setCloudEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [trimming, setTrimming] = useState(false)
  const [compressing, setCompressing] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [srcOverride, setSrcOverride] = useState<string | null>(null)
  const [audioOrdinal, setAudioOrdinal] = useState(0)
  const [remuxing, setRemuxing] = useState(false)
  const [remuxOverlay, setRemuxOverlay] = useState(false)
  // True once the current source has actually produced playable frames — used to
  // guarantee the "preparing" overlay can never sit on top of a playing clip.
  const [playing, setPlaying] = useState(false)
  const [playError, setPlayError] = useState(false)
  const audioSwapSequence = useRef(0)
  const swapResume = useRef<{ time: number; play: boolean } | null>(null)
  // Which compatibility fallback we've already tried for the current item:
  // 0 = only the original, 1 = plain container remux, 2 = full H.264+AAC
  // transcode (last resort — needed when the underlying VIDEO CODEC itself
  // isn't browser-decodable, e.g. classic MPEG-1/2 .mpg/.mpeg files, where a
  // container-only remux still leaves an undecodable stream inside the mp4).
  const fallbackStage = useRef<{ id: string; stage: 0 | 1 | 2 }>({ id: '', stage: 0 })
  const cardRef = useRef<HTMLDivElement>(null)
  const [isFs, setIsFs] = useState(false)
  // In fullscreen the overlay UI (title/actions/arrows/close) auto-hides for a
  // clean look and reappears on mouse movement.
  const [uiVisible, setUiVisible] = useState(true)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Transport state for our own controls shown in fullscreen (native ones hidden).
  const [pt, setPt] = useState({ cur: 0, dur: 0, paused: false })
  const seekDrag = useRef<{ pointerId: number; range: HTMLInputElement; video: HTMLVideoElement; src: string | null; value: number } | null>(null)
  const finishSeek = (commit: boolean, pointerId?: number): void => {
    const drag = seekDrag.current
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return
    // Clear ownership before releasing capture: lostpointercapture must never
    // commit a second seek or cancel the value just committed by pointerup.
    seekDrag.current = null
    try { if (drag.range.hasPointerCapture(drag.pointerId)) drag.range.releasePointerCapture(drag.pointerId) } catch { /* Removed controls already lost capture. */ }
    const v = videoRef.current
    if (!v) return
    if (commit && v === drag.video && v.getAttribute('src') === drag.src && drag.src) v.currentTime = drag.value
    setPt(p => ({ ...p, cur: v.currentTime }))
  }
  const beginSeek = (event: PointerEvent<HTMLInputElement>): void => {
    const v = videoRef.current
    if (!v || seekDrag.current || event.button !== 0 || event.isPrimary === false) return
    // Capture keeps the release observable even if the pointer leaves the
    // range. If capture is unavailable, retain immediate native change seeking.
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { return }
    seekDrag.current = { pointerId: event.pointerId, range: event.currentTarget, video: v, src: v.getAttribute('src'), value: Number(event.currentTarget.value) }
  }
  // Any modal dialog open on top of the player (they render inside the card so
  // they stay visible in fullscreen).
  const dialogOpen =
    editing || cloudEditing || picking || trimming || compressing || sharing || destMode !== null

  const togglePlayFs = (): void => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play()
    else v.pause()
  }

  // Fullscreen the whole player frame (video + arrows + action bar), not just the
  // bare <video>, so navigation and actions stay usable in fullscreen.
  const toggleFullscreen = (): void => {
    const el = cardRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen()
  }

  const revealUi = (): void => {
    setUiVisible(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    if (document.fullscreenElement && !dialogOpen && (!cardRef.current?.contains(document.activeElement) || document.activeElement === videoRef.current)) {
      hideTimer.current = setTimeout(() => setUiVisible(false), 2600)
    }
  }

  useEffect(() => {
    const onFs = (): void => {
      finishSeek(false)
      const fsEl = document.fullscreenElement
      setIsFs(!!fsEl)
      // If the bare <video> entered fullscreen (e.g. a native double-click),
      // promote to the whole frame so the arrows and action bar stay visible.
      if (fsEl && fsEl === videoRef.current && cardRef.current) {
        void document
          .exitFullscreen()
          .then(() => cardRef.current?.requestFullscreen())
          .catch(() => undefined)
      }
      // Show UI immediately on entering/leaving; keep it visible when windowed.
      setUiVisible(true)
      if (hideTimer.current) clearTimeout(hideTimer.current)
      if (fsEl && (!cardRef.current?.contains(document.activeElement) || document.activeElement === videoRef.current)) hideTimer.current = setTimeout(() => setUiVisible(false), 2600)
    }
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      document.removeEventListener('fullscreenchange', onFs)
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [])

  // Opening a dialog brings the auto-hidden fullscreen UI (and the cursor) back.
  useEffect(() => {
    if (!dialogOpen) return
    if (hideTimer.current) clearTimeout(hideTimer.current)
    setUiVisible(true)
  }, [dialogOpen])

  // On item change: reset playback state. We always try the ORIGINAL file first —
  // Electron plays most .mkv/.mp4 natively — and only remux to a temp .mp4 if the
  // <video> element actually fails to play it (see onError). Remuxing eagerly was
  // wrong: it showed the "preparing" overlay for ~35s over clips that were already
  // playing fine, especially from slow network drives.
  useEffect(() => {
    setAudioOrdinal(0)
    setPlayError(false)
    setSrcOverride(null)
    setRemuxing(false)
    setPlaying(false)
    swapResume.current = null
    fallbackStage.current = { id: '', stage: 0 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id])

  const toFileUrl = fileUrl

  /** Fallback tier 1: remux the container to mp4 without re-encoding (fast, no quality loss). */
  const remuxCurrent = (it: MediaItem): void => {
    fallbackStage.current = { id: it.id, stage: 1 }
    setRemuxing(true)
    void api.mediaOps.remux(it.path).then((tmp) => {
      // Ignore a result that arrived after the user moved on / retried again.
      if (!api.isCurrent()) return
      if (fallbackStage.current.id !== it.id || fallbackStage.current.stage !== 1) return
      setRemuxing(false)
      if (tmp) setSrcOverride(toFileUrl(tmp))
      else setPlayError(true)
    }).catch(() => { if (api.isCurrent() && fallbackStage.current.id === it.id) { setRemuxing(false); setPlayError(true) } })
  }

  /** Fallback tier 2 (last resort): a real H.264+AAC re-encode, for containers
   *  whose underlying codec itself isn't browser-decodable (classic .mpg/.mpeg). */
  const transcodeCurrent = (it: MediaItem): void => {
    fallbackStage.current = { id: it.id, stage: 2 }
    setRemuxing(true)
    void api.mediaOps.remuxTranscode(it.path).then((tmp) => {
      if (!api.isCurrent()) return
      if (fallbackStage.current.id !== it.id || fallbackStage.current.stage !== 2) return
      setRemuxing(false)
      if (tmp) setSrcOverride(toFileUrl(tmp))
      else setPlayError(true)
    }).catch(() => { if (api.isCurrent() && fallbackStage.current.id === it.id) { setRemuxing(false); setPlayError(true) } })
  }

  const pickAudio = async (ordinal: number): Promise<void> => {
    const selected = item
    if (!selected) return
    const sequence = ++audioSwapSequence.current
    const v = videoRef.current
    const t = v?.currentTime ?? 0
    const wasPlaying = v ? !v.paused : true
    const temp = await api.mediaOps.audioSwap(selected.path, ordinal)
    if (!api.isCurrent() || sequence !== audioSwapSequence.current || usePlayer.getState().current()?.id !== selected.id) return
    if (temp) {
      swapResume.current = { time: t, play: wasPlaying }
      setAudioOrdinal(ordinal)
      setSrcOverride(fileUrl(temp))
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!open || item?.type !== 'video' || e.defaultPrevented || hasOpenDialog()) return
      const fullscreenKey = e.key === 'f' || e.key === 'F'
      const nativeMedia = (e.target as Element | null)?.closest?.('video,audio')
      if (e.key !== 'Escape' && isInteractiveTarget(e.target) && !(nativeMedia && (fullscreenKey || (e.key === ' ' && document.fullscreenElement)))) return
      // A sub-dialog (trim/compress/edit/playlist/share) owns the keyboard while
      // open — don't also drive the background player (fixes space playing both).
      if (editing || cloudEditing || picking || trimming || compressing || sharing || destMode || opBusy) return
      if (e.key === 'ArrowRight') next()
      else if (e.key === 'ArrowLeft') prev()
      else if (e.key === ' ') {
        e.preventDefault()
        // In fullscreen native controls are off, so always toggle. Windowed: let
        // the native controls handle space when focused to avoid a double toggle.
        const v = videoRef.current
        if (v && (document.fullscreenElement || document.activeElement !== v)) {
          if (v.paused) void v.play()
          else v.pause()
        }
      } else if (e.key === 'f' || e.key === 'F') {
        const el = cardRef.current
        if (!el) return
        if (document.fullscreenElement) void document.exitFullscreen()
        else void el.requestFullscreen()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, item?.type, close, next, prev, editing, cloudEditing, picking, trimming, compressing, sharing, destMode, opBusy])

  // Only show the "preparing" overlay when remuxing actually takes a moment
  // (a cached/instant remux never flashes it).
  useEffect(() => {
    if (!remuxing) {
      setRemuxOverlay(false)
      return
    }
    const t = setTimeout(() => setRemuxOverlay(true), 350)
    return () => clearTimeout(t)
  }, [remuxing])

  // While a real file operation runs on the open file, the <video> must release
  // its OS lock or rename/move/trash fail (EBUSY / "operation aborted").
  const holdFile = editing || destMode !== null || opBusy || trimming
  useEffect(() => { finishSeek(false) }, [item?.id, item?.size, srcOverride, holdFile, remuxing, playError])
  useEffect(() => {
    if (!holdFile) return
    const v = videoRef.current
    if (v) {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }, [holdFile])

  const { ref: overlayRef, dismiss: dismissOverlay } = useDialogLayer({ enabled: !!item && item.type === 'video', priority: 0, onClose: close, dismissible: !opBusy })

  if (!item || item.type !== 'video') return null

  const toggleLike = async (): Promise<void> => {
    const liked = !item.liked
    await api.library.setLiked(item.id, liked)
    if (!api.isCurrent()) return
    replaceCurrent({ ...item, liked })
    patchItem(item.id, { liked }) // patch the grid instead of refetching it
    // The Favourites grid is a filtered list, so un-liking must remove it there
    // (the full refresh this replaced used to do that implicitly).
    if (likedOnly && !liked) dropItem(item.id)
  }

  const retryPlay = (): void => {
    setPlayError(false)
    // Force the remux path this time (the original already failed to decode).
    remuxCurrent(item)
  }

  const refreshAll = async (): Promise<void> => {
    await refreshCounts()
    if (!api.isCurrent()) return
    await refreshCategories()
    if (!api.isCurrent()) return
    await refresh()
    if (!api.isCurrent()) return
  }

  const onPickDest = (dir: string): void => {
    const mode = destMode
    const id = item.id
    setDestMode(null)
    if (!mode) return
    // Keep the file released (opBusy) and give the browser a moment to let go of
    // the handle before touching the file on disk.
    setOpBusy(true)
    setTimeout(() => {
      if (!api.isCurrent()) return
      const op = mode === 'move' ? api.fileops.move(id, dir) : api.fileops.copy(id, dir)
      void op.then(async (res) => {
        if (!api.isCurrent()) return
        if (res.ok) {
          await refreshAll()
          if (!api.isCurrent()) return
          if (res.partial) toast(res.error || 'Nur teilweise verschoben', 'error')
          else toast(mode === 'move' ? 'Verschoben' : 'Kopiert', 'success')
          if (mode === 'move' && !res.partial) await dropCurrent({ movedPath: res.newPath }) // the file left its place → next clip
        } else toast(res.error || 'Fehlgeschlagen', 'error')
      }).finally(() => { if (api.isCurrent()) setOpBusy(false) }).catch(error => { if (api.isCurrent()) { setOpBusy(false); toast(String(error), 'error') } })
    }, 250)
  }

  const doTrashCurrent = (): void => {
    if (!confirm(`„${item.title}" in den Papierkorb verschieben?`)) return
    const id = item.id
    setOpBusy(true)
    setTimeout(() => {
      if (!api.isCurrent()) return
      void api.fileops.trash(id).then(async (res) => {
        if (!api.isCurrent()) return
        if (res.ok) {
          await refreshAll()
          if (!api.isCurrent()) return
          toast('In den Papierkorb verschoben', 'success')
          await dropCurrent() // straight to the next clip so you can keep watching
        } else toast(res.error || 'Löschen fehlgeschlagen', 'error')
      }).finally(() => { if (api.isCurrent()) setOpBusy(false) }).catch(error => { if (api.isCurrent()) { setOpBusy(false); toast(String(error), 'error') } })
    }, 250)
  }

  return (
    <div ref={overlayRef} role="dialog" aria-modal="true" aria-label="Videoplayer" tabIndex={-1} className="fixed inset-0 z-[65] bg-black/90 grid place-items-center p-2 sm:p-4" onClick={(e) => e.target === e.currentTarget && dismissOverlay()}>
      <div
        ref={cardRef}
        onMouseMove={revealUi}
        onFocusCapture={revealUi}
        onKeyDownCapture={revealUi}
        className={`relative w-full max-w-[1500px] h-[calc(100dvh-32px)] flex flex-col rounded-xl overflow-hidden border border-line bg-panel ${
          isFs && !uiVisible ? 'cursor-none' : ''
        }`}
      >
        {/* Video stage */}
        <div className="relative flex-1 min-h-0 bg-black">
          <video
            key={`${item.id}:${item.size}`}
            ref={videoRef}
            src={
              holdFile || remuxing || playError
                ? undefined
                : srcOverride ?? fileUrlBust(item.path, item.size)
            }
            controls={!isFs}
            autoPlay
            onError={() => {
              // src cleared on purpose (file op / remux in flight) → not a real error.
              if (holdFile || remuxing || playError || !item || item.type !== 'video') return
              // Only the "can't decode this container/codec" errors are fixable by
              // remuxing. Ignore transient abort/network blips so a clip that is
              // already playing natively is never interrupted.
              const code = videoRef.current?.error?.code
              if (code !== 3 /* DECODE */ && code !== 4 /* SRC_NOT_SUPPORTED */) return
              // Walk the compatibility chain one step further: original -> plain
              // remux -> full transcode -> give up. Each step only runs once the
              // previous one has actually failed to play, never eagerly.
              const stage = fallbackStage.current.id === item.id ? fallbackStage.current.stage : 0
              if (stage === 0) remuxCurrent(item)
              else if (stage === 1) transcodeCurrent(item)
              else setPlayError(true)
            }}
            onLoadedMetadata={() => {
              const v = videoRef.current
              if (v) {
                applyPrefs(v)
                setPt({ cur: v.currentTime, dur: v.duration || 0, paused: v.paused })
              }
              if (swapResume.current && v) {
                v.currentTime = swapResume.current.time
                if (swapResume.current.play) void v.play()
                swapResume.current = null
              } else if (resumeTime != null && v) {
                v.currentTime = resumeTime
                clearResume()
              }
            }}
            onTimeUpdate={() => {
              const v = videoRef.current
              if (v && !seekDrag.current) setPt((p) => ({ ...p, cur: v.currentTime }))
            }}
            onPlay={() => setPt((p) => ({ ...p, paused: false }))}
            onPlaying={() => setPlaying(true)}
            onPause={() => setPt((p) => ({ ...p, paused: true }))}
            onVolumeChange={() => {
              const v = videoRef.current
              if (!v) return
              setVolume(v.volume)
              setMuted(v.muted)
            }}
            onClick={() => {
              // Fullscreen has no native controls → click toggles play/pause.
              if (document.fullscreenElement) {
                togglePlayFs()
                revealUi()
              }
            }}
            className="absolute inset-0 w-full h-full object-contain"
          />

          {remuxOverlay && !playing && (
            <div className="absolute inset-0 z-[6] grid place-items-center bg-black/60 text-white">
              <div className="flex flex-col items-center gap-3">
                <svg className="animate-spin" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.5" /></svg>
                <div className="text-sm">Video wird für die Wiedergabe vorbereitet…</div>
              </div>
            </div>
          )}

          {playError && (
            <div className="absolute inset-0 z-[6] grid place-items-center bg-black/75 p-6 text-center">
              <div className="max-w-sm flex flex-col items-center gap-3">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-red-300" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
                <div className="text-text font-medium">Dieses Medium kann nicht abgespielt werden</div>
                <div className="text-sm text-dim">Das Format wird nicht unterstützt oder die Datei ist beschädigt.</div>
                <div className="flex gap-2 mt-1">
                  <button type="button" onClick={() => void window.api.shell.openWithNative(item.path)} className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover">Extern öffnen</button>
                  <button type="button" onClick={retryPlay} className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim">Erneut versuchen</button>
                </div>
              </div>
            </div>
          )}

          <EdgeArrow dir="left" onClick={prev} disabled={opBusy || !hasPrevious} hidden={!uiVisible} />
          <EdgeArrow dir="right" onClick={next} disabled={opBusy || !hasNext} hidden={!uiVisible} />

          {/* Transparent title/date overlay, top-left. */}
          <div
            className={`absolute top-3 left-4 z-10 max-w-[60%] transition-opacity ${
              uiVisible ? '' : 'opacity-0'
            }`}
            style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}
          >
            <div className="text-white text-sm font-semibold tracking-tight truncate">{item.title}</div>
            <div className="text-white/75 text-[11px] mt-0.5 tabular-nums">{fmtDateTime(item.filedate)}</div>
          </div>

          <div
            className={`absolute top-3 right-3 flex items-center gap-2 z-10 transition-opacity ${
              uiVisible ? '' : 'opacity-0 pointer-events-none'
            }`}
          >
            {!holdFile && <AudioTrackMenu path={item.path} currentOrdinal={audioOrdinal} onPick={(o) => void pickAudio(o).catch(error => { if (api.isCurrent()) toast(String(error), 'error') })} />}
            <button
              type="button"
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen()
                close()
              }}
              aria-label="Schliessen"
              className="w-9 h-9 grid place-items-center rounded-md bg-black/45 text-white hover:bg-black/70"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Bottom toolbar. In fullscreen it overlays the video (with our own
            transport row so there's no native-controls overlap) and auto-hides. */}
        <div
          className={`flex flex-col gap-2 px-3 sm:px-5 py-2.5 transition-opacity duration-300 ${
            isFs
              ? `absolute bottom-0 inset-x-0 z-20 bg-gradient-to-t from-black/90 via-black/70 to-transparent ${
                  uiVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`
              : 'shrink-0 border-t border-line'
          }`}
        >
          {isFs && (
            <div className="flex items-center gap-3 w-full">
              <button
                type="button"
                onClick={togglePlayFs}
                aria-label={pt.paused ? 'Wiedergabe' : 'Pause'}
                className="w-9 h-9 grid place-items-center rounded-full bg-accent text-on-accent hover:bg-accent-hover shrink-0"
              >
                {pt.paused ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4" /></svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
                )}
              </button>
              <span className="text-[11px] text-white/80 font-mono w-12 text-right shrink-0">{fmtDur(pt.cur)}</span>
              <input
                type="range"
                min={0}
                max={pt.dur || 0}
                step={0.1}
                value={pt.cur}
                onPointerDown={beginSeek}
                onPointerUp={event => finishSeek(true, event.pointerId)}
                onPointerCancel={event => finishSeek(false, event.pointerId)}
                onLostPointerCapture={event => finishSeek(false, event.pointerId)}
                onBlur={() => finishSeek(false)}
                onChange={(e) => {
                  const v = videoRef.current
                  if (v) {
                    const value = Number(e.target.value), drag = seekDrag.current
                    if (drag) {
                      if (v !== drag.video || v.getAttribute('src') !== drag.src) { finishSeek(false); return }
                      drag.value = value
                      setPt(p => ({ ...p, cur: value }))
                    } else {
                      v.currentTime = value
                      setPt((p) => ({ ...p, cur: v.currentTime }))
                    }
                  }
                }}
                aria-label="Wiedergabeposition"
                aria-valuetext={`${fmtDur(pt.cur)} von ${fmtDur(pt.dur)}`}
                className="flex-1 accent-accent h-1"
              />
              <span className="text-[11px] text-white/80 font-mono w-12 shrink-0">{fmtDur(pt.dur)}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const v = videoRef.current
                  if (v) {
                    v.muted = false
                    v.volume = Number(e.target.value)
                  }
                }}
                aria-label="Lautstärke"
                aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} Prozent`}
                className="w-16 sm:w-24 accent-accent h-4 shrink-0"
              />
            </div>
          )}

          <fieldset disabled={opBusy} className="flex flex-wrap items-center justify-center gap-1 min-w-0">
            {cloud ? (
              <>
                <ToolButton
                  label={myMarked.has(item.path) ? 'Markierung entfernen' : 'Für alle markieren'}
                  active={myMarked.has(item.path)}
                  onClick={() => void toggleMark(item)}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill={myMarked.has(item.path) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15 9 22 9.3 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.3 9 9 12 2" /></svg>
                </ToolButton>
                {cloudMine(item) && (
                  <ToolButton label="Bearbeiten (Name/Tags)" onClick={() => setCloudEditing(true)}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                  </ToolButton>
                )}
                <div className="w-px h-6 bg-line mx-1" />
                <ToolButton label="Im Explorer" onClick={() => void window.api.shell.showInFolder(item.path)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                </ToolButton>
                <ToolButton label="Öffnen in…" onClick={() => void window.api.shell.openWithNative(item.path)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
                </ToolButton>
              </>
            ) : (
              <>
                {/* Viewing actions (always) */}
                <ToolButton label="Favorit" active={item.liked} onClick={() => void toggleLike()}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill={item.liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 1 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z" /></svg>
                </ToolButton>
                <PlayerTags key={item.id} item={item} />
                <ToolButton label="Playlist" onClick={() => setPicking(true)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="6" x2="15" y2="6" /><line x1="3" y1="12" x2="15" y2="12" /><line x1="3" y1="18" x2="11" y2="18" /><line x1="19" y1="9" x2="19" y2="15" /><line x1="16" y1="12" x2="22" y2="12" /></svg>
                </ToolButton>
                <ToolButton label="Mini" onClick={() => minimize(videoRef.current?.currentTime ?? 0)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="14" rx="2" /><rect x="12" y="11" width="7" height="5" rx="1" fill="currentColor" /></svg>
                </ToolButton>
                <ToolButton label="Ordner" onClick={() => void window.api.shell.showInFolder(item.path)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                </ToolButton>

                <div className="w-px h-6 bg-line mx-1" />
                <ToolButton label={editMode ? 'Edit-Modus: an' : 'Edit-Modus'} active={editMode} editAccent={editMode} onClick={() => toggleEditMode()}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                </ToolButton>

                {/* Management actions (Edit Mode only) */}
                {editMode && (
                  <>
                    <ToolButton label="Bearbeiten" onClick={() => setEditing(true)}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" /></svg>
                    </ToolButton>
                    <ToolButton label="Zuschneiden" onClick={() => setTrimming(true)}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><line x1="20" y1="4" x2="8.12" y2="15.88" /><line x1="14.47" y1="14.48" x2="20" y2="20" /><line x1="8.12" y1="8.12" x2="12" y2="12" /></svg>
                    </ToolButton>
                    <ToolButton label="Komprimieren" onClick={() => setCompressing(true)}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8v13H3V8" /><rect x="1" y="3" width="22" height="5" rx="1" /><line x1="10" y1="12" x2="14" y2="12" /></svg>
                    </ToolButton>
                    <ToolButton label="Teilen" onClick={() => setSharing(true)}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><line x1="8.59" y1="13.51" x2="15.42" y2="17.49" /><line x1="15.41" y1="6.51" x2="8.59" y2="10.49" /></svg>
                    </ToolButton>
                    <ToolButton label="Verschieben" onClick={() => setDestMode('move')}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14" /><path d="M13 6l6 6-6 6" /><path d="M3 5v14" /></svg>
                    </ToolButton>
                    <ToolButton label="Kopieren" onClick={() => setDestMode('copy')}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                    </ToolButton>
                    <ToolButton label="Löschen" onClick={doTrashCurrent}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>
                    </ToolButton>
                  </>
                )}
                <div className="w-px h-6 bg-line mx-1" />
                <ToolButton label="Öffnen" onClick={() => void window.api.shell.openWithNative(item.path)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
                </ToolButton>
              </>
            )}
            <div className="w-px h-6 bg-line mx-1" />
            <ToolButton
              label={isFs ? 'Vollbild beenden (F)' : 'Vollbild (F)'}
              active={isFs}
              onClick={toggleFullscreen}
            >
              {isFs ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3" /><path d="M21 8h-3a2 2 0 0 1-2-2V3" /><path d="M3 16h3a2 2 0 0 1 2 2v3" /><path d="M16 21v-3a2 2 0 0 1 2-2h3" /></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3" /><path d="M21 8V5a2 2 0 0 0-2-2h-3" /><path d="M3 16v3a2 2 0 0 0 2 2h3" /><path d="M16 21h3a2 2 0 0 0 2-2v-3" /></svg>
              )}
            </ToolButton>
          </fieldset>
        </div>

        {/* Dialogs live INSIDE the card because the card is the fullscreen
            element: in fullscreen the browser only paints that subtree, so
            anything rendered outside it stays invisible until you exit. */}
        {editing && <MediaEditor item={item} onClose={() => setEditing(false)} onSaved={() => close()} />}
        {cloudEditing && <CloudEditModal item={item} onClose={() => setCloudEditing(false)} onSaved={(u) => replaceCurrent(u)} />}
        {picking && <PlaylistPicker item={item} onClose={() => setPicking(false)} />}
        {trimming && (
          <TrimDialog
            item={item}
            onClose={() => setTrimming(false)}
            onOverwritten={(dur, size) => {
              // Stay on the clip; the new size changes the video URL → reloads the
              // trimmed content, and the new duration shows the correct length.
              replaceCurrent({ ...item, durationSecs: dur, size })
            }}
          />
        )}
        {compressing && <CompressDialog item={item} onClose={() => setCompressing(false)} />}
        {sharing && <ShareDialog item={item} onClose={() => setSharing(false)} />}
        {destMode && (
          <DestPicker mode={destMode} count={1} onPick={onPickDest} onClose={() => setDestMode(null)} />
        )}
      </div>
    </div>
  )
}
