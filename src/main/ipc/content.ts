import { BrowserWindow, ipcMain } from 'electron'
import type { ExportMode, MediaEdit, PlaylistExportResult, PlaylistViewFilter } from '../../shared/types'
import { getDuration, setDuration, updateMedia,getMedia } from '../db/queries'
import { probeDuration } from '../services/ffmpeg'
import { admitWriter, runProfileOperation } from '../services/profileSession'
import { handleBound, throwRefused } from './bound'
import { getActiveProfileId, getProfileSettings } from '../services/config'
import { clearHistory, listHistory, recordHistory } from '../db/history'
import {
  addToPlaylist,
  createPlaylist,
  deletePlaylist,
  getPlaylistItems,
  getPlaylistView,
  listPlaylists,
  removeFromPlaylist,
  renamePlaylist
} from '../db/playlists'
import { exportPlaylist } from '../services/exportPlaylist'
import { assertTransferAdmission } from '../services/transferDispatch'
import { authorizeMediaInput } from '../services/mediaPermissions'
import { setMediaTags } from '../db/mediaTags'
import { setMpegType } from '../services/mpegMetadata'
import { recheckIndexedMpeg } from '../services/import'

export function registerContentIpc(): void {
  handleBound('media:setMpegType', (_e, id: string, type: 'sound' | 'video' | null) => {
    const profile = getActiveProfileId()
    setMpegType(id, type)
    if (type === null) return recheckIndexedMpeg(id, profile)
  })
  handleBound('media:setTags', (_e, id: string, tags: string[]) => setMediaTags(id, tags), throwRefused)
  // Profile-bound calls (handleBound): refused while a switch runs or when the
  // renderer acted in a profile that is no longer the open one.
  handleBound('media:update', (_e, id: string, edit: MediaEdit) => updateMedia(id, edit), throwRefused)

  handleBound(
    'media:ensureDuration',
    async (_e, id: string, path: string) => {
      // Admitted only while no switch runs; the context pins profile + DB +
      // epoch, so a probe finishing after a switch never writes anywhere.
      const ctx = admitWriter()
      if (!ctx) return null
      authorizeMediaInput(path)
      if(getMedia(id)?.path!==path)return null
      const existing = getDuration(id)
      if (existing != null) return existing
      const abort=new AbortController(),timer=setInterval(()=>{if(!ctx.isValid())abort.abort()},50)
      let probed:number|null
      try{probed=await probeDuration(path,abort.signal)}finally{clearInterval(timer)}
      if (probed != null && ctx.isValid()) setDuration(id, probed)
      return probed
    },
    () => null
  )

  handleBound('history:record', (_e, mediaId: string) => recordHistory(mediaId), () => undefined)
  ipcMain.handle('history:list', () => listHistory())
  handleBound('history:clear', () => clearHistory())

  ipcMain.handle('playlist:list', () => listPlaylists())
  handleBound('playlist:create', (_e, name: string) => createPlaylist(name))
  handleBound('playlist:rename', (_e, id: string, name: string) => renamePlaylist(id, name))
  handleBound('playlist:delete', (_e, id: string) => deletePlaylist(id))
  handleBound('playlist:addItem', (_e, playlistId: string, mediaId: string) => addToPlaylist(playlistId, mediaId), throwRefused)
  handleBound(
    'playlist:removeItem',
    (_e, playlistId: string, mediaId: string) => removeFromPlaylist(playlistId, mediaId),
    throwRefused
  )
  handleBound('playlist:view', (_e, playlistId: string, filter?: PlaylistViewFilter) => getPlaylistView(playlistId, filter))
  ipcMain.handle('playlist:items', (_e, playlistId: string) => getPlaylistItems(playlistId))
  const exportRefused = (reason: string): PlaylistExportResult => ({
    total: 0, copied: 0, moved: 0, partial: 0, failed: 0, errors: [reason], destDir: ''
  })
  handleBound('playlist:export', async (e, playlistId: string, destDir: string, mode: ExportMode) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const progress = (done: number, total: number, name: string): void => {
      if (win && !win.isDestroyed()) win.webContents.send('playlist:exportProgress', { done, total, name })
    }
    const profileId = getActiveProfileId()
    try {
      assertTransferAdmission()
      // Copy also owns native helpers and needs a profile-bound recovery task.
      // It finishes before profile release rather than being aborted by switch.
      return await runProfileOperation(
        'export',
        profileId,
        (op) =>
          exportPlaylist(playlistId, destDir, mode, {
            onProgress: progress,
            op,
            roots: getProfileSettings(profileId).folders
          }),
        { cancellable: mode !== 'copy' }
      )
    } catch (err) {
      return { ...exportRefused((err as Error).message), destDir }
    }
  }, exportRefused)
}
