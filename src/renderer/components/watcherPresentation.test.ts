import { expect, it } from 'vitest'
import { emptyTaskCounts, type BackgroundTask } from '@shared/tasks'
import { watcherPresentation, watcherReason } from './watcherPresentation'

const task: BackgroundTask = {
  id: 'watch', revision: 1, profileId: 'test', kind: 'watcher', state: 'idle', phase: 'reconciling',
  startedAt: 0, updatedAt: 0, cancellable: false, cancelRequested: false, counts: emptyTaskCounts(),
  knownTotal: null, issues: [],
  watcher: { mode: 'live', registration: 'ready', reconciliation: 'complete', retriesExhausted: false }
}

it('does not say that all folders are current without successful per-folder evidence', () => {
  expect(watcherPresentation(task).title).toBe('Änderungen werden erkannt')
  const watcher = { ...task.watcher!, folders: [{ path: 'X:\\Clips', status: 'offline' as const, code: 'ENOENT' }] }
  expect(watcherPresentation({ ...task, watcher }).title).toBe('Einige Ordner sind nicht erreichbar')
  expect(watcherReason('ENOENT')).toContain('möglicherweise')
  expect(watcherReason('EACCES')).toContain('Berechtigung')
  expect(watcherReason('EIO')).not.toContain('nicht verbunden')
})

it('counts only proven monitored roots and gives problems precedence over success', () => {
  const watcher = { ...task.watcher!, folders: [
    { path: 'C:\\Media', status: 'current' as const },
    { path: 'D:\\Media', status: 'problem' as const, code: 'EACCES' }
  ] }
  expect(watcherPresentation({ ...task, watcher })).toMatchObject({ title: 'Ein Problem wurde festgestellt', monitored: 1, problems: 1 })
})
