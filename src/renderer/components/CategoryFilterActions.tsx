import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { CategorySource } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { Modal } from './Modal'
import { Select } from './Select'
import { toast } from '@/stores/toast'
import { AppIcon } from './AppIcon'

/** Contextual category controls live with the top category filter. */
export function CategoryFilterActions({ children }: { children?: ReactNode }): JSX.Element | null {
  const [renaming, setRenaming] = useState(false)
  const [renameVal, setRenameVal] = useState('')
  const [renameScope, setRenameScope] = useState<'global' | 'root'>('global')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState('')
  const renamePending = useRef(false)
  const renameContext = useRef<{ api: ReturnType<typeof window.api.session.bind>; from: string; root: string } | null>(null)
  const [sources, setSources] = useState<CategorySource[]>([])
  const [menu, setMenu] = useState(false)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const place = (): void => {
      const r = trigger.current!.getBoundingClientRect()
      setPosition({ left: Math.max(8, Math.min(r.right - 264, window.innerWidth - 272)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 140)) })
    }
    place(); popup.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const outside = (e: Event): void => { if (!popup.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('resize', place); window.addEventListener('scroll', outside, true); document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', outside, true); document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside) }
  }, [menu])
  const counts = useLibrary(s => s.counts), version = useLibrary(s => s.version)
  const category = useLibrary(s => s.category)
  const folder = useLibrary(s => s.folder)
  const srcCategory = useLibrary(s => s.srcCategory)
  useEffect(() => {
    const api = window.api.session.bind(); let alive = true
    setSources([])
    if (category) void api.library.categorySources(category).then(value => { if (alive && api.isCurrent()) setSources(value) }).catch(() => { if (alive && api.isCurrent()) setSources([]) })
    return () => { alive = false }
  }, [category, counts, version])
  const rename = async (): Promise<void> => {
    const name = renameVal.trim(), context = renameContext.current
    if (!name || !context || !context.api.isCurrent() || renamePending.current) return
    const { api, from, root } = context, scope = renameScope
    renamePending.current = true; setRenameBusy(true); setRenameError('')
    try {
      if (scope === 'root' && root) await api.library.renameCategory(root, from, name)
      else await api.categories.rename(from, name)
      if (!api.isCurrent()) return
      await useLibrary.getState().refreshCategories()
      if (!api.isCurrent()) return
      useLibrary.getState().setCategory(name); useLibrary.getState().bump()
      setRenaming(false); toast('Kategorie gespeichert')
    } catch (error) { if (api.isCurrent()) setRenameError((error as Error).message || 'Kategorie konnte nicht gespeichert werden.') }
    finally { renamePending.current = false; if (api.isCurrent()) setRenameBusy(false) }
  }
  const categories = useLibrary(s => s.categories)
  const setCategory = useLibrary(s => s.setCategory)
  const openRename = (): void => { setMenu(false); renameContext.current = { api: window.api.session.bind(), from: category, root: folder }; setRenameVal(category); setRenameScope('global'); setRenameError(''); setRenaming(true) }
  const hide = (): void => { setMenu(false); trigger.current?.focus(); const api = window.api.session.bind(); void api.library.setHidden(folder, category, true).then(() => { if (api.isCurrent()) { void useLibrary.getState().refresh(); useLibrary.getState().bump() } }).catch(() => { if (api.isCurrent()) toast('Kategorie konnte nicht ausgeblendet werden.', 'error') }) }
  return <>
    <div className="category-fields" role="group" aria-label="Kategorie und Quelle">
      <Select label="Kategorie filtern" className="category-select" value={category} onChange={setCategory} options={[{ value: '', label: 'Alle Kategorien' }, ...[...new Set([...categories, ...(category ? [category] : [])])].map(value => ({ value, label: value }))]}/>
      <Select label="Ursprüngliche Kategorie" className="source-select" disabled={!category || !sources.length && !srcCategory} value={srcCategory} onChange={value => useLibrary.getState().setSrcCategory(value)} options={[{ value: '', label: 'Alle Quellen' }, ...sources.map(source => ({ value: source.name, label: `${source.name} (${source.count})` })), ...(!sources.some(s => s.name === srcCategory) && srcCategory ? [{ value: srcCategory, label: srcCategory }] : [])]}/>
    </div>
    {children}
    <div className="category-management" role="group" aria-label="Kategorieverwaltung">
      <button ref={trigger} type="button" disabled={!category} aria-label="Kategorie verwalten" aria-haspopup="menu" aria-expanded={menu} className="btn btn-secondary w-full" onClick={() => setMenu(v => !v)} onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setMenu(true) } }}>Kategorie verwalten<AppIcon name="chevron-down" size={14}/></button>
    </div>
    {menu && createPortal(<div ref={popup} role="menu" aria-label="Kategorie verwalten" className="menu fixed z-[240] w-[264px] max-w-[calc(100vw-16px)]" style={position} onKeyDown={e => {
      const items = [...popup.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], index = items.indexOf(document.activeElement as HTMLButtonElement)
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus() }
      if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); trigger.current?.focus() }; setMenu(false) }
    }}><button type="button" role="menuitem" className="menu-item" onClick={openRename}>Umbenennen / Zusammenführen</button><button type="button" role="menuitem" disabled={!folder} className="menu-item disabled:opacity-40" title={!folder ? 'Zuerst einen Stammordner wählen' : undefined} onClick={hide}>Kategorie im Ordner ausblenden</button></div>, document.body)}
    {renaming && <Modal title="Kategorie umbenennen / zusammenführen" dirty={renameVal !== category} dismissible={!renameBusy} onClose={() => setRenaming(false)} width={420}><p className="text-sm text-dim mb-3">{renameScope === 'global' ? 'Gilt über alle Stammordner.' : 'Gilt nur im gewählten Stammordner.'} Ein bestehender Name führt die Kategorien zusammen. Dateien werden dabei nicht verschoben.</p>{folder && <label className="block text-xs text-dim mb-3">Geltungsbereich<Select label="Geltungsbereich" className="w-full mt-1" value={renameScope} disabled={renameBusy} onChange={value => setRenameScope(value as 'global' | 'root')} options={[{ value: 'global', label: 'Alle Stammordner' }, { value: 'root', label: 'Nur gewählter Stammordner' }]}/></label>}{renameError && <p role="alert" className="text-sm text-red-300 mb-3">{renameError}</p>}<input disabled={renameBusy} autoFocus aria-label="Neuer Kategoriename" className="field w-full" value={renameVal} onChange={e => setRenameVal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void rename() }} /><div className="flex justify-end gap-2 mt-4"><button type="button" className="btn btn-secondary" disabled={renameBusy} onClick={() => setRenaming(false)}>Abbrechen</button><button type="button" className="btn btn-primary" disabled={renameBusy || !renameVal.trim()} onClick={() => void rename()}>Speichern</button></div></Modal>}
  </>
}
