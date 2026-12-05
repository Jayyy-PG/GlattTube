/**
 * Cross-cutting safety net for the DB-per-profile architecture.
 *
 * A separate DB file per profile gives structural isolation for anything that
 * reads/writes synchronously — but several operations look like:
 *
 *   read active profile → await filesystem/FFmpeg work → write DB
 *
 * If the active profile changes during that await, the write must never land
 * in whichever DB happens to be open afterward. This module provides:
 *
 *  - an epoch, bumped when a switch starts, for short untracked writers
 *    (thumbnails, duration probes) that just skip their write when stale;
 *  - a registry of tracked, profile-bound operations (scans, imports, file
 *    operations, exports, …). Every one gets its own id, cancel token and
 *    settle promise, is bound to the profile + DB file it started on, and
 *    must call assertWritable() synchronously right before each DB write;
 *  - a serialized switch coordinator that only swaps the DB connection once
 *    EVERY tracked operation has genuinely settled. A timeout never counts as
 *    "settled": the switch is refused instead, leaving DB, config and watcher
 *    exactly as they were.
 */

// ---- Epoch: bumped whenever a profile switch begins ---------------------------

import { randomUUID } from 'crypto'
import { AsyncLocalStorage } from 'async_hooks'
import type { ImportProgress } from '../../shared/types'
import { addTaskIssue, emptyTaskCounts, taskLabel, watcherCanRetry, watcherNeedsAttention, type BackgroundTask, type TaskChange, type TaskSnapshot } from '../../shared/tasks'

let epoch = 0
const operationContext = new AsyncLocalStorage<number>()
export const currentOperationId = (): number | undefined => operationContext.getStore()

/** Capture this at the start of an async job; check isStaleEpoch() before writing. */
export function currentEpoch(): number {
  return epoch
}

export function isStaleEpoch(captured: number): boolean {
  return captured !== epoch
}

// ---- Binding to the live app state (wired up in index.ts) ---------------------

export interface SessionBinding {
  /** Id of the profile whose database is currently open. */
  activeProfileId: () => string
  /** Absolute file of the currently open DB connection. */
  currentDbFile: () => string | null
}

let binding: SessionBinding = { activeProfileId: () => '', currentDbFile: () => null }

export function bindProfileSession(b: SessionBinding): void {
  binding = b
}

// ---- Tracked profile-bound operations -----------------------------------------

export interface CancelToken {
  cancelled: boolean
}

export type OperationKind = 'import' | 'rescan' | 'dedupe' | 'fileop' | 'trim' | 'export' | 'watcher'
export type OperationOutcome = 'completed' | 'cancelled' | 'failed'

/** The operation was refused before it started (a switch is running, or its profile is no longer active). */
export class OperationRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OperationRejectedError'
  }
}

/** A write was attempted after the operation's profile/DB stopped being the open one. */
export class StaleOperationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaleOperationError'
  }
}

export interface ProfileOperation {
  readonly id: number
  readonly kind: OperationKind
  readonly profileId: string
  /** Set when a profile switch cancels this operation (only if started as cancellable). */
  readonly token: CancelToken
  /** True once this operation should stop writing: cancelled, or its profile/DB is no longer open. */
  isStale(): boolean
  /** Throws StaleOperationError unless the DB this operation started on is still the open one. */
  assertWritable(): void
}

export interface OperationInfo {
  id: number
  kind: OperationKind
  profileId: string
  cancellable: boolean
  cancelRequested: boolean
  runningMs: number
}

interface Entry {
  op?: ProfileOperation
  running: boolean
  monitor?: boolean
  task?: BackgroundTask
  parentTaskId?: number
  onUserCancel?: () => void
  pendingStatus?: BackgroundTask['state']
  incompleteRoots?: number
  terminalOrder?: number
  closing?: Promise<void>
  cancellable: boolean
  startedAt: number
  settled: Promise<OperationOutcome>
}

// One registry: live writers, watcher monitors and bounded terminal history.
const entries = new Map<number, Entry>()
const runningEntries = (): (Entry & { op: ProfileOperation })[] => [...entries.values()].filter(
  (e): e is Entry & { op: ProfileOperation } => e.running && !!e.op)
let nextOpId = 1
let nextTerminalOrder = 1
/**
 * Admission state of the session:
 *  - active: operations and writers may start;
 *  - quiescing: a switch is waiting for running work to settle — nothing new
 *    may start (this closes the window in which a writer admitted after the
 *    epoch bump would carry the NEW epoch into the next profile);
 *  - switching: watcher/DB/config are being swapped.
 * Back to active when the switch finished, failed or was refused.
 */
export type SessionPhase = 'active' | 'quiescing' | 'switching'
let phase: SessionPhase = 'active'
let shuttingDown = false

function infoOf(e: Entry & { op: ProfileOperation }): OperationInfo {
  return {
    id: e.op.id,
    kind: e.op.kind,
    profileId: e.op.profileId,
    cancellable: e.cancellable,
    cancelRequested: e.op.token.cancelled,
    runningMs: Date.now() - e.startedAt
  }
}

/**
 * Run `work` as a tracked operation bound to `profileId`. Rejects with
 * OperationRejectedError (without running anything) while a profile switch is
 * in progress or when `profileId` is no longer the active profile — so a
 * caller that captured a profile id before an await can never start writing
 * into a different profile's database.
 *
 * `cancellable` operations (scans) get their token set when a switch begins
 * and are expected to stop cooperatively. Non-cancellable ones (a file move
 * half-way through) are simply waited for.
 */
export function runProfileOperation<T>(
  kind: OperationKind,
  profileId: string,
  work: (op: ProfileOperation) => Promise<T>,
  opts: { cancellable?: boolean; visible?: boolean; parentTaskId?: number; onUserCancel?: () => void } = {}
): Promise<T> {
  if (phase !== 'active') {
    return Promise.reject(new OperationRejectedError('Profilwechsel läuft – bitte gleich erneut versuchen.'))
  }
  const activeId = binding.activeProfileId()
  if (activeId && profileId !== activeId) {
    return Promise.reject(new OperationRejectedError('Das Profil dieses Vorgangs ist nicht mehr aktiv.'))
  }

  const startEpoch = epoch
  const dbFile = binding.currentDbFile()
  const token: CancelToken = { cancelled: false }
  const bound = (): boolean =>
    epoch === startEpoch && binding.currentDbFile() === dbFile && (!activeId || binding.activeProfileId() === profileId)
  const op: ProfileOperation = {
    id: nextOpId++,
    kind,
    profileId,
    token,
    isStale: () => token.cancelled || !bound(),
    assertWritable: () => {
      if (!bound()) {
        throw new StaleOperationError(`Vorgang #${op.id} (${kind}) gehört zu einem nicht mehr aktiven Profil.`)
      }
    }
  }

  // Registered BEFORE work starts, so it is visible to a switch from the first tick.
  const entry: Entry = {
    op,
    running: true,
    parentTaskId: opts.parentTaskId,
    onUserCancel: opts.onUserCancel,
    task: opts.parentTaskId || opts.visible === false || (kind === 'watcher' && opts.visible !== true) ? undefined : makeTask(op.id, profileId, kind, opts.cancellable ?? false),
    cancellable: opts.cancellable ?? false,
    startedAt: Date.now(),
    settled: Promise.resolve('completed')
  }
  entries.set(op.id, entry)
  if (entry.task) taskChanged()

  let result: Promise<T>
  try {
    result = operationContext.run(op.id, () => Promise.resolve(work(op)))
  } catch (e) {
    result = Promise.reject(e)
  }
  entry.settled = result
    .then(
      (value): OperationOutcome => {
        const r = value as { ok?: boolean; success?: boolean; partial?: boolean | number; failed?: number; total?: number; copied?: number; moved?: number; incompleteRoots?: number; error?: string; errors?: string[] } | undefined
        if (entry.task && r?.incompleteRoots && r.incompleteRoots > 0) {
          entry.incompleteRoots = r.incompleteRoots
          if (!entry.task.issues.length) addTaskIssue(entry.task.issues, 'recovery', 'ROOTS_UNCONFIRMED',
            'Der abschliessende Abgleich wurde konservativ ausgelassen; bestehende Einträge bleiben erhalten.', r.incompleteRoots)
        }
        const partial = !!r?.partial || !!r?.failed && !!((r.copied ?? 0) + (r.moved ?? 0))
        const failed = r?.ok === false || r?.success === false || !!r?.failed
        if (entry.task && kind === 'export' && r) {
          entry.task.result = { durationMs: 0, cancelled: false, allRootsProcessed: null,
            copied: r.copied, moved: r.moved, partial: typeof r.partial === 'number' ? r.partial : undefined, failed: r.failed }
        }
        if (entry.task && (partial || failed)) {
          entry.pendingStatus = partial ? 'partial' : 'failed'
          addTaskIssue(entry.task.issues, 'other', 'OPERATION_RESULT', r?.error ?? r?.errors?.[0], r?.failed || 1)
        }
        // A cancellation request cannot undo a confirmed final atomic transfer.
        const fullyTransferred = kind === 'export' && typeof r?.total === 'number' &&
          (r.copied ?? 0) + (r.moved ?? 0) === r.total && !failed && !partial
        return token.cancelled && !fullyTransferred && !entry.task?.transfer ? 'cancelled' : failed && !partial ? 'failed' : 'completed'
      },
      (e): OperationOutcome => {
        if (!(e instanceof StaleOperationError) && !token.cancelled) {
          // A normally hidden automatic write still exposes a real failure.
          if (!entry.task && !entry.parentTaskId) {
            entry.task = makeTask(op.id, profileId, kind, false)
            entry.task.startedAt = entry.startedAt
          }
          const task = taskFor(entry)
          const code = (e as { code?: string })?.code ?? 'UNKNOWN'
          // Import already supplies affected-media counts. Other SQLite writes
          // (e.g. a live retirement transaction) still need one real error.
          if (task && code.startsWith('SQLITE') && !task.counts.databaseErrors) task.counts.databaseErrors = 1
          if (task && !task.issues.length) addTaskIssue(task.issues, code.startsWith('SQLITE') ? 'database' : kind === 'watcher' ? 'worker' : 'database', code, String(e))
        }
        return !taskFor(entry)?.transfer && (e instanceof StaleOperationError || token.cancelled) ? 'cancelled' : 'failed'
      }
    )
    .then((outcome) => {
      entry.running = false
      const task = taskFor(entry)
      if (task) {
        const state = terminalState(task, outcome, entry.pendingStatus)
        task.result = { ...task.result, durationMs: Date.now() - (task.watcher?.passStartedAt ?? task.startedAt), cancelled: outcome === 'cancelled',
          allRootsProcessed: outcome !== 'completed' || entry.incompleteRoots ? false : rootsProcessed(task) }
        if (entry.task) {
          task.state = state
          task.completedAt = Date.now()
          entry.terminalOrder = nextTerminalOrder++
        } else {
          // The monitor outlives its child. Keep the child's actual result for
          // stop/profile-switch finalization, even if transport cleanup changes.
          const parent = entries.get(entry.parentTaskId!)
          if (parent) parent.pendingStatus = state
        }
        task.updatedAt = Date.now()
        task.cancelRequested ||= token.cancelled
        task.revision++
        task.cancellable = false
        taskChanged()
      }
      if (!entry.task) entries.delete(op.id)
      trimTaskHistory()
      return outcome
    })
  // An invoke resolving also guarantees that its terminal snapshot is visible.
  return result.then(async value => { await entry.settled; return value }, async error => { await entry.settled; throw error })
}

/** Snapshot of all tracked operations still running. */
export function listOperations(): OperationInfo[] {
  return runningEntries().map(infoOf)
}

/** Settle promise of one tracked operation (resolves with its outcome, never rejects). */
export function operationOutcome(id: number): Promise<OperationOutcome> | null {
  const entry = entries.get(id)
  return entry?.running ? entry.settled : null
}

export type WaitResult = { settled: true } | { settled: false; pending: OperationInfo[] }

/**
 * Wait until every tracked operation matching `filter` has settled, or until
 * `timeoutMs` elapses. On timeout the still-running operations are returned —
 * a timeout is NEVER reported as settled.
 */
export async function waitForOperations(
  timeoutMs: number,
  filter: (op: OperationInfo) => boolean = () => true
): Promise<WaitResult> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const waiting = runningEntries().filter((e) => filter(infoOf(e)))
    if (!waiting.length) return { settled: true }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { settled: false, pending: waiting.map(infoOf) }
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, remaining)
    })
    await Promise.race([Promise.all(waiting.map((e) => e.settled)), timedOut])
    clearTimeout(timer)
    // Loop re-checks: settled entries have removed themselves from `active`.
  }
}

/** Request cooperative cancellation of every cancellable operation. */
function cancelOperations(): void {
  for (const e of runningEntries()) if (e.cancellable) {
    e.op.token.cancelled = true
    const task = taskFor(e)
    if (task) { task.cancelRequested = true; task.revision++; taskChanged() }
  }
}

// ---- Observable tasks (same operation registry, session-only history) --------
const taskSession = randomUUID()
let taskSequence = 0
let taskTimer: ReturnType<typeof setTimeout> | undefined
const taskListeners = new Set<(change: TaskChange) => void>()
function taskChanged(): void {
  taskSequence++
  if (!taskListeners.size) return
  taskTimer ??= setTimeout(() => {
    taskTimer = undefined
    const change = { sessionId: taskSession, sequence: taskSequence }
    for (const listener of taskListeners) listener(change)
  }, 200)
  taskTimer.unref?.()
}
export function subscribeTaskChanges(listener: (change: TaskChange) => void): () => void {
  taskListeners.add(listener)
  return () => {
    taskListeners.delete(listener)
    if (!taskListeners.size) { clearTimeout(taskTimer); taskTimer = undefined }
  }
}
function makeTask(id: number, profileId: string, kind: OperationKind, cancellable: boolean): BackgroundTask {
  return { id: `${taskSession}:${id}`, revision: 1, profileId, kind, state: 'running', phase: 'processing',
    startedAt: Date.now(), updatedAt: Date.now(), cancellable, cancelRequested: false,
    cancelReason: cancellable ? undefined : 'Dieser Schritt muss sicher abgeschlossen werden; bitte warten.',
    counts: emptyTaskCounts(), knownTotal: null, issues: [] }
}
function taskFor(entry: Entry): BackgroundTask | undefined {
  return entry.parentTaskId ? entries.get(entry.parentTaskId)?.task : entry.task
}
export function operationHasTransferFault(id?:number): boolean {
  const entry=id === undefined ? undefined : entries.get(id)
  return !!entry && !!taskFor(entry)?.transfer
}

/** Transport failure belongs to the captured operation, never the currently open profile. */
export function reportTransferFault(id:number | undefined, evidence?: {id:string;state:'verifying'|'unresolved'|'terminated';detail:string;attempts?:number;retryable?:boolean}, expected?: {profileId:string;taskId:string}): boolean {
  const entry = id === undefined ? undefined : entries.get(id)
  if(!entry?.op || !entry.running) return false
  const task = taskFor(entry)
  if(expected) return !!task && task.profileId === expected.profileId && task.id === expected.taskId
  if(!evidence) return false
  if(!task) entry.task = makeTask(entry.op.id,entry.op.profileId,entry.op.kind,false)
  const visible = taskFor(entry)!
  visible.transfer = {id:evidence.id,state:evidence.state === 'terminated' ? 'reconciled' : evidence.state,attempts:evidence.attempts,retryable:evidence.retryable}
  visible.state = 'waiting'; visible.phase = 'finishing'; visible.cancellable = false
  visible.cancelRequested = false; entry.cancellable = false
  visible.cancelReason = 'Der native Abschluss muss unabhängig bestätigt werden. Ein Abbruch kann diese Prüfung nicht umgehen.'
  const issue = visible.issues.find(i=>i.code === 'TRANSFER_OWNER_LOST')
  const detail = `Operation ${entry.op.id}; profile ${entry.op.profileId}; transfer ${evidence.id}; ${evidence.detail}`.slice(0,600)
  const action = evidence.state === 'unresolved'
    ? evidence.retryable === false ? 'Prüfungen ausgeschöpft. Technische Details sichern und den Rechner regulär neu starten; Quelle und Ziel danach prüfen. Keine Freigabe erzwingen.' : 'Zugriffsrechte prüfen und „Abschluss erneut prüfen“ wählen (höchstens drei Prüfungen). Bleibt der Nachweis unmöglich: technische Details sichern und den Rechner regulär neu starten; Quelle und Ziel danach prüfen. Keine Freigabe erzwingen.'
    : evidence.state === 'terminated' ? 'Native Aktivität ist beendet oder wurde nie freigegeben. Quelle und Ziel prüfen; ein erfolgreicher Move wird ohne Rückmeldung nicht angenommen.'
      : 'Die Prozessidentität wird unabhängig geprüft. Weitere Dateiübertragungen sind vorübergehend gesperrt; Stöbern und Wiedergabe bleiben möglich.'
  const message=evidence.state === 'terminated' ? 'Dateitransfer: Abschlussmeldung verloren; das Dateiergebnis bleibt ungewiss.'
    : evidence.state === 'unresolved' ? 'Dateitransfer ungeklärt. Weitere Dateiübertragungen bleiben gesperrt.'
      : 'Dateitransfer konnte nicht sicher abgeschlossen werden. Der Abschlussstatus wird geprüft.'
  if(issue) { issue.detail=detail; issue.action=action; issue.message=message }
  else visible.issues.push({kind:'recovery',code:'TRANSFER_OWNER_LOST',count:1,message,action,detail})
  visible.updatedAt=Date.now(); visible.revision++; taskChanged()
  return true
}
function rootsProcessed(task: BackgroundTask): boolean | null {
  return task.counts.roots ? task.counts.rootsCompleted === task.counts.roots && !task.counts.rootsIncomplete : null
}
function terminalState(task: BackgroundTask, outcome: OperationOutcome, pending?: BackgroundTask['state']): BackgroundTask['state'] {
  const committed = task.counts.imported + task.counts.indexed + (task.result?.moved ?? 0) + (task.result?.copied ?? 0)
  if (outcome === 'cancelled') return committed || pending === 'partial' || task.result?.partial ? 'partial' : 'cancelled'
  if (outcome === 'failed') return committed ? 'partial' : 'failed'
  return pending ?? 'completed'
}
function trimTaskHistory(): void {
  const terminal = [...entries].filter(([, e]) => !e.running && !e.monitor)
    .sort(([, a], [, b]) => (a.terminalOrder ?? 0) - (b.terminalOrder ?? 0))
  for (const [id] of terminal.slice(0, Math.max(0, terminal.length - 32))) entries.delete(id)
}
export function updateTaskProgress(id: number, progress: ImportProgress): void {
  const entry = entries.get(id), task = entry && taskFor(entry)
  if (!entry?.running || !task) return
  task.phase = progress.status && progress.status !== 'running' ? 'finishing'
    : progress.phase === 'scan' ? 'scanning' : progress.phase === 'import' ? 'importing' : 'reconciling'
  if (progress.counts) task.counts = { ...task.counts, ...progress.counts }
  task.knownTotal = progress.total
  if (progress.issues) task.issues = progress.issues.map(issue => ({ ...issue }))
  if (progress.status && progress.status !== 'running') entry.pendingStatus = progress.status
  task.updatedAt = Date.now(); task.revision++; taskChanged()
}
export function createWatcherTask(profileId: string, mode: 'live' | 'archive' | 'unconfigured'): number {
  const id = nextOpId++, task = makeTask(id, profileId, 'watcher', false)
  task.state = mode === 'live' ? 'running' : 'idle'; task.phase = 'initializingWatcher'
  task.watcher = { mode, registration: mode === 'live' ? 'starting' : 'stopped',
    reconciliation: mode === 'live' ? 'pending' : 'stopped', retriesExhausted: false }
  entries.set(id, { running: false, monitor: true, task, cancellable: false, startedAt: task.startedAt, settled: Promise.resolve('completed') })
  taskChanged(); return id
}
export function updateWatcherTask(id: number, update: Partial<Pick<BackgroundTask, 'state' | 'phase' | 'cancellable'>> & { watcher?: BackgroundTask['watcher']; issue?: { stage: 'worker' | 'recovery'; code: string; detail: string } }): void {
  const entry = entries.get(id), task = entry?.task
  if (!task || task.completedAt || entry.closing) return
  const { issue, ...patch } = update
  if (patch.watcher?.pass && patch.watcher.pass !== task.watcher?.pass) {
    task.counts = emptyTaskCounts(); task.issues = []; task.result = undefined; task.knownTotal = null
    task.cancelRequested = false
    entry.pendingStatus = undefined
  }
  Object.assign(task, patch)
  if (task.watcher?.reconciliation === 'cancelled' || task.watcher?.reconciliation === 'complete') {
    task.cancelRequested = false
    task.result = { durationMs: Date.now() - (task.watcher.passStartedAt ?? task.startedAt), cancelled: task.watcher.reconciliation === 'cancelled',
      allRootsProcessed: task.watcher.reconciliation === 'cancelled' ? false : rootsProcessed(task) }
    task.knownTotal = null
  }
  if (issue) addTaskIssue(task.issues, issue.stage, issue.code, issue.detail)
  task.updatedAt = Date.now(); task.revision++; taskChanged()
}
export function stopWatcherTask(id: number, workerClosed: Promise<unknown> = Promise.resolve()): Promise<void> {
  const entry = entries.get(id)
  if (!entry?.task) return Promise.resolve()
  if (entry.closing) return entry.closing
  const task = entry.task, children = runningEntries().filter(e => e.parentTaskId === id)
  task.state = 'waiting'; task.phase = 'finishing'; task.cancellable = false
  task.cancelRequested ||= children.length > 0
  task.revision++; taskChanged()
  entry.closing = Promise.all([workerClosed, ...children.map(e => e.settled)]).then(() => {
    entry.monitor = false
    const cancelled = !!task.result?.cancelled || children.some(e => e.op.token.cancelled)
    const failed = entry.pendingStatus === 'failed' || task.watcher?.retriesExhausted || task.counts.databaseErrors + task.counts.filesystemErrors > 0
    task.state = terminalState(task, cancelled ? 'cancelled' : failed ? 'failed' : 'completed',
      entry.pendingStatus ?? (task.watcher?.reconciliation === 'degraded' || task.counts.rootsIncomplete ? 'partial' : undefined))
    task.result = { ...task.result, durationMs: Date.now() - (task.watcher?.passStartedAt ?? task.startedAt), cancelled,
      allRootsProcessed: task.result?.allRootsProcessed === false || task.state !== 'completed' ? false : rootsProcessed(task) }
    task.completedAt = task.updatedAt = Date.now(); task.cancelRequested = false
    if (task.watcher) task.watcher = { ...task.watcher, registration: 'stopped', reconciliation: 'stopped' }
    entry.terminalOrder = nextTerminalOrder++
    task.revision++; taskChanged(); trimTaskHistory()
  })
  return entry.closing
}
export function watcherTaskRetryable(profileId: string, id: string): boolean {
  return [...entries.values()].some(e => e.monitor && !e.closing && e.task?.profileId === profileId && e.task.id === id &&
    watcherCanRetry(e.task))
}
export function clearWatcherHistory(profileId: string): number {
  let removed = 0
  for (const [id, entry] of entries) {
    if (entry.task?.profileId !== profileId || entry.task.kind !== 'watcher' ||
      entry.task.completedAt === undefined || entry.running || entry.monitor) continue
    entries.delete(id)
    removed++
  }
  if (removed) taskChanged()
  return removed
}
export function cancelTask(profileId: string, id: string): boolean {
  const owner = [...entries.values()].find(e => e.task?.id === id && e.task.profileId === profileId)
  if (!owner?.task || !owner.task.cancellable || owner.task.completedAt || owner.task.cancelRequested) return false
  const child = owner.monitor ? runningEntries().find(e => e.parentTaskId && taskFor(e) === owner.task) : owner
  if (!child?.op || !child.running || !child.cancellable) return false
  child.op.token.cancelled = true; owner.task.cancelRequested = true
  owner.task.revision++
  child.onUserCancel?.()
  taskChanged(); return true
}
export function taskSnapshot(profileId: string, offset = 0, limit = 32): TaskSnapshot {
  offset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 50)) : 32
  const all = [...entries.values()].reverse().filter(e => e.task?.profileId === profileId)
    .sort((a, b) => Number(!!a.task!.completedAt) - Number(!!b.task!.completedAt) ||
      (a.task!.completedAt ? (b.terminalOrder ?? 0) - (a.terminalOrder ?? 0) : b.task!.startedAt - a.task!.startedAt))
    .map(e => e.task!)
  offset = Math.min(offset, Math.max(0, Math.floor((all.length - 1) / limit) * limit))
  const live = all.filter(t => !t.completedAt && (t.state === 'running' || t.state === 'queued' || t.state === 'waiting'))
  const attention = all.filter(t => t.transfer || t.state === 'failed' || t.state === 'partial' || watcherNeedsAttention(t)).length
  const monitor = all.find(t => !t.completedAt && t.watcher)
  const lastResult = all.find(t => t.completedAt)
  const first = live.find(t=>t.transfer) ?? live[0] ?? all.find(t => !t.completedAt && t.watcher?.retriesExhausted)
    ?? (lastResult && (lastResult.state === 'failed' || lastResult.state === 'partial') ? lastResult : all[0])
  return { sessionId: taskSession, sequence: taskSequence, context: { __profile: profileId, __generation: currentActionGeneration() },
    tasks: structuredClone(all.slice(offset, offset + limit)), monitor: monitor && structuredClone(monitor), total: all.length, offset,
    watcherHistoryTotal: all.filter(task => task.kind === 'watcher' && task.completedAt !== undefined).length,
    summary: { label: first ? taskLabel(first) : 'Bereit', busy: !live.some(t=>t.transfer) && live.some(t => t.state === 'running'), active: live.length, attention,
      rescanning: live.some(t => t.kind === 'rescan') } }
}

// ---- Profile switch coordinator -----------------------------------------------

/** The app-specific side effects of a switch, injected so the ordering is testable. */
export interface SwitchSteps {
  stopWatcher: () => void
  /** Open the profile's DB. Must leave the previous connection open and current if it throws. */
  openDb: (profileId: string) => void
  /** Persist the profile as active in the config. */
  persistActive: (profileId: string) => void
  startWatcher: (profileId: string) => void
}

export type SwitchResult =
  | { ok: true; profileId: string; changed: boolean }
  | { ok: false; reason: 'busy' | 'failed'; error: string; pending?: OperationInfo[] }

/** Per-phase wait budget before a switch gives up instead of interrupting work. */
export const SWITCH_WAIT_MS = 30000

let lifecycleChain: Promise<unknown> = Promise.resolve()

/**
 * Serialize profile-lifecycle changes (switch, removal of the active profile):
 * a second request starts only after the first has fully finished, so two
 * switches can never interleave their stop/open/persist steps.
 * Never call runExclusive from inside another runExclusive callback.
 */
export function runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = lifecycleChain.then(() => fn())
  lifecycleChain = run.catch(() => undefined)
  return run
}

/** Close admission without invalidating the already admitted physical writers. */
export async function closeShutdownAdmission(): Promise<void> {
  await runExclusive(() => {
    shuttingDown = true
    phase = 'quiescing'
    actionGeneration++
  })
}

function safeStartWatcher(steps: SwitchSteps, profileId: string): void {
  try {
    steps.startWatcher(profileId)
  } catch (e) {
    console.error('[GlattTube] watcher start failed:', (e as Error).message)
  }
}

function busyResult(pending: OperationInfo[]): SwitchResult {
  const kinds = [...new Set(pending.map((p) => p.kind))].join(', ')
  return {
    ok: false,
    reason: 'busy',
    error: `Profilwechsel abgebrochen: ${pending.length} Vorgang/Vorgänge laufen noch (${kinds}). Bitte warten und erneut versuchen.`,
    pending
  }
}

/**
 * Switch to `targetId`. Must run inside runExclusive (switchProfile does that).
 *
 *   1. block new operations from starting;
 *   2. wait for non-cancellable writers (moves, exports, …) — they still write
 *      to the correct, still-open DB. Nothing has been cancelled yet, so
 *      giving up here costs nothing;
 *   3. bump the epoch (stale-guards untracked writers) and cancel scans, then
 *      wait for every tracked operation to settle;
 *   4. only now: stop watcher → open new DB (atomic) → persist config →
 *      start the new profile's watcher. A failure rolls back to the previous
 *      DB/config/watcher.
 *
 * If step 2 or 3 times out, the switch is refused: DB, config and watcher are
 * left untouched, and late writes of the cancelled operations are rejected by
 * assertWritable() because the epoch has moved on.
 */
export async function performSwitch(
  targetId: string,
  steps: SwitchSteps,
  opts: { waitMs?: number } = {}
): Promise<SwitchResult> {
  if (shuttingDown) return { ok: false, reason: 'busy', error: 'GlattTube wird beendet.' }
  const prevId = binding.activeProfileId()
  if (targetId === prevId) return { ok: true, profileId: targetId, changed: false }
  const waitMs = opts.waitMs ?? SWITCH_WAIT_MS

  actionGeneration += 1
  phase = 'quiescing'
  try {
    const writers = await waitForOperations(waitMs, (o) => !o.cancellable)
    if (!writers.settled) return busyResult(writers.pending)

    epoch += 1
    cancelOperations()
    const all = await waitForOperations(waitMs)
    if (!all.settled) return busyResult(all.pending)

    phase = 'switching'
    steps.stopWatcher()
    try {
      steps.openDb(targetId)
    } catch (e) {
      safeStartWatcher(steps, prevId)
      return { ok: false, reason: 'failed', error: `Profil-Datenbank konnte nicht geöffnet werden: ${(e as Error).message}` }
    }
    try {
      steps.persistActive(targetId)
      if (binding.activeProfileId() !== targetId) throw new Error('aktives Profil wurde nicht übernommen')
    } catch (e) {
      try {
        steps.openDb(prevId)
      } catch (rollback) {
        console.error('[GlattTube] switch rollback failed:', (rollback as Error).message)
      }
      safeStartWatcher(steps, prevId)
      return { ok: false, reason: 'failed', error: `Profilwechsel fehlgeschlagen: ${(e as Error).message}` }
    }
    safeStartWatcher(steps, targetId)
    return { ok: true, profileId: targetId, changed: true }
  } finally {
    phase = 'active'
    notifyAdmissionOpen()
  }
}

/** Serialized profile switch — see performSwitch. */
export function switchProfile(
  targetId: string,
  steps: SwitchSteps,
  opts: { waitMs?: number } = {}
): Promise<SwitchResult> {
  return runExclusive(() => performSwitch(targetId, steps, opts))
}

/** True while a switch is between "block new operations" and "new profile active". */
// Separate from the writer epoch: admitted writers must finish in their original DB.
let actionGeneration = 0
export function currentActionGeneration(): number { return actionGeneration }

export function isSwitching(): boolean {
  return phase !== 'active'
}

export function currentPhase(): SessionPhase {
  return phase
}

let admissionWaiters: (() => void)[] = []

function notifyAdmissionOpen(): void {
  const waiters = admissionWaiters
  admissionWaiters = []
  for (const w of waiters) w()
}

/**
 * Resolves as soon as new operations may start again (immediately if they
 * may now). Used to replay work that was refused during a switch attempt —
 * e.g. watcher events — once the switch finished, failed or was refused.
 */
export function whenAdmissionOpen(): Promise<void> {
  if (phase === 'active') return Promise.resolve()
  return new Promise((resolve) => admissionWaiters.push(resolve))
}

// ---- Short untracked writers (thumbnails, duration probes) -------------------

/** Immutable profile/DB context captured when a short metadata writer is admitted. */
export interface WriterContext {
  readonly profileId: string
  readonly dbFile: string | null
  readonly epoch: number
  /**
   * True only while the exact profile AND DB file AND epoch captured at
   * admission are still the open ones — epoch equality alone never
   * authorizes a write (a context admitted mid-switch could otherwise carry
   * the new epoch into the next profile). Check synchronously right before
   * the write.
   */
  isValid: () => boolean
}

/**
 * Admit a short, untracked metadata writer (thumbnail/duration probe) that
 * does `await FFmpeg → write DB`. Returns null — nothing may be written — while
 * a switch is quiescing/switching, or if `expectedProfileId` is given and is
 * not the active profile. Such writers don't hold up a switch; their write is
 * simply skipped once the context is no longer valid.
 */
export function admitWriter(expectedProfileId?: string): WriterContext | null {
  if (phase !== 'active') return null
  const profileId = binding.activeProfileId()
  if (expectedProfileId !== undefined && expectedProfileId !== profileId) return null
  const dbFile = binding.currentDbFile()
  const admittedEpoch = epoch
  return {
    profileId,
    dbFile,
    epoch: admittedEpoch,
    isValid: () =>
      !shuttingDown && epoch === admittedEpoch && binding.currentDbFile() === dbFile && binding.activeProfileId() === profileId
  }
}
