import { expect, it } from 'vitest'
import { getDb, switchProfileDb } from './connection'
import { buildEffectiveListQuery, buildEffectiveCountQuery } from './queries'
import { setupProfiles } from '../test/fixtures'

it.each(['filedate', 'title', 'added'] as const)('orders a deep %s page directly from an index including its stable ID tiebreaker', sort => {
  setupProfiles(['M3'])
  const query = buildEffectiveListQuery({ sort, limit: 500, offset: 50000 }, {})
  const plan = getDb().prepare('EXPLAIN QUERY PLAN ' + query.sql).all(...query.params) as { detail: string }[]
  expect(plan.some(row => row.detail.includes('TEMP B-TREE'))).toBe(false)
})

it('matches accepted correlated SQL for wildcard/date/case, visibility, sorting and independent profiles', () => {
  const { dbPath } = setupProfiles(['A', 'B'])
  for (const profile of ['A', 'B']) {
    switchProfileDb(dbPath(profile))
    const db = getDb()
    db.transaction(() => {
      const insert = db.prepare(`INSERT INTO media(id,path,type,title,category,source_category,root,added,filedate,size,liked) VALUES(?,?,'video',?,'Folder','Folder','root','2024','2024-06-30',?,?)`)
      const tag = db.prepare('INSERT INTO media_tags VALUES(?,?)')
      db.prepare("INSERT INTO playlists VALUES('p','Urlaub','2024')").run()
      for (let n = 0; n < 800; n++) {
        insert.run(`m${n}`, `${profile}/${n}`, `${profile} Clip ${n}`, n, n % 2)
        tag.run(`m${n}`, n % 2 ? 'Zürich' : 'Sommer')
        if (n % 3 === 0) db.prepare("INSERT INTO playlist_items VALUES('p',?,?)").run(`m${n}`, n)
      }
    })()
    for (const search of ['Urlaub', 'sommer', 'Zürich', 'zürich', 'Clip 2', '30.06.2024', '2024', '%', '_', 'none']) {
      for (const sort of ['filedate', 'title', 'added', 'size'] as const) {
        for (const dir of ['asc', 'desc'] as const) {
          const filter = { search, sort, dir, limit: 37, offset: 19 }
          for (const query of [buildEffectiveListQuery(filter, { hiddenPaths: [`${profile}/20`] }), buildEffectiveCountQuery(filter, {})]) {
            const baseline = query.sql.replace('id IN (SELECT mt.media_id FROM media_tags mt WHERE mt.tag LIKE ?)',
              'EXISTS (SELECT 1 FROM media_tags mt WHERE mt.media_id = media.id AND mt.tag LIKE ?)')
              .replace('id IN (SELECT pi.media_id FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id WHERE p.name LIKE ?)',
                'EXISTS (SELECT 1 FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id WHERE pi.media_id = media.id AND p.name LIKE ?)')
            expect(db.prepare(query.sql).all(...query.params)).toEqual(db.prepare(baseline).all(...query.params))
          }
        }
      }
    }
  }
})

it('does not repeat playlist and tag search joins for every media row', () => {
  setupProfiles(['M3'])
  const query = buildEffectiveCountQuery({ search: 'no-match' }, {})
  const plan = getDb().prepare('EXPLAIN QUERY PLAN ' + query.sql).all(...query.params) as { detail: string }[]
  expect(plan.filter(row => row.detail.includes('CORRELATED'))).toEqual([])
})
