import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Execute the real entrypoint with Electron and I/O boundaries replaced. This
// never creates an Electron application, a real window, a DB, or a watcher.
const state = vi.hoisted(() => ({ granted: true, order: [] as string[], windows: 0, db: 0, ready: 0, quit: 0 }))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock() { state.order.push('lock'); return state.granted },
    setPath() { state.order.push('data-path') },
    quit() { state.quit++ }, on() {},
    whenReady() { state.ready++; return Promise.resolve() }
  },
  BrowserWindow: class {
    webContents = {}
    constructor() { state.windows++; state.order.push('window') }
    loadURL() {} once() {} on() {}
  },
  ipcMain: {}, protocol: { registerSchemesAsPrivileged() {}, handle() {} }
}))
vi.mock('./services/config', () => ({ getActiveProfile: () => ({ id: 'fixture', dbFile: 'fixture.db' }), getActiveProfileId: () => 'fixture', getProfileSettings: () => ({ folders: [] }) }))
vi.mock('./db/connection', () => ({ switchProfileDb() { state.db++; state.order.push('db') }, closeDb() {}, getCurrentDbFile: () => 'fixture.db' }))
vi.mock('./services/paths', () => ({ paths: { dbFileForProfile: () => 'fixture.db' } }))
vi.mock('./services/windowSecurity', () => ({ hardenedWebPreferences: {}, installWindowSecurity() {}, protectWindow() {}, rendererEntry: () => 'glatt-app://app/index.html' }))
vi.mock('./services/localResources', () => ({ createLocalResourceHandlers: () => ({ app() {}, media() {} }) }))
vi.mock('./services/autoupdate', () => ({ initAutoUpdate() {} }))
vi.mock('./services/watcher', () => ({ startWatcher() {}, stopWatcher() {} }))
vi.mock('./services/profileSession', () => ({ bindProfileSession() {}, waitForOperations: async () => ({ settled: true }), listOperations: () => [] }))
vi.mock('./services/transferDispatch', () => ({ drainTransfers() {}, hasOutstandingTransfers: () => false }))
vi.mock('./services/mediaProcess', () => ({ stopMediaProcesses() {} }))
vi.mock('./services/searchRead', () => ({ stopSearchReads() {} }))
vi.mock('./services/libraryVolumes', () => ({ stopLibraryVolumeReads() {} }))
vi.mock('./ipc/window', () => ({ registerWindowIpc() {} }))
vi.mock('./ipc/files', () => ({ registerFilesIpc() {} }))
vi.mock('./ipc/config', () => ({ registerConfigIpc() {} }))
vi.mock('./ipc/library', () => ({ registerLibraryIpc() {} }))
vi.mock('./ipc/volumes', () => ({ registerVolumesIpc() {} }))
vi.mock('./ipc/tasks', () => ({ registerTasksIpc() {} }))
vi.mock('./ipc/thumbnails', () => ({ registerThumbnailIpc() {}, stopThumbnailJobs() {} }))
vi.mock('./ipc/content', () => ({ registerContentIpc() {} }))
vi.mock('./ipc/categories', () => ({ registerCategoriesIpc() {} }))
vi.mock('./ipc/fileops', () => ({ registerFileOpsIpc() {} }))
vi.mock('./ipc/media', () => ({ registerMediaIpc() {} }))
vi.mock('./ipc/app', () => ({ registerAppIpc() {} }))
vi.mock('./ipc/cloud', () => ({ registerCloudIpc() {} }))
vi.mock('./ipc/profiles', () => ({ registerProfilesIpc() {} }))

beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); Object.assign(state, { granted: true, order: [], windows: 0, db: 0, ready: 0, quit: 0 }); vi.stubEnv('GLATTTUBE_USER_DATA', '') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
it('never enters application initialization when the official lock is denied', async () => {
  state.granted = false
  await import('./index')
  expect(state).toMatchObject({ windows: 0, db: 0, ready: 0, quit: 1, order: ['lock'] })
})
it('opens one database and window only after the lock and rejects rapid duplicate launches', async () => {
  await import('./index')
  expect(state.order).toEqual(['lock', 'db', 'window'])
  for (let count = 0; count < 5; count++) { state.granted = false; vi.resetModules(); await import('./index') }
  expect(state).toMatchObject({ windows: 1, db: 1, ready: 1, quit: 5 })
})
it('can initialize again when Electron grants the lock after process termination', async () => {
  await import('./index')
  // Electron/OS process-termination lock release is simulated, not executed.
  vi.resetModules(); await import('./index')
  expect(state).toMatchObject({ windows: 2, db: 2, ready: 2, quit: 0 })
})
