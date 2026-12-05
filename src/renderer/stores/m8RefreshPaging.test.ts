import { afterEach, expect, it, vi } from 'vitest'
import { useLibrary } from './library'
import type { MediaItem } from '@shared/types'
const page = (offset: number) => Array.from({ length: 500 }, (_, n) => ({ id: String(offset + n) }) as MediaItem)
afterEach(() => { useLibrary.getState().clearForProfileChange(); vi.unstubAllGlobals() })

it('waits for a refreshing first page before deriving the next pagination offset', async () => {
  let answer!: (value: { items: MediaItem[]; totalCount: number }) => void
  const view = vi.fn(() => new Promise<{ items: MediaItem[]; totalCount: number }>(resolve => { answer = resolve }))
  const list = vi.fn(async ({ offset }: { offset: number }) => page(offset))
  vi.stubGlobal('window', { api: { library: { view, list, cancelView: async () => {} } } })
  useLibrary.setState({ items: [...page(0), ...page(500)], totalCount: 2000, hasMore: true, loading: false, loadingMore: false })
  const refreshing = useLibrary.getState().refresh()
  await useLibrary.getState().loadMore()
  expect(list).not.toHaveBeenCalled()
  answer({ items: page(0), totalCount: 2000 }); await refreshing
  await useLibrary.getState().loadMore()
  expect(list).toHaveBeenCalledTimes(1)
  expect(list.mock.calls[0][0]).toMatchObject({ offset: 500, limit: 500 })
  expect(useLibrary.getState().items.map(item => item.id)).toEqual([...page(0), ...page(500)].map(item => item.id))
})

it('discards an older pending page after refresh even if that page finishes last', async () => {
  let answer!: (items: MediaItem[]) => void
  vi.stubGlobal('window', { api: { library: { cancelView: async () => {}, list: () => new Promise<MediaItem[]>(resolve => { answer = resolve }), view: async () => ({ items: page(0), totalCount: 2000 }) } } })
  useLibrary.setState({ items: page(0), totalCount: 2000, hasMore: true, loading: false, loadingMore: false })
  const pending = useLibrary.getState().loadMore()
  await useLibrary.getState().refresh(); answer(page(500)); await pending
  expect(useLibrary.getState().items).toHaveLength(500)
  expect(useLibrary.getState().loadingMore).toBe(false)
})
