import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CategoryTile } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { useProfiles } from '@/stores/profiles'
import { useUi } from '@/stores/ui'
import { Modal } from '@/components/Modal'
import { fileUrl } from '@/lib/url'
import { toast } from '@/stores/toast'

// Remembered scroll offset of the category grid, so opening a category and coming
// back lands you exactly where its card was (the view unmounts in between).
const savedScrollTop = new Map<string, number>()

export function CategoriesView(): JSX.Element {
  const profileId = useProfiles(s => s.activeId)
  const api = window.api.session.bind()
  const [tiles, setTiles] = useState<CategoryTile[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [merging, setMerging] = useState(false)
  const [mergeTarget, setMergeTarget] = useState('')
  const [mergeNew, setMergeNew] = useState('')
  const [showHidden, setShowHidden] = useState(false)

  const refresh = useLibrary((s) => s.refresh)
  const refreshCategories = useLibrary((s) => s.refreshCategories)
  const bump = useLibrary((s) => s.bump)
  const setView = useUi((s) => s.setView)
  const scrollRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuTrigger = useRef<HTMLElement | null>(null)

  const reload = async (): Promise<void> => {
    setTiles(await api.library.categoryTiles())
    setLoading(false)
  }
  useEffect(() => {
    void reload()
  }, [])

  // Restore the remembered scroll position once the grid has rendered.
  useLayoutEffect(() => {
    if (!loading && scrollRef.current) scrollRef.current.scrollTop = savedScrollTop.get(profileId) ?? 0
  }, [loading, profileId])

  useEffect(() => {
    const close = (): void => setMenuFor(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  useEffect(() => {
    if (!menuFor) return
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const closeKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); setMenuFor(null); menuTrigger.current?.focus() } }
    window.addEventListener('keydown', closeKey)
    return () => window.removeEventListener('keydown', closeKey)
  }, [menuFor])

  const afterChange = async (): Promise<void> => {
    if (!api.isCurrent()) return
    setSelected(new Set())
    await reload()
    await refreshCategories()
    await refresh()
    bump()
  }

  const visible = useMemo(() => tiles.filter((t) => !t.hidden), [tiles])
  const hidden = useMemo(() => tiles.filter((t) => t.hidden), [tiles])
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q ? visible.filter((t) => t.name.toLowerCase().includes(q)) : visible
    // Pinned categories first, keeping the existing order within each group.
    return [...list].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  }, [visible, search])

  const open = (name: string): void => {
    useLibrary.getState().setFilters({ folder: '', directory: '', folders: [], volumeId: '', category: name, srcCategory: '' })
    setView('home')
  }
  const toggleSel = (name: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      next.has(name) ? next.delete(name) : next.add(name)
      return next
    })
  }

  const doRename = async (): Promise<void> => {
    if (!renaming) return
    const to = renameVal.trim()
    if (to && to !== renaming) {
      await api.categories.rename(renaming, to)
      if (!api.isCurrent()) return
      toast(`„${renaming}" → „${to}"`, 'success')
      await afterChange()
    }
    setRenaming(null)
  }

  const doHide = async (names: string[]): Promise<void> => {
    for (const n of names) {
      if (!api.isCurrent()) return
      await api.categories.hide(n)
    }
    if (!api.isCurrent()) return
    toast(names.length === 1 ? `„${names[0]}" ausgeblendet` : `${names.length} ausgeblendet`)
    await afterChange()
  }
  const doShow = async (name: string): Promise<void> => {
    await api.categories.show(name)
    await afterChange()
  }
  const doPin = async (name: string, pinned: boolean): Promise<void> => {
    if (pinned) await api.categories.unpin(name)
    else await api.categories.pin(name)
    if (!api.isCurrent()) return
    toast(pinned ? `„${name}" losgelöst` : `„${name}" angepinnt`)
    await afterChange()
  }
  const doDissolve = async (names: string[]): Promise<void> => {
    if (!confirm(`${names.length === 1 ? `„${names[0]}"` : `${names.length} Kategorien`} auflösen?\n\nDie Clips wandern nach „Allgemein". Die Dateien selbst bleiben unverändert.`)) return
    for (const n of names) {
      if (!api.isCurrent()) return
      await api.categories.dissolve(n)
    }
    if (!api.isCurrent()) return
    toast('Aufgelöst', 'success')
    await afterChange()
  }
  const doMerge = async (): Promise<void> => {
    const target = mergeNew.trim() || mergeTarget
    const sources = [...selected]
    if (!target || sources.length < 2) {
      setMerging(false)
      return
    }
    await api.categories.merge(sources, target)
    if (!api.isCurrent()) return
    toast(`${sources.length} → „${target}"`, 'success')
    setMerging(false)
    setMergeNew('')
    setMergeTarget('')
    await afterChange()
  }

  if (loading) return <div className="h-full grid place-items-center text-dim">Lädt…</div>

  const sel = [...selected]
  const field = 'w-full bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent'

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-5 py-2.5 border-b border-line flex-wrap">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Kategorie suchen"
          placeholder="Kategorie suchen…"
          className="h-8 w-52 px-3 rounded-md bg-panel2 border border-line text-sm text-text placeholder:text-dim outline-none focus:border-accent"
        />
        <span className="text-xs text-dim">Auswählen zum Zusammenführen · ⋯ für einzelne Aktionen</span>
        <div className="flex-1" />
        {hidden.length > 0 && (
          <button type="button" onClick={() => setShowHidden((v) => !v)} className="h-8 px-3 rounded-md text-sm bg-panel2 border border-line text-dim hover:text-text">
            Ausgeblendet ({hidden.length})
          </button>
        )}
      </div>

      {/* Selection bar */}
      {sel.length > 0 && (
        <div className="flex items-center gap-2 px-5 py-2 bg-accent/10 border-b border-accent/30">
          <span className="text-sm text-text font-medium">{sel.length} ausgewählt</span>
          <div className="flex-1" />
          <button type="button" disabled={sel.length < 2} onClick={() => { setMergeTarget(sel[0]); setMergeNew(''); setMerging(true) }} className="px-3 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-40">Zusammenführen</button>
          <button type="button" onClick={() => void doHide(sel)} className="px-3 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-accent/50">Ausblenden</button>
          <button type="button" onClick={() => void doDissolve(sel)} className="px-3 py-1.5 rounded-md text-sm bg-panel2 border border-line text-red-300 hover:border-red-500/50">Auflösen</button>
          <button type="button" onClick={() => setSelected(new Set())} className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2">✕</button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={(e) => {
          savedScrollTop.set(profileId, e.currentTarget.scrollTop)
        }}
        className="flex-1 overflow-auto p-5"
      >
        {shown.length === 0 ? (
          <div className="h-full grid place-items-center text-center text-dim">
            <div>
              <div className="text-base mb-1">{visible.length === 0 ? 'Noch keine Kategorien' : 'Keine Kategorie passt zur Suche'}</div>
              {visible.length === 0 && <div className="text-sm opacity-70">Füge Ordner hinzu — Kategorien entstehen automatisch.</div>}
            </div>
          </div>
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            {shown.map((t) => {
              const isSel = selected.has(t.name)
              const border = isSel
                ? 'border-accent ring-2 ring-accent'
                : t.pinned
                  ? 'border-amber-400/70 ring-1 ring-amber-400/40'
                  : 'border-line hover:border-accent/60'
              return (
                <div key={t.name} data-category-name={t.name} className={`group relative rounded-xl overflow-hidden border bg-panel transition-colors ${border}`}>
                  <button type="button" onClick={() => open(t.name)} className="block w-full text-left">
                    <div className="relative h-28" style={{ background: 'var(--color-panel2, #1d222a)' }}>
                      {t.cover && <img src={fileUrl(t.cover)} alt="" className="absolute inset-0 w-full h-full object-cover" />}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/55 to-transparent" />
                      {t.pinned && (
                        <span className="absolute top-2 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-400 text-black text-[10px] font-bold shadow">
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.9 6.2 6.8.8-5 4.6 1.3 6.7L12 17.8 5.9 20.3l1.4-6.7-5-4.6 6.8-.8z" /></svg>
                          Angepinnt
                        </span>
                      )}
                      <span className="absolute bottom-2 left-3 right-3 text-text font-semibold truncate drop-shadow">{t.name}</span>
                    </div>
                    <div className="px-3 py-2 text-xs text-dim">{t.count} Medien</div>
                  </button>

                  {/* Select checkbox */}
                  <button
                    type="button"
                    onClick={() => toggleSel(t.name)}
                    aria-label={`Auswählen: ${t.name}`} aria-pressed={isSel}
                    className={`absolute top-2 left-2 z-10 w-6 h-6 rounded-md grid place-items-center border transition ${isSel ? 'bg-accent border-accent text-on-accent' : 'bg-black/40 border-white/40 text-transparent group-hover:text-white/70'}`}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                  </button>

                  {/* Per-card menu */}
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); menuTrigger.current = e.currentTarget; setMenuFor(menuFor === t.name ? null : t.name) }}
                    aria-label={`Kategorieaktionen: ${t.name}`} aria-expanded={menuFor === t.name} aria-haspopup="menu"
                    className="absolute top-2 right-2 z-10 w-7 h-7 rounded-md grid place-items-center bg-black/45 text-white hover:bg-black/70"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
                  </button>
                  {menuFor === t.name && (
                    <div ref={menuRef} role="menu" aria-label={`Kategorieaktionen: ${t.name}`} onKeyDown={e => { if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) { e.preventDefault(); const list=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')]; const index=list.indexOf(document.activeElement as HTMLButtonElement); list[e.key==='Home'?0:e.key==='End'?list.length-1:(index+(e.key==='ArrowDown'?1:-1)+list.length)%list.length]?.focus() } }} className="menu absolute top-10 right-2 z-20 w-40 p-1" onClick={(e) => e.stopPropagation()}>
                      <button type="button" role="menuitem" onClick={() => { setMenuFor(null); void doPin(t.name, !!t.pinned) }} className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2">{t.pinned ? 'Loslösen' : 'Anpinnen'}</button>
                      <button type="button" role="menuitem" onClick={() => { setRenaming(t.name); setRenameVal(t.name); setMenuFor(null) }} className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2">Umbenennen</button>
                      <button type="button" role="menuitem" onClick={() => { setMenuFor(null); void doHide([t.name]) }} className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2">Ausblenden</button>
                      <button type="button" role="menuitem" onClick={() => { setMenuFor(null); void doDissolve([t.name]) }} className="w-full text-left px-2.5 py-1.5 rounded text-sm text-red-300 hover:bg-panel2">Auflösen</button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Hidden categories */}
      {showHidden && hidden.length > 0 && (
        <div className="shrink-0 border-t border-line px-5 py-3 max-h-48 overflow-auto">
          <div className="text-xs uppercase tracking-wide text-dim mb-2">Ausgeblendete Kategorien</div>
          <div className="flex flex-wrap gap-2">
            {hidden.map((t) => (
              <div key={t.name} className="flex items-center gap-2 bg-panel2 border border-line rounded-md px-3 py-1.5">
                <span className="text-sm text-dim/80 line-through">{t.name}</span>
                <span className="text-[11px] text-dim font-mono">{t.count}</span>
                <button type="button" onClick={() => void doShow(t.name)} className="text-xs text-accent hover:brightness-110">Einblenden</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Rename dialog */}
      {renaming && (
        <Modal title="Kategorie umbenennen" dirty={renameVal !== renaming} onClose={() => setRenaming(null)} width={420}>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-dim">Gilt für alle Ordner. Gleicher Name wie eine bestehende Kategorie führt beide zusammen. Bleibt nach Neustart erhalten.</p>
            <input autoFocus className={field} value={renameVal} onChange={(e) => setRenameVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void doRename()} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenaming(null)} className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim">Abbrechen</button>
              <button type="button" onClick={() => void doRename()} className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover">Speichern</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Merge dialog */}
      {merging && (
        <Modal title={`${sel.length} Kategorien zusammenführen`} onClose={() => setMerging(false)} width={440}>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-dim">Wähle eine Zielkategorie oder tippe einen neuen Namen. Alles Markierte fliesst hinein (dauerhaft).</p>
            <div className="flex flex-col gap-1 max-h-56 overflow-auto">
              {sel.map((name) => (
                <label key={name} className="flex items-center gap-2 px-3 py-1.5 rounded-md hover:bg-panel2 cursor-pointer">
                  <input type="radio" name="mergeTarget" checked={!mergeNew.trim() && mergeTarget === name} onChange={() => { setMergeTarget(name); setMergeNew('') }} className="accent-accent" />
                  <span className="text-sm text-text truncate">{name}</span>
                </label>
              ))}
            </div>
            <div>
              <label className="block text-xs text-dim mb-1">…oder neuer Name</label>
              <input className={field} value={mergeNew} onChange={(e) => setMergeNew(e.target.value)} placeholder="z. B. Fortnite" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMerging(false)} className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim">Abbrechen</button>
              <button type="button" onClick={() => void doMerge()} className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover">Zusammenführen</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
