import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useLibrary } from '@/stores/library'
import { useUi } from '@/stores/ui'
import { AppIcon } from './AppIcon'

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function SearchBox(): JSX.Element {
  const [value, setValue] = useState('')
  const setSearch = useLibrary((s) => s.setSearch)
  const storeSearch = useLibrary((s) => s.search)
  const searchResetVersion = useLibrary((s) => s.searchResetVersion)
  const setView = useUi((s) => s.setView)
  const view = useUi((s) => s.view)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(()=>{
    const focus=(event:KeyboardEvent):void=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'&&!document.querySelector('[aria-modal="true"]')){event.preventDefault();input.current?.focus();input.current?.select()}}
    document.addEventListener('keydown',focus)
    return ()=>document.removeEventListener('keydown',focus)
  },[])

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setSearch(value.trim()), 220)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [value, setSearch])

  // Clear the box when the filter is reset elsewhere (e.g. clicking the logo).
  useEffect(() => {
    if (storeSearch === '' && value !== '') setValue('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeSearch])

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    setValue('')
  }, [searchResetVersion])

  const onChange = (v: string): void => {
    if (v.trim() !== storeSearch) useLibrary.getState().cancelPendingView()
    setValue(v)
    // Search lives in the grid; jump there if the user starts typing elsewhere.
    if (v && view !== 'home' && view !== 'liked') setView('home')
  }

  return (
    <div
      style={noDrag}
      role="search"
      className="search-shell flex items-center gap-2 h-8 w-full max-w-[560px] px-3 rounded-lg bg-panel2 border border-line transition-colors"
    >
      <AppIcon name="search" size={16} className="text-dim shrink-0"/>
      <input
        ref={input}
        id="library-search"
        aria-label="Mediathek durchsuchen"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Mediathek durchsuchen …"
        spellCheck={false}
        className="flex-1 min-w-0 bg-transparent text-[13px] text-text placeholder:text-dim outline-none"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Suche löschen"
          className="h-7 w-7 grid place-items-center rounded text-dim hover:text-text hover:bg-line/50"
        >
          <AppIcon name="close" size={14}/>
        </button>
      )}
      {!value&&<kbd className="hidden min-[1200px]:block text-[11px] text-dim whitespace-nowrap">Strg + F</kbd>}
    </div>
  )
}
