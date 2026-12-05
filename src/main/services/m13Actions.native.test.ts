import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { switchProfileDb } from '../db/connection'
import { getMedia, upsertMedia } from '../db/queries'
import { mediaId } from '../db/id'
import { registerMediaIpc } from '../ipc/media'
import { registerLibraryIpc } from '../ipc/library'
import { registerProfilesIpc, switchToProfile } from '../ipc/profiles'
import { getProfileSettings } from './config'
import { makeTree, queryFile, setupProfiles } from '../test/fixtures'
import type { MediaItem } from '../../shared/types'
import { TrimDialog } from '../../renderer/features/player/TrimDialog'
import { NewFolderPrompt } from '../../renderer/components/NewFolderPrompt'
import { DestPicker } from '../../renderer/features/edit/DestPicker'
import { PlayerOverlay } from '../../renderer/features/player/PlayerOverlay'
import * as connection from '../db/connection'
import { ipcRenderer } from 'electron'
import { registerFileOpsIpc } from '../ipc/fileops'

// The UI scheduler is controlled; component callbacks, preload, main handlers,
// SQLite and physical trim replacement are the actual production code.
const hooks = vi.hoisted(() => ({ values: [] as any[], index: 0, effects: [] as (() => unknown)[] }))
const player = vi.hoisted(() => ({ state: {} as any }))
vi.mock('../../renderer/stores/player', () => ({ usePlayer: (selector?: Function) => selector ? selector(player.state) : player.state }))
vi.mock('../../renderer/stores/cloud', () => ({ useCloud: (selector: Function) => selector({ isMine: false, myMarked: new Set() }) }))
vi.mock('../../renderer/stores/ui', () => ({ useUi: (selector: Function) => selector({ editMode: true }) }))
vi.mock('../../renderer/stores/mediaPrefs', () => ({ useMediaPrefs: (selector: Function) => selector({ volume: 1, muted: false }) }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (initial: any) => { const i = hooks.index++; if (!(i in hooks.values)) hooks.values[i] = initial; return [hooks.values[i], (next: any) => { hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next }] },
  useRef: (initial: any) => { const i = hooks.index++; return hooks.values[i] ??= { current: initial } },
  useMemo: (fn: Function) => fn(),
  useEffect: (fn: () => unknown) => { hooks.effects.push(fn) }
}))
vi.mock('../../renderer/stores/library', () => {
  const state = { bump: () => undefined, refresh: async () => undefined, refreshCounts: async () => undefined, refreshCategories: async () => undefined }
  return { useLibrary: Object.assign((selector?: Function) => selector ? selector(state) : state, { getState: () => state }) }
})
vi.mock('../../renderer/stores/toast', () => ({ toast: () => undefined }))
vi.mock('./ffmpeg', async (original) => ({
  ...await original<typeof import('./ffmpeg')>(),
  runFfmpeg: (args: string[]) => {
    const out = args.find((a) => a.endsWith('.gtttrim.tmp')) ?? args.at(-1)!
    writeFileSync(out, Buffer.alloc(4096, 2))
    return { promise: Promise.resolve(), cancel: () => undefined }
  }
}))

const trees: string[] = []
beforeAll(async () => {
  registerProfilesIpc(() => null); registerMediaIpc(() => null); registerLibraryIpc(() => null)
  registerFileOpsIpc()
  await import('../../preload/index')
})
afterEach(() => {
  hooks.values = []; hooks.effects = []; hooks.index = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})
function render(fn: () => unknown): any { hooks.index = 0; hooks.effects = []; return fn() }
function button(node: any, text: string): any {
  if (!node || typeof node !== 'object') return null
  if ((node.type === 'button' && node.props.children === text) || node.props?.label === text) return node
  const children = Array.isArray(node) ? node : [node.props?.children]
  for (const child of children.flat(Infinity)) { const found = button(child, text); if (found) return found }
  return null
}
async function activate(id: string) {
  const api = window.api as any
  const context = api.profiles.context ? await api.profiles.context() : undefined
  api.session.setProfile(id, context)
}
async function fixture() {
  const t = makeTree({}); trees.push(t)
  const path = join(t, 'clip.mp4'); writeFileSync(path, Buffer.alloc(9000, 1))
  const profiles = setupProfiles(['A', 'B'])
  for (const p of ['B', 'A']) {
    switchProfileDb(profiles.dbPath(p))
    upsertMedia({ id: mediaId(path), path, type: 'video', title: p, category: 'Folder', sourceCategory: 'Folder', root: t, added: '2020', filedate: '2020', size: 9000 })
  }
  await activate('A')
  return { ...profiles, path, item: { ...getMedia(mediaId(path))!, durationSecs: 9 } as MediaItem }
}
function folderEvent(ev: unknown) {
  const events = (globalThis as any).__gtIpcEvents as Map<string, Function>
  events.get('folder:new')!(null, ev)
}

describe('M1.3 F2 renderer action origin', () => {
  it.each(['failed', 'roundtrip', 'removed'] as const)('main independently rejects an old action after %s switch lifecycle', async (scenario) => {
    const { item, dbPath, path } = await fixture()
    const context = window.api.session.capture()!
    const action = window.api.session.bind()
    if (scenario === 'failed') {
      vi.spyOn(connection, 'switchProfileDb').mockImplementationOnce(() => { throw new Error('injected DB open failure') })
      expect((await window.api.profiles.switch('B')).ok).toBe(false)
      await activate('A')
    } else {
      expect((await window.api.profiles.switch('B')).ok).toBe(true); await activate('B')
      if (scenario === 'roundtrip') {
        expect((await window.api.profiles.switch('A')).ok).toBe(true); await activate('A')
      } else expect((await window.api.profiles.remove('A')).ok).toBe(true)
    }
    await expect(action.library.setCategory(item.id, 'STALE')).rejects.toThrow(/Profil/)
    // Bypass preload's guard: Main must still reject the original envelope.
    await expect(ipcRenderer.invoke('library:setCategory', item.id, 'STALE', context)).rejects.toThrow(/Profil/)
    for (const id of ['A', 'B']) {
      expect(existsSync(dbPath(id))).toBe(true) // profile removal never removes DB files
      expect(queryFile(dbPath(id), 'SELECT category FROM media')).toEqual([{ category: 'Folder' }])
    }
    expect(readFileSync(path).length).toBe(9000)
  })

  it('multiple overlapping A deliveries remain A-bound while a new B action succeeds', async () => {
    const { item, dbPath } = await fixture()
    const real = ipcRenderer.invoke.bind(ipcRenderer)
    const deliveries: (() => void)[] = []
    vi.spyOn(ipcRenderer, 'invoke').mockImplementation((channel, ...args) => {
      if (channel !== 'library:setCategory') return real(channel, ...args)
      return new Promise((resolve, reject) => deliveries.push(() => { void real(channel, ...args).then(resolve, reject) }))
    })
    const action = window.api.session.bind()
    const a1 = action.library.setCategory(item.id, 'A1').catch(() => 'refused')
    const a2 = action.library.setCategory(item.id, 'A2').catch(() => 'refused')
    await window.api.profiles.switch('B'); await activate('B')
    const b = window.api.session.bind().library.setCategory(item.id, 'B-choice')
    deliveries[2](); await b
    deliveries[1](); deliveries[0]()
    expect(await Promise.all([a1, a2])).toEqual(['refused', 'refused'])
    expect(queryFile(dbPath('A'), 'SELECT category FROM media')).toEqual([{ category: 'Folder' }])
    expect(queryFile(dbPath('B'), 'SELECT category FROM media')).toEqual([{ category: 'B-choice' }])
  })

  it('an actual destination dialog completing after a switch does not call its old parent action', async () => {
    await fixture()
    const real = ipcRenderer.invoke.bind(ipcRenderer)
    let finish!: (path: string) => void
    vi.spyOn(ipcRenderer, 'invoke').mockImplementation((channel, ...args) => channel === 'dialog:pickFolder'
      ? new Promise((r) => { finish = r }) : real(channel, ...args))
    const pick = vi.fn()
    const tree = render(() => DestPicker({ mode: 'move', count: 1, onPick: pick, onClose: () => undefined }))
    button(tree, 'Anderer Ordner…').props.onClick()
    await window.api.profiles.switch('B'); await activate('B')
    finish('disposable-target')
    await Promise.resolve(); await Promise.resolve()
    expect(pick).not.toHaveBeenCalled()
  })

  it('the old PlayerOverlay trash timer never starts a physical operation in B', async () => {
    const { item, path, dbPath } = await fixture()
    player.state = { open: true, queue: [item], index: 0, cloud: false }
    vi.stubGlobal('confirm', () => true)
    const timer = setTimeout
    let resume!: () => void
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      if (ms === 250) { resume = fn; return 0 }
      return timer(fn, ms)
    }) as never)
    const invoke = vi.spyOn(ipcRenderer, 'invoke')
    button(render(PlayerOverlay), 'Löschen').props.onClick()
    await window.api.profiles.switch('B'); await activate('B')
    resume(); await Promise.resolve()
    expect(invoke.mock.calls.some(([channel]) => channel === 'fileops:trash')).toBe(false)
    expect(queryFile(dbPath('B'), 'SELECT title FROM media')).toEqual([{ title: 'B' }])
    expect(readFileSync(path).length).toBe(9000)
  })

  it('actual TrimDialog 300ms continuation cannot acquire B authority through preload', async () => {
    const { path, item, dbPath } = await fixture()
    vi.stubGlobal('confirm', () => true)
    const before = queryFile(dbPath('B'), 'SELECT * FROM media')
    let resume!: () => void
    const timer = setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      if (ms === 300) { resume = fn; return 0 }
      return timer(fn, ms)
    }) as never)
    const tree = render(() => TrimDialog({ item, onClose: () => undefined }))
    button(tree, 'Original überschreiben').props.onClick()
    expect(typeof resume).toBe('function')
    expect((await switchToProfile('B', () => null)).ok).toBe(true); await activate('B')
    resume()
    await new Promise((r) => timer(r, 80))
    expect(queryFile(dbPath('B'), 'SELECT * FROM media')).toEqual(before)
    expect(readFileSync(path).equals(Buffer.alloc(9000, 1))).toBe(true)
  })
})

describe('M1.3 F3 folder notifications', () => {
  it.each(['failed', 'removed', 'roundtrip'] as const)('queued notifications expire after %s and same-session notifications still work', async (scenario) => {
    await fixture()
    render(NewFolderPrompt); hooks.effects.forEach((fn) => fn())
    const context = window.api.session.capture()!
    folderEvent({ root: 'fixture-root', category: 'One', context })
    folderEvent({ root: 'fixture-root', category: 'Two', context })
    const oldClick = button(render(NewFolderPrompt), 'Ausblenden').props.onClick
    if (scenario === 'failed') {
      vi.spyOn(connection, 'switchProfileDb').mockImplementationOnce(() => { throw new Error('injected') })
      expect((await window.api.profiles.switch('B')).ok).toBe(false); await activate('A')
    } else {
      await window.api.profiles.switch('B'); await activate('B')
      if (scenario === 'removed') await window.api.profiles.remove('A')
      else { await window.api.profiles.switch('A'); await activate('A') }
    }
    await oldClick()
    expect(render(NewFolderPrompt)).toBeNull()
    expect(getProfileSettings('B').hiddenFolders ?? []).toEqual([])
    // App remounts this component on every profile view generation.
    hooks.values = []
    render(NewFolderPrompt); hooks.effects.forEach((fn) => fn())
    folderEvent({ root: 'fixture-root', category: 'Fresh', context: window.api.session.capture() })
    button(render(NewFolderPrompt), 'Ausblenden').props.onClick()
    await new Promise((r) => setTimeout(r, 10))
    expect(getProfileSettings(window.api.session.current()!).hiddenFolders).toEqual(['fixture-root\u0001Fresh'])
  })
  it('an A notification click cannot hide a folder in B', async () => {
    await fixture()
    const api = window.api as any
    render(NewFolderPrompt); hooks.effects.forEach((fn) => fn())
    const context = api.session.capture?.() ?? { __profile: 'A' }
    folderEvent({ root: 'fixture-root', category: 'Folder', context })
    const prompt = render(NewFolderPrompt)
    const click = button(prompt, 'Ausblenden').props.onClick
    expect((await switchToProfile('B', () => null)).ok).toBe(true); await activate('B')
    await click()
    await new Promise((r) => setTimeout(r, 20))
    expect(getProfileSettings('B').hiddenFolders ?? []).toEqual([])
  })
  it('drops an A event whose delivery was delayed until B became active', async () => {
    await fixture()
    const api = window.api as any
    render(NewFolderPrompt); hooks.effects.forEach((fn) => fn())
    const context = api.session.capture?.() ?? { __profile: 'A' }
    expect((await switchToProfile('B', () => null)).ok).toBe(true); await activate('B')
    folderEvent({ root: 'fixture-root', category: 'Folder', context })
    expect(render(NewFolderPrompt)).toBeNull()
  })
})
