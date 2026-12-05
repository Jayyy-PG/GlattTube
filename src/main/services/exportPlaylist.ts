import { promises as fsp } from 'fs'
import { basename } from 'path'
import type { ExportMode, PlaylistExportResult } from '../../shared/types'
import { getPlaylistItems } from '../db/playlists'
import { migrateMediaRefs } from '../db/queries'
import { patchForDest, transferFile, uniquePath } from './fileOps'
import type { ProfileOperation } from './profileSession'

export interface FileExportResult {
  ok: boolean
  moved: boolean
  partial?: boolean
  error?: string
}

/**
 * Pick a destination path that doesn't exist right now (" (2)", " (3)", …).
 * Advisory only; copyOrMoveFile claims names atomically (see fileOps.transferFile).
 */
export const uniqueDest = uniquePath

/**
 * Copy (or safely move) ONE file into destDir, via the shared verified
 * primitive fileOps.transferFile (never overwrites, verifies the copy, removes
 * the original only afterwards, reports a half-done move honestly).
 *
 * `beforeRemovingSource` is the DB update for a move; if it throws, nothing
 * is moved and the copy is removed again.
 */
export async function copyOrMoveFile(
  src: string,
  destDir: string,
  mode: ExportMode,
  beforeRemovingSource?: (dest: string) => void
): Promise<FileExportResult> {
  const r = await transferFile(src, destDir, mode, beforeRemovingSource)
  return { ok: r.ok, moved: r.moved, partial: r.partial, error: r.error }
}

export interface ExportOptions {
  onProgress?: (done: number, total: number, name: string) => void
  /** Tracked export lifetime; cancellation between files and write guard for Move. */
  op?: ProfileOperation
  /** The profile's watched roots — a moved file keeps a correct root/category. */
  roots?: string[]
}

/**
 * Copy (or safely move) every file of a playlist into destDir. Aggregates
 * per-file results; a single bad file never aborts the rest and never risks
 * data. On a move, each file's library entry (id, playlists, tags, comments,
 * history, user metadata) is migrated to its new path BEFORE the original is
 * deleted — previously the DB kept pointing at the old, deleted paths (F10).
 */
export async function exportPlaylist(
  playlistId: string,
  destDir: string,
  mode: ExportMode,
  opts: ExportOptions = {}
): Promise<PlaylistExportResult> {
  const { onProgress, op, roots = [] } = opts
  const items = getPlaylistItems(playlistId)
  const result: PlaylistExportResult = {
    total: items.length,
    copied: 0,
    moved: 0,
    partial: 0,
    failed: 0,
    errors: [],
    destDir
  }

  try {
    await fsp.mkdir(destDir, { recursive: true })
  } catch (e) {
    result.failed = items.length
    result.errors.push(`Zielordner nicht verfügbar: ${(e as Error).message}`)
    return result
  }

  const patch = patchForDest(destDir, roots)
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    // A profile switch cancels between files — never in the middle of one.
    if (op?.isStale()) {
      result.failed += items.length - i
      result.errors.push(`Export abgebrochen (Profilwechsel) – ${items.length - i} Datei(en) nicht verarbeitet`)
      break
    }
    try {
      const migrate =
        mode === 'move'
          ? (dest: string): void => {
              op?.assertWritable()
              migrateMediaRefs(item.path, dest, patch)
            }
          : undefined
      const r = await copyOrMoveFile(item.path, destDir, mode, migrate)
      if (r.partial) {
        result.partial++
        if (r.error) result.errors.push(r.error)
      } else if (r.ok) {
        // A move that could not delete its original is NOT a move: report it
        // separately so the UI never claims "safely moved" for it.
        if (r.moved) result.moved++
        else if (mode === 'move') result.partial++
        else result.copied++
        if (r.error) result.errors.push(r.error)
      } else {
        result.failed++
        if (r.error) result.errors.push(r.error)
      }
    } catch (e) {
      result.failed++
      result.errors.push(`${basename(item.path)}: ${(e as Error).message}`)
    }
    onProgress?.(i + 1, items.length, basename(item.path))
  }

  return result
}
