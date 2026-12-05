import { create } from 'zustand'

export type PreviewPreference = 'system' | 'on' | 'off'
const KEY = 'gt.hoverPreview'
export function readPreviewPreference(): PreviewPreference {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'on' || value === 'off' ? value : 'system'
  } catch { return 'system' }
}
export function previewAllowed(preference: PreviewPreference, reducedMotion: boolean): boolean {
  return preference === 'on' || (preference === 'system' && !reducedMotion)
}

interface PreviewState {
  /** Id of the single card allowed to decode a hover preview right now. */
  activeId: string | null
  setActive: (id: string | null) => void
  preference: PreviewPreference
  setPreference: (preference: PreviewPreference) => void
}

/**
 * Hover previews play the ORIGINAL file, so each one costs a full-resolution
 * decode (and a network read for NAS libraries). Funnelling them through one
 * shared slot guarantees that at most one video element ever decodes, even when
 * the pointer sweeps across many cards and enter/leave events interleave.
 */
export const usePreview = create<PreviewState>((set) => ({
  activeId: null,
  preference: readPreviewPreference(),
  setPreference: (preference) => {
    // Keep the current session usable if browser storage is unavailable.
    try { localStorage.setItem(KEY, preference) } catch { /* no persistent storage */ }
    set({ preference, activeId: null })
  },
  setActive: (activeId) => set({ activeId })
}))
