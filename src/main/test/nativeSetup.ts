/**
 * Setup for *.native.test.ts (see vitest.native.config.ts).
 *
 * Replaces the `electron` module so every path the main process derives from
 * app.getPath() — profile databases, config, thumbnails — lands in a fresh,
 * disposable directory under the OS temp dir. A test can therefore never open,
 * migrate or prune the real %APPDATA%\glatttube library.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, vi } from 'vitest'
// Bound to THIS module instance: tests that simulate a restart with
// vi.resetModules() must not make teardown close a fresh, unused instance.
import { closeDb } from '../db/connection'

const userData = mkdtempSync(join(tmpdir(), 'gt-native-'))

// Hard stop if the temp dir somehow resolved into the real app data folder.
const appData = process.env.APPDATA ? resolve(process.env.APPDATA).toLowerCase() : null
if (appData && resolve(userData).toLowerCase().startsWith(appData)) {
  throw new Error(`refusing to run native tests inside APPDATA: ${userData}`)
}

/** Real IPC handlers registered by the code under test, so tests can invoke them (see fixtures.ipc). */
const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
;(globalThis as { __gtIpcHandlers?: typeof ipcHandlers }).__gtIpcHandlers = ipcHandlers
const ipcEvents = new Map<string, (...args: unknown[]) => unknown>()
;(globalThis as { __gtIpcEvents?: typeof ipcEvents }).__gtIpcEvents = ipcEvents

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: (name: string) => (name === 'temp' ? tmpdir() : userData),
    getVersion: () => '0.0.0-test'
  },
  shell: {
    trashItem: async () => {
      throw new Error('shell.trashItem is not available in native tests')
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      ;(globalThis as { __gtIpcHandlers?: Map<string, unknown> }).__gtIpcHandlers!.set(channel, fn)
    }
  },
  contextBridge: { exposeInMainWorld: (name: string, value: unknown) => {
    const world = globalThis as unknown as { window: Record<string, unknown> }
    world.window ??= {}
    world.window[name] = value
  } },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      const fn = (globalThis as { __gtIpcHandlers?: typeof ipcHandlers }).__gtIpcHandlers!.get(channel)
      if (!fn) throw new Error(`Unknown IPC: ${channel}`)
      return fn({ sender: null }, ...args)
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown) => ipcEvents.set(channel, fn),
    removeListener: (channel: string, fn: (...args: unknown[]) => unknown) => { if (ipcEvents.get(channel) === fn) ipcEvents.delete(channel) },
    removeAllListeners: (channel: string) => ipcEvents.delete(channel)
  },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })) }
}))

afterAll(async () => {
  // Release the DB handle before deleting its directory (Windows file locks).
  closeDb()
  rmSync(userData, { recursive: true, force: true })
})
