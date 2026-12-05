import { expect,it } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdtempSync,readFileSync,writeFileSync,existsSync,renameSync } from 'fs'
import { join,resolve } from 'path'
import { tmpdir } from 'os'

const root=mkdtempSync(join(tmpdir(),'gt-atomic-job-')),compiler=join(process.env.SystemRoot!,'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
const source=readFileSync('resources/native/media-runner.cs','utf8'),observer=join(root,'observer.exe')
function compile(file:string,output:string){const r=spawnSync(compiler,['/nologo','/target:exe','/platform:x64','/reference:System.Runtime.Serialization.dll','/out:'+output,file],{windowsHide:true,encoding:'utf8',timeout:30000});if(r.status!==0)throw Error(r.stdout+r.stderr)}
compile(resolve('src/main/test/processObserver.cs'),observer)
let serial=0
function exercise(mode:string,change?:(s:string)=>string,bin=process.execPath,args?:string[],cancel=false){
 const n=++serial,marker=join(root,n+'.pid'),ran=join(root,n+'.ran'),secondary=join(root,n+'.grandchild'),received=join(root,n+'.received'),wrapperSource=join(root,n+'.cs'),wrapper=join(root,n+'.exe'),sentinel=join(root,n+'.sentinel'),request=join(root,n+'.json')
 const report=`[DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p,out long c,out long e,out long k,out long u); static void TestReport(ProcessInfo child){long c,e,k,u;if(!GetProcessTimes(child.process,out c,out e,out k,out u))throw Error();File.WriteAllText(${JSON.stringify(marker)},child.pid+","+c);}\n`
 let injected=source.replace('static int Main(){',report+'static int Main(){')
 const boundary=injected.includes('if(!AssignProcessToJobObject')?'if(!AssignProcessToJobObject':'// Atomic creation complete.'
 if(!injected.includes(boundary))throw Error('Creation boundary anchor missing')
 injected=injected.replace(boundary,'TestReport(child);'+(mode==='created'?'Environment.Exit(91);':'')+boundary)
 if(mode==='before')injected=injected.replace('if(!CreateProcess','Environment.Exit(91);if(!CreateProcess')
 if(mode==='suspended')injected=injected.replace('if(ResumeThread','Environment.Exit(91);if(ResumeThread')
 if(mode==='running'||mode==='descendants')injected=injected.replace('while(WaitForSingleObject(child.process,25)==258){',`while(!File.Exists(${JSON.stringify(ran)}))Thread.Sleep(5);Environment.Exit(91);while(WaitForSingleObject(child.process,25)==258){`)
 if(mode==='handles')injected=injected.replace('if(!CreateProcess',`FileInfo testInfo;File.WriteAllText(${JSON.stringify(received)},GetFileInformationByHandle(new IntPtr(long.Parse(Environment.GetEnvironmentVariable("GT_TEST_HANDLE"))),out testInfo)?"inherited":"absent");if(!CreateProcess`)
 if(change)injected=change(injected)
 writeFileSync(wrapperSource,injected);compile(wrapperSource,wrapper);writeFileSync(sentinel,'owned handle fixture')
 const normal=`require('fs').writeFileSync(${JSON.stringify(ran)},'running');setTimeout(()=>{},3000)`
 const descendant=`require('child_process').spawn(${JSON.stringify(observer)},['--linger',${JSON.stringify(secondary)}],{windowsHide:true,detached:true,stdio:'ignore'}).unref();const t=setInterval(()=>{if(require('fs').existsSync(${JSON.stringify(secondary)})){clearInterval(t);${normal}}},5)`
 const input={bin,args:args??['-e',mode==='descendants'?descendant:normal],secret:'test',timeoutMs:mode==='timeout'?250:5000}
 writeFileSync(request,JSON.stringify({wrapper,input:JSON.stringify(input),marker,sentinel,cancel,secondary,restrictParent:mode==='parent-fail'}))
 const result=spawnSync(observer,[request],{windowsHide:true,encoding:'utf8',timeout:20000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
 expect(result.status,result.stdout+result.stderr).toBe(0)
 const observed=JSON.parse(result.stdout.match(/GT_OBSERVED:(.+)/)![1])
 writeFileSync(join(root,n+'.result.json'),JSON.stringify({mode,...observed,stdout:result.stdout,stderr:result.stderr},null,2))
 renameSync(sentinel,sentinel+'.closed') // No leaked inherited handle may retain its non-share-delete file.
 return{...observed,ran:existsSync(ran),received:existsSync(received)?readFileSync(received,'utf8'):undefined,stderr:result.stderr,root}
}
it('has no orphan at the original creation/assignment crash boundary (independent handle observation)',()=>{
 const result=exercise('created');expect(result.pid).toBeGreaterThan(0);expect(result.wrapperClosed).toBe(true);expect(result.ran).toBe(false);expect(result.survived,'verified native child survived wrapper death').toBe(false)
})
it.each(['before','suspended','running','timeout','cancel'])('contains the real child when wrapper state is %s',mode=>{
 const result=exercise(mode,undefined,process.execPath,undefined,mode==='cancel');expect(result.survived).toBe(false);if(mode==='before')expect(result.pid).toBe(0)
})
it('survives repeated wrapper deaths without leaving any identified child behind',()=>{for(let n=0;n<3;n++)expect(exercise('created').survived).toBe(false)})
it('fails closed when the target Job forbids process admission',()=>{
 const result=exercise('normal',s=>s.replace('limits.basic.flags=0x2000;','limits.basic.flags=0x2008;limits.basic.active=0;'))
 expect(result.pid).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('fails closed before creation on an actual attribute initialization error',()=>{
 expect(source).toContain('InitializeProcThreadAttributeList')
 const result=exercise('normal',s=>s.replace(/InitializeProcThreadAttributeList\(IntPtr.Zero,2,/g,'InitializeProcThreadAttributeList(IntPtr.Zero,-1,'))
 expect(result.pid).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('does not inherit an unrelated handle supplied to its wrapper',()=>{
 const proof=join(root,'child-handles.txt')
 const result=exercise('handles',undefined,observer,['--handle','@INHERIT_HANDLE@',proof])
 expect(result.received).toBe('inherited');expect(result.survived).toBe(false);expect(readFileSync(proof,'utf8')).toBe('absent')
})
it('contains a detached descendant when its wrapper dies while the native child runs',()=>{
 const result=exercise('descendants');expect(result.pid).toBeGreaterThan(0);expect(result.descendantPid).toBeGreaterThan(0);expect(result.survived).toBe(false);expect(result.descendantSurvived).toBe(false)
})
it('fails closed if attribute initialization fails after allocation',()=>{
 const result=exercise('normal',s=>s.replace('InitializeProcThreadAttributeList(attributes,2,','InitializeProcThreadAttributeList(attributes,-1,'));expect(result.pid).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('fails closed on an invalid Job attribute',()=>{
 const result=exercise('normal',s=>s.replace('Marshal.WriteIntPtr(jobValue,job);','Marshal.WriteIntPtr(jobValue,IntPtr.Zero);'));expect(result.pid).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('fails closed when standard-handle duplication fails',()=>{
 const result=exercise('normal',s=>s.replace('GetStdHandle(-12),self,out childError','new IntPtr(-1234),self,out childError'));expect(result.pid).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('fails closed inside a restrictive parent Job without launching an uncontained child',()=>{
 const result=exercise('parent-fail');expect(result.pid).toBe(0);expect(result.outerActiveAfterWrapper).toBe(0);expect(result.stderr).toContain('Media runner:')
})
it('keeps the Main service event loop responsive while a contained native child runs',async()=>{
 const {runMediaProcess,stopMediaProcesses}=await import('./mediaProcess'),marker=join(root,'heartbeat.started')
 const job=runMediaProcess(process.execPath,['-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'ready');setTimeout(()=>{},700)`],5000)
 const deadline=Date.now()+4000;while(!existsSync(marker)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10))
 expect(existsSync(marker)).toBe(true);let ticks=0,last=performance.now(),maxGap=0;const timer=setInterval(()=>{ticks++;const now=performance.now();maxGap=Math.max(maxGap,now-last);last=now},20)
 try{expect(await job).toMatchObject({code:0,closed:true});expect(ticks).toBeGreaterThanOrEqual(5);writeFileSync(join(root,'heartbeat.json'),JSON.stringify({ticks,maxGapMs:maxGap},null,2))}finally{clearInterval(timer);await stopMediaProcesses()}
})
