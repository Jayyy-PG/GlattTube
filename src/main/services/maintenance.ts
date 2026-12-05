import { dirname } from 'path'
import type { MediaCounts, RescanResult } from '../../shared/types'
import { getDb } from '../db/connection'
import { getCounts, retireMediaByPath } from '../db/queries'
import { importFolders, type ProgressFn, type RootScanResult } from './import'
import { createPresenceProbe } from './presence'
import { runProfileOperation, type ProfileOperation } from './profileSession'
import type { ProfileMeta } from './config'
import { withImportProgress } from './importProgress'

const total = (c: MediaCounts): number => c.video + c.image + c.sound
const caseInsensitive = process.platform === 'win32'
const norm = (p: string): string => (caseInsensitive ? p.toLowerCase() : p)

/** What one scan proved — everything prune reconciliation is allowed to rely on. */
export interface PruneEvidence {
  /** Every root the scan was asked to walk (the profile's watched folders). */
  scannedRoots: string[]
  /** Per-root outcome of that scan (missing entries = never walked). */
  roots: RootScanResult[]
  /** Every media path the scan discovered, keyed by root. */
  seenByRoot: Map<string, Set<string>>
}

export interface PruneResult {
  removed: number
  /** Scanned roots that could not be (fully) reconciled: offline, partial, cancelled or suspiciously empty. */
  incompleteRoots: string[]
}

/** True if `path` lies inside one of the (normalized) directories. */
function isUnderAny(path: string, dirs: Set<string>): boolean {
  if (!dirs.size) return false
  let dir = dirname(path)
  for (;;) {
    if (dirs.has(norm(dir))) return true
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

/**
 * Fail-closed reconciliation: take library rows out ONLY for files that are
 * proven deleted. Never touches files on disk, and never discards what the
 * user wrote: rows are RETIRED (retireMediaByPath) — title, description,
 * category, like etc. are kept aside and playlist/tag/comment rows stay, so a
 * returning file gets all of it back.
 *
 * A row under a scanned root R is removed only if ALL of these hold:
 *  1. R's walk is complete — root listed, not cancelled (a failed import
 *     rejects before prune is ever reached);
 *  2. the walk saw media or positively verified the same persisted OS root
 *     identity before and after the scan. An empty root with unknown identity
 *     remains ambiguous; a verified reachable emptied folder can reconcile;
 *  3. the path was not seen, is not inside a directory that failed to read
 *     (EACCES/EIO/vanished…), and is not a file whose stat failed;
 *  4. the presence probe proves it missing right now (nearest listable
 *     ancestor listed fine and lacks it — see presence.ts).
 * Rows under scanned-but-incomplete roots are left alone entirely. Rows
 * outside every scanned root (drag & drop imports, loose files) are removed
 * only when condition 4 holds.
 */
export async function pruneMissing(evidence: PruneEvidence, op?: ProfileOperation): Promise<PruneResult> {
  const db = getDb()
  const candidates: string[] = []
  const incompleteRoots: string[] = []
  const results = new Map(evidence.roots.map((r) => [r.root, r]))
  const rowsUnder = db.prepare('SELECT path FROM media WHERE root = ?')

  for (const root of evidence.scannedRoots) {
    const res = results.get(root)
    const seen = evidence.seenByRoot.get(root) ?? new Set<string>()
    if (!res || !res.complete || (seen.size === 0 && !res.identityVerified)) {
      incompleteRoots.push(root)
      continue
    }
    if (res.failedDirs.length || res.failedFiles.length) incompleteRoots.push(root)
    const seenNorm = caseInsensitive ? new Set([...seen].map(norm)) : seen
    const failedDirs = new Set(res.failedDirs.map((f) => norm(f.path)))
    const failedFiles = new Set(res.failedFiles.map((f) => norm(f.path)))
    for (const { path } of rowsUnder.all(root) as { path: string }[]) {
      const key = norm(path)
      if (seenNorm.has(key) || failedFiles.has(key) || isUnderAny(path, failedDirs)) continue
      candidates.push(path)
    }
  }

  // Rows that belong to no scanned root: only direct proof can remove them.
  const roots = evidence.scannedRoots
  const outside = (
    roots.length
      ? db.prepare(`SELECT path FROM media WHERE root NOT IN (${roots.map(() => '?').join(',')})`).all(...roots)
      : db.prepare('SELECT path FROM media').all()
  ) as { path: string }[]
  for (const { path } of outside) candidates.push(path)

  if (!candidates.length) return { removed: 0, incompleteRoots }

  const probe = createPresenceProbe()
  const missing: string[] = []
  const CHUNK = 16 // bounded parallel I/O — HDD-friendly
  for (let i = 0; i < candidates.length; i += CHUNK) {
    if (op?.isStale()) return { removed: 0, incompleteRoots }
    const chunk = candidates.slice(i, i + CHUNK)
    const gone = await Promise.all(chunk.map((p) => probe.isProvablyMissing(p)))
    chunk.forEach((p, j) => {
      if (gone[j]) missing.push(p)
    })
  }

  if (op?.isStale()) return { removed: 0, incompleteRoots }
  op?.assertWritable()
  db.transaction(() => {
    for (const p of missing) retireMediaByPath(p)
  })()
  return { removed: missing.length, incompleteRoots }
}

/**
 * Scan and reconcile as one tracked, cancellable profile operation. A switch
 * waits for all work; cancelled, stale and failed scans never authorize prune.
 * Byte-identical separate files are retained. Explicit content dedupe remains
 * a separate user action, never part of an automatic or manual refresh.
 */
export function rescanProfile(
  profile: ProfileMeta,
  folders: string[],
  _fullSync: boolean,
  onProgress?: ProgressFn
): Promise<RescanResult> {
  return runProfileOperation(
    'rescan',
    profile.id,
    (op) => withImportProgress(op, onProgress, async update => {
      const before = total(getCounts())
      const seenByRoot = new Map<string, Set<string>>()
      const result = await importFolders(folders, profile.id, {
        onProgress: update,
        cancelToken: op.token,
        op,
        onDiscovered: (batch) => {
          for (const it of batch) {
            let set = seenByRoot.get(it.root)
            if (!set) {
              set = new Set()
              seenByRoot.set(it.root, set)
            }
            set.add(it.path)
          }
        }
      })
      const added = Math.max(0, total(getCounts()) - before)
      if (result.cancelled || op.isStale()) {
        return { counts: getCounts(), added, removed: 0, deduped: 0 }
      }
      // Startup scans also reconcile positively verified reachable roots.
      // Offline/partial evidence remains fail-closed in pruneMissing.
      update({ phase: 'reconcile', done: result.mediaFound, total: null })
      const prune = await pruneMissing({ scannedRoots: folders, roots: result.roots, seenByRoot }, op)
      if (op.isStale()) return { counts: getCounts(), added, removed: 0, deduped: 0 }
      const deduped = 0 // Separate files are never merged by an automatic scan.
      return {
        counts: getCounts(),
        added,
        removed: prune.removed,
        deduped,
        incompleteRoots: prune.incompleteRoots.length
      }
    }),
    { cancellable: true }
  )
}
