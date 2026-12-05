import { afterEach, describe, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[], listeners: new Map<string, Set<(e: any) => void>>() }))
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useEffect: (effect: () => void | (() => void)) => fixture.effects.push(effect) }))
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: () => null }) })
vi.mock('@/stores/player', async original => {
  const actual = await original<typeof import('@/stores/player')>()
  return { ...actual, usePlayer: Object.assign((selector?: (s: ReturnType<typeof actual.usePlayer.getState>) => unknown) => selector ? selector(actual.usePlayer.getState()) : actual.usePlayer.getState(), actual.usePlayer) }
})
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PlayerOverlay } from './PlayerOverlay'
import { ImageViewer } from './ImageViewer'
import { Modal } from '@/components/Modal'
import { usePlayer } from '@/stores/player'
import type { MediaItem } from '@shared/types'
function mountEffects(): (() => void)[] {
  return fixture.effects.splice(0).map(effect => effect()).filter((value): value is () => void => typeof value === 'function')
}
function setup(): void {
  fixture.listeners.clear(); fixture.effects.length = 0
  vi.stubGlobal('window', { api: { mediaOps: { audioTracks: async () => [] }, session: { bind: () => ({ isCurrent: () => true, mediaOps: { audioTracks: async () => [] } }) } },
    addEventListener: (key: string, handler: (e: any) => void) => { if (!fixture.listeners.has(key)) fixture.listeners.set(key, new Set()); fixture.listeners.get(key)!.add(handler) },
    removeEventListener: (key: string, handler: (e: any) => void) => fixture.listeners.get(key)?.delete(handler) })
  vi.stubGlobal('document', { fullscreenElement: null, activeElement: null, addEventListener: () => {}, removeEventListener: () => {} })
}
function key(key: string, target: object = {}): void {
  const event = { key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, stopPropagation() {}, stopImmediatePropagation() {} }
  for (const listener of fixture.listeners.get('keydown') ?? []) listener(event)
}
afterEach(() => vi.unstubAllGlobals())
describe('player keyboard ownership', () => {
  it.each(['video', 'image'] as const)('disables a %s arrow whose only earlier row was explicitly moved away', async type => {
    setup()
    const history = vi.fn()
    Object.assign(window.api, { content: { recordHistory: history } })
    Object.assign(window.api.session, { bind: () => ({ isCurrent: () => true, content: { recordHistory: history } }) })
    const original = { id: 'original', type, title: 'Moved', path: 'G:/original.mp4', tags: [] } as unknown as MediaItem
    const moved = { ...original, id: 'moved', path: 'G:/destination/moved.mp4' }
    const remaining = { ...original, id: 'remaining', path: 'G:/remaining.mp4' }
    usePlayer.getState().openMedia([original, remaining], 0, { paginatedSource: { offset: 0, totalCount: 2, load: async () => [moved, remaining], reload: async () => ({ offset: 0, totalCount: 2, items: [moved, remaining] }) } })
    await usePlayer.getState().dropCurrent({ movedPath: moved.path })
    const html = renderToStaticMarkup(createElement(type === 'video' ? PlayerOverlay : ImageViewer))
    expect(html.match(/<button[^>]*aria-label="Vorheriges"[^>]*>/)?.[0]).toContain('disabled=""')
    fixture.effects.length = 0
  })
  it.each(['video', 'image'] as const)('advances a %s queue only once per arrow key', type => {
    setup(); const next = vi.fn()
    usePlayer.setState({ open: true, queue: [{ id: 'one', type, title: 'Fixture', path: 'G:/fixture.mp4', filedate: 0, size: 1, tags: [] } as unknown as MediaItem], index: 0, next })
    renderToStaticMarkup(createElement(PlayerOverlay)); renderToStaticMarkup(createElement(ImageViewer))
    const cleanup = mountEffects(); key('ArrowRight'); expect(next).toHaveBeenCalledTimes(1); cleanup.forEach(fn => fn())
  })
  it('leaves arrow keys to focused native controls', () => {
    setup(); const next = vi.fn()
    usePlayer.setState({ open: true, queue: [{ id: 'one', type: 'video', title: 'Fixture', path: 'G:/fixture.mp4', filedate: 0, size: 1, tags: [] } as unknown as MediaItem], index: 0, next })
    renderToStaticMarkup(createElement(PlayerOverlay)); const cleanup = mountEffects()
    key('ArrowRight', { closest: () => ({ tagName: 'INPUT' }) }); expect(next).not.toHaveBeenCalled(); cleanup.forEach(fn => fn())
  })
})
describe('modal keyboard ownership', () => {
  it('dismisses only the topmost of two inline dialogs', () => {
    setup(); const parent = vi.fn(), child = vi.fn()
    renderToStaticMarkup(createElement(Modal, { title: 'Parent', onClose: parent, children: 'Parent content' }))
    renderToStaticMarkup(createElement(Modal, { title: 'Child', onClose: child, children: 'Child content' }))
    const cleanup = mountEffects(); key('Escape'); expect(child).toHaveBeenCalledTimes(1); expect(parent).not.toHaveBeenCalled(); cleanup.reverse().forEach(fn => fn())
  })
  it('keeps a busy dialog open and consumes its Escape', () => {
    setup(); const close = vi.fn()
    renderToStaticMarkup(createElement(Modal, { title: 'Export', onClose: close, dismissible: false, children: 'Running' }))
    const cleanup = mountEffects(); key('Escape'); expect(close).not.toHaveBeenCalled(); cleanup.forEach(fn => fn())
  })
  it('retains a dirty draft when discard is declined', () => {
    setup(); const close = vi.fn(), confirm = vi.fn(() => false)
    Object.assign(window, { confirm })
    renderToStaticMarkup(createElement(Modal, { title: 'Edit', onClose: close, dirty: true, children: 'Draft' }))
    const cleanup = mountEffects(); key('Escape'); expect(confirm).toHaveBeenCalledOnce(); expect(close).not.toHaveBeenCalled(); cleanup.forEach(fn => fn())
  })
  it('renders a labelled modal dialog', () => {
    setup(); const html = renderToStaticMarkup(createElement(Modal, { title: 'Einstellungen', onClose: () => {}, children: 'Settings' }))
    expect(html).toContain('role="dialog"'); expect(html).toContain('aria-modal="true"'); expect(html).toContain('aria-labelledby=')
  })
})
