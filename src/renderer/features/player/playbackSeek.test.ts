// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@shared/types'
import { PlayerOverlay } from './PlayerOverlay'
import { usePlayer } from '@/stores/player'
import { useUi } from '@/stores/ui'

// The real component and stores run. Only browser media properties and pointer
// capture are emulated: jsdom has neither a decoder nor pointer capture dispatch.
const item: MediaItem = {
  id: 'seek-fixture', type: 'video', path: 'G:/isolated-fixtures/seek.mp4', root: 'G:/isolated-fixtures',
  title: 'Seek fixture', description: '', category: 'Tests', liked: false, added: '2026-11-04T12:00:00Z',
  filedate: '2026-11-04T12:00:00Z', size: 1024, durationSecs: 1500, thumbPath: null, tags: []
}
let host: HTMLDivElement, root: Root, video: HTMLVideoElement, slider: HTMLInputElement
let mediaTime: number, assignments: number[]
const captures = new Map<number, Element>()
const pointerId = 7

it('tags a playing video without remounting, seeking, pausing or owning player hotkeys', async () => {
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
  const source = video.getAttribute('src')
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Tags"]')!.click() })
  const popup = document.querySelector('[aria-label="Tags bearbeiten"]')!
  expect(document.fullscreenElement!.contains(popup)).toBe(true)
  const input = popup.querySelector('input')!
  for (const key of [' ', 'ArrowRight', 'f']) await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  await act(async () => { popup.querySelector<HTMLButtonElement>('[aria-label="Tag Sport hinzufügen"]')!.click() })
  expect(host.querySelector('video')).toBe(video); expect(video.getAttribute('src')).toBe(source)
  expect(video.currentTime).toBe(12); expect(assignments).toEqual([]); expect(pause).not.toHaveBeenCalled()
  expect(usePlayer.getState().current()?.tags).toEqual(['Sport'])
})
const installCapture = (): void => {
  slider = host.querySelector<HTMLInputElement>('input[aria-label="Wiedergabeposition"]')!
  Object.assign(slider, {
    setPointerCapture: (id: number) => { captures.set(id, slider) },
    hasPointerCapture: (id: number) => captures.get(id) === slider,
    releasePointerCapture: (id: number) => { captures.delete(id) }
  })
}
const dispatchPointer = async (type: string, target: Element = slider): Promise<void> => {
  const captured = captures.get(pointerId)
  const recipient = type === 'pointerup' || type === 'pointercancel' ? captured ?? target : target
  if (type === 'lostpointercapture') captures.delete(pointerId)
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId, pointerType: 'mouse', button: 0, buttons: type === 'pointerdown' ? 1 : 0, isPrimary: true })
  await act(async () => { recipient.dispatchEvent(event) })
  if ((type === 'pointerup' || type === 'pointercancel') && captured) {
    captures.delete(pointerId)
    await dispatchPointer('lostpointercapture', captured)
  }
}
const input = async (value: number): Promise<void> => {
  // The prototype setter bypasses React's value tracker exactly as a native
  // range input update does; each event reaches PlayerOverlay's real onChange.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, String(value))
  await act(async () => { slider.dispatchEvent(new Event('input', { bubbles: true })) })
}
const timeupdate = async (value: number): Promise<void> => {
  mediaTime = value // Playback advancing is not an application currentTime write.
  await act(async () => { video.dispatchEvent(new Event('timeupdate')) })
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = { isCurrent: () => true, content: { setTags: async () => {} }, mediaOps: { audioTracks: async () => [], remux: async () => 'G:/isolated-fixtures/remux.mp4' }, library: { get: async () => item, categories: async () => [], tags: async () => ['Sport'] } }
  Object.assign(window, { api: { session: { bind: () => api } } })
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
  useUi.setState({ editMode: false })
  usePlayer.setState({ open: true, queue: [item], index: 0, cloud: false, paginated: false, paginatedSource: null, resumeTime: null })
  mediaTime = 12; assignments = []; captures.clear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(PlayerOverlay)))
  video = host.querySelector('video')!
  Object.defineProperties(video, {
    currentTime: { configurable: true, get: () => mediaTime, set: (value: number) => { assignments.push(value); mediaTime = value } },
    duration: { configurable: true, value: 1500 }, paused: { configurable: true, value: false }
  })
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: video.parentElement!.parentElement })
  await act(async () => { document.dispatchEvent(new Event('fullscreenchange')) })
  slider = host.querySelector<HTMLInputElement>('input[aria-label="Wiedergabeposition"]')!
  expect(slider).not.toBeNull(); expect(slider.max).toBe('1500'); expect(slider.value).toBe('12')
  installCapture()
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); captures.clear()
  usePlayer.setState({ open: false, queue: [], index: -1 })
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
  vi.restoreAllMocks()
})

describe('actual PlayerOverlay fullscreen seek interaction', () => {
  it('previews thirty drag updates and sends one decoder seek on outside release', async () => {
    await dispatchPointer('pointerdown')
    for (let step = 1; step <= 30; step++) await input(step * 10)
    const beforeRelease = assignments.length
    const preview = slider.value
    await dispatchPointer('pointerup', document.body)
    console.info(`seek-drag measurement: ${JSON.stringify({ inputEvents: 30, currentTimeWritesBeforeRelease: beforeRelease, currentTimeWritesAfterRelease: assignments.length, preview, finalTime: mediaTime })}`)
    expect(beforeRelease, 'decoder writes while dragging').toBe(0)
    expect(preview).toBe('300')
    expect(assignments).toEqual([300])
    expect(mediaTime).toBe(300)
  })
  it('keeps a pending drag preview when playback emits a timeupdate', async () => {
    await dispatchPointer('pointerdown'); await input(300)
    await timeupdate(13)
    expect(slider.value).toBe('300')
    expect(slider.getAttribute('aria-valuetext')).toBe('5:00 von 25:00')
    expect(assignments).toEqual([])
  })
  it('does not commit again when lost capture follows pointer release', async () => {
    await dispatchPointer('pointerdown'); await input(100); await input(250)
    await dispatchPointer('pointerup'); await dispatchPointer('lostpointercapture')
    expect(assignments).toEqual([250])
  })
  it.each(['pointercancel', 'lostpointercapture'])('discards a cancelled drag safely on %s', async cancellation => {
    await dispatchPointer('pointerdown'); await input(300)
    await dispatchPointer(cancellation)
    expect(assignments).toEqual([])
    expect(slider.value).toBe('12')
    await timeupdate(13)
    expect(slider.value).toBe('13')
    await input(45)
    expect(assignments).toEqual([45])
  })
  it('discards a pending drag when fullscreen ends before release', async () => {
    await dispatchPointer('pointerdown'); await input(300)
    const card = document.fullscreenElement
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
    await act(async () => { document.dispatchEvent(new Event('fullscreenchange')) })
    expect(assignments).toEqual([])
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: card })
    await act(async () => { document.dispatchEvent(new Event('fullscreenchange')) })
    installCapture(); await dispatchPointer('pointerup')
    expect(slider.value).toBe('12'); expect(assignments).toEqual([])
  })
  it('does not carry a drag into a replacement media item', async () => {
    await dispatchPointer('pointerdown'); await input(300)
    await act(async () => { usePlayer.setState({ queue: [{ ...item, id: 'replacement', path: 'G:/isolated-fixtures/replacement.mp4' }] }) })
    const replacement = host.querySelector('video')!
    const replacementWrites: number[] = []
    Object.defineProperties(replacement, { currentTime: { configurable: true, get: () => 0, set: (value: number) => replacementWrites.push(value) }, duration: { configurable: true, value: 1500 } })
    await act(async () => { replacement.dispatchEvent(new Event('loadedmetadata')) })
    await dispatchPointer('pointerup')
    expect(assignments).toEqual([]); expect(replacementWrites).toEqual([]); expect(slider.value).toBe('0')
  })
  it('discards a drag when decoder fallback replaces the same video source', async () => {
    await dispatchPointer('pointerdown'); await input(300)
    Object.defineProperty(video, 'error', { configurable: true, value: { code: 4 } })
    await act(async () => { video.dispatchEvent(new Event('error')) })
    expect(video.src).toContain('remux.mp4')
    await dispatchPointer('pointerup')
    expect(assignments).toEqual([])
    await timeupdate(14); expect(slider.value).toBe('14')
  })
  it('discards a pending drag before a file-operation dialog releases the video source', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    await act(async () => { useUi.setState({ editMode: true }) })
    await dispatchPointer('pointerdown'); await input(300)
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Bearbeiten"]')!.click() })
    expect(video.hasAttribute('src')).toBe(false)
    const editor = host.querySelector('[role="dialog"][aria-labelledby]')!
    await act(async () => { editor.querySelector<HTMLButtonElement>('[aria-label="Schliessen"]')!.click() })
    expect(video.hasAttribute('src')).toBe(true)
    await dispatchPointer('pointerup')
    expect(assignments).toEqual([])
  })
  it('keeps keyboard/non-drag range seeking immediate and leaves windowed native controls available', async () => {
    await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    await input(12.1)
    expect(assignments).toEqual([12.1]); expect(slider.value).toBe('12.1')
    await input(70)
    expect(assignments).toEqual([12.1, 70])
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
    await act(async () => { document.dispatchEvent(new Event('fullscreenchange')) })
    expect(video.controls).toBe(true)
    expect(host.querySelector('input[aria-label="Wiedergabeposition"]')).toBeNull()
    await timeupdate(71)
    expect(assignments).toEqual([12.1, 70])
  })
})
