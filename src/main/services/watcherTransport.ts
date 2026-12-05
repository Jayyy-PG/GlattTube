/// <reference types="electron-vite/node" />
import { EventEmitter } from 'events'
import type { Worker } from 'worker_threads'
import createWorker from './watcherWorker?nodeWorker'
import type { WatchMessage } from './watcherProtocol'

let serial = 0
let shutdown: Promise<unknown> = Promise.resolve()
let liveWorkers = 0
export function watcherWorkerCount(): number { return liveWorkers }

/** One worker and one acknowledged batch; no DB or Electron APIs in the worker. */
export class WatcherTransport extends EventEmitter {
  status: 'starting' | 'ready' | 'stopped' | 'failed' = 'starting'
  /** Registration readiness is independent from a successful recovery snapshot. */
  reconciliation: 'pending' | 'running' | 'complete' | 'degraded' | 'cancelled' | 'stopped' = 'pending'
  recoveryPasses = 0
  recoveryStartedAt = 0
  queuePeak = 0
  private worker: Worker | null = null
  private closed = false
  private retry: NodeJS.Timeout | null = null
  private attempts = 0
  private closing: Promise<void> | null = null
  private recovery: NodeJS.Timeout | null = null
  private recoveryRun: Promise<void> | null = null
  private requested = 0
  private completed = 0
  private recoveryFailures = 0
  private recoveryRequested = false
  private recoveryPaused = false
  get retriesExhausted(): boolean { return this.attempts > 3 || this.recoveryFailures > 3 }
  /** Stop automatic recovery after user cancellation; settlement owns the acknowledgement. */
  cancelReconciliation(): void {
    this.recoveryPaused = true
    if (this.recovery) { clearTimeout(this.recovery); this.recovery = null }
  }
  constructor(private readonly roots: string[]) {
    super()
    void shutdown.then(() => this.start())
  }
  private start(): void {
    if (this.closed) return
    const id = ++serial
    let worker: Worker
    try { worker = createWorker({ workerData: { roots: this.roots, id } }) }
    catch (error) { this.failed(error); return }
    this.worker = worker; liveWorkers++
    let failure: string | null = null
    worker.on('error', e => { failure = e.message; this.emit('error', e) })
    worker.on('exit', code => {
      liveWorkers--
      if (this.worker === worker) this.worker = null
      if (this.closed) return
      this.failed(new Error(failure ?? `Watcher worker exited (${code})`))
    })
    worker.on('message', (message: WatchMessage) => {
      if (this.closed || this.worker !== worker || message.id !== id) return
      if (message.type === 'error') this.emit('error', Object.assign(new Error(message.message), { code: message.code, path: message.path }))
      if (message.type === 'ready') {
        this.status = 'ready'; this.emit('ready'); this.emit('state')
        // Every registration has a discovery gap, including the first one.
        this.requestReconciliation(this.completed ? 'recovery' : 'add-only')
      }
      if (message.type === 'batch') {
        this.queuePeak = Math.max(this.queuePeak, message.queuePeak)
        void (async () => {
          if (message.reconcile) this.requestReconciliation()
          for (const event of message.events) {
            if (this.closed || this.worker !== worker) break
            await this.deliver(event.kind, event.path)
            await new Promise<void>(resolve => setImmediate(resolve))
          }
        })().catch(e => { this.emit('error', e); this.requestReconciliation() }).finally(() => {
          if (!this.closed && this.worker === worker) worker.postMessage({ type: 'ack', id })
        })
      }
    })
  }
  private failed(error: unknown): void {
    this.status = 'failed'; this.reconciliation = this.recoveryFailures > 3 ? 'degraded' : 'pending'; this.emit('error', error)
    if (++this.attempts <= 3) {
      this.retry = setTimeout(() => { this.retry = null; this.status = 'starting'; this.emit('state'); this.start() }, 500 * this.attempts)
    }
    this.emit('state')
  }
  requestReconciliation(mode: 'add-only' | 'recovery' = 'recovery'): void {
    if (this.closed) return
    this.requested++
    this.recoveryRequested ||= mode === 'recovery'
    this.pumpRecovery()
  }
  private pumpRecovery(): void {
    if (this.closed || this.recoveryPaused || this.status !== 'ready' || this.recoveryRun || this.recovery || this.recoveryFailures > 3) return
    this.recoveryRun = (async () => {
      while (!this.closed && !this.recoveryPaused && this.status === 'ready' && this.completed < this.requested) {
        const revision = this.requested
        const mode = this.recoveryRequested ? 'recovery' : 'add-only'
        this.recoveryRequested = false
        this.reconciliation = 'running'; this.recoveryPasses++
        this.recoveryStartedAt = Date.now()
        this.emit('state')
        try {
          await this.deliver('reconcile', mode)
          if (this.closed) return
          if (this.recoveryPaused) { this.reconciliation = 'cancelled'; this.emit('state'); return }
          // A request arriving during this snapshot remains pending for another pass.
          this.completed = revision; this.recoveryFailures = 0
        } catch (error) {
          if (this.closed) return
          if (this.recoveryPaused) { this.reconciliation = 'cancelled'; this.emit('state'); return }
          this.recoveryRequested ||= mode === 'recovery'
          this.reconciliation = 'degraded'; this.emit('error', error)
          if (++this.recoveryFailures <= 3) this.recovery = setTimeout(() => {
            this.recovery = null; this.pumpRecovery()
          }, 500 * 2 ** (this.recoveryFailures - 1))
          this.emit('state')
          return
        }
      }
      if (!this.closed) {
        this.reconciliation = this.status === 'ready' && this.completed === this.requested ? 'complete' : 'pending'
        this.emit('state')
      }
    })().finally(() => {
      this.recoveryRun = null
      if (!this.closed && this.completed < this.requested) this.pumpRecovery()
    })
  }
  private async deliver(kind: string, path?: string): Promise<void> {
    if (this.closed) return
    for (const listener of this.listeners(kind)) await listener(path)
  }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true; this.status = 'stopped'; this.reconciliation = 'stopped'
    this.emit('state')
    if (this.retry) clearTimeout(this.retry)
    if (this.recovery) clearTimeout(this.recovery)
    const worker = this.worker
    this.closing = worker ? new Promise<void>(resolve => {
      // Termination is asynchronous and also interrupts expensive initialization.
      const timer = setTimeout(() => { void worker.terminate() }, 1000)
      worker.once('exit', () => { clearTimeout(timer); resolve() })
      worker.postMessage({ type: 'stop' })
    }) : Promise.resolve()
    this.closing = Promise.all([shutdown, this.closing]).then(() => undefined)
    shutdown = this.closing
    return this.closing
  }
}
export function createWatcher(roots: string[]): WatcherTransport { return new WatcherTransport(roots) }
