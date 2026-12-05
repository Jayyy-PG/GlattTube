import { useEffect, useRef, useState } from 'react'
import type { ProfileMeta } from '@shared/types'
import { useProfiles } from '@/stores/profiles'
import { Modal } from './Modal'
import { toast } from '@/stores/toast'
import { AppIcon } from './AppIcon'
import { ProfileAppearance, ProfileGlyph } from './ProfileAppearance'

/**
 * Profile switcher, anchored in the sidebar. A small popover lists every
 * profile (active one highlighted), lets you switch, create, rename, toggle
 * Archive Mode, and remove a profile — never the last remaining one, and
 * never touching the profile's database file or original media (see
 * docs/profiles-design.md).
 */
export function ProfileSwitcher({collapsed=false}:{collapsed?:boolean}): JSX.Element | null {
  const profiles=useProfiles(s=>s.profiles),activeId=useProfiles(s=>s.activeId),load=useProfiles(s=>s.load)
  const create=useProfiles(s=>s.create),rename=useProfiles(s=>s.rename),setArchiveMode=useProfiles(s=>s.setArchiveMode),remove=useProfiles(s=>s.remove),switchTo=useProfiles(s=>s.switchTo)
  const [open, setOpen] = useState(false)
  const [managing, setManaging] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newArchive, setNewArchive] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [creatingBusy,setCreatingBusy]=useState(false)
  const [managingBusy,setManagingBusy]=useState(false)
  const setAppearance = useProfiles(s => s.setAppearance)

  useEffect(() => {
    void load()
  }, [load])
  useEffect(()=>{if(open)panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus()},[open])

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node) && !managing && !creating) setOpen(false)
    }
    const key=(event:KeyboardEvent):void=>{if(event.key==='Escape'&&!creating&&!managingBusy&&!document.querySelector('[aria-modal="true"]')){event.preventDefault();if(managing){if(renameVal.trim()!==profiles.find(p=>p.id===managing)?.name&&!window.confirm('Änderungen am Profilnamen verwerfen?'))return;setManaging(null)}else{setOpen(false);trigger.current?.focus()}}}
    window.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown',key)
    return () => {window.removeEventListener('mousedown', onDocClick);window.removeEventListener('keydown',key)}
  }, [open,managing,creating,renameVal,profiles,managingBusy])

  const active = profiles.find((p) => p.id === activeId)
  if (!active) return null
  const mayLeaveManagement = (): boolean => !managingBusy && (!managing || renameVal.trim() === profiles.find(p=>p.id===managing)?.name || window.confirm('Änderungen am Profilnamen verwerfen?'))

  const doRemove = async (p: ProfileMeta): Promise<void> => {
    if (
      !confirm(
        `Profil „${p.name}" entfernen?\n\nEs werden nur die GlattTube-Bibliotheksdaten für dieses Profil entfernt. Die ursprünglichen Video-, Foto- und Audiodateien auf der Festplatte bleiben unangetastet, und die Profil-Datenbank wird nicht gelöscht.`
      )
    )
      return
    setManagingBusy(true)
    try { await remove(p.id); setManaging(null) }
    catch { toast('Profil konnte nicht entfernt werden', 'error') }
    finally { setManagingBusy(false) }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={trigger}
        type="button"
        onClick={() => { if (!open || mayLeaveManagement()) { setOpen(v=>!v); setManaging(null) } }}
        title={`Profil: ${active.name}`}
        aria-label="Profil wechseln"
        aria-expanded={open}
        aria-controls="profile-menu"
        className="w-full min-h-12 flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] bg-accent/10 text-text border border-accent/30 hover:border-accent/60"
      >
        <span className="w-8 h-8 rounded-md bg-panel2 grid place-items-center shrink-0"><ProfileGlyph icon={active.icon} color={active.color}/></span>
        {!collapsed&&<><span className="min-w-0 flex-1 text-left truncate">{active.name}{active.archiveMode&&<span className="block text-[10px] text-dim">Archiv</span>}</span><AppIcon name="chevron-down" size={14}/></>}
      </button>

      {open && (
        <div
          ref={panelRef}
          id="profile-menu"
          role="dialog"
          aria-label="Profile"
          className="fixed bottom-16 z-[90] w-72 max-w-[calc(100vw-24px)] max-h-[calc(100vh-100px)] overflow-y-auto menu"
          style={{left:collapsed?72:12}}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 py-1.5 text-[11px] uppercase tracking-wide text-dim">Profile</div>
          {profiles.map((p) => (
            <div key={p.id} className="group flex items-center gap-1 px-1">
              <button
                type="button"
                onClick={() => {
                  if (!mayLeaveManagement()) return
                  setOpen(false)
                  setManaging(null)
                  void switchTo(p.id)
                }}
                className={`flex-1 flex items-center gap-2 text-left px-2 py-1.5 rounded text-sm ${
                  p.id === activeId ? 'text-accent bg-accent/10' : 'text-text hover:bg-panel2'
                }`}
              >
                <span className="w-5 h-5 rounded grid place-items-center text-[11px] font-semibold bg-panel2 shrink-0">
                  <ProfileGlyph icon={p.icon} color={p.color} size={18}/>
                </span>
                <span className="truncate">{p.name}</span>
                {p.archiveMode && (
                  <span className="ml-auto text-[10px] text-dim shrink-0" title="Archiv-Modus">
                    Archiv
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!mayLeaveManagement()) return
                  setManaging(managing === p.id ? null : p.id)
                  setRenameVal(p.name)
                }}
                aria-label="Profil verwalten"
                className="icon-button shrink-0"
              >
                <AppIcon name="more" size={16}/>
              </button>
            </div>
          ))}

          {managing && (
            <div className="mt-1 mx-1 p-2 rounded-md bg-panel2 border border-line flex flex-col gap-2">
              <ProfileAppearance icon={profiles.find(p => p.id === managing)?.icon} color={profiles.find(p => p.id === managing)?.color} disabled={managingBusy} onChange={opts => {
                setManagingBusy(true)
                void setAppearance(managing, opts).catch(() => toast('Profilgestaltung konnte nicht gespeichert werden', 'error')).finally(() => setManagingBusy(false))
              }}/>
              <input
                aria-label="Profilname"
                disabled={managingBusy}
                value={renameVal}
                onChange={(e) => setRenameVal(e.target.value)}
                className="w-full bg-bg border border-line rounded px-2 py-1 text-sm text-text outline-none focus:border-accent"
                placeholder="Name"
              />
              <label className="flex items-start gap-2 text-xs text-dim cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-accent"
                  checked={profiles.find((p) => p.id === managing)?.archiveMode ?? false}
                  disabled={managingBusy}
                  onChange={(e) => { setManagingBusy(true); void setArchiveMode(managing, e.target.checked).catch(()=>toast('Archiv-Modus konnte nicht geändert werden','error')).finally(()=>setManagingBusy(false)) }}
                />
                <span>
                  <span className="text-text font-medium">Archiv-Modus</span>
                  <br />
                  Empfohlen für sehr grosse oder meist unveränderte externe Laufwerke. Keine
                  laufende Überwachung — die Bibliothek wird nur per manuellem „Neu scannen"
                  aktualisiert.
                </span>
              </label>
              <div className="flex justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const p = profiles.find((x) => x.id === managing)
                    if (p) void doRemove(p)
                  }}
                  disabled={profiles.length <= 1 || managingBusy}
                  className="px-2 py-1 rounded text-xs text-red-300 hover:bg-panel disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  Entfernen
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={managingBusy}
                    onClick={() => setManaging(null)}
                    className="px-2 py-1 rounded text-xs text-dim hover:text-text"
                  >
                    Abbrechen
                  </button>
                  <button
                    type="button"
                    disabled={managingBusy||!renameVal.trim()}
                    onClick={() => {
                      const trimmed = renameVal.trim()
                      if (!trimmed || managingBusy) return
                      setManagingBusy(true)
                      void rename(managing, trimmed).then(()=>setManaging(null)).catch(()=>toast('Profilname konnte nicht gespeichert werden','error')).finally(()=>setManagingBusy(false))
                    }}
                    className="px-2.5 py-1 rounded text-xs font-medium bg-accent text-on-accent hover:bg-accent-hover"
                  >
                    Speichern
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="my-1 border-t border-line" />
          <button
            type="button"
            onClick={() => {
              if (!mayLeaveManagement()) return
              setCreating(true)
              setNewName('')
              setNewArchive(false)
            }}
            className="w-full text-left px-2.5 py-1.5 rounded text-sm text-text hover:bg-panel2"
          >
            + Neues Profil
          </button>
        </div>
      )}

      {creating && (
        <Modal title="Neues Profil" onClose={() => setCreating(false)} width={440} dismissible={!creatingBusy} dirty={!!newName.trim()}>
          <div className="flex flex-col gap-3">
            <p className="text-xs text-dim">
              Ein Profil ist eine komplett eigene Bibliothek mit eigenen Ordnern, Kategorien,
              Favoriten und Playlists — z. B. „Gaming" und „Alte Festplatte" getrennt.
            </p>
            <input
              aria-label="Name des neuen Profils"
              disabled={creatingBusy}
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="z. B. Alte Festplatte"
              className="w-full bg-panel2 border border-line rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
            <label className="flex items-start gap-2 text-xs text-dim cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-accent"
                checked={newArchive}
                disabled={creatingBusy}
                onChange={(e) => setNewArchive(e.target.checked)}
              />
              <span>
                <span className="text-text font-medium">Archiv-Modus</span>
                <br />
                Empfohlen für sehr grosse oder meist unveränderte externe Laufwerke.
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={creatingBusy}
                onClick={() => setCreating(false)}
                className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim"
              >
                Abbrechen
              </button>
              <button
                type="button"
                disabled={creatingBusy||!newName.trim()}
                onClick={() => {
                  const trimmed = newName.trim()
                  if (!trimmed) {
                    toast('Bitte einen Namen eingeben', 'error')
                    return
                  }
                  setCreatingBusy(true)
                  void create(trimmed, { archiveMode: newArchive }).then(() => {
                    setCreating(false)
                    toast(`Profil „${trimmed}" erstellt`, 'success')
                  }).catch(()=>toast('Profil konnte nicht erstellt werden','error')).finally(()=>setCreatingBusy(false))
                }}
                className="px-3.5 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover"
              >
                Erstellen
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
