import { useId, type ReactNode } from 'react'
import { useDialogLayer } from './dialogFocus'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  width?: number
  dismissible?: boolean
  dirty?: boolean
}

export function Modal({ title, onClose, children, width = 460, dismissible = true, dirty = false }: Props): JSX.Element {
  const titleId = useId()
  const { ref, dismiss } = useDialogLayer({ onClose, dismissible, dirty })
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/75 p-3 sm:p-5" onClick={event => { if (event.target === event.currentTarget) dismiss() }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="w-full bg-panel border border-line rounded-xl shadow-2xl flex flex-col max-h-[calc(100dvh-40px)] min-h-0" style={{ maxWidth: width }}>
        <div className="flex items-center justify-between gap-4 px-5 py-3 border-b border-line shrink-0">
          <h2 id={titleId} className="text-base font-semibold text-text min-w-0 break-words">{title}</h2>
          <button type="button" onClick={dismiss} disabled={!dismissible} aria-label="Schliessen" className="icon-button shrink-0">✕</button>
        </div>
        <div className="p-5 overflow-auto min-h-0">{children}</div>
      </div>
    </div>
  )
}
