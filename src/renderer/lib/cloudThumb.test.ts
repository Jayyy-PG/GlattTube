// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cloudThumb } from './cloudThumb'

afterEach(() => vi.restoreAllMocks())
it('seeks cloud video thumbnails to the midpoint with only metadata preloaded', async () => {
  const create = document.createElement.bind(document)
  let video!: HTMLVideoElement
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => { const element = create(tag); if (tag === 'video') video = element as HTMLVideoElement; return element }) as typeof document.createElement)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const request = cloudThumb('G:/synthetic/cloud-midpoint.mp4', 'video')
  Object.defineProperty(video, 'duration', { value: 7200 })
  video.dispatchEvent(new Event('loadedmetadata'))
  expect(video.preload).toBe('metadata')
  expect(video.muted).toBe(true)
  const at = video.currentTime
  video.dispatchEvent(new Event('error'))
  await request
  expect(at).toBe(3600)
  expect(video.getAttribute('src')).toBeNull()
})
