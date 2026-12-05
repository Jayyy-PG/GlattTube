import { BrowserWindow, ipcMain } from 'electron'
import type { ProfileSwitchResult } from '../../shared/types'
import {
  getProfiles,
  getActiveProfileId,
  getActiveProfile,
  getProfileSettings,
  createProfile,
  renameProfile,
  setProfileAppearance,
  setProfileArchiveMode,
  removeProfile,
  setActiveProfileId,
  canRemoveProfile,
  type ProfileMeta
} from '../services/config'
import { getCounts } from '../db/queries'
import { paths } from '../services/paths'
import { switchProfileDb } from '../db/connection'
import { startWatcher, stopWatcher } from '../services/watcher'
import { currentActionGeneration, performSwitch, runExclusive, type SwitchSteps } from '../services/profileSession'

type GetWin = () => BrowserWindow | null

function watchProfile(profile: ProfileMeta, getWin: GetWin): void {
  const win = getWin()
  if (!win) return
  const settings = getProfileSettings(profile.id)
  startWatcher(settings.folders, win, profile.id, { archiveMode: profile.archiveMode })
}

function profileById(id: string): ProfileMeta {
  const profile = getProfiles().find((p) => p.id === id)
  if (!profile) throw new Error(`Profil ${id} existiert nicht`)
  return profile
}

/**
 * The concrete side effects of a switch. The ORDER and the waiting/rollback
 * logic live in services/profileSession.ts#performSwitch (see
 * docs/profiles-design.md): block new operations → wait for writers → cancel
 * scans and wait for them → stop watcher → open the new DB (atomic, the old
 * connection survives a failed open) → persist config → start new watcher.
 */
function switchSteps(getWin: GetWin): SwitchSteps {
  return {
    stopWatcher,
    openDb: (id) => switchProfileDb(paths.dbFileForProfile(profileById(id).dbFile)),
    persistActive: setActiveProfileId,
    startWatcher: (id) => watchProfile(profileById(id), getWin)
  }
}

async function switchTo(id: string, getWin: GetWin): Promise<ProfileSwitchResult> {
  if (!getProfiles().some((p) => p.id === id)) {
    return { ok: false, activeId: getActiveProfileId(), error: 'Profil existiert nicht.' }
  }
  const r = await performSwitch(id, switchSteps(getWin))
  if (!r.ok) return { ok: false, activeId: getActiveProfileId(), error: r.error }
  return { ok: true, activeId: getActiveProfileId(), counts: getCounts() }
}

/**
 * Removing the ACTIVE profile goes through exactly the same switch lifecycle
 * as a normal change (to another remaining profile) and only removes the
 * profile from the registry once that switch fully succeeded — DB, config,
 * watcher and (via `switched`) the renderer then all agree on the new
 * profile. A failed/refused switch removes nothing. Never deletes a DB file
 * or any media.
 */
async function removeSafely(id: string, getWin: GetWin): Promise<ProfileSwitchResult & { switched: boolean }> {
  const profiles = getProfiles()
  if (!canRemoveProfile(profiles, id)) {
    return {
      ok: false,
      switched: false,
      activeId: getActiveProfileId(),
      error: 'Das letzte verbleibende Profil kann nicht entfernt werden.'
    }
  }
  let switched = false
  if (getActiveProfileId() === id) {
    const fallback = profiles.find((p) => p.id !== id)!
    const r = await switchTo(fallback.id, getWin)
    if (!r.ok) return { ...r, switched: false }
    switched = true
  }
  const res = removeProfile(id)
  return {
    ok: res.ok,
    switched,
    activeId: getActiveProfileId(),
    error: res.error,
    counts: switched ? getCounts() : undefined
  }
}

export function registerProfilesIpc(getWin: GetWin): void {
  ipcMain.handle('profiles:list', () => getProfiles())
  ipcMain.handle('profiles:context', () => ({ __profile: getActiveProfileId(), __generation: currentActionGeneration() }))
  ipcMain.handle('profiles:active', () => getActiveProfileId())

  ipcMain.handle(
    'profiles:create',
    (_e, name: string, opts?: { color?: string; icon?: string; archiveMode?: boolean }) =>
      createProfile(name, opts)
  )
  ipcMain.handle('profiles:rename', (_e, id: string, name: string) => renameProfile(id, name))
  ipcMain.handle('profiles:setAppearance', (_e, id: string, opts: { color?: string; icon?: string }) =>
    setProfileAppearance(id, opts)
  )
  // Serialized with switches so it can never restart a watcher mid-switch.
  ipcMain.handle('profiles:setArchiveMode', (_e, id: string, archiveMode: boolean) =>
    runExclusive(() => {
      setProfileArchiveMode(id, archiveMode)
      // If this is the active profile, apply the new watching strategy immediately.
      if (id === getActiveProfileId()) {
        stopWatcher()
        watchProfile(getActiveProfile(), getWin)
      }
    })
  )
  ipcMain.handle('profiles:remove', (_e, id: string) => removeProfileSafely(id, getWin))
  ipcMain.handle('profiles:switch', (_e, id: string) => switchToProfile(id, getWin))
}

/** Serialized profile switch (the profiles:switch handler). */
export function switchToProfile(id: string, getWin: GetWin): Promise<ProfileSwitchResult> {
  return runExclusive(() => switchTo(id, getWin))
}

/** Serialized profile removal (the profiles:remove handler). */
export function removeProfileSafely(
  id: string,
  getWin: GetWin
): Promise<ProfileSwitchResult & { switched: boolean }> {
  return runExclusive(() => removeSafely(id, getWin))
}
