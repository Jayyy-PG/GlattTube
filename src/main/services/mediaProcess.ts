import { launchMediaProcess, closeIdleMediaOwners, type MediaProcessResult, type MediaProcessOptions } from './mediaSupervisor'
export type { MediaProcessResult } from './mediaSupervisor'
const failed = (): MediaProcessResult => ({ code: null, stderr: '', cancelled: true, dispatchMs: 0, elapsedMs: 0 })
interface Job { bin: string; args: string[]; timeoutMs: number; options:MediaProcessOptions; signal?: AbortSignal; resolve: (r: MediaProcessResult) => void; queuedAbort: () => void; timer?:NodeJS.Timeout }
let active = 0
let stopping = false
let lost = false
const cancellations = new Set<() => void>()
const outstanding = new Set<Promise<MediaProcessResult>>()
const queue: Job[] = []

export async function stopMediaProcesses(): Promise<void> {
  stopping = true
  for (const job of queue.splice(0)) {
    job.signal?.removeEventListener('abort', job.queuedAbort)
    clearTimeout(job.timer)
    job.resolve(failed())
  }
  for (const cancel of cancellations) cancel()
  await Promise.allSettled([...outstanding])
  closeIdleMediaOwners()
}

function pump(): void {
  while (active < 4 && queue.length) {
    const job = queue.shift()!
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.queuedAbort)
    if (lost || job.signal?.aborted) { job.resolve(failed()); continue }
    const run = launchMediaProcess(job.bin, job.args, job.timeoutMs,job.options)
    active++
    const cancel = run.cancel
    cancellations.add(cancel)
    job.signal?.addEventListener('abort', cancel, { once: true })
    void run.promise.catch(() => ({ ...failed(), closed: false })).then(reply => {
      job.signal?.removeEventListener('abort', cancel)
      cancellations.delete(cancel)
      if (reply.closed === false) lost = true
      active--
      job.resolve(reply)
      pump()
    })
  }
}

/** Read-only media decoding/probing; bounded globally, retained through CLOSE.
 * Never use this pool for destructive transfers (their supervisor fails closed).
 */
export function runMediaProcess(bin: string, args: string[], timeoutMs: number, signal?: AbortSignal,options:MediaProcessOptions={}): Promise<MediaProcessResult> {
  if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>3600000) return Promise.resolve(failed())
  if (stopping || lost || signal?.aborted || queue.length >= 128) return Promise.resolve(failed())
  const result = new Promise<MediaProcessResult>(resolve => {
    const job: Job = { bin, args, timeoutMs, signal, options, resolve, queuedAbort: () => {
      const index = queue.indexOf(job)
      if (index < 0) return
      queue.splice(index, 1)
      clearTimeout(job.timer);signal?.removeEventListener('abort',job.queuedAbort)
      resolve(failed())
    } }
    signal?.addEventListener('abort', job.queuedAbort, { once: true })
    queue.push(job)
    job.timer=setTimeout(job.queuedAbort,Math.min(timeoutMs,30000))
    pump()
  })
  outstanding.add(result)
  void result.finally(() => outstanding.delete(result))
  return result
}
