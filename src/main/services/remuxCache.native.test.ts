import { afterEach,expect,it,vi } from 'vitest'
import { promises as fs,writeFileSync,readFileSync,renameSync,unlinkSync,statSync,utimesSync } from 'fs'
import { join } from 'path'
import { setupProfiles,makeTree,ipc,gate,until } from '../test/fixtures'
import { getDb,switchProfileDb } from '../db/connection'
import { registerMediaIpc } from '../ipc/media'
import { setActiveProfileId } from './config'
import { switchProfile,isSwitching } from './profileSession'
import { createLocalResourceHandlers } from './localResources'
import { mediaResourceUrl } from '../../shared/mediaUrl'
const fixture=vi.hoisted(()=>({calls:0,cleanup:0,hold:null as null|Promise<void>,owned:new Map<string,{path:string;ino:bigint;dev:bigint}>()}))
vi.mock('./ffmpeg',async original=>({...await original<typeof import('./ffmpeg')>(),
 remuxToMp4:async(_input:string,out:string)=>{fixture.calls++;await fixture.hold;await fs.writeFile(out,'OWNED REMUX '+fixture.calls);const st=await fs.stat(out,{bigint:true});fixture.owned.set(out,{path:out,ino:st.ino,dev:st.dev});return true},
 mediaOutputIdentity:(file:string)=>fixture.owned.get(file),
 cleanupMediaOutput:async(file:string)=>{fixture.cleanup++;const id=fixture.owned.get(file);return id?(await import('./fileTransferIo')).removeOwnedFile(id).then(s=>s==='removed'):false}
}))
afterEach(()=>{fixture.hold=null;vi.restoreAllMocks()})
function setup(){const profiles=setupProfiles(['A','B']),root=makeTree({'clip.mp4':'SOURCE'}),input=join(root,'clip.mp4');getDb().prepare("INSERT INTO media(id,path,type,title,added,filedate) VALUES('clip',?,'video','source','2026','2026')").run(input);registerMediaIpc(()=>null);return{...profiles,input}}
const remux=(input:string,profile='A')=>ipc<string|null>('media:remux',input,{__profile:profile})
it.each(['deleted','replaced','modified','metadata-restored'])('regenerates a %s cache entry without deleting an unrelated file',async state=>{
 const {input}=setup(),first=(await remux(input))!,before=fixture.calls,cleanups=fixture.cleanup
 expect(await remux(input)).toBe(first);expect(fixture.calls).toBe(before)
 if(state==='deleted')unlinkSync(first)
 if(state==='replaced'){renameSync(first,first+'.kept');writeFileSync(first,'FOREIGN')}
 if(state==='modified')writeFileSync(first,'MODIFIED IN PLACE')
 const changed='X'.repeat(state==='metadata-restored'?readFileSync(first).length:0)
 if(state==='metadata-restored'){const stat=statSync(first);writeFileSync(first,changed);utimesSync(first,stat.atime,stat.mtime)}
 const second=await remux(input);expect(second).not.toBe(first);expect(fixture.calls).toBe(before+1);expect(fixture.cleanup).toBe(cleanups)
 if(state!=='deleted')expect(readFileSync(first,'utf8')).toBe(state==='replaced'?'FOREIGN':state==='modified'?'MODIFIED IN PLACE':changed)
})
it('shares one regenerated output across concurrent same-profile callers',async()=>{
 const {input}=setup(),hold=gate(),before=fixture.calls;fixture.hold=hold.promise
 const a=remux(input),b=remux(input);await until(()=>fixture.calls>before);hold.open()
 expect(await a).toBe(await b);expect(fixture.calls).toBe(before+1)
 const warm=await Promise.all(Array.from({length:5},()=>remux(input)));expect(new Set(warm).size).toBe(1);expect(fixture.calls).toBe(before+1)
})
it('never shares identical media paths across profiles',async()=>{
 const {input,dbPath}=setup(),a=await remux(input)
 switchProfileDb(dbPath('B'));setActiveProfileId('B');getDb().prepare("INSERT INTO media(id,path,type,title,added,filedate) VALUES('clip',?,'video','source','2026','2026')").run(input)
 const b=await remux(input,'B');expect(b).not.toBe(a)
})
it('rejects a reuse paused across profile quiescing',async()=>{
 const {input,dbPath}=setup(),first=await remux(input),hold=gate(),opened=gate(),open=fs.open.bind(fs)
 vi.spyOn(fs,'open').mockImplementation((async(...args:Parameters<typeof fs.open>)=>{if(args[0]===first){opened.open();await hold.promise}return open(...args)}) as typeof fs.open)
 const reuse=remux(input);await opened.promise
 const switching=switchProfile('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}})
 await until(isSwitching);hold.open();expect(await reuse).toBeNull();expect((await switching).ok).toBe(true)
})
it('revalidates the opened object at protocol use after a cache result was handed off',async()=>{
 const {input}=setup(),first=(await remux(input))!,handlers=createLocalResourceHandlers(makeTree({}),'glatt-app://bundle')
 renameSync(first,first+'.kept');writeFileSync(first,'FOREIGN AFTER IPC')
 const request=Object.assign(new Request(mediaResourceUrl(first)),{initiatorOrigin:'glatt-app://bundle'})
 expect((await handlers.media(request)).status).toBe(404);expect(readFileSync(first,'utf8')).toBe('FOREIGN AFTER IPC')
})
it('rejects replacement during descriptor validation without deleting the new name',async()=>{
 const {input}=setup(),first=(await remux(input))!,open=fs.open.bind(fs);let replaced=false
 vi.spyOn(fs,'open').mockImplementation((async(...args:Parameters<typeof fs.open>)=>{const handle=await open(...args);if(args[0]===first&&!replaced){replaced=true;renameSync(first,first+'.kept');writeFileSync(first,'FOREIGN DURING CHECK')}return handle}) as typeof fs.open)
 expect(await remux(input)).not.toBe(first);expect(readFileSync(first,'utf8')).toBe('FOREIGN DURING CHECK')
})
it('does not reserve cache-like filenames in an ordinary media folder',async()=>{
 const root=makeTree({'glatttube-remux-deadbeef.mp4':'ordinary local media'}),handlers=createLocalResourceHandlers(makeTree({}),'glatt-app://bundle')
 const response=await handlers.media(Object.assign(new Request(mediaResourceUrl(join(root,'glatttube-remux-deadbeef.mp4'))),{initiatorOrigin:'glatt-app://bundle'}))
 expect(response.status).toBe(200);expect(await response.text()).toBe('ordinary local media')
})
it('honors cancellation while a warm reuse is validating its descriptor',async()=>{
 const {input}=setup(),first=await remux(input),hold=gate(),opened=gate(),open=fs.open.bind(fs)
 vi.spyOn(fs,'open').mockImplementation((async(...args:Parameters<typeof fs.open>)=>{if(args[0]===first){opened.open();await hold.promise}return open(...args)}) as typeof fs.open)
 const reuse=remux(input);await opened.promise;await ipc('media:cancel',{__profile:'A'});hold.open();expect(await reuse).toBeNull()
})
