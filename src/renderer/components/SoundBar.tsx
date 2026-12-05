import { useAudio } from '@/stores/audio'
import { useMediaPrefs } from '@/stores/mediaPrefs'
import { fmtDur } from '@/lib/format'
import { AudioOutputMenu } from './AudioOutputMenu'

function AudioTimeline(): JSX.Element {
  const currentTime = useAudio(s => s.currentTime)
  const duration = useAudio(s => s.duration)
  const seek = useAudio(s => s.seek)
  return <div className="flex items-center gap-2 w-full text-xs text-dim tabular-nums">
    <span className="w-10 text-right shrink-0">{fmtDur(currentTime)}</span>
    <input type="range" min={0} max={duration || 0} step={0.1} value={Math.min(currentTime, duration || 0)}
      onChange={event => seek(Number(event.target.value))} className="flex-1 min-w-0 accent-accent h-4"
      aria-label="Wiedergabeposition" aria-valuetext={`${fmtDur(currentTime)} von ${fmtDur(duration)}`} />
    <span className="w-10 shrink-0">{fmtDur(duration)}</span>
  </div>
}

export function SoundBar(): JSX.Element | null {
  const current = useAudio(s => s.current)
  const playing = useAudio(s => s.playing)
  const shuffle = useAudio(s => s.shuffle)
  const repeat = useAudio(s => s.repeat)
  const toggle = useAudio(s => s.toggle)
  const next = useAudio(s => s.next)
  const prev = useAudio(s => s.prev)
  const setVolume = useAudio(s => s.setVolume)
  const toggleMute = useAudio(s => s.toggleMute)
  const setShuffle = useAudio(s => s.setShuffle)
  const cycleRepeat = useAudio(s => s.cycleRepeat)
  const setSink = useAudio(s => s.setSink)
  const stop = useAudio(s => s.stop)
  const volume = useMediaPrefs(s => s.volume)
  const muted = useMediaPrefs(s => s.muted)
  const sinkId = useMediaPrefs(s => s.sinkId)
  if (!current) return null
  return <section aria-label="Audioplayer" className="shrink-0 bg-panel border-t border-line px-4 py-2.5 grid grid-cols-[minmax(140px,1fr)_minmax(240px,2fr)_minmax(170px,1fr)] gap-4 items-center">
    <div className="flex items-center gap-3 min-w-0">
      <div className="w-11 h-11 rounded-lg bg-accent/10 text-accent border border-accent/20 grid place-items-center shrink-0" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
      </div>
      <div className="min-w-0"><div className="text-sm text-text font-medium truncate" title={current.title}>{current.title}</div><div className="text-xs text-dim truncate">Audio{current.category ? ` · ${current.category}` : ''}</div></div>
    </div>
    <div className="flex flex-col items-center gap-1 min-w-0">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setShuffle(!shuffle)} title="Zufallswiedergabe" aria-label="Zufallswiedergabe" aria-pressed={shuffle} className={`icon-button ${shuffle ? 'text-accent bg-accent/10' : ''}`}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 5h3l12 14h3M17 15l4 4-4 4M3 19h3l4-5M14 9l4-4h3M17 1l4 4-4 4"/></svg>
        </button>
        <button type="button" onClick={prev} title="Vorheriger Titel / neu starten" aria-label="Vorheriger Titel / neu starten" className="icon-button"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4"/><rect x="5" y="4" width="2" height="16"/></svg></button>
        <button type="button" onClick={toggle} aria-label={playing ? 'Pause' : 'Wiedergabe'} className="w-9 h-9 grid place-items-center rounded-full bg-accent text-on-accent hover:bg-accent-hover">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">{playing ? <><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></> : <polygon points="6 4 20 12 6 20"/>}</svg>
        </button>
        <button type="button" onClick={next} title="Nächster Titel" aria-label="Nächster Titel" className="icon-button"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20"/><rect x="17" y="4" width="2" height="16"/></svg></button>
        <button type="button" onClick={cycleRepeat} title={repeat === 'one' ? 'Titel wiederholen' : repeat === 'all' ? 'Alle wiederholen' : 'Wiederholen: aus'} aria-label={repeat === 'one' ? 'Titel wiederholen' : repeat === 'all' ? 'Alle wiederholen' : 'Wiederholen: aus'} aria-pressed={repeat !== 'off'} className={`icon-button relative ${repeat !== 'off' ? 'text-accent bg-accent/10' : ''}`}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3"/></svg>{repeat === 'one' && <span className="absolute -top-0.5 right-0 text-[10px] font-bold">1</span>}
        </button>
      </div>
      <AudioTimeline />
    </div>
    <div className="flex items-center gap-1 justify-end min-w-0">
      <button type="button" onClick={toggleMute} aria-label={muted ? 'Ton einschalten' : 'Stummschalten'} aria-pressed={muted} className="icon-button" title={muted ? 'Ton einschalten' : 'Stummschalten'}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M11 5 6 9H2v6h4l5 4z"/>{muted ? <path d="m17 9 5 6m0-6-5 6"/> : <path d="M16 8a6 6 0 0 1 0 8"/>}</svg>
      </button>
      <input type="range" min={0} max={1} step={0.02} value={muted ? 0 : volume} onChange={event => setVolume(Number(event.target.value))} className="w-16 xl:w-24 accent-accent h-4 min-w-0" aria-label="Lautstärke" aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} Prozent`} />
      <AudioOutputMenu sinkId={sinkId} onPick={setSink} up />
      <button type="button" onClick={stop} aria-label="Audiowiedergabe beenden" title="Audiowiedergabe beenden" className="icon-button">✕</button>
    </div>
  </section>
}
