// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Select } from './Select'
import { Modal } from './Modal'

let host: HTMLDivElement, root: Root
const options = [{ value: 'a', label: 'Audio' }, { value: 'b', label: 'Bilder' }, { value: 'c', label: 'Büro' }, { value: 'v', label: 'Videos' }]
const props = { label: 'Kategorie', value: 'a', options, onChange: () => {} }
const trigger = (): HTMLButtonElement => host.querySelector('[role="combobox"]')!
const key = async (key: string, shiftKey = false): Promise<KeyboardEvent> => { const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }); await act(async () => { trigger().dispatchEvent(event) }); return event }
const click = async (node: Element): Promise<void> => { await act(async () => { node.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null }) })
describe('Select boundary behavior', () => {
  it('contains a bottom-right popup inside an 880 by 600 viewport and recalculates on resize', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 880 }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    await act(async () => root.render(createElement(Select, props)))
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({ left: 840, top: 560, bottom: 594, right: 960, width: 120, height: 34 } as DOMRect)
    await click(trigger())
    const popup = document.querySelector('[role="listbox"]')! as HTMLElement
    expect(popup.parentElement).toBe(document.body)
    expect(popup.style.left).toBe('692px'); expect(popup.style.top).toBe('268px'); expect(popup.style.width).toBe('180px'); expect(popup.style.maxHeight).toBe('288px')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: 180 })
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({ left: 270, top: 140, bottom: 174, right: 390, width: 120, height: 34 } as DOMRect)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(popup.style.left).toBe('132px'); expect(popup.style.top).toBe('8px'); expect(popup.style.maxHeight).toBe('128px')
  })
  it('keeps a dialog popup within its focus boundary and Escape closes only the popup first', async () => {
    const dismissed = vi.fn()
    await act(async () => root.render(createElement(Modal, { title: 'Bearbeiten', onClose: dismissed, children: createElement(Select, props) })))
    trigger().focus(); await key('ArrowDown')
    expect(host.querySelector('[role="dialog"]')!.contains(document.querySelector('[role="listbox"]'))).toBe(true)
    await key('Escape')
    expect(document.querySelector('[role="listbox"]')).toBeNull(); expect(dismissed).not.toHaveBeenCalled(); expect(document.activeElement).toBe(trigger())
    await key('Escape'); expect(dismissed).toHaveBeenCalledOnce()
  })
  it('portals into fullscreen and dismisses when fullscreen ownership changes', async () => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: host })
    await act(async () => root.render(createElement(Select, props)))
    await click(trigger())
    expect(host.contains(document.querySelector('[role="listbox"]'))).toBe(true)
    await act(async () => { document.dispatchEvent(new Event('fullscreenchange')) })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })
  it('keeps the popup within a fullscreen subtree nested inside a dialog', async () => {
    const outer = document.createElement('div'); outer.setAttribute('role', 'dialog'); document.body.append(outer); outer.append(host)
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: host })
    await act(async () => root.render(createElement(Select, props)))
    await click(trigger())
    expect(host.contains(document.querySelector('[role="listbox"]'))).toBe(true)
    outer.replaceWith(host)
  })
  it('keeps a scrolled anchor popup within a very small viewport', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 160 }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: 120 })
    await act(async () => root.render(createElement(Select, props)))
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({ left: 200, top: 560, bottom: 594, right: 320, width: 120, height: 34 } as DOMRect)
    await click(trigger())
    const popup = document.querySelector('[role="listbox"]')! as HTMLElement
    expect(popup.style.top).toBe('8px'); expect(popup.style.maxHeight).toBe('104px'); expect(popup.style.left).toBe('8px'); expect(popup.style.width).toBe('144px')
  })
  it('cycles matching prefixes and commits a pointer selection with focus return', async () => {
    const values: string[] = []
    await act(async () => root.render(createElement(Select, { ...props, onChange: value => values.push(value) })))
    await key('b'); expect(document.getElementById(trigger().getAttribute('aria-activedescendant')!)!.textContent).toBe('Bilder')
    await key('b'); expect(document.getElementById(trigger().getAttribute('aria-activedescendant')!)!.textContent).toBe('Büro')
    await click(document.querySelectorAll('[role="option"]')[3])
    expect(values).toEqual(['v']); expect(document.activeElement).toBe(trigger()); expect(trigger().getAttribute('aria-expanded')).toBe('false')
  })
  it('leaves Tab default navigation intact and closes when disabled', async () => {
    await act(async () => root.render(createElement(Select, props)))
    await key('ArrowDown'); expect((await key('Tab', true)).defaultPrevented).toBe(false)
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    await key('ArrowDown'); await act(async () => root.render(createElement(Select, { ...props, disabled: true })))
    expect(trigger().disabled).toBe(true); expect(document.querySelector('[role="listbox"]')).toBeNull()
  })
})
