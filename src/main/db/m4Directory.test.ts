import { expect, it } from 'vitest'
import { buildEffectiveListQuery, buildEffectiveCountQuery } from './queries'
it('uses a boundary-safe escaped physical subtree independently of category', () => {
 const filter = { folder: 'G:\\Media', directory: 'G:\\Media\\A_%', category: 'Renamed', limit: 500 }
 const list = buildEffectiveListQuery(filter, {}), count = buildEffectiveCountQuery(filter, {})
 expect(list.sql).toContain("path LIKE ? ESCAPE '\\'")
 expect(list.params).toContain('G:\\\\Media\\\\A\\_\\%\\\\%')
 expect(count.params).toEqual(list.params.slice(0,-2))
})

it('intersects a validated media type set with the optional singular type in shared queries', () => {
 const filter = { type: 'video' as const, types: ['video','image',"sound') OR 1=1 --",'video'] as import('../../shared/types').MediaType[], limit: 500 }
 const list = buildEffectiveListQuery(filter, {}), count = buildEffectiveCountQuery(filter, {})
 expect(list.sql).toContain('type = ?')
 expect(list.sql).toContain('type IN (?,?)')
 expect(list.params.slice(0,3)).toEqual(['video','video','image'])
 expect(count.params).toEqual(list.params.slice(0,-2))
 expect(buildEffectiveListQuery({types:[]},{}).sql).toContain('WHERE 0')
})
