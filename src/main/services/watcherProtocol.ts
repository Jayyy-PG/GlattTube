export type WatchKind = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'
export interface WatchEvent { kind: WatchKind; path: string }
export interface WatchStart { roots: string[]; id: number }
export type WatchCommand = { type: 'ack'; id: number } | { type: 'stop' }
export type WatchMessage =
  | { type: 'ready'; id: number }
  | { type: 'error'; id: number; message: string; code?: string; path?: string }
  | { type: 'batch'; id: number; events: WatchEvent[]; reconcile: boolean; queuePeak: number }
  | { type: 'stopped'; id: number }

/** One coalesced latest state per path; overflow is explicitly reconciled. */
export class WatchQueue {
  private paths = new Map<string, WatchEvent>()
  private dirty = false
  peak = 0
  constructor(private readonly limit = 1024) {}
  push(event: WatchEvent): void {
    if (this.dirty) return
    if (!this.paths.has(event.path) && this.paths.size >= this.limit) {
      this.paths.clear(); this.dirty = true; return
    }
    this.paths.set(event.path, event)
    this.peak = Math.max(this.peak, this.paths.size)
  }
  take(limit = 32): { events: WatchEvent[]; reconcile: boolean } | null {
    if (this.dirty) { this.dirty = false; return { events: [], reconcile: true } }
    const events = [...this.paths.values()].slice(0, limit)
    for (const e of events) this.paths.delete(e.path)
    return events.length ? { events, reconcile: false } : null
  }
}
