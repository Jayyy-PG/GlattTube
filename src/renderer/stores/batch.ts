import { create } from 'zustand'

interface BatchState {
  active: boolean
  selected: Set<string>
  toggleActive: () => void
  toggle: (id: string) => void
  selectAll: (ids: string[]) => void
  clear: () => void
  exit: () => void
}

export const useBatch = create<BatchState>((set, get) => ({
  active: false,
  selected: new Set(),
  toggleActive: () => set((s) => ({ active: !s.active, selected: new Set() })),
  toggle: (id) => {
    const next = new Set(get().selected)
    next.has(id) ? next.delete(id) : next.add(id)
    set({ selected: next })
  },
  selectAll: (ids) => set({ selected: new Set(ids) }),
  clear: () => set({ selected: new Set() }),
  exit: () => set({ active: false, selected: new Set() })
}))
