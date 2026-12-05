import { expect, it } from 'vitest'
import { setupProfiles } from '../test/fixtures'
import { upsertMedia, listEffectiveMedia, countEffectiveMedia } from './queries'
import { createPlaylist, addToPlaylist, renamePlaylist, listPlaylists, getPlaylistItems, getPlaylistView } from './playlists'
import { ipc } from '../test/fixtures'
it('physical nested browsing does not depend on merged categories or sibling prefixes', () => {
 setupProfiles(['A'])
 for (const [id,path] of [['1','G:\\Media\\A_%\\Sub\\one.mp4'],['2','G:\\Media\\A_xyz\\two.mp4'],['3','G:\\Media\\A_%Other\\three.mp4']]) upsertMedia({id,path,root:'G:\\Media',title:id,category:'Merged',sourceCategory:'Source',type:'video',added:'2026',filedate:'2026',size:1})
 const filter = { folder:'G:\\Media', directory:'G:\\Media\\A_%', category:'Merged', limit:500 }
 expect(listEffectiveMedia(filter,{}).map(i=>i.id)).toEqual(['1'])
 expect(countEffectiveMedia(filter,{})).toBe(1)
 const p=createPlaylist('Before'); addToPlaylist(p.id,'1'); addToPlaylist(p.id,'2')
 renamePlaylist(p.id,' After ')
 expect(listPlaylists()[0].name).toBe('After')
 expect(getPlaylistItems(p.id).map(i=>i.id)).toEqual(['1','2'])
 expect(()=>renamePlaylist(p.id,'  ')).toThrow()
})

it('bounds playlist views, filters all matching rows and never changes stored order', () => {
 setupProfiles(['A'])
 const p=createPlaylist('Large')
 for(let n=0;n<510;n++) { const id=String(n);upsertMedia({id,path:`G:/Media/${n}.mp4`,root:'G:/Media',title:n===509?'Äpfel special':`Clip ${n}`,category:'C',sourceCategory:'C',type:n===509?'sound':'video',added:'2026',filedate:'2026',size:n});addToPlaylist(p.id,id) }
 const first=getPlaylistView(p.id,{limit:100000})
 expect(first.items).toHaveLength(500);expect(first.totalCount).toBe(510)
 expect(getPlaylistView(p.id,{offset:500}).items.map(i=>i.id)).toEqual(Array.from({length:10},(_,n)=>String(500+n)))
 expect(getPlaylistView(p.id,{search:'äPFEL',types:['sound']}).items.map(i=>i.id)).toEqual(['509'])
 expect(getPlaylistView(p.id,{types:['image']}).totalCount).toBe(0)
 expect(getPlaylistView(p.id,{anchorId:'509'}).offset).toBe(500)
 expect(getPlaylistView(p.id,{sort:'name'}).items.length).toBe(500)
 expect(getPlaylistItems(p.id).slice(0,2).map(i=>i.id)).toEqual(['0','1'])
})

it('preserves the original Unicode title-search semantics through bound production IPC', async () => {
 const {dbPath}=setupProfiles(['A'])
 const p=createPlaylist('Unicode')
 const titles=['Été','GROẞE','İstanbul','ΑΘΉΝΑ','Äpfel']
 for(const [n,title] of titles.entries()) { const id=`unicode-${n}`;upsertMedia({id,path:dbPath('A')+`.${n}.mp4`,root:dbPath('A'),title,category:'Unicode',sourceCategory:'Unicode',type:'video',added:'2026',filedate:'2026',size:1});addToPlaylist(p.id,id) }
 ;(await import('../ipc/content')).registerContentIpc()
 for(const search of ['été','große','i\u0307stan','αθήνα','äpfel']) {
  const expected=titles.flatMap((title,n)=>title.toLowerCase().includes(search.toLowerCase())?[`unicode-${n}`]:[])
  const result=await ipc<import('../../shared/types').PlaylistView>('playlist:view',p.id,{search},{__profile:'A'})
  expect(result.items.map(item=>item.id),search).toEqual(expected)
  expect(result.totalCount).toBe(expected.length)
 }
 expect(getPlaylistItems(p.id).map(item=>item.title)).toEqual(titles)
 const {closeDb,switchProfileDb}=await import('./connection')
 closeDb();switchProfileDb(dbPath('A'))
 expect((await ipc<import('../../shared/types').PlaylistView>('playlist:view',p.id,{search:'été'},{__profile:'A'})).items.map(item=>item.id)).toEqual(['unicode-0'])
})
