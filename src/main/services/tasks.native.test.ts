import { afterEach, describe, expect, it } from 'vitest'
import { registerTasksIpc } from '../ipc/tasks'
import { switchToProfile } from '../ipc/profiles'
import { gate, ipc, setupProfiles } from '../test/fixtures'
import { currentActionGeneration, listOperations, runProfileOperation, taskSnapshot, waitForOperations } from './profileSession'
import { stopWatcher } from './watcher'
import '../../preload/index'

afterEach(async () => { await stopWatcher(); expect((await waitForOperations(1000)).settled).toBe(true) })
function fixture() {
  setupProfiles(['A', 'B']); registerTasksIpc(() => null)
  window.api.session.setProfile('A', { __profile: 'A', __generation: currentActionGeneration() })
  return window.api.session.bind()
}
describe('M2.2 real profile-bound task IPC', () => {
  it('snapshots and cancels the original operation without acknowledging before it settles', async () => {
    const api = fixture(), held = gate(), job = runProfileOperation('import', 'A', () => held.promise, { cancellable: true })
    try {
      const s = await api.tasks.snapshot(), live = s.tasks.find(t => !t.completedAt)!
      expect(s.context.__profile).toBe('A'); expect(await api.tasks.cancel(live.id)).toBe(true)
      expect((await api.tasks.snapshot()).tasks.find(t => t.id === live.id)).toMatchObject({ state: 'running', cancelRequested: true })
      expect(listOperations()).toHaveLength(1)
    } finally { held.open(); await job }
    expect((await api.tasks.snapshot()).tasks[0].state).toBe('cancelled')
  })
  it('rejects deliberately delayed A invocations after switching to a real B SQLite database', async () => {
    const api = fixture(), token = api.context!
    expect((await switchToProfile('B', () => null)).ok).toBe(true)
    window.api.session.setProfile('B', { __profile: 'B', __generation: currentActionGeneration() })
    const held = gate(), job = runProfileOperation('import', 'B', () => held.promise, { cancellable: true })
    try {
      const id = taskSnapshot('B').tasks.find(t => !t.completedAt)!.id
      await expect(ipc('tasks:cancel', id, token)).rejects.toThrow(/Profil/)
      await expect(ipc('tasks:snapshot', 0, 32, token)).rejects.toThrow(/Profil/)
      await expect(api.tasks.cancel(id)).rejects.toThrow(/Profil/)
      expect(listOperations()[0].cancelRequested).toBe(false)
    } finally { held.open(); await job }
  })
})
