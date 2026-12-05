import { useRef } from 'react'
import { usePlayer } from '@/stores/player'
import { useMediaPrefs } from '@/stores/mediaPrefs'
import { fileUrl } from '@/lib/url'

export function MiniPlayer(): JSX.Element | null {
  const mini = usePlayer((s) => s.mini)
  const expandMini = usePlayer(s => s.expandMini)
  const closeMini = usePlayer(s => s.closeMini)
  const applyPrefs = useMediaPrefs((s) => s.apply)
  const setVolume = useMediaPrefs((s) => s.setVolume)
  const setMuted = useMediaPrefs((s) => s.setMuted)
  const videoRef = useRef<HTMLVideoElement>(null)

  if (!mini) return null

  const expand = (): void => expandMini(videoRef.current?.currentTime ?? mini.time)

  return (
    <section aria-label="Mini-Videoplayer" className="fixed bottom-4 right-4 z-[60] w-80 max-w-[calc(100vw-32px)] rounded-xl overflow-hidden bg-panel border border-line shadow-2xl">
      <div className="relative">
        <video
          ref={videoRef}
          src={fileUrl(mini.item.path)}
          autoPlay
          controls
          onLoadedMetadata={() => {
            if (videoRef.current) {
              applyPrefs(videoRef.current)
              videoRef.current.currentTime = mini.time
            }
          }}
          onVolumeChange={() => {
            const v = videoRef.current
            if (!v) return
            setVolume(v.volume)
            setMuted(v.muted)
          }}
          aria-label={mini.item.title}
          className="w-full aspect-video object-contain block bg-black"
        />
        <div className="absolute top-1 right-1 flex gap-1">
          <button
            type="button"
            onClick={expand}
            aria-label="Maximieren"
            className="w-8 h-8 grid place-items-center rounded bg-black/60 text-white hover:bg-black/80"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" /><line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" /></svg>
          </button>
          <button
            type="button"
            onClick={closeMini}
            aria-label="Schliessen"
            className="w-8 h-8 grid place-items-center rounded bg-black/60 text-white hover:bg-black/80"
          >
            ✕
          </button>
        </div>
      </div>
      <div className="px-3 py-2 text-xs text-text truncate">{mini.item.title}</div>
    </section>
  )
}
