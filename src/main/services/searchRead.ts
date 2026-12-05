import { Worker } from 'worker_threads'
import { getDb } from '../db/connection'
import { buildEffectiveCountQuery, buildEffectiveListQuery, rowToMedia, TAGS_BY_IDS_SQL, type MediaRow, type EffectiveVisibility } from '../db/queries'
import { admitWriter } from './profileSession'
import type { LibraryFilter, MediaItem, LibraryView, PlaylistView } from '../../shared/types'

interface Result { offset?: number; count?: number; items?: { row: MediaRow; tags: string[] }[]; directories?: Record<string, string[]>; error?: string; sqlMs?: number }
const source = String.raw`
const { parentPort, workerData } = require('worker_threads');
const Database = require(workerData.driver);
const { dirname, normalize, relative, isAbsolute, sep } = require('path');
parentPort.on('message', job => {
  let db, result;
  const start = performance.now(), cancelled = () => job.cancel && Atomics.load(job.cancel, 0);
  try {
    if (cancelled()) result = {};
    else {
      db = new Database(job.file, { readonly: true, fileMustExist: true, timeout: 2000 });
      db.pragma('query_only = ON');
      result = db.transaction(() => {
        if (job.kind === 'directories') {
          const directories = Object.create(null);
          for (const root of job.roots) {
            const seen = new Map(), base = normalize(root);
            for (const row of db.prepare('SELECT path FROM media WHERE root = ?').iterate(root)) {
              if (cancelled()) return {};
              for (let folder = dirname(normalize(row.path)); ; folder = dirname(folder)) {
                const rel = relative(base, folder);
                if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) break;
                const key = process.platform === 'win32' ? folder.toLowerCase() : folder;
                if (seen.has(key)) break;
                seen.set(key, folder);
              }
            }
            directories[root] = [...seen.values()].sort((a, b) => a.localeCompare(b, 'de-CH', { numeric: true }));
          }
          return { directories };
        }
        if (job.kind === 'count') return { count: db.prepare(job.sql).get(...job.params).n };
        let offset = job.params[job.params.length - 1] || 0;
        const params = [...job.params];
        if (job.anchor) {
          const row = db.prepare(job.anchor.sql).get(...job.anchor.params);
          if (!row || cancelled()) return { count: 0, items: [], offset: 0 };
          offset = Math.floor(row.position / 500) * 500;
          params[params.length - 1] = offset;
        }
        const rows = db.prepare(job.sql).all(...params), tags = new Map();
        if (cancelled()) return {};
        if (rows.length) for (const tag of db.prepare(job.tagsSql).all(JSON.stringify(rows.map(row => row.id)))) {
          if (!tags.has(tag.media_id)) tags.set(tag.media_id, []);
          tags.get(tag.media_id).push(tag.tag);
        }
        const count = job.kind === 'view' && !cancelled() ?
          (job.emptyFirstPageIsZero && rows.length === 0 ? 0 : db.prepare(job.count.sql).get(...job.count.params).n) : undefined;
        return { count, offset, items: rows.map(row => ({ row, tags: tags.get(row.id) || [] })) };
      })();
    }
  } catch (error) { result = { error: error.message }; }
  finally { if (db) db.close(); }
  parentPort.postMessage({ ...result, sqlMs: performance.now()-start });
});
parentPort.postMessage({ ready: true });
`
interface Job { data: object; valid: () => boolean; resolve: (result: Result) => void; reject: (error: Error) => void; scope?: string; cancel?: Int32Array; admitted: number; started?: number }
const queue: Job[] = []
let active: Job | undefined, worker: Worker | undefined
let ready = false, stopping = false
const idle = new Set<() => void>()

function settle(job: Job, result: Result): void {
  if (stopping || !job.valid() || (job.cancel && Atomics.load(job.cancel, 0))) job.resolve({})
  else if (result.error) job.reject(new Error(result.error))
  else job.resolve(result)
}
function pump(): void {
  if (active) return
  while (queue.length && (stopping || !queue[0].valid())) queue.shift()!.resolve({})
  if (!queue.length) { worker?.unref(); idle.forEach(resolve => resolve()); idle.clear(); return }
  if (!worker) {
    let instance: Worker
    try { instance = new Worker(source, { eval: true, workerData: { driver: require.resolve('better-sqlite3') } }) }
    catch (error) { queue.shift()!.reject(error as Error); pump(); return }
    worker = instance; ready = false
    let failure: Error | undefined
    instance.on('message', (result: Result & { ready?: boolean }) => {
      if (worker !== instance) return
      if (result.ready) { ready = true; pump(); return }
      const job = active; active = undefined
      if (job) settle(job, result)
      pump()
    })
    instance.on('error', error => { failure = error })
    instance.once('exit', () => {
      if (worker !== instance) return
      worker = undefined; ready = false
      const job = active; active = undefined
      if (job) settle(job, { error: failure?.message ?? 'Search worker exited without result' })
      else if (queue.length) queue.shift()!.reject(failure ?? new Error('Search worker failed to start'))
      pump()
    })
    return
  }
  if (!ready) return
  active = queue.shift()!
  active.started = performance.now()
  worker.ref()
  worker.postMessage(active.data)
}

/** Explicit UI scope only: independent reads are never superseded or evicted. */
export function cancelSearchView(scope: string): void {
  if (active?.scope === scope && active.cancel) Atomics.store(active.cancel, 0, 1)
  for (let n = queue.length-1; n >= 0; n--) if (queue[n].scope === scope) queue.splice(n, 1)[0].resolve({})
}

/** Reuse the isolate/driver, but close each read-only DB before replying. */
function read(kind: 'list' | 'count' | 'view', filter: LibraryFilter, visibility: EffectiveVisibility, scope?: string, anchorId?: string): Promise<Result> {
  getDb()
  const ctx = admitWriter()
  if (stopping || !ctx?.dbFile) return Promise.resolve({})
  if (scope) cancelSearchView(scope)
  const query = kind === 'count' ? buildEffectiveCountQuery(filter, visibility) : buildEffectiveListQuery(filter, visibility)
  const ordered = anchorId ? buildEffectiveListQuery({ ...filter, limit: -1, offset: 0 }, visibility) : undefined
  const anchor = ordered ? { sql: `SELECT position FROM (SELECT id, ROW_NUMBER() OVER () - 1 AS position FROM (${ordered.sql})) WHERE id = ?`, params: [...ordered.params, anchorId] } : undefined
  return new Promise((resolve, reject) => {
    if (queue.length >= 16) { reject(new Error('Search queue full')); return }
    const cancel = scope ? new Int32Array(new SharedArrayBuffer(4)) : undefined
    queue.push({ data: { ...query, kind, anchor, file: ctx.dbFile, tagsSql: TAGS_BY_IDS_SQL, cancel,
      emptyFirstPageIsZero: (filter.offset ?? 0) === 0 && (filter.limit ?? -1) !== 0,
      count: kind === 'view' ? buildEffectiveCountQuery(filter, visibility) : undefined },
      valid: ctx.isValid, resolve, reject, scope, cancel, admitted: performance.now() })
    pump()
  })
}
export async function searchList(filter: LibraryFilter, visibility: EffectiveVisibility): Promise<MediaItem[]> {
  return (await read('list', filter, visibility)).items?.map(item => rowToMedia(item.row, item.tags)) ?? []
}
export async function searchCount(filter: LibraryFilter, visibility: EffectiveVisibility): Promise<number> {
  return (await read('count', filter, visibility)).count ?? 0
}
/** Browse registered roots using indexed media paths on the read-only worker. */
export async function readIndexedDirectories(roots: string[]): Promise<Record<string, string[]>> {
  const scope = 'settings-directories'
  getDb()
  const ctx = admitWriter()
  if (stopping || !ctx?.dbFile) return {}
  cancelSearchView(scope)
  const result = await new Promise<Result>((resolve, reject) => {
    if (queue.length >= 16) { reject(new Error('Search queue full')); return }
    const cancel = new Int32Array(new SharedArrayBuffer(4))
    queue.push({ data: { kind: 'directories', roots, file: ctx.dbFile, cancel },
      valid: ctx.isValid, resolve, reject, scope, cancel, admitted: performance.now() })
    pump()
  })
  return result.directories ?? {}
}
export async function searchView(filter: LibraryFilter, visibility: EffectiveVisibility, scope: string): Promise<LibraryView> {
  const result = await read('view', filter, visibility, scope)
  return { items: result.items?.map(item => rowToMedia(item.row, item.tags)) ?? [], totalCount: result.count ?? 0 }
}
/** Independent source reads share the reusable worker without cancelling UI search. */
export async function searchPlaybackView(filter: LibraryFilter, visibility: EffectiveVisibility, anchorId?: string): Promise<PlaylistView> {
  const result = await read('view', { ...filter, limit: 500, offset: Math.max(0, filter.offset ?? 0) }, visibility, undefined, anchorId)
  return { items: result.items?.map(item => rowToMedia(item.row, item.tags)) ?? [], totalCount: result.count ?? 0, offset: result.offset ?? 0 }
}
export async function stopSearchReads(): Promise<void> {
  stopping = true
  queue.splice(0).forEach(job => job.resolve({}))
  if (active) await new Promise<void>(resolve => idle.add(resolve))
  const instance = worker; worker = undefined
  await instance?.terminate() // no job/connection remains; never interrupt active SQLite
}
