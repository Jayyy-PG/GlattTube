import { afterEach, expect, it, vi } from 'vitest'
import * as threads from 'worker_threads'
import { spawn } from 'child_process'
import { join } from 'path'
import { waitForTransferProcess } from './transferProcessWait'
vi.mock('worker_threads',async original=>({...await original<typeof import('worker_threads')>()}))
afterEach(()=>vi.restoreAllMocks())

it('B1 ties an independent wait to a real Windows creation time and handle, rejecting PID reuse',async()=>{
  const executable=join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const source=`$p=[Diagnostics.Process]::GetCurrentProcess();[Console]::WriteLine($p.Id.ToString()+':'+$p.StartTime.ToUniversalTime().ToFileTimeUtc());[Console]::Out.Flush();[Console]::ReadLine()|Out-Null`
  const child=spawn(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{windowsHide:true})
  const closed=new Promise<void>((resolve,reject)=>{child.once('close',()=>resolve());child.once('error',reject)})
  const identity=await new Promise<{pid:number;created:string}>((resolve,reject)=>{child.stdout.once('data',b=>{const [pid,created]=b.toString().trim().split(':');resolve({pid:Number(pid),created})});child.once('error',reject)})
  try {
    const different=await waitForTransferProcess({...identity,created:String(BigInt(identity.created)+1n)},()=>{})
    expect(different).toEqual({state:'terminated',detail:'different process generation'})
    let settled=false, acquired=false
    const wait=waitForTransferProcess(identity,e=>{if(e.state==='verifying')acquired=true}).then(r=>{settled=true;return r})
    const {until}=await import('../test/fixtures');await until(()=>acquired,10000)
    expect(settled).toBe(false);expect(()=>process.kill(child.pid!,0)).not.toThrow()
    child.stdin.end('go\n');await closed
    expect(await wait).toEqual({state:'terminated',detail:'process handle signalled'})
    expect((await waitForTransferProcess(identity,()=>{})).state).toBe('terminated')
  } finally {child.stdin.end('go\n');await closed}
},20000)

it('B1 treats a real denied native process-time query as unavailable, never as termination',async()=>{
  const executable=join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const source=`$p=[Diagnostics.Process]::GetCurrentProcess();[Console]::WriteLine($p.Id.ToString()+':'+$p.StartTime.ToUniversalTime().ToFileTimeUtc());[Console]::Out.Flush();[Console]::ReadLine()|Out-Null`
  const child=spawn(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{windowsHide:true})
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  const identity=await new Promise<{pid:number;created:string}>(resolve=>child.stdout.once('data',b=>{const [pid,created]=b.toString().trim().split(':');resolve({pid:Number(pid),created})}))
  const RealWorker=threads.Worker
  vi.spyOn(threads,'Worker').mockImplementation((function (script:string,options:threads.WorkerOptions) {
    const data=options.workerData,args=data.args as string[]
    const native=Buffer.from(args.at(-1)!,'base64').toString('utf16le').replace('OpenProcess(0x101000,','OpenProcess(0,')
    return new RealWorker(script,{...options,workerData:{...data,args:[...args.slice(0,-1),Buffer.from(native,'utf16le').toString('base64')]}})
  }) as never)
  try {
    const evidence=await waitForTransferProcess(identity,()=>{})
    expect(evidence.state).toBe('unresolved')
    expect(evidence.detail).toMatch(/^(OpenProcess|GetProcessTimes) error 5$/)
    expect(()=>process.kill(child.pid!,0)).not.toThrow()
  } finally {child.stdin.end('go\n');await closed}
},15000)
