import { useEffect, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { Modal } from '@/components/Modal'
import { fmtDur, fmtSize } from '@/lib/format'
import { toast } from '@/stores/toast'

const PRESETS = [10, 25, 50, 100]

/**
 * Share a clip: optionally compress it to a target size (e.g. for Discord),
 * then reveal the resulting file in the Explorer so it can be dragged/uploaded.
 */
export function ShareDialog({ item, onClose }: { item: MediaItem; onClose: () => void }): JSX.Element {
  const api = window.api.session.bind()
  const [duration, setDuration] = useState(item.durationSecs ?? 0)
  const [compress, setCompress] = useState(true)
  const [targetMB, setTargetMB] = useState(10)
  const [progress, setProgress] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    api.mediaOps.onProgress(value => { if (alive && api.isCurrent()) setProgress(value) })
    if (!duration) void api.content.ensureDuration(item.id, item.path).then(d => { if (alive && api.isCurrent() && d) setDuration(d) }).catch(() => undefined)
    return () => { alive = false }
  }, [duration, item.id, item.path])

  const busy = progress !== null
  const dirty = targetMB !== 10 || !compress
  const requestClose = (): void => { if (!busy && (!dirty || confirm('Ungespeicherte Exporteinstellungen verwerfen?'))) onClose() }
  const originalFits = compress ? item.size <= targetMB * 1024 * 1024 : true

  const run = async (): Promise<void> => {
    try {
      // No compression (or original already small enough) → just reveal it.
      if (!compress || originalFits) {
        await window.api.shell.showInFolder(item.path)
        if (!api.isCurrent()) return
        toast('Im Explorer geöffnet – bereit zum Teilen', 'success')
        onClose()
        return
      }
      const output = await api.dialog.saveFile({
        defaultName: `${item.title}_${targetMB}mb.mp4`,
        filters: [{ name: 'Video', extensions: ['mp4'] }]
      })
      if (!output || !api.isCurrent()) return
      setProgress(0)
      const res = await api.mediaOps.compress({ input: item.path, output, targetMB, durationSecs: duration })
      if (!api.isCurrent()) return
      setProgress(null)
      if (res.success) {
        await window.api.shell.showInFolder(output)
        if (!api.isCurrent()) return
        toast(`Erfolgreich auf ~${targetMB} MB komprimiert – bereit zum Teilen`, 'success')
        onClose()
      } else if (res.error !== 'cancelled') {
        toast(res.error || 'Fehler beim Komprimieren', 'error')
      }
    } catch (error) {
      if (api.isCurrent()) { setProgress(null); toast(String(error), 'error') }
    }
  }

  return (
    <Modal title="Clip teilen" onClose={requestClose} dismissible={!busy} width={480}>
      <div className="flex flex-col gap-3">
        <p className="text-xs text-dim">
          Bereite den Clip zum Teilen vor (z. B. für Discord). Danach öffnet sich der Ordner mit der
          Datei, die du direkt hochladen/hineinziehen kannst.
        </p>

        <label className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${!compress ? 'border-accent bg-accent/5' : 'border-line'}`}>
          <input type="radio" name="share" disabled={busy} checked={!compress} onChange={() => setCompress(false)} className="mt-0.5 accent-accent" />
          <span>
            <span className="text-sm text-text font-medium">Ohne Kompression (Original)</span>
            <span className="block text-xs text-dim mt-0.5">Öffnet den Ordner des Originals ({fmtSize(item.size)}).</span>
          </span>
        </label>

        <label className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${compress ? 'border-accent bg-accent/5' : 'border-line'}`}>
          <input type="radio" name="share" disabled={busy} checked={compress} onChange={() => setCompress(true)} className="mt-0.5 accent-accent" />
          <span className="flex-1">
            <span className="text-sm text-text font-medium">Komprimieren auf Zielgrösse</span>
            <span className="block text-xs text-dim mt-0.5">Wähle die passende Dateigrösse für deinen Upload.</span>
          </span>
        </label>

        {compress && (
          <div className="flex flex-col gap-2 pl-1">
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((mb) => (
                <button key={mb} type="button" disabled={busy} aria-pressed={targetMB === mb} onClick={() => setTargetMB(mb)} className={`px-3 py-1.5 rounded-md text-sm border ${targetMB === mb ? 'bg-accent text-on-accent border-accent' : 'bg-panel2 text-text border-line hover:border-accent/50'}`}>
                  {mb} MB
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <input type="range" min={2} max={100} step={1} value={targetMB} disabled={busy} onChange={(e) => setTargetMB(Number(e.target.value))} className="flex-1 accent-accent" aria-label="Zielgrösse" />
              <span className="w-16 text-right font-mono text-sm text-text">{targetMB} MB</span>
            </div>
            <div className="text-xs text-dim">Länge {fmtDur(duration)} · Original {fmtSize(item.size)}{originalFits ? ' · passt bereits – wird ohne Kompression geteilt' : ''}</div>
          </div>
        )}

        {busy && (
          <div>
            <div role="progressbar" aria-label="Verarbeitung" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined} className="h-2 bg-panel2 rounded-full overflow-hidden">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
            </div>
            <div className="text-xs text-dim mt-1 font-mono">{progress}%</div>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {busy ? (
            <button type="button" onClick={() => void Promise.resolve().then(() => api.mediaOps.cancel()).catch(error => { if (api.isCurrent()) toast(String(error), 'error') })} className="btn btn-secondary text-red-300">Abbrechen</button>
          ) : (
            <>
              <button type="button" onClick={requestClose} className="btn btn-secondary">Abbrechen</button>
              <button type="button" onClick={() => void run()} disabled={compress && !originalFits && !duration} className="btn btn-primary">
                {compress && !originalFits ? 'Komprimieren & öffnen' : 'Ordner öffnen'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
