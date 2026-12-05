import { useEffect, useState } from 'react'
import type { CloudFolderEntry } from '@shared/types'
import { Modal } from '@/components/Modal'
import { useUi } from '@/stores/ui'
import { useCloud } from '@/stores/cloud'

function folderName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() || p
}

export function CloudSettings({ onChanged }: { onChanged: () => void }): JSX.Element | null {
  const api = window.api.session.bind()
  const open = useUi((s) => s.cloudSettingsOpen)
  const setOpen = useUi((s) => s.setCloudSettingsOpen)
  const info = useCloud((s) => s.info)
  const addFolder = useCloud((s) => s.setFolder)
  const switchFolder = useCloud((s) => s.switchFolder)
  const removeFolder = useCloud((s) => s.removeFolder)

  const [folders, setFolders] = useState<CloudFolderEntry[]>([])
  const [pins, setPins] = useState<string[]>([])
  const [hidden, setHidden] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async (): Promise<void> => {
    const [browse, cfg] = await Promise.all([window.api.cloud.browse(''), window.api.config.load()])
    if (!api.isCurrent()) return
    setFolders(browse.folders)
    setPins(cfg.cloudPins ?? [])
    setHidden(cfg.cloudHidden ?? [])
  }

  useEffect(() => {
    if (open) void load().catch(error => { if (api.isCurrent()) setError(String(error)) })
  }, [open])

  if (!open) return null

  const perform = async (operation: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true); setError('')
    try { await operation() } catch (error) { if (api.isCurrent()) setError(String(error)) }
    finally { if (api.isCurrent()) setBusy(false) }
  }

  const persist = async (nextPins: string[], nextHidden: string[]): Promise<void> => {
    setPins(nextPins)
    setHidden(nextHidden)
    const cfg = await window.api.config.load()
    if (!api.isCurrent()) return
    await window.api.config.save({ ...cfg, cloudPins: nextPins, cloudHidden: nextHidden })
    if (!api.isCurrent()) return
    onChanged()
  }

  const togglePin = (rel: string): void => {
    void perform(() => persist(pins.includes(rel) ? pins.filter((p) => p !== rel) : [...pins, rel], hidden))
  }
  const toggleHide = (rel: string): void => {
    void perform(() => persist(
      pins,
      hidden.includes(rel) ? hidden.filter((h) => h !== rel) : [...hidden, rel]
    ))
  }

  const doAdd = async (): Promise<void> => {
    await addFolder()
    if (!api.isCurrent()) return
    onChanged()
    await load()
  }
  const doSwitch = async (folder: string): Promise<void> => {
    await switchFolder(folder)
    if (!api.isCurrent()) return
    onChanged()
    await load()
  }
  const doRemove = async (folder: string): Promise<void> => {
    if (!confirm(`„${folderName(folder)}" entfernen? (Die Dateien auf dem NAS bleiben unangetastet.)`)) return
    await removeFolder(folder)
    if (!api.isCurrent()) return
    onChanged()
    await load()
  }

  return (
    <Modal title="Glatt Cloud – Einstellungen (nur für dich)" onClose={() => setOpen(false)} dismissible={!busy} width={520}>
      {error && <div role="alert" className="rounded-lg border border-red-300/40 p-3 mb-4 text-red-300 text-sm break-words">{error}</div>}
      <fieldset disabled={busy} className="flex flex-col gap-5 min-w-0">
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-text">Cloud-Ordner / Laufwerke</h3>
            <button type="button" onClick={() => void perform(doAdd)} className="btn btn-primary">+ Hinzufügen</button>
          </div>
          <p className="text-xs text-dim mb-3">Du kannst mehrere geteilte Ordner/Netzlaufwerke hinzufügen und zwischen ihnen wechseln.</p>
          {info.folders.length === 0 ? (
            <div className="text-sm text-dim">Noch kein Cloud-Ordner hinzugefügt.</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {info.folders.map((f) => {
                const active = f === info.folder
                return (
                  <div key={f} className={`flex items-center gap-2 rounded-md px-3 py-2 border ${active ? 'border-accent/50 bg-accent/10' : 'border-line bg-panel2'}`}>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-text truncate">{folderName(f)}{active && <span className="ml-2 text-[11px] text-accent">● aktiv</span>}</div>
                      <div className="text-[11px] text-dim font-mono truncate">{f}</div>
                    </div>
                    {!active && (
                      <button type="button" onClick={() => void perform(() => doSwitch(f))} className="px-2.5 py-1 rounded text-xs bg-panel2 border border-line text-text hover:border-accent/50">Wechseln</button>
                    )}
                    <button type="button" onClick={() => void perform(() => doRemove(f))} className="px-2.5 py-1 rounded text-xs bg-panel2 border border-line text-dim hover:text-red-300 hover:border-red-500/40">Entfernen</button>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        <section className="border-t border-line pt-4">
          <h3 className="text-sm font-semibold text-text mb-1">Hauptordner anpinnen &amp; ausblenden</h3>
          <p className="text-xs text-dim mb-3">Nur für dich. Einzelne Unterordner kannst du direkt in der Cloud ausblenden (Augen-Symbol auf der Ordner-Kachel).</p>
          {folders.length === 0 ? (
            <div className="text-sm text-dim">Keine Ordner gefunden.</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {folders.map((f) => {
                const pinned = pins.includes(f.rel)
                const isHidden = hidden.includes(f.rel)
                return (
                  <div key={f.rel} className="flex items-center gap-2 bg-panel2 border border-line rounded-md px-3 py-2">
                    <span className={`flex-1 text-sm truncate ${isHidden ? 'text-dim/60 line-through' : 'text-text'}`}>{f.name}</span>
                    <button
                      type="button"
                      onClick={() => togglePin(f.rel)}
                      title={pinned ? 'Anpinnen entfernen' : 'Anpinnen'}
                      className={`px-2.5 py-1 rounded text-xs border ${pinned ? 'bg-accent/15 text-accent border-accent/40' : 'bg-panel2 text-dim border-line hover:text-text'}`}
                    >
                      {pinned ? '★ Angepinnt' : '☆ Anpinnen'}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleHide(f.rel)}
                      className="px-2.5 py-1 rounded text-xs bg-panel2 border border-line text-dim hover:text-text"
                    >
                      {isHidden ? 'Einblenden' : 'Ausblenden'}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {hidden.filter((h) => !folders.some((f) => f.rel === h)).length > 0 && (
          <section className="border-t border-line pt-4">
            <h3 className="text-sm font-semibold text-text mb-2">Ausgeblendete Unterordner</h3>
            <div className="flex flex-col gap-1.5">
              {hidden
                .filter((h) => !folders.some((f) => f.rel === h))
                .map((h) => (
                  <div key={h} className="flex items-center gap-2 bg-panel2 border border-line rounded-md px-3 py-2">
                    <span className="flex-1 text-sm text-dim/70 truncate line-through">{h}</span>
                    <button type="button" onClick={() => toggleHide(h)} className="px-2.5 py-1 rounded text-xs bg-panel2 border border-line text-dim hover:text-text">Einblenden</button>
                  </div>
                ))}
            </div>
          </section>
        )}

      </fieldset>
      {busy && <p role="status" className="text-sm text-dim mt-3">Einstellungen werden gespeichert …</p>}
    </Modal>
  )
}
