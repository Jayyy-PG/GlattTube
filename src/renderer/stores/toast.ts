import { create } from 'zustand'

export type ToastKind = 'ok' | 'error' | 'success'

interface ToastState {
  message: string
  kind: ToastKind
  visible: boolean
  show: (message: string, kind?: ToastKind) => void
  hide: () => void
}

let timer: ReturnType<typeof setTimeout> | null = null

export const useToast = create<ToastState>((set) => ({
  message: '',
  kind: 'ok',
  visible: false,
  show: (message, kind = 'ok') => {
    set({ message, kind, visible: true })
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => set({ visible: false }), 2600)
  },
  hide: () => set({ visible: false })
}))

export const toast = (message: string, kind?: ToastKind): void =>
  useToast.getState().show(message, kind)
