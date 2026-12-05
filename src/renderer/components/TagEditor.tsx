import { useEffect, useRef, useState } from 'react'

interface Props {
  tags: string[]
  setTags: (t: string[]) => void
  suggestions: string[]
  disabled?: boolean
  onDraftChange?: (value: string) => void
}

/** Chip-style tag input with autocomplete over existing tags. */
export function TagEditor({ tags, setTags, suggestions, onDraftChange, disabled = false }: Props): JSX.Element {
  const [input, setInput] = useState('')
  const [openList, setOpenList] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  const add = (t: string): void => {
    const v = t.trim()
    if (v && !tags.includes(v)) setTags([...tags, v])
    setInput('')
    onDraftChange?.('')
  }
  const remove = (t: string): void => setTags(tags.filter((x) => x !== t))

  const matches = suggestions
    .filter((s) => !tags.includes(s) && s.toLowerCase().includes(input.toLowerCase()))
    .slice(0, 8)

  useEffect(() => {
    const onDoc = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpenList(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const listVisible = openList && !!(input || matches.length > 0)
  return (
    <div ref={boxRef} className="relative" data-popup-open={listVisible} onKeyDown={event => {
      if (event.key === 'Escape' && listVisible) { event.preventDefault(); event.stopPropagation(); setOpenList(false) }
    }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpenList(false) }}>
      <div className="flex flex-wrap items-center gap-1.5 bg-panel2 border border-line rounded-md px-2 py-1.5 focus-within:border-accent">
        {tags.map((t) => (
          <span key={t} className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent/15 text-accent text-xs">
            #{t}
            <button type="button" disabled={disabled} onClick={() => remove(t)} className="hover:text-text" aria-label={`Tag ${t} entfernen`}>✕</button>
          </span>
        ))}
        <input
          disabled={disabled}
          aria-label="Tag hinzufügen"
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            onDraftChange?.(e.target.value)
            setOpenList(true)
          }}
          onFocus={() => setOpenList(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add(input)
            } else if (e.key === 'Backspace' && !input && tags.length) {
              remove(tags[tags.length - 1])
            }
          }}
          placeholder={tags.length ? '' : 'Tag hinzufügen…'}
          className="flex-1 min-w-[100px] bg-transparent text-sm text-text outline-none py-0.5"
        />
      </div>
      {listVisible && (
        <div className="absolute z-[80] mt-1 w-full max-h-48 overflow-auto bg-panel border border-line rounded-md shadow-xl p-1">
          {input.trim() && !suggestions.includes(input.trim()) && !tags.includes(input.trim()) && (
            <button type="button" disabled={disabled} onClick={() => add(input)} className="w-full text-left px-2 py-1.5 rounded text-sm text-accent hover:bg-panel2">
              Neuen Tag „{input.trim()}" erstellen
            </button>
          )}
          {matches.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="w-full text-left px-2 py-1.5 rounded text-sm text-text hover:bg-panel2">
              #{s}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
