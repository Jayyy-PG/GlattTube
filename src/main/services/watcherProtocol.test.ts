import { describe, expect, it } from 'vitest'
import { WatchQueue } from './watcherProtocol'
describe('watcher bounded protocol', () => {
  it('coalesces repeated path events to the final filesystem state', () => {
    const q = new WatchQueue()
    for (let i = 0; i < 20000; i++) q.push({ kind: i % 2 ? 'add' : 'unlink', path: 'same' })
    expect(q.take()).toEqual({ reconcile: false, events: [{ kind: 'add', path: 'same' }] })
    expect(q.take()).toBeNull()
  })
  it('replaces overflowing bursts with explicit reconciliation, then resumes', () => {
    const q = new WatchQueue()
    for (let i = 0; i < 20000; i++) q.push({ kind: 'add', path: String(i) })
    expect(q.take()).toEqual({ reconcile: true, events: [] })
    expect(q.take()).toBeNull()
    q.push({ kind: 'unlink', path: 'later' })
    expect(q.take()?.events).toEqual([{ kind: 'unlink', path: 'later' }])
  })
  it('bounds each message independently from the queue', () => {
    const q = new WatchQueue()
    for (let i = 0; i < 100; i++) q.push({ kind: 'add', path: String(i) })
    expect([q.take(), q.take(), q.take(), q.take()].map(b => b?.events.length)).toEqual([32, 32, 32, 4])
  })
})
