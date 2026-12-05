import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))
import { useAudio } from './audio'
import type { MediaItem } from '@shared/types'
const media = (id: number): MediaItem => ({ id: String(id), type: 'sound', path: `G:/fixture/${id}.wav`, title: String(id) } as MediaItem)
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
beforeEach(() => {
  vi.stubGlobal('window', { api: { content: { recordHistory: vi.fn() }, session: { bind: () => ({ isCurrent: () => true }) } } })
  vi.stubGlobal('Audio', class { src = ''; currentTime = 0; volume = 1; muted = false; paused = true; addEventListener() {}; play() { return Promise.resolve() }; pause() {} })
  useAudio.setState({ shuffle: true, repeat: 'off' })
})
afterEach(() => { useAudio.getState().stop(); vi.restoreAllMocks() })
describe('bounded-source shuffle rounds', () => {
  it('does not replay a singleton when repeat is off', async () => {
    const load = vi.fn(async () => [media(0)])
    useAudio.getState().playList([media(0)], 0, { paginatedSource: { offset: 0, totalCount: 1, load } })
    const history = window.api.content.recordHistory
    useAudio.getState().next(); await settle()
    expect(history).toHaveBeenCalledTimes(1); expect(load).not.toHaveBeenCalled()
  })
  it('stops after every source position has played once, even with adversarial random values', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const items = [media(0), media(1), media(2)]
    useAudio.getState().playList(items, 0, { paginatedSource: { offset: 0, totalCount: items.length, load: async offset => items.slice(offset, offset + 500) } })
    for (let index = 0; index < 4; index++) { useAudio.getState().next(); await settle() }
    expect(vi.mocked(window.api.content.recordHistory).mock.calls.map(([id]) => id)).toEqual(['0', '1', '2'])
  })
  it('reaches a whole collection across page boundaries without retaining media from previous pages', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const items = Array.from({ length: 1001 }, (_, index) => media(index))
    const load = vi.fn(async (offset: number) => items.slice(offset, offset + 500))
    useAudio.getState().playList(items.slice(0, 500), 0, { paginatedSource: { offset: 0, totalCount: items.length, load } })
    for (let index = 0; index < items.length + 1; index++) { useAudio.getState().next(); await settle(); expect(useAudio.getState().queue.length).toBeLessThanOrEqual(500) }
    const played = vi.mocked(window.api.content.recordHistory).mock.calls.map(([id]) => id)
    expect(played).toHaveLength(items.length); expect(new Set(played).size).toBe(items.length); expect(load.mock.calls.map(([offset]) => offset)).toEqual([500, 1000])
  })
  it('keeps a completed shuffle round exhausted after an explicit previous-track replay', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const items = [media(0), media(1)]
    useAudio.getState().playList(items, 0, { paginatedSource: { offset: 0, totalCount: 2, load: async offset => items.slice(offset, offset + 500) } })
    useAudio.getState().next(); await settle(); useAudio.getState().prev(); await settle(); useAudio.getState().next(); await settle()
    expect(vi.mocked(window.api.content.recordHistory).mock.calls.map(([id]) => id)).toEqual(['0', '1', '0'])
  })
  it('starts a fresh round only when repeat-all explicitly allows it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    useAudio.setState({ repeat: 'all' })
    const items = [media(0), media(1)]
    useAudio.getState().playList(items, 0, { paginatedSource: { offset: 0, totalCount: 2, load: async offset => items.slice(offset, offset + 500) } })
    useAudio.getState().next(); await settle(); useAudio.getState().next(); await settle()
    expect(vi.mocked(window.api.content.recordHistory).mock.calls.map(([id]) => id)).toEqual(['0', '1', '0'])
  })
})
