import type { ImportProgress } from '../../shared/types'
import { currentActionGeneration, updateTaskProgress, type ProfileOperation } from './profileSession'

/** One latest snapshot, one timer. Phase/terminal events bypass the 5 Hz cadence. */
export function progressDelivery(send: (p: ImportProgress) => void, identity: Pick<ImportProgress, 'operationId' | 'context'>) {
  let latest: ImportProgress = { phase: 'scan', done: 0, processed: 0, total: null }
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false, sent = false
  const flush = (): void => {
    clearTimeout(timer); timer = undefined
    if (!closed) { send({ ...latest, status: 'running', ...identity }); sent = true }
  }
  return {
    update(p: ImportProgress): void {
      if (closed) return
      const phaseChanged = latest.phase !== p.phase
      latest = { ...p, processed: p.processed ?? (latest.counts ? latest.processed : undefined),
        counts: p.counts ? { ...p.counts } : latest.counts, error: p.error ?? latest.error,
        ...(p.issues || latest.issues ? { issues: (p.issues ?? latest.issues)!.map(issue => ({ ...issue })) } : {}) }
      if (!sent || phaseChanged) flush()
      else timer ??= setTimeout(flush, 200)
    },
    finish(status: NonNullable<ImportProgress['status']>): void {
      if (closed) return
      clearTimeout(timer); timer = undefined; closed = true
      send({ ...latest, ...identity, status })
    },
    dispose(): void { closed = true; clearTimeout(timer); timer = undefined }
  }
}

/** Captures profile/generation before the operation's first asynchronous step. */
export async function withImportProgress<T>(op: ProfileOperation, send: ((p: ImportProgress) => void) | undefined,
  work: (update: (p: ImportProgress) => void) => Promise<T>): Promise<T> {
  const delivery = progressDelivery(p => { updateTaskProgress(op.id, p); send?.(p) }, {
    operationId: op.id, context: { __profile: op.profileId, __generation: currentActionGeneration() }
  })
  delivery.update({ phase: 'scan', done: 0, processed: 0, total: null })
  try {
    const result = await work(delivery.update)
    const outcome = result as { cancelled?: boolean; skipped?: number; incompleteRoots?: number } | undefined
    delivery.finish(op.isStale() || outcome?.cancelled ? 'cancelled' : outcome?.skipped || outcome?.incompleteRoots ? 'partial' : 'completed')
    return result
  } catch (error) {
    delivery.finish(op.isStale() ? 'cancelled' : 'failed')
    throw error
  } finally { delivery.dispose() }
}
