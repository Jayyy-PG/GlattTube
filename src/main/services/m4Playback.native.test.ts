import { expect, it } from 'vitest'
import { setupProfiles } from '../test/fixtures'
import { setActiveProfileId } from './config'
import { performSwitch } from './profileSession'
import { randomEffectiveMediaId } from '../db/queries'
import { getDb, switchProfileDb } from '../db/connection'
import { searchPlaybackView, searchView } from './searchRead'
it('anchors sound-only playback beyond row500 without superseding the library view', async () => {
 setupProfiles(['A'])
 const db=getDb(), add=db.prepare("INSERT INTO media(id,path,type,title,root,category,added,filedate) VALUES(?,?,?,?,?,'Merged','2026','2026')")
 db.transaction(()=>{for(let n=0;n<510;n++)add.run(String(n),`G:/Media/Sub/${n}.mp3`,'sound',`Track ${String(n).padStart(4,'0')}`,'G:/Media');add.run('video','G:/Media/Sub/movie.mp4','video','Track movie','G:/Media')})()
 const filter={type:'sound' as const,search:'Track',folder:'G:/Media',directory:'G:/Media/Sub',category:'Merged',sort:'title' as const,dir:'asc' as const,limit:500}
 const library=searchView({...filter,type:undefined},{},'test-library')
 const result=await searchPlaybackView(filter,{},'505')
 expect((await library).totalCount).toBe(511)
 expect(result.offset).toBe(500);expect(result.totalCount).toBe(510)
 expect(result.items).toHaveLength(10);expect(result.items[5].id).toBe('505')
 expect((await searchPlaybackView({...filter,offset:0},{},undefined)).items).toHaveLength(500)
 expect((await searchPlaybackView({...filter,search:'nothing'},{},'505')).items).toEqual([])
})

it('pages a sparse visual source without materialising sounds or cancelling UI search', async () => {
 setupProfiles(['A'])
 const db=getDb(), add=db.prepare("INSERT INTO media(id,path,type,title,root,category,added,filedate) VALUES(?,?,?,?,?,'Merged','2026','2026')")
 db.transaction(()=>{
  for(let n=0;n<510;n++)add.run(`s${n}`,`G:/Media/Sub/${n}.mp3`,'sound',`Visual ${String(n).padStart(4,'0')}`,'G:/Media')
  for(let n=0;n<503;n++)add.run(`v${n}`,`G:/Media/Sub/${n}.mp4`,n===0?'video':'image',`Visual ${String(n).padStart(4,'0')}`,'G:/Media')
 })()
 const filter={types:['video','image'] as import('../../shared/types').MediaType[],search:'Visual',folder:'G:/Media',directory:'G:/Media/Sub',category:'Merged',sort:'title' as const,dir:'asc' as const,limit:100000}
 const library=searchView({...filter,types:undefined,limit:500},{},'visual-test-library')
 const first=await searchPlaybackView(filter,{},'v0')
 expect((await library).totalCount).toBe(1013)
 expect(first.items).toHaveLength(500);expect(first.totalCount).toBe(503);expect(first.items.every(item=>item.type!=='sound')).toBe(true)
 const last=await searchPlaybackView(filter,{},'v502')
 expect(last.offset).toBe(500);expect(last.items.map(item=>item.id)).toEqual(['v500','v501','v502'])
 expect((await searchPlaybackView({...filter,type:'video'},{})).totalCount).toBe(1)
 expect((await searchPlaybackView({...filter,type:'sound'},{})).totalCount).toBe(0)
 const sparse=await searchPlaybackView({...filter,type:'video'},{},'v0')
 expect(sparse.items.map(item=>item.id)).toEqual(['v0']);expect(sparse.totalCount).toBe(1)
 expect((await searchPlaybackView({...filter,type:'video',offset:500},{})).items).toEqual([])
 expect(randomEffectiveMediaId({...filter,type:'video'},{},[])).toBe('v0')
 expect(randomEffectiveMediaId({...filter,type:'sound'},{},[])).toBeNull()
})

it('discards a visual source response belonging to the previous profile', async () => {
 const {dbPath}=setupProfiles(['A','B'])
 getDb().exec("INSERT INTO media(id,path,type,title,added,filedate) VALUES('A-video','A.mp4','video','Profile A','2026','2026')")
 const filter={types:['video','image'] as import('../../shared/types').MediaType[],limit:500}
 const pending=searchPlaybackView(filter,{},'A-video')
 await performSwitch('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}})
 expect((await pending).items).toEqual([])
 getDb().exec("INSERT INTO media(id,path,type,title,added,filedate) VALUES('B-image','B.png','image','Profile B','2026','2026')")
 expect((await searchPlaybackView(filter,{},'B-image')).items.map(item=>item.id)).toEqual(['B-image'])
})
