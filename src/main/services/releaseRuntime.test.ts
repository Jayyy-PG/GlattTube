import { expect, it, vi } from 'vitest'
import { join } from 'path'
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))
import { resolveFfmpegPath } from './ffmpeg'
it('uses only the pinned managed FFmpeg runtime, never ffmpeg-static or PATH', () => {
  expect(resolveFfmpegPath()).toBe(join(process.cwd(), 'resources', 'bin', 'ffmpeg', 'ffmpeg.exe'))
})
