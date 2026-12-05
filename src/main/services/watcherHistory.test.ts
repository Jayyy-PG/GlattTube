import { expect, it, vi } from 'vitest'
import { emptyTaskCounts } from '../../shared/tasks'

it('clears only completed watcher history in the selected profile', async () => {
  vi.resetModules()
  const session = await import('./profileSession')
  const old = session.createWatcherTask('A', 'live')
  await session.stopWatcherTask(old)
  const other = session.createWatcherTask('B', 'archive')
  await session.stopWatcherTask(other)
  const current = session.createWatcherTask('A', 'live')
  session.updateWatcherTask(current, {
    state: 'failed', watcher: { mode: 'live', registration: 'failed', reconciliation: 'degraded', retriesExhausted: true }
  })
  expect(session.taskSnapshot('A').watcherHistoryTotal).toBe(1)
  expect(session.clearWatcherHistory('A')).toBe(1)
  expect(session.clearWatcherHistory('A')).toBe(0)
  expect(session.taskSnapshot('A')).toMatchObject({
    watcherHistoryTotal: 0, monitor: { state: 'failed', counts: emptyTaskCounts() }, summary: { attention: 1 }
  })
  expect(session.taskSnapshot('B').watcherHistoryTotal).toBe(1)
  await session.stopWatcherTask(current)
})
