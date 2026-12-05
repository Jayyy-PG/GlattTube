import { useState } from 'react'
import type { MediaItem } from '@shared/types'
import { Modal } from '@/components/Modal'
import { toast } from '@/stores/toast'

interface Props { item: MediaItem; onClose: () => void; onSaved: (item: MediaItem) => void }

export function CloudEditModal({ item, onClose, onSaved }: Props): JSX.Element {
  const api = window.api.session.bind()
  const [title, setTitle] = useState(item.title)
  const [tags, setTags] = useState<string[]>(item.tags)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const dirty = title !== item.title || JSON.stringify(tags) !== JSON.stringify(item.tags) || !!input.trim()
  const requestClose = (): void => { if (!busy && (!dirty || confirm('Ungespeicherte Änderungen verwerfen?'))) onClose() }
  const add = (): void => { const value = input.trim(); if (value && !tags.includes(value)) setTags([...tags, value]); setInput('') }
  const remove = (tag: string): void => setTags(tags.filter(value => value !== tag))
  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const newTitle = title.trim() || item.title
    const newTags = [...new Set([...tags, ...(input.trim() ? [input.trim()] : [])])]
    try {
      await window.api.cloud.setMeta(item.path, newTitle, newTags)
      if (!api.isCurrent()) return
      onSaved({ ...item, title: newTitle, tags: newTags }); toast('Gespeichert (Originaldatei unverändert)'); onClose()
    } catch (error) { if (api.isCurrent()) toast(String(error), 'error') }
    finally { if (api.isCurrent()) setBusy(false) }
  }
  return <Modal title="Cloud-Medium bearbeiten" onClose={requestClose} dismissible={!busy} width={500}>
    <form onSubmit={event => { event.preventDefault(); void save() }} className="flex flex-col gap-4">
      <p className="text-xs text-dim">Anzeigename und Tags werden in der Cloud-Mediathek gespeichert. Die Originaldatei bleibt unverändert.</p>
      <label className="block text-xs text-dim">Anzeigename<input autoFocus disabled={busy} aria-label="Anzeigename" className="field w-full mt-1" value={title} onChange={event => setTitle(event.target.value)} /></label>
      <div><div className="block text-xs text-dim mb-1">Tags</div>
        <div className="flex flex-wrap items-center gap-1.5 bg-panel2 border border-line rounded-lg px-2 py-1.5 focus-within:border-accent">
          {tags.map(tag => <span key={tag} className="flex items-center gap-1 pl-2 rounded-md bg-accent/10 text-accent text-xs">#{tag}<button type="button" disabled={busy} onClick={() => remove(tag)} className="w-8 h-8 grid place-items-center" aria-label={`Tag ${tag} entfernen`}>✕</button></span>)}
          <input disabled={busy} aria-label="Tag hinzufügen" value={input} onChange={event => setInput(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); add() }
            else if (event.key === 'Backspace' && !input && tags.length) remove(tags[tags.length - 1])
          }} placeholder="Tag hinzufügen …" className="flex-1 min-w-[100px] bg-transparent text-sm text-text outline-none py-1.5" />
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={busy} onClick={requestClose} className="btn btn-secondary">Abbrechen</button><button type="submit" disabled={busy} className="btn btn-primary">{busy ? 'Speichere …' : 'Speichern'}</button></div>
    </form>
  </Modal>
}
