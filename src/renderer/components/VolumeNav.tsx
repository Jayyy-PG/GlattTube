import { useEffect, useState } from 'react'
import type { LibraryVolume } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { useProfiles } from '@/stores/profiles'
import { AppIcon } from './AppIcon'

/** Only registered sources are displayed; expanding never starts a scan. */
export function VolumeNav(): JSX.Element {
  const [volumes, setVolumes] = useState<LibraryVolume[]>([])
  const [loadedFor, setLoadedFor] = useState('')
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const version = useLibrary(s => s.version), counts = useLibrary(s => s.counts)
  const selected = useLibrary(s => s.volumeId)
  const activeId = useProfiles(s => s.activeId), generation = useProfiles(s => s.generation), switching = useProfiles(s => s.switching)
  const profileKey = `${activeId}:${generation}`
  const visibleVolumes = !switching && loadedFor === profileKey ? volumes : []
  useEffect(() => { setVolumes([]); setExpanded(new Set()); setError('') }, [activeId, generation, switching])
  useEffect(() => {
    if (switching) return
    const api = window.api.session.bind(); let alive = true
    void api.library.volumes().then(value => {
      if (alive && api.isCurrent()) { setVolumes(value); setLoadedFor(profileKey); setError('') }
    }).catch(() => { if (alive && api.isCurrent()) setError('Laufwerke konnten nicht geladen werden.') })
    return () => { alive = false }
  }, [version, counts, activeId, generation, switching])
  return <section aria-label="Laufwerke" className="py-3 border-t border-line">
    <h2 className="sidebar-label px-2 mb-2">Laufwerke</h2>
    {error && <p className="text-xs text-dim p-2" role="status">{error}</p>}
    {!error && !visibleVolumes.length && <p className="text-xs text-dim px-2">Keine registrierten Quellen</p>}
    {visibleVolumes.map(volume => <div key={volume.id}>
      <div className="flex items-center min-w-0">
        <button type="button" className="icon-button" aria-label={`Roots anzeigen: ${volume.label}`} aria-expanded={expanded.has(volume.id)} onClick={() => setExpanded(previous => { const next = new Set(previous); if (next.has(volume.id)) next.delete(volume.id); else next.add(volume.id); return next })}><AppIcon name={expanded.has(volume.id) ? 'chevron-down' : 'chevron-right'} /></button>
        <button type="button" data-volume-id={volume.id} title={volume.label} aria-current={selected === volume.id ? 'location' : undefined} className={`min-w-0 flex-1 text-left rounded-md px-2 py-2 text-sm ${selected === volume.id ? 'text-accent bg-accent/10' : 'text-dim hover:bg-panel2'}`} onClick={() => { useLibrary.getState().setVolume(volume.id, volume.roots); useUi.getState().setView('home') }}>
          <span className="block truncate">{volume.label}</span>
          {volume.available !== true && <span className="block text-xs text-dim">{volume.available === false ? 'Nicht verfügbar' : 'Verfügbarkeit unbekannt'}</span>}
        </button>
      </div>
      {expanded.has(volume.id) && <ul className="pl-8">{volume.roots.map(root => <li key={root}><button type="button" className="w-full truncate text-left text-xs text-dim hover:text-text py-2 pr-2" title={root} onClick={() => { useLibrary.getState().setDirectory(root, root); useUi.getState().setView('home') }}>{root}</button></li>)}</ul>}
    </div>)}
  </section>
}
