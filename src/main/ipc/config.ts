import { ipcMain } from 'electron'
import { loadConfig, mergeRendererConfig, saveConfig } from '../services/config'
import type { AppConfig } from '../../shared/types'

export function registerConfigIpc(): void {
  ipcMain.handle('config:load', () => loadConfig())
  // Only app-global fields are taken from the renderer's (possibly stale)
  // snapshot — profile registry/active profile are owned by ipc/profiles.ts.
  ipcMain.handle('config:save', (_e, c: AppConfig) => saveConfig(mergeRendererConfig(loadConfig(), c)))
}
