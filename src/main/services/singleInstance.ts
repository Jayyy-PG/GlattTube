import { isAbsolute, win32 } from 'path'

interface InstanceApp {
  requestSingleInstanceLock(): boolean
  setPath(name: 'userData', path: string): void
  quit(): void
  on(event: 'second-instance', listener: () => void): unknown
}
interface InstanceWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

/** Electron owns the OS lock for the entire process lifetime, including drain.
 * Explicit isolated userData paths are set before requesting that lock.
 * No manual release: another writer must not enter while shutdown is draining. */
export function acquireSingleInstance(app: InstanceApp, getWindow: () => InstanceWindow | null, userData?: string): { primary: boolean; windowReady(): void } {
  if (userData) {
    if (!isAbsolute(userData) && !win32.isAbsolute(userData)) throw new Error('GLATTTUBE_USER_DATA must be an absolute path.')
    app.setPath('userData', userData)
  }
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return { primary: false, windowReady() {} }
  }
  let pending = false
  const reveal = (): void => {
    const window = getWindow()
    if (!window || window.isDestroyed()) { pending = true; return }
    pending = false
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  app.on('second-instance', reveal)
  return { primary: true, windowReady() { if (pending) reveal() } }
}
