import type { ImportCounts, ProfileContext } from './types'

export type TaskKind = 'import' | 'rescan' | 'dedupe' | 'fileop' | 'trim' | 'export' | 'watcher'
export type TaskState = 'queued' | 'running' | 'waiting' | 'idle' | 'completed' | 'partial' | 'cancelled' | 'failed'
export type TaskPhase = 'discovering' | 'scanning' | 'importing' | 'reconciling' | 'initializingWatcher' | 'processing' | 'finishing'
export interface TaskIssue {
  kind: 'filesystem' | 'missingFile' | 'offline' | 'database' | 'worker' | 'recovery' | 'other'
  code: string
  count: number
  message: string
  action: string
  /** A bounded sample; shown only in an explicitly expanded technical section. */
  detail?: string
}
export interface TaskCounts extends ImportCounts {
  updated: number
  alreadyPresent: number
  directories: number
  files: number
  roots: number
  rootsCompleted: number
  rootsIncomplete: number
}
export interface WatchedFolder {
  path: string
  status: 'current' | 'checking' | 'offline' | 'problem' | 'disabled'
  code?: string
}
export interface BackgroundTask {
  id: string
  revision: number
  profileId: string
  kind: TaskKind
  state: TaskState
  phase: TaskPhase
  startedAt: number
  updatedAt: number
  completedAt?: number
  cancellable: boolean
  cancelRequested: boolean
  cancelReason?: string
  counts: TaskCounts
  knownTotal: number | null
  issues: TaskIssue[]
  transfer?: { id:string; state:'verifying' | 'unresolved' | 'reconciled'; attempts?:number; retryable?:boolean }
  result?: { durationMs: number; allRootsProcessed: boolean | null; cancelled: boolean;
    copied?: number; moved?: number; partial?: number; failed?: number }
  watcher?: { registration: 'starting' | 'ready' | 'failed' | 'stopped'; reconciliation: 'pending' | 'running' | 'complete' | 'degraded' | 'cancelled' | 'stopped'; mode: 'live' | 'archive' | 'unconfigured'; retriesExhausted: boolean; pass?: number; passStartedAt?: number; folders?: WatchedFolder[] }
}
export interface TaskChange { sessionId: string; sequence: number }
export interface TaskSnapshot extends TaskChange {
  context: ProfileContext
  tasks: BackgroundTask[]
  monitor?: BackgroundTask
  watcherHistoryTotal?: number
  total: number
  offset: number
  summary: { label: string; busy: boolean; active: number; attention: number; rescanning: boolean }
}
export interface TasksApi {
  snapshot: (offset?: number, limit?: number) => Promise<TaskSnapshot>
  onChanged: (cb: (change: TaskChange) => void) => () => void
  cancel: (id: string) => Promise<boolean>
  retryWatcher: (id: string) => Promise<boolean>
  clearWatcherHistory: () => Promise<number>
  retryTransfer: (id:string) => Promise<boolean>
}
export const emptyTaskCounts = (): TaskCounts => ({ discovered: 0, attempted: 0, imported: 0, indexed: 0,
  ignored: 0, duplicates: 0, skipped: 0, filesystemErrors: 0, databaseErrors: 0,
  updated: 0, alreadyPresent: 0, directories: 0, files: 0, roots: 0, rootsCompleted: 0, rootsIncomplete: 0 })
export const terminalTask = (t: BackgroundTask): boolean => t.completedAt !== undefined
export function watcherCanRetry(task: BackgroundTask): boolean {
  const watcher = task.watcher
  return !terminalTask(task) && watcher?.mode === 'live' &&
    (watcher.retriesExhausted || watcher.reconciliation === 'cancelled')
}
export function watcherNeedsAttention(task: BackgroundTask): boolean {
  const watcher = task.watcher
  return watcher?.mode === 'live' && !terminalTask(task) && (
    watcher.retriesExhausted || watcher.registration === 'failed' || watcher.reconciliation === 'degraded' ||
    watcher.reconciliation === 'cancelled' || task.issues.length > 0 ||
    !!watcher.folders?.some(folder => folder.status === 'offline' || folder.status === 'problem'))
}
export function taskLabel(t: BackgroundTask): string {
  if(t.transfer && !terminalTask(t)) return t.transfer.state === 'unresolved' ? 'Dateitransfer ungeklärt' : 'Dateitransfer wird geprüft'
  if (t.cancelRequested && !terminalTask(t)) return 'Abbruch wird ausgeführt'
  if (t.watcher && !terminalTask(t)) {
    if (t.watcher.mode === 'archive') return 'Archiv: Live-Überwachung ausgeschaltet'
    if (t.watcher.mode === 'unconfigured') return 'Bereit – keine überwachten Ordner'
    if (t.watcher.retriesExhausted) return 'Ordnerüberwachung eingeschränkt'
    if (t.watcher.reconciliation === 'cancelled') return 'Abgleich abgebrochen – manuell fortsetzen'
    if (t.state === 'waiting') return t.issues.some(i => i.kind === 'offline') ? 'Auf Laufwerk warten' : 'Abgleich wartet'
    if (t.watcher.registration === 'starting') return 'Ordnerüberwachung wird gestartet'
    if (t.watcher.registration === 'failed') return 'Ordnerüberwachung wird wiederhergestellt'
    if (t.watcher.reconciliation !== 'complete') return 'Änderungen werden abgeglichen'
    return 'Bereit – vollständig abgeglichen'
  }
  if (t.state === 'completed') return 'Abgeschlossen'
  if (t.state === 'partial') return 'Teilweise abgeschlossen'
  if (t.state === 'cancelled') return 'Abgebrochen'
  if (t.state === 'failed') return 'Fehler'
  if (t.state === 'waiting') return 'Vorgang wartet'
  if (t.phase === 'finishing') return 'Vorgang wird abgeschlossen'
  if (t.phase === 'reconciling') return 'Änderungen werden abgeglichen'
  if (t.kind === 'rescan') return 'Bibliothek wird gescannt'
  if (t.kind === 'import') return 'Medien werden importiert'
  return 'Medien werden verarbeitet'
}
export const taskPhaseLabel: Record<TaskPhase, string> = { discovering: 'Medien suchen', scanning: 'Ordner scannen',
  importing: 'Medien eintragen', reconciling: 'Änderungen abgleichen', initializingWatcher: 'Überwachung registrieren',
  processing: 'Verarbeiten', finishing: 'Abschluss prüfen' }
export const taskKindLabel: Record<TaskKind, string> = { import: 'Import', rescan: 'Bibliotheksscan', dedupe: 'Duplikate prüfen',
  fileop: 'Dateiaktion', trim: 'Zuschnitt', export: 'Export', watcher: 'Ordnerüberwachung' }

/** Aggregate before throttling. Eight exact groups plus one overflow count, no per-file retention. */
export function addTaskIssue(issues: TaskIssue[], stage: 'filesystem' | 'database' | 'worker' | 'recovery' | 'other', code: string,
  detail?: string, count = 1, root = false): void {
  const kind: TaskIssue['kind'] = stage === 'filesystem' ? root && ['ENOENT', 'ENODEV', 'EIO', 'ENXIO'].includes(code) ? 'offline'
    : code === 'ENOENT' ? 'missingFile' : 'filesystem' : stage
  const existing = issues.find(i => i.kind === kind && i.code === code)
  if (existing) { existing.count += count; return }
  if (issues.length >= 8) {
    const overflow = issues.find(i => i.kind === 'other')
    if (overflow) overflow.count += count
    else issues.push({ kind: 'other', code: 'OTHER', count, message: 'Weitere Fehler sind aufgetreten.', action: 'Nach Beheben der Ursache erneut scannen.' })
    return
  }
  const text: Record<TaskIssue['kind'], [string, string]> = {
    offline: ['Ein Ordner oder Laufwerk ist nicht erreichbar.', 'Laufwerk verbinden und den Abgleich erneut starten.'],
    missingFile: ['Eine Datei ist während der Verarbeitung verschwunden.', 'Bei Bedarf die Datei wiederherstellen und erneut scannen.'],
    filesystem: ['Ein Ordner oder eine Datei konnte nicht gelesen werden.', 'Zugriffsrechte und Laufwerk prüfen, dann erneut scannen.'],
    database: ['Medien konnten nicht in der Datenbank gespeichert werden.', 'Freien Speicher und Datenbankzugriff prüfen, dann erneut scannen.'],
    worker: ['Die Ordnerüberwachung wurde unterbrochen.', 'Wiederherstellung abwarten; bei anhaltendem Fehler Überwachung erneut starten.'],
    recovery: ['Der Abgleich ist unvollständig; bestehende Einträge bleiben erhalten.', 'Laufwerk und Zugriffsrechte prüfen, dann den Abgleich erneut starten.'],
    other: ['Ein Vorgang konnte nicht abgeschlossen werden.', 'Technische Details prüfen und erneut versuchen.']
  }
  const message = code === 'ROOT_IDENTITY_UNVERIFIED'
    ? ['Die Identität einer Bibliothekswurzel konnte nicht bestätigt werden.', 'Quelle prüfen; historische Einträge bleiben erhalten.'] : text[kind]
  issues.push({ kind, code: code.slice(0, 64), count, message: message[0], action: message[1], detail: detail?.slice(0, 600) })
}
