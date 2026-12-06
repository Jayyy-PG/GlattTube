import { currentActionGeneration } from './profileSession'
import { promises as fs } from 'fs'
import { basename, sep } from 'path'
import type { BrowserWindow } from 'electron'
import { createWatcher, type WatcherTransport, watcherWorkerCount } from './watcherTransport'
import type { ScannedItem } from '../../shared/types'
import { ALL_EXTS, extOf, typeForExt } from './extensions'
import { findRoot, categoryForFile } from './categorize'
import { duplicatesToSkip, ingestBatch, importFolders } from './import'
import { withImportProgress } from './importProgress'
import { pruneMissing } from './maintenance'
import { countMediaUnderDir, mediaExistsByPath, retireMediaByPath } from '../db/queries'
import { getDb } from '../db/connection'
import {
  currentEpoch,
  isStaleEpoch,
  isSwitching,
  OperationRejectedError,
  runProfileOperation,
  whenAdmissionOpen
} from './profileSession'
import { createPresenceProbe } from './presence'
import { physicalIdentity } from './filesystemIdentity'
import { loadIgnored } from './config'
import { classifyMpeg } from './mpegMetadata'
import { isWithin, knownRootIdentity, pathKey, rootIdentity } from './scanIdentity'
import type { WatchedFolder } from '../../shared/tasks'
import { listOperations, operationOutcome } from './profileSession'
import { createWatcherTask, updateWatcherTask, stopWatcherTask } from './profileSession'

// Reconciliation runs while the UI is active. Bound its synchronous SQLite work per turn.
const RECONCILIATION_BATCH_SIZE = 16

let watcher: WatcherTransport | null = null
let watchedRoots: string[] = []
let watchedProfileId = ''
let stopping: Promise<void> = Promise.resolve()
let cancelRecovery: (() => void) | null = null
let monitorTaskId: number | null = null
const seenDirs = new Set<string>()
/**
 * Bumped on every start/stop. Every event handler and deferred callback
 * captures the generation it was created under and does nothing once it is
 * outdated — so a late chokidar event or a pending removal flush from the
 * previous profile's watcher can never touch the newly opened profile's DB.
 */
let generation = 0

// Bulk deletes (e.g. removing a folder) fire many unlink events — batch them.
const removedQueue = new Set<string>()
let removeTimer: NodeJS.Timeout | null = null
let viewRefreshTimer: NodeJS.Timeout | null = null

function clearPendingRemovals(): void {
  if (viewRefreshTimer) clearTimeout(viewRefreshTimer)
  viewRefreshTimer = null
  if (removeTimer) clearTimeout(removeTimer)
  removeTimer = null
  removedQueue.clear()
}

/**
 * Removals that hit a profile-switch attempt are put back and flushed again
 * once admission re-opens — if this watcher is still current (the switch was
 * refused or failed). After a successful switch the watcher's generation is
 * gone and they are dropped; the old profile's next rescan reconciles them.
 */
function requeueRemovals(win: BrowserWindow, gen: number, paths: string[]): void {
  for (const p of paths) removedQueue.add(p)
  void whenAdmissionOpen().then(() => {
    if (gen !== generation) return
    flushRemovals(win, gen).catch((e) => removalFailed(win, gen, e))
  })
}

/** Both deferred flush paths share the same generation-bound recovery route. */
function removalFailed(win: BrowserWindow, gen: number, error: unknown): void {
  if (gen !== generation || win.isDestroyed()) return
  console.error('[GlattTube] removal flush failed:', error)
  // The tracked flush retains the original failure in task history. Recovery
  // uses the existing coalesced/retry-bounded transport, never a Main FS walk.
  watcher?.requestReconciliation()
}

function flushRemovals(win: BrowserWindow, gen: number): Promise<void> {
  removeTimer = null
  if (gen !== generation || !removedQueue.size) return Promise.resolve()
  if (isSwitching()) {
    requeueRemovals(win, gen, [])
    return Promise.resolve()
  }
  const queued = [...removedQueue]
  removedQueue.clear()
  const epoch = currentEpoch()
  // A watched drive/folder going offline (network hiccup, drive sleep,
  // unplugged USB disk) or becoming unreadable fires a storm of unlink events.
  // Never wipe the library for that: remove only what the presence probe
  // PROVES is gone (its parent folder listed fine and lacks it).
  const probe = createPresenceProbe()
  const observedRoots = new Map<string, Promise<string | undefined>>()
  const inspect = async (p: string): Promise<boolean> => {
    const root = findRoot(p, watchedRoots)
    if (!root || !knownRootIdentity(root)) return false
    let observed = observedRoots.get(root)
    if (!observed) observedRoots.set(root, observed = rootIdentity(root))
    if (await observed !== knownRootIdentity(root)) return false
    return probe.isProvablyMissing(p).catch(() => false)
  }
  return runProfileOperation('watcher', watchedProfileId, async op => {
    const gone: boolean[] = []
    for (let i = 0; i < queued.length; i += 16) {
      if (op.isStale()) { if (gen === generation) requeueRemovals(win, gen, queued); return }
      gone.push(...await Promise.all(queued.slice(i, i + 16).map(inspect)))
    }
    // Re-checked after the async probe: this watcher may have been stopped
    // and another profile's DB opened in the meantime.
    if (gen !== generation || win.isDestroyed()) return
    if (isStaleEpoch(epoch) || isSwitching()) return requeueRemovals(win, gen, queued)
    const removed = queued.filter((_, i) => gone[i])
    op.assertWritable()
    getDb().transaction(() => {
      for (const p of removed) retireMediaByPath(p)
    })()
    if (removed.length) win.webContents.send('files:removed', removed)
  }, { cancellable: true }).catch(error => {
    if (error instanceof OperationRejectedError) { if (gen === generation) requeueRemovals(win, gen, queued); return }
    throw error
  })
}

export interface WatcherOptions {
  /** Archive profiles skip live watching entirely — manual/explicit rescans only. */
  archiveMode?: boolean
}

/**
 * Start live filesystem watching for one profile's roots. Always call
 * stopWatcher() first when switching profiles (see ipc/profiles.ts) — this
 * function does not know which profile was previously watched.
 */
export function startWatcher(
  folders: string[],
  win: BrowserWindow,
  profileId: string,
  opts: WatcherOptions = {}
): void {
  const previousTask = monitorTaskId
  cancelRecovery?.(); cancelRecovery = null
  if (watcher) {
    stopping = watcher.close()
    watcher = null
  }
  if (previousTask !== null) void stopWatcherTask(previousTask, stopping)
  // Removals queued by a previous watcher belong to its generation — drop
  // them; a later rescan reconciles anything genuinely deleted.
  clearPendingRemovals()
  const gen = ++generation
  const current = (): boolean => gen === generation && !win.isDestroyed()
  seenDirs.clear()
  watchedRoots = folders ?? []
  watchedProfileId = profileId
  const taskId = monitorTaskId = createWatcherTask(profileId, opts.archiveMode ? 'archive' : !watchedRoots.length ? 'unconfigured' : 'live')
  const folderStates = new Map<string, WatchedFolder>(watchedRoots.map(path => [pathKey(path), {
    path, status: opts.archiveMode ? 'disabled' : 'checking'
  }]))
  const rootIssue = (path: string, code: string, atRoot: boolean): void => {
    const root = folderStates.get(pathKey(path))
    if (!root) return
    const offline = atRoot && ['ENOENT', 'ENODEV', 'ENXIO', 'ENOTDIR', 'ROOT_UNAVAILABLE'].includes(code)
    folderStates.set(pathKey(path), { path: root.path, status: offline ? 'offline' : 'problem', code })
  }
  // Archive-mode profiles rely on manual/explicit rescans only — no persistent
  // chokidar watch is installed. This is an explicit per-profile choice (never
  // inferred), and installing thousands of directory watches for a huge,
  // mostly-static external-drive archive would be pure overhead anyway.
  if (opts.archiveMode) {
    updateWatcherTask(taskId, { watcher: { mode: 'archive', registration: 'stopped', reconciliation: 'stopped', retriesExhausted: false,
      folders: [...folderStates.values()] } })
    return
  }
  if (!watchedRoots.length) return

  watcher = createWatcher(watchedRoots)
  const transport = watcher
  const publishState = (): void => {
    if (!current()) return
    const complete = transport.reconciliation === 'complete', cancelled = transport.reconciliation === 'cancelled'
    updateWatcherTask(taskId, {
      state: transport.retriesExhausted ? 'failed' : complete ? 'idle' : cancelled || transport.reconciliation === 'degraded' ? 'waiting' : 'running',
      phase: transport.status === 'starting' ? 'initializingWatcher' : 'reconciling',
      cancellable: transport.reconciliation === 'running' && !!cancelRecovery,
      watcher: { mode: 'live', registration: transport.status, reconciliation: transport.reconciliation, retriesExhausted: transport.retriesExhausted,
        pass: transport.recoveryPasses, passStartedAt: transport.recoveryStartedAt || undefined, folders: [...folderStates.values()] }
    })
  }
  publishState()
  transport.on('state', publishState)
  watcher.on('error', (error) => {
    if (!current()) return
    const { code, path } = error as NodeJS.ErrnoException
    if (typeof path === 'string') {
      const root = findRoot(path, folders)
      if (root) { rootIssue(root, code ?? 'WATCHER', pathKey(root) === pathKey(path)); publishState() }
    }
    updateWatcherTask(taskId, { issue: { stage: transport.reconciliation === 'degraded' ? 'recovery' : 'worker',
      code: (error as NodeJS.ErrnoException)?.code ?? 'WATCHER', detail: String(error) } })
    console.error('[GlattTube] watcher:', error)
    win.webContents.send('watcher:error', { profileId, message: String(error) })
  })
  // All completed snapshots use conservative retirement evidence, including
  // startup after changes made while the application was closed.
  let reconciling: Promise<void> | null = null
  const reconcile = (): Promise<void> => {
    if (reconciling) return reconciling
    reconciling = (async () => {
      updateWatcherTask(taskId, { state: 'waiting', phase: 'reconciling', cancellable: false })
      await whenAdmissionOpen()
      if (!current()) return
      // Let an already running startup/manual scan finish instead of walking
      // the same HDD concurrently. Its pre-Ready snapshot cannot replace ours.
      for (;;) {
        const scans = listOperations().filter(op => op.profileId === profileId && (op.kind === 'import' || op.kind === 'rescan'))
        if (!scans.length || !current()) break
        await Promise.all(scans.map(op => operationOutcome(op.id)))
      }
      if (!current()) return
      await runProfileOperation('watcher', profileId, op => withImportProgress(op, undefined, async update => {
        cancelRecovery = () => { op.token.cancelled = true }
        updateWatcherTask(taskId, { state: 'running', phase: 'reconciling', cancellable: true })
        const seenByRoot = new Map<string, Set<string>>()
        const result = await importFolders(folders, profileId, { op, cancelToken: op.token, onProgress: update,
          batchSize: RECONCILIATION_BATCH_SIZE,
          onDiscovered: batch => { for (const item of batch) {
            let seen = seenByRoot.get(item.root)
            if (!seen) seenByRoot.set(item.root, seen = new Set())
            seen.add(item.path)
          } }
        })
        if (!current()) return
        if (op.isStale() || result.cancelled) throw new OperationRejectedError('Watcher reconciliation cancelled.')
        for (const root of result.roots) {
          const rootFailure = root.failedDirs.find(failure => isWithin(root.root, failure.path))
          const failure = rootFailure ?? root.failedDirs[0] ?? root.failedFiles[0]
          if (!root.complete || failure) rootIssue(root.root, failure?.code ?? 'ROOT_UNCONFIRMED', !!rootFailure)
          else folderStates.set(pathKey(root.root), { path: root.root, status: 'current' })
        }
        if (result.roots.some(root => !root.complete || root.failedDirs.length || root.failedFiles.length)) {
          throw new Error('Watcher reconciliation incomplete; existing entries retained.')
        }
        const prune = await pruneMissing({ scannedRoots: folders, roots: result.roots, seenByRoot }, op)
        if (!current() || op.isStale()) return
        for (const root of prune.incompleteRoots) rootIssue(root, 'ROOT_UNCONFIRMED', true)
        if (prune.incompleteRoots.length) throw new Error('Watcher reconciliation incomplete; existing entries retained.')
        if (current() && !op.isStale()) win.webContents.send('files:removed', []) // refresh views after reconciliation
      }), { cancellable: true, parentTaskId: taskId, onUserCancel: () => transport.cancelReconciliation() })
    })().finally(() => { reconciling = null; if (current()) cancelRecovery = null })
    return reconciling
  }
  watcher.on('reconcile', reconcile)
  const retry = async (work: () => Promise<void>): Promise<void> => {
    await whenAdmissionOpen()
    if (current()) await work()
  }

  const onAdd = async (filePath: string): Promise<void> => {
    if (!current()) return
    const ext = extOf(basename(filePath))
    if (!ALL_EXTS.has(ext)) return
    const type = typeForExt(ext)
    if (!type) return
    const root = findRoot(filePath, watchedRoots) ?? ''
    let item: ScannedItem
    try {
      const stat = await fs.stat(filePath, { bigint: true })
      if (!stat.isFile()) return
      item = {
        path: filePath,
        name: basename(filePath),
        ext,
        type,
        category: root ? categoryForFile(filePath, root) : 'Allgemein',
        root,
        size: Number(stat.size),
        mtime: stat.mtime.toISOString(),
        fileIdentity: physicalIdentity(stat),
        fileVersion: String(stat.ctimeNs)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error // observable failure; transport requests conservative reconciliation
    }
    // Identity reconciliation reads filesystem metadata asynchronously, so this is a tracked,
    // profile-bound operation: a switch cancels/awaits it, and its write is
    // refused once the profile/DB changed (ingestBatch → assertWritable).
    if (!current()) return
    return runProfileOperation(
      'watcher',
      profileId,
      async (op) => {
        const viewStamp = (): string | undefined => JSON.stringify(getDb().prepare(`SELECT m.path, m.type, m.title, m.root, m.category,
          m.size, m.filedate, m.thumb_path, s.version FROM media m
          LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.path = ? COLLATE NOCASE`).get(filePath))
        const before = viewStamp()
        if (!loadIgnored(profileId).has(item.path)) await classifyMpeg([item], () => op.isStale() || !current())
        if (op.isStale() || !current()) return
        const skip = await duplicatesToSkip([item], profileId, op)
        if (op.isStale() || !current()) return
        if (skip.has(item.path)) throw new Error('FILE_IDENTITY_UNVERIFIED: ' + item.path)
        const alreadyKnown = before !== undefined || mediaExistsByPath(filePath)
        ingestBatch([item], profileId, op, skip)
        // A reconciled move/changed existing item needs a refresh too, but not
        // a misleading "new file" toast. Reuse the coalesced refresh signal.
        if (!alreadyKnown && mediaExistsByPath(filePath)) win.webContents.send('files:new', item)
        else if (before !== viewStamp() && !viewRefreshTimer) {
          viewRefreshTimer = setTimeout(() => {
            viewRefreshTimer = null
            if (current() && !isSwitching()) win.webContents.send('files:removed', [])
          }, 200)
        }
      },
      { cancellable: true }
    ).catch((e) => {
      if (e instanceof OperationRejectedError) return retry(() => onAdd(filePath))
      throw e
    })
  }
  watcher.on('add', onAdd)
  watcher.on('change', onAdd)

  // A new subfolder appeared inside a watched root (e.g. Medal creating a game
  // folder). Ingest its files right away, then ask the user in the renderer
  // whether to keep it visible or hide it. Routed through a profile operation
  // so a profile switch mid-import cancels and waits for this exactly like a
  // manual scan — this DOES have an async gap (the scan itself).
  const onAddDir = async (dirPath: string): Promise<void> => {
    if (!current()) return
    const root = findRoot(dirPath, watchedRoots)
    if (!root || dirPath === root || seenDirs.has(dirPath)) return
    if (seenDirs.size >= 1024) seenDirs.clear()
    seenDirs.add(dirPath)
    // A folder is only "new" if the library had nothing under it before. This
    // ignores chokidar re-emitting addDir for folders that already exist (the
    // cause of the storm of notices for folders that are already in the app).
    const prefix = dirPath.endsWith(sep) ? dirPath : dirPath + sep
    const before = countMediaUnderDir(prefix)
    const context = { __profile: profileId, __generation: currentActionGeneration() }
    return runProfileOperation('watcher', profileId, op => withImportProgress(op, undefined, update =>
      importFolders([dirPath], profileId, { rootOverride: root, cancelToken: op.token, op, onProgress: update })
    ), { cancellable: true, visible: true }).then(
      () => {
        // Still the same watcher (hence the same profile's DB)? Otherwise the
        // count below would read another profile's library.
        if (!current()) return
        if (context.__generation === currentActionGeneration() && before === 0 && countMediaUnderDir(prefix) > 0) {
          win.webContents.send('folder:new', { root, category: basename(dirPath), context })
        }
      },
      (e) => {
        if (e instanceof OperationRejectedError) {
          // Not imported: forget it was seen, so the replay (or a later
          // event) can still handle this folder.
          seenDirs.delete(dirPath)
          return retry(() => onAddDir(dirPath))
        } else throw e
      }
    )
  }
  watcher.on('addDir', onAddDir)
  watcher.on('unlinkDir', (path: string) => {
    if (!current()) return
    const affected = folders.filter(root => isWithin(root, path))
    if (!affected.length) return
    for (const root of affected) rootIssue(root, 'ROOT_UNAVAILABLE', true)
    publishState()
    transport.requestReconciliation()
  })

  watcher.on('unlink', (filePath) => {
    if (!current()) return
    removedQueue.add(filePath)
    if (removedQueue.size > 1024) {
      removedQueue.clear()
      watcher?.requestReconciliation()
    }
    if (removeTimer) return
    removeTimer = setTimeout(() => {
      flushRemovals(win, gen).catch((e) => removalFailed(win, gen, e))
    }, 400)
  })
}

export function stopWatcher(): Promise<void> {
  const taskId = monitorTaskId; monitorTaskId = null
  generation++
  cancelRecovery?.(); cancelRecovery = null
  clearPendingRemovals()
  stopping = watcher?.close() ?? stopping
  if (taskId !== null) stopping = stopWatcherTask(taskId, stopping)
  watcher = null
  watchedRoots = []
  watchedProfileId = ''
  seenDirs.clear()
  return stopping
}

export function getWatcherStatus() {
  return { status: watcher?.status ?? 'stopped', reconciliation: watcher?.reconciliation ?? 'stopped',
    recoveryPasses: watcher?.recoveryPasses ?? 0, queuePeak: watcher?.queuePeak ?? 0,
    workers: watcherWorkerCount(), profileId: watchedProfileId }
}

/** True if a live chokidar watcher is currently installed (never true for archive profiles). */
export function isWatcherActive(): boolean {
  return watcher !== null
}

export function getWatchedProfileId(): string {
  return watchedProfileId
}
