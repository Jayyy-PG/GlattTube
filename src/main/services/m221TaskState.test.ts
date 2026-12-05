import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyTaskCounts } from '../../shared/tasks'

let s: typeof import('./profileSession')
const gate = () => { let open!: () => void; const promise = new Promise<void>(r => { open = r }); return { open, promise } }
beforeEach(async () => {
  vi.resetModules(); s = await import('./profileSession')
  s.bindProfileSession({ activeProfileId: () => 'A', currentDbFile: () => 'A.db' })
})

describe('M2.2.1 B1 completion-ordered history', () => {
  it.each(['failed', 'partial', 'cancelled'] as const)('retains a late %s after 32 newer completions', async state => {
    const held = gate()
    const late = s.runProfileOperation('import', 'A', async op => {
      await held.promise
      if (state === 'failed') throw new Error('late failure')
      if (state === 'partial') return { partial: true }
      op.token.cancelled = true
    }).catch(() => undefined)
    const id = s.taskSnapshot('A').tasks[0].id
    try {
      for (let n = 0; n < 32; n++) await s.runProfileOperation('export', 'A', async () => undefined)
      expect(s.taskSnapshot('A', 0, 50).total).toBe(33)
      expect(s.listOperations()).toHaveLength(1)
    } finally { held.open(); await late }
    const snapshot = s.taskSnapshot('A', 0, 50)
    expect(snapshot.total).toBe(32)
    expect(snapshot.tasks[0]).toMatchObject({ id, state })
    expect(snapshot.summary.attention).toBe(state === 'cancelled' ? 0 : 1)
  })

  it('orders equal-clock terminal transitions deterministically, including stopped watchers and profiles', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const watcher = s.createWatcherTask('A', 'live'), held = gate()
      const late = s.runProfileOperation('export', 'A', () => held.promise)
      const lateId = s.taskSnapshot('A').tasks.find(t => t.kind === 'export')!.id
      for (let n = 0; n < 40; n++) await s.runProfileOperation('export', 'A', async () => undefined)
      held.open(); await late
      await s.stopWatcherTask(watcher)
      const a = s.taskSnapshot('A', 0, 50)
      expect(a.tasks[0].watcher).toBeDefined(); expect(a.tasks[1].id).toBe(lateId)
      expect(a.total).toBe(32)
      expect(s.taskSnapshot('B').tasks).toEqual([])
      expect(s.listOperations()).toEqual([])
    } finally { clock.mockRestore() }
  })
  it('retains the last 32 simultaneous settlements even when their start order is reversed', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const gates = Array.from({ length: 44 }, gate)
      const jobs = gates.map(held => s.runProfileOperation('export', 'A', () => held.promise))
      const oldest = s.taskSnapshot('A', 0, 50).tasks.at(-1)!.id
      expect(s.taskSnapshot('A', 0, 50).total).toBe(44)
      for (const held of [...gates].reverse()) held.open()
      await Promise.all(jobs)
      const final = s.taskSnapshot('A', 0, 50)
      expect(final.total).toBe(32); expect(final.tasks[0].id).toBe(oldest)
      expect(s.listOperations()).toEqual([])
    } finally { clock.mockRestore() }
  })

  it('cannot overwrite a failed child with concurrent watcher cleanup or duplicate terminal stops', async () => {
    const id = s.createWatcherTask('A', 'live'), worker = gate()
    await s.runProfileOperation('watcher', 'A', async op => {
      s.updateTaskProgress(op.id, { phase: 'reconcile', done: 0, total: null,
        counts: { ...emptyTaskCounts(), databaseErrors: 1, roots: 1, rootsCompleted: 0 } })
      throw new Error('actual failed reconciliation')
    }, { parentTaskId: id }).catch(() => {})
    const stop = s.stopWatcherTask(id, worker.promise)
    expect(s.stopWatcherTask(id)).toBe(stop)
    s.updateWatcherTask(id, { state: 'idle', watcher: { mode: 'live', registration: 'ready', reconciliation: 'complete', retriesExhausted: false } })
    worker.open(); await stop
    expect(s.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'failed', counts: { databaseErrors: 1 }, result: { allRootsProcessed: false } })
    const revision = s.taskSnapshot('A').tasks[0].revision
    await s.stopWatcherTask(id)
    expect(s.taskSnapshot('A').tasks[0].revision).toBe(revision)
  })
})

describe('M2.2.1 structured transfer outcomes', () => {
  it('keeps a fully completed final transfer successful despite an overlapping cancellation request', async () => {
    await s.runProfileOperation('export', 'A', async op => {
      op.token.cancelled = true
      return { total: 1, moved: 1, copied: 0, partial: 0, failed: 0 }
    }, { cancellable: true })
    expect(s.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'completed', cancelRequested: true, result: { cancelled: false, moved: 1, failed: 0 } })
  })
  it.each([
    { moved: 0, copied: 0, partial: 0, failed: 2, cancel: true, want: 'cancelled' },
    { moved: 1, copied: 0, partial: 0, failed: 1, cancel: true, want: 'partial' },
    { moved: 3, copied: 0, partial: 0, failed: 1, cancel: true, want: 'partial' },
    { moved: 1, copied: 0, partial: 0, failed: 1, cancel: false, want: 'partial' },
    { moved: 0, copied: 2, partial: 0, failed: 1, cancel: true, want: 'partial' },
    { moved: 0, copied: 0, partial: 1, failed: 0, cancel: true, want: 'partial' },
    { moved: 0, copied: 0, partial: 0, failed: 2, cancel: false, want: 'failed' },
  ])('reports $want for moved=$moved copied=$copied partial=$partial failed=$failed cancel=$cancel', async ({ cancel, want, ...result }) => {
    await s.runProfileOperation('export', 'A', async op => { op.token.cancelled = cancel; return result }, { cancellable: true })
    expect(s.taskSnapshot('A').tasks[0]).toMatchObject({ state: want, result: { ...result, cancelled: cancel } })
  })
  it('keeps cancellation pending until a non-interruptible transfer returns its confirmed result', async () => {
    const held = gate()
    const job = s.runProfileOperation('export', 'A', async () => { await held.promise; return { moved: 1, failed: 0, copied: 0, partial: 0 } }, { cancellable: true })
    const id = s.taskSnapshot('A').tasks[0].id
    try {
      expect(s.cancelTask('A', id)).toBe(true)
      expect(s.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'running', cancelRequested: true })
    } finally { held.open(); await job }
    expect(s.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'partial', result: { cancelled: true, moved: 1, failed: 0 } })
  })
})
