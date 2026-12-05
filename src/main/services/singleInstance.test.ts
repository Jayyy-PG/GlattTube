import { expect, it, vi } from 'vitest'
import { acquireSingleInstance } from './singleInstance'

function fixture(granted = true) {
  const listeners = new Map<string, () => void>(), order: string[] = []
  const app = {
    requestSingleInstanceLock: vi.fn(() => { order.push('lock'); return granted }),
    setPath: vi.fn(() => { order.push('path') }),
    quit: vi.fn(), on: vi.fn((event: string, fn: () => void) => { listeners.set(event, fn) })
  }
  const win = { isDestroyed: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn() }
  return { app, win, listeners, order }
}
it('denies duplicate startup before installing activation listeners', () => {
  const f = fixture(false)
  const lock = acquireSingleInstance(f.app, () => f.win)
  expect(lock.primary).toBe(false)
  expect(f.app.quit).toHaveBeenCalledTimes(1)
  expect(f.listeners.size).toBe(0)
})
it('restores and reveals the existing window on repeated user launches', () => {
  const f = fixture()
  acquireSingleInstance(f.app, () => f.win)
  for (let n = 0; n < 10; n++) f.listeners.get('second-instance')!()
  expect(f.win.restore).toHaveBeenCalledTimes(10)
  expect(f.win.show).toHaveBeenCalledTimes(10)
  expect(f.win.focus).toHaveBeenCalledTimes(10)
  expect(f.app.requestSingleInstanceLock).toHaveBeenCalledTimes(1)
})
it('defers a launch during startup until the original window is ready', () => {
  const f = fixture(); let ready = false
  const lock = acquireSingleInstance(f.app, () => ready ? f.win : null)
  f.listeners.get('second-instance')!()
  expect(f.win.focus).not.toHaveBeenCalled()
  ready = true; lock.windowReady()
  expect(f.win.focus).toHaveBeenCalledTimes(1)
  lock.windowReady()
  expect(f.win.focus).toHaveBeenCalledTimes(1)
})
it('configures an explicit absolute test data directory before the OS lock', () => {
  const f = fixture()
  acquireSingleInstance(f.app, () => null, 'G:\\isolated-test')
  expect(f.order).toEqual(['path', 'lock'])
  expect(f.app.setPath).toHaveBeenCalledWith('userData', 'G:\\isolated-test')
  expect(() => acquireSingleInstance(f.app, () => null, 'relative')).toThrow()
})
