import { afterEach,expect,it,vi } from 'vitest'
import * as threads from 'worker_threads'
import { spawnSync } from 'child_process'
import { existsSync,readFileSync } from 'fs'
import { dialog, BrowserWindow } from 'electron'
import { join } from 'path'
import { setupProfiles,makeTree,ipc,gate,until,queryFile } from '../test/fixtures'
import { getDb,switchProfileDb } from '../db/connection'
import { setActiveProfileId } from './config'
import { currentActionGeneration,switchProfile } from './profileSession'
import { registerMediaIpc } from '../ipc/media'
import { registerFilesIpc } from '../ipc/files'
import { resolveFfmpegPath } from './ffmpeg'
vi.mock('worker_threads',async original=>({...await original<typeof import('worker_threads')>()}))
let started=false
afterEach(async()=>{if(started)await(await import('./mediaProcess')).stopMediaProcesses();vi.restoreAllMocks()})
it('refuses an active-A request for a real disposable B-only media path',async()=>{
 const {dbPath}=setupProfiles(['A','B']),root=makeTree({'b.mp4':'DISPOSABLE'}),input=join(root,'b.mp4')
 switchProfileDb(dbPath('B'));getDb().prepare("INSERT INTO media(id,path,type,title,added,filedate) VALUES('b',?,'video','B','2026','2026')").run(input);switchProfileDb(dbPath('A'))
 registerMediaIpc(()=>null)
 await expect(ipc('media:audioTracks',input,{__profile:'A'})).rejects.toThrow()
})
it('does not grant a delayed A save-dialog result to B, even with identical output names',async()=>{
 const {dbPath}=setupProfiles(['A','B']),root=makeTree({}),out=join(root,'out.mp4'),hold=gate()
 const d=dialog as unknown as {showSaveDialog:(...a:unknown[])=>Promise<unknown>};d.showSaveDialog=vi.fn(async()=>{await hold.promise;return{canceled:false,filePath:out}})
 Object.assign(BrowserWindow,{getFocusedWindow:()=>null,getAllWindows:()=>[]})
 registerFilesIpc()
 const pending=ipc('dialog:saveFile',{}, {__profile:'A',__generation:currentActionGeneration()})
 switchProfileDb(dbPath('B'));setActiveProfileId('B');hold.open()
 await expect(pending).resolves.toBeNull()
})
it('cancels and confirms the actual decoder tree before opening B without modifying either profile or source',async()=>{
 const {dbPath}=setupProfiles(['A','B']),root=makeTree({}),input=join(root,'input.mp4'),marker=join(root,'runner.pid')
 const fixture=spawnSync(resolveFfmpegPath()!,['-v','error','-f','lavfi','-i','testsrc2=size=160x100:rate=10','-t','3','-c:v','libx264','-threads','1',input],{windowsHide:true,timeout:10000});expect(fixture.status).toBe(0)
 const original=readFileSync(input);getDb().prepare("INSERT INTO media(id,path,type,title,added,filedate) VALUES('a',?,'video','A','2026','2026')").run(input)
 const Worker=threads.Worker
 vi.spyOn(threads,'Worker').mockImplementation((function(source:string,options:threads.WorkerOptions){const data=options.workerData;if(typeof data.supervisor!=='string')return new Worker(source,options);return new Worker(source,{...options,workerData:{...data,supervisor:data.supervisor.replace('args:job.args,','args:["-re",...job.args],').replace('child.jobId = job.id;',`fs.writeFileSync(${JSON.stringify(marker)},String(child.pid)); child.jobId = job.id;`)}})}) as never)
 registerMediaIpc(()=>null);started=true;const pending=ipc('media:remuxTranscode',input,{__profile:'A'})
 await until(()=>existsSync(marker));await new Promise(r=>setTimeout(r,250))
 const pid=Number(readFileSync(marker,'utf8'))
 expect((await switchProfile('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(dbPath(id)),persistActive:setActiveProfileId,startWatcher:()=>{}})).ok).toBe(true)
 expect(await pending).toBeNull();expect(()=>process.kill(pid,0)).toThrow();expect(readFileSync(input)).toEqual(original)
 expect(queryFile(dbPath('A'),'SELECT title,duration_secs FROM media')).toEqual([{title:'A',duration_secs:null}]);expect(queryFile(dbPath('B'),'SELECT id FROM media')).toEqual([])
})
