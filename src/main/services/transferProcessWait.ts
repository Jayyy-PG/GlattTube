import { Worker } from 'worker_threads'
import { join } from 'path'

export interface TransferProcessIdentity { pid: number; created: string }
export type TransferProcessEvidence = { state: 'verifying' | 'unresolved' | 'terminated'; detail: string; attempts?: number; retryable?: boolean }

// Only used after a fault. OpenProcess/GetProcessTimes bind the wait to a
// process generation; a reused PID is never treated as the original process.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TransferLifetime {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr h, out long created, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static void Wait(uint pid, long expected) {
    IntPtr h = OpenProcess(0x101000, false, pid);
    if (h == IntPtr.Zero) {
      int error = Marshal.GetLastWin32Error();
      // A previously registered positive PID that no longer exists.
      Console.WriteLine(error == 87 ? "terminated:absent" : "unresolved:OpenProcess error " + error);
      return;
    }
    try {
      long created, exit, kernel, user;
      if (!GetProcessTimes(h, out created, out exit, out kernel, out user)) { Console.WriteLine("unresolved:GetProcessTimes error " + Marshal.GetLastWin32Error()); return; }
      if (created != expected) { Console.WriteLine("terminated:different process generation"); return; }
      Console.WriteLine("verifying:exact process handle acquired"); Console.Out.Flush();
      uint result = WaitForSingleObject(h, 30000);
      Console.WriteLine(result == 0 ? "terminated:process handle signalled" : "unresolved:process still active or wait failed " + result);
    } finally { CloseHandle(h); }
  }
}
'@
[TransferLifetime]::Wait(PID_VALUE, [long]::Parse('CREATED_VALUE'))
`
const workerSource = String.raw`
const { workerData, parentPort } = require('worker_threads');
const { execFile } = require('child_process');
const child = execFile(workerData.executable, workerData.args, { windowsHide:true, timeout:45000, maxBuffer:65536 },
  error => { if(error) parentPort.postMessage({ state:'unresolved', detail:String(error.message).slice(0,500) }); parentPort.close(); });
let buffer=''; child.stdout.setEncoding('utf8');
child.stdout.on('data', chunk => { buffer+=chunk; let end; while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);const colon=line.indexOf(':');if(colon>0)parentPort.postMessage({state:line.slice(0,colon),detail:line.slice(colon+1)});} });
`

/** No polling, PID-based kill, or synchronous Main wait. Failure stays blocked. */
export function waitForTransferProcess(identity: TransferProcessIdentity, notify: (e: TransferProcessEvidence) => void): Promise<TransferProcessEvidence> {
  if (process.platform !== 'win32' || !Number.isSafeInteger(identity.pid) || identity.pid <= 0 || !/^\d{16,19}$/.test(identity.created)) {
    return Promise.resolve({ state:'unresolved',detail:'No valid Windows process identity was registered before authorization.' })
  }
  return new Promise(resolve => {
    let final: TransferProcessEvidence | undefined, worker: Worker
    const finish = (e: TransferProcessEvidence): void => { if (!final) { final=e; resolve(e) } }
    try {
      worker = new Worker(workerSource, { eval:true,workerData:{
        executable:join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
        args:['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script.replace('PID_VALUE',String(identity.pid)).replace('CREATED_VALUE',identity.created),'utf16le').toString('base64')]
      } })
      worker.on('message', (e: TransferProcessEvidence) => {
        if (!e || !['verifying','unresolved','terminated'].includes(e.state) || typeof e.detail !== 'string') return
        if(e.state === 'verifying') notify(e)
        else finish(e)
      })
      worker.once('error', e=>finish({state:'unresolved',detail:`Process observer failed: ${e.message}`}))
      worker.once('exit', ()=>finish({state:'unresolved',detail:'Process observer exited without termination evidence.'}))
    } catch(e) { finish({state:'unresolved',detail:`Process observer unavailable: ${String(e)}`}) }
  })
}
