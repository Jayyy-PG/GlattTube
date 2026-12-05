import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { MediaItem } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { usePlayer } from '@/stores/player'

const sameTag = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase()

/** Small nonmodal editor; writes are serialized and scoped to its mounted media/session. */
export function PlayerTags({ item }: { item: MediaItem }): JSX.Element {
  const [api] = useState(() => window.api.session.bind())
  const [open, setOpen] = useState(false), [tags, setTags] = useState(item.tags)
  const [suggestions, setSuggestions] = useState<string[]>([]), [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [position, setPosition] = useState<CSSProperties>({})
  const alive = useRef(true), pending = useRef(false), trigger = useRef<HTMLButtonElement>(null)
  const readSequence = useRef(0)
  const popup = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), id = useId()
  const current = (): boolean => alive.current && api.isCurrent()
  const close = (focus = false): void => { setOpen(false); if (focus) trigger.current?.focus() }
  const dialog = open ? trigger.current?.closest('[role="dialog"]') : null
  const fullscreen = open && document.fullscreenElement?.contains(trigger.current) ? document.fullscreenElement : null
  const owner = open ? fullscreen && !fullscreen.contains(dialog ?? null) ? fullscreen : dialog ?? fullscreen ?? document.body : null
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!open || pending.current) return
    let accepted = true
    const sequence = ++readSequence.current
    setLoading(true); setLoaded(false); setError('')
    void Promise.all([api.library.get(item.id), api.library.tags()]).then(([media, all]) => {
      if (!accepted || !current() || sequence !== readSequence.current) return
      if (!media) throw new Error('Medium nicht verfügbar')
      setTags(media.tags); setSuggestions(all); setLoaded(true)
    }).catch(() => { if (accepted && current()) setError('Tags konnten nicht geladen werden. Bitte erneut öffnen.') })
      .finally(() => { if (accepted && current()) setLoading(false) })
    return () => { accepted = false }
  }, [open, api, item.id])
  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const rect = trigger.current!.getBoundingClientRect(), width = Math.min(320, window.innerWidth - 16)
      const height = Math.min(320, window.innerHeight - 16)
      setPosition({ position: 'fixed', width, maxHeight: height, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: Math.max(8, Math.min(rect.top - height - 8, window.innerHeight - height - 8)) })
    }
    place(); input.current?.focus()
    const outside = (event: Event): void => { if (!popup.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close() }
    const fullscreen = (): void => close(true)
    document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside)
    document.addEventListener('fullscreenchange', fullscreen)
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); document.removeEventListener('fullscreenchange', fullscreen); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  const save = async (next: string[]): Promise<void> => {
    if (!current() || pending.current || loading || !loaded) return
    const unique = next.map(tag => tag.trim()).filter((tag, i, all) => tag && all.findIndex(value => sameTag(value, tag)) === i)
    pending.current = true; ++readSequence.current; setBusy(true); setError('')
    try {
      await api.content.setTags(item.id, unique)
      if (!current()) return
      setTags(unique); setSuggestions(previous => [...new Set([...previous, ...unique])]); setQuery('')
      useLibrary.getState().patchItem(item.id, { tags: unique })
      const player = usePlayer.getState(), playing = player.current()
      if (playing?.id === item.id && !player.cloud) player.replaceCurrent({ ...playing, tags: unique })
    } catch { if (current()) setError('Tags wurden nicht gespeichert. Bitte erneut versuchen.') }
    finally { pending.current = false; if (current()) setBusy(false) }
  }
  const add = (value: string): void => {
    const trimmed = value.trim()
    if (trimmed && !tags.some(tag => sameTag(tag, trimmed))) void save([...tags, suggestions.find(tag => sameTag(tag, trimmed)) ?? trimmed])
  }
  const matches = suggestions.filter(tag => !tags.some(value => sameTag(value, tag)) && tag.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).slice(0, 50)
  return <>
    <button ref={trigger} type="button" aria-label="Tags" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} data-popup-open={open || undefined} className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] text-dim hover:text-text hover:bg-panel2" onClick={() => setOpen(value => !value)}><span className="text-accent" aria-hidden="true">#</span>Tags{tags.length > 0 && <span className="text-xs">{tags.length}</span>}</button>
    {open && createPortal(<div ref={popup} id={id} role="dialog" aria-label="Tags bearbeiten" data-popup-open="true" className="menu z-[240] p-3 overflow-y-auto" style={position} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close(true) }
    }}>
      <div className="flex items-center justify-between mb-2"><span className="text-sm font-semibold">Tags</span><button type="button" className="icon-button" aria-label="Tags schliessen" onClick={() => close(true)}>×</button></div>
      <div className="flex flex-wrap gap-1 mb-2">{tags.map(tag => <button type="button" key={tag} disabled={busy || loading || !loaded} className="rounded-full px-2 py-1 bg-accent/15 text-accent text-xs" aria-label={`Tag ${tag} entfernen`} onClick={() => void save(tags.filter(value => value !== tag))}>#{tag} ×</button>)}</div>
      <input ref={input} className="field w-full" aria-label="Tags suchen oder erstellen" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(query) } }} placeholder="Tags suchen oder erstellen…" />
      {error && <p role="alert" className="text-xs text-red-300 mt-2">{error}</p>}
      <p className="text-xs text-dim my-2" role="status">{loading ? 'Tags laden…' : busy ? 'Speichern…' : 'Änderungen werden sofort gespeichert'}</p>
      {query.trim() && ![...tags, ...suggestions].some(tag => sameTag(tag, query.trim())) && <button type="button" disabled={busy || loading || !loaded} className="menu-item text-accent" onClick={() => add(query)}>„{query.trim()}“ erstellen</button>}
      {matches.map(tag => <button type="button" key={tag} disabled={busy || loading || !loaded} className="menu-item" aria-label={`Tag ${tag} hinzufügen`} onClick={() => add(tag)}>#{tag}</button>)}
    </div>, owner!)}
  </>
}
