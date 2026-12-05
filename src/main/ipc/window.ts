import { BrowserWindow, ipcMain } from 'electron'

export function registerWindowIpc(): void {
  const w = (): BrowserWindow | undefined =>
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]

  ipcMain.on('win:minimize', () => w()?.minimize())
  ipcMain.on('win:maximize', () => {
    const x = w()
    if (!x) return
    x.isMaximized() ? x.unmaximize() : x.maximize()
  })
  ipcMain.on('win:close', () => w()?.close())
}
