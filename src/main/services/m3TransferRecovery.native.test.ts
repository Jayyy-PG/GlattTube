import { afterEach, expect, it, vi } from 'vitest'
import * as net from 'net'
import * as threads from 'worker_threads'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { makeTree, until } from '../test/fixtures'
import type { FileOpResult } from './fileOps'
import type { PlaylistExportResult } from '../../shared/types'
vi.mock('net', async original => ({ ...await original<typeof import('net')>() }))
vi.mock('worker_threads', async original => ({ ...await original<typeof import('worker_threads')>() }))
afterEach(() => vi.restoreAllMocks())

it('B1 exact production Move exposes channel loss and recovers after owner/helper exit, including the extra 16 seconds', async () => {
  vi.resetModules()
  const root = makeTree({ 'source/clip.mp4': 'ORIGINAL-B1-CONTENT' })
  const source = join(root,'source','clip.mp4'), target = join(root,'target'), ready = join(root,'ready'), release = join(root,'release'), ownerPid = join(root,'owner')
  const sockets: net.Socket[] = [], create = net.createServer, RealWorker = threads.Worker
  vi.spyOn(net,'createServer').mockImplementation(((fn: (s: net.Socket)=>void)=>create(s=>{sockets.push(s);fn(s)})) as never)
  vi.spyOn(threads,'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const data = options.workerData
    if (typeof data?.source === 'string') options = { ...options, workerData: { ...data, source: `require('fs').writeFileSync(${JSON.stringify(ownerPid)},String(process.pid));\n`+data.source } }
    return new RealWorker(script,options)
  }) as never)
  const f = await import('../test/fixtures'), session = await import('./profileSession')
  f.setupProfiles(['A','B'])
  const { upsertMedia } = await import('../db/queries')
  upsertMedia({ id:'b1-clip',path:source,title:'clip',type:'video',root:join(root,'source'),category:'source',sourceCategory:'source',size:19,added:'2026-11-02',filedate:'2026-11-02' })
  ;(await import('../ipc/fileops')).registerFileOpsIpc()
  ;(await import('../ipc/tasks')).registerTasksIpc(()=>null)
  const service = await import('./transferDispatch'), dispatch = service.dispatchTransfer
  vi.spyOn(service,'dispatchTransfer').mockImplementation(command=> {
    const request = JSON.parse(command.input)
    if (request.action !== 'remove' || request.path !== source) return dispatch(command)
    const script = Buffer.from(command.args.at(-1)!,'base64').toString('utf16le').replace('uint delete = destructive',
      `System.IO.File.WriteAllText(${JSON.stringify(ready)},System.Diagnostics.Process.GetCurrentProcess().Id.ToString()); while(!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5); uint delete = destructive`)
    return dispatch({ ...command,args:[...command.args.slice(0,-1),Buffer.from(script,'utf16le').toString('base64')] })
  })
  const token = { __profile:'A',__generation:session.currentActionGeneration() }
  let result: FileOpResult | undefined, drained = false
  const job = f.ipc<FileOpResult>('fileops:move','b1-clip',target,token).then(r=>{result=r;return r})
  let fault: Awaited<ReturnType<typeof session.taskSnapshot>> | undefined
  try {
    await until(()=>existsSync(ready),15000)
    sockets[0].destroy()
    void service.drainTransfers().then(()=>{drained=true})
    await new Promise(r=>setTimeout(r,150))
    fault = await f.ipc('tasks:snapshot',0,32,token)
    expect(result).toBeUndefined(); expect(drained).toBe(false); expect(existsSync(source)).toBe(true)
  } finally {
    writeFileSync(release,'go')
    for (const file of [ready,ownerPid]) if(existsSync(file)) await until(()=>{try{process.kill(Number(readFileSync(file,'utf8')),0);return false}catch{return true}},15000)
    await new Promise(r=>setTimeout(r,16050))
    ;(await import('../db/connection')).closeDb()
    // The RED implementation retains protected handles indefinitely. Keep that
    // disposable fixture as evidence rather than masking the assertion by EPERM.
    if (result) rmSync(root,{recursive:true,force:true})
  }
  expect(fault?.summary.attention,'lost native channel must be visible immediately').toBeGreaterThan(0)
  expect(fault?.tasks.find(t=>t.kind==='fileop')).toMatchObject({ state:'waiting',cancellable:false,transfer:{state:'verifying'} })
  expect(result,'all native processes exited; the original request must settle conservatively').toMatchObject({partial:true})
  expect(drained).toBe(true)
  expect((await job).error).toBeTruthy()
  expect(session.taskSnapshot('A').tasks.find(t=>t.kind==='fileop')).toMatchObject({state:'partial',transfer:{state:'reconciled'}})
},50000)

async function paused(stage:'before-publication'|'after-publication'|'before-deletion',copyExport=false) {
  vi.resetModules()
  const root=makeTree({'source/clip.mp4':'PROTECTED ORIGINAL'}), source=join(root,'source','clip.mp4'), target=join(root,'target'), ready=join(root,'ready'), release=join(root,'release')
  const sockets:net.Socket[]=[], create=net.createServer, RealWorker=threads.Worker, ownerPid=join(root,'owner')
  vi.spyOn(threads,'Worker').mockImplementation((function (script:string,options:threads.WorkerOptions) {
    const data=options.workerData
    if(typeof data?.source==='string') options={...options,workerData:{...data,source:`require('fs').writeFileSync(${JSON.stringify(ownerPid)},String(process.pid));\n`+data.source}}
    return new RealWorker(script,options)
  }) as never)
  vi.spyOn(net,'createServer').mockImplementation(((fn:(s:net.Socket)=>void)=>create(s=>{sockets.push(s);fn(s)})) as never)
  const f=await import('../test/fixtures'), session=await import('./profileSession')
  const {dbPath}=f.setupProfiles(['A','B'])
  const db=await import('../db/connection'); db.getDb().exec('DELETE FROM media')
  ;(await import('../db/queries')).upsertMedia({id:'clip',path:source,title:'clip',type:'video',root:join(root,'source'),category:'source',sourceCategory:'source',size:18,added:'2026',filedate:'2026'})
  ;(await import('../ipc/fileops')).registerFileOpsIpc(); (await import('../ipc/tasks')).registerTasksIpc(()=>null)
  const service=await import('./transferDispatch'), dispatch=service.dispatchTransfer
  vi.spyOn(service,'dispatchTransfer').mockImplementation(command=>{
    if (!command.input) return dispatch(command)
    const request=JSON.parse(command.input)
    if(stage==='before-deletion' ? request.action!=='remove'||request.path!==source : request.action!=='link') return dispatch(command)
    const boundary=stage==='before-publication'?'PublicationAttempted = true;':stage==='after-publication'?'return "linked";':'uint delete = destructive'
    const script=Buffer.from(command.args.at(-1)!,'base64').toString('utf16le').replace(boundary,
      `System.IO.File.WriteAllText(${JSON.stringify(ready)},System.Diagnostics.Process.GetCurrentProcess().Id.ToString()); while(!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5); `+boundary)
    return dispatch({...command,args:[...command.args.slice(0,-1),Buffer.from(script,'utf16le').toString('base64')]})
  })
  let result:FileOpResult|undefined,drained=false
  let copyResult:PlaylistExportResult|undefined
  let job:Promise<FileOpResult>
  if(copyExport) {
    const playlists=await import('../db/playlists'),p=playlists.createPlaylist('B1 copy export')
    playlists.addToPlaylist(p.id,'clip');(await import('../ipc/content')).registerContentIpc()
    job=f.ipc<PlaylistExportResult>('playlist:export',p.id,target,'copy',{__profile:'A'}).then(r=>{copyResult=r;result={ok:r.failed===0,partial:!!r.partial};return result})
  } else job=f.ipc<FileOpResult>('fileops:move','clip',target,{__profile:'A'}).then(r=>{result=r;return r})
  await until(()=>existsSync(ready),15000)
  return {root,source,target,ready,release,ownerPid,sockets,dispatch,f,session,service,dbPath,job,
    lose:async()=>{sockets[0].destroy();void service.drainTransfers().then(()=>{drained=true});await until(()=>session.taskSnapshot('A').summary.attention>0)},
    result:()=>result,drained:()=>drained,
    copyResult:()=>copyResult,
    finish:async()=>{writeFileSync(release,'go');await Promise.race([job,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Recovery did not settle')),12000))]);await service.drainTransfers()},
    close:()=>{db.closeDb();rmSync(root,{recursive:true,force:true})} }
}

it.each(['before-publication','after-publication','before-deletion'] as const)('B1 independently observes live and terminated helpers after channel loss %s and resumes normal transfers',async stage=>{
  const h=await paused(stage)
  try {
    await h.lose()
    const snapshot=h.session.taskSnapshot('A'), task=snapshot.tasks.find(t=>!t.completedAt&&t.kind==='fileop')!
    expect(task).toMatchObject({profileId:'A',state:'waiting',cancellable:false,transfer:{state:'verifying'}})
    expect(snapshot.summary).toMatchObject({attention:1,busy:false})
    expect(await h.f.ipc('tasks:cancel',task.id,{__profile:'A'})).toBe(false)
    await until(()=>h.session.taskSnapshot('A').tasks.some(t=>!t.completedAt&&t.issues.some(i=>i.detail?.includes('exact process handle acquired'))),10000)
    expect(h.result()).toBeUndefined();expect(h.drained()).toBe(false);expect(existsSync(h.source)).toBe(true)
    const start=performance.now()
    await expect(h.service.dispatchTransfer({executable:'must-not-run',args:[],input:'',timeout:10,maxBuffer:1024})).rejects.toMatchObject({code:'TRANSFER_BLOCKED'})
    expect(performance.now()-start).toBeLessThan(100)
    const refused=await Promise.all(Array.from({length:65},()=>h.service.dispatchTransfer({executable:'must-not-run',args:[],input:'',timeout:10,maxBuffer:1024}).catch(e=>e)))
    expect(refused).toHaveLength(65);expect(refused.every(e=>e.code==='TRANSFER_BLOCKED')).toBe(true)
    expect(await h.f.ipc('fileops:copy','clip',join(h.root,'blocked-target'),{__profile:'A'})).toMatchObject({ok:false,code:'TRANSFER_BLOCKED'})
    expect(existsSync(join(h.root,'blocked-target'))).toBe(false)
    expect((await h.session.waitForOperations(20)).settled).toBe(false)
    const {switchProfileDb}=await import('../db/connection'), config=await import('./config')
    expect((await h.session.performSwitch('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(h.dbPath(id)),persistActive:config.setActiveProfileId,startWatcher:()=>{}},{waitMs:20})).ok).toBe(false)
    if(stage==='before-publication') writeFileSync(join(h.target,'clip.mp4'),'FOREIGN DESTINATION')
    await h.finish()
    expect(h.result()).toMatchObject({partial:true});expect(h.drained()).toBe(true)
    const done=h.session.taskSnapshot('A').tasks.find(t=>t.id===task.id)!
    expect(done.state).toBe('partial');expect(done.result?.cancelled).toBe(false)
    expect(done.issues.some(i=>i.code==='TRANSFER_OWNER_LOST')).toBe(true)
    expect(done.transfer?.state).toBe('reconciled')
    if(stage==='before-publication') {expect(readFileSync(join(h.target,'clip.mp4'),'utf8')).toBe('FOREIGN DESTINATION');expect(readFileSync(h.source,'utf8')).toBe('PROTECTED ORIGINAL')}
    const normal=makeTree({'another.mp4':'NORMAL'}), destination=join(normal,'out')
    try {const r=await h.session.runProfileOperation('fileop','A',()=>import('./fileOps').then(m=>m.transferFile(join(normal,'another.mp4'),destination,'move')));expect(r).toMatchObject({ok:true,moved:true});expect(readFileSync(join(destination,'another.mp4'),'utf8')).toBe('NORMAL')} finally{rmSync(normal,{recursive:true,force:true})}
  } finally {await h.finish();h.close()}
},30000)

it('B1 production playlist copy export retains its profile task, unavailable evidence and manual recovery',async()=>{
  const h=await paused('after-publication',true),monitor=await import('./transferProcessWait')
  vi.spyOn(monitor,'waitForTransferProcess').mockResolvedValueOnce({state:'unresolved',detail:'Injected copy-export query unavailable'})
  let observed:ReturnType<typeof h.session.taskSnapshot>|undefined
  try {
    h.sockets[0].destroy()
    await new Promise(r=>setTimeout(r,100))
    observed=h.session.taskSnapshot('A')
    const task=observed.tasks.find(t=>t.kind==='export'&&!t.completedAt)
    expect(task,'copy export must own a recoverable task before waiting for native proof').toMatchObject({profileId:'A',state:'waiting',cancellable:false,transfer:{state:'unresolved'}})
    expect(observed.summary.attention).toBeGreaterThan(0)
    const {switchProfileDb}=await import('../db/connection'),config=await import('./config')
    expect((await h.session.performSwitch('B',{stopWatcher:()=>{},openDb:id=>switchProfileDb(h.dbPath(id)),persistActive:config.setActiveProfileId,startWatcher:()=>{}},{waitMs:20})).ok).toBe(false)
    writeFileSync(h.release,'go')
    expect(await h.f.ipc('tasks:retryTransfer',task!.id,{__profile:'A'})).toBe(true)
    await h.finish()
    expect(h.copyResult()).toMatchObject({copied:0,moved:0,partial:1,failed:0})
    expect(readFileSync(h.source,'utf8')).toBe('PROTECTED ORIGINAL')
    expect(readFileSync(join(h.target,'clip.mp4'),'utf8')).toBe('PROTECTED ORIGINAL')
    expect(h.session.taskSnapshot('A').tasks.find(t=>t.id===task!.id)).toMatchObject({state:'partial',transfer:{state:'reconciled'},result:{cancelled:false}})
  } finally {
    writeFileSync(h.release,'go')
    if(observed?.tasks.some(t=>t.kind==='export')) {await h.finish();h.close()}
    else {
      // RED: the owner is genuinely untracked, so no safe retry task exists.
      // Release its real helper and leave the disposable pinned fixture as evidence.
      await until(()=>{try{process.kill(Number(readFileSync(h.ready,'utf8')),0);return false}catch{return true}},15000)
      ;(await import('../db/connection')).closeDb()
    }
  }
},30000)

it('B1 never releases filesystem stdin when the channel fails at authorization',async()=>{
  vi.resetModules()
  const root=makeTree({source:'KEEP'}),source=join(root,'source'),create=net.createServer
  vi.spyOn(net,'createServer').mockImplementation(((fn:(s:net.Socket)=>void)=>create(s=>{
    const write=s.write.bind(s)
    s.write=((data:string)=>{if(JSON.parse(data).execute){s.destroy();return false}return write(data)}) as typeof s.write
    fn(s)
  })) as never)
  const script=`$p=[Diagnostics.Process]::GetCurrentProcess();[Console]::WriteLine('GT:ready:'+$p.Id+':'+$p.StartTime.ToUniversalTime().ToFileTimeUtc());[Console]::Out.Flush();$line=[Console]::ReadLine();if($line){[IO.File]::Delete(${JSON.stringify(source)})}`
  const service=await import('./transferDispatch')
  try {
    const reply=await service.dispatchTransfer({executable:join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),args:['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],input:'authorized\n',gated:true,timeout:5000,maxBuffer:65536})
    expect(reply.uncertain).toBe(true);await service.drainTransfers()
    expect(readFileSync(source,'utf8')).toBe('KEEP')
  } finally {rmSync(root,{recursive:true,force:true})}
},15000)

it('B1 reconciles owner process death using actual helper evidence, without fabricating Move success',async()=>{
  const h=await paused('before-deletion')
  try {
    await h.lose()
    process.kill(Number(readFileSync(h.ownerPid,'utf8')))
    await until(()=>!!h.result() || h.session.taskSnapshot('A').tasks.some(t=>t.issues.some(i=>i.detail?.includes('exact process handle acquired'))),10000)
    if(!h.result()) {
      expect(()=>process.kill(Number(readFileSync(h.ready,'utf8')),0)).not.toThrow()
      expect(h.drained()).toBe(false);expect(existsSync(h.source)).toBe(true)
      expect(()=>writeFileSync(join(h.target,'clip.mp4'),'FOREIGN')).toThrow()
    } else {
      // Windows may terminate the helper with its owner. Only independent
      // identity evidence, rather than owner exit, permits this settlement.
      expect(()=>process.kill(Number(readFileSync(h.ready,'utf8')),0)).toThrow()
      expect(h.session.taskSnapshot('A').tasks.find(t=>t.transfer)?.issues[0].detail).toMatch(/absent|signalled/)
    }
    await h.finish();expect(h.result()).toMatchObject({partial:true});expect(h.drained()).toBe(true)
    expect(readFileSync(join(h.target,'clip.mp4'),'utf8')).toBe('PROTECTED ORIGINAL')
  } finally {await h.finish();h.close()}
},30000)

it('B1 repeated transport failures reconcile separately and never reuse the poisoned owner',async()=>{
  const h=await paused('before-deletion')
  try {
    await h.lose();await h.finish()
    const ready=join(h.root,'ready-again'), release=join(h.root,'release-again'), source=join(h.root,'source','again.mp4')
    writeFileSync(source,'SECOND ORIGINAL')
    vi.spyOn(h.service,'dispatchTransfer').mockImplementation(command=>{
      const request=JSON.parse(command.input)
      if(request.action!=='remove'||request.path!==source) return h.dispatch(command)
      const script=Buffer.from(command.args.at(-1)!,'base64').toString('utf16le').replace('uint delete = destructive',
        `System.IO.File.WriteAllText(${JSON.stringify(ready)},"ready"); while(!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5); uint delete = destructive`)
      return h.dispatch({...command,args:[...command.args.slice(0,-1),Buffer.from(script,'utf16le').toString('base64')]})
    })
    const again=h.session.runProfileOperation('fileop','A',()=>import('./fileOps').then(m=>m.transferFile(source,h.target,'move')))
    try {
      await until(()=>existsSync(ready),15000);h.sockets.at(-1)!.destroy()
      await until(()=>h.session.taskSnapshot('A').tasks.some(t=>!t.completedAt&&t.transfer?.state==='verifying'))
      writeFileSync(release,'go')
      expect(await again).toMatchObject({partial:true,moved:false});await h.service.drainTransfers()
      const history=h.session.taskSnapshot('A').tasks.filter(t=>t.transfer)
      expect(history).toHaveLength(2);expect(new Set(history.map(t=>t.transfer!.id)).size).toBe(2)
      expect(history.every(t=>t.completedAt&&t.state==='partial')).toBe(true)
    } finally {writeFileSync(release,'go');await again}
  } finally {h.close()}
},30000)

it('B1 preserves barriers when evidence is unavailable, rejects queued callers explicitly and permits only bound manual re-verification',async()=>{
  const h=await paused('before-deletion'), monitor=await import('./transferProcessWait')
  vi.spyOn(monitor,'waitForTransferProcess').mockResolvedValueOnce({state:'unresolved',detail:'Injected access denied to independent process handle'})
  const queued=Array.from({length:3},()=>h.service.dispatchTransfer({executable:'never',args:[],input:'',timeout:10,maxBuffer:1024}).catch(e=>e))
  try {
    await h.lose();await until(()=>h.session.taskSnapshot('A').tasks.some(t=>t.transfer?.state==='unresolved'))
    expect(await Promise.all(queued)).toEqual(expect.arrayContaining([expect.objectContaining({code:'TRANSFER_BLOCKED'})]))
    expect(h.result()).toBeUndefined();expect(h.drained()).toBe(false)
    const task=h.session.taskSnapshot('A').tasks.find(t=>!t.completedAt&&t.kind==='fileop')!
    expect(task.issues[0].detail).toContain('access denied')
    await expect(h.f.ipc('tasks:retryTransfer',task.id,{__profile:'B'})).rejects.toThrow(/Profil/)
    expect(await h.f.ipc('tasks:retryTransfer','wrong-task',{__profile:'A'})).toBe(false)
    writeFileSync(h.release,'go')
    expect(await h.f.ipc('tasks:retryTransfer',task.id,{__profile:'A'})).toBe(true)
    await h.finish();expect(h.result()).toMatchObject({partial:true})
  } finally {await h.finish();h.close()}
},30000)
