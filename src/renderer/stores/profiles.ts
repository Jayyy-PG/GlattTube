import { create } from 'zustand'
import type { MediaCounts, ProfileMeta } from '@shared/types'
import { useLibrary } from './library'
import { usePlayer } from './player'
import { useAudio } from './audio'
import { useBatch } from './batch'
import { useContextMenu } from './contextMenu'
import { toast } from './toast'
import { usePreview } from './preview'
import { applyProfileTheme } from '@/lib/profileTheme'

let loadSequence = 0

interface ProfilesState {
  profiles: ProfileMeta[]
  activeId: string
  loading: boolean
  /**
   * True from the moment a switch (or removal of the active profile) starts
   * until the UI shows the profile the main process actually has open. While
   * true the app renders an opaque overlay: no old-profile card is visible or
   * actionable under the new profile's name.
   */
  switching: boolean
  /** Bumped after every switch attempt: views/dialogs holding media of the old profile reset on it. */
  generation: number
  load: () => Promise<void>
  create: (name: string, opts?: { color?: string; icon?: string; archiveMode?: boolean }) => Promise<void>
  rename: (id: string, name: string) => Promise<void>
  setAppearance: (id: string, opts: { color?: string; icon?: string }) => Promise<void>
  setArchiveMode: (id: string, archiveMode: boolean) => Promise<void>
  remove: (id: string) => Promise<void>
  switchTo: (id: string) => Promise<void>
}

export const useProfiles = create<ProfilesState>((set, get) => ({
  profiles: [],
  activeId: '',
  loading: false,
  switching: false,
  generation: 0,

  load: async () => {
    const sequence = ++loadSequence
    const [profiles, context] = await Promise.all([
      window.api.profiles.list(),
      window.api.profiles.context()
    ])
    const activeId = context.__profile
    if (sequence !== loadSequence) return
    // Publish readiness only after profile-bound IPC can use this context.
    // Switches bind their confirmed context in reloadLibrary instead.
    if (!get().switching) window.api.session.setProfile(activeId, context)
    applyProfileTheme(profiles.find(p => p.id === activeId)?.color)
    set({ profiles, activeId })
  },

  create: async (name, opts) => {
    await window.api.profiles.create(name, opts)
    await get().load()
  },

  rename: async (id, name) => {
    await window.api.profiles.rename(id, name)
    await get().load()
  },

  setAppearance: async (id, opts) => {
    await window.api.profiles.setAppearance(id, opts)
    await get().load()
  },

  setArchiveMode: async (id, archiveMode) => {
    await window.api.profiles.setArchiveMode(id, archiveMode)
    await get().load()
  },

  remove: async (id) => {
    const wasActive = id === get().activeId
    if (wasActive) beginSwitch(set)
    try {
      const res = await window.api.profiles.remove(id)
      if (!res.ok) {
        toast(res.error ?? 'Profil konnte nicht entfernt werden', 'error')
        if (wasActive) await reloadLibrary(res.counts)
        return
      }
      // Removing the active profile switched the main process to another
      // one: show THAT profile everywhere, exactly like a normal switch.
      if (res.switched) await reloadLibrary(res.counts)
      await get().load()
    } finally {
      if (wasActive) await endSwitch(set, get)
      else set({ loading: false })
    }
  },

  /**
   * Switch profiles end to end. Every piece of state that could show the OLD
   * profile's media — the grid, the player, the audio player, batch
   * selection, the open context menu — is reset BEFORE the new profile's
   * counts/categories/first page load, so there is never a frame where the
   * old profile's cards are visible under the new profile's name. A refused
   * switch (main process busy, or the DB failed to open) keeps the current
   * profile and reloads its library.
   */
  switchTo: async (id) => {
    if (id === get().activeId || get().switching) return
    beginSwitch(set)
    try {
      const res = await window.api.profiles.switch(id)
      await get().load() // activeId now mirrors the main process, switched or not
      await reloadLibrary(res.counts)
      if (!res.ok) {
        toast(res.error ?? 'Profilwechsel fehlgeschlagen', 'error')
        return
      }
      const profile = get().profiles.find((p) => p.id === res.activeId)
      if (profile) toast(`Profil „${profile.name}" aktiv`)
    } catch (e) {
      toast(`Profilwechsel fehlgeschlagen: ${(e as Error).message}`, 'error')
      await get().load()
      await reloadLibrary()
    } finally {
      await endSwitch(set, get)
    }
  }
}))

type SetState = (partial: Partial<ProfilesState>) => void

/**
 * Before the main process is even asked: hide/clear everything of the old
 * profile and make every profile-bound IPC call fail (empty context), so a
 * batch loop or delayed handler can't act on the old profile mid-switch.
 */
function beginSwitch(set: SetState): void {
  ++loadSequence // Invalidate startup/appearance reads captured before this switch.
  // Most critical first: invalidate the IPC context and drop the old grid,
  // before anything that could throw (player/audio teardown).
  window.api.session.setProfile('')
  useLibrary.getState().clearForProfileChange()
  set({ loading: true, switching: true })
  resetMediaState()
}

/** The UI now shows whatever profile the main process really has open (also after a failure). */
async function endSwitch(set: SetState, get: () => ProfilesState): Promise<void> {
  const context = await window.api.profiles.context().catch(() => undefined)
  const activeId = context?.__profile ?? get().activeId
  window.api.session.setProfile(activeId, context)
  set({ activeId, loading: false, switching: false, generation: get().generation + 1 })
}

/** Close/reset anything that could still reference the old profile's media. */
function resetMediaState(): void {
  usePreview.getState().setActive(null)
  usePlayer.setState({ open: false, queue: [], index: -1, mini: null, paginated: false, paginatedSource: null })
  useAudio.getState().stop()
  useBatch.getState().exit()
  useContextMenu.getState().close()
}

/** Reload grid, counts and categories for whichever profile the main process now has open. */
async function reloadLibrary(counts?: MediaCounts): Promise<void> {
  // Main has finished switching (or restored A). Bind that confirmed context
  // before the new profile-bound view read; old action tokens remain invalid.
  const context = await window.api.profiles.context()
  window.api.session.setProfile(context.__profile, context)
  const lib = useLibrary.getState()
  const view = lib.resetFilters()
  if (counts) useLibrary.setState({ counts })
  else await lib.refreshCounts()
  await lib.refreshCategories()
  await view
}
