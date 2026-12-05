// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MediaItem } from '@shared/types'
import { PlayerTags } from './PlayerTags'
import { useLibrary } from '@/stores/library'
import { usePlayer } from '@/stores/player'

let host: HTMLDivElement, root: Root, current: boolean
const media = { id: 'a', title: 'A', tags: ['Existing'] } as MediaItem
const setTags = vi.fn(async (_id: string, _tags: string[]) => {})
const click = async (node: Element): Promise<void> => { await act(async () => { node.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
const render = async (item = media): Promise<void> => { await act(async () => root.render(createElement(PlayerTags, { key: item.id, item }))) }
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); current = true; setTags.mockReset(); setTags.mockResolvedValue()
  const api = { isCurrent: () => current, library: { tags: async () => ['Existing', 'Sport'], get: async () => media }, content: { setTags } }
  Object.assign(window, { api: { session: { bind: () => api } } })
  useLibrary.setState({ items: [media] }); usePlayer.setState({ open: true, queue: [media], index: 0 })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
it('persists only tags and updates the current item after acknowledgement', async () => {
  await render(); await click(host.querySelector('[aria-label="Tags"]')!)
  await click(document.querySelector('[aria-label="Tag Sport hinzufügen"]')!)
  expect(setTags).toHaveBeenCalledWith('a', ['Existing', 'Sport'])
  expect(usePlayer.getState().current()?.tags).toEqual(['Existing', 'Sport'])
  expect(useLibrary.getState().items[0].tags).toEqual(['Existing', 'Sport'])
  await click(document.querySelector('[aria-label="Tag Existing entfernen"]')!)
  expect(setTags).toHaveBeenLastCalledWith('a', ['Sport'])
})
it('retains acknowledged tags and shows a write failure without false success', async () => {
  setTags.mockRejectedValue(new Error('Database busy'))
  await render(); await click(host.querySelector('[aria-label="Tags"]')!)
  await click(document.querySelector('[aria-label="Tag Sport hinzufügen"]')!)
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('nicht gespeichert')
  expect(usePlayer.getState().current()?.tags).toEqual(['Existing'])
})
it('ignores a delayed acknowledgement after media navigation or profile invalidation', async () => {
  let finish!: () => void; setTags.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await render(); await click(host.querySelector('[aria-label="Tags"]')!)
  await click(document.querySelector('[aria-label="Tag Sport hinzufügen"]')!)
  const other = { ...media, id: 'b', tags: ['Other'] }; usePlayer.setState({ queue: [other], index: 0 }); current = false
  await render(other); await act(async () => finish())
  expect(usePlayer.getState().current()?.tags).toEqual(['Other'])
  expect(useLibrary.getState().items[0].tags).toEqual(['Existing'])
})
it('creates a tag with Enter, deduplicates case, and returns focus on Escape', async () => {
  await render(); const trigger = host.querySelector('[aria-label="Tags"]')!; await click(trigger)
  const input = document.querySelector('input[aria-label="Tags suchen oder erstellen"]')! as HTMLInputElement
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'New'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(setTags).toHaveBeenCalledWith('a', ['Existing', 'New'])
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[aria-label="Tags bearbeiten"]')).toBeNull(); expect(document.activeElement).toBe(trigger)
})
