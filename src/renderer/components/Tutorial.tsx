import { useEffect, useState } from 'react'
import { useUi } from '@/stores/ui'
import { useDialogLayer } from './dialogFocus'

// The optional tour is opened explicitly from Settings, including on first use.

interface Step {
  icon: string
  title: string
  body: string
  tip?: string
}

const STEPS: Step[] = [
  { icon: '▶', title: 'Willkommen bei GlattTube', body: 'Deine lokale Mediathek für Videos, Bilder und Audio. Diese Tour ist freiwillig: Du kannst sie jederzeit schliessen und unter Einstellungen → Tutorial ansehen erneut öffnen.' },
  { icon: '1', title: 'Mediathek hinzufügen', body: 'Füge über + Ordner einen Medienordner hinzu oder importiere einzelne Dateien über + Dateien. GlattTube katalogisiert vorhandene Dateien; ein Import verschiebt sie nicht. Fortschritt und mögliche Probleme stehen bei den Hintergrundaufgaben.' },
  { icon: '2', title: 'Ordnerüberwachung und Archive', body: 'Normale Profile beobachten registrierte Ordner. Im Archiv-Modus entfällt die laufende Überwachung; nutze Neu scannen, um Änderungen einzulesen. Ein nicht erreichbares Laufwerk ist nicht automatisch eine gelöschte Bibliothek.' },
  { icon: '3', title: 'Profile, Icons und Farben', body: 'Unten links wechselst du zwischen unabhängigen Bibliotheken. Unter Profil verwalten wählst du ein Symbol und eine App-Akzentfarbe. Farben und Symbole werden sofort gespeichert. Das rote GlattTube-Logo bleibt bestehen.' },
  { icon: '4', title: 'Kategorien, Tags und Suche', body: 'Nutze die Kategorieauswahl und den Quellfilter oberhalb der Mediathek. Kategorien lassen sich umbenennen und zusammenführen, ohne Dateien zu verschieben. Tags kannst du auch im Player bearbeiten. Suche und Filter grenzen die Ansicht ein; Filter zurücksetzen zeigt wieder alle passenden Inhalte.' },
  { icon: '5', title: 'Player und Vorschau', body: 'Öffne eine Karte für den Player. Leertaste pausiert, die Pfeile wechseln das Medium und F schaltet Vollbild. Videos können nach kurzem Hover eine stumme Vorschau ab der Mitte zeigen. Bei nicht unterstützten Codecs bleibt das Thumbnail; standardmässig gilt die Windows-Einstellung für reduzierte Bewegung. Unter Einstellungen → Sichtbarkeit kannst du die Videovorschau ausdrücklich ein- oder ausschalten.' },
  { icon: '6', title: 'Bearbeitung und Hintergrundaufgaben', body: 'Der orange markierte Bearbeitungsmodus erlaubt echte Dateioperationen. Verschieben, Umbenennen, Löschen oder Überschreiben kann Originaldateien ändern. Prüfe Ziel und Auswahl. Hintergrundaufgaben melden Fortschritt, Fehler und Teilabschlüsse; ein Abbruch ist nicht automatisch ein Rückgängigmachen.' }
]

/** Optional tour, opened explicitly from Settings. */
export function Tutorial(): JSX.Element | null {
  const open = useUi((s) => s.tutorialOpen)
  const setOpen = useUi((s) => s.setTutorialOpen)
  const [step, setStep] = useState(0)
  const { ref, dismiss } = useDialogLayer({ enabled: open, onClose: () => setOpen(false) })

  useEffect(() => {
    if (open) setStep(0)
  }, [open])

  if (!open) return null

  const cur = STEPS[step]
  const last = step === STEPS.length - 1
  const close = dismiss

  return (
    <div
      className="fixed inset-0 z-[95] grid place-items-center bg-black/70 p-6"
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div ref={ref} role="dialog" aria-modal="true" aria-label="GlattTube Tutorial" tabIndex={-1} className="w-full max-w-xl max-h-[85vh] flex flex-col bg-panel border border-line rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-line shrink-0">
          <div className="text-xs uppercase tracking-wide text-dim">
            Tutorial · Schritt {step + 1} / {STEPS.length}
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Tutorial überspringen"
            className="w-8 h-8 grid place-items-center rounded-md text-dim hover:text-text hover:bg-panel2"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-6 overflow-auto">
          <div className="flex items-start gap-4">
            <div className="grid place-items-center w-14 h-14 rounded-2xl bg-accent/15 text-3xl shrink-0">
              {cur.icon}
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-text tracking-tight">{cur.title}</h2>
              <p className="text-sm text-dim leading-relaxed mt-2">{cur.body}</p>
              {cur.tip && (
                <div className="mt-3 flex items-start gap-2 rounded-lg bg-accent/10 border border-accent/30 px-3 py-2">
                  <span className="text-accent text-sm shrink-0">💡 Tipp</span>
                  <span className="text-sm text-text">{cur.tip}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-3 px-6 py-4 border-t border-line shrink-0">
          <div className="flex items-center gap-1.5">
            {STEPS.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Schritt ${i + 1}`}
                onClick={() => setStep(i)}
                className={`h-2 rounded-full transition-all ${i === step ? 'w-5 bg-accent' : 'w-2 bg-line hover:bg-dim'}`}
              />
            ))}
          </div>
          <div className="flex-1" />
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="px-3.5 py-1.5 rounded-md text-sm bg-panel2 border border-line text-text hover:border-dim"
            >
              Zurück
            </button>
          )}
          <button
            type="button"
            onClick={() => (last ? close() : setStep((s) => s + 1))}
            className="px-4 py-1.5 rounded-md text-sm font-medium bg-accent text-on-accent hover:bg-accent-hover"
          >
            {last ? 'Fertig' : 'Weiter'}
          </button>
        </div>
      </div>
    </div>
  )
}
