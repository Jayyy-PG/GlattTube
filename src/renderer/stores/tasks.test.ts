import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectTasks, useTasks } from './tasks'
import type { ProfileActionApi } from '@shared/types'
import type { TaskChange, TaskSnapshot } from '@shared/tasks'
const cleanups: (() => void)[] = []
afterEach(() => { cleanups.splice(0).forEach(off => off()); vi.useRealTimers() })
const snapshot = (sequence: number): TaskSnapshot => ({ sessionId: 'main', sequence, context: { __profile: 'A', __generation: 0 },
  tasks: [], total: 0, offset: 0, summary: { label: 'Bereit', busy: false, active: 0, attention: 0, rescanning: false } })
function setup() {
  let changed!: (c: TaskChange) => void, current = true
  const off = vi.fn(), read = vi.fn(async () => snapshot(1))
  const api = { isCurrent: () => current, tasks: { snapshot: read, onChanged: (fn: typeof changed) => { changed = fn; return off } } } as unknown as ProfileActionApi
  const connect = () => { const close = connectTasks(api); cleanups.push(close); return close }
  return { read, off, connect, invalidate: () => { current = false }, fire: (sequence: number, sessionId = 'main') => changed({ sequence, sessionId }) }
}
const tick = async () => { for (let n = 0; n < 10; n++) await Promise.resolve() }
describe('M2.2 task snapshot subscriptions', () => {
  it('recovers initial state on remount and disposes only its own listeners', async () => {
    const t = setup(), old = t.connect(); await tick()
    expect(useTasks.getState().snapshot?.sequence).toBe(1)
    old(); t.read.mockResolvedValue(snapshot(2)); t.connect(); old(); await tick()
    expect(useTasks.getState().snapshot?.sequence).toBe(2); expect(t.off).toHaveBeenCalledTimes(1)
  })
  it('allows one in-flight fetch and coalesces many changes into one follow-up', async () => {
    const t = setup(); let finish!: (s: TaskSnapshot) => void
    t.read.mockImplementationOnce(() => new Promise(r => { finish = r })); t.connect()
    for (let n = 2; n <= 1000; n++) t.fire(n)
    expect(t.read).toHaveBeenCalledTimes(1)
    t.read.mockResolvedValue(snapshot(1000)); finish(snapshot(1)); await tick()
    expect(t.read).toHaveBeenCalledTimes(2); expect(useTasks.getState().snapshot?.sequence).toBe(1000)
    t.fire(1); t.fire(2000, 'old-main'); await tick(); expect(t.read).toHaveBeenCalledTimes(2)
  })
  it('discards a delayed snapshot after profile switch and cleanup', async () => {
    const t = setup(); let finish!: (s: TaskSnapshot) => void
    t.read.mockImplementationOnce(() => new Promise(r => { finish = r })); const off = t.connect()
    t.invalidate(); off(); finish(snapshot(99)); await tick()
    expect(useTasks.getState().snapshot).toBeNull(); expect(t.off).toHaveBeenCalledTimes(1)
  })
  it('rejects stale snapshots without starting an endless refetch loop', async () => {
    const t = setup(); let finish!: (s: TaskSnapshot) => void, reads = 0
    t.read.mockImplementationOnce(() => new Promise(r => { finish = r }))
    t.connect(); t.fire(2)
    t.read.mockImplementation(async () => { if (++reads > 3) throw new Error('fixture guards an infinite stale loop'); return snapshot(1) })
    finish(snapshot(1)); await tick(); await tick()
    expect(reads).toBe(1); expect(useTasks.getState().snapshot).toBeNull()
  })
})

describe('lost scan completion recovery', () => {
  it('recovers a lost terminal event and stops reading once no finite scan remains', async () => {
    vi.useFakeTimers()
    const t = setup(), running = snapshot(1); running.summary.rescanning = true
    t.read.mockResolvedValueOnce(running); const off = t.connect(); await tick()
    t.read.mockResolvedValue(snapshot(2))
    await vi.advanceTimersByTimeAsync(5000)
    expect(useTasks.getState().snapshot?.summary.rescanning).toBe(false)
    expect(t.read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(20000)
    expect(t.read).toHaveBeenCalledTimes(2)
    off(); await vi.advanceTimersByTimeAsync(5000)
    expect(t.read).toHaveBeenCalledTimes(2)
  })
})
