import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))
import { usePlayer } from './player'
import { useLibrary } from './library'
import type { MediaItem, LibraryFilter } from '@shared/types'
const media = (id: number, type: MediaItem['type'] = 'video'): MediaItem => ({ id: String(id), path: `G:/fixture/${id}.mp4`, type, title: String(id), tags: ['kept'], liked: true } as unknown as MediaItem)
let records: MediaItem[]
let history: ReturnType<typeof vi.fn>
let list: ReturnType<typeof vi.fn>
const originalLibrary = useLibrary.getState()
const refreshPrefix = (): void => useLibrary.setState({ items: records.slice(0, 500), totalCount: records.length, hasMore: records.length > 500, loading: false, loadingMore: false })
beforeEach(() => {
  records = []; history = vi.fn(); list = vi.fn(async (filter: LibraryFilter) => records.slice(filter.offset, (filter.offset ?? 0) + (filter.limit ?? 500)))
  vi.stubGlobal('window', { api: { content: { recordHistory: history }, library: { list }, session: { bind: () => ({ isCurrent: () => true, content: { recordHistory: history } }) } } })
  useLibrary.setState({ items: [], totalCount: 0, hasMore: false, loading: false, loadingMore: false })
})
afterEach(() => { usePlayer.getState().close(); useLibrary.setState(originalLibrary); vi.unstubAllGlobals() })
describe('visual player mutation recovery', () => {
  it('moves past audio to the next visual item after confirmed removal', async () => {
    usePlayer.getState().openMedia([media(0), media(1, 'sound'), media(2)], 0, { paginated: true })
    await usePlayer.getState().dropCurrent()
    expect(usePlayer.getState().current()?.id).toBe('2'); expect(history).not.toHaveBeenCalledWith('1')
  })
  it('falls back to a preceding visual item and closes when only audio remains', async () => {
    usePlayer.getState().openMedia([media(0), media(1, 'sound'), media(2), media(3, 'sound')], 2)
    await usePlayer.getState().dropCurrent(); expect(usePlayer.getState().current()?.id).toBe('0')
    await usePlayer.getState().dropCurrent(); expect(usePlayer.getState().open).toBe(false); expect(usePlayer.getState().current()).toBeNull()
  })
  it('uses the refreshed raw library prefix across consecutive removals beyond page two', async () => {
    records = Array.from({ length: 2002 }, (_, index) => media(index))
    usePlayer.getState().openMedia(records.slice(0, 1500), 1498, { paginated: true })
    records = records.filter(item => item.id !== '1498'); refreshPrefix()
    await usePlayer.getState().dropCurrent(); expect(usePlayer.getState().current()?.id).toBe('1499')
    records = records.filter(item => item.id !== '1499'); refreshPrefix()
    await usePlayer.getState().dropCurrent(); expect(usePlayer.getState().current()?.id).toBe('1500')
    expect(list.mock.calls.map(([filter]) => filter.offset)).toEqual([500, 1000])
    const ids = usePlayer.getState().queue.map(item => item.id); expect(new Set(ids).size).toBe(ids.length); expect(ids).not.toContain('1498'); expect(ids).not.toContain('1499')
    expect(usePlayer.getState().current()).toMatchObject({ liked: true, tags: ['kept'] })
  })
  it('reloads authoritative independent page metadata after a boundary deletion', async () => {
    records = Array.from({ length: 1000 }, (_, index) => media(index))
    const reload = vi.fn(async (offset: number) => ({ offset, totalCount: records.length, items: records.slice(offset, offset + 500) }))
    usePlayer.getState().openMedia(records.slice(0, 500), 499, { paginatedSource: { offset: 0, totalCount: records.length, load: async offset => records.slice(offset, offset + 500), reload } })
    records = records.filter(item => item.id !== '499')
    await usePlayer.getState().dropCurrent()
    expect(reload).toHaveBeenCalledWith(499); expect(usePlayer.getState().current()?.id).toBe('500'); expect(usePlayer.getState().paginatedSource).toMatchObject({ offset: 499, totalCount: 999 }); expect(usePlayer.getState().queue.length).toBeLessThanOrEqual(500)
    records = records.filter(item => item.id !== '500'); await usePlayer.getState().dropCurrent()
    expect(usePlayer.getState().current()?.id).toBe('501'); expect(usePlayer.getState().paginatedSource).toMatchObject({ offset: 499, totalCount: 998 }); expect(usePlayer.getState().queue.length).toBeLessThanOrEqual(500)
  })
  it('preserves an unchanged source count after move and skips the migrated row', async () => {
    records = [media(0), media(1), media(2)]
    const reload = vi.fn(async (offset: number) => ({ offset, totalCount: records.length, items: records.slice(offset, offset + 500) }))
    usePlayer.getState().openMedia(records, 0, { paginatedSource: { offset: 0, totalCount: 3, load: async offset => records.slice(offset, offset + 500), reload } })
    records = [{ ...media(900), path: 'G:/destination/moved.mp4' }, media(1), media(2)]
    await usePlayer.getState().dropCurrent({ movedPath: records[0].path })
    expect(usePlayer.getState().current()?.id).toBe('1'); expect(usePlayer.getState().paginatedSource?.totalCount).toBe(3)
    usePlayer.getState().prev(); await Promise.resolve(); expect(usePlayer.getState().current()?.id).toBe('1')
  })
  it('does not install a mutation reload after another queue opens', async () => {
    let resolve!: (result: { items: MediaItem[]; offset: number; totalCount: number }) => void
    usePlayer.getState().openMedia([media(0), media(1)], 0, { paginatedSource: { offset: 0, totalCount: 2, load: async () => [], reload: () => new Promise(done => { resolve = done }) } })
    const dropping = usePlayer.getState().dropCurrent()
    usePlayer.getState().openMedia([media(900)], 0)
    resolve({ items: [media(1)], offset: 0, totalCount: 1 }); await dropping
    expect(usePlayer.getState().current()?.id).toBe('900'); expect(usePlayer.getState().paginatedSource).toBeNull()
  })
  it('falls back safely when deleting the final item of a later independent page', async () => {
    records = Array.from({ length: 501 }, (_, index) => media(index))
    const reload = vi.fn(async (offset: number) => ({ offset, totalCount: records.length, items: records.slice(offset, offset + 500) }))
    usePlayer.getState().openMedia([records[500]], 0, { paginatedSource: { offset: 500, totalCount: 501, load: async offset => records.slice(offset, offset + 500), reload } })
    records.pop(); await usePlayer.getState().dropCurrent()
    expect(usePlayer.getState().current()?.id).toBe('499'); expect(usePlayer.getState().paginatedSource?.totalCount).toBe(500)
  })
})
