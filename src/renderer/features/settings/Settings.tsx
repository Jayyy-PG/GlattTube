import { useEffect, useMemo, useRef, useState } from 'react'
import type { SubfolderInfo } from '@shared/types'
import { Modal } from '@/components/Modal'
import { AppIcon } from '@/components/AppIcon'
import { useUi } from '@/stores/ui'
import { useLibrary } from '@/stores/library'
import { toast } from '@/stores/toast'
import { previewDiagnostics } from '@/lib/previewDiagnostics'
import { usePreview, type PreviewPreference } from '@/stores/preview'
import { folderName as rootName, searchFolders, type FolderMatch } from './folderSearch'
import { UpdateSettings } from './UpdateSettings'

function MatchingFolders({ folders }: { folders: FolderMatch[] }): JSX.Element {
  return <ul className="ml-2 border-l border-line pl-3">
    {folders.map(folder => <li key={folder.path} className="py-0.5">
      <span className="text-sm text-text">{rootName(folder.path)}</span>
      <span className="block text-xs text-dim break-all">{folder.path}</span>
      {folder.children.length > 0 && <MatchingFolders folders={folder.children} />}
    </li>)}
  </ul>
}
const EMPTY_DIRECTORIES: Record<string, string[]> = {}

export function Settings(): JSX.Element | null {
  const api = window.api.session.bind()
  const open = useUi(s => s.settingsOpen)
  const openUpdates = useUi(s => s.openUpdates)
  const setOpen = useUi(s => s.setSettingsOpen)
  const setTutorialOpen = useUi(s => s.setTutorialOpen)
  const addFolders = useLibrary(s => s.addFolders)
  const previewPreference = usePreview(s => s.preference)
  const setPreviewPreference = usePreview(s => s.setPreference)
  const [section, setSection] = useState<'library' | 'visibility' | 'updates' | 'maintenance'>('library')
  const [folders, setFolders] = useState<string[]>([])
  const [folderQuery, setFolderQuery] = useState('')
  const [folderLimit, setFolderLimit] = useState(60)
  const [indexedDirectories, setIndexedDirectories] = useState<Record<string, string[]> | null>(null)
  const [indexUnavailable, setIndexUnavailable] = useState(false)
  const searching = !!folderQuery.trim()
  const folderMatches = useMemo(() => searching
    ? searchFolders(folders, indexedDirectories ?? EMPTY_DIRECTORIES, folderQuery, folderLimit) : null,
  [folders, indexedDirectories, searching, folderQuery, folderLimit])
  const searchRef = useRef<HTMLInputElement>(null)
  const [subs, setSubs] = useState<Record<string, SubfolderInfo[]>>({})
  const [hiddenMedia, setHiddenMedia] = useState<{ path: string; title: string }[]>([])
  const [version, setVersion] = useState('')
  const [previewReport, setPreviewReport] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const load = async (): Promise<void> => {
    const roots = await api.library.getFolders()
    if (!api.isCurrent()) return
    const [entries, hidden] = await Promise.all([
      Promise.all(roots.map(async root => [root, await api.library.subfolders(root)] as const)),
      api.library.hiddenMediaList()
    ])
    if (!api.isCurrent()) return
    setFolders(roots); setSubs(Object.fromEntries(entries)); setHiddenMedia(hidden)
  }
  useEffect(() => {
    if (!open) return
    let alive = true
    setSection('library')
    setLoading(true); setError('')
    void load().catch(err => { if (alive && api.isCurrent()) setError(String(err)) }).finally(() => { if (alive && api.isCurrent()) setLoading(false) })
    void window.api.app.version().then(value => { if (alive) setVersion(value) }).catch(() => undefined)
    return () => { alive = false }
  }, [open])
  useEffect(() => { if (open && openUpdates) setSection('updates') }, [open, openUpdates])
  useEffect(() => {
    if (!open || !searching || !folders.length) return
    let alive = true
    setIndexedDirectories(null)
    setIndexUnavailable(false)
    void api.library.indexedDirectories().then(index => {
      if (alive && api.isCurrent()) setIndexedDirectories(index)
    }).catch(() => { if (alive && api.isCurrent()) setIndexUnavailable(true) })
    return () => { alive = false }
  }, [open, searching, folders])

  const setQuery = (query: string): void => { setFolderQuery(query); setFolderLimit(60) }

  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (pending.current) return
    pending.current = true; setBusy(true); setError('')
    try { await operation() } catch (err) { if (api.isCurrent()) setError(String(err)) }
    finally { pending.current = false; if (api.isCurrent()) setBusy(false) }
  }
  const afterChange = async (): Promise<void> => {
    if (!api.isCurrent()) return
    const library = useLibrary.getState()
    library.bump()
    await library.refreshCounts(); if (!api.isCurrent()) return
    await library.refreshCategories(); if (!api.isCurrent()) return
    await library.refresh(); if (!api.isCurrent()) return
    await load()
  }
  const reorder = (index: number, direction: -1 | 1): void => {
    const target = index + direction
    if (target < 0 || target >= folders.length) return
    const next = folders.slice(); [next[index], next[target]] = [next[target], next[index]]
    void run(async () => { await api.library.setFolderOrder(next); if (!api.isCurrent()) return; setFolders(next); useLibrary.getState().bump() })
  }
  const removeRoot = (folder: string): void => {
    if (!confirm(`Ordner „${rootName(folder)}“ komplett aus der Bibliothek entfernen? Die Dateien bleiben erhalten.`)) return
    void run(async () => { await api.library.removeFolder(folder); await afterChange(); if (api.isCurrent()) toast('Ordner entfernt') })
  }
  const removeSub = (root: string, category: string): void => {
    if (!confirm(`Kategorie „${category}“ und ihre Medien in diesem Ordner aus der Bibliothek entfernen? Die Dateien bleiben erhalten.`)) return
    void run(async () => { await api.library.removeSubfolder(root, category); await afterChange(); if (api.isCurrent()) toast('Kategorie aus Ordner entfernt') })
  }
  const reset = (): void => {
    if (!confirm('Die komplette App auf Werkszustand zurücksetzen? Alle Ordner, Kategorien, Playlists, Favoriten, Verlauf und Thumbnails werden gelöscht. Die App startet neu.')) return
    void run(async () => { await window.api.app.factoryReset() })
  }
  if (!open) return null
  return <Modal title="Einstellungen" onClose={() => setOpen(false)} dismissible={!busy} width={920}>
    <div className="flex flex-col gap-6">
      <p className="text-sm text-dim">Bibliothek verwalten, ausgeblendete Medien wiederherstellen und GlattTube aktuell halten. Änderungen werden direkt gespeichert.</p>
      {error && <div role="alert" className="rounded-lg border border-red-300/40 bg-red-300/5 p-3 text-sm text-red-300 break-words">{error}</div>}
      <div className="grid grid-cols-1 md:grid-cols-[160px_minmax(0,1fr)] gap-5 min-h-[300px]">
      <nav aria-label="Einstellungsbereiche" className="flex md:flex-col flex-wrap content-start gap-1 md:border-r md:border-line md:pr-4">
        {([
          ['library', 'folder', 'Bibliothek'], ['visibility', 'image', 'Sichtbarkeit'],
          ['updates', 'download', 'Updates & Hilfe'], ['maintenance', 'settings', 'Wartung']
        ] as const).map(([value, icon, label]) => <button key={value} type="button" aria-current={section === value ? 'page' : undefined} onClick={() => setSection(value)} className={`flex items-center gap-2 rounded-lg text-left px-3 py-2 text-[13px] font-medium min-h-9 ${section === value ? 'bg-accent/10 text-accent' : 'text-dim hover:bg-panel2 hover:text-text'}`}><AppIcon name={icon}/>{label}</button>)}
      </nav>
      <fieldset disabled={busy || loading} className="min-w-0 disabled:opacity-70">
        <section hidden={section !== 'library'} aria-labelledby="settings-library">
          <div className="flex items-center justify-between gap-3 mb-2"><h3 id="settings-library" className="text-sm font-semibold text-text">Bibliothek &amp; Ordner</h3><button type="button" onClick={() => void run(async () => { await addFolders(); if (api.isCurrent()) await load() })} className="btn btn-primary"><AppIcon name="plus"/> Ordner hinzufügen</button></div>
          <p className="text-xs text-dim mb-3">Die Reihenfolge bestimmt die Anzeige in der Navigation. Kategorien lassen sich je Ordner ausblenden oder aus der Bibliothek entfernen. Den echten Ordnerbaum findest du in der Navigation.</p>
          {folders.length > 0 && <div className="mb-3 space-y-1">
            <div className="field search-shell flex items-center gap-2 py-0">
              <AppIcon name="search" className="shrink-0 text-dim" />
              <input ref={searchRef} type="text" value={folderQuery} onChange={event => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent py-2" aria-label="Ordner suchen" placeholder="Ordnername oder Pfad" />
              {folderQuery && <button type="button" className="icon-button" aria-label="Ordnersuche leeren" title="Ordnersuche leeren"
                onClick={() => { setQuery(''); searchRef.current?.focus() }}><AppIcon name="close" /></button>}
            </div>
            <p className="text-xs text-dim">Durchsucht registrierte Ordner und Unterordner mit indexierten Medien.</p>
            {folderMatches && <p role="status" className="text-xs text-dim">
              {indexUnavailable ? 'Unterordnerindex nicht verfügbar. Registrierte Ordner werden weiterhin durchsucht.'
                : indexedDirectories === null ? 'Unterordnerindex wird geladen …'
                  : `${folderMatches.count.toLocaleString('de-CH')} Treffer`}
            </p>}
          </div>}
          {loading ? <div role="status" className="p-4 text-dim text-sm">Ordner werden geladen …</div> : folders.length === 0 ? <div className="rounded-lg border border-line p-4 text-sm text-dim">Noch keine Ordner hinzugefügt.</div> :
            <div className="space-y-2">{folderMatches?.roots.length === 0 && (indexedDirectories || indexUnavailable) && <p className="rounded-lg border border-line p-4 text-sm text-dim">Keine Ordner passen zur Suche.</p>}
            {(folderMatches?.roots ?? folders.map(path => ({ path, children: [] }))).map(match => {
              const folder = match.path, index = folders.indexOf(folder)
              return <details key={`${searching}:${folder}`} open={searching ? true : undefined} className="group rounded-lg border border-line bg-panel2/40">
              <summary className="px-3 py-3 cursor-pointer text-text text-sm font-medium break-all">{rootName(folder)} <span className="text-xs text-dim font-normal ml-2">{(subs[folder] ?? []).length} Kategorien</span></summary>
              <div className="border-t border-line px-3 pb-3">
                {match.children.length > 0 && <div className="pt-2"><MatchingFolders folders={match.children} /></div>}
                <div className="flex flex-wrap items-center gap-2 py-3"><span className="text-xs text-dim break-all flex-1 min-w-[180px]">{folder}</span>
                  <button type="button" className="icon-button" disabled={index === 0} onClick={() => reorder(index, -1)} aria-label={`${rootName(folder)} nach oben`}>↑</button>
                  <button type="button" className="icon-button" disabled={index === folders.length - 1} onClick={() => reorder(index, 1)} aria-label={`${rootName(folder)} nach unten`}>↓</button>
                  <button type="button" onClick={() => removeRoot(folder)} className="btn btn-secondary text-red-300">Entfernen</button></div>
                {(subs[folder] ?? []).length === 0 ? <p className="text-xs text-dim">Keine Kategorien in diesem Ordner.</p> : <div className="space-y-1">{(subs[folder] ?? []).map(sub => <div key={sub.category} className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-panel2">
                  <button type="button" onClick={() => void run(async () => { await api.library.setHidden(folder, sub.category, !sub.hidden); await afterChange() })} className="btn btn-secondary" aria-label={`${sub.category} ${sub.hidden ? 'einblenden' : 'ausblenden'}`}>{sub.hidden ? 'Einblenden' : 'Ausblenden'}</button>
                  <span className={`flex-1 text-sm break-words min-w-0 ${sub.hidden ? 'text-dim line-through' : 'text-text'}`}>{sub.category}</span><span className="text-xs text-dim tabular-nums">{sub.count}</span>
                  <button type="button" onClick={() => removeSub(folder, sub.category)} className="icon-button text-red-300 shrink-0" aria-label={`${sub.category} aus Bibliothek entfernen`}><AppIcon name="trash"/></button>
                </div>)}</div>}
              </div>
            </details>})}
            {folderMatches && folderMatches.count > folderLimit && <button type="button" className="btn btn-secondary" onClick={() => setFolderLimit(limit => limit + 60)}>Weitere Treffer anzeigen</button>}
            </div>}
        </section>
        <section hidden={section !== 'visibility'} aria-labelledby="settings-visibility">
          <div className="rounded-lg border border-line p-3 mb-4">
            <label htmlFor="hover-preview" className="block text-sm font-medium mb-2">Videovorschau beim Darüberfahren</label>
            <select id="hover-preview" className="field w-full" value={previewPreference} onChange={event => setPreviewPreference(event.target.value as PreviewPreference)} aria-describedby="hover-preview-help">
              <option value="system">Windows-Einstellung verwenden</option>
              <option value="on">Ein</option>
              <option value="off">Aus</option>
            </select>
            <p id="hover-preview-help" className="text-xs text-dim mt-2">Standardmässig wird reduzierte Bewegung respektiert. Ein oder Aus gilt nur für die stumme Videovorschau in GlattTube, für alle Profile. Andere Windows-Animationen bleiben unverändert.</p>
          </div>
          <h3 id="settings-visibility" className="text-sm font-semibold text-text mb-1">Sichtbarkeit</h3><p className="text-xs text-dim mb-3">Einzelne per Rechtsklick ausgeblendete Dateien wieder in der Bibliothek anzeigen.</p>
          {hiddenMedia.length === 0 ? <p className="text-sm text-dim">Keine ausgeblendeten Dateien.</p> : <div className="space-y-1 max-h-48 overflow-auto">{hiddenMedia.map(item => <div key={item.path} className="flex items-center gap-3 p-2 rounded-lg bg-panel2/40"><span className="flex-1 text-sm text-text truncate" title={item.path}>{item.title}</span><button type="button" onClick={() => void run(async () => { await api.library.showMedia(item.path); await afterChange(); if (api.isCurrent()) toast('Wieder eingeblendet') })} className="btn btn-secondary">Einblenden</button></div>)}</div>}
        </section>
        <section hidden={section !== 'updates'} aria-labelledby="settings-updates">
          <h3 id="settings-updates" className="text-sm font-semibold text-text mb-3">Updates &amp; Hilfe</h3>
          <UpdateSettings version={version} />
          <button type="button" onClick={() => { setOpen(false); setTutorialOpen(true) }} className="btn btn-secondary mt-3">Tutorial ansehen</button>
          <button type="button" className="btn btn-secondary mt-3" onClick={() => { const context = window.api.session.bind(); void context.thumb.previewDiagnostics().then(protocol => { if (context.isCurrent()) setPreviewReport(JSON.stringify({ renderer: previewDiagnostics(context.context), protocol }, null, 2)) }).catch(() => { if (context.isCurrent()) setPreviewReport('Diagnose konnte nicht geladen werden.') }) }}>Vorschau-Diagnose anzeigen</button>
          {previewReport && <pre className="mt-3 p-3 max-h-64 overflow-auto text-xs whitespace-pre-wrap break-all bg-panel2 rounded-md select-text" tabIndex={0} aria-label="Vorschau-Diagnose">{previewReport}</pre>}
        </section>
        <section hidden={section !== 'maintenance'} aria-labelledby="settings-maintenance">
          <h3 id="settings-maintenance" className="text-sm font-semibold text-text mb-3">Wartung</h3>
          <div className="rounded-lg border border-line p-3 mb-3"><h4 className="text-sm font-medium text-text">Doppelte Einträge bereinigen</h4><p className="text-xs text-dim mt-1 mb-3">Führt Bibliothekseinträge mit identischem Inhalt zusammen. Dateien auf der Festplatte bleiben erhalten.</p><button type="button" onClick={() => void run(async () => { const { removed } = await api.library.dedupe(); await afterChange(); if (api.isCurrent()) toast(removed > 0 ? `${removed} doppelte Einträge zusammengeführt` : 'Keine Duplikate gefunden') })} className="btn btn-secondary">Doppelte bereinigen</button></div>
          <div className="rounded-lg border border-red-300/30 p-3"><h4 className="text-sm font-medium text-red-300">App zurücksetzen</h4><p className="text-xs text-dim mt-1 mb-3">Löscht Bibliothek, Kategorien, Playlists, Favoriten, Verlauf und Thumbnails. Die App startet neu.</p><button type="button" onClick={reset} className="btn btn-secondary text-red-300 border-red-300/40">Auf Werkszustand zurücksetzen</button></div>
        </section>
      </fieldset>
      </div>
      {busy && <p role="status" className="text-sm text-dim">Änderung wird gespeichert …</p>}
    </div>
  </Modal>
}
