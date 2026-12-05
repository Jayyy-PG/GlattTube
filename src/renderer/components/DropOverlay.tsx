import { useEffect, useState } from 'react'
import { useLibrary } from '@/stores/library'

/** Window-level drag & drop import. Shows an overlay while dragging files in. */
export function DropOverlay(): JSX.Element {
  const [active, setActive] = useState(false)
  const importPaths = useLibrary((s) => s.importPaths)

  useEffect(() => {
    let depth = 0
    const onEnter = (e: DragEvent): void => {
      e.preventDefault()
      depth++
      setActive(true)
    }
    const onOver = (e: DragEvent): void => e.preventDefault()
    const onLeave = (e: DragEvent): void => {
      e.preventDefault()
      depth = Math.max(0, depth - 1)
      if (depth === 0) setActive(false)
    }
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      depth = 0
      setActive(false)
      const paths: string[] = []
      const files = e.dataTransfer?.files
      if (files) {
        for (let i = 0; i < files.length; i++) {
          // Electron exposes the absolute path on dropped File objects.
          const p = (files[i] as File & { path?: string }).path
          if (p) paths.push(p)
        }
      }
      if (paths.length) void importPaths(paths)
    }

    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [importPaths])

  if (!active) return <></>
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-bg/80 backdrop-blur-sm pointer-events-none">
      <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-accent px-16 py-12">
        <svg className="text-accent" width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
        <div className="text-lg font-semibold text-text">Dateien oder Ordner ablegen</div>
        <div className="text-sm text-dim">Videos · Bilder · Sounds · Ordner zum Importieren</div>
      </div>
    </div>
  )
}
