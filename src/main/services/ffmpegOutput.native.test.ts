import { afterEach, expect,it,vi } from 'vitest'
import * as threads from 'worker_threads'
import { spawnSync } from 'child_process'
import { mkdtempSync,writeFileSync,readFileSync,renameSync,existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createServer } from 'net'
import { resolveFfmpegPath } from './ffmpeg'
vi.mock('worker_threads',async original=>({...await original<typeof import('worker_threads')>()}))
const root=mkdtempSync(join(tmpdir(),'gt-ff-output-')),source=join(root,'source.mp4')
const created=spawnSync(resolveFfmpegPath()!,['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x100:rate=10','-t','1','-c:v','libx264','-threads','1',source],{windowsHide:true});if(created.status!==0)throw Error('Disposable video fixture failed')
const original=readFileSync(source)
afterEach(async()=>{await(await import('./mediaProcess')).stopMediaProcesses();vi.restoreAllMocks();expect(readFileSync(source)).toEqual(original)})
it('rejects the production SFTP output with zero accepted loopback connections',async()=>{
 vi.resetModules();let connections=0;const server=createServer(socket=>{connections++;socket.destroy()});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
 try{const ff=await import('./ffmpeg');await expect(ff.runFfmpeg(ff.buildTrimArgs(source,'sftp://127.0.0.1:'+(server.address() as {port:number}).port+'/out.mp4',0,.5),.5,()=>{}).promise).rejects.toThrow();expect(connections).toBe(0)}finally{await new Promise<void>(r=>server.close(()=>r()))}
})
it('never truncates a preexisting output and never deletes a foreign replacement during cleanup',async()=>{
 vi.resetModules();const ff=await import('./ffmpeg'),out=join(root,'foreign.mp4');writeFileSync(out,'FOREIGN')
 await expect(ff.runFfmpeg(ff.buildTrimArgs(source,out,0,.5),.5,()=>{}).promise).rejects.toThrow();expect(readFileSync(out,'utf8')).toBe('FOREIGN')
 const owned=join(root,'owned.mp4');await ff.runFfmpeg(ff.buildTrimArgs(source,owned,0,.5),.5,()=>{}).promise
 renameSync(owned,owned+'.original');writeFileSync(owned,'REPLACEMENT')
 expect(await ff.cleanupMediaOutput(owned)).toBe(false);expect(readFileSync(owned,'utf8')).toBe('REPLACEMENT')
})
it('detects a foreign substitution between exclusive output creation and native namespace pinning',async()=>{
 vi.resetModules();const Worker=threads.Worker
 vi.spyOn(threads,'Worker').mockImplementation((function(source:string,options:threads.WorkerOptions){const data=options.workerData;if(typeof data.supervisor!=='string')return new Worker(source,options);return new Worker(source,{...options,workerData:{...data,supervisor:data.supervisor.replace('child = spawn(runner,',"if(job.output){fs.renameSync(job.output,job.output+'.original');fs.writeFileSync(job.output,'FOREIGN')} child = spawn(runner,")}})}) as never)
 const ff=await import('./ffmpeg'),out=join(root,'substituted.mp4');await expect(ff.runFfmpeg(ff.buildTrimArgs(source,out,0,.5),.5,()=>{}).promise).rejects.toThrow()
 expect(readFileSync(out,'utf8')).toBe('FOREIGN');expect(await ff.cleanupMediaOutput(out)).toBe(false);expect(readFileSync(out,'utf8')).toBe('FOREIGN')
})
it('bounds both captured output streams while draining the actual child tree',async()=>{
 vi.resetModules();const {runMediaProcess}=await import('./mediaProcess'),r=await runMediaProcess(process.execPath,['-e',"process.stdout.write('x'.repeat(1000000));process.stderr.write('y'.repeat(1000000))"],5000)
 expect(r.closed).toBe(true);expect(r.code).toBe(0);expect(r.stdout!.length).toBeLessThanOrEqual(65536);expect(r.stderr.length).toBeLessThanOrEqual(65536)
})
it('publishes a closed thumbnail under its exclusive unique name without a second namespace mutation',async()=>{
 vi.resetModules();const ff=await import('./ffmpeg'),temporary=join(root,'frame.tmp.jpg'),published=join(root,'frame.jpg')
 const result=await ff.generateThumb(source,temporary,0,false,undefined,published)
 expect(result).toMatchObject({ok:true,closed:true,path:temporary});expect(existsSync(published)).toBe(false);expect(readFileSync(temporary).subarray(0,2)).toEqual(Buffer.from([255,216]))
})
it('retains its own completed thumbnail instead of replacing a foreign cache target',async()=>{
 vi.resetModules();const ff=await import('./ffmpeg'),temporary=join(root,'second.tmp.jpg'),foreign=join(root,'foreign.jpg');writeFileSync(foreign,'FOREIGN')
 expect(await ff.generateThumb(source,temporary,0,false,undefined,foreign)).toMatchObject({ok:true,path:temporary});expect(readFileSync(foreign,'utf8')).toBe('FOREIGN')
})
it('bounds a lost CLOSE receipt as uncertainty and fences admission rather than waiting forever',async()=>{
 vi.resetModules();const Worker=threads.Worker,oldTimer=setTimeout
 vi.spyOn(globalThis,'setTimeout').mockImplementation(((fn:()=>void,ms:number,...args:unknown[])=>oldTimer(fn,ms===21000?400:ms,...args)) as typeof setTimeout)
 vi.spyOn(threads,'Worker').mockImplementation((function(source:string,options:threads.WorkerOptions){const data=options.workerData;if(typeof data.supervisor!=='string')return new Worker(source,options);return new Worker(source,{...options,workerData:{...data,supervisor:data.supervisor.replace('socket.write(JSON.stringify({ id: job.id, code:','if(false)socket.write(JSON.stringify({ id: job.id, code:')}})}) as never)
 const {runMediaProcess}=await import('./mediaProcess'),result=await Promise.race([runMediaProcess(process.execPath,['-e',"process.stdout.write('done')"],1000),new Promise<'unsettled'>(r=>oldTimer(()=>r('unsettled'),1500))])
 expect(result).not.toBe('unsettled');expect(result).toMatchObject({closed:false,cancelled:true});expect(await runMediaProcess(process.execPath,['-e',''],1000)).toMatchObject({cancelled:true})
})
it('treats image2 expansion syntax literally without overwriting an unowned numbered sibling',async()=>{
 vi.resetModules();const ff=await import('./ffmpeg'),pattern=join(root,'sequence%d.jpg'),foreign=join(root,'sequence1.jpg');writeFileSync(foreign,'FOREIGN')
 expect(await ff.generateThumb(source,pattern,0)).toMatchObject({ok:true,path:pattern})
 expect(readFileSync(foreign,'utf8')).toBe('FOREIGN');expect(readFileSync(pattern).subarray(0,2)).toEqual(Buffer.from([255,216]))
})
