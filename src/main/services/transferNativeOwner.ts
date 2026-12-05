import { Worker } from 'worker_threads'
import { createServer, type Server, type Socket } from 'net'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { tmpdir } from 'os'
import type { TransferCommand, TransferReply } from './transferDispatch'
import { waitForTransferProcess, type TransferProcessIdentity, type TransferProcessEvidence } from './transferProcessWait'

// The launcher never receives commands. Main authorizes each job through a
// private pipe. Native timeout and CLOSE belong to this independent process.
const ownerSource = String.raw`
const net = require('net'), { execFile } = require('child_process');
const { pipe, secret } = JSON.parse(process.argv[1]);
const socket = net.connect(pipe);
socket.setEncoding('utf8'); // retain split multibyte characters across pipe chunks
let buffer = '', running = false, idle, authorized;
const startup = setTimeout(() => socket.destroy(), 15000);
socket.on('error', () => {});
socket.on('close', () => { clearTimeout(startup); clearTimeout(idle); if (authorized && !authorized.executing) authorized.child?.stdin?.end(); });
socket.on('connect', () => socket.write(JSON.stringify({ hello: secret })+'\n'));
socket.on('data', bytes => {
  buffer += bytes.toString();
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    let command;
    try { command = JSON.parse(buffer.slice(0,end)); } catch { socket.destroy(); return; }
    buffer = buffer.slice(end+1);
    if (command.secret !== secret) { socket.destroy(); return; }
    if (command.execute) {
      if (authorized?.id !== command.id || authorized.executing) { socket.destroy(); return; }
      authorized.executing = true; authorized.child.stdin.end(authorized.input); continue;
    }
    if (running) { socket.destroy(); return; }
    running = true; clearTimeout(startup); clearTimeout(idle);
    const start = performance.now(); let dispatchMs = 0, child;
    function closed(error, stdout, stderr) {
      running = false; authorized = undefined;
      const result = { id: command.id, closed: true, stdout: command.gated ? stdout.replace(/^GT:ready:\d+:\d+\r?\n/m,'') : stdout, stderr, error: error?.message,
        dispatchMs, executionMs: performance.now()-start-dispatchMs };
      socket.write(JSON.stringify(result)+'\n');
      if (!socket.destroyed) idle = setTimeout(() => socket.end(), 5000);
    }
    try {
      child = execFile(command.executable, command.args,
        { windowsHide: true, timeout: command.timeout, maxBuffer: command.maxBuffer }, closed);
    } catch (error) { closed(error, '', ''); }
    if (child) {
      dispatchMs = performance.now()-start;
      child.stdin?.on('error', () => {});
      if(command.gated) {
        authorized = { id:command.id,child,input:command.input,executing:false };
        let ready=''; child.stdout.setEncoding('utf8');
        child.stdout.on('data', chunk => {
          ready+=chunk;
          const match=ready.match(/^GT:ready:(\d+):(\d+)\r?\n/m);
          if(match && !authorized?.prepared) {
            if(!authorized) return; authorized.prepared=true;
            socket.write(JSON.stringify({id:command.id,prepared:true,pid:Number(match[1]),created:match[2]})+'\n');
          }
        });
        if(socket.destroyed) child.stdin.end();
        continue;
      }
      // Input failure after spawn is not proof of exit: still await CLOSE.
      try { child.stdin?.end(command.input); } catch { child.stdin?.destroy(); }
    }
  }
});
`
const launcherSource = String.raw`
const { workerData: job, parentPort } = require('worker_threads');
const { execFile } = require('child_process');
execFile(process.execPath, ['-e', job.source, JSON.stringify(job.address)],
  { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
  () => parentPort.close());
`
interface Pending {
  id: string; command: TransferCommand; sent: boolean
  resolve: (result: TransferReply) => void; reject: (error: Error) => void
  identity?: TransferProcessIdentity
  onFault: (e: TransferProcessEvidence & { id:string }) => void
}

/** One reusable owner. Lost CLOSE is reconciled only after independent process
 * generation evidence; until then retain handles, profile and drain.
 */
class NativeOwner {
  closed = false
  private pending?: Pending
  private connection?: Socket
  private worker?: Worker
  private idle?: NodeJS.Timeout
  private readonly server: Server
  private readonly startup: NodeJS.Timeout
  private readonly sockets = new Set<Socket>()
  private readonly secret = randomUUID()
  private faulted = false
  private checking = false
  private attempts = 0

  constructor() {
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\gt-transfer-${this.secret}` : join(tmpdir(), `gt-transfer-${this.secret}.sock`)
    this.server = createServer(socket => {
      socket.setEncoding('utf8')
      this.sockets.add(socket)
      let buffer = ''
      socket.on('error', () => {})
      socket.on('data', bytes => {
        buffer += bytes.toString()
        if (buffer.length > (this.pending?.command.maxBuffer ?? 65536) * 12 + 65536) { socket.destroy(); return }
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
          let value: Record<string, unknown>
          try { value = JSON.parse(line) } catch { socket.destroy(); return }
          if (this.closed) { socket.destroy(); return }
          if (!this.connection) {
            if (value.hello !== this.secret) { socket.destroy(); return }
            this.connection = socket; clearTimeout(this.startup); this.server.close()
            this.send()
          } else {
            const pending = this.pending
            if (socket === this.connection && pending?.sent && value.id === pending.id && value.prepared === true && pending.command.gated) {
              if (pending.identity || !Number.isSafeInteger(value.pid) || Number(value.pid) <= 0 || typeof value.created !== 'string' || !/^\d{16,19}$/.test(value.created)) { socket.destroy(); return }
              pending.identity = { pid:Number(value.pid),created:value.created }
              socket.write(JSON.stringify({id:pending.id,secret:this.secret,execute:true})+'\n')
              continue
            }
            if (socket !== this.connection || !pending?.sent || value.id !== pending.id || value.closed !== true ||
              typeof value.stdout !== 'string' || typeof value.stderr !== 'string' ||
              typeof value.dispatchMs !== 'number' || typeof value.executionMs !== 'number') continue
            this.pending = undefined
            socket.unref(); this.worker?.unref()
            this.idle = setTimeout(() => this.closeIdle(), 2000); this.idle.unref()
            pending.resolve({ stdout: value.stdout, stderr: value.stderr, error: typeof value.error === 'string' ? value.error : undefined,
              dispatchMs: value.dispatchMs, executionMs: value.executionMs })
          }
        }
      })
      socket.on('close', () => {
        this.sockets.delete(socket)
        if (socket !== this.connection) return
        if (this.pending?.sent) {
          this.faulted = true
          this.pending.onFault({id:this.pending.id,state:'verifying',detail:this.pending.identity ? `Native owner channel lost; helper PID ${this.pending.identity.pid}, creation FILETIME ${this.pending.identity.created}.` : 'Native owner channel lost before helper identity registration; no further input is authorized.'})
          void this.verifyTermination()
        } else this.failBeforeSend(new Error('Native owner closed before authorization'))
      })
    })
    this.startup = setTimeout(() => this.failBeforeSend(new Error('Native owner did not connect; no command authorized')), 15000)
    this.server.on('error', error => this.failBeforeSend(error))
    this.server.listen(pipe, () => {
      if (this.closed) return
      try {
        this.worker = new Worker(launcherSource, { eval: true, workerData: { source: ownerSource, address: { pipe, secret: this.secret } } })
        this.worker.on('error', error => { if (!this.connection) this.failBeforeSend(error) })
        this.worker.once('exit', () => { if (!this.connection) this.failBeforeSend(new Error('Native launcher exited before authorization')) })
      } catch (error) { this.failBeforeSend(error as Error) }
    })
  }

  run(command: TransferCommand, onFault: Pending['onFault']): Promise<TransferReply> {
    if (this.pending || this.closed) return Promise.reject(new Error('Native owner unavailable'))
    clearTimeout(this.idle)
    return new Promise((resolve, reject) => {
      this.pending = { id: randomUUID(), command, sent: false, resolve, reject, onFault }
      this.send()
    })
  }

  async verifyTermination(): Promise<boolean> {
    const pending = this.pending
    if (!this.faulted || !pending || this.checking || this.attempts >= 3) return false
    this.checking = true; this.attempts++
    const notify = (e:TransferProcessEvidence): void => pending.onFault({...e,id:pending.id,attempts:this.attempts,retryable:e.state === 'unresolved' && this.attempts < 3,
      detail:`${pending.identity ? `PID ${pending.identity.pid}; creation FILETIME ${pending.identity.created}; ` : ''}${e.detail}`})
    pending.onFault({id:pending.id,state:'verifying',attempts:this.attempts,retryable:false,detail:`Independent verification ${this.attempts}/3; ${pending.identity ? `PID ${pending.identity.pid}, creation FILETIME ${pending.identity.created}` : 'input was never authorized'}.`})
    const evidence = !pending.identity && pending.command.gated
      ? {state:'terminated' as const,detail:'No native filesystem input was authorized; the disconnected owner can never receive it.'}
      : pending.identity ? await waitForTransferProcess(pending.identity, notify)
        : {state:'unresolved' as const,detail:'No independently verifiable process identity. Keep safety barriers; contact support with these details.'}
    this.checking = false
    if (evidence.state !== 'terminated') {
      notify({...evidence,detail:`${evidence.detail} Verification attempts ${this.attempts}/3. No unlock without evidence.`})
      return true
    }
    notify(evidence)
    this.pending = undefined
    this.closeIdle()
    pending.resolve({stdout:'',stderr:'',error:'Nativer Abschlusskanal verloren; Dateiergebnis ungewiss. Destruktive Aktivität ist beendet oder wurde nie autorisiert.',uncertain:true,dispatchMs:0,executionMs:0})
    return true
  }

  private send(): void {
    const pending = this.pending, socket = this.connection
    if (!pending || pending.sent || !socket || this.closed) return
    if (socket.destroyed) { this.failBeforeSend(new Error('Native owner disconnected before authorization')); return }
    pending.sent = true; socket.ref(); this.worker?.ref()
    socket.write(JSON.stringify({ ...pending.command, id: pending.id, secret: this.secret }) + '\n')
  }

  private failBeforeSend(error: Error): void {
    if (this.pending?.sent) return
    const pending = this.pending; this.pending = undefined
    this.closeIdle()
    pending?.reject(error)
  }

  closeIdle(): void {
    if (this.pending || this.closed) return
    this.closed = true
    clearTimeout(this.startup); clearTimeout(this.idle)
    this.server.close()
    for (const socket of this.sockets) socket.destroy()
    this.worker?.unref()
  }
}
let owner: NativeOwner | undefined
export function runOwnedTransfer(command: TransferCommand, onFault: Pending['onFault'] = () => {}): Promise<TransferReply> {
  if (!owner || owner.closed) owner = new NativeOwner()
  return owner.run(command,onFault)
}
export function closeIdleTransferOwner(): void { owner?.closeIdle() }
export function retryTransferOwnerVerification(): Promise<boolean> { return owner?.verifyTermination() ?? Promise.resolve(false) }
