import { afterEach, describe, expect, it, vi } from 'vitest'
import { progressDelivery, withImportProgress } from './importProgress'
import type { ImportProgress } from '../../shared/types'
import type { ProfileOperation } from './profileSession'
afterEach(() => vi.useRealTimers())
const identity = { operationId: 7, context: { __profile: 'A', __generation: 2 } }
describe('bounded import progress', () => {
  it('retains the actual selected total instead of replacing it with discovered media', () => {
    const events: ImportProgress[] = [], delivery = progressDelivery(p => events.push(p), identity)
    delivery.update({ phase: 'import', done: 1, total: 3 })
    delivery.finish('completed')
    expect(events.at(-1)?.total).toBe(3)
  })
  it('retains immutable outcome counts across a phase update that has no new counters', () => {
    const events: ImportProgress[] = [], d = progressDelivery(p => events.push(p), identity)
    const counts = { discovered: 1, attempted: 1, imported: 0, indexed: 1, ignored: 0, duplicates: 0,
      skipped: 0, filesystemErrors: 0, databaseErrors: 0 }
    d.update({ phase: 'scan', done: 1, processed: 1, total: null, counts })
    counts.indexed = 999
    d.update({ phase: 'reconcile', done: 1, total: null })
    d.finish('completed')
    expect(events.at(-1)).toMatchObject({ phase: 'reconcile', processed: 1, counts: { indexed: 1, discovered: 1 } })
  })
  it('coalesces 20,000 events over ten seconds into at most 52 accurate snapshots', () => {
    vi.useFakeTimers()
    const events: ImportProgress[] = [], delivery = progressDelivery(p => events.push(p), identity)
    for (let i = 1; i <= 20000; i++) {
      delivery.update({ phase: 'scan', done: i, total: null })
      if (i % 20 === 0) vi.advanceTimersByTime(10)
    }
    delivery.finish('completed')
    expect(events.length).toBeLessThanOrEqual(52)
    expect(events.at(-1)).toEqual({ phase: 'scan', done: 20000, total: null, status: 'completed', ...identity })
    expect(events.slice(0, -1).every(p => p.total === null)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each(['completed', 'cancelled', 'failed', 'partial'] as const)('flushes %s immediately and never emits after cleanup', status => {
    vi.useFakeTimers()
    const send = vi.fn(), delivery = progressDelivery(send, identity)
    delivery.update({ phase: 'scan', done: 1, total: null })
    delivery.update({ phase: 'scan', done: 29, total: null })
    delivery.finish(status)
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ done: 29, status, total: null })
    delivery.update({ phase: 'scan', done: 100, total: null }); delivery.finish(status)
    vi.advanceTimersByTime(1000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('flushes a phase change and cancels a pending timer on disposal', () => {
    vi.useFakeTimers(); const send = vi.fn(), d = progressDelivery(send, identity)
    d.update({ phase: 'scan', done: 4, total: null })
    d.update({ phase: 'import', done: 4, total: 10 })
    expect(send).toHaveBeenCalledTimes(2)
    d.update({ phase: 'import', done: 8, total: 10 }); d.dispose(); vi.runAllTimers()
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('preserves independent operation identities during overlap', () => {
    const send = vi.fn(), a = progressDelivery(send, identity), b = progressDelivery(send, { ...identity, operationId: 8 })
    a.update({ phase: 'scan', done: 100, total: null }); b.update({ phase: 'scan', done: 2, total: null })
    b.finish('completed'); a.finish('cancelled')
    expect(send.mock.calls.map(([p]) => [p.operationId, p.done])).toEqual([[7, 100], [8, 2], [8, 2], [7, 100]])
  })
  it('classifies thrown failures and cancellation without swallowing the error', async () => {
    const op = { id: 9, profileId: 'A', isStale: () => false } as ProfileOperation
    const send = vi.fn()
    await expect(withImportProgress(op, send, async update => {
      update({ phase: 'scan', done: 13, total: null }); throw new Error('write failed')
    })).rejects.toThrow('write failed')
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ done: 13, status: 'failed', operationId: 9, context: { __profile: 'A' } })
    await withImportProgress({ ...op, isStale: () => true }, send, async () => undefined)
    expect(send.mock.calls.at(-1)?.[0].status).toBe('cancelled')
  })
})
