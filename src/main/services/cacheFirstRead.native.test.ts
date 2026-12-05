import { afterEach,expect,it,vi } from 'vitest'
import { promises as fs,readFileSync,writeFileSync,renameSync,unlinkSync } from 'fs'
import type { FileHandle } from 'fs/promises'
import { spawnSync } from 'child_process'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { join } from 'path'
import { setupProfiles,makeTree,gate,until } from '../test/fixtures'
import { rememberMediaCache } from './mediaCache'
import { createLocalResourceHandlers,MEDIA_READ_BLOCK_BYTES } from './localResources'
import { mediaResourceUrl } from '../../shared/mediaUrl'
import { switchProfile,isSwitching,runProfileOperation } from './profileSession'
import { switchProfileDb } from '../db/connection'
import { setActiveProfileId } from './config'

afterEach(()=>vi.restoreAllMocks())
const original=Buffer.alloc(11569,65),changed=Buffer.alloc(11569,90)
async function fixture(bytes:Buffer=original){
 const profiles=setupProfiles(['A','B']);const root=makeTree({}),file=join(app.getPath('temp'),'glatttube-remux-'+randomUUID()+'.mp4');writeFileSync(file,bytes)
 const stat=await fs.stat(file,{bigint:true});rememberMediaCache({path:file,ino:stat.ino,dev:stat.dev,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs})
 return{...profiles,root,file,stat,handlers:createLocalResourceHandlers(root,'glatt-app://bundle')}
}
function hiddenWrite(file:string){const result=spawnSync(process.execPath,['-e',"require('fs').writeFileSync(process.argv[1],Buffer.alloc(11569,90),{flag:'r+'})",file],{windowsHide:true,encoding:'utf8',timeout:10000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});expect(result.status,result.stderr).toBe(0)}
const request=(file:string,signal?:AbortSignal,headers:Record<string,string>={},method='GET')=>Object.assign(new Request(mediaResourceUrl(file),{signal,headers,method}),{initiatorOrigin:'glatt-app://bundle'})
it('rejects the original11569 changed bytes written after final descriptor validation before the first read',async()=>{
 const {file,root,stat,handlers}=await fixture(),open=fs.open.bind(fs);let mutated=false
 vi.spyOn(fs,'open').mockImplementation((async(...args:Parameters<typeof fs.open>)=>{const handle=await open(...args);if(args[0]===file){const readStat=handle.stat.bind(handle);vi.spyOn(handle,'stat').mockImplementation((async(options?:{bigint?:boolean})=>{const value=await readStat(options as never);if(options?.bigint&&!mutated){mutated=true;hiddenWrite(file)}return value}) as typeof handle.stat)}return handle}) as typeof fs.open)
 const response=await handlers.media(request(file)),body=Buffer.from(await response.arrayBuffer()),after=await fs.stat(file,{bigint:true})
 const evidence={status:response.status,bytes:body.length,allChanged:body.equals(changed),sameIdentity:stat.ino===after.ino&&stat.dev===after.dev,metadataChanged:stat.mtimeNs!==after.mtimeNs||stat.ctimeNs!==after.ctimeNs}
 writeFileSync(join(root,'original-reproduction.json'),JSON.stringify(evidence,null,2));expect(mutated).toBe(true);expect(evidence.sameIdentity).toBe(true);expect(evidence.metadataChanged).toBe(true)
 expect(response.status).toBe(404);expect(body.equals(changed)).toBe(false);expect(readFileSync(file)).toEqual(changed)
})

function watch(file:string,configure?:(handle:FileHandle,read:FileHandle['read'])=>void){
 const open=fs.open.bind(fs),state={opens:0,closes:0,handles:[] as FileHandle[],reads:[] as {position:number;length:number}[]}
 vi.spyOn(fs,'open').mockImplementation((async(...args:Parameters<typeof fs.open>)=>{
  const handle=await open(...args);if(args[0]===file){state.opens++;state.handles.push(handle)
   const close=handle.close.bind(handle),read=handle.read.bind(handle)
   vi.spyOn(handle,'close').mockImplementation(async()=>{state.closes++;return close()})
   const recordedRead=(async(buffer:Buffer,offset:number,length:number,position:number)=>{state.reads.push({position,length});if(state.reads.length>64)throw Error('Fixture read guard');return read(buffer,offset,length,position)}) as typeof handle.read
   vi.spyOn(handle,'read').mockImplementation(recordedRead)
   configure?.(handle,recordedRead)
  }return handle
 }) as typeof fs.open)
 return state
}
async function closed(state:ReturnType<typeof watch>){await until(()=>state.closes===state.opens);expect(state.handles.every(handle=>handle.fd===-1)).toBe(true)}
const pattern=(size:number)=>Buffer.from(Array.from({length:size},(_,i)=>i%251))
it.each(['before-read','after-read'])('rejects mutation %s while the first read is pending',async phase=>{
 const {file,handlers}=await fixture(),hold=gate(),entered=gate()
 const state=watch(file,(handle,read)=>{vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{
  if(phase==='before-read'){entered.open();await hold.promise;return read(buffer,offset,length,position)}
  const result=await read(buffer,offset,length,position);entered.open();await hold.promise;return result
 }) as typeof handle.read)})
 const pending=handlers.media(request(file));await entered.promise
 try{hiddenWrite(file)}finally{hold.open()}
 const response=await pending;expect(response.status).toBe(404);expect((await response.arrayBuffer()).byteLength).toBe(0);expect(state.opens).toBe(1);await closed(state)
})
it('delivers the verified prefix exactly once even if the file changes after the post-read stat',async()=>{
 const {file,handlers}=await fixture();let stats=0
 const state=watch(file,handle=>{const stat=handle.stat.bind(handle);vi.spyOn(handle,'stat').mockImplementation((async(options?:{bigint?:boolean})=>{const value=await stat(options as never);if(options?.bigint&&++stats===2)hiddenWrite(file);return value}) as typeof handle.stat)})
 const response=await handlers.media(request(file));expect(response.status).toBe(200);expect(Buffer.from(await response.arrayBuffer())).toEqual(original)
 expect(readFileSync(file)).toEqual(changed);expect(state.reads).toEqual([{position:0,length:original.length}]);await closed(state)
})
it.each(['deleted','replaced'])('never reopens a %s pathname after descriptor validation',async action=>{
 const {file,handlers}=await fixture();let done=false
 const state=watch(file,handle=>{const stat=handle.stat.bind(handle);vi.spyOn(handle,'stat').mockImplementation((async(options?:{bigint?:boolean})=>{const value=await stat(options as never);if(options?.bigint&&!done){done=true;if(action==='deleted')unlinkSync(file);else{renameSync(file,file+'.owned');writeFileSync(file,changed)}}return value}) as typeof handle.stat)})
 const response=await handlers.media(request(file)),body=Buffer.from(await response.arrayBuffer())
 if(response.status===200)expect(body).toEqual(original);else expect(response.status).toBe(404)
 expect(body.equals(changed)).toBe(false);expect(state.opens).toBe(1);if(action==='replaced')expect(readFileSync(file)).toEqual(changed);await closed(state)
})
it.each([7,11569,MEDIA_READ_BLOCK_BYTES*2+123])('returns an unchanged full file of %i bytes with exact bounded reads',async size=>{
 const bytes=pattern(size),{file,handlers}=await fixture(bytes),state=watch(file)
 const response=await handlers.media(request(file));expect(response.status).toBe(200);expect(response.headers.get('Content-Length')).toBe(String(size));expect(response.headers.get('Content-Range')).toBeNull()
 expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);expect(state.opens).toBe(1);expect(state.reads.every(read=>read.length<=MEDIA_READ_BLOCK_BYTES)).toBe(true)
 expect(state.reads.map(read=>read.position)).toEqual(Array.from({length:Math.ceil(size/MEDIA_READ_BLOCK_BYTES)},(_,i)=>i*MEDIA_READ_BLOCK_BYTES));await closed(state)
})
it.each([[8193,MEDIA_READ_BLOCK_BYTES+9000],[7,13]])('preserves nonzero Range %i-%i without skipped or duplicated bytes',async(start,end)=>{
 const bytes=pattern(MEDIA_READ_BLOCK_BYTES*3),{file,handlers}=await fixture(bytes),state=watch(file)
 const response=await handlers.media(request(file,undefined,{Range:`bytes=${start}-${end}`}));expect(response.status).toBe(206)
 expect(response.headers.get('Content-Length')).toBe(String(end-start+1));expect(response.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/${bytes.length}`)
 expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start,end+1));expect(state.reads[0]).toEqual({position:start,length:Math.min(MEDIA_READ_BLOCK_BYTES,end-start+1)})
 if(end-start+1>MEDIA_READ_BLOCK_BYTES)expect(state.reads[1].position).toBe(start+MEDIA_READ_BLOCK_BYTES);await closed(state)
})
it('preserves suffix ranges, repeated seeks and consecutive requests',async()=>{
 const bytes=pattern(MEDIA_READ_BLOCK_BYTES*2+33),{file,handlers}=await fixture(bytes),state=watch(file)
 for(const start of [0,MEDIA_READ_BLOCK_BYTES+7,100,bytes.length-17]){const response=await handlers.media(request(file,undefined,{Range:`bytes=${start}-`}));expect(response.status).toBe(206);expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start))}
 const suffix=await handlers.media(request(file,undefined,{Range:'bytes=-9'}));expect(suffix.status).toBe(206);expect(Buffer.from(await suffix.arrayBuffer())).toEqual(bytes.subarray(-9));expect(state.opens).toBe(5);await closed(state)
})
it.each(['bytes=999999-','bytes=8-3','bytes=','bytes=1-2,4-5','bytes=-0'])('rejects invalid/unsatisfiable Range %s without reading body bytes',async range=>{
 const {file,handlers}=await fixture(),state=watch(file),response=await handlers.media(request(file,undefined,{Range:range}))
 expect(response.status).toBe(416);expect(response.headers.get('Content-Range')).toBe('bytes */11569');expect(state.reads).toHaveLength(0);await closed(state)
})
it('preserves HEAD, HEAD Range and empty-file behavior without body reads',async()=>{
 const {file,handlers}=await fixture(),state=watch(file)
 for(const range of [undefined,'bytes=3-8']){const response=await handlers.media(request(file,undefined,range?{Range:range}:{},'HEAD'));expect(response.status).toBe(range?206:200);expect(response.headers.get('Content-Length')).toBe(range?'6':'11569');expect(response.headers.get('Content-Range')).toBe(range?'bytes 3-8/11569':null);expect((await response.arrayBuffer()).byteLength).toBe(0)}
 expect(state.reads).toHaveLength(0);await closed(state);vi.restoreAllMocks()
 const empty=await fixture(Buffer.alloc(0)),emptyState=watch(empty.file),response=await empty.handlers.media(request(empty.file))
 expect(response.status).toBe(200);expect(response.headers.get('Content-Length')).toBe('0');expect((await response.arrayBuffer()).byteLength).toBe(0);expect(emptyState.reads).toHaveLength(0);await closed(emptyState)
 const unsatisfiable=await empty.handlers.media(request(empty.file,undefined,{Range:'bytes=0-0'}));expect(unsatisfiable.status).toBe(416);expect(unsatisfiable.headers.get('Content-Range')).toBe('bytes */0');await closed(emptyState)
})
it('fills short initial reads on the same handle without rereading any byte',async()=>{
 const bytes=pattern(257),{file,handlers}=await fixture(bytes)
 const state=watch(file,(handle,read)=>{vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>read(buffer,offset,Math.min(length,31),position)) as typeof handle.read)})
 const response=await handlers.media(request(file));expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);expect(state.reads.map(read=>read.position)).toEqual([0,31,62,93,124,155,186,217,248]);await closed(state)
})
it.each(['error','eof'])('rejects initial read %s before successful headers and closes the handle',async mode=>{
 const {file,handlers}=await fixture(),state=watch(file,handle=>vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer)=>{if(mode==='error')throw Error('injected read error');return{bytesRead:0,buffer}}) as typeof handle.read))
 expect((await handlers.media(request(file))).status).toBe(404);await closed(state)
})
it('bounds prefetch and preserves consumer backpressure and connection cancellation',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*4)),state=watch(file),response=await handlers.media(request(file))
 expect(state.reads).toEqual([{position:0,length:MEDIA_READ_BLOCK_BYTES}]);await new Promise(r=>setTimeout(r,25));expect(state.reads).toHaveLength(1)
 const reader=response.body!.getReader(),first=await reader.read();expect(first.value!.length).toBe(MEDIA_READ_BLOCK_BYTES);expect(state.reads).toHaveLength(1)
 await reader.cancel();await closed(state);expect(state.closes).toBe(1)
})
it('closes an unconsumed response body on connection cancellation',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*2)),state=watch(file),response=await handlers.media(request(file))
 await response.body!.cancel();await closed(state);expect(state.closes).toBe(1)
})
it('aborts during pending first read before returning success',async()=>{
 const {file,handlers}=await fixture(),hold=gate(),entered=gate(),abort=new AbortController()
 const state=watch(file,(handle,read)=>{vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{const value=await read(buffer,offset,length,position);entered.open();await hold.promise;return value}) as typeof handle.read)})
 const pending=handlers.media(request(file,abort.signal));await entered.promise;abort.abort();hold.open();expect((await pending).status).toBe(404);await closed(state)
})
it('aborts a live body and closes its descriptor',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*3)),state=watch(file),abort=new AbortController(),response=await handlers.media(request(file,abort.signal)),reader=response.body!.getReader()
 await reader.read();abort.abort();await expect(reader.read()).rejects.toThrow();await closed(state);expect(state.closes).toBe(1)
})
it('closes the handle on a remainder read error after the checked prefix',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*2)),state=watch(file,(handle,read)=>{vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{if(position)throw Error('injected remainder error');return read(buffer,offset,length,position)}) as typeof handle.read)})
 const response=await handlers.media(request(file)),reader=response.body!.getReader();expect((await reader.read()).value!.length).toBe(MEDIA_READ_BLOCK_BYTES);await expect(reader.read()).rejects.toThrow();await closed(state)
})
it.each([false,true])('rejects profile-switch%s while the prefix read is pending, including stale cache URLs',async aba=>{
 const {file,handlers,dbPath}=await fixture(),hold=gate(),entered=gate(),state=watch(file,(handle,read)=>{vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{const value=await read(buffer,offset,length,position);entered.open();await hold.promise;return value}) as typeof handle.read)})
 const pending=handlers.media(request(file));await entered.promise
 const steps={stopWatcher:()=>{},openDb:(id:string)=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}}
 try{expect((await switchProfile('B',steps)).ok).toBe(true);if(aba)expect((await switchProfile('A',steps)).ok).toBe(true)}finally{hold.open()}
 expect((await pending).status).toBe(404);await closed(state)
 if(!aba){expect((await handlers.media(request(file))).status).toBe(404);await closed(state)}
})
it('closes the descriptor if constructing the successful Response fails',async()=>{
 const {file,handlers}=await fixture(),state=watch(file),ResponseType=Response
 vi.stubGlobal('Response',class extends ResponseType{constructor(body?:BodyInit|null,init?:ResponseInit){if(body instanceof ReadableStream)throw Error('injected response construction error');super(body,init)}})
 try{expect((await handlers.media(request(file))).status).toBe(404);expect(state.closes).toBe(1);await closed(state)}
 finally{vi.unstubAllGlobals();for(const handle of state.handles)if(handle.fd!==-1)await handle.close()}
})
it('rejects a pre-aborted request before opening any descriptor',async()=>{
 const {file,handlers}=await fixture(),state=watch(file),abort=new AbortController();abort.abort()
 expect((await handlers.media(request(file,abort.signal))).status).toBe(404);expect(state.opens).toBe(0)
})
it('closes a pending remainder read on consumer cancellation without emitting its bytes',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*3)),hold=gate(),entered=gate()
 const state=watch(file,(handle,read)=>vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{const value=await read(buffer,offset,length,position);if(position){entered.open();await hold.promise}return value}) as typeof handle.read))
 const response=await handlers.media(request(file)),reader=response.body!.getReader();await reader.read();const pending=reader.read();await entered.promise
 const cancelled=reader.cancel();hold.open();await cancelled;expect((await pending).done).toBe(true);await closed(state);expect(state.closes).toBe(1)
})
it('refuses resource admission during an already-quiescing profile switch',async()=>{
 const {file,root,handlers,dbPath}=await fixture(),hold=gate(),state=watch(file)
 const operation=runProfileOperation('fileop','A',()=>hold.promise,{cancellable:false})
 const switching=switchProfile('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}})
 await until(isSwitching)
 let response:Response
 try{response=await handlers.media(request(file))}finally{hold.open()}
 await operation;expect((await switching).ok).toBe(true)
 const body=Buffer.from(await response.arrayBuffer());writeFileSync(join(root,'quiescing-reproduction.json'),JSON.stringify({status:response.status,bytes:body.length,oldProfileBytes:body.equals(original)},null,2))
 expect(response.status).toBe(404);expect(state.opens).toBe(0)
})
it('aborts a pending remainder read on AbortSignal and closes once',async()=>{
 const {file,handlers}=await fixture(pattern(MEDIA_READ_BLOCK_BYTES*3)),hold=gate(),entered=gate(),abort=new AbortController()
 const state=watch(file,(handle,read)=>vi.spyOn(handle,'read').mockImplementation((async(buffer:Buffer,offset:number,length:number,position:number)=>{const value=await read(buffer,offset,length,position);if(position){entered.open();await hold.promise}return value}) as typeof handle.read))
 const response=await handlers.media(request(file,abort.signal)),reader=response.body!.getReader();await reader.read();const pending=reader.read();await entered.promise
 try{abort.abort();await expect(pending).rejects.toThrow()}finally{hold.open()}
 await closed(state);expect(state.closes).toBe(1)
})
it('refuses the first pull when the profile changes after Response creation',async()=>{
 const {file,handlers,dbPath}=await fixture(),state=watch(file),response=await handlers.media(request(file));expect(response.status).toBe(200)
 expect((await switchProfile('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}})).ok).toBe(true)
 await expect(response.arrayBuffer()).rejects.toThrow();await closed(state)
})
