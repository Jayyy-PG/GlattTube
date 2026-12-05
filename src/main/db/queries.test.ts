import { describe, it, expect } from 'vitest'
import {
  buildListQuery,
  buildEffectiveListQuery,
  buildEffectiveCountQuery,
  dateSearchFragment,
  type EffectiveVisibility
} from './queries'

describe('buildListQuery', () => {
  it('selects all with default newest-first ordering', () => {
    const { sql, params } = buildListQuery({})
    expect(sql).toContain('FROM media')
    expect(sql).toContain('ORDER BY filedate DESC')
    expect(params).toEqual([])
  })

  it('filters by type, category and folder root', () => {
    const { sql, params } = buildListQuery({ type: 'video', category: 'Urlaub', folder: 'C:/m' })
    expect(sql).toContain('type = ?')
    expect(sql).toContain('category = ?')
    expect(sql).toContain('root = ?')
    expect(params).toEqual(['video', 'Urlaub', 'C:/m', 'C:/m/%'])
  })

  it('smart-searches title, description, category, folder, date, tags and playlists', () => {
    const { sql, params } = buildListQuery({ search: 'beach' })
    expect(sql).toContain('title LIKE ?')
    expect(sql).toContain('category LIKE ?')
    expect(sql).toContain('root LIKE ?')
    expect(sql).toContain('filedate LIKE ?')
    expect(sql).toContain('media_tags')
    expect(sql).toContain('playlists')
    expect(params).toEqual(['%beach%', '%beach%', '%beach%', '%beach%', '%beach%', '%beach%', '%beach%'])
  })

  it('matches a German date query against the ISO filedate', () => {
    const { params } = buildListQuery({ search: '30.06.2026' })
    // 5th param is the filedate LIKE — converted to the ISO fragment.
    expect(params[4]).toBe('%2026-06-30%')
    const { params: p2 } = buildListQuery({ search: '30.06' })
    expect(p2[4]).toBe('%-06-30%')
  })

  it('whitelists sort columns and direction (no injection)', () => {
    const { sql } = buildListQuery({ sort: 'size', dir: 'asc' })
    expect(sql).toContain('ORDER BY size ASC')
    // unknown sort falls back to filedate
    const { sql: sql2 } = buildListQuery({ sort: 'bogus' as never, dir: 'sideways' as never })
    expect(sql2).toContain('ORDER BY filedate DESC')
  })

  it('dateSearchFragment parses German dates', () => {
    expect(dateSearchFragment('30.06.2026')).toBe('2026-06-30')
    expect(dateSearchFragment('9.6')).toBe('-06-09')
    expect(dateSearchFragment('2026')).toBe('2026-')
    expect(dateSearchFragment('beach')).toBeNull()
  })

  it('restricts to liked when likedOnly is set', () => {
    const { sql } = buildListQuery({ likedOnly: true })
    expect(sql).toContain('liked = 1')
  })

  it('applies limit and offset when provided', () => {
    const { sql, params } = buildListQuery({ limit: 48, offset: 96 })
    expect(sql).toContain('LIMIT ?')
    expect(sql).toContain('OFFSET ?')
    expect(params).toEqual([48, 96])
  })

  it('filters by the persisted source_category column (pagination-safe, not derived in JS)', () => {
    const { sql, params } = buildListQuery({ srcCategory: 'gta 5' })
    expect(sql).toContain('source_category = ?')
    expect(params).toEqual(['gta 5'])
  })

  it('breaks ties on id so paginated pages never overlap or gap on equal sort values', () => {
    const { sql } = buildListQuery({ sort: 'filedate', dir: 'desc' })
    expect(sql).toMatch(/ORDER BY filedate DESC, id DESC/)
  })
})

describe('buildEffectiveListQuery / buildEffectiveCountQuery (canonical visible-query pair)', () => {
  const noVisibility: EffectiveVisibility = {}

  it('with no visibility restrictions, list and count share identical WHERE predicates', () => {
    const filter = { type: 'video' as const, category: 'Urlaub' }
    const list = buildEffectiveListQuery(filter, noVisibility)
    const count = buildEffectiveCountQuery(filter, noVisibility)
    const listWhere = list.sql.match(/WHERE (.*?) ORDER BY/)?.[1]
    const countWhere = count.sql.match(/WHERE (.*)/)?.[1]
    expect(listWhere).toBe(countWhere)
    // list params = where params + limit/offset; count params = where params only.
    expect(list.params.slice(0, -2)).toEqual(count.params)
  })

  it('excludes an entire hidden root', () => {
    const visibility: EffectiveVisibility = { hidden: [{ root: 'C:/Old', category: '' }] }
    const { sql, params } = buildEffectiveListQuery({}, visibility)
    expect(sql).toContain('NOT (root = ?)')
    expect(params).toContain('C:/Old')
  })

  it('excludes one hidden subfolder within a root, leaving the rest of that root visible', () => {
    const visibility: EffectiveVisibility = { hidden: [{ root: 'C:/Clips', category: 'OBS' }] }
    const { sql, params } = buildEffectiveListQuery({}, visibility)
    expect(sql).toContain('NOT ((root = ? AND category = ?))')
    expect(params).toEqual(expect.arrayContaining(['C:/Clips', 'OBS']))
  })

  it('excludes hidden categories from the general grid, but not when that category is explicitly opened', () => {
    const visibility: EffectiveVisibility = { hiddenCategories: ['Archiv'] }
    const general = buildEffectiveListQuery({}, visibility)
    expect(general.sql).toContain('category NOT IN')
    const opened = buildEffectiveListQuery({ category: 'Archiv' }, visibility)
    expect(opened.sql).not.toContain('category NOT IN')
  })

  it('excludes hidden individual media paths', () => {
    const visibility: EffectiveVisibility = { hiddenPaths: ['C:/Clips/hidden.mp4'] }
    const { sql, params } = buildEffectiveListQuery({}, visibility)
    expect(sql).toContain('path NOT IN')
    expect(params).toContain('C:/Clips/hidden.mp4')
  })

  it('combines every visibility rule at once without dropping any predicate', () => {
    const visibility: EffectiveVisibility = {
      hidden: [{ root: 'D:/Old', category: '' }],
      hiddenCategories: ['Archiv'],
      hiddenPaths: ['C:/x.mp4']
    }
    const { sql } = buildEffectiveListQuery({ type: 'video' }, visibility)
    expect(sql).toContain('type = ?')
    expect(sql).toContain('NOT (root = ?)')
    expect(sql).toContain('category NOT IN')
    expect(sql).toContain('path NOT IN')
  })

  it('count query has no ORDER BY / LIMIT / OFFSET at all', () => {
    const { sql } = buildEffectiveCountQuery({ type: 'video' }, noVisibility)
    expect(sql).not.toContain('ORDER BY')
    expect(sql).not.toContain('LIMIT')
    expect(sql.trim().startsWith('SELECT COUNT(*) AS n FROM media')).toBe(true)
  })

  it('list query always has a numeric LIMIT/OFFSET, defaulting to -1/0 (SQLite "no limit")', () => {
    const { sql, params } = buildEffectiveListQuery({}, noVisibility)
    expect(sql).toContain('LIMIT ? OFFSET ?')
    expect(params.slice(-2)).toEqual([-1, 0])
  })
})
