import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))
import { usePlayer } from './player'
import { useAudio } from './audio'
import type { MediaItem } from '@shared/types'
const item = (index: number, type: 'video' | 'sound' = 'video'): MediaItem => ({ id: String(index), path: `G:/fixture/${index}.mp4`, type, title: `Fixture ${index}`, tags: [] } as unknown as MediaItem)
const page = (offset: number, count = 500, type: 'video' | 'sound' = 'video'): MediaItem[] => Array.from({ length: count }, (_, index) => item(offset + index, type))
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
beforeEach(() => {
  vi.stubGlobal('window', { api: { content: { recordHistory: vi.fn() }, session: { bind: () => ({ isCurrent: () => true, content: { recordHistory: vi.fn() } }) } } })
  vi.stubGlobal('Audio', class { src = ''; currentTime = 0; volume = 1; muted = false; paused = true; addEventListener() {}; play() { return Promise.resolve() }; pause() {} })
})
afterEach(() => { usePlayer.getState().close(); useAudio.getState().stop(); vi.restoreAllMocks() })
describe('bounded independent playlist playback', () => {
  it('skips dedicated audio entries in mixed visual queues in both directions', async () => {
    usePlayer.getState().openMedia([item(0), item(1, 'sound'), { ...item(2), type: 'image' }], 0)
    usePlayer.getState().next(); await settle(); expect(usePlayer.getState().current()?.id).toBe('2')
    usePlayer.getState().prev(); await settle(); expect(usePlayer.getState().current()?.id).toBe('0')
  })

  it('replaces a video queue at page boundaries and can navigate back', async () => {
    const load = vi.fn(async (offset: number) => page(offset))
    usePlayer.getState().openMedia(page(0), 499, { paginatedSource: { offset: 0, totalCount: 1000, load } })
    usePlayer.getState().next(); await settle()
    expect(load).toHaveBeenCalledWith(500); expect(usePlayer.getState().current()?.id).toBe('500'); expect(usePlayer.getState().queue).toHaveLength(500)
    usePlayer.getState().prev(); await settle()
    expect(load).toHaveBeenLastCalledWith(0); expect(usePlayer.getState().current()?.id).toBe('499'); expect(usePlayer.getState().queue).toHaveLength(500)
  })
  it('does not replace a newer video queue when an older page returns', async () => {
    let resolve!: (value: MediaItem[]) => void
    usePlayer.getState().openMedia(page(0), 499, { paginatedSource: { offset: 0, totalCount: 1000, load: () => new Promise(result => { resolve = result }) } })
    usePlayer.getState().next(); usePlayer.getState().openMedia([item(2000)], 0)
    expect(resolve).toBeTypeOf('function'); resolve(page(500)); await settle(); expect(usePlayer.getState().current()?.id).toBe('2000')
  })
  it('crosses audio pages without importing the library queue', async () => {
    const load = vi.fn(async (offset: number) => page(offset, 500, 'sound'))
    useAudio.getState().playList(page(0, 500, 'sound'), 499, { paginatedSource: { offset: 0, totalCount: 1000, load } })
    useAudio.getState().next(); await settle()
    expect(load).toHaveBeenCalledWith(500); expect(useAudio.getState().current?.id).toBe('500'); expect(useAudio.getState().queue).toHaveLength(500)
    useAudio.getState().prev(); await settle(); expect(useAudio.getState().current?.id).toBe('499')
  })
  it('does not resume an obsolete audio page after stop', async () => {
    let resolve!: (value: MediaItem[]) => void
    useAudio.getState().playList(page(0, 500, 'sound'), 499, { paginatedSource: { offset: 0, totalCount: 1000, load: () => new Promise(result => { resolve = result }) } })
    useAudio.getState().next(); useAudio.getState().stop(); expect(resolve).toBeTypeOf('function'); resolve(page(500, 500, 'sound')); await settle()
    expect(useAudio.getState().current).toBeNull(); expect(useAudio.getState().queue).toHaveLength(0)
  })
})
