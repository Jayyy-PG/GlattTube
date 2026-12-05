import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { performance } from 'perf_hooks'
import { linkOwned } from './fileTransferIo'
import { makeTree } from '../test/fixtures'
import { dispatchTransfer } from './transferDispatch'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })

it('dispatches a real Windows publication without blocking the calling event loop', async () => {
  const root = makeTree({ 'source.mp4': 'DISPOSABLE-M3' }); roots.push(root)
  const handle = await fs.open(join(root, 'source.mp4'), 'r')
  try {
    const stat = await handle.stat({ bigint: true })
    const samples: { dispatchMs: number; totalMs: number; maxTimerMs: number }[] = []
    for (let n = 0; n < 3; n++) {
      let last = performance.now(), maxTimerMs = 0
      const timer = setInterval(() => { const now = performance.now(); maxTimerMs = Math.max(maxTimerMs, now - last); last = now }, 5)
      const started = performance.now()
      const operation = linkOwned({ path: join(root, 'source.mp4'), ino: stat.ino, dev: stat.dev }, join(root, `copy-${n}.mp4`))
      const dispatchMs = performance.now() - started
      await operation
      clearInterval(timer)
      samples.push({ dispatchMs, totalMs: performance.now() - started, maxTimerMs })
      expect(await fs.readFile(join(root, `copy-${n}.mp4`), 'utf8')).toBe('DISPOSABLE-M3')
    }
    console.log('M3_TRANSFER_SAMPLES', JSON.stringify(samples))
    expect(Math.max(...samples.map(s => s.dispatchMs))).toBeLessThan(100)
    expect(Math.max(...samples.map(s => s.maxTimerMs))).toBeLessThan(200)
  } finally { await handle.close() }
}, 60000)

it('waits for native timeout close before admitting the next helper', async () => {
  const root = makeTree({}); roots.push(root)
  const trace = join(root, 'trace')
  const command = (source: string, timeout: number) => ({ executable: process.execPath, args: ['-e', source], input: '', timeout, maxBuffer: 65536 })
  const first = dispatchTransfer(command(`require('fs').writeFileSync(${JSON.stringify(trace)}, 'started'); setTimeout(() => require('fs').appendFileSync(${JSON.stringify(trace)}, 'LATE'), 2000)`, 600))
  const second = dispatchTransfer(command(`require('fs').appendFileSync(${JSON.stringify(trace)}, '|next'); console.log('done')`, 5000))
  expect((await first).error).toBeTruthy()
  expect((await second).stdout.trim()).toBe('done')
  await new Promise(resolve => setTimeout(resolve, 2100))
  expect(await fs.readFile(trace, 'utf8')).toBe('started|next')
}, 30000)
