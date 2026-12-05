import { useEffect, useRef, useState } from 'react'
import type { AudioTrackInfo, MediaItem } from '@shared/types'
import { isInteractiveTarget } from '@/components/dialogFocus'
import { Modal } from '@/components/Modal'
import { fileUrl } from '@/lib/url'
import { fmtDur, fmtSize } from '@/lib/format'
import { toast } from '@/stores/toast'
import { useLibrary } from '@/stores/library'
import { AudioTrackSelect } from './AudioTrackSelect'

export function TrimDialog({
  item,
  onClose,
  onOverwritten
}: {
  item: MediaItem
  onClose: () => void
  /** Called after an in-place overwrite with the new duration (secs) + byte size. */
  onOverwritten?: (durationSecs: number, size: number) => void
}): JSX.Element {
  const api = window.api.session.bind()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [releasing, setReleasing] = useState(false)
  const trackRef = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(item.durationSecs ?? 0)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(item.durationSecs ?? 0)
  const [cur, setCur] = useState(0)
  const [progress, setProgress] = useState<number | null>(null)
  const [tracks, setTracks] = useState<AudioTrackInfo[]>([])
  const [choosing, setChoosing] = useState(false)
  const dragging = useRef<'start' | 'end' | 'playhead' | null>(null)
  const range = useRef({ start: 0, end: 0 })
  range.current = { start, end }

  useEffect(() => {
    let alive = true
    api.mediaOps.onProgress(value => { if (alive && api.isCurrent()) setProgress(value) })
    void api.mediaOps.audioTracks(item.path).then(value => { if (alive && api.isCurrent()) setTracks(value) }).catch(() => undefined)
    return () => { alive = false }
  }, [item.path])

  // Release the preview's file lock so an in-place overwrite can replace the file.
  useEffect(() => {
    if (!releasing) return
    const v = videoRef.current
    if (v) {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }, [releasing])

  // Spacebar toggles the trim preview reliably (native controls only react when
  // focused). We handle it here and stop it reaching the background player.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== ' ' || choosing || e.defaultPrevented || isInteractiveTarget(e.target)) return
      const v = videoRef.current
      if (!v || document.activeElement === v) return
      e.preventDefault()
      e.stopPropagation()
      if (v.paused) void v.play()
      else v.pause()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [choosing])

  const onMeta = (): void => {
    const d = videoRef.current?.duration ?? 0
    if (d && !duration) {
      setDuration(d)
      setEnd(d)
    }
  }

  const onTimeUpdate = (): void => {
    const v = videoRef.current
    if (!v) return
    const { start: s, end: e } = range.current
    if (v.currentTime > e) {
      v.pause()
      v.currentTime = e
    } else if (v.currentTime < s - 0.1) {
      v.currentTime = s
    }
    setCur(v.currentTime)
  }
  const onPlay = (): void => {
    const v = videoRef.current
    if (!v) return
    const { start: s, end: e } = range.current
    if (v.currentTime >= e - 0.05 || v.currentTime < s) v.currentTime = s
  }

  useEffect(() => {
    const move = (ev: PointerEvent): void => {
      if (progress !== null || releasing || !dragging.current || !trackRef.current || !duration) return
      const rect = trackRef.current.getBoundingClientRect()
      const t = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) * duration
      if (dragging.current === 'start') {
        const ns = Math.min(t, end - 0.2)
        setStart(ns)
        if (videoRef.current) {
          videoRef.current.currentTime = ns
          setCur(ns)
        }
      } else if (dragging.current === 'end') {
        setEnd(Math.max(t, start + 0.2))
      } else {
        const nc = Math.min(end, Math.max(start, t))
        if (videoRef.current) videoRef.current.currentTime = nc
        setCur(nc)
      }
    }
    const up = (): void => {
      dragging.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [duration, start, end, progress, releasing])

  const pct = (t: number): number => (duration ? (t / duration) * 100 : 0)
  const estSize = duration ? item.size * (Math.max(0, end - start) / duration) : 0

  const doSave = async (audio?: number[]): Promise<void> => {
    try {
      const output = await api.dialog.saveFile({
        defaultName: `${item.title}_schnitt.mp4`,
        filters: [{ name: 'Video', extensions: ['mp4'] }]
      })
      if (!output || !api.isCurrent()) return
      setProgress(0)
      const res = await api.mediaOps.trim({ input: item.path, output, start, end, audio })
      if (!api.isCurrent()) return
      setProgress(null)
      if (res.success) {
        toast('Erfolgreich zugeschnitten', 'success')
        onClose()
      } else if (res.error !== 'cancelled') {
        toast(res.error || 'Fehler beim Zuschneiden', 'error')
      }
    } catch (error) {
      if (api.isCurrent()) { setProgress(null); toast(String(error), 'error') }
    }
  }

  const onSaveClick = (): void => {
    if (end <= start) {
      toast('Ende muss nach dem Start liegen', 'error')
      return
    }
    // Ask which audio tracks to keep when the clip has more than one.
    if (tracks.length > 1) setChoosing(true)
    else void doSave()
  }

  // Fast save: overwrite the ORIGINAL in place, keeping ALL audio tracks.
  const overwrite = async (): Promise<void> => {
    try {
      if (end <= start) {
        toast('Ende muss nach dem Start liegen', 'error')
        return
      }
      if (!confirm(`Original überschreiben?\n\n„${item.title}" wird dauerhaft auf den gewählten Ausschnitt gekürzt (alle Tonspuren bleiben). Das Original in dieser Länge ist danach weg.`)) return
      // Release our preview so the file isn't locked while it gets replaced.
      setReleasing(true)
      await new Promise((r) => setTimeout(r, 300))
      if (!api.isCurrent()) return
      setProgress(0)
      const res = await api.mediaOps.trimOverwrite({ input: item.path, start, end })
      if (!api.isCurrent()) return
      setProgress(null)
      setReleasing(false)
      if (res.success) {
        await useLibrary.getState().refreshCounts()
        if (!api.isCurrent()) return
        await useLibrary.getState().refresh()
        if (!api.isCurrent()) return
        toast('Original überschrieben & zugeschnitten', 'success')
        onOverwritten?.(res.durationSecs ?? Math.max(0, end - start), res.size ?? item.size)
        onClose()
      } else if (res.error !== 'cancelled') {
        toast(res.error || 'Überschreiben fehlgeschlagen', 'error')
      }
    } catch (error) {
      if (api.isCurrent()) { setProgress(null); setReleasing(false); toast(String(error), 'error') }
    }
  }

  const busy = progress !== null || releasing
  const dirty = start > 0 || Math.abs(end - duration) > 0.1
  const requestClose = (): void => { if (!busy && (!dirty || confirm('Ungespeicherten Zuschnitt verwerfen?'))) onClose() }

  return (
    <>
      <Modal title="Video zuschneiden" onClose={requestClose} dismissible={!busy} width={1040}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-xs text-dim">Geschätzte Grösse nach Schnitt</div>
              <div className="text-2xl font-semibold text-text font-mono">≈ {fmtSize(estSize)}</div>
            </div>
            <div className="text-right text-xs text-dim">
              Original {fmtSize(item.size)} · {fmtDur(duration)}
            </div>
          </div>

          <video
            ref={videoRef}
            src={releasing ? undefined : fileUrl(item.path)}
            controls
            onLoadedMetadata={onMeta}
            onTimeUpdate={onTimeUpdate}
            onPlay={onPlay}
            aria-label="Zuschnitt-Vorschau"
            className="w-full max-h-[36vh] object-contain bg-black rounded-lg"
          />

          {/* Timeline */}
          <div className="pt-2 pb-1">
            <div ref={trackRef} aria-hidden="true" className="relative h-12 rounded-md bg-panel2 border border-line select-none">
              <div className="absolute inset-y-0 left-0 bg-black/40 rounded-l-md" style={{ width: `${pct(start)}%` }} />
              <div className="absolute inset-y-0 right-0 bg-black/40 rounded-r-md" style={{ width: `${100 - pct(end)}%` }} />
              <div className="absolute top-0 bottom-0 bg-accent/15 border-x-2 border-accent" style={{ left: `${pct(start)}%`, right: `${100 - pct(end)}%` }} />
              <div
                onPointerDown={(e) => { e.stopPropagation(); if (!busy) dragging.current = 'playhead' }}
                className="absolute top-0 bottom-0 w-0.5 -ml-px bg-white cursor-ew-resize z-20"
                style={{ left: `${pct(cur)}%` }}
              >
                <div className="absolute -top-1 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white" />
              </div>
              <div onPointerDown={() => { if (!busy) dragging.current = 'start' }} className="absolute top-0 bottom-0 w-3.5 -ml-1.5 cursor-ew-resize flex items-center justify-center z-10" style={{ left: `${pct(start)}%` }}>
                <div className="w-1.5 h-9 rounded bg-accent" />
              </div>
              <div onPointerDown={() => { if (!busy) dragging.current = 'end' }} className="absolute top-0 bottom-0 w-3.5 -ml-1.5 cursor-ew-resize flex items-center justify-center z-10" style={{ left: `${pct(end)}%` }}>
                <div className="w-1.5 h-9 rounded bg-accent" />
              </div>
            </div>
            <div className="flex justify-between mt-2 text-xs font-mono text-dim">
              <span>Start {fmtDur(start)}</span>
              <span className="text-text">Position {fmtDur(cur)} · Länge {fmtDur(Math.max(0, end - start))}</span>
              <span>Ende {fmtDur(end)}</span>
            </div>
          </div>

          <fieldset disabled={busy} className="grid grid-cols-2 gap-3 min-w-0">
            <label className="text-xs text-dim">Start (Sekunden)
              <input type="number" min={0} max={Math.max(0, end - 0.2)} step={0.1} value={Number(start.toFixed(2))}
                onChange={event => { const value = Math.max(0, Math.min(Number(event.target.value), end - 0.2)); setStart(value); if (videoRef.current) videoRef.current.currentTime = value }} className="field w-full mt-1" />
            </label>
            <label className="text-xs text-dim">Ende (Sekunden)
              <input type="number" min={start + 0.2} max={duration} step={0.1} value={Number(end.toFixed(2))}
                onChange={event => setEnd(Math.min(duration, Math.max(Number(event.target.value), start + 0.2)))} className="field w-full mt-1" />
            </label>
            <label className="text-xs text-dim col-span-2 flex items-center gap-3">Vorschauposition
              <input type="range" min={start} max={end || 0} step={0.1} value={Math.max(start, Math.min(cur, end))}
                aria-valuetext={`${fmtDur(cur)} von ${fmtDur(end)}`} onChange={event => { const value = Number(event.target.value); if (videoRef.current) videoRef.current.currentTime = value; setCur(value) }} className="flex-1 accent-accent" />
            </label>
          </fieldset>

          {releasing && progress === null && <p role="status" className="text-sm text-dim">Datei wird für den Zuschnitt freigegeben …</p>}
          {progress !== null && (
            <div>
              <div role="progressbar" aria-label="Verarbeitung" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined} className="h-2 bg-panel2 rounded-full overflow-hidden">
                <div className="h-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
              </div>
              <div className="text-xs text-dim mt-1 font-mono">{progress}%</div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {busy ? (
              <button type="button" disabled={releasing && progress === null} onClick={() => void Promise.resolve().then(() => api.mediaOps.cancel()).catch(error => { if (api.isCurrent()) toast(String(error), 'error') })} className="btn btn-secondary text-red-300">Abbrechen</button>
            ) : (
              <>
                <button type="button" onClick={requestClose} className="btn btn-secondary">Schliessen</button>
                <button type="button" onClick={() => void overwrite()} title="Kürzt das Original in-place (alle Tonspuren bleiben)" className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-red-600 text-white hover:bg-red-500">Original überschreiben</button>
                <button type="button" onClick={onSaveClick} className="btn btn-primary">Als neue Datei…</button>
              </>
            )}
          </div>
        </div>
      </Modal>

      {choosing && (
        <AudioTrackSelect
          tracks={tracks}
          actionLabel="Zuschneiden"
          onClose={() => setChoosing(false)}
          onConfirm={(ords) => {
            setChoosing(false)
            void doSave(ords)
          }}
        />
      )}
    </>
  )
}
