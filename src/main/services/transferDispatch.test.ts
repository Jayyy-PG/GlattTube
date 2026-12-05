import { beforeEach, expect, it, vi } from 'vitest'
import type { TransferReply } from './transferDispatch'
const state = vi.hoisted(() => ({ jobs: [] as { resolve: (r: TransferReply) => void; reject: (e: Error) => void }[] }))
vi.mock('./transferNativeOwner', () => ({ closeIdleTransferOwner: () => {}, runOwnedTransfer: () => new Promise<TransferReply>((resolve, reject) => state.jobs.push({ resolve, reject })) }))
beforeEach(() => { state.jobs.length = 0; vi.resetModules() })
const command = { executable: 'fixture', args: [], input: '', timeout: 20, maxBuffer: 1024 }
const reply = { stdout: 'linked', stderr: '', dispatchMs: 1, executionMs: 2 }

it('retains the transfer slot and drain while the independent native owner is outstanding', async () => {
  const { dispatchTransfer, drainTransfers } = await import('./transferDispatch')
  let done = false
  const first = dispatchTransfer(command), second = dispatchTransfer(command)
  const draining = drainTransfers().then(() => { done = true })
  await Promise.resolve()
  expect(done).toBe(false)
  expect(state.jobs).toHaveLength(1)
  state.jobs[0].resolve(reply)
  expect(await first).toEqual(reply)
  expect(state.jobs).toHaveLength(2)
  expect(done).toBe(false)
  state.jobs[1].resolve(reply)
  expect(await second).toEqual(reply)
  await draining
  expect(done).toBe(true)
})

it('allows subsequent work after a proven failure before native authorization', async () => {
  const { dispatchTransfer } = await import('./transferDispatch')
  const first = dispatchTransfer(command).catch(e => e), queued = dispatchTransfer(command)
  state.jobs[0].reject(new Error('not authorized'))
  expect((await first).message).toBe('not authorized')
  state.jobs[1].resolve(reply)
  expect(await queued).toEqual(reply)
})

it('bounds queued admission and settles every admitted caller', async () => {
  const { dispatchTransfer } = await import('./transferDispatch')
  const jobs = Array.from({ length: 65 }, () => dispatchTransfer(command))
  await expect(dispatchTransfer(command)).rejects.toThrow('queue full')
  for (let i = 0; i < 65; i++) { state.jobs[i].resolve(reply); await jobs[i] }
  expect(await Promise.all(jobs)).toHaveLength(65)
})

it('does not infer native completion from elapsed time or an absent receipt', async () => {
  const { dispatchTransfer, drainTransfers } = await import('./transferDispatch')
  let settled = false, drained = false
  const job = dispatchTransfer(command).then(() => { settled = true })
  const drain = drainTransfers().then(() => { drained = true })
  await new Promise(done => setTimeout(done, 40))
  expect({ settled, drained }).toEqual({ settled: false, drained: false })
  state.jobs[0].resolve(reply)
  await job; await drain
  expect({ settled, drained }).toEqual({ settled: true, drained: true })
})
