// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskSnapshot } from '@shared/tasks'
vi.mock('@/components/IconRail', () => ({ IconRail: () => null }))
vi.mock('@/components/MediaGrid', () => ({ MediaGrid: () => null }))
vi.mock('@/components/SortBar', () => ({ SortBar: () => null }))
vi.mock('@/components/BatchBar', () => ({ BatchBar: () => null }))
vi.mock('./CategoriesView', () => ({ CategoriesView: () => null }))
vi.mock('./HistoryView', () => ({ HistoryView: () => null }))
vi.mock('./PlaylistsView', () => ({ PlaylistsView: () => null }))
vi.mock('./SoundList', () => ({ SoundList: () => null }))
vi.mock('@/features/cloud/CloudView', () => ({ CloudView: () => null }))
vi.mock('@/stores/library', async importOriginal => ({
  ...await importOriginal<typeof import('@/stores/library')>(),
  wireLibraryEvents: () => () => {}, initializeLibraryForProfile: async () => {}
}))
import { TubeView } from './TubeView'
import { useLibrary } from '@/stores/library'
import { useTasks } from '@/stores/tasks'
import { useProfiles } from '@/stores/profiles'
import { useUi } from '@/stores/ui'

let root: Root, host: HTMLDivElement
const snapshot = (rescanning: boolean, profile = 'A'): TaskSnapshot => ({
  sessionId: 'main', sequence: 1, context: { __profile: profile, __generation: 0 }, tasks: [], total: 0, offset: 0,
  summary: { label: 'Bereit', busy: rescanning, active: Number(rescanning), attention: 0, rescanning }
})
const button = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[aria-label="Neu scannen"]')!
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(window, { api: { session: { bind: () => ({ isCurrent: () => false }) } } })
  useUi.setState({ view: 'home' }); useProfiles.setState({ activeId: 'A', generation: 0, switching: false })
  useTasks.setState({ snapshot: snapshot(false), error: null })
  useLibrary.setState({ items: [], setLikedOnly: () => {}, rescan: async () => {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
describe('authoritative finite scan indicator', () => {
  it('recovers an active scan after remount and does not inherit it across profiles', async () => {
    useTasks.setState({ snapshot: snapshot(true) })
    await act(async () => root.render(createElement(TubeView)))
    expect(button().disabled).toBe(true)
    await act(async () => useProfiles.setState({ activeId: 'B', generation: 1 }))
    expect(button().disabled).toBe(false)
    await act(async () => useProfiles.setState({ activeId: 'A', generation: 2 }))
    expect(button().disabled).toBe(false)
  })
  it('clears a completed scan while its renderer refresh promise is still pending', async () => {
    let release!: () => void
    useLibrary.setState({ rescan: () => new Promise<void>(resolve => { release = resolve }) })
    await act(async () => root.render(createElement(TubeView)))
    await act(async () => button().click())
    try {
      await act(async () => useTasks.setState({ snapshot: snapshot(true) }))
      expect(button().disabled).toBe(true)
      await act(async () => useTasks.setState({ snapshot: snapshot(false) }))
      expect(button().disabled).toBe(false)
    } finally { await act(async () => release()) }
  })
})
