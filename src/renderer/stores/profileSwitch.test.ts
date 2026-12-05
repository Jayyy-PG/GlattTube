/**
 * M1.1 Checkpoint F (renderer side): during a switch no old-profile media stays
 * visible/actionable, late old-profile responses are discarded, batch actions
 * stop at a profile change, and a failed switch shows the profile that is
 * really open. Runs the real zustand stores against a scripted window.api.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@shared/types'
import { runInProfile } from '@/lib/profileBatch'

function gate<T>(): { promise: Promise<T>; open: (v: T) => void } {
  let open!: (v: T) => void
  const promise = new Promise<T>((r) => (open = r))
  return { promise, open }
}
const media = (id: string): MediaItem =>
  ({ id, path: `C:\\${id}.mp4`, type: 'video', title: id, description: '', category: 'K', root: '', liked: false, added: '', filedate: '', size: 1, durationSecs: null, thumbPath: null, tags: [] }) as MediaItem

/** A window.api whose unspecified calls resolve to harmless defaults. */
function fakeApi(overrides: Record<string, unknown>): unknown {
  const make = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key: string) => {
        const full = [...path, key].join('.')
        if (full in overrides) return overrides[full]
        return make([...path, key])
      },
      apply: () => Promise.resolve(path.at(-1) === 'count' ? 0 : path.at(-1) === 'counts' ? { video: 0, image: 0, sound: 0 } : [])
    })
  return make([])
}

let session: string | null
let active: string
beforeEach(() => {
  vi.resetModules()
  const mem = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k)
  }
  ;(globalThis as { Audio?: unknown }).Audio = class {
    src = ''
    pause(): void {}
    play(): Promise<void> {
      return Promise.resolve()
    }
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  session = null
  active = 'A'
})
afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

function install(overrides: Record<string, unknown>): void {
  ;(globalThis as { window?: unknown }).window = {
    api: fakeApi({
      'session.setProfile': (id: string) => {
        session = id
      },
      'session.current': () => session,
      'profiles.context': () => Promise.resolve({ __profile: active, __generation: 0 }),
      'profiles.active': () => Promise.resolve(active),
      'profiles.list': () => Promise.resolve([{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }]),
      ...overrides
    })
  }
}

describe('profile switch in the renderer', () => {
  it.each([true, false])('reloads bound views under the confirmed profile context after switch success=%s', async success => {
    install({
      'library.view': async () => {
        if (!session) throw new Error('Profilkontext fehlt oder ist abgelaufen.')
        return { items: [media(`${session.toLowerCase()}1`)], totalCount: 1 }
      },
      'profiles.switch': async (id: string) => {
        if (success) active = id
        return { ok: success, activeId: active }
      }
    })
    const { useLibrary } = await import('./library')
    const { useProfiles } = await import('./profiles')
    await useProfiles.getState().load()
    await useProfiles.getState().switchTo('B')
    expect(session).toBe(success ? 'B' : 'A')
    expect(useLibrary.getState().items.map(m => m.id)).toEqual([success ? 'b1' : 'a1'])
  })

  it('hides and invalidates A’s media before asking main; a late A page never comes back; ends on B', async () => {
    const lateAPage = gate<MediaItem[]>()
    const sw = gate<{ ok: boolean; activeId: string }>()
    let listCalls = 0
    install({
      'library.view': async () => ({ items: await (++listCalls === 1 ? lateAPage.promise : Promise.resolve([media('b1')])), totalCount: 1 }),
      'library.count': () => Promise.resolve(1),
      'profiles.switch': () => sw.promise
    })
    const { useLibrary } = await import('./library')
    const { useProfiles } = await import('./profiles')
    useLibrary.setState({ items: [media('a1'), media('a2')], totalCount: 2 })
    await useProfiles.getState().load()
    expect(session).toBe('A')
    void useLibrary.getState().refresh() // an A request still in flight
    const switching = useProfiles.getState().switchTo('B')

    // Before main has answered: overlay on, A media gone, every bound call refused.
    expect(useProfiles.getState().switching).toBe(true)
    expect(useLibrary.getState().items).toEqual([])
    expect(session).toBe('')

    lateAPage.open([media('a1'), media('a2')]) // A's response arrives late
    await new Promise((r) => setTimeout(r, 0))
    expect(useLibrary.getState().items).toEqual([])

    active = 'B'
    sw.open({ ok: true, activeId: 'B' })
    await switching
    expect(useProfiles.getState()).toMatchObject({ switching: false, activeId: 'B', generation: 1 })
    expect(session).toBe('B')
    await new Promise((r) => setTimeout(r, 0))
    expect(useLibrary.getState().items.map((m) => m.id)).toEqual(['b1'])
  })

  it('a refused switch restores A as the context and reloads A', async () => {
    install({
      'library.view': () => Promise.resolve({ items: [media('a1')], totalCount: 1 }),
      'library.count': () => Promise.resolve(1),
      'profiles.switch': () => Promise.resolve({ ok: false, activeId: 'A', error: 'busy' })
    })
    const { useLibrary } = await import('./library')
    const { useProfiles } = await import('./profiles')
    await useProfiles.getState().load()
    await useProfiles.getState().switchTo('B')
    await new Promise((r) => setTimeout(r, 0))
    expect(useProfiles.getState()).toMatchObject({ switching: false, activeId: 'A' })
    expect(session).toBe('A')
    expect(useLibrary.getState().items.map((m) => m.id)).toEqual(['a1'])
  })
})

describe('runInProfile (batch actions)', () => {
  it('stops sending as soon as a switch starts mid-batch', async () => {
    let ctx: string | null = 'A'
    const sent: string[] = []
    const run = await runInProfile(['1', '2', '3', '4'], async (id) => {
      sent.push(id)
      if (id === '2') ctx = '' // the user started a profile switch while item 2 was processed
      return id
    }, { current: () => ctx })
    expect(sent).toEqual(['1', '2'])
    expect(run).toEqual({ results: ['1', '2'], aborted: true })
  })

  it('stops when the context became ANOTHER profile (never continues in B)', async () => {
    let ctx: string | null = 'A'
    const sent: string[] = []
    const run = await runInProfile(['1', '2', '3'], async (id) => {
      sent.push(id)
      ctx = 'B'
    }, { current: () => ctx })
    expect(sent).toEqual(['1'])
    expect(run.aborted).toBe(true)
  })

  it('a refusal from the main process ends the batch; no context means nothing is sent', async () => {
    const sent: string[] = []
    const refused = await runInProfile(['1', '2'], async (id) => {
      sent.push(id)
      throw new Error('Profilwechsel läuft')
    }, { current: () => 'A' })
    expect(refused).toEqual({ results: [], aborted: true })
    expect(sent).toEqual(['1'])
    const none = await runInProfile(['1'], async () => sent.push('x'), { current: () => null })
    expect(none.aborted).toBe(true)
    expect(sent).toEqual(['1'])
  })
})

it('publishes the initial active profile only after its session context is bound', async () => {
  install({})
  const { useProfiles } = await import('./profiles')
  const observed: { id: string; bound: string | null }[] = []
  const off = useProfiles.subscribe(state => { if (state.activeId) observed.push({ id: state.activeId, bound: session }) })
  try {
    await useProfiles.getState().load()
    expect(observed[0]).toEqual({ id: 'A', bound: 'A' })
  } finally { off() }
})

it.each([true, false])('commits the theme only for the confirmed profile, success=%s, without appearance rescans', async success => {
  const css = new Map<string,string>()
  vi.stubGlobal('document', { documentElement: { style: { setProperty: (k:string,v:string) => css.set(k,v) } } })
  const sw = gate<{ ok:boolean; activeId:string }>()
  install({
    'profiles.list': async () => [{ id:'A', name:'Gaming', color:'#d63a3a', icon:'controller' }, { id:'B', name:'IRL', color:'#3979dc', icon:'camera' }],
    'profiles.switch': () => sw.promise,
    'library.view': async () => ({items:[],totalCount:0})
  })
  try {
    const { useProfiles } = await import('./profiles')
    await useProfiles.getState().load()
    expect(css.get('--accent-rgb')).toBe('214 58 58')
    const pending = useProfiles.getState().switchTo('B')
    // A rapid second request is ignored by the established switching guard.
    await useProfiles.getState().switchTo('B')
    expect(css.get('--accent-rgb')).toBe('214 58 58')
    active = success ? 'B' : 'A'; sw.open({ok:success,activeId:active}); await pending
    expect(css.get('--accent-rgb')).toBe(success ? '57 121 220' : '214 58 58')
    expect(useProfiles.getState().generation).toBe(1)
    expect(css.has('--brand-rgb')).toBe(false)
  } finally { vi.unstubAllGlobals() }
})
