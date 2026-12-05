import { useEffect, useState } from 'react'
import type { AudioTrackInfo, MediaItem } from '@shared/types'
import { Modal } from '@/components/Modal'
import { fmtDur, fmtSize } from '@/lib/format'
import { toast } from '@/stores/toast'
import { AudioTrackSelect } from './AudioTrackSelect'

const PRESETS = [10, 25, 50, 100]

export function CompressDialog({ item, onClose }: { item: MediaItem; onClose: () => void }): JSX.Element {
  const api = window.api.session.bind()
  const [duration, setDuration] = useState(item.durationSecs ?? 0)
  const [targetMB, setTargetMB] = useState(25)
  const [progress, setProgress] = useState<number | null>(null)
  const [tracks, setTracks] = useState<AudioTrackInfo[]>([])
  const [choosing, setChoosing] = useState(false)

  useEffect(() => {
    let alive = true
    api.mediaOps.onProgress(value => { if (alive && api.isCurrent()) setProgress(value) })
    void api.mediaOps.audioTracks(item.path).then(value => { if (alive && api.isCurrent()) setTracks(value) }).catch(() => undefined)
    if (!duration) {
      void api.content.ensureDuration(item.id, item.path).then(d => { if (alive && api.isCurrent() && d) setDuration(d) }).catch(() => undefined)
    }
    return () => { alive = false }
  }, [duration, item.id, item.path])

  const estBitrate = duration > 0 ? Math.max(100, Math.round((targetMB * 1024 * 1024 * 8 * 0.97) / duration / 1000) - 128) : 0

  const doSave = async (audio?: number[]): Promise<void> => {
    try {
      const output = await api.dialog.saveFile({
        defaultName: `${item.title}_${targetMB}mb.mp4`,
        filters: [{ name: 'Video', extensions: ['mp4'] }]
      })
      if (!output || !api.isCurrent()) return
      setProgress(0)
      const res = await api.mediaOps.compress({ input: item.path, output, targetMB, durationSecs: duration, audio })
      if (!api.isCurrent()) return
      setProgress(null)
      if (res.success) {
        toast('Erfolgreich komprimiert', 'success')
        onClose()
      } else if (res.error !== 'cancelled') {
        toast(res.error || 'Fehler beim Komprimieren', 'error')
      }
    } catch (error) {
      if (api.isCurrent()) { setProgress(null); toast(String(error), 'error') }
    }
  }

  const onSaveClick = (): void => {
    if (tracks.length > 1) setChoosing(true)
    else void doSave()
  }

  const busy = progress !== null
  const dirty = targetMB !== 25
  const requestClose = (): void => { if (!busy && (!dirty || confirm('Ungespeicherte Exporteinstellungen verwerfen?'))) onClose() }

  return (
    <>
      <Modal title="Video komprimieren" onClose={requestClose} dismissible={!busy} width={500}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((mb) => (
              <button
                key={mb}
                type="button"
                disabled={busy}
                aria-pressed={targetMB === mb}
                onClick={() => setTargetMB(mb)}
                className={`px-3 py-1.5 rounded-md text-sm border ${
                  targetMB === mb ? 'bg-accent text-on-accent border-accent' : 'bg-panel2 text-text border-line hover:border-accent/50'
                }`}
              >
                {mb} MB
              </button>
            ))}
          </div>
          <label className="text-xs text-dim">
            Zielgrösse (MB)
            <input
              type="number" disabled={busy} min={1} max={9999} value={targetMB}
              onChange={(e) => setTargetMB(Math.min(9999, Math.max(1, Number(e.target.value))))}
              className="w-full mt-1 bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
          </label>
          <div className="text-sm text-dim space-y-1">
            <div className="flex justify-between"><span>Original</span><span className="font-mono text-text">{fmtSize(item.size)}</span></div>
            <div className="flex justify-between"><span>Länge</span><span className="font-mono text-text">{fmtDur(duration)}</span></div>
            <div className="flex justify-between"><span>Video-Bitrate</span><span className="font-mono text-text">{estBitrate} kbps</span></div>
          </div>

          {busy && (
            <div>
              <div role="progressbar" aria-label="Verarbeitung" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined} className="h-2 bg-panel2 rounded-full overflow-hidden">
                <div className="h-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
              </div>
              <div className="text-xs text-dim mt-1 font-mono">{progress}%</div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {busy ? (
              <button type="button" onClick={() => void Promise.resolve().then(() => api.mediaOps.cancel()).catch(error => { if (api.isCurrent()) toast(String(error), 'error') })} className="btn btn-secondary text-red-300">Abbrechen</button>
            ) : (
              <>
                <button type="button" onClick={requestClose} className="btn btn-secondary">Schliessen</button>
                <button type="button" onClick={onSaveClick} disabled={!duration} className="btn btn-primary">Komprimieren…</button>
              </>
            )}
          </div>
        </div>
      </Modal>

      {choosing && (
        <AudioTrackSelect
          tracks={tracks}
          actionLabel="Komprimieren"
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
