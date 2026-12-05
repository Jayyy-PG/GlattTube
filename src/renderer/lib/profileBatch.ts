import type { SessionApi } from '@shared/types'

export interface ProfileBatchResult<R> {
  /** Results of the steps that ran, in order. */
  results: R[]
  /** True if the batch stopped early because the profile context changed or a step was refused. */
  aborted: boolean
}

/**
 * Run a multi-item action (one IPC call per selected item) strictly inside
 * the profile context that was current when the user started it. Before each
 * step the context is re-checked synchronously right before the call: once a
 * profile switch starts (context cleared) or finishes (context = another
 * profile), the remaining items are NOT sent — they would otherwise reach the
 * new profile, where the same id can name the same file. The main process
 * enforces the same rule independently (src/main/ipc/bound.ts); a refusal
 * from there (a thrown step) also ends the batch.
 */
export async function runInProfile<R>(
  ids: readonly string[],
  step: (id: string) => Promise<R>,
  session: Pick<SessionApi, 'current'> & Partial<Pick<SessionApi, 'capture' | 'isCurrent'>> = window.api.session
): Promise<ProfileBatchResult<R>> {
  const token = session.capture?.()
  const context = session.current()
  const results: R[] = []
  if (!context) return { results, aborted: ids.length > 0 }
  for (const id of ids) {
    if (session.current() !== context || (session.isCurrent && !session.isCurrent(token))) return { results, aborted: true }
    try {
      results.push(await step(id))
    } catch {
      return { results, aborted: true }
    }
  }
  return { results, aborted: false }
}
