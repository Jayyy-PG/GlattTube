import { expect, it, vi } from 'vitest'
import * as mediaProcess from './mediaProcess'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { generateThumb, resolveFfmpegPath } from './ffmpeg'
import { registerThumbnailIpc, stopThumbnailJobs, type ThumbEnsureResult } from '../ipc/thumbnails'
import { ipc, setupProfiles } from '../test/fixtures'
import { importFolders } from './import'
import { mediaId } from '../db/id'

it('samples real synthetic black and colored frames with the supervised decoder without changing the source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gt-midpoint-'))
  const execute = mediaProcess.runMediaProcess, receipts: unknown[] = []
  const spy = vi.spyOn(mediaProcess, 'runMediaProcess').mockImplementation(async (...args) => { const result = await execute(...args); receipts.push(result); return result })
  try {
    const source = join(root, 'intro.mp4')
    const result = spawnSync(resolveFfmpegPath()!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:size=160x100:rate=10:duration=1', '-f', 'lavfi', '-i', 'color=red:size=160x100:rate=10:duration=2', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-threads', '1', source], { windowsHide: true, timeout: 10000 })
    expect(result.status).toBe(0)
    setupProfiles(['A'], { A: { folders: [root] } })
    await importFolders([root], 'A')
    registerThumbnailIpc()
    const original = readFileSync(source)
    const black = await generateThumb(source, join(root, 'black.jpg'), 0, false, undefined, undefined, true)
    const midpoint = await generateThumb(source, join(root, 'middle.jpg'), 1.5, false, undefined, undefined, true)
    expect(black, JSON.stringify(receipts)).toMatchObject({ ok: true, closed: true, poorFrame: true })
    expect(midpoint).toMatchObject({ ok: true, closed: true, poorFrame: false })
    let start = performance.now(), before = receipts.length
    const cold = await ipc<ThumbEnsureResult>('thumb:ensure', mediaId(source), source, false, { id: 'cold', priority: 'visible' }, { __profile: 'A' })
    const coldMs = performance.now() - start, coldProcesses = receipts.length - before
    start = performance.now(); before = receipts.length
    const warm = await ipc<ThumbEnsureResult>('thumb:ensure', mediaId(source), source, false, { id: 'warm', priority: 'visible' }, { __profile: 'A' })
    expect(cold.thumb).toBeTruthy(); expect(warm).toEqual(cold)
    expect(receipts.length - before).toBe(0)
    console.log(JSON.stringify({ benchmark: 'thumbnail-cache', coldMs: Math.round(coldMs), coldProcesses, warmMs: Math.round(performance.now() - start), warmProcesses: receipts.length - before }))
    expect(readFileSync(source)).toEqual(original)
  } finally { spy.mockRestore(); await stopThumbnailJobs(); await mediaProcess.stopMediaProcesses(); rmSync(root, { recursive: true, force: true }) }
}, 30000)
