import { expect, it } from 'vitest'
import { generateThumb, probeAudioTracks } from './ffmpeg'
import { makeTree } from '../test/fixtures'
import { promises as fs } from 'fs'
import { join } from 'path'

it('keeps Main responsive even for the first real FFmpeg launch and missing input', async () => {
  const root = makeTree({})
  try {
    let last = performance.now(), maxTimerMs = 0
    const timer = setInterval(() => { const now = performance.now(); maxTimerMs = Math.max(maxTimerMs, now-last); last=now }, 5)
    const start = performance.now()
    const job = generateThumb(join(root, 'missing.mp4'), join(root, 'out.jpg'), 1)
    const dispatchMs = performance.now() - start
    const result = await job
    clearInterval(timer)
    console.log('M3_MEDIA_LAUNCH', JSON.stringify({ dispatchMs, maxTimerMs, totalMs: performance.now()-start }))
    expect(result.ok).toBe(false)
    expect(dispatchMs).toBeLessThan(100)
    expect(maxTimerMs).toBeLessThan(200)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 30000)

it('does not reintroduce launch blocking when playback probes audio streams', async () => {
  const root = makeTree({})
  try {
    const start = performance.now()
    const job = probeAudioTracks(join(root, 'missing.mp4'))
    const dispatchMs = performance.now() - start
    expect(await job).toEqual([])
    expect(dispatchMs).toBeLessThan(100)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
