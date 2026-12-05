// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MediaCard } from './MediaCard'
import { usePreview } from '../stores/preview'
import type { MediaItem } from '@shared/types'
import { previewDiagnostics } from '../lib/previewDiagnostics'

let host: HTMLDivElement, root: Root, reduced = false
let intersect: ((entries: { isIntersecting: boolean }[]) => void)[]
const item = { id: 'hover', title: 'Synthetic', path: 'G:/synthetic/clip.mp4', type: 'video', tags: [], size: 9, durationSecs: 100, thumbPath: 'G:/synthetic/thumb.jpg' } as unknown as MediaItem
beforeEach(() => {
  vi.useFakeTimers(); reduced = false; intersect = []
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('IntersectionObserver', class { constructor(fn: typeof intersect[number]) { intersect.push(fn) } observe() {} disconnect() {} })
  Object.assign(window, { matchMedia: () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }), api: { session: { bind: () => ({ isCurrent: () => true, thumb: { ensure: async () => ({ thumb: null }), demand: async () => {} } }) } } })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  usePreview.setState({ activeId: null })
  usePreview.setState({ preference: 'system' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
async function mount() { await act(async () => root.render(createElement(MediaCard, { item, width: 240, thumbHeight: 135, onOpen() {} }))) }
async function hover(enter: boolean) { await act(async () => host.querySelector('[role="group"]')!.dispatchEvent(new MouseEvent(enter ? 'mouseover' : 'mouseout', { bubbles: true, relatedTarget: document.body }))) }
async function tick(ms = 500) { await act(async () => vi.advanceTimersByTime(ms)) }

it.each([[0.4, 0.2], [100, 50], [14400, 7200]])('waits for hover, seeks a %s-second video before silent playback, and cancels on leave', async (duration, midpoint) => {
  await mount(); await hover(true); await tick(200)
  expect(host.querySelector('video')).toBeNull()
  await tick(300)
  const video = host.querySelector('video')!
  expect(video.autoplay).toBe(false)
  expect(video.preload).toBe('auto')
  expect(video.muted).toBe(true)
  Object.defineProperty(video, 'duration', { value: duration })
  await act(async () => video.dispatchEvent(new Event('loadedmetadata')))
  expect(video.currentTime).toBe(midpoint)
  expect(video.play).toHaveBeenCalledTimes(1)
  await act(async () => video.dispatchEvent(new Event('seeked')))
  expect(video.play).toHaveBeenCalledTimes(1)
  await hover(false)
  expect(video.pause).toHaveBeenCalled()
  expect(video.getAttribute('src')).toBeNull()
  expect(host.querySelector('video')).toBeNull()
})
it('releases a corrupt preview and ignores late playback events after leaving', async () => {
  await mount(); await hover(true); await tick()
  const video = host.querySelector('video')!
  await act(async () => video.dispatchEvent(new Event('error')))
  expect(usePreview.getState().activeId).toBeNull()
  expect(video.getAttribute('src')).toBeNull()
  await act(async () => video.dispatchEvent(new Event('seeked')))
  expect(video.play).not.toHaveBeenCalled()
})
it('does not activate after a short hover or unmount with a pending timer', async () => {
  await mount(); await hover(true); await tick(200); await hover(false); await tick()
  expect(usePreview.getState().activeId).toBeNull()
  await hover(true); await act(async () => root.render(null)); await tick()
  expect(usePreview.getState().activeId).toBeNull()
})
it('suppresses previews for reduced motion and stops an active preview leaving the viewport', async () => {
  reduced = true; await mount(); await hover(true); await tick()
  expect(host.querySelector('video')).toBeNull()
  reduced = false; await hover(false); await hover(true); await tick()
  expect(host.querySelector('video')).not.toBeNull()
  await act(async () => intersect.forEach(fn => fn([{ isIntersecting: false }])))
  expect(host.querySelector('video')).toBeNull()
})

it('requests playback after metadata without depending on a seeked event to resume loading', async () => {
  await mount(); await hover(true); await tick()
  const video = host.querySelector('video')!
  Object.defineProperty(video, 'duration', { value: 100 })
  await act(async () => video.dispatchEvent(new Event('loadedmetadata')))
  expect(video.currentTime).toBe(50)
  expect(video.play).toHaveBeenCalledTimes(1)
})
it('keeps the thumbnail visible until a playable preview frame and stops when selected', async () => {
  await mount(); await hover(true); await tick()
  const video = host.querySelector('video')!
  expect(video.style.opacity).toBe('0')
  await act(async () => host.querySelector('button')!.click())
  expect(host.querySelector('video')).toBeNull()
  expect(video.getAttribute('src')).toBeNull()
})
it('falls back after a stalled load instead of leaving an indefinite black video', async () => {
  await mount(); await hover(true); await tick(); await tick(8000)
  expect(host.querySelector('video')).toBeNull()
})

it('never puts diagnostic badges on cards when Windows suppresses a preview', async () => {
  reduced = true; await mount(); await hover(true); await tick()
  expect(host.querySelector('[role="img"]')).toBeNull()
})
it('explicitly enabled previews override reduced motion', async () => {
  usePreview.setState({ preference: 'on' })
  reduced = true; await mount(); await hover(true); await tick()
  expect(host.querySelector('video')).not.toBeNull()
})
it('explicitly disabled previews allocate no hover timer or video', async () => {
  usePreview.setState({ preference: 'off' })
  await mount(); await tick(150)
  const before = vi.getTimerCount()
  await hover(true)
  expect(vi.getTimerCount()).toBe(before)
  await tick(); expect(host.querySelector('video')).toBeNull()
})
it('a preference change cancels pending and active previews', async () => {
  await mount(); await hover(true); await tick(100)
  await act(async () => usePreview.setState({ preference: 'off' }))
  await tick(); expect(host.querySelector('video')).toBeNull()
  await act(async () => usePreview.setState({ preference: 'on' }))
  await hover(false); await hover(true); await tick()
  expect(host.querySelector('video')).not.toBeNull()
  await act(async () => usePreview.setState({ preference: 'off' }))
  expect(host.querySelector('video')).toBeNull()
})

it('reveals decoded midpoint data arriving after playing/seeked, instead of staying transparent', async () => {
  await mount(); await hover(true); await tick()
  const video = host.querySelector('video')!
  Object.defineProperty(video, 'duration', { value: 100 })
  await act(async () => video.dispatchEvent(new Event('loadedmetadata')))
  // Chromium readiness may change independently of these event callbacks.
  Object.defineProperty(video, 'seeking', { value: true, configurable: true })
  await act(async () => video.dispatchEvent(new Event('playing')))
  Object.defineProperty(video, 'seeking', { value: false })
  await act(async () => video.dispatchEvent(new Event('seeked')))
  Object.defineProperty(video, 'readyState', { value: 2 })
  await act(async () => video.dispatchEvent(new Event('loadeddata')))
  expect(video.style.opacity).toBe('1')
})
it('does not accept a playing event as evidence of decoded frames', async () => {
  await mount(); await hover(true); await tick()
  const video = host.querySelector('video')!
  await act(async () => video.dispatchEvent(new Event('playing')))
  expect(video.style.opacity).toBe('0')
})
it('records distinct presented/moving frames and cancels its owned callback on teardown', async () => {
  let callback: VideoFrameRequestCallback | undefined, next = 0
  const cancel = vi.fn()
  Object.assign(HTMLVideoElement.prototype, { requestVideoFrameCallback: (fn: VideoFrameRequestCallback) => { callback = fn; return ++next }, cancelVideoFrameCallback: cancel })
  try {
    await mount(); await hover(true); await tick()
    const video = host.querySelector('video')!
    Object.defineProperty(video, 'duration', { value: 100 })
    Object.defineProperty(video, 'readyState', { value: 2 })
    await act(async () => video.dispatchEvent(new Event('loadedmetadata')))
    await act(async () => callback!(1, { mediaTime:50, presentedFrames:1 } as VideoFrameCallbackMetadata))
    await act(async () => callback!(2, { mediaTime:50.04, presentedFrames:2 } as VideoFrameCallbackMetadata))
    const report = JSON.stringify(previewDiagnostics(null))
    expect(report).toContain('frame-presented'); expect(report).toContain('moving-frames')
    expect(report).not.toContain('G:/synthetic')
    await tick(9000)
    expect(host.querySelector('video')).not.toBeNull()
    await hover(false)
    expect(cancel).toHaveBeenCalled()
  } finally { delete (HTMLVideoElement.prototype as unknown as Record<string,unknown>).requestVideoFrameCallback; delete (HTMLVideoElement.prototype as unknown as Record<string,unknown>).cancelVideoFrameCallback }
})
