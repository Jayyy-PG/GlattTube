import { afterAll, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: () => null }) })
afterAll(() => vi.unstubAllGlobals())
// Server rendering reads Zustand's creation snapshot; supply the fixture state
// through its selector while exercising the real React component markup.
vi.mock('@/stores/tasks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/stores/tasks')>()
  return { ...actual, useTasks: Object.assign((selector: (s: ReturnType<typeof actual.useTasks.getState>) => unknown) => selector(actual.useTasks.getState()), actual.useTasks) }
})
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TaskPanel, taskPercent } from './TaskStatus'
import { emptyTaskCounts, type BackgroundTask } from '@shared/tasks'
import { useTasks } from '@/stores/tasks'
const task = (): BackgroundTask => ({ id: 'task-1', revision: 1, profileId: 'A', kind: 'import', state: 'running', phase: 'scanning',
  startedAt: 0, updatedAt: 0, cancellable: true, cancelRequested: false, counts: emptyTaskCounts(), knownTotal: null, issues: [] })
describe('M2.2 real React task rendering', () => {
  it('retains the transfer barrier but removes an exhausted verification action', () => {
    const t = task(); t.kind = 'fileop'; t.state = 'waiting'; t.phase = 'finishing'; t.cancellable = false
    Object.assign(t, { transfer: { state: 'unresolved', id: 'native-1', attempts: 3, retryable: false } })
    useTasks.setState({ snapshot: { sessionId: 'main', sequence: 1, context: { __profile: 'A', __generation: 0 }, tasks: [t], offset: 0, total: 1,
      summary: { label: 'Dateitransfer ungeklärt', busy: false, active: 1, attention: 1, rescanning: false } } })
    const html = renderToStaticMarkup(createElement(TaskPanel, { onClose: () => {} }))
    expect(html).not.toContain('Abschluss erneut prüfen</button>')
    expect(html).toContain('Prüfungen ausgeschöpft')
    expect(html).toContain('Dateitransfer ungeklärt')
    expect(html).not.toContain('aria-label="Aufgabe abbrechen"')
  })
  it.each(['verifying','unresolved'])('renders native transfer %s as a persistent diagnostic with safe controls', state => {
    const t = task(); t.kind = 'fileop'; t.state = 'waiting'; t.phase = 'finishing'; t.cancellable = false
    Object.assign(t, { transfer: { state, id: 'native-1' } })
    useTasks.setState({ snapshot: { sessionId:'main',sequence:1,context:{__profile:'A',__generation:0},tasks:[t],offset:0,total:1,
      summary:{label:'Dateitransfer prüfen',busy:false,active:1,attention:1,rescanning:false} } })
    const html = renderToStaticMarkup(createElement(TaskPanel,{onClose:()=>{}}))
    expect(html).toContain(state === 'verifying' ? 'Dateitransfer wird geprüft' : 'Dateitransfer ungeklärt')
    expect(html).not.toContain('aria-label="Aufgabe abbrechen"')
    expect(html).not.toContain('Umfang wird während der Verarbeitung ermittelt')
    expect(html).not.toContain('Dieser Schritt muss sicher abgeschlossen werden; bitte warten.')
    if(state === 'unresolved') expect(html).toContain('Abschluss erneut prüfen')
  })

  it('renders confirmed moved and failed counters independently from acknowledged cancellation', () => {
    const t = task(); t.kind = 'export'; t.state = 'partial'; t.completedAt = 100
    t.result = { durationMs: 100, cancelled: true, allRootsProcessed: null, moved: 1, copied: 0, partial: 0, failed: 1 }
    useTasks.setState({ snapshot: { sessionId: 'main', sequence: 1, context: { __profile: 'A', __generation: 0 }, tasks: [t], offset: 0, total: 1,
      summary: { label: 'Teilweise abgeschlossen', busy: false, active: 0, attention: 1, rescanning: false } } })
    const html = renderToStaticMarkup(createElement(TaskPanel, { onClose: () => {} }))
    expect(html).toContain('Teilweise abgeschlossen'); expect(html).toContain('Verschoben</dt><dd>1</dd>')
    expect(html).toContain('Nicht abgeschlossen</dt><dd>1</dd>'); expect(html).toContain('Abbruch bestätigt')
  })
  it('offers explicit recovery after exhausted retries without asking the user to keep waiting', () => {
    const t = task(); t.kind = 'watcher'; t.state = 'failed'; t.cancellable = false
    t.cancelReason = 'Dieser Schritt muss sicher abgeschlossen werden; bitte warten.'
    t.watcher = { mode: 'live', registration: 'ready', reconciliation: 'degraded', retriesExhausted: true }
    useTasks.setState({ snapshot: { sessionId: 'main', sequence: 1, context: { __profile: 'A', __generation: 0 }, tasks: [t], offset: 0, total: 1,
      summary: { label: 'Eingeschränkt', busy: false, active: 0, attention: 1, rescanning: false } } })
    const html = renderToStaticMarkup(createElement(TaskPanel, { onClose: () => {} }))
    expect(html).toContain('Überwachung erneut starten'); expect(html).not.toContain('bitte warten')
  })
  it('shows deliberate idle archive mode without an initializing phase', () => {
    const t = task(); t.kind = 'watcher'; t.state = 'idle'; t.phase = 'initializingWatcher'
    t.watcher = { mode: 'archive', registration: 'stopped', reconciliation: 'stopped', retriesExhausted: false }
    useTasks.setState({ snapshot: { sessionId: 'main', sequence: 1, context: { __profile: 'A', __generation: 0 }, tasks: [t], offset: 0, total: 1,
      summary: { label: 'Archiv', busy: false, active: 0, attention: 0, rescanning: false } } })
    const html = renderToStaticMarkup(createElement(TaskPanel, { onClose: () => {} }))
    expect(html).toContain('Nur manuelle Scans'); expect(html).not.toContain('Überwachung registrieren')
  })
  it('does not invent percentages or show 100 before finalization', () => {
    const t = task(); expect(taskPercent(t)).toBeNull()
    t.knownTotal = 10; t.counts.imported = 5; expect(taskPercent(t)).toBe(50)
    t.counts.imported = 10; expect(taskPercent(t)).toBeNull()
    t.completedAt = 100; t.state = 'completed'; expect(taskPercent(t)).toBe(100)
    t.state = 'partial'; expect(taskPercent(t)).toBeNull()
  })
  it('does not infer 100 percent from terminal state without matching settled outcomes', () => {
    const t = task(); t.knownTotal = 3; t.state = 'completed'; t.completedAt = 100
    t.counts.imported = 1
    expect(taskPercent(t)).toBeNull()
    t.counts.skipped = 2
    expect(taskPercent(t)).toBe(100)
  })
  it('renders a nonmodal labelled region, real cancel button and bounded technical details', () => {
    const t = task(); t.issues = [{ kind: 'filesystem', code: 'EACCES', count: 2, message: 'Zugriff fehlgeschlagen.', action: 'Zugriffsrechte prüfen.', detail: 'fixture path' }]
    useTasks.setState({ snapshot: { sessionId: 'main', sequence: 1, context: { __profile: 'A', __generation: 0 }, tasks: [t], offset: 0, total: 1,
      summary: { label: 'Medien werden importiert', busy: true, active: 1, attention: 0, rescanning: false } } })
    const html = renderToStaticMarkup(createElement(TaskPanel, { onClose: () => {} }))
    expect(html).toContain('role="region"'); expect(html).not.toContain('aria-modal')
    expect(html).toContain('aria-label="Aufgabe abbrechen"'); expect(html).toContain('<details')
    expect(html).toContain('Zugriffsrechte prüfen.'); expect(html).toContain('Dateien geprüft')
    expect(html).not.toContain('inset-0'); expect(html).toContain('aria-live="off"')
  })
})
