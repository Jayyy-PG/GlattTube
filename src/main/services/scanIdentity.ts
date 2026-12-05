import { promises as fs } from 'fs'
import { basename, normalize, sep } from 'path'
import type { ScannedItem } from '../../shared/types'
import { getDb, prepareCached } from '../db/connection'
import { retireMediaByPath, titleFromName, upsertMedia } from '../db/queries'
import { createPresenceProbe } from './presence'
import type { ProfileOperation } from './profileSession'
import { physicalIdentity } from './filesystemIdentity'
import { MPEG_PROBE_REVISION } from './mpegMetadata'

export const pathKey = (path: string): string => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path)
export function isWithin(path: string, root: string): boolean {
  const p = pathKey(path), r = pathKey(root)
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep)
}

export async function rootIdentity(root: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(root, { bigint: true })
    return stat.isDirectory() ? physicalIdentity(stat) : undefined
  } catch { return undefined }
}

export function knownRootIdentity(root: string): string | undefined {
  return (prepareCached('SELECT identity FROM scan_root_state WHERE root = ?').get(pathKey(root)) as { identity: string } | undefined)?.identity
}

export function rememberRoot(root: string, identity: string): void {
  prepareCached(`INSERT INTO scan_root_state(root, identity) VALUES (?, ?)
    ON CONFLICT(root) DO UPDATE SET identity = excluded.identity WHERE identity != excluded.identity`).run(pathKey(root), identity)
}

export function rememberFile(id: string, item: ScannedItem): void {
  if (!item.fileIdentity) return
  prepareCached(`INSERT INTO scan_file_state(media_id, identity, version, mpeg_probed) VALUES (?, ?, ?, ?)
    ON CONFLICT(media_id) DO UPDATE SET identity = excluded.identity, version = excluded.version, mpeg_probed = excluded.mpeg_probed
    WHERE identity != excluded.identity OR version != excluded.version OR mpeg_probed != excluded.mpeg_probed`)
    .run(id, item.fileIdentity, item.fileVersion ?? '', item.mpegMetadata ? MPEG_PROBE_REVISION : 0)
}

type Owner = { id: string; path: string; root: string; identity: string | null; active: number }
const ownersSql = `SELECT m.id, m.path, m.root, s.identity, 1 AS active FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id
  UNION ALL SELECT m.id, m.path, m.root, s.identity, 0 AS active FROM media_retired m LEFT JOIN scan_file_state s ON s.media_id = m.id`

/** A name can be occupied by a replacement. Preserve the displaced owner as a
 * tombstone before any path upsert, then adopt only a unique physical original.
 * This works across batches/events: discovery order cannot erase its identity.
 * No media file is changed. Unverifiable conflicts are deferred, not guessed. */
export async function reconcileFileIdentities(items: ScannedItem[], op?: ProfileOperation): Promise<Set<string>> {
  const deferred = new Set<string>()
  for (const item of items) {
    if (op?.isStale()) return deferred
    const atPath = prepareCached(`SELECT * FROM (${ownersSql}) WHERE path = ? COLLATE NOCASE`).all(item.path) as Owner[]
    const owner = atPath.find(row => row.active)
    if (!item.fileIdentity) {
      if (atPath.some(row => row.identity)) deferred.add(item.path)
      continue
    }
    if (owner?.identity === item.fileIdentity) continue
    const candidates = prepareCached(`SELECT * FROM (${ownersSql}) WHERE identity = ?`).all(item.fileIdentity) as Owner[]
    const source = candidates.length === 1 ? candidates[0] : undefined
    const displaced = owner?.identity && owner.identity !== item.fileIdentity ? owner : undefined
    // An unobserved live owner or multiple historical candidates cannot donate
    // metadata to a moved identity. Legacy same-path seeding remains unchanged.
    if (source && owner && !owner.identity && owner.id !== source.id) { deferred.add(item.path); continue }
    if (!owner && atPath.some(row => row.identity === item.fileIdentity) && candidates.length !== 1) { deferred.add(item.path); continue }
    if (!displaced && (!source || pathKey(source.path) === pathKey(item.path))) continue
    const db = getDb()
    const stableRoot = async (row: Owner): Promise<boolean> => {
      const known = row.root && knownRootIdentity(row.root)
      return !!known && await rootIdentity(row.root) === known
    }
    if (displaced && !await stableRoot(displaced)) { deferred.add(item.path); continue }
    let adopt = source && pathKey(source.path) !== pathKey(item.path) ? source : undefined
    if (adopt) {
      if (!await stableRoot(adopt)) adopt = undefined
      else {
        const previousPath = adopt.path
        try {
          const old = await fs.stat(previousPath, { bigint: true })
          const identity = physicalIdentity(old)
          // Coexisting hardlinks and unknown identity are not a move.
          if (!old.isFile() || !identity || identity === item.fileIdentity) adopt = undefined
        } catch {
          if (!await createPresenceProbe().isProvablyMissing(previousPath)) adopt = undefined
        }
      }
    }
    // Re-read the target after source/root checks, immediately before the
    // synchronous transaction. A concurrent replacement invalidates this item.
    try {
      const now = await fs.stat(item.path, { bigint: true })
      if (!now.isFile() || physicalIdentity(now) !== item.fileIdentity || String(now.ctimeNs) !== item.fileVersion) {
        deferred.add(item.path); continue
      }
    } catch { deferred.add(item.path); continue }
    if (op?.isStale()) return deferred
    op?.assertWritable()
    db.transaction(() => {
      // Async checks may overlap another import. Never commit a stale DB plan.
      const current = prepareCached(`SELECT * FROM (${ownersSql}) WHERE path = ? COLLATE NOCASE`).all(item.path)
      const matches = prepareCached(`SELECT * FROM (${ownersSql}) WHERE identity = ?`).all(item.fileIdentity)
      if (JSON.stringify(current) !== JSON.stringify(atPath) || JSON.stringify(matches) !== JSON.stringify(candidates)) {
        deferred.add(item.path); return
      }
      if (displaced) retireMediaByPath(displaced.path, 'identity-replaced')
      if (!adopt) return
      if (!adopt.active) {
        // Restore by the verified identity at the NEW path, never through the
        // old name (which may already belong to an independent replacement).
        upsertMedia({ id: adopt.id, path: item.path, root: adopt.root, type: item.type,
          title: titleFromName(basename(adopt.path)), category: item.category, sourceCategory: item.category,
          added: new Date().toISOString(), size: item.size, filedate: item.mtime, fileIdentity: item.fileIdentity, restoreIdentity: true })
      }
      prepareCached(`UPDATE media SET path = ?, title = CASE WHEN title = ? THEN ? ELSE title END,
        thumb_path = NULL WHERE id = ?`).run(item.path, titleFromName(basename(adopt.path)), titleFromName(item.name), adopt.id)
    })()
  }
  return deferred
}
