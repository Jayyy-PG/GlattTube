import { afterEach, describe, expect, it } from 'vitest'
import { rmSync, readdirSync } from 'fs'
import { join } from 'path'
import { ingestBatch } from './import'
import { getDb } from '../db/connection'
import { switchToProfile } from '../ipc/profiles'
import { currentActionGeneration } from './profileSession'
import { stopWatcher } from './watcher'
import { registerLibraryIpc } from '../ipc/library'
import { ipc, makeTree, setupProfiles } from '../test/fixtures'
import type { ImportProgress } from '../../shared/types'
import type { BrowserWindow } from 'electron'
const trees: string[] = []
afterEach(async () => { await stopWatcher(); for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true }) })
function captureEvents(onEvent?: (p: ImportProgress) => void) {
  const events: ImportProgress[] = []
  const win = { isDestroyed: () => false, webContents: { send: (channel: string, p: ImportProgress) => {
    if (channel === 'import:progress') { events.push(p); onEvent?.(p) }
  } } } as unknown as BrowserWindow
  registerLibraryIpc(() => win)
  return { events, win }
}
describe('M2.1 production IPC progress', () => {
  it('bounds delivery and reports cumulative final counts across roots with origin identity', async () => {
    const roots = [makeTree(Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`a${i}.mp4`, `a-${i}`]))),
      makeTree(Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`b${i}.mp4`, `b-${i}`])))]
    trees.push(...roots); setupProfiles(['A', 'B'], { A: { folders: roots } })
    ingestBatch(roots.flatMap(root => readdirSync(root).map(name => ({ path: join(root, name), name, root,
      type: 'video' as const, ext: '.mp4', category: 'Allgemein', size: 0, mtime: '2020' }))), 'A')
    const events: ImportProgress[] = []
    registerLibraryIpc(() => ({ isDestroyed: () => false, webContents: { send: (channel: string, p: ImportProgress) => {
      if (channel === 'import:progress') events.push(p)
    } } } as unknown as BrowserWindow))
    await ipc('library:rescanAll', false, { __profile: 'A' })
    expect(events.length).toBeLessThan(100)
    expect(events.at(-1)).toMatchObject({ done: 2000, total: null, status: 'completed', context: { __profile: 'A' } })
    expect(events.filter(e => e.phase === 'scan').every(e => e.total === null)).toBe(true)
    const counts = events.map(e => e.done)
    expect(counts).toEqual([...counts].sort((a, b) => a - b))
  })
  it('reports failed SQLite writes promptly with the last discovered count and no late messages', async () => {
    const root = makeTree({ 'one.mp4': 'unique' }); trees.push(root); setupProfiles(['A'], { A: { folders: [root] } })
    getDb().exec("CREATE TRIGGER fail_import BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'injected write failure'); END")
    const { events } = captureEvents()
    await expect(ipc('library:rescanAll', false, { __profile: 'A' })).rejects.toThrow('injected write failure')
    expect(events.at(-1)).toMatchObject({ status: 'failed', done: 1, total: null })
    const count = events.length; await new Promise(r => setTimeout(r, 250)); expect(events.length).toBe(count)
  })
  it('marks an unavailable root as partial instead of displaying completed', async () => {
    const root = makeTree({}); trees.push(root); setupProfiles(['A'], { A: { folders: [join(root, 'offline')] } })
    const { events } = captureEvents()
    await ipc('library:rescanAll', false, { __profile: 'A' })
    expect(events.at(-1)).toMatchObject({ status: 'partial', done: 0, total: null })
  })
  it('cancels A with its original generation, then reports B with a distinct operation', async () => {
    const root = makeTree(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`a${i}.mp4`, `${i}`])))
    trees.push(root); setupProfiles(['A', 'B'], { A: { folders: [root] } })
    const originalGeneration = currentActionGeneration()
    let switching: ReturnType<typeof switchToProfile> | undefined
    const { events, win } = captureEvents(p => {
      if (!switching && p.context?.__profile === 'A') switching = switchToProfile('B', () => win)
    })
    await ipc('library:rescanAll', false, { __profile: 'A' })
    expect((await switching)?.ok).toBe(true)
    expect(events.at(-1)).toMatchObject({ status: 'cancelled', context: { __profile: 'A', __generation: originalGeneration } })
    const a = events.at(-1)!
    await ipc('library:rescanAll', false, { __profile: 'B' })
    expect(events.at(-1)).toMatchObject({ status: 'completed', done: 0, context: { __profile: 'B' } })
    expect(events.at(-1)?.operationId).not.toBe(a.operationId)
  })
})
