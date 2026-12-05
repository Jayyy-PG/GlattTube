/**
 * Milestone 1 / Checkpoint D benchmark (F04 playlist search, F05 tag loading).
 * Run with `npm run bench:sqlite` (Electron's Node + vite-node, so the real
 * better-sqlite3 driver and the real query builders from src/main/db are used).
 *
 * Builds a disposable DB in the OS temp dir — 100k media, 300k tags, 100
 * playlists x 25 items, 50 categories (sizes via GT_BENCH_N /
 * GT_BENCH_PLAYLISTS / GT_BENCH_PER_PLAYLIST) — old vs new on the SAME data:
 *  - search COUNT / SELECT without and with idx_playlist_items_media_playlist
 *  - a 500-item grid page with the old (read-every-tag) and new tag loader.
 * No ANALYZE: the app never runs it, so real profile DBs have no sqlite_stat1.
 * Each measurement prints as soon as it finishes. Never touches %APPDATA%.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { monitorEventLoopDelay } from 'perf_hooks'
import { closeDb, getDb, switchProfileDb } from '../src/main/db/connection'
import { buildEffectiveCountQuery, buildEffectiveListQuery, listEffectiveMedia } from '../src/main/db/queries'
import type { LibraryFilter } from '../src/shared/types'

const N = Number(process.env.GT_BENCH_N) || 100_000
const PLAYLISTS = Number(process.env.GT_BENCH_PLAYLISTS) || 100
const PER_PLAYLIST = Number(process.env.GT_BENCH_PER_PLAYLIST) || 25
const dir = mkdtempSync(join(tmpdir(), 'gt-bench-'))
const report: Record<string, unknown> = {}

interface Stat { runs: number; median: number; min: number; max: number; loopDelayMaxMs: number }

async function measure(name: string, runs: number, fn: () => unknown): Promise<Stat> {
  const samples: number[] = []
  const h = monitorEventLoopDelay({ resolution: 1 })
  h.enable()
  for (let r = 0; r < runs; r++) {
    await new Promise((res) => setImmediate(res)) // each query is observed as its own blocking period
    const t = performance.now()
    fn()
    samples.push(performance.now() - t)
  }
  await new Promise((res) => setTimeout(res, 5))
  h.disable()
  const s = [...samples].sort((a, b) => a - b)
  const stat = { runs, median: s[Math.floor(s.length / 2)], min: s[0], max: s[s.length - 1], loopDelayMaxMs: h.max / 1e6 }
  report[name] = stat
  const f = (n: number): string => n.toFixed(1).padStart(9)
  console.log(`${name.padEnd(36)} runs ${String(runs).padStart(2)}  median ${f(stat.median)} ms  min ${f(stat.min)}  max ${f(stat.max)}  loop-delay max ${f(stat.loopDelayMaxMs)}`)
  return stat
}

/** The pre-milestone tag loader's behaviour for pages > 200 rows: read EVERY tag. */
function oldTagsFor(ids: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  const want = new Set(ids)
  const rows = getDb().prepare('SELECT media_id, tag FROM media_tags').all() as { media_id: string; tag: string }[]
  for (const r of rows) if (want.has(r.media_id)) (map.get(r.media_id) ?? map.set(r.media_id, []).get(r.media_id)!).push(r.tag)
  return map
}

const plan = (q: { sql: string; params: unknown[] }): string[] =>
  (getDb().prepare('EXPLAIN QUERY PLAN ' + q.sql).all(...q.params) as { detail: string }[]).map((r) => r.detail)

async function main(): Promise<void> {
  switchProfileDb(join(dir, 'bench.db')) // real schema + migrations
  const db = getDb()
  const t0 = performance.now()
  db.transaction(() => {
    const media = db.prepare(
      `INSERT INTO media (id, path, type, title, description, category, source_category, root, added, filedate, size)
       VALUES (?, ?, ?, ?, '', ?, ?, 'D:\\Clips', '2024-01-01', ?, ?)`
    )
    const tag = db.prepare('INSERT INTO media_tags (media_id, tag) VALUES (?, ?)')
    for (let i = 0; i < N; i++) {
      media.run(`m${i}`, `D:\\Clips\\Kat${i % 50}\\clip${i}.mp4`, i % 20 === 0 ? 'sound' : i % 7 === 0 ? 'image' : 'video',
        `Clip ${i} Spiel ${i % 50}`, `Kategorie ${i % 50}`, `Kat${i % 50}`,
        `20${10 + (i % 15)}-0${1 + (i % 9)}-1${i % 10}T12:00:00.000Z`, i * 1000)
      tag.run(`m${i}`, `tag${i % 1000}`)
      tag.run(`m${i}`, `spiel${i % 50}`)
      tag.run(`m${i}`, `jahr${2015 + (i % 10)}`)
    }
    const pl = db.prepare('INSERT INTO playlists (id, name, created) VALUES (?, ?, ?)')
    const item = db.prepare('INSERT OR IGNORE INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, ?)')
    for (let p = 0; p < PLAYLISTS; p++) {
      pl.run(`p${p}`, `Playlist ${p}`, '2024-01-01')
      for (let k = 0; k < PER_PLAYLIST; k++) item.run(`p${p}`, `m${(p * 7919 + k * 104729) % N}`, k)
    }
  })()
  report.dataset = db.prepare(
    'SELECT (SELECT COUNT(*) FROM media) media, (SELECT COUNT(*) FROM media_tags) tags, (SELECT COUNT(*) FROM playlists) playlists, (SELECT COUNT(*) FROM playlist_items) playlistItems, (SELECT COUNT(DISTINCT category) FROM media) categories'
  ).get()
  console.log('dataset', JSON.stringify(report.dataset), `built in ${Math.round(performance.now() - t0)} ms`)

  const noHit: LibraryFilter = { search: 'kein-treffer-xyz', limit: 500, offset: 0 }
  const plHit: LibraryFilter = { search: 'Playlist 12', limit: 500, offset: 0 }
  const cq = buildEffectiveCountQuery(noHit, {})
  const lq = buildEffectiveListQuery(noHit, {})
  const lqHit = buildEffectiveListQuery(plHit, {})
  const run = (q: { sql: string; params: unknown[] }, m: 'get' | 'all') => (): unknown => db.prepare(q.sql)[m](...q.params)
  const results = (): unknown => [db.prepare(cq.sql).get(...cq.params), (db.prepare(lqHit.sql).all(...lqHit.params) as unknown[]).length]

  // F04 before = pre-milestone schema (no media_id index on playlist_items)
  db.exec('DROP INDEX idx_playlist_items_media_playlist')
  report.searchPlanBefore = plan(cq)
  console.log('plan before:', (report.searchPlanBefore as string[]).join(' | '))
  await measure('search COUNT (no hit)      before', 3, run(cq, 'get'))
  await measure('search SELECT 500 (no hit) before', 3, run(lq, 'all'))
  await measure('search SELECT 500 (playlist term) before', 3, run(lqHit, 'all'))
  const before = JSON.stringify(results())

  db.exec('CREATE INDEX idx_playlist_items_media_playlist ON playlist_items(media_id, playlist_id)')
  report.searchPlanAfter = plan(cq)
  console.log('plan after: ', (report.searchPlanAfter as string[]).join(' | '))
  await measure('search COUNT (no hit)      after', 15, run(cq, 'get'))
  await measure('search SELECT 500 (no hit) after', 15, run(lq, 'all'))
  await measure('search SELECT 500 (playlist term) after', 15, run(lqHit, 'all'))
  const after = JSON.stringify(results())
  console.log(`search results identical before/after: ${before === after} ${after}`)
  if (before !== after) process.exitCode = 1

  // F05: one 500-item grid page, first page and a deep page
  for (const offset of [0, 50_000]) {
    const pageQ = buildEffectiveListQuery({ limit: 500, offset }, {})
    const mediaOnly = (): { id: string }[] => db.prepare(pageQ.sql).all(...pageQ.params) as { id: string }[]
    const ids = mediaOnly().map((r) => r.id)
    await measure(`page@${offset} media only`, 30, mediaOnly)
    await measure(`page@${offset} OLD tag enrichment`, 30, () => {
      mediaOnly()
      oldTagsFor(ids)
    })
    await measure(`page@${offset} NEW listEffectiveMedia`, 30, () => listEffectiveMedia({ limit: 500, offset }, {}))
    const oldTags = oldTagsFor(ids)
    const same = listEffectiveMedia({ limit: 500, offset }, {}).every(
      (m) => JSON.stringify(m.tags) === JSON.stringify([...(oldTags.get(m.id) ?? [])].sort()) // same tags, alphabetical
    )
    console.log(`page@${offset} tags identical old/new and alphabetical: ${same}`)
    if (!same) process.exitCode = 1
  }

  const out = join(tmpdir(), 'gt-bench-report.json')
  writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(`report written to ${out}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    closeDb()
    rmSync(dir, { recursive: true, force: true })
  })
