import { useUi } from '@/stores/ui'

/** Slim, unobtrusive bar shown while Edit Mode is active. */
export function EditModeBanner(): JSX.Element | null {
  const editMode = useUi((s) => s.editMode)
  const cloud = useUi((s) => s.view === 'cloud')
  const toggleEditMode = useUi((s) => s.toggleEditMode)
  if (!editMode || cloud) return null

  return (
    <div className="edit-accent shrink-0 flex flex-wrap items-center gap-2 px-5 py-1.5 bg-accent/10 border-b border-accent/40 text-xs text-text">
      <span className="grid place-items-center w-5 h-5 rounded-md bg-accent/20 text-accent">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg>
      </span>
      <span className="text-accent font-medium">Bearbeitungsmodus aktiv</span>
      <span className="text-dim">– Dateien werden echt verändert (verschieben, umbenennen, in den Papierkorb löschen).</span>
      <div className="flex-1" />
      <button
        type="button"
        onClick={() => toggleEditMode()}
        className="px-2.5 py-1 rounded-md text-xs font-medium bg-accent text-on-accent hover:bg-accent-hover"
      >
        Beenden
      </button>
    </div>
  )
}
