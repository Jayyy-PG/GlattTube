import { app, ipcMain } from 'electron'
import { rmSync } from 'fs'
import { paths } from '../services/paths'
import { closeDb } from '../db/connection'
import { stopWatcher } from '../services/watcher'
import { cancelUpdateDownload, checkForUpdates, downloadUpdate, quitAndInstall, setAutomaticUpdates, updateState } from '../services/autoupdate'
import { isSwitching } from '../services/profileSession'

/** Delete a file/dir, ignoring errors (best-effort wipe). */
function wipe(p: string): void {
  try {
    rmSync(p, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

export function registerAppIpc(): void {
  ipcMain.handle('app:version', () => app.getVersion())

  ipcMain.handle('updates:state', () => updateState())
  ipcMain.handle('updates:check', () => checkForUpdates())
  ipcMain.handle('updates:automatic', (_e, value: boolean) => setAutomaticUpdates(value))
  ipcMain.handle('updates:download', () => downloadUpdate())
  ipcMain.handle('updates:cancel', () => cancelUpdateDownload())
  ipcMain.handle('updates:install', () => quitAndInstall())

  ipcMain.handle('app:factoryReset', () => {
    if (isSwitching()) return
    stopWatcher()
    closeDb()
    const db = paths.dbFile()
    wipe(db)
    wipe(db + '-wal')
    wipe(db + '-shm')
    wipe(paths.configFile())
    wipe(paths.casinoFile())
    wipe(paths.thumbsDir())
    wipe(paths.coversDir())
    app.relaunch()
    app.exit(0)
  })
}
