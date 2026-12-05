import { beforeEach, expect, it, vi } from 'vitest'
import type { MediaProcessResult } from './mediaSupervisor'
const state = vi.hoisted(() => ({ jobs: [] as { resolve: (r: MediaProcessResult) => void; cancel: ReturnType<typeof vi.fn> }[] }))
vi.mock('./mediaSupervisor', () => ({ closeIdleMediaOwners: () => {}, launchMediaProcess: () => {
  const cancel = vi.fn()
  const promise = new Promise<MediaProcessResult>(resolve => state.jobs.push({ resolve, cancel }))
  return { promise, cancel }
} }))
beforeEach(() => { vi.resetModules(); state.jobs.length = 0 })
const reply = { code: 0, stderr: '', cancelled: false, dispatchMs: 1, elapsedMs: 2, closed: true }
async function finish(index: number, result = reply): Promise<void> {
  state.jobs[index].resolve(result)
  await Promise.resolve(); await Promise.resolve()
}

it('settles a cancelled queued probe immediately without launching a process', async () => {
  const { runMediaProcess } = await import('./mediaProcess')
  const busy = Array.from({ length: 4 }, () => runMediaProcess('fixture', [], 1000))
  const controller = new AbortController()
  let settled = false
  const queued = runMediaProcess('fixture', [], 1000, controller.signal).then(r => { settled = true; return r })
  controller.abort()
  await Promise.resolve()
  expect(settled).toBe(true)
  for (let n = 0; n < 4; n++) await finish(n)
  await Promise.all(busy)
  expect(await queued).toMatchObject({ cancelled: true })
  expect(state.jobs).toHaveLength(4)
})

it('retains a cancelled decoder slot until the supervisor confirms native close', async () => {
  const { runMediaProcess } = await import('./mediaProcess')
  const controller = new AbortController()
  const first = runMediaProcess('fixture', [], 1000, controller.signal)
  const rest = Array.from({ length: 4 }, () => runMediaProcess('fixture', [], 1000))
  controller.abort()
  expect(state.jobs[0].cancel).toHaveBeenCalledOnce()
  expect(state.jobs).toHaveLength(4)
  await finish(0, { ...reply, cancelled: true })
  expect(state.jobs).toHaveLength(5)
  for (let n = 1; n < 5; n++) await finish(n)
  expect(await first).toMatchObject({ cancelled: true })
  await Promise.all(rest)
})

it('refuses new decoder work after uncertain supervisor loss', async () => {
  const { runMediaProcess } = await import('./mediaProcess')
  const first = runMediaProcess('fixture', [], 1000)
  await finish(0, { ...reply, cancelled: true, closed: false })
  expect(await first).toMatchObject({ cancelled: true, closed: false })
  expect(await runMediaProcess('fixture', [], 1000)).toMatchObject({ cancelled: true })
  expect(state.jobs).toHaveLength(1)
})
