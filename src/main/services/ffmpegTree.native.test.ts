import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
afterEach(async()=>{await(await import('./mediaProcess')).stopMediaProcesses();await new Promise(r=>setTimeout(r,1800))})
it.each(['timeout','cancel','exit','shutdown'] as const)('confirms the entire disposable child tree is gone after %s',async mode=>{
 vi.resetModules()
 const root=mkdtempSync(join(tmpdir(),'gt-ff-tree-')),marker=join(root,'grandchild.pid')
 const grandchild=`require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setTimeout(()=>{},1500)`
 const script=`const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{windowsHide:true,detached:true,stdio:'ignore',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});c.unref();${mode==='exit'?`const t=setInterval(()=>{if(require('fs').existsSync(${JSON.stringify(marker)})){clearInterval(t);process.exit(0)}},5)`:'setInterval(()=>{},1000)'}`
 const {runMediaProcess}=await import('./mediaProcess'),abort=new AbortController()
 const job=runMediaProcess(process.execPath,['-e',script],mode==='timeout'?700:5000,abort.signal)
 const deadline=Date.now()+4000;while(!existsSync(marker)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10))
 expect(existsSync(marker)).toBe(true);if(mode==='cancel')abort.abort()
 if(mode==='shutdown')await(await import('./mediaProcess')).stopMediaProcesses()
 const result=await job,pid=Number(readFileSync(marker,'utf8'))
 expect(result.closed).toBe(true)
 let alive=false;try{process.kill(pid,0);alive=true}catch{/* confirmed absent */}
 expect(alive,'descendant survived a claimed CLOSE').toBe(false)
})
