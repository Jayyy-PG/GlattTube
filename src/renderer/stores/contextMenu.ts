import { create } from 'zustand'
import type { MediaItem } from '@shared/types'

/** Optional playlist context so the menu can offer "remove from this playlist". */
export interface CtxPlaylist {
  id: string
  name: string
  /** Called after the item is removed from the playlist (to refresh the view). */
  onChanged: () => void
}

interface ContextMenuState {
  item: MediaItem | null
  x: number
  y: number
  playlist: CtxPlaylist | null
  open: (item: MediaItem, x: number, y: number, playlist?: CtxPlaylist) => void
  close: () => void
}

/** Right-click menu for a single media item (video/image/sound). */
export const useContextMenu = create<ContextMenuState>((set) => ({
  item: null,
  x: 0,
  y: 0,
  playlist: null,
  open: (item, x, y, playlist) => set({ item, x, y, playlist: playlist ?? null }),
  close: () => set({ item: null, playlist: null })
}))
