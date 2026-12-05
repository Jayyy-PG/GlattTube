import { watcherNeedsAttention, type BackgroundTask } from '@shared/tasks'

export function watcherReason(code?: string): string {
  switch (code) {
    case 'ENOENT': return 'Dieser Ordner wurde nicht gefunden. Er wurde möglicherweise verschoben oder umbenannt.'
    case 'ENODEV':
    case 'ENXIO': return 'Das Laufwerk ist momentan nicht verfügbar. Prüfe, ob es verbunden ist.'
    case 'ENOTDIR': return 'Am gespeicherten Pfad befindet sich kein Ordner.'
    case 'EACCES':
    case 'EPERM': return 'GlattTube hat keine Berechtigung, auf diesen Ordner oder einen Eintrag darin zuzugreifen.'
    case 'ROOT_UNCONFIRMED': return 'Der Ordner konnte nicht vollständig überprüft werden. Die bisherigen Einträge bleiben erhalten.'
    default: return 'Dieser Ordner kann momentan nicht zuverlässig überwacht werden.'
  }
}

export function watcherPresentation(task: BackgroundTask) {
  const watcher = task.watcher!
  const folders = watcher.folders ?? []
  const offline = folders.filter(folder => folder.status === 'offline').length
  const problems = folders.filter(folder => folder.status === 'problem').length
  const checking = watcher.mode === 'live' && (watcher.registration === 'starting' || watcher.reconciliation === 'running')
  const monitored = watcher.registration === 'ready' ? folders.filter(folder => folder.status === 'current').length : 0
  let title: string
  if (watcher.mode === 'archive') title = 'Ordnerüberwachung ist deaktiviert'
  else if (watcher.mode === 'unconfigured') title = 'Keine Ordner eingerichtet'
  else if (offline) title = 'Einige Ordner sind nicht erreichbar'
  else if (watcherNeedsAttention(task) || task.counts.rootsIncomplete > 0 ||
    task.counts.filesystemErrors + task.counts.databaseErrors > 0) title = 'Ein Problem wurde festgestellt'
  else if (checking || watcher.reconciliation === 'pending') title = 'Ordner werden überprüft'
  else if (watcher.registration === 'ready' && watcher.reconciliation === 'complete' && monitored > 0 && monitored === folders.length) title = 'Alle Ordner sind aktuell'
  else title = watcher.registration === 'ready' ? 'Änderungen werden erkannt' : 'Überwachung momentan nicht verfügbar'
  return { title, offline, problems, monitored, checking, attention: title === 'Ein Problem wurde festgestellt' || offline > 0 }
}
