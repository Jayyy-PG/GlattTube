// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImageViewer } from '../features/player/ImageViewer'
import { FolderNav } from './FolderNav'
import { Modal } from './Modal'
import { usePlayer } from '../stores/player'
import { useLibrary } from '../stores/library'
import type { DirectoryChildren, MediaItem } from '@shared/types'

let host: HTMLDivElement, root: Root, profile: string
const base = 'G:/disposable-m7', branch = base + '/Studio', leaf = branch + '/Deep'
let children: (path: string) => Promise<DirectoryChildren>
const data = (paths: string[]): DirectoryChildren => ({ available: true, children: paths.map(path => ({ root: base, path, name: path.split('/').at(-1)! })) })
const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void } => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
const button = (label: string): HTMLButtonElement => { const value = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`); expect(value, label).not.toBeNull(); return value! }
const mount = async (element: ReturnType<typeof createElement>): Promise<void> => { await act(async () => { root.render(element) }) }
const click = async (label: string): Promise<void> => { await act(async () => { button(label).click() }) }
const key = async (key: string, target: HTMLElement): Promise<KeyboardEvent> => { const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); await act(async () => { target.dispatchEvent(event) }); return event }
const refresh = async (): Promise<void> => { await act(async () => { useLibrary.getState().bump() }) }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  profile = 'A'
  children = async path => data(path === base ? [branch] : path === branch ? [leaf] : [])
  const library = { volumes: async () => [], directoryRoots: async () => [{ root: base, path: base, name: 'Library', available: true }], directoryChildren: async (_root: string, path: string) => children(path) }
  const content = { recordHistory: async () => {} }
  Object.assign(window, { api: { library, content, session: { bind: () => { const captured = profile; return { library, content, isCurrent: () => captured === profile } } } } })
  useLibrary.setState({ ...useLibrary.getInitialState(), folder: base, directory: leaf, categories: [] })
  usePlayer.setState(usePlayer.getInitialState())
  // jsdom has no layout engine. Supply only rectangles; focus/activeElement,
  // bubbling KeyboardEvents and React effects remain actual DOM operations.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) { return (this.isConnected ? [new DOMRect(0, 0, 100, 30)] : []) as unknown as DOMRectList })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

async function images(): Promise<void> {
  const queue = [0, 1, 2].map(i => ({ id: String(i), type: 'image', title: 'Image ' + i, path: base + '/' + i + '.png', tags: [] } as unknown as MediaItem))
  usePlayer.getState().openMedia(queue, 1)
  await mount(createElement(ImageViewer))
}
async function tree(): Promise<void> { await mount(createElement(FolderNav, { key: profile })); await click('Aufklappen: Library'); await click('Aufklappen: Studio'); await click('Aufklappen: Deep') }

describe('M7 A1 image keyboard with actual DOM focus', () => {
  it('navigates once from the actual initially focused ordinary button', async () => {
    await images()
    const initial = document.activeElement as HTMLButtonElement
    expect(initial.tagName).toBe('BUTTON'); expect(initial.textContent).toBe('Öffnen')
    const event = await key('ArrowRight', initial)
    expect(usePlayer.getState().index).toBe(2); expect(event.defaultPrevented).toBe(true)
    await key('ArrowLeft', button('Vorheriges'))
    expect(usePlayer.getState().index).toBe(1)
  })
  it.each(['input', 'textarea', 'select', 'slider', 'menu', 'editable', 'popup'])('preserves arrow ownership for %s', async kind => {
    await images()
    const element = document.createElement(['input', 'textarea', 'select'].includes(kind) ? kind : 'div')
    if (kind === 'slider' || kind === 'menu') element.setAttribute('role', kind)
    if (kind === 'editable') element.setAttribute('contenteditable', 'true')
    if (kind === 'popup') element.setAttribute('data-popup-open', 'true')
    element.tabIndex = 0; host.querySelector('[aria-label="Bildbetrachter"]')!.append(element); element.focus()
    expect(document.activeElement).toBe(element)
    expect((await key('ArrowRight', element)).defaultPrevented).toBe(false)
    expect(usePlayer.getState().index).toBe(1)
  })
  it('does not navigate under a child dialog and preserves Escape ownership', async () => {
    await images(); const close = vi.fn()
    await mount(createElement('div', null, createElement(ImageViewer), createElement(Modal, { title: 'Child', onClose: close, children: createElement('button', null, 'Child action') })))
    const target = document.activeElement as HTMLElement
    expect(target.closest('[role="dialog"]')?.textContent).toContain('Child')
    await key('ArrowRight', target); expect(usePlayer.getState().index).toBe(1)
    await key('Escape', target); expect(close).toHaveBeenCalledOnce(); expect(usePlayer.getState().open).toBe(true)
  })
})

describe('M7 A2 mounted nested folder identity', () => {
  it('keeps expanded nested nodes mounted while refreshing and after fresh data arrives', async () => {
    await tree(); const deep = button('Zuklappen: Deep'), gate = deferred<DirectoryChildren>()
    children = path => path === base ? gate.promise : Promise.resolve(data(path === branch ? [leaf] : []))
    await refresh()
    expect(button('Zuklappen: Deep')).toBe(deep)
    await act(async () => { gate.resolve(data([branch])) })
    expect(button('Zuklappen: Deep')).toBe(deep)
    expect(host.querySelector(`[data-folder-path="${leaf}"]`)?.getAttribute('aria-current')).toBe('location')
  })
  it('removes deleted branches only after a successful refresh without selecting a sibling', async () => {
    await tree(); children = async path => data(path === base ? [] : [])
    await refresh()
    expect(host.querySelector(`[data-folder-path="${branch}"]`)).toBeNull()
    expect(host.querySelector('[aria-current="location"]')).toBeNull()
  })
  it('does not transfer expansion to a different profile with identical paths', async () => {
    await tree(); profile = 'B'; await mount(createElement(FolderNav, { key: profile }))
    expect(button('Aufklappen: Library').getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector(`[data-folder-path="${leaf}"]`)).toBeNull()
  })
  it('ignores an old refresh reply after a newer revision', async () => {
    await tree(); const old = deferred<DirectoryChildren>()
    children = path => path === base ? old.promise : Promise.resolve(data(path === branch ? [leaf] : []))
    await refresh(); children = async path => data(path === base ? [branch] : path === branch ? [leaf] : [])
    await refresh(); await act(async () => old.resolve(data([])))
    expect(button('Zuklappen: Deep').getAttribute('aria-expanded')).toBe('true')
  })
  it('retains expansion on temporary read failure and recovers on the next refresh', async () => {
    await tree(); children = async () => ({ available: false, children: [], error: 'Temporarily offline' })
    await refresh(); expect(button('Zuklappen: Deep').getAttribute('aria-expanded')).toBe('true')
    children = async path => data(path === base ? [branch] : path === branch ? [leaf] : [])
    await refresh(); expect(button('Zuklappen: Deep').getAttribute('aria-expanded')).toBe('true')
  })
  it('retries an initially unavailable listing without requiring collapse or refresh', async () => {
    children = async () => ({ available: false, children: [], error: 'Offline' })
    await mount(createElement(FolderNav)); await click('Aufklappen: Library')
    children = async path => data(path === base ? [branch] : [])
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Erneut versuchen')!
    await act(async () => retry.click())
    expect(button('Aufklappen: Studio')).not.toBeNull()
  })
  it('keeps the 100-child render batch across refreshes', async () => {
    children = async path => data(path === base ? Array.from({ length: 145 }, (_, i) => base + '/Child-' + i) : [])
    await mount(createElement(FolderNav)); await click('Aufklappen: Library')
    expect(host.querySelectorAll('[data-folder-path]').length).toBe(101)
    await refresh(); expect(host.querySelectorAll('[data-folder-path]').length).toBe(101)
    const more = [...host.querySelectorAll('button')].find(b => b.textContent === 'Weitere Ordner (45)')!
    await act(async () => more.click())
    expect(host.querySelectorAll('[data-folder-path]').length).toBe(146)
  })
})
