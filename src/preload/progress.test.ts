import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlattApi } from '../shared/types'
const bridge = vi.hoisted(() => ({ api: null as GlattApi | null, listeners: new Map<string, (...a: any[]) => void>() }))
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: (_name: string, api: GlattApi) => { bridge.api = api } }, ipcRenderer: {
  on: (channel: string, fn: (...a: any[]) => void) => bridge.listeners.set(channel, fn),
  removeAllListeners: (channel: string) => bridge.listeners.delete(channel),
  removeListener: (channel: string, fn: (...a: any[]) => void) => { if (bridge.listeners.get(channel) === fn) bridge.listeners.delete(channel) }
} }))
beforeEach(async () => { vi.resetModules(); bridge.listeners.clear(); await import('./index') })
describe('progress preload isolation', () => {
  it('rejects delayed A events after A-B-A, including missing identity', () => {
    const api = bridge.api!, send = vi.fn()
    api.session.setProfile('A', { __profile: 'A', __generation: 0 }); api.onImportProgress(send)
    const fire = (profile: string, generation: number) => bridge.listeners.get('import:progress')?.({}, { context: { __profile: profile, __generation: generation } })
    fire('A', 0); api.session.setProfile('B', { __profile: 'B', __generation: 1 }); fire('A', 0); fire('B', 1)
    api.session.setProfile('A', { __profile: 'A', __generation: 2 }); fire('A', 0); fire('A', 2)
    bridge.listeners.get('import:progress')?.({}, {})
    expect(send).toHaveBeenCalledTimes(3)
  })
  it('cleans its own subscription without removing the replacement', () => {
    const api = bridge.api!, send = vi.fn()
    const old = api.onImportProgress(send), fresh = api.onImportProgress(send)
    old(); expect(bridge.listeners.has('import:progress')).toBe(true)
    fresh(); expect(bridge.listeners.size).toBe(0)
  })
})
