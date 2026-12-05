import { create } from 'zustand'
import type { CloudInfo, MarkedItem, MediaItem } from '@shared/types'

interface CloudState {
  info: CloudInfo
  marks: MarkedItem[]
  myMarked: Set<string>
  loadInfo: () => Promise<void>
  setFolder: () => Promise<CloudInfo>
  switchFolder: (folder: string) => Promise<void>
  removeFolder: (folder: string) => Promise<void>
  clearFolder: () => Promise<void>
  refreshMarks: () => Promise<void>
  toggleMark: (item: MediaItem, note?: string) => Promise<void>
  isMine: (item: MediaItem) => boolean
}

function mineSet(marks: MarkedItem[], myFolder: string | null): Set<string> {
  const s = new Set<string>()
  if (!myFolder) return s
  for (const m of marks) if (m.markedBy === myFolder) s.add(m.media.path)
  return s
}

export const useCloud = create<CloudState>((set, get) => ({
  info: { folder: null, folders: [], myFolder: null },
  marks: [],
  myMarked: new Set(),

  loadInfo: async () => {
    const info = await window.api.cloud.get()
    set({ info })
    if (info.folder) await get().refreshMarks()
  },

  setFolder: async () => {
    const info = await window.api.cloud.setFolder()
    set({ info })
    if (info.folder) await get().refreshMarks()
    return info
  },

  switchFolder: async (folder) => {
    const info = await window.api.cloud.switchFolder(folder)
    set({ info, marks: [], myMarked: new Set() })
    if (info.folder) await get().refreshMarks()
  },

  removeFolder: async (folder) => {
    const info = await window.api.cloud.removeFolder(folder)
    set({ info, marks: [], myMarked: new Set() })
    if (info.folder) await get().refreshMarks()
  },

  clearFolder: async () => {
    await window.api.cloud.clearFolder()
    set({ info: { folder: null, folders: [], myFolder: null }, marks: [], myMarked: new Set() })
  },

  refreshMarks: async () => {
    const marks = await window.api.cloud.marks()
    set({ marks, myMarked: mineSet(marks, get().info.myFolder) })
  },

  toggleMark: async (item, note = '') => {
    if (get().myMarked.has(item.path)) await window.api.cloud.unmark(item.path)
    else await window.api.cloud.mark(item.path, note)
    await get().refreshMarks()
  },

  isMine: (item) => {
    const { folder, myFolder } = get().info
    if (!folder || !myFolder) return false
    const rel = item.path.slice(folder.length).replace(/^[\\/]+/, '')
    return rel.split(/[\\/]/)[0] === myFolder
  }
}))
