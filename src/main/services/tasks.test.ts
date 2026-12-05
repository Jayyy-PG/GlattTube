import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as session from './profileSession'

function gate() { let open!: () => void; const promise = new Promise<void>(r => { open = r }); return { open, promise } }
let profile = 'A'
beforeEach(() => { profile = 'A'; session.bindProfileSession({ activeProfileId: () => profile, currentDbFile: () => `${profile}.db` }) })
afterEach(async () => { vi.useRealTimers(); expect((await session.waitForOperations(1000)).settled).toBe(true) })

describe('M2.2 Main-owned tasks', () => {
  it('publishes exhausted transfer verification without releasing the operation', async () => {
    const held = gate()
    const job = session.runProfileOperation('fileop', 'A', async op => {
      session.reportTransferFault(op.id, { id: 'native-exhausted', state: 'unresolved', detail: 'Unavailable evidence', attempts: 3, retryable: false })
      await held.promise
      return { ok: false, partial: true }
    })
    try {
      const task = session.taskSnapshot('A').tasks.find(t => t.transfer?.id === 'native-exhausted')!
      expect(task).toMatchObject({ state: 'waiting', cancellable: false, transfer: { attempts: 3, retryable: false } })
      expect(task.issues[0].action).toContain('Prüfungen ausgeschöpft')
      expect(task.issues[0].action).not.toContain('wählen')
      expect((await session.waitForOperations(10)).settled).toBe(false)
    } finally { held.open(); await job }
  })
  it('retains the real operation start when a normally hidden watcher failure becomes visible', async () => {
    let clock = 1000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      await expect(session.runProfileOperation('watcher', 'A', async () => { clock = 3000; throw new Error('fixture watcher write') })).rejects.toThrow('fixture watcher write')
      const task = session.taskSnapshot('A').tasks.find(t => t.kind === 'watcher' && t.state === 'failed')!
      expect(task.startedAt).toBe(1000); expect(task.result?.durationMs).toBe(2000)
    } finally { now.mockRestore() }
  })
  it('starts a new watcher pass with fresh phase counters and no previous completion result', async () => {
    const id = session.createWatcherTask('A', 'live')
    try {
      session.updateWatcherTask(id, { state: 'idle', watcher: { mode: 'live', registration: 'ready', reconciliation: 'complete', retriesExhausted: false, pass: 1 } })
      expect(session.taskSnapshot('A').tasks[0].result).toBeDefined()
      session.updateWatcherTask(id, { state: 'running', watcher: { mode: 'live', registration: 'ready', reconciliation: 'running', retriesExhausted: false, pass: 2, passStartedAt: Date.now() } })
      expect(session.taskSnapshot('A').tasks[0].result).toBeUndefined()
    } finally { await session.stopWatcherTask(id) }
  })
  it('preserves partial and failed resolved operation results instead of claiming success', async () => {
    await session.runProfileOperation('fileop', 'A', async () => ({ ok: false, error: 'fixture access failure' }))
    expect(session.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'failed', issues: [{ count: 1 }] })
    await session.runProfileOperation('fileop', 'A', async () => ({ ok: true, partial: true, error: 'fixture retained copy' }))
    expect(session.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'partial', issues: [{ count: 1 }] })
    await session.runProfileOperation('trim', 'A', async () => ({ success: false, error: 'fixture rejected trim' }))
    expect(session.taskSnapshot('A').tasks[0]).toMatchObject({ state: 'failed', issues: [{ count: 1 }] })
  })
  it('exposes the latest failed operation ahead of a healthy idle watcher', async () => {
    const id = session.createWatcherTask('A', 'live')
    try {
      session.updateWatcherTask(id, { state: 'idle', watcher: { mode: 'live', registration: 'ready', reconciliation: 'complete', retriesExhausted: false } })
      await session.runProfileOperation('fileop', 'A', async () => ({ ok: false, error: 'fixture' }))
      expect(session.taskSnapshot('A').summary.label).toBe('Fehler')
    } finally { await session.stopWatcherTask(id) }
  })
  it('clamps a history page after its tasks have been evicted', async () => {
    await session.runProfileOperation('export', 'A', async () => undefined)
    const snapshot = session.taskSnapshot('A', 10000, 32)
    expect(snapshot.offset).toBeLessThan(10000)
    expect(snapshot.tasks.length).toBeGreaterThan(0)
  })
  it('does not finish a watcher monitor until its worker shutdown and real child operation settle', async () => {
    const id = session.createWatcherTask('A', 'live'), held = gate(), worker = gate()
    const job = session.runProfileOperation('watcher', 'A', () => held.promise, { cancellable: true, parentTaskId: id })
    const closing = session.stopWatcherTask(id, worker.promise)
    try {
      expect(session.taskSnapshot('A').tasks.find(t => t.watcher && !t.completedAt)?.state).toBe('waiting')
      held.open(); await job
      expect(session.taskSnapshot('A').tasks.find(t => t.watcher && !t.completedAt)).toBeTruthy()
    } finally { held.open(); worker.open(); await job; await closing }
    expect(session.taskSnapshot('A').tasks.find(t => t.watcher)?.completedAt).toBeDefined()
  })
  it('keeps two live tasks distinct and rejects cancellation by another profile', async () => {
    const held = gate()
    const a = session.runProfileOperation('import', 'A', () => held.promise, { cancellable: true })
    const b = session.runProfileOperation('rescan', 'A', () => held.promise, { cancellable: true })
    try {
      const tasks = session.taskSnapshot('A').tasks.filter(t => !t.completedAt)
      expect(tasks).toHaveLength(2); expect(tasks[0].id).not.toBe(tasks[1].id)
      expect(session.taskSnapshot('B').tasks).toEqual([])
      expect(session.cancelTask('B', tasks[0].id)).toBe(false)
      expect(session.cancelTask('A', tasks[0].id)).toBe(true)
      expect(session.taskSnapshot('A').tasks.find(t => t.id === tasks[0].id)).toMatchObject({ state: 'running', cancelRequested: true })
      expect(session.listOperations()).toHaveLength(2) // requested is not settled
    } finally { held.open(); await Promise.all([a, b]) }
    expect(session.taskSnapshot('A').tasks.some(t => t.state === 'cancelled')).toBe(true)
  })
  it('bounds retained terminal history without hiding live writers from profile switching', async () => {
    for (let i = 0; i < 90; i++) await session.runProfileOperation('export', 'A', async () => undefined)
    await Promise.resolve()
    const s = session.taskSnapshot('A', 0, 50)
    expect(s.tasks).toHaveLength(32); expect(s.total).toBe(32)
    expect(session.listOperations()).toEqual([])
    s.tasks[0].state = 'failed'
    expect(session.taskSnapshot('A').tasks[0].state).toBe('completed')
    expect(session.taskSnapshot('A', 0, 100000).tasks.length).toBeLessThanOrEqual(50)
  })
  it('globally coalesces concurrent progress and retains terminal state in the snapshot', async () => {
    vi.useFakeTimers()
    const send = vi.fn(), off = session.subscribeTaskChanges(send), held = gate()
    const jobs = Array.from({ length: 4 }, () => session.runProfileOperation('import', 'A', async op => {
      for (let n = 0; n < 10000; n++) session.updateTaskProgress(op.id, { phase: 'scan', done: n, total: null })
      await held.promise
    }, { cancellable: true }))
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200); expect(send).toHaveBeenCalledTimes(1)
    held.open(); await Promise.all(jobs); await vi.advanceTimersByTimeAsync(200)
    expect(send).toHaveBeenCalledTimes(2)
    const s = session.taskSnapshot('A'); expect(s.tasks.filter(t => t.kind === 'import').every(t => t.completedAt)).toBe(true)
    expect(send.mock.calls[1][0].sequence).toBe(s.sequence)
    off(); await vi.advanceTimersByTimeAsync(1000); expect(send).toHaveBeenCalledTimes(2)
  })
  it('exposes noncancellable work truthfully and never accepts a foreign session task ID', async () => {
    const held = gate(), job = session.runProfileOperation('fileop', 'A', () => held.promise)
    try {
      const task = session.taskSnapshot('A').tasks.find(t => !t.completedAt)!
      expect(task.cancellable).toBe(false); expect(task.cancelReason).toBeTruthy()
      expect(session.cancelTask('A', task.id)).toBe(false)
      expect(session.cancelTask('A', `other:${task.id}`)).toBe(false)
    } finally { held.open(); await job }
  })
})
