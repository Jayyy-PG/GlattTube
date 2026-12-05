import { useEffect, useRef, type RefObject } from 'react'

type Layer = { id: symbol; priority: number }
const layers: Layer[] = []
const top = (): Layer | undefined => layers.reduce<Layer | undefined>((last, layer) => !last || layer.priority >= last.priority ? layer : last, undefined)
export const hasOpenDialog = (): boolean => layers.some(layer => layer.priority > 0)
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.('input,textarea,select,button,a,[contenteditable="true"],video,audio,[role="menu"],[role="listbox"]')
}
/** Ordinary image-viewer buttons do not own Left/Right; editable/native widgets do. */
export function ownsArrowKeys(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.('input,textarea,select,[contenteditable="true"],[contenteditable=""],video,audio,[role="menu"],[role="menuitem"],[role="listbox"],[role="slider"],[role="spinbutton"],[role="combobox"],[role="tablist"],[role="tree"],[role="treegrid"],[role="grid"],[role="radiogroup"],[role="toolbar"],[data-popup-open="true"]')
}
const focusable = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],video[controls],audio[controls],summary,[tabindex]:not([tabindex="-1"])'
function availableControl(el: HTMLElement): boolean {
  if (!el.getClientRects().length || el.matches(':disabled') || el.tabIndex < 0 || getComputedStyle(el).visibility !== 'visible') return false
  for (let ancestor: HTMLElement | null = el; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.hidden || ancestor.hasAttribute('inert') || ancestor.getAttribute('aria-hidden') === 'true') return false
    // Chromium may retain rectangles for closed-details descendants. Only the
    // first direct summary participates in sequential keyboard navigation.
    if (ancestor.tagName === 'DETAILS' && !ancestor.hasAttribute('open')) {
      const summary = Array.from(ancestor.children).find(child => child.tagName === 'SUMMARY')
      if (!summary?.contains(el)) return false
    }
  }
  return true
}

/** Inline focus ownership: media dialogs must remain inside the fullscreen subtree. */
export function useDialogLayer({ enabled = true, priority = 1, onClose, dismissible = true, dirty = false }: {
  enabled?: boolean; priority?: number; onClose: () => void; dismissible?: boolean; dirty?: boolean
}): { ref: RefObject<HTMLDivElement>; dismiss: () => void } {
  const ref = useRef<HTMLDivElement>(null)
  const id = useRef(Symbol('dialog'))
  const latest = useRef({ onClose, dismissible, dirty })
  latest.current = { onClose, dismissible, dirty }
  const dismiss = (): void => {
    if (top()?.id !== id.current || !latest.current.dismissible) return
    if (latest.current.dirty && !window.confirm('Ungespeicherte Änderungen verwerfen?')) return
    latest.current.onClose()
  }
  useEffect(() => {
    if (!enabled) return
    const previous = document.activeElement as HTMLElement | null
    const layer = { id: id.current, priority }
    layers.push(layer)
    const node = ref.current
    const controls = (): HTMLElement[] => Array.from(node?.querySelectorAll<HTMLElement>(focusable) ?? []).filter(availableControl)
    if (top()?.id === layer.id && node && !node.contains(document.activeElement)) {
      const initial = controls().find(el => el.matches('[autofocus],input,select,textarea'))
      ;(initial ?? controls()[0] ?? node).focus()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (top()?.id !== layer.id || event.defaultPrevented) return
      if (event.key === 'Escape') {
        if ((event.target as Element | null)?.closest?.('[data-popup-open="true"]')) return
        // The browser owns Escape while exiting fullscreen; dismissal follows on the next press.
        if (priority === 0 && document.fullscreenElement) return
        event.preventDefault(); event.stopImmediatePropagation(); dismiss()
      } else if (event.key === 'Tab' && node) {
        const all = controls(), first = all[0], last = all[all.length - 1]
        if (!first) { event.preventDefault(); node.focus() }
        else if (event.shiftKey && (document.activeElement === first || !node.contains(document.activeElement))) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && (document.activeElement === last || !node.contains(document.activeElement))) { event.preventDefault(); first.focus() }
      }
    }
    const onFocus = (event: FocusEvent): void => {
      if (top()?.id === layer.id && node && !node.contains(event.target as Node)) (controls()[0] ?? node).focus()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('focusin', onFocus)
    return () => {
      const index = layers.indexOf(layer)
      if (index >= 0) layers.splice(index, 1)
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('focusin', onFocus)
      // A profile remount may remove both the dialog and its previous trigger.
      if (previous?.isConnected) previous.focus()
    }
  }, [enabled, priority])
  return { ref, dismiss }
}
