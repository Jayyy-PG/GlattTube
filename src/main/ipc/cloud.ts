import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { CloudInfo } from '../../shared/types'
import { loadConfig, saveConfig } from '../services/config'
import {
  browse,
  recent,
  flat,
  readMarks,
  writableSub,
  writeMark,
  removeMark,
  setMeta
} from '../services/cloud'

type GetWin = () => BrowserWindow | null

/** All added cloud folders (migrating any old single active folder into the list). */
function folderList(cfg: ReturnType<typeof loadConfig>): string[] {
  const list = cfg.cloudFolders ?? []
  if (cfg.cloudFolder && !list.includes(cfg.cloudFolder)) return [cfg.cloudFolder, ...list]
  return list
}

async function info(extra?: Partial<CloudInfo>): Promise<CloudInfo> {
  const cfg = loadConfig()
  const folder = cfg.cloudFolder ?? null
  return {
    folder,
    folders: folderList(cfg),
    myFolder: folder ? await writableSub(folder) : null,
    ...extra
  }
}

export function registerCloudIpc(getWin: GetWin): void {
  ipcMain.handle('cloud:get', () => info())

  ipcMain.handle('cloud:setFolder', async (): Promise<CloudInfo> => {
    const win = getWin()
    if (!win) return info()
    const r = await dialog.showOpenDialog(win, {
      title: 'Cloud-Ordner / Netzlaufwerk hinzufügen',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return info({ error: 'no-folder' })
    // Accept any folder: a mapped network drive is ideal, but a normal/local
    // folder also works. Add it to the list and make it active.
    const cfg = loadConfig()
    const picked = r.filePaths[0]
    const list = folderList(cfg)
    if (!list.includes(picked)) list.push(picked)
    cfg.cloudFolders = list
    cfg.cloudFolder = picked
    saveConfig(cfg)
    return info()
  })

  ipcMain.handle('cloud:switchFolder', async (_e, folder: string): Promise<CloudInfo> => {
    const cfg = loadConfig()
    if (folderList(cfg).includes(folder)) {
      cfg.cloudFolder = folder
      cfg.cloudFolders = folderList(cfg)
      saveConfig(cfg)
    }
    return info()
  })

  ipcMain.handle('cloud:removeFolder', async (_e, folder: string): Promise<CloudInfo> => {
    const cfg = loadConfig()
    const list = folderList(cfg).filter((f) => f !== folder)
    cfg.cloudFolders = list
    if (cfg.cloudFolder === folder) {
      if (list.length) cfg.cloudFolder = list[0]
      else delete cfg.cloudFolder
    }
    saveConfig(cfg)
    return info()
  })

  ipcMain.handle('cloud:clearFolder', () => {
    const cfg = loadConfig()
    delete cfg.cloudFolder
    delete cfg.cloudFolders
    saveConfig(cfg)
  })

  ipcMain.handle('cloud:browse', (_e, rel: string) => {
    const folder = loadConfig().cloudFolder
    return folder ? browse(folder, rel || '') : { rel: '', folders: [], media: [] }
  })

  ipcMain.handle('cloud:recent', () => {
    const folder = loadConfig().cloudFolder
    return folder ? recent(folder) : []
  })

  ipcMain.handle('cloud:flat', (_e, rel: string) => {
    const folder = loadConfig().cloudFolder
    return folder ? flat(folder, rel || '') : []
  })

  ipcMain.handle('cloud:marks', () => {
    const folder = loadConfig().cloudFolder
    return folder ? readMarks(folder) : []
  })

  ipcMain.handle('cloud:mark', (_e, mediaPath: string, note: string) => {
    const folder = loadConfig().cloudFolder
    return folder ? writeMark(folder, mediaPath, note) : false
  })

  ipcMain.handle('cloud:unmark', (_e, mediaPath: string) => {
    const folder = loadConfig().cloudFolder
    return folder ? removeMark(folder, mediaPath) : false
  })

  ipcMain.handle('cloud:setMeta', (_e, mediaPath: string, title: string, tags: string[]) => {
    const folder = loadConfig().cloudFolder
    return folder ? setMeta(folder, mediaPath, { title, tags }) : false
  })
}
