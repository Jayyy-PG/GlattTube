/**
 * Helpers for *.native.test.ts. Everything lives under the mocked, disposable
 * userData directory (see nativeSetup.ts) or under fresh OS temp dirs.
 */
import Database from 'better-sqlite3'
import { app } from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { getCurrentDbFile, switchProfileDb } from '../db/connection'
import { getActiveProfileId, saveConfig, type ProfileLibrarySettings, type ProfileMeta } from '../services/config'
import { paths } from '../services/paths'
import { bindProfileSession, currentActionGeneration } from '../services/profileSession'

let counter = 0

/**
 * Fresh profiles with their own, empty DB files; the first one is active and
 * opened. Returns the profiles plus the absolute path of each DB file.
 */
export function setupProfiles(
  ids: string[] = ['A', 'B'],
  settings: Record<string, Partial<ProfileLibrarySettings>> = {}
): { profiles: ProfileMeta[]; dbPath: (id: string) => string } {
  const tag = ++counter
  const profiles: ProfileMeta[] = ids.map((id) => ({
    id,
    name: `Profil ${id}`,
    dbFile: `t${tag}-${id}.db`,
    createdAt: new Date().toISOString(),
    archiveMode: false
  }))
  saveConfig({
    profiles,
    activeProfileId: ids[0],
    profileSettings: Object.fromEntries(ids.map((id) => [id, { folders: [], ...(settings[id] ?? {}) }]))
  })
  const dbPath = (id: string): string => paths.dbFileForProfile(profiles.find((p) => p.id === id)!.dbFile)
  // Create every profile's DB with the real schema, then open the first.
  for (const id of [...ids].reverse()) switchProfileDb(dbPath(id))
  bindProfileSession({ activeProfileId: getActiveProfileId, currentDbFile: getCurrentDbFile })
  return { profiles, dbPath }
}

/** Query a DB file through its OWN short-lived connection (never the app's). */
export function queryFile<T = Record<string, unknown>>(file: string, sql: string, ...params: unknown[]): T[] {
  const conn = new Database(file, { readonly: true, fileMustExist: true })
  try {
    return conn.prepare(sql).all(...params) as T[]
  } finally {
    conn.close()
  }
}

export function mediaPathsIn(file: string): string[] {
  return queryFile<{ path: string }>(file, 'SELECT path FROM media ORDER BY path').map((r) => r.path)
}

/** Fresh temp directory populated from { 'rel/path.mp4': 'content' }. */
export function makeTree(spec: Record<string, string>, prefix = 'gt-tree-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  for (const [rel, content] of Object.entries(spec)) {
    const full = join(root, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

/** Invoke a REAL ipcMain handler registered by the code under test (see nativeSetup.ts). */
export function ipc<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const handlers = (globalThis as { __gtIpcHandlers?: Map<string, (...a: unknown[]) => unknown> }).__gtIpcHandlers
  const fn = handlers?.get(channel)
  if (!fn) throw new Error(`no ipc handler registered for ${channel}`)
  const token = args.at(-1) as { __profile?: string; __generation?: number } | undefined
  if (token && typeof token.__profile === 'string' && token.__generation === undefined) {
    args[args.length - 1] = { ...token, __generation: currentActionGeneration() }
  }
  // Like Electron's ipcMain.handle: a synchronous throw becomes a rejected invoke.
  try {
    return Promise.resolve(fn({ sender: null }, ...args)) as Promise<T>
  } catch (e) {
    return Promise.reject(e)
  }
}

export function userDataDir(): string {
  return app.getPath('userData')
}

/** A promise you can resolve from outside — makes races deterministic. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((r) => (open = r))
  return { promise, open }
}

/** Poll until `cond` is true (bounded), for waiting on async progress without fixed sleeps. */
export async function until(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('until(): condition not reached in time')
    await new Promise((r) => setTimeout(r, 5))
  }
}
