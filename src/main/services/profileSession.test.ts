import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  bindProfileSession,
  currentEpoch,
  isStaleEpoch,
  listOperations,
  operationOutcome,
  performSwitch,
  runProfileOperation,
  switchProfile,
  waitForOperations,
  OperationRejectedError,
  StaleOperationError,
  type ProfileOperation,
  type SwitchSteps
} from './profileSession'

/** Fake app state: which profile/DB is "open", plus a log of switch side effects. */
function fakeApp(initial = 'A'): { state: { active: string; db: string }; log: string[]; steps: SwitchSteps } {
  const state = { active: initial, db: `${initial}.db` }
  const log: string[] = []
  bindProfileSession({ activeProfileId: () => state.active, currentDbFile: () => state.db })
  const steps: SwitchSteps = {
    stopWatcher: () => log.push('stopWatcher'),
    openDb: (id) => {
      log.push(`openDb:${id}`)
      state.db = `${id}.db`
    },
    persistActive: (id) => {
      log.push(`persist:${id}`)
      state.active = id
    },
    startWatcher: (id) => log.push(`startWatcher:${id}`)
  }
  return { state, log, steps }
}

/** A promise you can resolve from outside — makes races deterministic. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((r) => (open = r))
  return { promise, open }
}

/** A cooperative "scan": loops until cancelled or released, writing via assertWritable each step. */
function fakeScan(release: Promise<void>, writes: string[], label: string) {
  return async (op: ProfileOperation): Promise<string> => {
    let released = false
    void release.then(() => (released = true))
    while (!released && !op.token.cancelled) {
      await new Promise((r) => setTimeout(r, 2))
    }
    if (op.isStale()) return 'stopped'
    op.assertWritable()
    writes.push(label)
    return 'done'
  }
}

afterEach(async () => {
  vi.useRealTimers()
  // No test may leave a tracked operation behind for the next one.
  expect((await waitForOperations(2000)).settled).toBe(true)
})

describe('epoch', () => {
  it('advances when a switch starts, marking earlier captures stale', async () => {
    const { steps } = fakeApp('A')
    const e0 = currentEpoch()
    expect(isStaleEpoch(e0)).toBe(false)
    const r = await switchProfile('B', steps)
    expect(r.ok).toBe(true)
    expect(currentEpoch()).toBe(e0 + 1)
    expect(isStaleEpoch(e0)).toBe(true)
  })
})

describe('tracked operations', () => {
  beforeEach(() => {
    fakeApp('A')
  })

  it('tracks an operation while it runs and reports "completed"', async () => {
    const g = gate()
    const p = runProfileOperation('import', 'A', async () => {
      await g.promise
      return 42
    })
    const [info] = listOperations()
    expect(info).toMatchObject({ kind: 'import', profileId: 'A' })
    const outcome = operationOutcome(info.id)!
    g.open()
    expect(await p).toBe(42)
    expect(await outcome).toBe('completed')
    expect(listOperations()).toEqual([])
  })

  it('reports "failed" for a throwing operation and still untracks it', async () => {
    const p = runProfileOperation('import', 'A', async () => {
      throw new Error('disk exploded')
    })
    const outcome = operationOutcome(listOperations()[0].id)!
    await expect(p).rejects.toThrow('disk exploded')
    expect(await outcome).toBe('failed')
  })

  it('refuses to start an operation for a profile that is not the active one', async () => {
    await expect(runProfileOperation('import', 'B', async () => 1)).rejects.toBeInstanceOf(OperationRejectedError)
    expect(listOperations()).toEqual([])
  })

  it('waitForOperations is an immediate no-op when nothing runs', async () => {
    await expect(waitForOperations(10)).resolves.toEqual({ settled: true })
  })

  it('waitForOperations reports a timeout explicitly instead of pretending it settled', async () => {
    const g = gate()
    const p = runProfileOperation('fileop', 'A', () => g.promise)
    const start = Date.now()
    const r = await waitForOperations(60)
    expect(Date.now() - start).toBeLessThan(1000) // bounded — never hangs
    expect(r.settled).toBe(false)
    if (!r.settled) expect(r.pending[0]).toMatchObject({ kind: 'fileop', profileId: 'A' })
    g.open()
    await p
  })
})

describe('overlapping scans + profile switch (F01)', () => {
  it('tracks BOTH overlapping scans, cancels both, and switches only after both settled', async () => {
    const { state, log, steps } = fakeApp('A')
    const writes: string[] = []
    const never = gate() // scans only stop via cancellation
    const scanA = runProfileOperation('import', 'A', fakeScan(never.promise, writes, 'A1'), { cancellable: true })
    const scanB = runProfileOperation('import', 'A', fakeScan(never.promise, writes, 'A2'), { cancellable: true })
    expect(listOperations()).toHaveLength(2) // the second did NOT replace the first

    const settledBeforeOpen: boolean[] = []
    const r = await performSwitch('B', {
      ...steps,
      openDb: (id) => {
        settledBeforeOpen.push(listOperations().length === 0)
        steps.openDb(id)
      }
    })

    expect(r.ok).toBe(true)
    expect(await scanA).toBe('stopped')
    expect(await scanB).toBe('stopped')
    expect(settledBeforeOpen).toEqual([true])
    expect(writes).toEqual([]) // nothing written after cancellation
    expect(state).toEqual({ active: 'B', db: 'B.db' })
    expect(log).toEqual(['stopWatcher', 'openDb:B', 'persist:B', 'startWatcher:B'])
  })

  it('a scan that ignores cancellation blocks the switch: refused, DB/config/watcher untouched, its late write rejected', async () => {
    const { state, log, steps } = fakeApp('A')
    const release = gate()
    const stubborn = runProfileOperation(
      'import',
      'A',
      async (op) => {
        await release.promise // does NOT poll the cancel token
        op.assertWritable() // the switch bumped the epoch → must throw
        return 'wrote'
      },
      { cancellable: true }
    )
    const id = listOperations()[0].id
    const outcome = operationOutcome(id)!

    const r = await performSwitch('B', steps, { waitMs: 50 })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('busy')
      expect(r.pending?.[0].id).toBe(id)
    }
    expect(log).toEqual([]) // never stopped the watcher, never opened B
    expect(state).toEqual({ active: 'A', db: 'A.db' })

    release.open()
    await expect(stubborn).rejects.toBeInstanceOf(StaleOperationError)
    expect(await outcome).toBe('cancelled')
  })

  it('rejects new operations while a switch is in progress', async () => {
    const { steps } = fakeApp('A')
    const g = gate()
    const slowMove = runProfileOperation('fileop', 'A', () => g.promise)
    const switching = performSwitch('B', steps)
    await expect(runProfileOperation('import', 'A', async () => 1)).rejects.toBeInstanceOf(OperationRejectedError)
    g.open()
    await slowMove
    expect((await switching).ok).toBe(true)
  })
})

describe('file operations vs switch: a timeout is never success (F01 lease)', () => {
  it('waits for a file move that takes longer than five seconds, then switches', async () => {
    vi.useFakeTimers()
    const { state, log, steps } = fakeApp('A')
    const writes: string[] = []
    const move = runProfileOperation('fileop', 'A', async (op) => {
      await new Promise((r) => setTimeout(r, 7000)) // the old code gave up after 5 s
      op.assertWritable()
      writes.push(`migrate@${state.db}`)
    })
    const switching = performSwitch('B', steps)

    await vi.advanceTimersByTimeAsync(5500)
    expect(log).toEqual([]) // still waiting — 5 s is NOT treated as "done"
    expect(state.db).toBe('A.db')

    await vi.advanceTimersByTimeAsync(2000)
    await move
    const r = await switching
    expect(r.ok).toBe(true)
    expect(writes).toEqual(['migrate@A.db']) // the move's DB write landed in ITS profile
    expect(state.db).toBe('B.db')
  })

  it('refuses the switch (nothing cancelled, nothing changed) when a file move outlasts the budget', async () => {
    vi.useFakeTimers()
    const { state, log, steps } = fakeApp('A')
    const epochBefore = currentEpoch()
    const move = runProfileOperation('fileop', 'A', async (op) => {
      await new Promise((r) => setTimeout(r, 90_000))
      op.assertWritable() // still bound: the switch was refused before bumping the epoch
      return 'moved'
    })
    const switching = performSwitch('B', steps, { waitMs: 30_000 })
    await vi.advanceTimersByTimeAsync(30_001)
    const r = await switching
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('busy')
    expect(log).toEqual([])
    expect(state).toEqual({ active: 'A', db: 'A.db' })
    expect(currentEpoch()).toBe(epochBefore)
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(move).resolves.toBe('moved')
  })
})

describe('switch serialization and failure handling', () => {
  it('serializes simultaneous switch requests (no interleaved steps, last request wins)', async () => {
    const { state, log, steps } = fakeApp('A')
    const results = await Promise.all([
      switchProfile('B', steps),
      switchProfile('C', steps),
      switchProfile('B', steps)
    ])
    expect(results.map((r) => r.ok)).toEqual([true, true, true])
    expect(log).toEqual([
      'stopWatcher', 'openDb:B', 'persist:B', 'startWatcher:B',
      'stopWatcher', 'openDb:C', 'persist:C', 'startWatcher:C',
      'stopWatcher', 'openDb:B', 'persist:B', 'startWatcher:B'
    ])
    expect(state).toEqual({ active: 'B', db: 'B.db' })
  })

  it('a failed DB open keeps the previous DB + config and restarts the previous watcher', async () => {
    const { state, log, steps } = fakeApp('A')
    const r = await switchProfile('B', {
      ...steps,
      openDb: (id) => {
        log.push(`openDb:${id}`)
        throw new Error('database is locked')
      }
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('failed')
      expect(r.error).toContain('database is locked')
    }
    expect(log).toEqual(['stopWatcher', 'openDb:B', 'startWatcher:A'])
    expect(state).toEqual({ active: 'A', db: 'A.db' })
    // The session is usable again afterwards.
    await expect(runProfileOperation('import', 'A', async () => 'ok')).resolves.toBe('ok')
  })

  it('a config write that does not take effect rolls the DB back to the previous profile', async () => {
    const { state, log, steps } = fakeApp('A')
    const r = await switchProfile('B', { ...steps, persistActive: (id) => log.push(`persist-noop:${id}`) })
    expect(r.ok).toBe(false)
    expect(log).toEqual(['stopWatcher', 'openDb:B', 'persist-noop:B', 'openDb:A', 'startWatcher:A'])
    expect(state).toEqual({ active: 'A', db: 'A.db' })
  })

  it('switching to the already-active profile is a no-op', async () => {
    const { log, steps } = fakeApp('A')
    const r = await switchProfile('A', steps)
    expect(r).toEqual({ ok: true, profileId: 'A', changed: false })
    expect(log).toEqual([])
  })
})

describe('stale writes', () => {
  it('assertWritable throws once the bound DB file is no longer the open one', async () => {
    const { state } = fakeApp('A')
    await expect(
      runProfileOperation('fileop', 'A', async (op) => {
        state.db = 'other.db' // e.g. something reopened the connection behind our back
        op.assertWritable()
      })
    ).rejects.toBeInstanceOf(StaleOperationError)
  })
})
