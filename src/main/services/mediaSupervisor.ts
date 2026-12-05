import { Worker } from 'worker_threads'
import { createServer, type Server, type Socket } from 'net'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { tmpdir } from 'os'
import { resolveMediaRunner } from './mediaBinaries'

export interface MediaProcessOptions { output?: string; publication?:string; cleanupOnFailure?:boolean; onStderr?: (text:string)=>void; onStdout?: (text:string)=>void }

export interface MediaProcessResult {
  code: number | null; stderr: string; cancelled: boolean; dispatchMs: number; elapsedMs: number
  /** False means native closure could not be established; retain partial output. */
  closed?: boolean
  stdout?: string
  timedOut?: boolean
  output?: {path:string;ino:string;dev:string}
  published?:boolean
  cleaned?:boolean
}
const failed = (closed = true): MediaProcessResult => ({ code: null, stderr: '', cancelled: true, dispatchMs: 0, elapsedMs: 0, closed })

// Reusable independent owner. Worker loss does not lose timeout/CLOSE ownership.
// Direct receipts replace per-decoder completion files; a missing receipt is
// uncertainty, never permission to remove a still-open partial output.
const supervisor = String.raw`
const net = require('net'), fs = require('fs'), { spawn } = require('child_process');
const { pipe, secret, runner } = JSON.parse(process.argv[1]);
const socket = net.connect(pipe);
socket.setEncoding('utf8'); // retain split multibyte characters across pipe chunks
let buffer = '', idle;
const children = new Map();
const startup = setTimeout(() => socket.destroy(), 15000);
socket.on('error', () => {});
socket.on('close', () => { clearTimeout(startup); clearTimeout(idle); for (const cancel of children.values()) cancel(); });
socket.on('connect', () => socket.write(JSON.stringify({ hello: secret })+'\n'));
socket.on('data', bytes => {
  buffer += bytes.toString(); let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    let job;
    try { job = JSON.parse(buffer.slice(0,end)); } catch { socket.destroy(); return; }
    buffer = buffer.slice(end+1);
    if (job.secret !== secret) { socket.destroy(); return; }
    if (job.cancel) { children.get(job.id)?.(); continue; }
    if (children.size >= 4 || children.has(job.id)) { socket.destroy(); return; }
    clearTimeout(startup); clearTimeout(idle);
    const started = performance.now(); let child, cancelled = false, stderr = '', stdout = '', dispatchMs = 0, fd, output, lastProgress = 0;
    const cancel = () => { cancelled = true; if(child?.stdin?.writable)child.stdin.write('cancel\n'); };
    const timer = setTimeout(cancel, job.timeoutMs);
    const hardStop = setTimeout(()=>child?.kill('SIGKILL'),job.timeoutMs+15000);
    const finish = () => {
      clearTimeout(hardStop);if(fd!==undefined)fs.closeSync(fd);
      clearTimeout(timer); children.delete(job.id);
      const receipt=stderr.match(new RegExp('GT_TREE_CLOSED:'+job.id+':(-?\\d+):([01]):([01])(?::([01]):([01]))?'));
      if(receipt?.[4]==='1'&&output)output.path=job.publication;
      if(receipt?.[5]==='1'&&receipt?.[4]!=='1')output=undefined;
      stderr=stderr.replace(new RegExp('GT_TREE_CLOSED:'+job.id+':[^\\r\\n]*(?:\\r?\\n)?'),'');
      socket.write(JSON.stringify({ id: job.id, code: receipt&&!cancelled&&receipt[2]!=='1'?Number(receipt[1]):null, stderr, stdout, output, published:receipt?.[4]==='1',cleaned:receipt?.[5]==='1',timedOut:receipt?.[3]==='1', cancelled:cancelled||receipt?.[2]==='1', dispatchMs, elapsedMs: performance.now()-started, closed: !!receipt })+'\n');
      if (!socket.destroyed && !children.size) idle = setTimeout(() => socket.end(), 5000);
    };
    const start = performance.now();
    try {
      if(job.output){fd=fs.openSync(job.output,'wx+');const st=fs.fstatSync(fd,{bigint:true});output={path:job.output,ino:String(st.ino),dev:String(st.dev)};}
      child = spawn(runner, [], { windowsHide: true, stdio: ['pipe',fd===undefined?'pipe':fd,'pipe'] });
      child.stdin.on('error',()=>{});child.stdin.write(JSON.stringify({bin:job.bin,args:job.args,timeoutMs:Math.ceil(job.timeoutMs),secret:job.id,output:job.output,publication:job.publication,cleanupOnFailure:job.cleanupOnFailure===true})+'\n');
    } catch (error) { stderr = error.message; clearTimeout(timer);clearTimeout(hardStop);if(fd!==undefined)fs.closeSync(fd);socket.write(JSON.stringify({id:job.id,code:null,stderr,stdout:'',cancelled:false,dispatchMs:0,elapsedMs:0,closed:true,output})+'\n');continue; }
    child.jobId = job.id; children.set(job.id, cancel); dispatchMs = performance.now()-start;
    const capture=(kind,data)=>{const text=data.toString();if(kind==='stderr')stderr=(stderr+text).slice(-65536);else stdout=(stdout+text).slice(-65536);if(job.progress&&Date.now()-lastProgress>=100){lastProgress=Date.now();socket.write(JSON.stringify({id:job.id,progress:kind,text:text.slice(-4096)})+'\n');}};
    child.stderr.setEncoding('utf8');child.stderr.on('data',data=>capture('stderr',data));
    child.stdout?.setEncoding('utf8');child.stdout?.on('data',data=>capture('stdout',data));
    child.on('error', error => { stderr += error.message; });
    child.once('close', finish);
  }
});
`
const launcher = String.raw`
const { parentPort, workerData: job } = require('worker_threads');
const { execFile } = require('child_process');
execFile(process.execPath, ['-e', job.supervisor, JSON.stringify(job.address)],
  { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }, () => parentPort.close());
`
interface Pending { id: string; bin: string; args: string[]; timeoutMs: number; options:MediaProcessOptions; sent: boolean; cancelled: boolean; receiptTimer?:NodeJS.Timeout; resolve: (r: MediaProcessResult) => void }
class DecoderOwner {
  closed = false
  private pending = new Map<string, Pending>()
  private connection?: Socket
  private worker?: Worker
  private idle?: NodeJS.Timeout
  private server: Server
  private startup: NodeJS.Timeout
  private secret = randomUUID()
  private sockets = new Set<Socket>()
  constructor() {
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\gt-media-${this.secret}` : join(tmpdir(), `gt-media-${this.secret}.sock`)
    this.server = createServer(socket => {
      socket.setEncoding('utf8')
      this.sockets.add(socket)
      let buffer = ''
      socket.on('error', () => {})
      socket.on('data', bytes => {
        buffer += bytes.toString()
        if (buffer.length > 524288) { socket.destroy(); return }
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          let value: Record<string, unknown>
          try { value = JSON.parse(buffer.slice(0,end)) } catch { socket.destroy(); return }
          buffer = buffer.slice(end+1)
          if (!value || typeof value !== 'object' || this.closed) { socket.destroy(); return }
          if (!this.connection) {
            if (value.hello !== this.secret) { socket.destroy(); return }
            this.connection = socket; clearTimeout(this.startup); this.server.close()
            for (const job of this.pending.values()) this.send(job)
          } else {
            const pending = typeof value.id === 'string' ? this.pending.get(value.id) : undefined
            if(socket===this.connection&&pending?.sent&&typeof value.text==='string'&&value.text.length<=4096){try{if(value.progress==='stderr')pending.options.onStderr?.(value.text);else if(value.progress==='stdout')pending.options.onStdout?.(value.text)}catch{/* progress observers cannot break process ownership */}continue}
            if (socket === this.connection && pending?.sent && typeof value.closed === 'boolean' &&
            typeof value.stderr === 'string' && typeof value.cancelled === 'boolean' && (value.code === null || typeof value.code === 'number') &&
              typeof value.dispatchMs === 'number' && typeof value.elapsedMs === 'number') {
              this.pending.delete(pending.id);clearTimeout(pending.receiptTimer)
              if (!this.pending.size) {
                socket.unref(); this.worker?.unref()
                this.idle = setTimeout(() => this.close(), 2000); this.idle.unref()
              }
              pending.resolve({ code: value.code as number | null, stderr: value.stderr, stdout:typeof value.stdout==='string'?value.stdout:undefined, cancelled: value.cancelled, timedOut:value.timedOut===true,output:value.output as MediaProcessResult['output'],published:value.published===true,cleaned:value.cleaned===true,
                dispatchMs: value.dispatchMs, elapsedMs: value.elapsedMs, closed: value.closed })
            }
          }
        }
      })
      socket.on('close', () => { this.sockets.delete(socket); if (socket === this.connection) this.fail() })
    })
    this.startup = setTimeout(() => this.fail(), 15000)
    this.server.on('error', () => this.fail())
    this.server.listen(pipe, () => {
      if (this.closed) return
      try {
        this.worker = new Worker(launcher, { eval: true, workerData: { supervisor, address: { pipe, secret: this.secret, runner:resolveMediaRunner() } } })
        this.worker.on('error', () => { if (!this.connection) this.fail() })
        this.worker.once('exit', () => { if (!this.connection) this.fail() })
      } catch { this.fail() }
    })
  }
  run(bin: string, args: string[], timeoutMs: number, options:MediaProcessOptions={}): { promise: Promise<MediaProcessResult>; cancel: () => void } {
    if (this.closed || this.pending.size >= 4) return { promise: Promise.resolve(failed()), cancel: () => {} }
    clearTimeout(this.idle)
    let pending: Pending
    const promise = new Promise<MediaProcessResult>(resolve => {
      pending = { id: randomUUID(), bin, args, timeoutMs, options, sent: false, cancelled: false, resolve }
      this.pending.set(pending.id, pending); this.send(pending)
    })
    return { promise, cancel: () => {
      if (!this.pending.has(pending.id)) return
      pending.cancelled = true
      if (pending.sent) this.connection?.write(JSON.stringify({ id: pending.id, cancel: true, secret: this.secret })+'\n')
      else { this.pending.delete(pending.id); pending.resolve(failed()); this.close() }
    } }
  }
  private send(job: Pending): void {
    const socket = this.connection
    if (!job || job.sent || !socket || this.closed) return
    if (socket.destroyed) { this.fail(); return }
    job.sent = true; socket.ref(); this.worker?.ref()
    // Bound the observer too: wrapper death/pipe loss is not proof of tree closure.
    job.receiptTimer=setTimeout(()=>this.fail(),job.timeoutMs+20000)
    socket.write(JSON.stringify({ id: job.id, bin: job.bin, args: job.args, timeoutMs: job.timeoutMs, output:job.options.output,publication:job.options.publication,cleanupOnFailure:job.options.cleanupOnFailure,progress:!!(job.options.onStderr||job.options.onStdout),secret: this.secret })+'\n')
  }
  private fail(): void {
    const jobs = [...this.pending.values()]; this.pending.clear()
    this.close()
    // Read-only decoder: poison admission in mediaProcess on an uncertain close.
    for (const job of jobs) {clearTimeout(job.receiptTimer);job.resolve(failed(!job.sent))}
  }
  close(): void {
    if (this.pending.size || this.closed) return
    this.closed = true; clearTimeout(this.startup); clearTimeout(this.idle)
    this.server.close(); for (const socket of this.sockets) socket.destroy()
    this.worker?.unref()
  }
}
let owner: DecoderOwner | undefined
export function launchMediaProcess(bin: string, args: string[], timeoutMs: number, options:MediaProcessOptions={}): { promise: Promise<MediaProcessResult>; cancel: () => void } {
  if (!owner || owner.closed) owner = new DecoderOwner()
  return owner.run(bin, args, timeoutMs,options)
}
export function closeIdleMediaOwners(): void { owner?.close() }
