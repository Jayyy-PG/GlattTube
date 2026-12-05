import { useEffect, useMemo, useState } from 'react'
import type { DestFolder } from '@shared/types'
import { Modal } from '@/components/Modal'

interface Props {
  mode: 'move' | 'copy'
  count: number
  onPick: (dir: string) => void
  onClose: () => void
}

/** Choose a destination folder: an existing library folder or any folder via the OS dialog. */
export function DestPicker({ mode, count, onPick, onClose }: Props): JSX.Element {
  const api = window.api.session.bind()
  const [folders, setFolders] = useState<DestFolder[]>([])
  const [q, setQ] = useState('')

  useEffect(() => {
    void api.fileops.destFolders().then(value => { if (api.isCurrent()) setFolders(value) }).catch(() => undefined)
  }, [])

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? folders.filter((f) => (f.label + ' ' + f.dir).toLowerCase().includes(s)) : folders
  }, [folders, q])

  const browse = async (): Promise<void> => {
    const dir = await api.dialog.pickFolder()
    if (dir && api.isCurrent()) onPick(dir)
  }

  const title = mode === 'move' ? 'Verschieben nach…' : 'Kopieren nach…'

  return (
    <Modal title={`${title} (${count})`} onClose={onClose} width={520}>
      <div className="flex flex-col gap-3">
        <input
          autoFocus
          aria-label="Zielordner suchen"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ordner suchen…"
          className="field w-full"
        />
        <div className="flex flex-col gap-1 max-h-72 overflow-auto">
          {filtered.map((f) => (
            <button
              key={f.dir}
              type="button"
              onClick={() => onPick(f.dir)}
              className="flex flex-col items-start px-3 py-2 rounded-md text-left bg-panel2 border border-line hover:border-accent"
            >
              <span className="text-sm text-text truncate w-full">{f.label}</span>
              <span className="text-[11px] text-dim font-mono truncate w-full">{f.dir}</span>
            </button>
          ))}
          {filtered.length === 0 && <div className="text-sm text-dim px-1 py-2">Keine passenden Ordner.</div>}
        </div>
        <div className="flex flex-wrap justify-between gap-2 pt-1">
          <button type="button" onClick={() => void browse()} className="btn btn-secondary">
            Anderer Ordner…
          </button>
          <button type="button" onClick={onClose} className="btn btn-secondary">
            Abbrechen
          </button>
        </div>
      </div>
    </Modal>
  )
}
