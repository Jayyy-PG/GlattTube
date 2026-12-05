import { afterEach, expect, it, vi } from 'vitest'
import { useLibrary } from './library'
import type { LibraryView, MediaItem } from '@shared/types'
afterEach(() => vi.unstubAllGlobals())
it('invalidates an outstanding view as soon as input changes, before the debounced replacement is sent', async () => {
  let reply!: (view: LibraryView) => void
  const cancel = vi.fn(async () => {})
  vi.stubGlobal('window', { api: { library: { view: () => new Promise<LibraryView>(resolve => { reply = resolve }), cancelView: cancel } } })
  useLibrary.setState({ items: [{ id: 'retained' } as MediaItem] })
  const old = useLibrary.getState().refresh()
  const invalidate = (useLibrary.getState() as unknown as { cancelPendingView: () => void }).cancelPendingView
  expect(invalidate).toBeTypeOf('function')
  invalidate()
  reply({ items: [{ id: 'obsolete' } as MediaItem], totalCount: 1 })
  await old
  expect(cancel).toHaveBeenCalledOnce()
  expect(useLibrary.getState().items.map(item => item.id)).toEqual(['retained'])
  expect(useLibrary.getState().loading).toBe(true)
})
