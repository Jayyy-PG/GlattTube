import { afterEach, expect, it, vi } from 'vitest'
import { useLibrary } from './library'
afterEach(() => vi.unstubAllGlobals())
it('carries volume roots into initial and later pages and clears them at profile reset', async () => {
 const view = vi.fn(async (_filter: unknown) => ({ items: [], totalCount: 1000 }))
 const list = vi.fn(async (_filter: unknown) => [])
 vi.stubGlobal('window', { api: { library: { view, list, cancelView: async () => {} } } })
 useLibrary.setState(useLibrary.getInitialState())
 useLibrary.getState().setVolume('X:', ['X:/A', 'X:/B'])
 await Promise.resolve()
 await useLibrary.getState().loadMore()
 expect(view.mock.calls[0][0]).toMatchObject({ folders: ['X:/A', 'X:/B'], folder: undefined, directory: undefined })
 expect(list.mock.calls[0][0]).toMatchObject({ folders: ['X:/A', 'X:/B'] })
 useLibrary.getState().clearForProfileChange()
 expect(useLibrary.getState().folders).toEqual([]); expect(useLibrary.getState().volumeId).toBe('')
})
it('sets root/directory/category together in one paginated all-media query', async () => {
 const view = vi.fn(async (_filter: unknown) => ({ items: [], totalCount: 0 }))
 vi.stubGlobal('window', { api: { library: { view } } })
 useLibrary.setState({ category: 'Old', srcCategory: 'Old', type: 'video' })
 useLibrary.getState().setFilters({ type: 'all', folder: 'root', directory: 'root/sub', category: '', srcCategory: '' })
 await Promise.resolve()
 expect(view).toHaveBeenCalledOnce()
 expect(view.mock.calls[0][0]).toMatchObject({ type: undefined, folder: 'root', directory: 'root/sub', category: undefined, limit: 500 })
})

it('publishes a favourite edit to cards outside the loaded library prefix', () => {
 useLibrary.setState({ items: [] })
 useLibrary.getState().patchItem('playlist-only', { liked: true })
 expect(useLibrary.getState().likedById['playlist-only']).toBe(true)
})
it('reports a failed page without claiming an empty successful result', async () => {
 vi.stubGlobal('window', { api: { library: { view: async () => { throw new Error('DB unavailable') } } } })
 await useLibrary.getState().refresh()
 expect(useLibrary.getState().loading).toBe(false)
 expect(useLibrary.getState().error).toContain('DB unavailable')
})

it('does not issue a second view for identical navigation or favourites state', () => {
 const view=vi.fn(async (_filter:unknown)=>({items:[],totalCount:0}))
 vi.stubGlobal('window',{api:{library:{view}}})
 useLibrary.setState({type:'all',likedOnly:false})
 useLibrary.getState().setFilters({type:'all',likedOnly:false})
 useLibrary.getState().setLikedOnly(false)
 expect(view).not.toHaveBeenCalled()
})

it('signals an explicit search reset even when the committed search is already empty', () => {
 const view=vi.fn(async (_filter:unknown)=>({items:[],totalCount:0}))
 vi.stubGlobal('window',{api:{library:{view}}})
 useLibrary.setState({search:''})
 const version=useLibrary.getState().searchResetVersion
 useLibrary.getState().setFilters({search:''})
 expect(useLibrary.getState().searchResetVersion).toBe(version+1)
 expect(view).not.toHaveBeenCalled()
})
it('replaces an invalidated view when a navigation reset cancels uncommitted input', async () => {
 const view=vi.fn(async (_filter:unknown)=>({items:[],totalCount:0}))
 vi.stubGlobal('window',{api:{library:{view,cancelView:async()=>{}}}})
 useLibrary.setState({search:''})
 useLibrary.getState().cancelPendingView()
 useLibrary.getState().setFilters({search:''})
 await Promise.resolve()
 expect(view).toHaveBeenCalledOnce()
 expect(useLibrary.getState().loading).toBe(false)
})
