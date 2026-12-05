import { memo, useMemo, useState } from 'react'
import { watcherCanRetry, type BackgroundTask, type WatchedFolder } from '@shared/tasks'
import { useTasks } from '@/stores/tasks'
import { useUi } from '@/stores/ui'
import { useLibrary } from '@/stores/library'
import { AppIcon } from './AppIcon'
import { Modal } from './Modal'
import { watcherPresentation, watcherReason } from './watcherPresentation'

const pageSize = 12
const control = 'btn-secondary text-xs'

function FolderRows({ folders, ready, onOpen }: { folders: WatchedFolder[]; ready: boolean; onOpen: (path: string) => void }): JSX.Element {
  const [limit, setLimit] = useState(pageSize)
  return <>
    <ul className="divide-y divide-line">{folders.slice(0, limit).map(folder => {
      const problem = folder.status === 'offline' || folder.status === 'problem'
      const current = ready && folder.status === 'current'
      const name = folder.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder.path
      return <li key={folder.path} className="py-2 flex items-start gap-2">
        <span className={problem ? 'text-amber-300' : current ? 'text-[var(--success)]' : 'text-dim'}>
          <AppIcon name={problem ? 'warning' : current ? 'check' : 'folder'} />
        </span>
        <div className="min-w-0">
          <p className="font-medium text-sm break-words">{name}</p>
          <p className="text-xs text-dim break-all">{folder.path}</p>
          <p className="text-sm mt-1">{problem ? watcherReason(folder.code) : current ? 'Änderungen werden erkannt.'
            : folder.status === 'disabled' ? 'Wird nur beim manuellen Scannen geprüft.'
              : folder.status === 'current' ? 'Überwachung momentan unterbrochen.' : 'Wartet auf eine Überprüfung.'}</p>
          {problem && <details className="mt-1 text-xs text-dim"><summary className="cursor-pointer">Technische Details</summary><p>{folder.code}</p></details>}
          {current && <button type="button" className={`${control} mt-1`} onClick={() => onOpen(folder.path)}>In der Mediathek öffnen</button>}
        </div>
      </li>
    })}</ul>
    {folders.length > limit && <button type="button" className={control} onClick={() => setLimit(value => value + pageSize)}>Weitere Ordner anzeigen</button>}
  </>
}

export const WatcherPanel = memo(function WatcherPanel({ task, showIssue, onManage }: {
  task: BackgroundTask; showIssue: boolean; onManage: () => void
}): JSX.Element {
  const retry = useTasks(s => s.retryWatcher), cancel = useTasks(s => s.cancel)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearError, setClearError] = useState(false)
  const historyTotal = useTasks(s => s.snapshot?.watcherHistoryTotal ?? 0)
  const refresh = useTasks(s => s.refresh)
  const watcher = task.watcher!
  const summary = watcherPresentation(task)
  const [issues, other] = useMemo(() => {
    const folders = watcher.folders ?? []
    return [folders.filter(f => f.status === 'offline' || f.status === 'problem'),
      folders.filter(f => f.status !== 'offline' && f.status !== 'problem')]
  }, [watcher.folders])
  const act = async (action: (id: string) => Promise<void>): Promise<void> => {
    setBusy(true)
    try { await action(task.id) } finally { setBusy(false) }
  }
  const openFolder = (path: string): void => {
    useLibrary.getState().setDirectory(path, path)
    useUi.getState().setView('home')
    onManage()
  }
  const clearHistory = async (): Promise<void> => {
    const api = window.api.session.bind()
    setBusy(true)
    setClearError(false)
    try {
      await api.tasks.clearWatcherHistory()
      if (api.isCurrent()) { setConfirmClear(false); refresh() }
    } catch { if (api.isCurrent()) setClearError(true) }
    finally { if (api.isCurrent()) setBusy(false) }
  }
  return <section aria-label="Ordnerüberwachung" data-task-id={task.id} data-task-state={task.state}
    className="rounded-lg border border-line p-3 mb-3 space-y-2">
    <h3 className="text-sm font-semibold">Ordnerüberwachung</h3>
    <p className="flex items-center gap-2 text-sm font-medium" role="status">
      <AppIcon name={summary.attention ? 'warning' : summary.monitored ? 'check' : 'folder'}
        className={summary.attention ? 'text-amber-300' : summary.monitored ? 'text-[var(--success)]' : 'text-dim'} />{summary.title}
    </p>
    {watcher.mode === 'live' && <p className="text-xs text-dim" aria-label="Ordnerstatus">
      {summary.monitored} überwacht · {summary.offline} nicht erreichbar · {summary.problems} mit Problemen{summary.checking ? ' · 1 laufende Überprüfung' : ''}
    </p>}
    {summary.offline > 0 && <p className="text-sm text-dim">Prüfe den Pfad, das Laufwerk oder die Netzwerkverbindung. GlattTube behält deine Bibliothekseinträge.</p>}
    {summary.attention && !summary.offline && <p className="text-sm text-dim">Prüfe die betroffenen Pfade und Zugriffsrechte. GlattTube behält deine Bibliothekseinträge.</p>}
    {watcher.mode === 'archive' && <p className="text-sm text-dim">Nur manuelle Scans. Aktualisiere dieses Archivprofil bei Bedarf über «Neu scannen».</p>}
    {issues.length > 0 && <FolderRows folders={issues} ready={false} onOpen={openFolder} />}
    {other.length > 0 && <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2 text-sm">{issues.length ? 'Weitere Ordner' : 'Ordner anzeigen'} ({other.length})</summary>
      {expanded && <FolderRows folders={other} ready={watcher.registration === 'ready'} onOpen={openFolder} />}
    </details>}
    <div className="flex flex-wrap gap-2">
      {watcherCanRetry(task) && <button type="button" className={control} title="Überwachung erneut starten"
        disabled={busy} onClick={() => void act(retry)}>Erneut prüfen</button>}
      {task.cancellable && <button type="button" className={control} disabled={busy || task.cancelRequested} onClick={() => void act(cancel)}>
        {task.cancelRequested ? 'Abbruch wird ausgeführt …' : 'Überprüfung abbrechen'}
      </button>}
      <button type="button" className={control} onClick={() => { onManage(); useUi.getState().setSettingsOpen(true) }}>Ordner verwalten</button>
    </div>
    {historyTotal > 0 ? <button type="button" className={control} onClick={() => setConfirmClear(true)}>
      <AppIcon name="trash" size={16} /> Verlauf löschen
    </button> : <p className="text-xs text-dim">Keine früheren Ordnerüberprüfungen.</p>}
    {confirmClear && <Modal title="Überwachungsverlauf löschen" dismissible={!busy} onClose={() => setConfirmClear(false)}>
      <p className="text-sm">Möchtest du den bisherigen Verlauf der Ordnerüberwachung löschen? Deine Ordner, Medien und die laufende Überwachung bleiben unverändert.</p>
      {clearError && <p role="alert" className="mt-2 text-sm text-amber-300">Der Verlauf konnte nicht gelöscht werden.</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmClear(false)}>Abbrechen</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void clearHistory()}>Verlauf löschen</button>
      </div>
    </Modal>}
    {(summary.attention || task.issues.length > 0) && <details open={showIssue || undefined} className="text-xs text-dim">
      <summary className="cursor-pointer py-1">Technische Details</summary>
      <p>Registrierung: {watcher.registration} · Abgleich: {watcher.reconciliation} · Versuche: {watcher.pass ?? 0}
        {watcher.retriesExhausted ? ' · Wiederholungen ausgeschöpft' : ''}</p>
      {task.issues.map(issue => <p key={issue.kind + issue.code} className="break-all whitespace-pre-wrap">{issue.code} ({issue.count}) {issue.detail}</p>)}
    </details>}
  </section>
})
