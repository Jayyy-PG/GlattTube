// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IconRail } from './IconRail'
import { SortBar } from './SortBar'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { useProfiles } from '@/stores/profiles'

let host: HTMLDivElement, root: Root
const key = async (node: Element, value: string): Promise<void> => { await act(async () => { node.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })) }) }
const click = async (node: Element): Promise<void> => { await act(async () => { node.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = { isCurrent: () => true, library: { directoryRoots: async () => [], volumes: async () => [{ id: 'X:', label: 'X: Test', kind: 'drive', roots: ['X:/Clips'], available: false }], categorySources: async () => [], list: async () => [], count: async () => 0 } }
  Object.assign(window, { api: { ...api, session: { bind: () => api, setProfile: () => {} }, profiles: { list: async () => [], context: async () => ({ __profile: 'isolated' }) } } })
  useUi.setState({ view: 'home', sidebarCollapsed: false })
  useProfiles.setState({ activeId: 'A', generation: 0, switching: false })
  useLibrary.setState({ type: 'all', folder: '', directory: '', folders: [], volumeId: '', category: '', srcCategory: '', search: '', likedOnly: false, sort: 'filedate', categories: ['Tests'] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
it('separates category/source, management and active filters into labelled wrapping groups', async () => {
  useLibrary.setState({ category: 'Tests', folder: 'X:/Clips' })
  const api = window.api.session.bind()
  Object.assign(api.library, { categorySources: async () => [{ name: 'OBS', count: 2 }, { name: 'Clips', count: 3 }] })
  await act(async () => root.render(createElement(SortBar)))
  expect(host.querySelector('[role="group"][aria-label="Kategorie und Quelle"]')?.querySelector('[aria-label="Ursprüngliche Kategorie"]')).not.toBeNull()
  expect(host.querySelector('[role="group"][aria-label="Kategorieverwaltung"]')).not.toBeNull()
  expect(host.querySelector('[role="group"][aria-label="Aktive Filter"]')).not.toBeNull()
})
it('keeps secondary category actions behind a named menu and removes redundant category/source chips', async () => {
  useLibrary.setState({ category: 'Tests', srcCategory: 'OBS' })
  await act(async () => root.render(createElement(SortBar)))
  expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Umbenennen / Zusammenführen')).toBe(false)
  const manage = host.querySelector('[aria-label="Kategorie verwalten"]')!
  expect(manage).not.toBeNull()
  await click(manage)
  expect(document.querySelector('[role="menuitem"]')).not.toBeNull()
  expect(host.querySelector('[aria-label="Aktive Filter"]')?.textContent).not.toContain('Kategorie: Tests')
})
describe('feedback navigation in the rendered sidebar', () => {
  it('exposes one active all-media Mediathek entry and resets every narrowing filter', async () => {
    await act(async () => root.render(createElement(IconRail)))
    const home = host.querySelector('[aria-label="Mediathek"]')!
    expect(home.getAttribute('aria-current')).toBe('page')
    expect(host.querySelector('[aria-label="Alle Medien"]')).toBeNull()
    await act(async () => { useUi.setState({ view: 'liked' }); useLibrary.setState({ type: 'video', folder: 'isolated', directory: 'nested', category: 'Tests', srcCategory: 'source', search: 'needle', likedOnly: true }) })
    await click(home)
    expect(useUi.getState().view).toBe('home')
    expect(useLibrary.getState()).toMatchObject({ type: 'all', folder: '', directory: '', folders: [], volumeId: '', category: '', srcCategory: '', search: '', likedOnly: false })
    expect(home.getAttribute('aria-current')).toBe('page')
  })
  it('removes only redundant sidebar category selection while keeping navigation and collapse controls', async () => {
    await act(async () => root.render(createElement(IconRail)))
    expect(host.querySelector('[aria-label="Kategorie filtern"]')).toBeNull()
    expect(host.querySelector('[aria-label="Kategoriefilter"]')).toBeNull()
    expect(host.querySelector('[aria-label="Laufwerke"]')).not.toBeNull()
    for (const label of ['Videos', 'Bilder', 'Audio', 'Favoriten', 'Playlists', 'Verlauf', 'Kategorien', 'Ordnerhierarchie']) expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull()
    await click(host.querySelector('[aria-label="Navigation einklappen"]')!)
    expect(host.querySelector('aside')!.getAttribute('data-collapsed')).toBe('true')
    await click(host.querySelector('[aria-label="Navigation ausklappen"]')!)
    expect(host.querySelector('aside')!.getAttribute('data-collapsed')).toBe('false')
  })
})
describe('feedback sorting uses an accessible shared popup', () => {
  it('retains category selection in the top toolbar and resets its source when changed', async () => {
    useLibrary.setState({ srcCategory: 'old-source' })
    await act(async () => root.render(createElement(SortBar)))
    const category = host.querySelector('[role="combobox"][aria-label="Kategorie filtern"]')!
    expect(category).not.toBeNull()
    await click(category)
    await click([...document.querySelectorAll('[role="option"]')].find(option => option.textContent === 'Tests')!)
    expect(useLibrary.getState()).toMatchObject({ category: 'Tests', srcCategory: '' })
    await click(category)
    await click([...document.querySelectorAll('[role="option"]')].find(option => option.textContent === 'Alle Kategorien')!)
    expect(useLibrary.getState()).toMatchObject({ category: '', srcCategory: '' })
  })
  it('supports arrows/Home/End/typeahead without committing until Enter and returns focus', async () => {
    await act(async () => root.render(createElement(SortBar)))
    const trigger = host.querySelector('[aria-label="Sortieren"]')! as HTMLElement
    trigger.focus(); await key(trigger, 'ArrowDown')
    const list = document.querySelector('[role="listbox"]')!
    expect(list).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="option"][aria-selected="true"]')!.textContent).toContain('Dateidatum')
    await key(trigger, 'End')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)!.textContent).toContain('Grösse')
    await key(trigger, 'Home')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)!.textContent).toContain('Dateidatum')
    await key(trigger, 'ArrowUp')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)!.textContent).toContain('Grösse')
    await key(trigger, 'ArrowDown'); await key(trigger, 'n')
    expect(useLibrary.getState().sort).toBe('filedate')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)!.textContent).toContain('Name')
    await key(trigger, 'Enter')
    expect(useLibrary.getState().sort).toBe('title')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
  it('dismisses with Escape, Tab, and outside pointer without changing selection', async () => {
    await act(async () => root.render(createElement(SortBar)))
    const trigger = host.querySelector('[aria-label="Sortieren"]')! as HTMLElement
    for (const dismissal of ['Escape', 'Tab', 'outside']) {
      await click(trigger)
      expect(document.querySelector('[role="listbox"]')).not.toBeNull()
      if (dismissal === 'outside') await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
      else await key(trigger, dismissal)
      expect(document.querySelector('[role="listbox"]')).toBeNull()
      expect(useLibrary.getState().sort).toBe('filedate')
    }
  })
})

it('filters all registered roots of a volume and clears them on Mediathek', async () => {
  await act(async () => root.render(createElement(IconRail)))
  const volume = host.querySelector('[data-volume-id="X:"]')!
  expect(volume.textContent).toContain('Nicht verf\u00fcgbar')
  await click(volume)
  expect(useLibrary.getState()).toMatchObject({ folders: ['X:/Clips'], volumeId: 'X:', folder: '', directory: '' })
  await click(host.querySelector('[aria-label="Mediathek"]')!)
  expect(useLibrary.getState()).toMatchObject({ folders: [], volumeId: '' })
})

it('hides the old profile volumes before a delayed new profile response', async () => {
  await act(async () => root.render(createElement(IconRail)))
  expect(host.querySelector('[data-volume-id="X:"]')).not.toBeNull()
  const api = window.api.session.bind()
  Object.assign(api.library, { volumes: () => new Promise(() => {}) })
  await act(async () => useProfiles.setState({ activeId: 'B', generation: 1 }))
  expect(host.querySelector('[data-volume-id="X:"]')).toBeNull()
})

it('captures category rename identity when its dialog opens, not when Save is pressed', async () => {
  let current = true
  const old = window.api.session.bind(), rename = vi.fn(async () => {})
  Object.assign(old, { isCurrent: () => current, categories: { rename } })
  useLibrary.setState({ category: 'Tests' })
  await act(async () => root.render(createElement(SortBar)))
  await click(host.querySelector('[aria-label="Kategorie verwalten"]')!)
  await click([...document.querySelectorAll('button')].find(button => button.textContent === 'Umbenennen / Zusammenführen')!)
  const input = document.querySelector('[aria-label="Neuer Kategoriename"]')! as HTMLInputElement
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Changed'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  current = false
  const nextRename = vi.fn(async () => {})
  Object.assign(window.api.session, { bind: () => ({ isCurrent: () => true, categories: { rename: nextRename } }) })
  await click([...document.querySelectorAll('button')].find(button => button.textContent === 'Speichern')!)
  expect(rename).not.toHaveBeenCalled(); expect(nextRename).not.toHaveBeenCalled()
})
