import { useEffect, useState } from 'react'

export function Splash(): JSX.Element | null {
  const [gone, setGone] = useState(false)
  // Unmount after the fade: the progress bar runs an INFINITE CSS animation, and
  // an opacity-0 element keeps animating — that woke the compositor every frame
  // for the whole session. Removing it takes idle GPU/CPU back to ~0.
  const [unmounted, setUnmounted] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setGone(true), 900)
    const done = setTimeout(() => setUnmounted(true), 1300)
    return () => {
      clearTimeout(t)
      clearTimeout(done)
    }
  }, [])

  if (unmounted) return null

  return (
    <div
      className={`fixed inset-0 z-50 grid place-items-center bg-bg transition-opacity duration-300 ${
        gone ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="flex flex-col items-center gap-5">
        <div className="text-5xl font-extrabold tracking-tight select-none">
          <span className="text-brand">GLATT</span>
          <span className="text-text">TUBE</span>
          <span
            className="text-brand"
            style={{ textShadow: '0 0 14px rgb(var(--brand-rgb) / .5)' }}
          >
            .
          </span>
        </div>
        <div className="h-0.5 w-44 bg-panel2 overflow-hidden rounded-full">
          <div className="h-full w-1/3 bg-accent rounded-full animate-[slide_0.9s_ease-in-out_infinite]" />
        </div>
      </div>
    </div>
  )
}
