import { promises as fs } from 'fs'
import { basename } from 'path'
import type { ImportCounts, ImportProgress, ScannedItem } from '../../shared/types'

export type ProgressFn = (p: ImportProgress) => void
import { mediaId } from '../db/id'
import { getCounts, titleFromName, upsertMedia } from '../db/queries'
import { getDb, prepareCached } from '../db/connection'
import { loadIgnored, getProfileSettings } from './config'
import { resolveCategory } from './categories'
import { streamScan, type CancelToken, type ScanFailure } from './scanner'
import { ALL_EXTS, extOf, typeForExt } from './extensions'
import { runProfileOperation, type ProfileOperation } from './profileSession'
import { withImportProgress } from './importProgress'
import { addTaskIssue, emptyTaskCounts, type TaskIssue } from '../../shared/tasks'
import { categoryForFile, findRoot } from './categorize'
import { isWithin, knownRootIdentity, pathKey, reconcileFileIdentities, rememberFile, rememberRoot, rootIdentity } from './scanIdentity'
import { physicalIdentity } from './filesystemIdentity'
import { classifyMpeg, MPEG_PROBE_REVISION } from './mpegMetadata'
import { isAmbiguousMpeg } from '../../shared/mpeg'

/** Filename without its extension, used as the default title. */
export { titleFromName }

/** Compatibility entry point: reconcile proven moves; never suppress separate copies. */
export async function duplicatesToSkip(
  items: ScannedItem[],
  profileId: string,
  op?: ProfileOperation
): Promise<Set<string>> {
  // Content equality is not file identity. Separate copies belong in the
  // library; content deduplication remains an explicitly requested operation.
  const ignored = loadIgnored(profileId)
  return reconcileFileIdentities(items.filter(item => !ignored.has(item.path)), op)
}

/**
 * Persist one batch of scanned items in a SINGLE transaction. Previously every
 * item committed independently (one implicit transaction per row) — for a
 * 100k-file import that is 100k separate commits instead of one per batch,
 * dramatically slower and needlessly HDD-unfriendly.
 *
 * Identity reconciliation happens before the transaction; no filesystem work
 * occurs inside synchronous SQLite writes. `skip` remains for legacy callers.
 */
export function ingestBatch(
  items: ScannedItem[],
  profileId: string,
  op?: ProfileOperation,
  skip?: ReadonlySet<string>
): void {
  if (!items.length) return
  // Synchronous from here to the commit: if the operation's profile/DB is no
  // longer the open one, refuse BEFORE touching anything.
  op?.assertWritable()
  const ignored = loadIgnored(profileId)
  // Persistent category renames/merges: resolve the folder-derived category so a
  // rescan can never overwrite an edit back to the raw folder name.
  const aliases = getProfileSettings(profileId).categoryAliases ?? {}
  const db = getDb()
  const tx = db.transaction((batch: ScannedItem[]) => {
    for (const it of batch) {
      // Files the user removed from the library stay out until re-added manually.
      if (ignored.has(it.path)) continue
      if (skip?.has(it.path)) continue
      const old = prepareCached(`SELECT m.id, m.path, m.type, m.size, m.filedate, m.root, m.source_category,
        s.identity, s.version, s.mpeg_probed FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id
        WHERE m.path = ? COLLATE NOCASE`).get(it.path) as {
          id: string; path: string; type: ScannedItem['type']; size: number; filedate: string; root: string; source_category: string
          identity?: string; version?: string; mpeg_probed?: number
        } | undefined
      const retired = old ? undefined : prepareCached('SELECT id FROM media_retired WHERE path = ? COLLATE NOCASE').get(it.path) as { id: string } | undefined
      const id = old?.id ?? retired?.id ?? mediaId(it.path)
      const override = isAmbiguousMpeg(it.path)
        ? (prepareCached('SELECT type FROM mpeg_type_override WHERE media_id = ?').get(id) as { type: 'video' | 'sound' } | undefined)?.type : undefined
      if (old && old.type === (override ?? it.type) && (!it.mpegMetadata || old.mpeg_probed === MPEG_PROBE_REVISION) && old.path === it.path && old.size === it.size && old.filedate === it.mtime && old.root === it.root && old.source_category === it.category &&
          ((!it.fileIdentity && !old.identity) || (old.identity === it.fileIdentity && old.version === it.fileVersion))) continue
      // Windows resolves case-only renames to the same stored path/ID. Refresh
      // only a filename-derived title when the physical identity still agrees.
      if (old && old.path !== it.path && old.identity && old.identity === it.fileIdentity) {
        prepareCached('UPDATE media SET title = CASE WHEN title = ? THEN ? ELSE title END, thumb_path = NULL WHERE id = ?')
          .run(titleFromName(basename(old.path)), titleFromName(it.name), old.id)
      }
      if (old?.identity && it.fileIdentity && (old.identity !== it.fileIdentity || old.version !== it.fileVersion)) {
        prepareCached('UPDATE media SET thumb_path = NULL, duration_secs = NULL WHERE id = ?').run(id)
      }
      const storedId = upsertMedia({
        id,
        path: it.path,
        type: override ?? it.type,
        title: titleFromName(it.name),
        category: resolveCategory(it.category, aliases),
        sourceCategory: it.category,
        root: it.root,
        added: new Date().toISOString(),
        filedate: it.mtime,
        size: it.size,
        fileIdentity: it.fileIdentity
      }, (category) => resolveCategory(category, aliases))
      if (it.mpegMetadata) {
        prepareCached('UPDATE media SET duration_secs = COALESCE(?, duration_secs), thumb_path = CASE WHEN type = ? THEN NULL ELSE thumb_path END WHERE id = ?')
          .run(it.mpegMetadata.duration, 'sound', storedId)
      }
      rememberFile(storedId, it)
    }
  })
  tx(items)
}

/**
 * @deprecated single-shot ingest kept for callers/tests that don't batch
 * themselves. Performs no content-duplicate check (that is async now — use
 * importFolders/importPaths).
 */
export function ingest(items: ScannedItem[], onProgress?: ProgressFn, profileId = 'default'): void {
  const BATCH = 500
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH)
    ingestBatch(batch, profileId)
    onProgress?.({ phase: 'import', done: Math.min(i + BATCH, items.length), total: items.length })
  }
  onProgress?.({ phase: 'import', done: items.length, total: items.length })
}

export interface ImportOptions {
  /** Explicit file-picker phase only; recursive/mixed inputs stay unknown. */
  knownFiles?: boolean
  /** Limit synchronous scan work per turn for background reconciliation. */
  batchSize?: number
  /** Subtree discovery retains its owning watched root and category semantics. */
  rootOverride?: string
  onProgress?: ProgressFn
  cancelToken?: CancelToken
  /** Reports every discovered batch (path+root), so a caller can build a
   *  "what actually exists" set for prune reconciliation without a second
   *  filesystem pass — see services/maintenance.ts#pruneMissing. */
  onDiscovered?: (batch: ScannedItem[]) => void
  /** The tracked operation this import runs in — guards every batch write (see profileSession). */
  op?: ProfileOperation
  /** Shared cumulative accounting when a path import walks multiple roots. */
  accounting?: ImportAccounting
}

interface ImportAccounting {
  done: number
  counts: ImportCounts
  error?: ImportProgress['error']
  issues: TaskIssue[]
  knownTotal: number | null
  report: (phase?: ImportProgress['phase']) => void
}

function accountingFor(opts: ImportOptions): ImportAccounting {
  if (opts.accounting) return opts.accounting
  const accounting: ImportAccounting = { done: 0,
    counts: emptyTaskCounts(), issues: [], knownTotal: null,
    report: (phase = 'scan') => opts.onProgress?.({ phase, done: accounting.done, total: accounting.knownTotal,
      processed: accounting.counts.attempted, counts: { ...accounting.counts }, error: accounting.error,
      issues: accounting.issues.map(issue => ({ ...issue })) })
  }
  return accounting
}

function filesystemFailure(accounting: ImportAccounting, path: string, error: unknown, root = false): void {
  accounting.counts.skipped++; accounting.counts.filesystemErrors++
  accounting.error = { stage: 'filesystem', code: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN',
    message: String(error), path }
  addTaskIssue(accounting.issues, 'filesystem', accounting.error.code, String(error), 1, root)
  accounting.report()
}

/** Attempts precede fallible work; successful outcomes are counted only after commit. */
async function processBatch(batch: ScannedItem[], profileId: string, opts: ImportOptions,
  accounting: ImportAccounting, countAttempts = true): Promise<void> {
  if (opts.op?.isStale() || opts.cancelToken?.cancelled) return
  if (countAttempts) accounting.counts.attempted += batch.length
  accounting.report()
  const ignored = loadIgnored(profileId)
  await classifyMpeg(batch.filter(item => !ignored.has(item.path)), () => !!(opts.op?.isStale() || opts.cancelToken?.cancelled))
  if (opts.op?.isStale() || opts.cancelToken?.cancelled) return
  // Persistent stamps allow unchanged files to bypass identity reconciliation
  // and writes entirely. A normal refresh still stats files, detecting lost
  // watcher events and in-place changes without trusting directory mtimes.
  const unchanged = new Set<string>()
  const previous = prepareCached(`SELECT m.path, m.type, m.size, m.filedate, m.root, m.source_category, s.identity, s.version, s.mpeg_probed
    FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.path = ? COLLATE NOCASE`)
  for (const item of batch) {
    const old = previous.get(item.path) as { path: string; type: ScannedItem['type']; size: number; filedate: string; root: string; source_category: string; identity?: string; version?: string; mpeg_probed?: number } | undefined
    if (old && (!isAmbiguousMpeg(item.path) || old.type === item.type && (!item.mpegMetadata || old.mpeg_probed === MPEG_PROBE_REVISION)) &&
        old.path === item.path && old.size === item.size && old.filedate === item.mtime && old.root === item.root && old.source_category === item.category &&
        ((!item.fileIdentity && !old.identity) || (old.identity === item.fileIdentity && old.version === item.fileVersion))) unchanged.add(item.path)
  }
  const changed = batch.filter(item => !unchanged.has(item.path))
  const skip = await duplicatesToSkip(changed, profileId, opts.op)
  if (opts.op?.isStale() || opts.cancelToken?.cancelled) return
  const accepted: ScannedItem[] = []
  for (const item of batch) {
    if (ignored.has(item.path)) { accounting.counts.ignored++; accounting.counts.skipped++ }
    else if (skip.has(item.path)) {
      accounting.counts.skipped++; accounting.counts.filesystemErrors++
      addTaskIssue(accounting.issues, 'filesystem', 'FILE_IDENTITY_UNVERIFIED', item.path)
    }
    else accepted.push(item)
  }
  try {
    let indexed = 0, updated = 0
    for (const item of accepted) {
      if (unchanged.has(item.path)) { indexed++; continue }
      const old = previous.get(item.path) as { size: number; filedate: string; root: string; source_category: string } | undefined
      if (old) {
        indexed++
        updated++
      }
    }
    ingestBatch(changed, profileId, opts.op, skip)
    accounting.counts.indexed += indexed
    accounting.counts.imported += accepted.length - indexed
    accounting.counts.updated = (accounting.counts.updated ?? 0) + updated
    accounting.counts.alreadyPresent = (accounting.counts.alreadyPresent ?? 0) + indexed - updated
  } catch (error) {
    accounting.counts.databaseErrors += accepted.length
    accounting.error = { stage: 'database', code: (error as { code?: string }).code ?? 'UNKNOWN', message: String(error) }
    addTaskIssue(accounting.issues, 'database', accounting.error.code, String(error), accepted.length || 1)
    accounting.report()
    throw error
  }
  opts.onDiscovered?.(batch)
  accounting.report()
}

/** What a scan proved about one root — the only input prune reconciliation may trust. */
export interface RootScanResult {
  root: string
  /** Root listed and walk finished uncancelled; see StreamScanResult.complete. */
  complete: boolean
  /** Supported media files seen under this root. */
  mediaFound: number
  /** Subtrees NOT inspected (unreadable/vanished directories). */
  failedDirs: ScanFailure[]
  /** Media files seen in a listing but whose stat failed. */
  failedFiles: ScanFailure[]
  /** Same OS directory observed before and after the walk and in an earlier scan. */
  identityVerified?: boolean
}

export interface ImportFoldersResult {
  processed: number
  foldersScanned: number
  filesInspected: number
  mediaFound: number
  skipped: number
  cancelled: boolean
  /** One entry per root actually walked (a cancelled run stops early). */
  roots: RootScanResult[]
}

/**
 * Scan + ingest a set of folders, streaming: each discovered batch is
 * committed as soon as it's found rather than after the ENTIRE tree has been
 * walked. Bounded memory (only one batch — a few hundred items — is ever held
 * at once) and the grid becomes queryable incrementally instead of only after
 * a potentially multi-minute scan of a huge external drive finishes.
 *
 * A failing batch write rejects the whole import (already committed batches
 * stay committed) — callers must treat that as "scan failed", never as a
 * complete scan.
 */
let folderImportTail: Promise<unknown> = Promise.resolve()

/** Serialize traversals, including watcher subfolder imports and manual scans. */
export function importFolders(folders: string[], profileId: string, opts: ImportOptions = {}): Promise<ImportFoldersResult> {
  const running = folderImportTail.then(() => walkImportFolders(folders, profileId, opts))
  folderImportTail = running.catch(() => undefined)
  return running
}

async function walkImportFolders(
  folders: string[],
  profileId: string,
  opts: ImportOptions = {}
): Promise<ImportFoldersResult> {
  let mediaFound = 0
  const accounting = accountingFor(opts)
  accounting.knownTotal = null
  accounting.counts.roots = (accounting.counts.roots ?? 0) + folders.length
  const attemptedBefore = accounting.counts.attempted
  accounting.report()
  let foldersScanned = 0
  let filesInspected = 0
  let skipped = 0
  let cancelled = false
  const roots: RootScanResult[] = []
  const uniqueFolders = [...new Map(folders.map(folder => [pathKey(folder), folder])).values()]
  const walkFolders = uniqueFolders.filter(folder => !uniqueFolders.some(other => pathKey(folder) !== pathKey(other) && isWithin(folder, other)))
  const owningRoots = [...new Set([...getProfileSettings(profileId).folders, ...uniqueFolders])]

  for (const folder of walkFolders) {
    if (opts.cancelToken?.cancelled) {
      cancelled = true
      break
    }
    let rootFound = 0, failedFiles = 0, failedDirs = 0, dirs = 0, files = 0, unsupported = 0
    const covered = uniqueFolders.filter(root => isWithin(root, folder))
    const foundByRoot = new Map(covered.map(root => [root, 0]))
    const identities = new Map<string, { before?: string; known?: string }>()
    for (const root of covered) identities.set(root, { before: await rootIdentity(root), known: knownRootIdentity(root) })
    const res = await streamScan(folder, {
      cancelToken: opts.cancelToken,
      batchSize: opts.batchSize,
      onBatch: async (batch) => {
        if (opts.batchSize !== undefined) await new Promise<void>(resolve => setImmediate(resolve))
        for (const item of batch) for (const root of covered) {
          if (isWithin(item.path, root)) foundByRoot.set(root, foundByRoot.get(root)! + 1)
        }
        // Cancelled by a profile switch (or bound to a profile that is no
        // longer open): drop the batch instead of writing it anywhere.
        const items = batch.map(item => {
          const root = opts.rootOverride ?? findRoot(item.path, owningRoots) ?? item.root
          return { ...item, root, category: categoryForFile(item.path, root) }
        })
        await processBatch(items, profileId, opts, accounting)
      },
      onProgress: (p) => {
        accounting.counts.directories = (accounting.counts.directories ?? 0) + p.foldersScanned - dirs
        accounting.counts.files = (accounting.counts.files ?? 0) + p.filesInspected - files
        dirs = p.foldersScanned; files = p.filesInspected
        const errors = p.skippedFiles - failedFiles + p.skippedDirs - failedDirs
        if (errors && p.lastFailure) addTaskIssue(accounting.issues, 'filesystem', p.lastFailure.code, p.lastFailure.path, errors, p.lastFailure.path === folder)
        accounting.done += p.mediaFound - rootFound
        accounting.counts.discovered += p.mediaFound - rootFound + p.skippedFiles - failedFiles
        accounting.counts.attempted += p.skippedFiles - failedFiles
        accounting.counts.skipped += p.skippedFiles - failedFiles + p.skippedDirs - failedDirs + p.unsupportedFiles - unsupported
        accounting.counts.filesystemErrors += p.skippedFiles - failedFiles + p.skippedDirs - failedDirs
        if (p.lastFailure) accounting.error = { stage: 'filesystem', code: p.lastFailure.code,
          message: p.lastFailure.code, path: p.lastFailure.path }
        rootFound = p.mediaFound; failedFiles = p.skippedFiles; failedDirs = p.skippedDirs; unsupported = p.unsupportedFiles
        accounting.report()
      }
    })
    foldersScanned += res.foldersScanned
    filesInspected += res.filesInspected
    mediaFound += res.mediaFound
    skipped += res.skippedDirs + res.skippedFiles
    for (const root of covered) {
      const identity = identities.get(root)!
      const after = await rootIdentity(root)
      const stable = !!identity.before && identity.before === after
      const rootMediaFound = foundByRoot.get(root) ?? 0
      const unknownEmpty = !identity.known && rootMediaFound === 0 &&
        !!prepareCached('SELECT 1 FROM media WHERE root = ? LIMIT 1').get(root)
      const trusted = !unknownEmpty && (!identity.known || (stable && identity.known === after))
      const rootComplete = res.complete && trusted && (!identity.before || stable)
      roots.push({ root, complete: rootComplete, mediaFound: rootMediaFound,
        failedDirs: res.failedDirs.filter(failure => isWithin(failure.path, root) || isWithin(root, failure.path)),
        failedFiles: res.failedFiles.filter(failure => isWithin(failure.path, root)),
        identityVerified: stable && identity.known === after })
      if (rootComplete && stable && !opts.op?.isStale()) { opts.op?.assertWritable(); rememberRoot(root, after!) }
      const successful = rootComplete && !res.failedDirs.length && !res.failedFiles.length
      accounting.counts.rootsCompleted = (accounting.counts.rootsCompleted ?? 0) + Number(successful)
      accounting.counts.rootsIncomplete = (accounting.counts.rootsIncomplete ?? 0) + Number(!successful)
      if (!trusted || (identity.before && !stable)) {
        addTaskIssue(accounting.issues, 'filesystem', 'ROOT_IDENTITY_UNVERIFIED', root, 1, true)
        accounting.counts.filesystemErrors++
      }
    }
    accounting.report()
    if (res.cancelled) {
      cancelled = true
      break
    }
  }
  return { foldersScanned, filesInspected, mediaFound, processed: accounting.counts.attempted - attemptedBefore, skipped, cancelled, roots }
}

/** Build a ScannedItem for a single media file path (no watched root). */
async function fileToItem(filePath: string): Promise<ScannedItem | null> {
  const name = basename(filePath)
  const ext = extOf(name)
  if (!ALL_EXTS.has(ext)) return null
  const type = typeForExt(ext)
  if (!type) return null
  const stat = await fs.stat(filePath, { bigint: true })
  if (!stat.isFile()) throw Object.assign(new Error('Not a regular media file'), { code: 'EINVAL' })
  return {
    path: filePath,
    name,
    ext,
    type,
    category: 'Allgemein',
    root: '',
    size: Number(stat.size),
    mtime: stat.mtime.toISOString(),
    fileIdentity: physicalIdentity(stat),
    fileVersion: String(stat.ctimeNs)
  }
}

/** Recheck a single existing MPEG row, including files imported without a root. */
export function recheckIndexedMpeg(id: string, profileId: string): Promise<void> {
  return runProfileOperation('rescan', profileId, async op => {
    const byId = prepareCached(`SELECT m.path, s.identity FROM media m
      LEFT JOIN scan_file_state s ON s.media_id = m.id WHERE m.id = ?`)
    const original = byId.get(id) as { path: string; identity?: string } | undefined
    if (!original || !isAmbiguousMpeg(original.path)) return
    const item = await fileToItem(original.path)
    if (!item || op.isStale()) return
    if (original.identity && original.identity !== item.fileIdentity) {
      throw new Error('Die Dateizuordnung hat sich geändert. Bitte die Bibliothek neu scannen.')
    }
    await classifyMpeg([item], op.isStale)
    if (op.isStale() || !item.mpegMetadata) return
    op.assertWritable()
    const current = byId.get(id) as typeof original | undefined
    if (current?.path !== original.path || current.identity !== original.identity ||
      prepareCached('SELECT 1 FROM mpeg_type_override WHERE media_id = ?').get(id)) return
    getDb().transaction(() => {
      prepareCached('UPDATE media SET type = ?, duration_secs = COALESCE(?, duration_secs), thumb_path = NULL WHERE id = ?')
        .run(item.type, item.mpegMetadata!.duration, id)
      rememberFile(id, item)
    })()
  }, { cancellable: true, visible: false })
}

/** Import a mix of file and directory paths (e.g. drag & drop or file dialog). */
export async function importPaths(
  inputPaths: string[],
  profileId: string,
  opts: ImportOptions = {}
): Promise<{ cancelled: boolean; skipped: number }> {
  const loose: ScannedItem[] = []
  const accounting = accountingFor(opts)
  accounting.knownTotal = opts.knownFiles ? new Set(inputPaths).size : null
  const errorsBefore = accounting.counts.filesystemErrors
  const flush = async (): Promise<void> => {
    if (!loose.length) return
    await processBatch(loose.splice(0), profileId, opts, accounting, false)
  }
  accounting.report()
  for (const p of new Set(inputPaths)) {
    if (opts.cancelToken?.cancelled) break
    let stat
    try {
      stat = await fs.stat(p)
    } catch (error) {
      const media = !!typeForExt(extOf(basename(p)))
      if (media) accounting.counts.attempted++
      else { accounting.counts.roots = (accounting.counts.roots ?? 0) + 1; accounting.counts.rootsIncomplete = (accounting.counts.rootsIncomplete ?? 0) + 1 }
      filesystemFailure(accounting, p, error, !media)
      continue
    }
    if (stat.isDirectory()) {
      await flush()
      await importFolders([p], profileId, { ...opts, accounting })
    } else {
      accounting.counts.files = (accounting.counts.files ?? 0) + 1
      if (!typeForExt(extOf(basename(p)))) { accounting.counts.skipped++; continue }
      accounting.done++; accounting.counts.discovered++; accounting.counts.attempted++
      accounting.report()
      try {
        const item = await fileToItem(p)
        if (item) loose.push(item)
      } catch (error) { filesystemFailure(accounting, p, error) }
      if (loose.length >= 500) await flush()
    }
  }
  await flush()
  accounting.report('import')
  return { cancelled: !!opts.cancelToken?.cancelled, skipped: accounting.counts.filesystemErrors - errorsBefore }
}

/**
 * Run a folder import as a tracked, cancellable operation bound to `profileId`
 * (see services/profileSession.ts): a profile switch cancels it and waits for
 * it to fully settle before the DB connection changes. Every entry point that
 * can start a potentially-long scan — the manual "add folder" IPC handler, the
 * watcher's auto-import of a new subfolder, drag & drop (trackedImportPaths)
 * and the rescan operation — is tracked. Each call is its own operation, so
 * overlapping scans are all tracked; none can replace another's slot.
 */
export function trackedImportFolders(
  folders: string[],
  profileId: string,
  onProgress?: ProgressFn,
  onDiscovered?: (batch: ScannedItem[]) => void
): ReturnType<typeof importFolders> {
  return runProfileOperation(
    'import',
    profileId,
    (op) => withImportProgress(op, onProgress, update => importFolders(folders, profileId, { onProgress: update, cancelToken: op.token, onDiscovered, op })),
    { cancellable: true }
  )
}

/** importPaths (drag & drop / file picker) as a tracked, cancellable operation. */
export function trackedImportPaths(
  inputPaths: string[],
  profileId: string,
  onProgress?: ProgressFn,
  knownFiles = false
): Promise<void> {
  return runProfileOperation(
    'import',
    profileId,
    (op) => withImportProgress(op, onProgress, update => importPaths(inputPaths, profileId, { onProgress: update, cancelToken: op.token, op, knownFiles })),
    { cancellable: true }
  ).then(() => undefined)
}

export function libraryCounts(): ReturnType<typeof getCounts> {
  return getCounts()
}
