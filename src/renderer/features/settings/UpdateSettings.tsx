import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { UpdateInfo } from '@shared/types'
import { AppIcon } from '@/components/AppIcon'
import { useUi } from '@/stores/ui'
import { Modal } from '@/components/Modal'

const useUpdateState = create<{ update?: UpdateInfo }>(() => ({}))

/** Titlebar owns the one IPC subscription; Settings shares its snapshot. */
export function UpdateHint(): JSX.Element | null {
  const status = useUpdateState(s => s.update?.status)
  const showUpdates = useUi(s => s.showUpdates)
  useEffect(() => {
    let alive = true, eventReceived = false
    const api = window.api.app
    const off = api?.onUpdateState?.(update => {
      eventReceived = true
      useUpdateState.setState({ update })
    })
    void api?.updateState?.().then(update => {
      if (alive && !eventReceived) useUpdateState.setState({ update })
    }).catch(() => undefined)
    return () => { alive = false; off?.() }
  }, [])
  if (status !== 'available' && status !== 'ready') return null
  const label = status === 'ready' ? 'Update bereit zur Installation' : 'Update verfügbar'
  return <button type="button" className="icon-button bg-accent/10 text-accent"
    aria-label={label} title={label} onClick={showUpdates}><AppIcon name="download" /></button>
}

const statusLabels: Record<NonNullable<UpdateInfo['status']>, string> = {
  disabled: 'Öffentliche Updates noch nicht freigegeben', idle: 'Bereit zur Updateprüfung',
  checking: 'Suche nach Updates …', current: 'GlattTube ist aktuell', available: 'Update verfügbar',
  downloading: 'Update wird heruntergeladen', ready: 'Update bereit zur Installation',
  installing: 'GlattTube schliesst laufende Arbeiten ab', offline: 'Updatekanal offline oder nicht erreichbar',
  failed: 'Update fehlgeschlagen'
}

export function UpdateSettings({ version }: { version: string }): JSX.Element {
  const update = useUpdateState(s => s.update)
  const [confirm, setConfirm] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [automaticBusy, setAutomaticBusy] = useState(false)
  const status = update?.status ?? 'disabled'
  const api = window.api.app
  const action = (work: () => Promise<void>): void => {
    setActionError(false)
    void work().catch(() => setActionError(true))
  }
  const progress = update?.progress
  return <div className="space-y-3">
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-dim">
      <dt>Installierte Version</dt><dd>{update?.current || version || '…'}</dd>
      <dt>Neueste verfügbare Version</dt><dd>{update?.latest ?? 'Noch nicht ermittelt'}</dd>
      <dt>Letzte Überprüfung</dt><dd>{update?.lastChecked ? new Date(update.lastChecked).toLocaleString('de-CH') : 'Noch keine'}</dd>
    </dl>
    <p role="status" className="text-sm font-medium">{statusLabels[status]}</p>
    {(update?.error || actionError) && <p className="text-sm text-amber-300" role="alert">{update?.error ?? 'Die Aktion konnte nicht abgeschlossen werden.'}</p>}
    {status === 'disabled' ? <p className="text-xs text-dim">Diese Ausgabe wird manuell aktualisiert.</p> : <>
      <label className="flex items-center gap-2 min-h-9 text-sm">
        <input type="checkbox" className="accent-accent" checked={!!update?.automatic} disabled={automaticBusy}
          onChange={event => {
            setAutomaticBusy(true)
            const value = event.target.checked
            action(() => api.setAutomaticUpdates(value).finally(() => setAutomaticBusy(false)))
          }} />
        Automatisch nach Updates suchen
      </label>
      {status === 'downloading' && <div className="space-y-1">
        <progress className="scan-progress w-full h-2" value={progress?.percent} max={100} aria-label="Update-Download" />
        {progress && <p className="text-xs text-dim">
          {Math.floor(progress.percent)} % {progress.total > 0 ? ` · ${(progress.total / 1048576).toFixed(1)} MiB` : ''}
          {progress.bytesPerSecond > 0 ? ` · ${(progress.bytesPerSecond / 1048576).toFixed(1)} MiB/s` : ''}
        </p>}
      </div>}
      <div className="flex flex-wrap gap-2">
        {status !== 'ready' && status !== 'installing' && <button type="button" className="btn btn-secondary"
          disabled={status === 'checking' || status === 'downloading'} onClick={() => action(async () => { await api.checkUpdates() })}>Nach Updates suchen</button>}
        {update?.isNewer && (status === 'available' || status === 'failed') &&
          <button type="button" className="btn btn-primary" onClick={() => action(api.downloadUpdate)}>Update herunterladen</button>}
        {status === 'downloading' && <button type="button" className="btn btn-secondary" onClick={() => action(api.cancelUpdateDownload)}>Download abbrechen</button>}
        {status === 'ready' && <button type="button" className="btn btn-primary" onClick={() => setConfirm(true)}>Jetzt aktualisieren</button>}
      </div>
    </>}
    {update?.notes && <details><summary className="cursor-pointer text-sm">Patchnotes</summary>
      <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-sm text-dim">{update.notes}</p>
    </details>}
    {confirm && <Modal title="GlattTube aktualisieren" onClose={() => setConfirm(false)}>
      <p className="text-sm">GlattTube schliesst laufende Dateiaktionen ab, beendet die Anwendung und installiert Version {update?.latest}.</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>Abbrechen</button>
        <button type="button" className="btn btn-primary" onClick={() => { setConfirm(false); action(api.installUpdate) }}>Jetzt aktualisieren</button>
      </div>
    </Modal>}
  </div>
}
