import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlattApi } from '../shared/types'
const bridge = vi.hoisted(() => ({ api: null as GlattApi | null, listeners: new Set<(...a: any[]) => void>(), invoke: vi.fn(async () => true) }))
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: (_: string, api: GlattApi) => { bridge.api = api } }, ipcRenderer: {
  invoke: bridge.invoke,
  on: (_: string, fn: (...a: any[]) => void) => bridge.listeners.add(fn),
  removeListener: (_: string, fn: (...a: any[]) => void) => bridge.listeners.delete(fn)
} }))
beforeEach(async () => { vi.resetModules(); bridge.listeners.clear(); bridge.invoke.mockClear(); await import('./index') })
describe('M2.2 typed bound preload subscriptions', () => {
  it('removes its own listener and refuses stale A-to-B-to-A notifications', () => {
    const api = bridge.api!, context = { __profile: 'A', __generation: 0 }
    api.session.setProfile('A', context)
    const bound = api.session.bind(), first = vi.fn(), second = vi.fn()
    const off = bound.tasks.onChanged(first), off2 = bound.tasks.onChanged(second)
    const fire = (c: typeof context) => bridge.listeners.forEach(fn => fn({}, { sessionId: 'main', sequence: 3, context: c }))
    fire(context); off(); fire(context)
    expect(first).toHaveBeenCalledTimes(1); expect(second).toHaveBeenCalledTimes(2)
    api.session.setProfile('B', { __profile: 'B', __generation: 1 }); fire(context)
    api.session.setProfile('A', { __profile: 'A', __generation: 2 }); fire(context)
    expect(second).toHaveBeenCalledTimes(2); off2(); expect(bridge.listeners.size).toBe(0)
  })
  it('captures the original context for all task actions', async () => {
    const api = bridge.api!, context = { __profile: 'A', __generation: 4 }
    api.session.setProfile('A', context); const a = api.session.bind()
    await a.tasks.snapshot(); await a.tasks.cancel('one'); await a.tasks.retryWatcher('two')
    expect(bridge.invoke.mock.calls.every(args => (args.at(-1) as any).__profile === 'A')).toBe(true)
    api.session.setProfile('B', { __profile: 'B', __generation: 5 })
    await expect(a.tasks.retryWatcher('two')).rejects.toThrow(/Profil/)
    expect(bridge.invoke).toHaveBeenCalledTimes(3)
  })
})
