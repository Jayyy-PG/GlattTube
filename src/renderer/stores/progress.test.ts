import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLibrary, wireLibraryEvents } from './library'
import type { ImportProgress } from '@shared/types'
let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.(); cleanup = undefined; vi.useRealTimers(); vi.unstubAllGlobals() })
function setup() {
  let progress!: (p: ImportProgress) => void, files!: (p: any) => void
  let context = { __profile: 'A', __generation: 0 }
  const off = vi.fn(), refresh = vi.fn(async () => {})
  vi.stubGlobal('window', { api: {
    library: { cancelView: async () => {} },
    session: { isCurrent: (p: typeof context) => p.__profile === context.__profile && p.__generation === context.__generation },
    onFilesNew: (fn: typeof files) => { files = fn; return off },
    onFilesRemoved: () => off,
    onImportProgress: (fn: typeof progress) => { progress = fn; return off }
  } })
  useLibrary.setState({ importProgress: null, refresh, refreshCategories: refresh, refreshCounts: refresh })
  cleanup = wireLibraryEvents()
  return { off, refresh, files: (p: any) => files(p),
    switchTo: (profile: string, generation: number) => { context = { __profile: profile, __generation: generation }; useLibrary.getState().clearForProfileChange() },
    fire: (id: number, profile = 'A', generation = 0, status: ImportProgress['status'] = 'running') =>
      progress({ phase: 'scan', done: 10, total: null, operationId: id, status, context: { __profile: profile, __generation: generation } }) }
}
describe('progress renderer subscriptions', () => {
  it('keeps the import indicator active until both overlapping requests settle', async () => {
    let finishA!: (value: any) => void, finishB!: (value: any) => void
    const a = new Promise(resolve => { finishA = resolve }), b = new Promise(resolve => { finishB = resolve })
    const addFiles = vi.fn().mockReturnValueOnce(a).mockReturnValueOnce(b)
    vi.stubGlobal('window', { api: { session: { bind: () => ({ isCurrent: () => true, library: { addFiles } }) } } })
    useLibrary.setState({ counts: { video: 0, image: 0, sound: 0 }, refresh: async () => {}, refreshCategories: async () => {} })
    const first = useLibrary.getState().addFiles(), second = useLibrary.getState().addFiles()
    finishA({ video: 0, image: 0, sound: 0 }); await first
    expect(useLibrary.getState().importing).toBe(true)
    finishB({ video: 0, image: 0, sound: 0 }); await second
    expect(useLibrary.getState().importing).toBe(false)
  })
  it('ignores older task completions and previous profile generations', () => {
    const t = setup()
    t.fire(1); t.fire(2); t.fire(1, 'A', 0, 'completed')
    expect(useLibrary.getState().importProgress?.operationId).toBe(2)
    t.switchTo('B', 1); t.fire(2); expect(useLibrary.getState().importProgress).toBeNull()
    t.fire(3, 'B', 1); t.switchTo('A', 2); t.fire(2); expect(useLibrary.getState().importProgress).toBeNull()
    t.fire(4, 'A', 2); expect(useLibrary.getState().importProgress?.operationId).toBe(4)
  })
  it('disposes all subscriptions and pending refresh timers, including StrictMode rewiring', () => {
    vi.useFakeTimers(); const t = setup()
    t.files({ name: 'test.mp4' })
    const old = cleanup!; cleanup = wireLibraryEvents(); old()
    expect(t.off).toHaveBeenCalledTimes(3)
    cleanup(); vi.runAllTimers(); expect(t.refresh).not.toHaveBeenCalled()
    t.fire(1); expect(useLibrary.getState().importProgress).toBeNull()
  })
})
