import { expect, it } from 'vitest'
import { estimateTaskRemaining, type TaskTiming } from './taskEta'
import { emptyTaskCounts, type BackgroundTask } from '@shared/tasks'
const task = (time: number, settled: number): BackgroundTask => ({ id: 'scan', profileId: 'A', revision: settled, kind: 'rescan', state: 'running', phase: 'importing', startedAt: 0, updatedAt: time, knownTotal: 100, counts: { ...emptyTaskCounts(), imported: settled }, issues: [], cancellable: true, cancelRequested: false })
it('requires a known stable total and multiple representative observations', () => {
  const timing: TaskTiming = { key: '', samples: [] }
  expect(estimateTaskRemaining(task(0, 0), 0, timing)).toBeNull()
  expect(estimateTaskRemaining(task(2500, 10), 2500, timing)).toBeNull()
  expect(estimateTaskRemaining(task(5000, 20), 5000, timing)).toBe(20_000)
  expect(estimateTaskRemaining(task(5000, 20), 15000, timing)).toBeNull()
  const streaming = task(7500, 30); streaming.knownTotal = null
  expect(estimateTaskRemaining(streaming, 7500, timing)).toBeNull()
})
it('discards estimates on phase change, errors, cancellation or unstable throughput', () => {
  const timing: TaskTiming = { key: '', samples: [] }
  estimateTaskRemaining(task(0, 0), 0, timing); estimateTaskRemaining(task(2500, 10), 2500, timing)
  expect(estimateTaskRemaining(task(5000, 11), 5000, timing)).toBeNull()
  const finishing = task(7500, 40); finishing.phase = 'finishing'
  expect(estimateTaskRemaining(finishing, 7500, timing)).toBeNull()
  const failed = task(10000, 50); failed.counts.filesystemErrors = 1
  expect(estimateTaskRemaining(failed, 10000, timing)).toBeNull()
})
