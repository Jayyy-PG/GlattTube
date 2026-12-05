import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useToast } from '@/stores/toast'

export function Toast(): JSX.Element {
  const { message, kind, visible } = useToast()
  // In fullscreen the browser paints only the fullscreen element's subtree, so a
  // toast rendered at the app root stays invisible there. Portal it into the
  // fullscreen element while one is active (e.g. "Verschoben" after a file op).
  const [fsHost, setFsHost] = useState<Element | null>(null)
  useEffect(() => {
    const sync = (): void => setFsHost(document.fullscreenElement)
    sync()
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const node = (
    <div
      className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm shadow-lg
        border transition-all duration-200 ${
          visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'
        } ${
          kind === 'error'
            ? 'bg-red-950 border-red-800 text-red-200'
            : kind === 'success'
              ? 'bg-panel border-success/50 text-text'
              : 'bg-panel border-line text-text'
        }`}
      role="status"
    >
      {kind === 'success' && (
        <span className="grid place-items-center w-5 h-5 rounded-full bg-success text-bg shrink-0">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
        </span>
      )}
      {message}
    </div>
  )

  return fsHost ? createPortal(node, fsHost) : node
}
