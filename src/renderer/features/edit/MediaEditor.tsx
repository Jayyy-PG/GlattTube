import { useEffect, useState } from 'react'
import type { MediaItem } from '@shared/types'
import { Modal } from '@/components/Modal'
import { TagEditor } from '@/components/TagEditor'
import { Select } from '@/components/Select'
import { toast } from '@/stores/toast'
import { useLibrary } from '@/stores/library'

interface Props {
  item: MediaItem
  onClose: () => void
  onSaved?: () => void
}

const field =
  'field w-full'
const label = 'block text-xs text-dim mb-1'

function baseAndExt(path: string): { base: string; ext: string } {
  const name = path.split(/[\\/]/).pop() ?? path
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, dot), ext: name.slice(dot) }
}

/** Edit-mode editor: real filename (on disk) + category + tags. */
export function MediaEditor({ item, onClose, onSaved }: Props): JSX.Element {
  const api = window.api.session.bind()
  const { base: initialBase, ext } = baseAndExt(item.path)
  const [name, setName] = useState(initialBase)
  const [category, setCategory] = useState(item.category)
  const [tags, setTags] = useState<string[]>(item.tags)
  const [categories, setCategories] = useState<string[]>([])
  const [allTags, setAllTags] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [pendingTag, setPendingTag] = useState('')
  const dirty = name !== initialBase || category !== item.category || JSON.stringify(tags) !== JSON.stringify(item.tags) || !!pendingTag.trim()
  const requestClose = (): void => { if (!busy && (!dirty || confirm('Ungespeicherte Änderungen verwerfen?'))) onClose() }
  const refresh = useLibrary((s) => s.refresh)
  const refreshCategories = useLibrary((s) => s.refreshCategories)

  useEffect(() => {
    void api.library.categories().then((c) => {
      if (!api.isCurrent()) return
      setCategories(c.includes(item.category) ? c : [item.category, ...c])
    }).catch(() => undefined)
    void api.library.tags().then(value => { if (api.isCurrent()) setAllTags(value) }).catch(() => undefined)
  }, [item.category])

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      // 1) Apply category/tags/title on the current entry first, so a following
      //    rename carries them over via the DB migration.
      // description is intentionally not sent: this dialog has no field for it,
      // and echoing the value from a (possibly stale) list item could overwrite a
      // newer text. Omitting it leaves the stored description untouched.
      await api.content.update(item.id, {
        title: name.trim() || initialBase,
        category,
        tags: [...new Set([...tags, ...(pendingTag.trim() ? [pendingTag.trim()] : [])])]
      })
      if (!api.isCurrent()) return
      // 2) Real rename on disk (only if the base name changed).
      if (name.trim() && name.trim() !== initialBase) {
        const res = await api.fileops.rename(item.id, name.trim())
        if (!api.isCurrent()) return
        if (!res.ok) {
          toast(res.error || 'Umbenennen fehlgeschlagen', 'error')
          setBusy(false)
          return
        }
      }
      if (!api.isCurrent()) return
      await refreshCategories()
      if (!api.isCurrent()) return
      await refresh()
      if (!api.isCurrent()) return
      toast('Gespeichert', 'success')
      onSaved?.()
      onClose()
    } catch (error) {
      if (api.isCurrent()) toast(String(error), 'error')
    } finally {
      if (api.isCurrent()) setBusy(false)
    }
  }

  return (
    <Modal title="Medium bearbeiten" onClose={requestClose} dismissible={!busy} width={520}>
      <form onSubmit={event => { event.preventDefault(); if (!busy) void save() }} className="flex flex-col gap-4">
        <div>
          <label className={label}>Dateiname (wird echt im Explorer umbenannt)</label>
          <div className="flex items-center gap-2">
            <input disabled={busy} autoFocus aria-label="Dateiname" className={field} value={name} onChange={(e) => setName(e.target.value)} />
            {ext && <span className="text-sm text-dim font-mono shrink-0">{ext}</span>}
          </div>
        </div>
        <div>
          <label className={label}>Kategorie</label>
          <Select disabled={busy} label="Kategorie" className="w-full" value={category} onChange={setCategory} options={categories.map(value => ({ value, label: value }))}/>
        </div>
        <div>
          <label className={label}>Tags</label>
          <TagEditor tags={tags} setTags={setTags} suggestions={allTags} onDraftChange={setPendingTag} disabled={busy} />
        </div>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" disabled={busy} onClick={requestClose} className="btn btn-secondary">
            Abbrechen
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? 'Speichere…' : 'Speichern'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
