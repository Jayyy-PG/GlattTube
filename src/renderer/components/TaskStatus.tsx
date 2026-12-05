import { memo, useEffect, useRef, useState } from 'react'
import { connectTasks, useTasks } from '@/stores/tasks'
import { useProfiles } from '@/stores/profiles'
import { taskKindLabel, taskLabel, taskPhaseLabel, terminalTask, watcherNeedsAttention, type BackgroundTask } from '@shared/tasks'
import { estimateTaskRemaining, type TaskTiming } from '@/lib/taskEta'
import { AppIcon } from './AppIcon'
import { WatcherPanel } from './WatcherPanel'

const needsAttention = (task: BackgroundTask): boolean => !!task.transfer || task.state === 'failed' || task.state === 'partial' || watcherNeedsAttention(task)

const control = 'btn-secondary text-xs'
const number = (n: number): string => n.toLocaleString('de-DE')
const duration = (ms: number): string => { const seconds = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} min` }

export function taskPercent(task: BackgroundTask): number | null {
  const settled = task.counts.imported + task.counts.updated + task.counts.alreadyPresent + task.counts.skipped
  if (task.state === 'completed' && terminalTask(task)) return task.knownTotal && settled === task.knownTotal ? 100 : null
  if (terminalTask(task) || task.transfer || !task.knownTotal || task.phase === 'finishing') return null
  return settled < task.knownTotal ? Math.floor(settled / task.knownTotal * 100) : null
}

/** The finite scan stays visible without opening the background-task panel. */
export function ScanProgress(): JSX.Element | null {
  const activeId = useProfiles(s => s.activeId), generation = useProfiles(s => s.generation), switching = useProfiles(s => s.switching)
  const snapshot = useTasks(s => s.snapshot)
  const scan = !switching && snapshot?.context.__profile === activeId && snapshot.context.__generation === generation
    ? snapshot.tasks.find(task => task.kind === 'rescan' && !terminalTask(task)) : undefined
  if (!scan) return null
  const percent = taskPercent(scan), c = scan.counts
  return <div className="px-5 py-2 border-b border-line space-y-1" aria-label="Bibliotheksscan">
    <div className="flex flex-wrap justify-between gap-x-3 text-xs text-dim"><span>{taskLabel(scan)}{percent !== null ? ` · ${percent} %` : ''}</span><span>{number(c.rootsCompleted)} von {number(c.roots)} Wurzeln abgeschlossen</span></div>
    <progress className="scan-progress block w-full h-2" max={100} value={percent ?? undefined} aria-label="Dateifortschritt des Bibliotheksscans" />
    <p className="text-xs text-dim">{number(c.directories)} Ordner · {number(c.files)} Dateien geprüft · {number(c.discovered)} Medien · {number(c.imported)} neu · {number(c.updated)} aktualisiert · {number(c.alreadyPresent + c.skipped)} übersprungen · {number(c.filesystemErrors + c.databaseErrors)} Fehler</p>
  </div>
}
const TaskRow = memo(function TaskRow({ task, now, showIssue = false }: { task: BackgroundTask; now: number; showIssue?: boolean }): JSX.Element {
  const profile = useProfiles(s => s.profiles.find(p => p.id === task.profileId)?.name ?? task.profileId)
  const cancel = useTasks(s => s.cancel), retry = useTasks(s => s.retryWatcher)
  const retryTransfer = useTasks(s=>s.retryTransfer)
  const [submitting, setSubmitting] = useState(false)
  const c = task.counts, percent = taskPercent(task)
  const timing = useRef<TaskTiming>({ key: '', samples: [] })
  const remaining = estimateTaskRemaining(task, now, timing.current)
  const eta = remaining === null ? 'Restzeit wird ermittelt' : remaining < 60_000 ? 'Noch ungefähr eine Minute' : `Noch ungefähr ${Math.ceil(remaining / 60_000)} Minuten`
  const phase = terminalTask(task) ? 'Beendet' : task.state === 'idle'
    ? task.watcher?.mode === 'archive' ? 'Nur manuelle Scans' : task.watcher?.mode === 'unconfigured' ? 'Keine Ordner eingerichtet' : 'Überwachung aktiv'
    : taskPhaseLabel[task.phase]
  const act = async (kind: 'cancel' | 'retry' | 'transfer'): Promise<void> => {
    setSubmitting(true)
    try { await (kind === 'cancel' ? cancel(task.id) : kind === 'transfer' ? retryTransfer(task.id) : retry(task.id)) } finally { setSubmitting(false) }
  }
  const retryable = task.watcher && !terminalTask(task) && (task.watcher.retriesExhausted || task.watcher.reconciliation === 'cancelled')
  return <li className="rounded-md border border-line p-3 space-y-2" data-task-id={task.id} data-task-state={task.state}>
    <div className="text-sm font-semibold">{taskLabel(task)}</div>
    <p className="text-xs text-dim">{taskKindLabel[task.kind]} · #{task.id.split(':').at(-1)}</p>
    <p className="text-xs text-dim">Profil: {profile} · {phase} · {duration(task.result?.durationMs ?? (task.completedAt ?? now) - (task.watcher?.passStartedAt ?? task.startedAt))}</p>
    {task.watcher && <p className="text-xs text-dim">{task.watcher.mode !== 'live' ? 'Manuelles Scannen bleibt verfügbar.' :
      `Registrierung: ${task.watcher.registration === 'ready' ? 'aktiv' : task.watcher.registration === 'starting' ? 'wird gestartet' : 'unterbrochen'}. ${task.watcher.reconciliation === 'complete' ? 'Abgleich vollständig.' : 'Abgleich noch nicht vollständig.'}`}</p>}
    {percent !== null && <div className="flex items-center gap-2 text-xs"><progress className="scan-progress flex-1 h-2" max={100} value={percent} aria-label="Abgeschlossene Dateiauswahl" /><span>{percent} %</span></div>}
    {!terminalTask(task) && !task.watcher && !task.transfer && percent === null && <progress className="scan-progress w-full h-2" aria-label="Scanfortschritt, Gesamtumfang unbekannt" />}
    {!terminalTask(task) && ['rescan', 'import'].includes(task.kind) && <p className="text-xs text-dim">{eta}</p>}
    {!terminalTask(task) && !task.watcher && !task.transfer && percent === null && <p className="text-xs text-dim">{task.phase === 'finishing' ? 'Abschluss wird geprüft …' : 'Umfang wird während der Verarbeitung ermittelt.'}</p>}
    {task.watcher?.pass ? <p className="text-xs text-dim">Zähler des aktuellen/letzten Abgleichs · Versuch {task.watcher.pass}</p> : null}
    {['import', 'rescan', 'watcher'].includes(task.kind) && <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums" aria-live="off">
      {([['Ordner geprüft', c.directories], ['Dateien geprüft', c.files], ['Medien gefunden', c.discovered], ['Versuche', c.attempted],
        ['Importiert', c.imported], ['Aktualisiert', c.updated], ['Bereits vorhanden', c.alreadyPresent], ['Übersprungen', c.skipped],
        ['Fehler', c.filesystemErrors + c.databaseErrors]] as [string, number][]).map(([label, value]) => <div key={label} className="flex justify-between gap-2"><dt className="text-dim">{label}</dt><dd>{number(value)}</dd></div>)}
    </dl>}
    {c.roots > 0 && <p className="text-xs text-dim">{number(c.rootsCompleted)} von {number(c.roots)} Wurzeln abgeschlossen{task.result?.allRootsProcessed === false ? c.rootsCompleted === c.roots && !c.rootsIncomplete ? ' · Abschlussabgleich unvollständig' : ' · nicht alle Ordner vollständig verarbeitet' : ''}</p>}
    {task.kind === 'export' && task.result && <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums" aria-live="off">
      {([['Verschoben', task.result.moved], ['Kopiert', task.result.copied], ['Teilweise übertragen', task.result.partial], ['Nicht abgeschlossen', task.result.failed]] as [string, number | undefined][])
        .filter(([, value]) => value !== undefined).map(([label, value]) => <div key={label} className="flex justify-between gap-2"><dt className="text-dim">{label}</dt><dd>{number(value!)}</dd></div>)}
    </dl>}
    {task.result?.cancelled && <p className="text-xs text-dim">Abbruch bestätigt. Bereits abgeschlossene Änderungen bleiben erhalten.</p>}
    {task.issues.length > 0 && <div className="space-y-1 text-xs" aria-live="off">
      {task.issues.map((issue, index) => <div key={index}><p className="text-amber-300">{issue.message} ({number(issue.count)})</p><p className="text-dim">{issue.action}</p></div>)}
      <details open={showIssue || undefined} className="text-dim"><summary className="cursor-pointer rounded focus-visible:outline focus-visible:outline-accent">Technische Details</summary>
        <pre className="mt-1 whitespace-pre-wrap break-all text-[10px] select-text">{task.issues.map(i => `${i.kind} / ${i.code} (${i.count})\n${i.detail ?? ''}`).join('\n\n')}</pre>
      </details>
    </div>}
    {!terminalTask(task) && <div className="flex flex-wrap items-center gap-2">
      {task.transfer ? task.transfer.state === 'unresolved' && (task.transfer.retryable === false ? <p className="text-xs text-dim">Prüfungen ausgeschöpft. Die Sicherheitssperre bleibt bestehen; bitte die Hinweise oben beachten.</p> : <button type="button" disabled={submitting} className={control} onClick={()=>void act('transfer')}>Abschluss erneut prüfen</button>) : task.cancellable ? <button type="button" aria-label="Aufgabe abbrechen" disabled={task.cancelRequested || submitting} className={control} onClick={() => void act('cancel')}>{task.cancelRequested ? 'Abbruch wird ausgeführt …' : 'Abbrechen'}</button>
        : task.state !== 'idle' && !retryable && <p className="text-xs text-dim">{task.cancelReason ?? 'Dieser Schritt muss sicher abgeschlossen werden; bitte warten.'}</p>}
      {retryable && <button type="button" disabled={submitting} className={control} onClick={() => void act('retry')}>Überwachung erneut starten</button>}
    </div>}
  </li>
})

export function TaskPanel({ onClose, focusAttention = false }: { onClose: () => void; focusAttention?: boolean }): JSX.Element {
  const snapshot = useTasks(s => s.snapshot), error = useTasks(s => s.error)
  const refresh = useTasks(s => s.refresh), page = useTasks(s => s.page)
  const [now, setNow] = useState(Date.now), close = useRef<HTMLButtonElement>(null)
  const [locating, setLocating] = useState(focusAttention)
  const [issueId, setIssueId] = useState<string | null>(null)
  const visited = useRef(new Set<number>())
  const firstPage = useRef(false)
  const monitor = snapshot?.monitor ?? snapshot?.tasks.find(task => task.watcher && !terminalTask(task))
  const jobs = snapshot?.tasks.filter(task => task.id !== monitor?.id && !task.watcher) ?? []
  const watcherHistory = snapshot?.tasks.filter(task => task.watcher && terminalTask(task)) ?? []
  useEffect(() => {
    if (!locating || !snapshot) return
    if (!firstPage.current) { firstPage.current = true; if (snapshot.offset) { page(0); return } }
    const issue = (monitor && needsAttention(monitor) ? monitor : undefined) ?? snapshot.tasks.find(needsAttention)
    if (issue) { setIssueId(issue.id); setLocating(false); return }
    if (visited.current.has(snapshot.offset)) return
    visited.current.add(snapshot.offset)
    if (snapshot.offset + 32 < snapshot.total) page(snapshot.offset + 32)
    else setLocating(false)
  }, [locating, snapshot, page, monitor])
  useEffect(() => { if (issueId) [...document.querySelectorAll<HTMLElement>('[data-task-panel] [data-task-id]')].find(node => node.dataset.taskId === issueId)?.scrollIntoView?.({ block: 'nearest' }) }, [issueId])
  const active = jobs.some(t => !terminalTask(t) && t.state !== 'idle')
  useEffect(() => { close.current?.focus() }, [])
  useEffect(() => { if (active) { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) } }, [active])
  return <section id="background-tasks" data-task-panel role="region" aria-label="Hintergrundaufgaben"
    className="fixed top-11 right-2 z-[450] w-[420px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-60px)] overflow-y-auto rounded-lg border border-line bg-panel shadow-2xl p-3 text-text select-text">
    <div className="flex items-center justify-between mb-3"><h2 className="text-sm font-bold">Hintergrundaufgaben</h2><button ref={close} type="button" className={control} onClick={onClose} aria-label="Aufgabenansicht schliessen">Schliessen</button></div>
    <p className="text-xs text-dim mb-3">Sie können während der Verarbeitung weiter stöbern und Medien abspielen. Die letzten 32 abgeschlossenen Aufgaben bleiben bis zum Beenden verfügbar.</p>
    {error && <div className="mb-3 text-xs text-amber-300" role="status">{error} <button type="button" className={control} onClick={refresh}>Erneut laden</button></div>}
    {!snapshot ? <p className="text-sm text-dim">Aufgabenstatus wird geladen …</p> : <>
      {monitor && !error && <WatcherPanel key={monitor.id} task={monitor} showIssue={monitor.id === issueId && !monitor.watcher?.folders?.length} onManage={onClose} />}
      <h3 className="text-sm font-semibold mb-2">Scans und Dateiaktionen</h3>
      {!jobs.length && <p className="text-sm text-dim">Keine Scans oder Dateiaktionen auf dieser Seite.</p>}
      <ul className="space-y-2">{jobs.map(task => <TaskRow key={task.id} task={task} showIssue={task.id === issueId} now={terminalTask(task) || task.state === 'idle' ? task.updatedAt : now} />)}</ul>
      {watcherHistory.length > 0 && <details className="mt-3" open={watcherHistory.some(task => task.id === issueId) || undefined}>
        <summary className="cursor-pointer py-2 text-sm">Frühere Ordnerüberprüfungen ({watcherHistory.length})</summary>
        <ul className="space-y-2">{watcherHistory.map(task => <TaskRow key={task.id} task={task}
          showIssue={task.id === issueId} now={task.updatedAt} />)}</ul>
      </details>}
      {snapshot.total > 32 && <div className="flex items-center justify-between mt-3 text-xs"><button className={control} type="button" disabled={!snapshot.offset} onClick={() => page(Math.max(0, snapshot.offset - 32))}>Zurück</button>
        <span>{snapshot.offset + 1}–{Math.min(snapshot.total, snapshot.offset + 32)} / {snapshot.total}</span>
        <button className={control} type="button" disabled={snapshot.offset + 32 >= snapshot.total} onClick={() => page(snapshot.offset + 32)}>Weiter</button></div>}
    </>}
  </section>
}

export function TaskStatus(): JSX.Element {
  const activeId = useProfiles(s => s.activeId), generation = useProfiles(s => s.generation), switching = useProfiles(s => s.switching)
  const label = useTasks(s => s.error ? 'Aufgabenstatus nicht verfügbar' : s.snapshot?.summary.label ?? 'Aufgabenstatus wird geladen')
  // Watcher registration/recovery belongs in the panel, never a moving titlebar label.
  const busy = useTasks(s => s.snapshot?.tasks.some(t => t.kind !== 'watcher' && !terminalTask(t) && t.state === 'running') ?? false)
  const active = useTasks(s => s.snapshot?.summary.active ?? 0), attention = useTasks(s => s.error ? 1 : s.snapshot?.summary.attention ?? 0)
  const [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null), container = useRef<HTMLDivElement>(null)
  const close = (): void => { setOpen(false); button.current?.focus() }
  useEffect(() => { setOpen(false); if (activeId && !switching) return connectTasks(window.api.session.bind()) }, [activeId, generation, switching])
  useEffect(() => {
    if (!open) return
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) { event.preventDefault(); event.stopPropagation(); close() } }
    const outside = (event: MouseEvent): void => { if (!container.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('keydown', key, true); document.addEventListener('mousedown', outside)
    return () => { document.removeEventListener('keydown', key, true); document.removeEventListener('mousedown', outside) }
  }, [open])
  return <div ref={container}>
    <button ref={button} data-task-toggle type="button" aria-label={`Hintergrundaufgaben: ${label}${active > 1 ? `, ${active} aktiv` : ''}${attention ? `, ${attention} mit Hinweisen` : ''}`}
      aria-expanded={open} aria-controls="background-tasks" onClick={() => setOpen(v => !v)} title={label}
      className={`relative icon-button ${attention ? 'text-amber-300' : 'text-dim'}`}>
      <AppIcon name="playlist" size={18}/>
      {busy && <span aria-hidden="true" className="absolute bottom-1 left-2 right-2 h-0.5 rounded bg-accent"/>}
      {attention > 0 && <span aria-hidden="true" className="absolute -top-0.5 right-0 text-[11px] font-bold">!</span>}
    </button>
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{label}{active > 1 ? `, ${active} Aufgaben aktiv.` : ''}</span>
    {open && <TaskPanel onClose={close} focusAttention={attention > 0} />}
  </div>
}
