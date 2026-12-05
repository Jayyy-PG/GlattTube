import { afterEach, expect, it, vi } from 'vitest'
import { useLibrary } from './library'
import type { LibraryFilter, MediaItem } from '@shared/types'
afterEach(() => { useLibrary.getState().clearForProfileChange(); vi.unstubAllGlobals() })
it('bounds a jump to row 100000 to one page while retaining incremental navigation', async () => {
  const requests: LibraryFilter[] = []
  vi.stubGlobal('window', { api: { library: { cancelView: async () => {}, list: async (filter: LibraryFilter) => {
    requests.push(filter)
    return Array.from({ length: filter.limit! }, (_, n) => ({ id: String(filter.offset! + n) }) as MediaItem)
  } } } })
  useLibrary.setState({ items: [], hasMore: true, loading: false, loadingMore: false, totalCount: 100000 })
  await useLibrary.getState().loadMore(100000)
  expect(requests[0]).toMatchObject({ limit: 500, offset: 0 })
  expect(useLibrary.getState().items).toHaveLength(500)
  await useLibrary.getState().loadMore(100000)
  expect(requests[1]).toMatchObject({ limit: 500, offset: 500 })
  expect(new Set(useLibrary.getState().items.map(item => item.id)).size).toBe(1000)
})
