import { promises as fs } from 'fs'
import { basename, dirname, join } from 'path'
import type { ScannedItem } from '../../shared/types'
import { ALL_EXTS, extOf, typeForExt } from './extensions'
import { physicalIdentity } from './filesystemIdentity'

/**
 * The original folder-derived category for a file: its immediate parent folder
 * name, or 'Allgemein' when the file sits directly in the watched root. Mirrors
 * the rule in scanFolder, so a merged category can be split back into the real
 * source folders it came from.
 */
export function srcCategoryOf(path: string, root: string): string {
  const parent = basename(dirname(path))
  return !root || parent === basename(root) ? 'Allgemein' : parent
}

export interface CancelToken {
  cancelled: boolean
}

export interface StreamScanProgress {
  foldersScanned: number
  filesInspected: number
  mediaFound: number
  skippedDirs: number
  skippedFiles: number
  unsupportedFiles: number
  lastFailure?: ScanFailure
}

export interface StreamScanOptions {
  /** Emit a batch once it reaches this many items (or the walk finishes). */
  batchSize?: number
  /** How many directories may be read concurrently — bound for HDD-friendliness. */
  concurrency?: number
  cancelToken?: CancelToken
  /** Called with each completed batch. May be async (e.g. a DB transaction). */
  onBatch?: (batch: ScannedItem[]) => void | Promise<void>
  onProgress?: (p: StreamScanProgress) => void
}

/** A directory or file the walk could not read, with its fs error code (EACCES, ENOENT, EIO, …). */
export interface ScanFailure {
  path: string
  code: string
}

export interface StreamScanResult extends StreamScanProgress {
  cancelled: boolean
  /** The root directory itself could be listed (false = offline/missing/unreadable root). */
  rootListed: boolean
  /**
   * Root listed and the walk ran to the end without being cancelled. Even
   * then, subtrees in failedDirs (and files in failedFiles) were NOT
   * inspected — only the rest of the tree is authoritative evidence.
   */
  complete: boolean
  failedDirs: ScanFailure[]
  failedFiles: ScanFailure[]
}

function errCode(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code ?? 'UNKNOWN'
}

/**
 * Recursively discover supported media under `root`, in bounded batches rather
 * than one giant in-memory array. A small worker pool reads directories with
 * bounded concurrency (spinning/USB HDDs can get SLOWER under unbounded
 * parallel I/O, so this is capped, not "as many as possible"). Category =
 * immediate parent folder name; files sitting directly in the root get
 * 'Allgemein' — identical rule to the previous implementation.
 *
 * Error handling is split by cause:
 *  - filesystem read/stat errors (EACCES, ENOENT, EIO, a drive vanishing
 *    mid-walk, …) are not fatal: the directory/file is recorded in
 *    failedDirs/failedFiles with its error code and the walk continues, so a
 *    caller knows exactly which part of the tree was NOT inspected;
 *  - an error thrown by onBatch (a failed DB transaction, a programming
 *    error) IS fatal: workers stop, nothing further is delivered, and
 *    streamScan rejects with that error once in-flight reads have drained —
 *    a failed write is never counted as a harmless skipped file;
 *  - cancellation is cooperative (checked between directories and before
 *    each entry) and reported as `cancelled`, never as completion.
 * Batches are delivered one at a time, in order; already-delivered batches
 * stay committed whatever happens later.
 */
export async function streamScan(root: string, opts: StreamScanOptions = {}): Promise<StreamScanResult> {
  const { batchSize = 500, concurrency = 4, cancelToken, onBatch, onProgress } = opts
  const rootName = basename(root)

  let batch: ScannedItem[] = []
  const progress: StreamScanProgress = {
    foldersScanned: 0,
    filesInspected: 0,
    mediaFound: 0,
    skippedDirs: 0,
    skippedFiles: 0,
    unsupportedFiles: 0
  }
  const failedDirs: ScanFailure[] = []
  const failedFiles: ScanFailure[] = []
  let rootListed = false
  let cancelled = false
  let failure: { error: unknown } | null = null
  const stopped = (): boolean => failure !== null || !!cancelToken?.cancelled

  // Never two onBatch calls in flight; once one fails, later ones never run.
  let delivery: Promise<void> = Promise.resolve()
  const flush = async (force = false): Promise<void> => {
    if (batch.length === 0) return
    if (!force && batch.length < batchSize) return
    const toEmit = batch
    batch = []
    if (!onBatch) return
    delivery = delivery.then(() => onBatch(toEmit))
    await delivery
  }

  const queue: { dir: string; catName: string }[] = [{ dir: root, catName: rootName }]
  let active = 0

  async function processDir(dir: string, catName: string): Promise<void> {
    if (stopped()) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (e) {
      progress.skippedDirs++
      failedDirs.push({ path: dir, code: errCode(e) })
      progress.lastFailure = { path: dir, code: errCode(e) }
      onProgress?.(progress)
      return
    }
    if (dir === root) rootListed = true
    progress.foldersScanned++
    onProgress?.(progress)
    for (const entry of entries) {
      if (stopped()) return
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        queue.push({ dir: full, catName: entry.name })
        continue
      }
      if (!entry.isFile()) continue
      progress.filesInspected++
      const ext = extOf(entry.name)
      if (!ALL_EXTS.has(ext)) { progress.unsupportedFiles++; continue }
      const type = typeForExt(ext)
      if (!type) { progress.unsupportedFiles++; continue }
      let stat
      try {
        stat = await fs.stat(full, { bigint: true })
      } catch (e) {
        progress.skippedFiles++
        failedFiles.push({ path: full, code: errCode(e) })
        progress.lastFailure = { path: full, code: errCode(e) }
        onProgress?.(progress)
        continue
      }
      batch.push({
        path: full,
        name: entry.name,
        ext,
        type,
        category: catName === rootName ? 'Allgemein' : catName,
        root,
        size: Number(stat.size),
        mtime: stat.mtime.toISOString(),
        fileIdentity: physicalIdentity(stat),
        fileVersion: String(stat.ctimeNs)
      })
      progress.mediaFound++
      onProgress?.(progress)
      // Deliberately outside the stat try/catch: a failing onBatch must
      // propagate and fail the scan.
      await flush()
    }
    // Empty/unsupported-only directories are real work too. Publish before
    // the next directory read, without a second walk to count the tree.
    onProgress?.(progress)
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false
    // Settles only once no worker is in flight, so the caller's "done" really
    // means nothing is still reading or writing on its behalf.
    const finishIfDone = (): void => {
      if (settled || active > 0) return
      if (failure) {
        settled = true
        reject(failure.error)
      } else if (cancelToken?.cancelled) {
        cancelled = true
        settled = true
        resolve()
      } else if (queue.length === 0) {
        settled = true
        resolve()
      }
    }
    const pump = (): void => {
      while (!stopped() && active < concurrency && queue.length) {
        const next = queue.shift()!
        active++
        processDir(next.dir, next.catName)
          .catch((e) => {
            if (!failure) failure = { error: e }
          })
          .finally(() => {
            active--
            pump()
          })
      }
      finishIfDone()
    }
    pump()
  })

  await flush(true)
  onProgress?.(progress)
  return {
    ...progress,
    cancelled,
    rootListed,
    complete: rootListed && !cancelled,
    failedDirs,
    failedFiles
  }
}

/**
 * Backward-compatible wrapper: materialises the whole result as one array,
 * exactly like the pre-streaming implementation. Existing callers/tests that
 * expect a flat `ScannedItem[]` keep working unchanged; new callers that care
 * about bounded memory on very large trees should use streamScan directly.
 */
export async function scanFolder(
  root: string,
  onFound?: (count: number) => void
): Promise<ScannedItem[]> {
  const results: ScannedItem[] = []
  await streamScan(root, {
    batchSize: 100,
    onBatch: (batch) => {
      results.push(...batch)
      onFound?.(results.length)
    }
  })
  onFound?.(results.length)
  return results
}
