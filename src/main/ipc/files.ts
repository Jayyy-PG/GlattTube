import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { execFile } from 'child_process'
import { join } from 'path'
import { mediaResourceUrl } from '../../shared/mediaUrl'
import { requireLocalPath } from '../services/windowSecurity'
import { handleBound } from './bound'
import { captureMediaDialog,grantMediaExport } from '../services/mediaPermissions'
import { mediaPath } from '../services/ffmpegPolicy'

export function registerFilesIpc(): void {
  ipcMain.handle('path:toFileUrl', (_e, p: string) => mediaResourceUrl(requireLocalPath(p)))

  handleBound('dialog:pickFolder', async () => {
    const context=captureMediaDialog();if(!context)return null
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    if(r.canceled||!r.filePaths[0]||!context.isValid())return null
    mediaPath(r.filePaths[0]);return r.filePaths[0]
  })

  handleBound(
    'dialog:saveFile',
    async (_e, opts: { defaultName?: string; filters?: { name: string; extensions: string[] }[] }) => {
      const context=captureMediaDialog();if(!context)return null
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const r = await dialog.showSaveDialog(win!, {
        defaultPath: join(app.getPath('videos'), opts.defaultName || 'export.mp4'),
        filters: opts.filters || [{ name: 'Video', extensions: ['mp4', 'mkv', 'webm'] }]
      })
      if(r.canceled||!r.filePath||!context.isValid())return null
      grantMediaExport(r.filePath)
      return r.filePath
    }
  )

  ipcMain.handle('shell:showInFolder', (_e, p: string) => shell.showItemInFolder(requireLocalPath(p)))
  ipcMain.handle('shell:openFile', (_e, p: string) => shell.openPath(requireLocalPath(p)))

  ipcMain.handle('shell:openWithNative', (_e, p: string) => {
    requireLocalPath(p)
    return new Promise<void>((resolve) => {
      const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
      const openWithExe = join(sysRoot, 'System32', 'OpenWith.exe')
      execFile(openWithExe, [p], { windowsHide: true }, (err) => {
        if (!err) {
          resolve()
          return
        }
        execFile(join(sysRoot, 'System32', 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', p], { windowsHide: true }, () => resolve())
      })
    })
  })
}
