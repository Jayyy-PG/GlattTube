import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlattApi } from '../shared/types'

const bridge = vi.hoisted(() => ({ api: null as GlattApi | null, invoke: vi.fn(async (..._args: unknown[]) => 'B') }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_name: string, api: GlattApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke }
}))
beforeEach(async () => { vi.resetModules(); bridge.invoke.mockClear(); await import('./index') })

describe('preload profile envelopes', () => {
  it('exposes retained media/export/cloud APIs without the retired feature', () => {
    const api = bridge.api!
    expect(Object.hasOwn(api, 'downloader')).toBe(false)
    expect(api.mediaOps.trim).toBeTypeOf('function')
    expect(api.mediaOps.compress).toBeTypeOf('function')
    expect(api.mediaOps.remux).toBeTypeOf('function')
    expect(api.fileops.copy).toBeTypeOf('function')
    expect(api.cloud.browse).toBeTypeOf('function')
  })
  it('refuses a mutation before the renderer has established its origin profile', async () => {
    await expect(bridge.api!.content.clearHistory()).rejects.toThrow(/Profil/)
    expect(bridge.api!.session.current()).toBeNull()
  })
  it.each([
    ['library', 'showMedia', ['path']], ['library', 'setFolderOrder', [['root']]],
    ['library', 'renameCategory', ['root', 'a', 'b']], ['library', 'renameCategoryGlobal', ['a', 'b']],
    ['library', 'setHidden', ['root', 'cat', true]], ['library', 'removeSubfolder', ['root', 'cat']],
    ['library', 'addFolders', []], ['library', 'addFiles', []], ['library', 'importPaths', [['path']]],
    ['library', 'removeFolder', ['root']], ['library', 'rescanAll', [true]], ['library', 'dedupe', []],
    ['categories', 'rename', ['a', 'b']], ['categories', 'merge', [['a'], 'b']],
    ['categories', 'hide', ['a']], ['categories', 'show', ['a']], ['categories', 'dissolve', ['a']],
    ['categories', 'pin', ['a']], ['categories', 'unpin', ['a']],
    ['library', 'playbackView', [{ type: 'sound' }, 'x']], ['library', 'directoryRoots', []], ['library', 'directoryChildren', ['root', 'root/sub']],
    ['content', 'playlistView', ['x', {}]], ['content', 'renamePlaylist', ['x', 'Renamed']], ['content', 'clearHistory', []], ['content', 'createPlaylist', ['x']], ['content', 'deletePlaylist', ['x']]
  ] as [string, string, unknown[]][])('%s.%s captures A in the outgoing request', async (group, method, args) => {
    const api = bridge.api!
    api.session.setProfile('A', { __profile: 'A', __generation: 0 })
    const call = (api as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>)[group][method](...args)
    api.session.setProfile('B', { __profile: 'B', __generation: 1 })
    await call
    expect(bridge.invoke.mock.calls[0]?.slice(1)).toEqual([...args, { __profile: 'A', __generation: 0, __view: 1 }])
  })
})
