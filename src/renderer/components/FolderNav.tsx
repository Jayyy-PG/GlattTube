import { useEffect, useRef, useState } from 'react'
import type { DirectoryChildren, DirectoryNode, DirectoryRoot } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { AppIcon } from './AppIcon'
import { VolumeNav } from './VolumeNav'
import { hasOpenDialog } from './dialogFocus'

function FolderBranch({ node, depth, revision, hidden, onRootMenu }: { node: DirectoryNode; depth: number; revision: string; hidden?: boolean; onRootMenu?: () => void }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [result, setResult] = useState<DirectoryChildren | null>(null)
  const [retry, setRetry] = useState(0)
  const [limit, setLimit] = useState(100)
  const folder = useLibrary(s => s.folder)
  const directory = useLibrary(s => s.directory)
  const setDirectory = useLibrary(s => s.setDirectory)
  const selected = directory ? directory === node.path : folder === node.path
  useEffect(() => {
    if (!expanded) return
    const api = window.api.session.bind(); let alive = true
    const accept = (value: DirectoryChildren): void => {
      if (alive && api.isCurrent()) setResult(previous => value.available ? value : { ...value, children: previous?.children ?? [] })
    }
    // Retain keyed child branches while refreshing. Unmounting them here loses
    // nested expansion; only an authoritative successful listing prunes nodes.
    void api.library.directoryChildren(node.root, node.path).then(accept).catch(() => accept({ available: false, children: [], error: 'Ordner nicht verfügbar.' }))
    return () => { alive = false }
  }, [expanded, revision, retry, node.root, node.path])
  return <div>
    <div className={`flex items-center min-w-0 rounded-md ${selected ? 'bg-accent/15 text-accent' : 'text-dim hover:bg-panel2 hover:text-text'}`} style={{ paddingLeft: Math.min(depth, 8) * 12 }}>
      <button type="button" className="shrink-0 w-8 h-9 grid place-items-center" aria-label={`${expanded ? 'Zuklappen' : 'Aufklappen'}: ${node.name}`} aria-expanded={expanded} onClick={() => setExpanded(v => !v)}><AppIcon name={expanded ? 'chevron-down' : 'chevron-right'} /></button>
      <button type="button" data-folder-path={node.path} title={node.path} aria-current={selected ? 'location' : undefined} className={`flex items-center gap-2 min-w-0 flex-1 py-2 text-left text-[14px] ${hidden ? 'line-through opacity-60' : ''}`} onClick={() => { setDirectory(node.root, node.path); useUi.getState().setView('home') }}><AppIcon name="folder" /><span className="truncate">{node.name}</span></button>
      {onRootMenu && <button type="button" className="w-8 h-9 grid place-items-center shrink-0" aria-label={`Ordneraktionen: ${node.name}`} onClick={onRootMenu}><AppIcon name="more" /></button>}
    </div>
    {expanded && (!result ? <p className="text-xs text-dim pl-7 py-1" role="status">Ordner laden…</p> : <>
      {!result.available && <div className="text-xs text-dim pl-7 py-1"><p>{result.error}</p><button type="button" className="text-accent py-1" onClick={() => setRetry(v => v + 1)}>Erneut versuchen</button></div>}
      {result.available && result.children.length === 0 && <p className="text-xs text-dim pl-7 py-1">Keine Unterordner</p>}
      {result.children.slice(0, limit).map(child => <FolderBranch key={child.path} node={child} depth={depth + 1} revision={revision} />)}
      {limit < result.children.length && <button type="button" className="text-xs text-accent p-2" onClick={() => setLimit(v => v + 100)}>Weitere Ordner ({result.children.length - limit})</button>}
    </>)}
  </div>
}

/** Physical directories and editable category groups are deliberately separate. */
export function FolderNav(): JSX.Element {
  const [roots, setRoots] = useState<DirectoryRoot[]>([])
  const rootMenuRef = useRef<HTMLDivElement>(null)
  const [rootMenu, setRootMenu] = useState<DirectoryRoot | null>(null)
  const counts = useLibrary(s => s.counts), version = useLibrary(s => s.version)
  const folder = useLibrary(s => s.folder), directory = useLibrary(s => s.directory)
  const volumeId = useLibrary(s => s.volumeId)
  const [error, setError] = useState('')
  useEffect(() => {
    const api = window.api.session.bind(); let alive = true
    void api.library.directoryRoots().then(value => { if (alive && api.isCurrent()) { setRoots(value); setError('') } }).catch(() => { if (alive) setError('Ordner konnten nicht geladen werden.') })
    return () => { alive = false }
  }, [counts, version])
  useEffect(() => {
    if (!rootMenu) return
    const trigger = document.activeElement as HTMLElement | null
    rootMenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const close = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !e.defaultPrevented && !hasOpenDialog()) { e.preventDefault(); e.stopPropagation(); setRootMenu(null); trigger?.focus() } }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [rootMenu])
  const toggleHidden = async (): Promise<void> => {
    if (!rootMenu) return
    const api = window.api.session.bind()
    try {
      await api.library.setHidden(rootMenu.root, '', !rootMenu.hidden)
      if (!api.isCurrent()) return
      setRootMenu(null); useLibrary.getState().bump(); await useLibrary.getState().refresh()
    } catch (error) { if (api.isCurrent()) setError((error as Error).message || 'Sichtbarkeit konnte nicht gespeichert werden.') }
  }
  return <>
    <section aria-label="Ordnerhierarchie" className="py-3 border-t border-line">
      <h2 className="sidebar-label px-2 mb-2">Ordner</h2>
      <button type="button" className={`w-full text-left rounded-md px-2 py-2 text-[14px] min-h-10 ${!folder && !directory && !volumeId ? 'text-accent bg-accent/10' : 'text-dim hover:bg-panel2'}`} onClick={() => { useLibrary.getState().setFolder(''); useUi.getState().setView('home') }}>Alle Ordner</button>
      {error && <p role="status" className="text-xs text-dim p-2">{error}</p>}
      {!error && roots.length === 0 && <p className="text-xs text-dim p-2">Noch keine Ordner. Importiere einen Ordner oder Dateien.</p>}
      {roots.map(root => <FolderBranch key={root.root} node={root} depth={0} revision={`${version}:${counts.video}:${counts.image}:${counts.sound}`} hidden={root.hidden} onRootMenu={() => setRootMenu(rootMenu?.root === root.root ? null : root)} />)}
      {rootMenu && <div ref={rootMenuRef} className="menu mt-1 p-1" role="menu" aria-label="Ordneraktionen"><p className="text-xs text-dim px-2 py-1 truncate">{rootMenu.name}</p><button type="button" role="menuitem" className="menu-item" onClick={() => void toggleHidden()}>{rootMenu.hidden ? 'Ordner einblenden' : 'Ordner ausblenden'}</button><button type="button" role="menuitem" className="menu-item" onClick={() => setRootMenu(null)}>Schliessen</button></div>}
    </section>
    <VolumeNav />
  </>
}
