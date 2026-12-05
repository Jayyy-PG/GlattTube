import { runOwnedTransfer, closeIdleTransferOwner, retryTransferOwnerVerification } from './transferNativeOwner'
import { currentOperationId, reportTransferFault, operationHasTransferFault } from './profileSession'
import type { TransferProcessEvidence } from './transferProcessWait'

export interface TransferCommand {
  executable: string
  args: string[]
  input: string
  timeout: number
  maxBuffer: number
  /** The native helper registers its identity before receiving filesystem input. */
  gated?: boolean
}
export interface TransferReply {
  stdout: string
  stderr: string
  error?: string
  uncertain?: boolean
  dispatchMs: number
  executionMs: number
}

let active = false
interface Job { command: TransferCommand; operationId?: number; resolve: (reply: TransferReply) => void; reject: (error: Error) => void }
const queue: Job[] = []
const idle = new Set<() => void>()
let fault: { id:string; operationId?:number } | undefined
export const hasOutstandingTransfers = (): boolean => active || queue.length > 0
export class TransferFaultError extends Error {
  readonly code = 'TRANSFER_BLOCKED'
  constructor(readonly transferId: string) { super('Dateitransfer gesperrt: Der native Abschlussstatus wird geprüft. Bitte die Hintergrundaufgaben öffnen.'); this.name='TransferFaultError' }
}
export function assertTransferAdmission(): void {
  if(fault || operationHasTransferFault(currentOperationId())) throw new TransferFaultError(fault?.id ?? 'previous-transfer-fault')
}
export function retryTransferVerification(profileId:string, taskId:string): Promise<boolean> {
  if(!fault || !fault.operationId || !reportTransferFault(fault.operationId, undefined, {profileId,taskId})) return Promise.resolve(false)
  return retryTransferOwnerVerification()
}

/** Shutdown waits; it must never kill a worker supervising a destructive child. */
export function drainTransfers(): Promise<void> {
  if (!active && !queue.length) { closeIdleTransferOwner(); return Promise.resolve() }
  return new Promise(resolve => idle.add(resolve))
}

function next(): void {
  if (active) return
  const job = queue.shift()
  if (!job) {
    if (idle.size) closeIdleTransferOwner()
    for (const resolve of idle) resolve()
    idle.clear(); return
  }
  active = true
  // Owner receipt means native CLOSE. A lost launcher cannot release this slot.
  void runOwnedTransfer(job.command, (e: TransferProcessEvidence & {id:string}) => {
    fault ??= {id:e.id,operationId:job.operationId}
    reportTransferFault(job.operationId,e)
    // Every admitted caller receives a specific refusal; no queued job runs
    // after transport loss, even if native termination is later established.
    for(const queued of queue.splice(0)) {
      reportTransferFault(queued.operationId,{...e,state:'terminated',detail:'Queued transfer was not started because the active native transport failed.'})
      queued.reject(new TransferFaultError(e.id))
    }
  }).then(reply => {
    if(fault) fault = undefined // owner resolves only after safe termination evidence
    active = false
    job.resolve(reply)
    next()
  }, error => {
    // Rejection is only permitted before a native command was authorized.
    active = false
    job.reject(error)
    next()
  })
}

/** One native helper at a time, including its synchronous launch and close.
 * Queue overflow refuses BEFORE dispatch. Callers retain their identity handles
 * and profile operation through this promise; cancellation is between transfers.
 */
export function dispatchTransfer(command: TransferCommand): Promise<TransferReply> {
  try { assertTransferAdmission() } catch(e) { return Promise.reject(e) }
  if (queue.length >= 64) return Promise.reject(new Error('Native transfer queue full'))
  return new Promise((resolve, reject) => { queue.push({ command, operationId:currentOperationId(), resolve, reject }); next() })
}
