import { create } from 'zustand'

const VOL_KEY = 'gt.volume'
const MUTE_KEY = 'gt.muted'
const SINK_KEY = 'gt.sinkId'

function num(key: string, fallback: number): number {
  const stored = localStorage.getItem(key)
  if (stored === null) return fallback
  const v = Number(stored)
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : fallback
}

interface MediaPrefs {
  volume: number
  muted: boolean
  /** Selected audio output device id ('' = system default). */
  sinkId: string
  setVolume: (v: number) => void
  setMuted: (m: boolean) => void
  setSinkId: (id: string) => void
  /** Apply current prefs to a media element (volume, muted, output device). */
  apply: (el: HTMLMediaElement) => void
}

export const useMediaPrefs = create<MediaPrefs>((set, get) => ({
  volume: num(VOL_KEY, 1),
  muted: localStorage.getItem(MUTE_KEY) === '1',
  sinkId: localStorage.getItem(SINK_KEY) ?? '',
  setVolume: (v) => {
    const vol = Math.min(1, Math.max(0, v))
    localStorage.setItem(VOL_KEY, String(vol))
    set({ volume: vol })
  },
  setMuted: (m) => {
    localStorage.setItem(MUTE_KEY, m ? '1' : '0')
    set({ muted: m })
  },
  setSinkId: (id) => {
    localStorage.setItem(SINK_KEY, id)
    set({ sinkId: id })
  },
  apply: (el) => {
    const { volume, muted, sinkId } = get()
    el.volume = volume
    el.muted = muted
    const withSink = el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }
    if (sinkId && typeof withSink.setSinkId === 'function') {
      void withSink.setSinkId(sinkId).catch(() => undefined)
    }
  }
}))
