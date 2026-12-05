import { create } from 'zustand'
import type { ProfileActionApi } from '@shared/types'
import type { TaskSnapshot } from '@shared/tasks'

interface TaskStore {
  snapshot: TaskSnapshot | null
  error: string | null
  refresh: () => void
  page: (offset: number) => void
  cancel: (id: string) => Promise<void>
  retryWatcher: (id: string) => Promise<void>
  retryTransfer: (id:string) => Promise<void>
}
const noop = (): void => {}
export const useTasks = create<TaskStore>(() => ({ snapshot: null, error: null, refresh: noop, page: noop,
  cancel: async () => {}, retryWatcher: async () => {}, retryTransfer: async () => {} }))
let connection = 0

/** One listener, one in-flight bounded snapshot, one dirty bit. Active finite scans have bounded lost-event recovery. */
export function connectTasks(api: ProfileActionApi): () => void {
  const owner = ++connection
  let alive = true, inFlight = false, dirty = false, wanted = -1, offset = 0, session: string | undefined
  const current = (): boolean => alive && connection === owner && api.isCurrent()
  const fetch = async (): Promise<void> => {
    if (!current()) return
    dirty = true
    if (inFlight) return
    inFlight = true
    try {
      while (dirty && current()) {
        dirty = false
        const requestedOffset = offset, snapshot = await api.tasks.snapshot(requestedOffset, 32)
        if (!current()) break
        const previous = useTasks.getState().snapshot
        if ((session && snapshot.sessionId !== session) || snapshot.context.__profile !== api.context?.__profile && api.context) break
        if (snapshot.sequence < wanted || offset !== requestedOffset) {
          // Only a notification/page change received during this request may
          // request another read. A stale server must never create a busy loop.
          if (!dirty) useTasks.setState({ error: 'Aufgabenstatus ist veraltet. Bitte erneut laden.' })
          continue
        }
        if (previous?.sessionId === snapshot.sessionId && snapshot.sequence < previous.sequence) continue
        session = snapshot.sessionId; wanted = snapshot.sequence
        offset = snapshot.offset
        // Stable task objects let unchanged rows skip React work.
        const old = new Map(previous?.tasks.map(t => [t.id, t]))
        snapshot.tasks = snapshot.tasks.map(t => old.get(t.id)?.revision === t.revision ? old.get(t.id)! : t)
        if (snapshot.monitor && snapshot.monitor.id === previous?.monitor?.id &&
          snapshot.monitor.revision === previous?.monitor?.revision) snapshot.monitor = previous!.monitor
        if (previous && Object.keys(snapshot.summary).every(key => snapshot.summary[key as keyof typeof snapshot.summary] === previous.summary[key as keyof typeof snapshot.summary])) snapshot.summary = previous.summary
        useTasks.setState({ snapshot, error: null })
      }
    } catch {
      dirty = false
      if (current()) useTasks.setState({ error: 'Aufgabenstatus nicht verfügbar. Bitte erneut laden.' })
    } finally { inFlight = false }
  }
  const action = async (kind: 'cancel' | 'retryWatcher' | 'retryTransfer', id: string): Promise<void> => {
    if (!current()) return
    try {
      const accepted = await api.tasks[kind](id)
      if (!current()) return
      if (!accepted) useTasks.setState({ error: 'Diese Aktion ist gerade nicht möglich. Bitte den Aufgabenstatus prüfen.' })
      else { useTasks.setState({ error: null }); void fetch() }
    } catch {
      if (current()) useTasks.setState({ error: 'Aktion fehlgeschlagen. Laufwerk und Profil prüfen und erneut versuchen.' })
    }
  }
  useTasks.setState({ snapshot: null, error: null, refresh: () => { void fetch() },
    page: next => { offset = Math.max(0, next); void fetch() },
    cancel: id => action('cancel', id), retryWatcher: id => action('retryWatcher', id), retryTransfer: id => action('retryTransfer',id) })
  const unsubscribe = api.tasks.onChanged(change => {
    if (!current() || session && change.sessionId !== session || change.sequence <= wanted) return
    wanted = change.sequence; void fetch()
  })
  // A lost terminal notification must not leave the scan button blocked.
  // Idle watchers do not trigger periodic reads or block a new finite scan.
  const recovery = setInterval(() => {
    if (current() && (useTasks.getState().snapshot?.summary.rescanning || !useTasks.getState().snapshot)) void fetch()
  }, 5000)
  const recoverOnFocus = (): void => { if (current()) void fetch() }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('focus', recoverOnFocus)
  void fetch()
  return () => {
    if (!alive) return
    alive = false; unsubscribe(); clearInterval(recovery)
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('focus', recoverOnFocus)
    if (connection === owner) useTasks.setState({ snapshot: null, error: null, refresh: noop, page: noop, cancel: async () => {}, retryWatcher: async () => {}, retryTransfer: async () => {} })
  }
}
