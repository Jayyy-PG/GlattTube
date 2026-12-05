import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { join } from 'path'
import { APP_ENTRY, APP_ORIGIN } from '../shared/mediaUrl'
import { createLocalResourceHandlers } from './services/localResources'
import { tracePreviewRequests } from './services/previewDiagnostics'
import { hardenedWebPreferences, installWindowSecurity, protectWindow, rendererEntry } from './services/windowSecurity'

// Expose HTMLMediaElement.audioTracks / videoTracks (off by default in Blink),
// so users can switch between embedded audio tracks (e.g. OBS/Medal recordings).
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks')
import { registerWindowIpc } from './ipc/window'
import { registerFilesIpc } from './ipc/files'
import { registerConfigIpc } from './ipc/config'
import { registerLibraryIpc } from './ipc/library'
import { registerVolumesIpc } from './ipc/volumes'
import { registerTasksIpc } from './ipc/tasks'
import { registerThumbnailIpc, stopThumbnailJobs } from './ipc/thumbnails'
import { registerContentIpc } from './ipc/content'
import { registerCategoriesIpc } from './ipc/categories'
import { registerFileOpsIpc } from './ipc/fileops'
import { registerMediaIpc } from './ipc/media'
import { registerAppIpc } from './ipc/app'
import { registerCloudIpc } from './ipc/cloud'
import { registerProfilesIpc } from './ipc/profiles'
import { initAutoUpdate, installAfterShutdown, stopUpdateChecks } from './services/autoupdate'
import { closeShutdownAdmission } from './services/profileSession'
import { getActiveProfile, getActiveProfileId, getProfileSettings } from './services/config'
import { startWatcher, stopWatcher } from './services/watcher'
import { closeDb, getCurrentDbFile, switchProfileDb } from './db/connection'
import { paths } from './services/paths'
import { bindProfileSession, waitForOperations, listOperations } from './services/profileSession'
import { drainTransfers, hasOutstandingTransfers } from './services/transferDispatch'
import { stopMediaProcesses } from './services/mediaProcess'
import { stopSearchReads } from './services/searchRead'
import { stopLibraryVolumeReads } from './services/libraryVolumes'
import { acquireSingleInstance } from './services/singleInstance'

let win: BrowserWindow | null = null
const instance = acquireSingleInstance(app, () => win, process.env['GLATTTUBE_USER_DATA'])
if (instance.primary) {
protocol.registerSchemesAsPrivileged([
  { scheme:'glatt-app',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true} },
  { scheme:'glatt-media',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true} }
])
const rendererUrl = rendererEntry(APP_ENTRY, app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'])
installWindowSecurity(ipcMain, () => win, rendererUrl)

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 880,
    minHeight: 600,
    backgroundColor: '#101418',
    frame: false,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      ...hardenedWebPreferences,
      preload: join(__dirname, '../preload/index.js'),
    }
  })
  protectWindow(win.webContents)

  win.loadURL(rendererUrl)

  win.once('ready-to-show', () => {
    win?.show()
    instance.windowReady()
    // chokidar walks every watched root (depth 12, possibly a NAS) to install
    // watches. Let the first frame and the initial library query have the disk
    // first — a few seconds later is still "instant" for detecting new clips.
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      const profile = getActiveProfile()
      const settings = getProfileSettings(profile.id)
      startWatcher(settings.folders, win, profile.id, { archiveMode: profile.archiveMode })
    }, 1500)
  })
  win.on('closed', () => {
    win = null
  })
  win.on('close', event => {
    if (!drained && (hasOutstandingTransfers() || listOperations().some(op=>op.kind==='fileop'||op.kind==='export'))) {
      // Retain the task UI while graceful shutdown awaits native proof. A lost
      // channel must not leave an invisible, permanently running application.
      event.preventDefault()
      app.quit()
    }
  })
}

app.whenReady().then(() => {
  const resources=createLocalResourceHandlers(join(__dirname,'../renderer'),rendererUrl===APP_ENTRY?APP_ORIGIN:new URL(rendererUrl).origin)
  protocol.handle('glatt-app',resources.app)
  protocol.handle('glatt-media',tracePreviewRequests(resources.media,rendererUrl===APP_ENTRY?APP_ORIGIN:new URL(rendererUrl).origin))
  // Runs the one-time profile migration (idempotent — a no-op after the first
  // launch on this build) and opens the ACTIVE profile's database file. The
  // existing default-profile database is referenced by its existing filename,
  // never copied/renamed/recreated.
  const profile = getActiveProfile()
  switchProfileDb(paths.dbFileForProfile(profile.dbFile))
  // Every tracked operation binds to the profile + DB file open at its start.
  bindProfileSession({ activeProfileId: getActiveProfileId, currentDbFile: getCurrentDbFile })

  registerWindowIpc()
  registerFilesIpc()
  registerConfigIpc()
  registerLibraryIpc(() => win)
  registerVolumesIpc()
  registerTasksIpc(() => win)
  registerThumbnailIpc()
  registerContentIpc()
  registerCategoriesIpc()
  registerFileOpsIpc()
  registerMediaIpc(() => win)
  registerAppIpc()
  registerCloudIpc(() => win)
  registerProfilesIpc(() => win)
  createWindow()
  // Nothing about the first frame depends on the update check; keep the network
  // and the main process free while the library loads.
  setTimeout(() => initAutoUpdate(() => win), 4000)
})

let quitting = false
let drained = false
app.on('before-quit', event => {
  if (drained) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  void (async () => {
    await closeShutdownAdmission()
    await stopUpdateChecks()
    await stopWatcher()
    await stopThumbnailJobs()
    await stopSearchReads()
    await stopLibraryVolumeReads()
    // Finish admitted physical operations in their original DB. Never kill an
    // orchestration worker while its native helper may still delete a source.
    while (!(await waitForOperations(30000)).settled) { /* keep awaiting owners */ }
    await stopMediaProcesses()
    await drainTransfers()
    closeDb()
    drained = true
    await installAfterShutdown()
    app.quit()
  })().catch(error => { quitting = false; console.error('[GlattTube] shutdown failed:', error) })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
}
