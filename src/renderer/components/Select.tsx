import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from './AppIcon'
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

export interface SelectOption { value: string; label: string }
interface Props {
  label: string
  value: string
  options: readonly SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
}

/** Select-only combobox: focus stays on its trigger, including inside media dialogs. */
export function Select({ label, value, options, onChange, disabled = false, className = '' }: Props): JSX.Element {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false), [active, setActive] = useState(0)
  const [position, setPosition] = useState<CSSProperties>({})
  const search = useRef({ text: '', at: 0 })
  const selected = options.findIndex(option => option.value === value)
  const shown = open && !disabled && options.length > 0
  const close = (restore = false): void => { setOpen(false); search.current.text = ''; if (restore) trigger.current?.focus() }
  const expand = (): void => { if (!disabled && options.length) { setActive(Math.max(0, selected)); search.current.text = ''; setOpen(true) } }
  const choose = (index: number): void => { const option = options[index]; if (option) onChange(option.value); close(true) }
  const dialog = shown ? trigger.current?.closest('[role="dialog"],dialog') : null
  const fullscreen = shown && document.fullscreenElement?.contains(trigger.current) ? document.fullscreenElement : null
  const owner = shown ? (fullscreen && !fullscreen.contains(dialog ?? null) ? fullscreen : dialog ?? fullscreen ?? document.body) : null

  useBrowserLayoutEffect(() => {
    if (!shown) return
    const place = (): void => {
      const rect = trigger.current!.getBoundingClientRect(), viewport = window.visualViewport
      const leftEdge = viewport?.offsetLeft ?? 0, topEdge = viewport?.offsetTop ?? 0
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight
      const popupWidth = Math.min(Math.max(rect.width, 180), Math.max(0, width - 16))
      const below = Math.max(0, topEdge + height - rect.bottom - 12), above = Math.max(0, rect.top - topEdge - 12)
      const up = below < 180 && above > below, maxHeight = Math.min(288, Math.max(0, height - 16), up ? above : below)
      const popupHeight = Math.min(maxHeight, popup.current?.scrollHeight || 288)
      const idealTop = up ? rect.top - popupHeight - 4 : rect.bottom + 4
      setPosition({ position: 'fixed', width: popupWidth, left: Math.max(leftEdge + 8, Math.min(rect.left, leftEdge + width - popupWidth - 8)), top: Math.max(topEdge + 8, Math.min(idealTop, topEdge + height - popupHeight - 8)), maxHeight })
    }
    place()
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place) }
  }, [shown, options.length])
  useEffect(() => {
    if (!shown) return
    const outside = (event: Event): void => {
      if (!trigger.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) close()
    }
    const fullscreen = (): void => close(true)
    document.addEventListener('pointerdown', outside, true); document.addEventListener('focusin', outside)
    document.addEventListener('fullscreenchange', fullscreen)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside); document.removeEventListener('fullscreenchange', fullscreen) }
  }, [shown])
  useEffect(() => { if (shown) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' }) }, [shown, active, id])
  useEffect(() => { if (disabled || !options.length) setOpen(false); setActive(Math.max(0, selected)) }, [disabled, options.length, selected])

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled || !options.length) return
    if (event.key === 'Tab') { close(); return }
    if (event.key === 'Escape') { if (shown) { event.preventDefault(); event.stopPropagation(); close(true) }; return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      if (!shown) { expand(); if (event.key === 'Home') setActive(0); if (event.key === 'End') setActive(options.length - 1) }
      else if (event.key === 'Enter' || event.key === ' ') choose(active)
      else setActive(index => event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault(); event.stopPropagation()
      const now = Date.now(), letter = event.key.toLocaleLowerCase()
      const text = now - search.current.at < 700 ? search.current.text + letter : letter
      search.current = { text, at: now }
      const query = [...text].every(char => char === letter) ? letter : text
      const start = shown ? active : Math.max(0, selected)
      const match = options.findIndex((_, step) => options[(start + step + (query.length === 1 ? 1 : 0)) % options.length].label.toLocaleLowerCase().startsWith(query))
      if (!shown) setOpen(true)
      if (match >= 0) setActive((start + match + (query.length === 1 ? 1 : 0)) % options.length)
    }
  }
  return <>
    <button ref={trigger} type="button" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={shown} aria-controls={shown ? id : undefined} aria-activedescendant={shown && options[active] ? `${id}-${active}` : undefined} data-popup-open={shown || undefined} disabled={disabled || !options.length} className={`select-trigger field ${className}`} onKeyDown={keyDown} onClick={() => shown ? close() : expand()}>
      <span className="truncate">{options[selected]?.label ?? value}</span><AppIcon name="chevron-down" size={14} />
    </button>
    {shown && createPortal(<div ref={popup} id={id} role="listbox" aria-label={label} className="select-popup menu" style={position} onPointerDown={event => event.preventDefault()}>
      {options.map((option, index) => <div key={option.value} id={`${id}-${index}`} role="option" aria-selected={option.value === value} data-active={index === active || undefined} className="select-option" onPointerMove={() => setActive(index)} onClick={() => choose(index)}><span className="truncate">{option.label}</span>{option.value === value && <AppIcon name="check" size={14} />}</div>)}
    </div>, owner!)}
  </>
}
