/**
 * Checkpoint D (F04/F05): query plans and result semantics. The 100k-row
 * before/after benchmark lives in scripts/bench-sqlite.ts (npm run bench:sqlite):
 * its un-indexed "before" queries block for longer than vitest's worker RPC
 * allows, so it cannot run inside the test runner.
 *
 * Everything runs against disposable DB files in the test's temp userData.
 */
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { getDb, switchProfileDb } from './connection'
import { addToPlaylist, createPlaylist } from './playlists'
import {
  buildEffectiveCountQuery,
  buildEffectiveListQuery,
  countEffectiveMedia,
  getMedia,
  listEffectiveMedia,
  listMediaByIds,
  TAGS_BY_IDS_SQL,
  updateMedia
} from './queries'
import type { LibraryFilter } from '../../shared/types'
import { userDataDir } from '../test/fixtures'

let dbSeq = 0
function freshDb(tag: string): void {
  switchProfileDb(join(userDataDir(), `perf-${tag}-${Date.now()}-${++dbSeq}.db`))
}

const insertMedia = (i: number, extra: Partial<{ title: string; filedate: string }> = {}): void => {
  getDb()
    .prepare(
      `INSERT INTO media (id, path, type, title, description, category, source_category, root, added, filedate, size)
       VALUES (?, ?, ?, ?, '', ?, ?, 'D:\\Clips', '2024-01-01', ?, ?)`
    )
    .run(
      `m${i}`,
      `D:\\Clips\\Kat${i % 50}\\clip${i}.mp4`,
      i % 20 === 0 ? 'sound' : i % 7 === 0 ? 'image' : 'video',
      extra.title ?? `Clip ${i}`,
      `Kategorie ${i % 50}`,
      `Kat${i % 50}`,
      extra.filedate ?? `20${10 + (i % 15)}-0${1 + (i % 9)}-1${i % 10}T12:00:00.000Z`,
      i * 1000
    )
}
const plan = (sql: string, params: unknown[]): string[] =>
  (getDb().prepare('EXPLAIN QUERY PLAN ' + sql).all(...params) as { detail: string }[]).map((r) => r.detail)

describe('F04 — playlist-name search uses an index per media row', () => {
  it('search COUNT and SELECT seek playlist_items by media_id instead of scanning it', () => {
    freshDb('plan')
    // M3 global searches materialize matching IDs once; selective searches
    // retain the M1 media_id lookup rather than scanning every tag/playlist.
    const filter: LibraryFilter = { search: 'abc', category: 'narrow', limit: 500, offset: 0 }
    for (const q of [buildEffectiveCountQuery(filter, {}), buildEffectiveListQuery(filter, {})]) {
      const steps = plan(q.sql, q.params)
      expect(steps.some((s) => /SEARCH pi USING COVERING INDEX idx_playlist_items_media_playlist \(media_id=\?\)/.test(s))).toBe(true)
      expect(steps.some((s) => /SCAN pi\b/.test(s))).toBe(false)
    }
  })

  it('search results are identical with and without the index (title, tag, playlist name, date)', () => {
    freshDb('sem')
    for (let i = 0; i < 300; i++) insertMedia(i)
    updateMedia('m5', { title: 'Clip 5', category: 'Kategorie 5', tags: ['Sommerfest'] })
    const pl = createPlaylist('Urlaubsvideos')
    for (const id of ['m7', 'm8', 'm150']) addToPlaylist(pl.id, id)
    const terms = ['Urlaub', 'sommer', 'Clip 12', '2014', 'Kategorie 3', 'nichts-passt']
    const run = (): string[][] =>
      terms.map((search) =>
        listEffectiveMedia({ search, sort: 'title', dir: 'asc', limit: 1000, offset: 0 }, {}).map((m) => m.id)
      )
    const withIndex = run()
    const counts = terms.map((search) => countEffectiveMedia({ search }, {}))
    getDb().exec('DROP INDEX idx_playlist_items_media_playlist')
    const withoutIndex = run()
    getDb().exec('CREATE INDEX idx_playlist_items_media_playlist ON playlist_items(media_id, playlist_id)')
    expect(withIndex).toEqual(withoutIndex)
    expect(withIndex[0].sort()).toEqual(['m150', 'm7', 'm8'])
    expect(withIndex[1]).toEqual(['m5'])
    expect(counts).toEqual(withIndex.map((ids) => ids.length))
  })
})

describe('F05 — tags are loaded only for the requested media', () => {
  it('the tag query seeks media_tags by id; it never scans the tag table', () => {
    freshDb('tagplan')
    const steps = plan(TAGS_BY_IDS_SQL, ['["a","b"]'])
    expect(steps.some((s) => /SEARCH mt USING COVERING INDEX sqlite_autoindex_media_tags_1 \(media_id=\?\)/.test(s))).toBe(true)
    expect(steps.some((s) => /SCAN (mt|media_tags)\b/.test(s))).toBe(false)
  })

  it('pages get exactly their own tags, alphabetically, without duplicates — any page size', () => {
    freshDb('tags')
    for (let i = 0; i < 1200; i++) insertMedia(i, { filedate: `2020-01-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(4, '0')}Z` })
    for (let i = 0; i < 1200; i++) if (i % 3 === 0) updateMedia(`m${i}`, { title: `Clip ${i}`, category: 'k', tags: [`z${i}`, `a${i}`, 'gemeinsam'] })
    const tagsById = (items: { id: string; tags: string[] }[]): Map<string, string[]> => new Map(items.map((m) => [m.id, m.tags]))
    for (const limit of [1, 37, 200, 201, 500, 1200]) {
      const page = listEffectiveMedia({ limit, offset: 0 }, {})
      expect(page).toHaveLength(limit)
      for (const [id, tags] of tagsById(page)) {
        const i = Number(id.slice(1))
        expect(tags).toEqual(i % 3 === 0 ? [`a${i}`, 'gemeinsam', `z${i}`] : [])
      }
    }
    expect(listEffectiveMedia({ search: 'nichts-passt', limit: 500, offset: 0 }, {})).toEqual([]) // empty page
    expect(getMedia('m3')?.tags).toEqual(['a3', 'gemeinsam', 'z3'])
    // Duplicate ids (e.g. a history list) are mapped once each, order kept.
    expect(listMediaByIds(['m3', 'm4', 'm3']).map((m) => [m.id, m.tags.length])).toEqual([['m3', 3], ['m4', 0], ['m3', 3]])
  })

  it('a playlist/history id list beyond SQLite’s 32766-variable limit still loads', () => {
    freshDb('big')
    getDb().transaction(() => {
      for (let i = 0; i < 40000; i++) insertMedia(i)
    })()
    const ids = Array.from({ length: 40000 }, (_, i) => `m${39999 - i}`)
    const items = listMediaByIds(ids)
    expect(items).toHaveLength(40000)
    expect(items[0].id).toBe('m39999') // caller's order preserved
  })
})
