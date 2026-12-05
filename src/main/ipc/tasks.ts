import type { BrowserWindow } from 'electron'
import { handleBound } from './bound'
import { getActiveProfile, getActiveProfileId, getProfileSettings } from '../services/config'
import { admitWriter, cancelTask, currentActionGeneration, runExclusive, subscribeTaskChanges, taskSnapshot, watcherTaskRetryable } from '../services/profileSession'
import { startWatcher, stopWatcher } from '../services/watcher'
import { retryTransferVerification } from '../services/transferDispatch'
import { clearWatcherHistory } from '../services/profileSession'

let unsubscribe: (() => void) | undefined
export function registerTasksIpc(getWin: () => BrowserWindow | null): void {
  handleBound('tasks:snapshot', (_e, offset?: number, limit?: number) => taskSnapshot(getActiveProfileId(), offset, limit))
  handleBound('tasks:cancel', (_e, id: string) => typeof id === 'string' && cancelTask(getActiveProfileId(), id))
  handleBound('tasks:clearWatcherHistory', () => clearWatcherHistory(getActiveProfileId()))
  handleBound('tasks:retryTransfer', (_e,id:string)=>typeof id === 'string' ? retryTransferVerification(getActiveProfileId(),id) : false)
  handleBound('tasks:retryWatcher', (_e, id: string) => {
    const profile = getActiveProfile(), context = admitWriter(profile.id)
    if (typeof id !== 'string' || !context || profile.archiveMode || !watcherTaskRetryable(profile.id, id)) return false
    return runExclusive(async () => {
      if (!context.isValid() || !watcherTaskRetryable(profile.id, id)) return false
      await stopWatcher()
      if (!context.isValid()) return false
      const win = getWin()
      if (!win || win.isDestroyed()) return false
      startWatcher(getProfileSettings(profile.id).folders, win, profile.id, { archiveMode: profile.archiveMode })
      return true
    })
  })
  unsubscribe?.()
  unsubscribe = subscribeTaskChanges(change => {
    const win = getWin()
    if (win && !win.isDestroyed()) win.webContents.send('tasks:changed', { ...change,
      context: { __profile: getActiveProfileId(), __generation: currentActionGeneration() } })
  })
}
