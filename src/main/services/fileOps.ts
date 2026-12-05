import { accessSync, promises as fsp } from 'fs'
import { randomBytes } from 'crypto'
import type { FileHandle } from 'fs/promises'
import { copyBytes, linkOwned, removeOwnedFile, PublicationUncertainError, type FileIdentity } from './fileTransferIo'
import { basename, dirname, extname, join, resolve } from 'path'
import { shell } from 'electron'
import { migrateMediaRefs, removeMediaByPath } from '../db/queries'
import { assertTransferAdmission } from './transferDispatch'

/** Split a filename into base + extension (leading-dot files have no ext). */
export function splitExt(name: string): { base: string; ext: string } {
  const ext = extname(name)
  if (!ext || name.lastIndexOf('.') <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, name.length - ext.length), ext }
}

/** Make a filename safe on Windows; never empty. */
export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/, '')
    .trim()
  return cleaned || 'unbenannt'
}

/** The n-th candidate name in destDir: n=1 → name, n≥2 → "base (n).ext". */
function candidatePath(destDir: string, name: string, n: number): string {
  if (n === 1) return join(destDir, name)
  const { base, ext } = splitExt(name)
  return join(destDir, `${base} (${n})${ext}`)
}

/**
 * A destination path that doesn't exist right now (" (2)", " (3)"…).
 * Advisory only — between this check and a later write another process may
 * create the file. Writers must use transferFile, which claims the
 * name atomically.
 */
export function uniquePath(destDir: string, name: string): string {
  for (let n = 1; ; n++) {
    const p = candidatePath(destDir, name, n)
    try {
      accessSync(p)
    } catch {
      return p
    }
  }
}

export interface FileOpResult {
  ok: boolean
  code?: string
  error?: string
  newPath?: string
  /** Incomplete cleanup or source removal, including leftovers after a failed operation. See error. */
  partial?: boolean
  publication?: 'confirmed' | 'uncertain'
}

/** The tracked operation a file op runs in (services/profileSession.ts); checked before DB writes. */
export interface WriteGuard {
  assertWritable: () => void
}

/** Map a destination dir to a watched root + category so moved files keep their place. */
export function patchForDest(destDir: string, roots: string[]): { category: string; root: string } {
  const root =
    roots.find((r) => destDir === r || destDir.startsWith(r + '\\') || destDir.startsWith(r + '/')) ?? ''
  const category = !root || destDir === root ? 'Allgemein' : basename(destDir)
  return { category, root }
}

const MAX_NAME_ATTEMPTS = 10000

function errCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException)?.code
}

function samePath(a: string, b: string): boolean {
  const ra = resolve(a)
  const rb = resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}

/** Keep the original handle open so a deleted file ID cannot be reused. */
interface OwnedFile extends FileIdentity {
  handle: FileHandle
}

async function opened(path: string, flags: string): Promise<OwnedFile> {
  const handle = await fsp.open(path, flags)
  try {
    const st = await handle.stat({ bigint: true })
    if (!st.isFile() || st.ino === 0n) throw new Error('Dateiidentität nicht verfügbar')
    return { path, ino: st.ino, dev: st.dev, handle }
  } catch (e) {
    await handle.close()
    throw e
  }
}

async function removeOwned(file: FileIdentity, preservedCopy?: FileIdentity): Promise<boolean> {
  try {
    await removeOwnedFile(file, preservedCopy)
    return true // missing/replaced: nothing of ours at this name; foreign file untouched
  } catch {
    return false
  }
}

/** Drop OUR write access while retaining an identity pin before protected comparison. */
async function downgradeToRead(file: OwnedFile): Promise<void> {
  const reader = await opened(file.path, 'r')
  if (reader.ino !== file.ino || reader.dev !== file.dev) {
    await reader.handle.close()
    throw new Error('Temporäre Datei wurde ersetzt')
  }
  await file.handle.close()
  file.handle = reader.handle
}

async function createOwnedTemp(dir: string, name: string): Promise<OwnedFile> {
  for (let i = 0; i < 8; i++) {
    try {
      return await opened(join(dir, `.${name}.${randomBytes(8).toString('hex')}.gtpart`), 'wx+')
    } catch (e) {
      if (errCode(e) !== 'EEXIST') throw e
    }
  }
  throw new Error('kein temporärer Dateiname verfügbar')
}

/** Publication and cleanup are separate commits: cleanup must never republish. */
async function publishNoReplace(file: OwnedFile, destDir: string, name: string): Promise<OwnedFile> {
  for (let n = 1; n <= MAX_NAME_ATTEMPTS; n++) {
    const candidate = candidatePath(destDir, name, n)
    try {
      await linkOwned(file, candidate)
      return { ...file, path: candidate }
    } catch (e) {
      if (errCode(e) !== 'EEXIST') throw e
    }
  }
  throw new Error('kein freier Dateiname im Zielordner')
}

export interface TransferResult {
  ok: boolean
  code?: string
  /** Where the file now is (the verified copy), when ok. */
  dest?: string
  /** True only if the file now exists ONLY at dest. */
  moved: boolean
  /** Cleanup/source removal incomplete; also set on failed operations that leave temporary files. */
  partial?: boolean
  error?: string
  publication?: 'confirmed' | 'uncertain'
}

/**
 * Copy through exclusive handles, publish atomically without replacement, then
 * update the DB before source disposal. Every disposal verifies identity and
 * deletes through the same Windows handle; unsupported primitives fail closed.
 * A published copy survives a temp-cleanup failure and is reported as partial.
 */
export async function transferFile(
  src: string,
  destDir: string,
  mode: 'copy' | 'move',
  beforeRemovingSource?: (dest: string) => void
): Promise<TransferResult> {
  const name = basename(src)
  const fail = (error: string): TransferResult => ({ ok: false, moved: false, error })
  try { assertTransferAdmission() } catch(e) { return {...fail((e as Error).message),code:'TRANSFER_BLOCKED'} }
  let source: OwnedFile
  try {
    source = await opened(src, 'r')
  } catch {
    return fail(`${name}: Quelldatei nicht gefunden oder nicht eindeutig zugeordnet`)
  }
  let tmp: OwnedFile | undefined
  try {
    const original = await source.handle.stat({ bigint: true })
    await fsp.mkdir(destDir, { recursive: true })
    if (mode === 'move' && samePath(dirname(src), destDir)) return { ok: true, dest: src, moved: true }
    tmp = await createOwnedTemp(destDir, name)
    const discardTmp = async (why: string): Promise<TransferResult> => {
      const cleaned = await removeOwned(tmp!)
      return { ...fail(cleaned ? why : `${why}; temporäre Datei ${basename(tmp!.path)} konnte nicht entfernt werden`),
        ...(cleaned ? {} : { partial: true }) }
    }
    try {
      await copyBytes(source.handle, tmp.handle)
    } catch (e) {
      return await discardTmp(`${name}: Kopie fehlgeschlagen (${(e as Error).message}) – Original unverändert`)
    }
    const copied = await tmp.handle.stat({ bigint: true })
    const after = await source.handle.stat({ bigint: true })
    if (copied.size !== original.size || after.size !== original.size || after.mtimeNs !== original.mtimeNs) {
      return await discardTmp(`${name}: Kopie unvollständig oder Quelle geändert – Original unverändert`)
    }
    await downgradeToRead(tmp)
    let published: OwnedFile
    try {
      published = await publishNoReplace(tmp, destDir, name)
    } catch (e) {
      if (e instanceof PublicationUncertainError) {
        return { ok: false, moved: false, partial: true, dest: e.destination, publication: e.publication,
          error: `${e.message}; Original und temporäre Kopie bleiben erhalten: ${tmp.path}` }
      }
      return await discardTmp(`${name}: Kopie konnte nicht sicher abgelegt werden (${(e as Error).message}) – Original unverändert`)
    }
    const dest = published.path
    const cleaned = await removeOwned(tmp)
    const cleanupError = cleaned ? undefined : `temporäre Datei ${basename(tmp.path)} konnte nicht entfernt werden`
    if (mode === 'copy') return { ok: true, dest, moved: false, ...(cleaned ? {} : { partial: true, error: cleanupError }) }

    try {
      beforeRemovingSource?.(dest)
    } catch (e) {
      const rolledBack = await removeOwned(published, source)
      return { ...fail(`${name}: Bibliothek konnte nicht aktualisiert werden (${(e as Error).message}) – Original unverändert` +
        (rolledBack ? '' : `; Kopie ${basename(dest)} bleibt im Zielordner`) + (cleanupError ? `; ${cleanupError}` : '')),
        ...(!rolledBack || !cleaned ? { partial: true, dest } : {}) }
    }
    try {
      const result = await removeOwnedFile(source, published)
      if (result !== 'removed') throw new Error('Quelldatei wurde zwischenzeitlich ersetzt oder entfernt')
    } catch (e) {
      return { ok: true, dest, moved: false, partial: true,
        error: `${name}: kopiert, Original konnte nicht sicher entfernt werden (${(e as Error).message}) – die Datei liegt möglicherweise an beiden Orten` +
          (cleanupError ? `; ${cleanupError}` : '') }
    }
    return { ok: true, dest, moved: true, ...(cleaned ? {} : { partial: true, error: cleanupError }) }
  } catch (e) {
    return fail(`${name}: ${(e as Error).message}`)
  } finally {
    await tmp?.handle.close()
    await source.handle.close()
  }
}

/** Move a file into destDir (copy → verify → migrate DB → delete original). Never loses the file. */
export async function moveFile(
  src: string,
  destDir: string,
  patch: { category?: string; root?: string } = {},
  guard?: WriteGuard
): Promise<FileOpResult> {
  const r = await transferFile(src, destDir, 'move', (dest) => {
    guard?.assertWritable()
    migrateMediaRefs(src, dest, patch)
  })
  return { ok: r.ok, code:r.code, newPath: r.dest, error: r.error, partial: r.partial, publication: r.publication }
}

/** Copy a file into destDir (verified, never overwrites). No DB change. */
export async function copyFile(src: string, destDir: string): Promise<FileOpResult> {
  const r = await transferFile(src, destDir, 'copy')
  return { ok: r.ok, code:r.code, newPath: r.dest, error: r.error, partial: r.partial, publication: r.publication }
}

/** Rename using exclusive link publication, then identity-bound source disposal. */
export async function renameFile(src: string, newBaseName: string, guard?: WriteGuard): Promise<FileOpResult> {
  let source: OwnedFile | undefined
  try {
    assertTransferAdmission()
    source = await opened(src, 'r')
    const { ext } = splitExt(basename(src))
    const safe = sanitizeFilename(newBaseName)
    if (`${safe}${ext}` === basename(src)) return { ok: true, newPath: src }
    guard?.assertWritable()
    const published = await publishNoReplace(source, dirname(src), `${safe}${ext}`)
    try {
      guard?.assertWritable()
      migrateMediaRefs(src, published.path, { title: safe })
    } catch (e) {
      const cleaned = await removeOwned(published, source)
      return { ok: false, ...(cleaned ? {} : { partial: true, newPath: published.path }),
        error: `Bibliothek konnte nicht aktualisiert werden (${(e as Error).message}) – Original unverändert` +
          (cleaned ? '' : `; Kopie ${basename(published.path)} bleibt im Zielordner`) }
    }
    try {
      if (await removeOwnedFile(source, published) !== 'removed') throw new Error('Quelldatei inzwischen ersetzt oder entfernt')
    } catch (e) {
      return { ok: true, partial: true, newPath: published.path,
        error: `Neuer Name erstellt, ursprünglicher Name konnte nicht sicher entfernt werden (${(e as Error).message})` }
    }
    return { ok: true, newPath: published.path }
  } catch (e) {
    if (e instanceof PublicationUncertainError) {
      return { ok: false, partial: true, newPath: e.destination, publication: e.publication, error: e.message }
    }
    return { ok: false, code:(e as {code?:string}).code, error: (e as Error).message }
  } finally {
    await source?.handle.close()
  }
}

/** Delete a file to the OS Recycle Bin, then drop its library row. */
export async function trashFile(src: string, guard?: WriteGuard): Promise<FileOpResult> {
  try {
    guard?.assertWritable()
    try {
      await fsp.stat(src)
      await shell.trashItem(src)
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw e // already gone: just drop the row
    }
    guard?.assertWritable()
    removeMediaByPath(src)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}
