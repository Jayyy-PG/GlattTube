import { promises as fs } from 'fs'
import { createHash, randomUUID } from 'crypto'
import { basename, join } from 'path'
import { paths } from '../services/paths'
import { generateThumb, probeDuration, cleanupMediaOutput } from '../services/ffmpeg'
import { authorizeMediaInput } from '../services/mediaPermissions'
import { extOf, typeForExt } from '../services/extensions'
import { getDuration, setDuration, setThumb,getMedia } from '../db/queries'
import { admitWriter } from '../services/profileSession'
import { handleBound } from './bound'
import { getActiveProfile } from '../services/config'
import type { ThumbnailDemand } from '../../shared/types'
import { getPreviewResponses } from '../services/previewDiagnostics'

// Multiple concurrent ffmpeg processes each doing their own seeks/reads
// contend for the same physical read head on a single spinning/external
// drive — several simultaneous "random access" jobs typically finish SLOWER
// in total than the same jobs run with less parallelism (classic HDD seek
// thrashing). A fast local SSD (the common case) has no such penalty, so this
// only reduces concurrency for profiles the user has explicitly marked as
// Archive Mode — never inferred, and never applied to normal profiles.
const MAX_CONCURRENCY_NORMAL = 4
const MAX_CONCURRENCY_ARCHIVE = 2

function maxConcurrency(): number {
  try {
    return getActiveProfile().archiveMode ? MAX_CONCURRENCY_ARCHIVE : MAX_CONCURRENCY_NORMAL
  } catch {
    return MAX_CONCURRENCY_NORMAL
  }
}

interface QueuedJob {
  entry: PendingThumb
  run: () => void
  /** Settles the caller gracefully if this job is evicted without ever running. */
  drop: () => void
}

let active = 0
const queue: QueuedJob[] = []
// De-dupe in-flight requests so the same id isn't generated twice.
interface PendingThumb {
  promise: Promise<ThumbEnsureResult>
  demands: Map<string, 'visible' | 'background'>
  independent: boolean
  abort: AbortController
  epoch: number
}
const pending = new Map<string, PendingThumb>()
const running = new Set<AbortController>()
let stopping = false

/** App shutdown settles queued callers and waits for native decoder CLOSE. */
export async function stopThumbnailJobs(): Promise<void> {
  stopping = true
  for (const job of queue.splice(0)) job.drop()
  for (const controller of running) controller.abort()
  await Promise.allSettled([...pending.values()].map(entry => entry.promise))
}

// A fast scroll through a huge library can queue far more requests than will
// ever run before the user has moved on. Without a cap this grows unbounded
// for the session; capping it and dropping the OLDEST (least likely to still
// be visible) entries keeps memory bounded and — critically — settles their
// promise so the caller/pending-map cleans up instead of hanging forever.
const MAX_QUEUE = 200

export interface ThumbEnsureResult {
  thumb: string | null
  duration: number | null
}

let visibleStreak = 0
const visible = (job: QueuedJob): boolean => [...job.entry.demands.values()].includes('visible')
function runNext(): void {
  if (active >= maxConcurrency()) return
  // Viewport demand outranks prefetch. Every fifth admission serves the oldest
  // background request, preventing permanent starvation during continuous input.
  const foreground = queue.findIndex(visible), background = queue.findIndex(job => !visible(job))
  const index = foreground >= 0 && (visibleStreak < 4 || background < 0) ? foreground : background
  const job = index >= 0 ? queue.splice(index, 1)[0] : undefined
  if (!job) return
  visibleStreak = visible(job) ? visibleStreak + 1 : 0
  active++
  job.run()
}

/** Schedules one thumbnail job, bounded to ThumbEnsureResult (this file's only use). */
function schedule(entry: PendingThumb, work: () => Promise<ThumbEnsureResult>): Promise<ThumbEnsureResult> {
  return new Promise<ThumbEnsureResult>((resolve, reject) => {
    queue.push({
      entry,
      run: () => {
        work()
          .then(resolve, reject)
          .finally(() => {
            active--
            runNext()
          })
      },
      // Evicted while still queued (never started): resolve as "no thumbnail
      // yet" rather than leaving the request hanging — the card falls back to
      // its placeholder and can request again later (e.g. scrolled back into view).
      drop: () => resolve({ thumb: null, duration: null })
    })
    if (queue.length > MAX_QUEUE) {
      const background = queue.findIndex(job => !visible(job))
      queue.splice(background < 0 ? 0 : background, 1)[0].drop()
    }
    runNext()
  })
}

async function validJpeg(file: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(file, 'r')
    const stat = await handle.stat()
    if (stat.size < 4) return false
    const bytes = Buffer.alloc(4)
    await handle.read(bytes, 0, 2, 0)
    await handle.read(bytes, 2, 2, stat.size - 2)
    return bytes.equals(Buffer.from([255, 216, 255, 217]))
  } catch { return false } finally { await handle?.close() }
}

async function sourceStamp(file: string): Promise<string> {
  const stat = await fs.stat(file)
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}

async function ensureThumb(id: string, srcPath: string, force = false, demand?: ThumbnailDemand): Promise<ThumbEnsureResult> {
  // Admitted only while no profile switch runs. The context pins profile +
  // DB file + epoch and is re-checked right before every DB write below: if
  // the profile changed while FFmpeg/probe ran (seconds), the generated file
  // may still land in the shared thumbnail cache (harmless — path-hash
  // keyed), but the duration/thumb_path write lands nowhere.
  const ctx = admitWriter()
  if (!ctx || stopping) return { thumb: null, duration: null }
  try{authorizeMediaInput(srcPath)}catch{return{thumb:null,duration:null}}
  const media=getMedia(id);if(media&&media.path!==srcPath)return{thumb:null,duration:null}
  // De-dupe in-flight requests per context: a job admitted for another
  // profile/epoch must not answer (and stand in for) this one.
  const key = `${ctx.epoch}:${id}:${srcPath}:${force}`
  const existing = pending.get(key)
  if (existing) {
    if (demand) existing.demands.set(demand.id, demand.priority)
    else existing.independent = true
    if (existing.abort.signal.aborted) {
      // A remount cannot revive an aborted decoder. Retain its new demand while
      // awaiting native CLOSE, then retry only in the original still-live profile.
      await existing.promise
      if (!ctx.isValid() || (demand && !existing.demands.has(demand.id))) return { thumb: null, duration: null }
      return ensureThumb(id, srcPath, force, demand ? { ...demand, priority: existing.demands.get(demand.id)! } : undefined)
    }
    return existing.promise
  }
  const entry: PendingThumb = { promise: Promise.resolve({ thumb: null, duration: null }), demands: new Map(), independent: !demand, abort: new AbortController(), epoch: ctx.epoch }
  if (demand) entry.demands.set(demand.id, demand.priority)

  const isImage = typeForExt(extOf(basename(srcPath))) === 'image'
  const isVideo = typeForExt(extOf(basename(srcPath))) === 'video'
  const writeThumb = (thumbId: string, out: string): void => {
    if (ctx.isValid()&&getMedia(thumbId)?.path===srcPath) setThumb(thumbId, out)
  }
  const writeDuration = (durationId: string, secs: number): void => {
    if (ctx.isValid()&&getMedia(durationId)?.path===srcPath) setDuration(durationId, secs)
  }

  const task = schedule(entry, async (): Promise<ThumbEnsureResult> => {
    const empty = { thumb: null, duration: null }
    if (!ctx.isValid()) return empty // queued A work must not consume B's I/O budget
    const abort = entry.abort
    running.add(abort)
    // Only lives while a job runs; no permanent polling/background activity.
    const timer = setInterval(() => { if (!ctx.isValid()) abort.abort() }, 100)
    let temporary: string | undefined
    try {
      const stamp = await sourceStamp(srcPath)
      if (!ctx.isValid()) return empty
      const dir = paths.thumbsDirPath()
      await fs.mkdir(dir, { recursive: true })
      const oldHash = createHash('sha256').update(`${id}\0${srcPath}\0${stamp}`).digest('hex')
      const hash = isVideo ? createHash('sha256').update(`midpoint-v2\0${ctx.profileId}\0${ctx.dbFile}\0${id}\0${srcPath}\0${stamp}`).digest('hex') : oldHash
      const out = join(dir, `${hash}.jpg`)
      const recorded=getMedia(id)?.thumbPath
      let cached = !force&&recorded?.startsWith(join(dir,hash))&&await validJpeg(recorded)?recorded:!force&&await validJpeg(out)?out:null
      // Old video thumbnails upgrade lazily on actual visible demand. Never
      // clear the library cache or enqueue a bulk regeneration during a scan.
      const preserveLegacy = !isVideo || (!entry.independent && ![...entry.demands.values()].includes('visible'))
      if (!cached && !force && preserveLegacy && isVideo) {
        const old = recorded?.startsWith(join(dir, oldHash)) ? recorded : join(dir, `${oldHash}.jpg`)
        if (await validJpeg(old)) cached = old
      }
      if (!cached && !force && preserveLegacy && /^[a-z0-9-]+$/i.test(id)) {
        const legacy = join(dir, `${id}.jpg`)
        if (await validJpeg(legacy)) {
          const cache = await fs.stat(legacy), src = await fs.stat(srcPath)
          if (cache.mtimeMs >= Math.max(src.mtimeMs, src.ctimeMs)) cached = legacy
        }
      }
      if (!ctx.isValid()) return empty
      let duration = isImage ? null : getDuration(id)
      if (cached) {
        if (!isImage && duration == null) duration = await probeDuration(srcPath, abort.signal)
        if (await sourceStamp(srcPath) !== stamp || !ctx.isValid()) return empty
        writeThumb(id, cached)
        if (duration != null) writeDuration(id, duration)
        return { thumb: cached, duration }
      }
      if (isVideo && !(duration != null && Number.isFinite(duration) && duration > 0)) duration = await probeDuration(srcPath, abort.signal)
      const midpoint = isVideo && duration != null && Number.isFinite(duration) && duration > 0
      const attempts = isImage ? [{ time: 0, compat: true }] : midpoint
        ? [0.5, 0.35, 0.65].map(fraction => ({ time: duration! * fraction, compat: false }))
        : [{ time: 1, compat: false }, { time: 0, compat: false }, { time: 1, compat: true }]
      let res: Awaited<ReturnType<typeof generateThumb>> = { ok: false, durationSecs: null }
      for (let index = 0; index < attempts.length; index++) {
        if (abort.signal.aborted || !ctx.isValid()) break
        temporary = join(dir, `${hash}-${randomUUID()}.tmp.jpg`)
        const attempt = attempts[index]
        const candidate = await generateThumb(srcPath, temporary, attempt.time, attempt.compat, abort.signal, index === 0 ? out : join(dir, `${hash}-${index}.jpg`), isVideo)
        if (candidate.closed === false) { temporary = undefined; return empty }
        // A failed alternative must not discard an earlier decodable fallback.
        if (candidate.ok && candidate.path && await validJpeg(candidate.path)) {
          if (res.path && res.path !== candidate.path) await cleanupMediaOutput(res.path)
          res = candidate
          temporary = undefined
          if (!candidate.poorFrame) break
        } else {
          await cleanupMediaOutput(temporary).catch(() => {})
          temporary = undefined
        }
      }
      if (abort.signal.aborted || !ctx.isValid() || !res.ok || !res.path || !await validJpeg(res.path) || await sourceStamp(srcPath) !== stamp) return empty
      // Readers see only a closed, complete image. Every producer owns a unique
      // temporary path, so a cancelled older profile cannot delete B's output.
      const published=res.path
      temporary=undefined
      if (!ctx.isValid()) return empty
      duration = res.durationSecs ?? duration
      writeThumb(id, published)
      if (duration != null) writeDuration(id, duration)
      return { thumb: published, duration }
    } catch { return empty } finally {
      clearInterval(timer)
      running.delete(abort)
      if (temporary) await cleanupMediaOutput(temporary).catch(() => {})
    }
  }).finally(() => pending.delete(key))

  entry.promise = task
  pending.set(key, entry)
  return task
}

export function registerThumbnailIpc(): void {
  handleBound('thumb:previewDiagnostics', () => getPreviewResponses())
  handleBound('thumb:ensure', (e, id: string, srcPath: string, force?: boolean, demand?: ThumbnailDemand) => ensureThumb(id, srcPath, force,
    demand ? { ...demand, id: `${e.sender?.id ?? 0}:${demand.id}` } : undefined), () => ({
    thumb: null,
    duration: null
  }))
  handleBound('thumb:demand', (e, id: string, priority: 'visible' | 'background' | null) => {
    const ctx = admitWriter(), key = `${e.sender?.id ?? 0}:${id}`
    if (!ctx) return
    for (const entry of pending.values()) {
      if (entry.epoch !== ctx.epoch || !entry.demands.has(key)) continue
      if (priority) entry.demands.set(key, priority)
      else entry.demands.delete(key)
      if (!entry.independent && !entry.demands.size) {
        const index = queue.findIndex(job => job.entry === entry)
        if (index >= 0) queue.splice(index, 1)[0].drop()
        else entry.abort.abort()
      }
    }
  }, () => {})
}
