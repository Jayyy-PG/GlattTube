import { BrowserWindow, dialog, ipcMain } from 'electron'
import { basename } from 'path'
import type { LibraryFilter, MediaCounts, RescanResult, RootInfo, SubfolderInfo } from '../../shared/types'
import {
  getAllTags,
  getCategoryTiles,
  getCounts,
  getMedia,
  getMediaByPaths,
  categorySourceCounts,
  countEffectiveMedia,
  listEffectiveMedia,
  randomEffectiveMediaId,
  getRoots,
  getSubfolders,
  removeMediaByPath,
  retireMediaByPath,
  renameCategory,
  renameCategoryGlobal,
  setCategory,
  setLiked,
  type HiddenRootCategory
} from '../db/queries'
import { getDb } from '../db/connection'
import { trackedImportFolders, trackedImportPaths } from '../services/import'
import { dedupeLibrary } from '../services/dedupe'
import { rescanProfile } from '../services/maintenance'
import {
  hiddenKey,
  parseHiddenKey,
  getActiveProfileId,
  getActiveProfile,
  getProfileSettings,
  updateActiveProfileSettings,
  updateProfileSettings,
  addIgnored,
  unignore
} from '../services/config'
import { startWatcher } from '../services/watcher'
import { admitWriter, isSwitching, OperationRejectedError, runProfileOperation } from '../services/profileSession'
import { handleBound, throwRefused } from './bound'
import { readDirectoryChildren } from '../services/directoryTree'
import { findRoot } from '../services/categorize'
import { searchList, searchCount, searchView, searchPlaybackView, cancelSearchView, readIndexedDirectories } from '../services/searchRead'

type GetWin = () => BrowserWindow | null

/** Restart the watcher for `profileId` — only if it is still the active profile and no switch is running. */
function rewatch(getWin: GetWin, profileId: string): void {
  const win = getWin()
  if (!win || isSwitching()) return
  const profile = getActiveProfile()
  if (profile.id !== profileId) return // a switch already installed the right watcher
  const settings = getProfileSettings(profile.id)
  startWatcher(settings.folders, win, profile.id, { archiveMode: profile.archiveMode })
}

/** A refused operation (switch in progress / profile no longer active) is a no-op, not an error. */
function ignoreRejected(e: unknown): void {
  if (e instanceof OperationRejectedError) {
    console.warn('[GlattTube]', e.message)
    return
  }
  throw e
}

/** Structured hidden-folder exclusions for the ACTIVE profile, ready for the query layer. */
function activeHidden(): HiddenRootCategory[] {
  const keys = getProfileSettings(getActiveProfileId()).hiddenFolders ?? []
  return keys.map(parseHiddenKey)
}

function pickFolders(getWin: GetWin): Promise<string[]> {
  const win = getWin()
  if (!win) return Promise.resolve([])
  return dialog
    .showOpenDialog(win, {
      title: 'Ordner auswählen',
      properties: ['openDirectory', 'multiSelections']
    })
    .then((r) => (r.canceled ? [] : r.filePaths))
}

function pickFiles(getWin: GetWin): Promise<string[]> {
  const win = getWin()
  if (!win) return Promise.resolve([])
  return dialog
    .showOpenDialog(win, {
      title: 'Mediendateien auswählen',
      properties: ['openFile', 'multiSelections']
    })
    .then((r) => (r.canceled ? [] : r.filePaths))
}

export function registerLibraryIpc(getWin: GetWin): void {
  const emitProgress = (p: import('../../shared/types').ImportProgress): void => {
    const win = getWin()
    if (win && !win.isDestroyed()) win.webContents.send('import:progress', p)
  }

  /**
   * Canonical "what the user currently sees" query, shared by list and count so
   * a paginated page and its total always agree (see queries.ts's
   * buildEffectiveListQuery/buildEffectiveCountQuery doc comments).
   */
  const visibilityFor = (filter: LibraryFilter): {
    hidden: HiddenRootCategory[]
    hiddenCategories: string[]
    hiddenPaths: string[]
  } => {
    const settings = getProfileSettings(getActiveProfileId())
    return {
      hidden: activeHidden(),
      hiddenCategories: filter.category ? [] : settings.hiddenCategories ?? [],
      hiddenPaths: settings.hiddenMediaPaths ?? []
    }
  }

  ipcMain.handle('library:list', (_e, filter: LibraryFilter) => {
    if (filter.search?.trim()) return searchList(filter, visibilityFor(filter))
    return listEffectiveMedia(filter, visibilityFor(filter))
  })

  handleBound('library:playbackView', (_e, filter: LibraryFilter, anchorId?: string) => searchPlaybackView(filter, visibilityFor(filter), anchorId))
  handleBound('library:view', (e, filter: LibraryFilter) =>
    searchView(filter, visibilityFor(filter), `view:${e.sender?.id ?? 0}`), () => ({ items: [], totalCount: 0 }))
  handleBound('library:cancelView', e => cancelSearchView(`view:${e.sender?.id ?? 0}`), () => {})

  ipcMain.handle('library:count', (_e, filter: LibraryFilter) => {
    if (filter.search?.trim()) return searchCount(filter, visibilityFor(filter))
    return countEffectiveMedia(filter, visibilityFor(filter))
  })

  // True uniform-random pick over the WHOLE filtered library (not just the
  // rows the renderer happens to have loaded) — used for shuffle over a
  // paginated view, which would otherwise have to download every row just to
  // pick one at random.
  ipcMain.handle('library:randomId', (_e, filter: LibraryFilter, excludeIds: string[]) => {
    return randomEffectiveMediaId(filter, visibilityFor(filter), excludeIds ?? [])
  })

  handleBound('library:hideMedia', (_e, id: string) => {
    const m = getMedia(id)
    if (!m) return
    updateActiveProfileSettings((s) => {
      const set = new Set(s.hiddenMediaPaths ?? [])
      set.add(m.path)
      return { ...s, hiddenMediaPaths: [...set] }
    })
  }, throwRefused)

  handleBound('library:showMedia', (_e, path: string) => {
    updateActiveProfileSettings((s) => ({
      ...s,
      hiddenMediaPaths: (s.hiddenMediaPaths ?? []).filter((p) => p !== path)
    }))
  })

  ipcMain.handle('library:hiddenMediaList', () => {
    // Only list hidden files that still exist in the library, so a file that was
    // later removed doesn't linger here as a ghost entry.
    return getMediaByPaths(getProfileSettings(getActiveProfileId()).hiddenMediaPaths ?? [])
  })
  ipcMain.handle('library:counts', () => getCounts())
  ipcMain.handle('library:get', (_e, id: string) => getMedia(id))

  handleBound('library:directoryRoots', () => {
    const settings = getProfileSettings(getActiveProfileId())
    const roots = [...new Set([...settings.folders, ...getRoots().map(r => r.root)])].filter(root => root.trim())
    const hidden = new Set(settings.hiddenFolders ?? [])
    return roots.map(root => ({ root, path: root, name: basename(root) || root, hidden: hidden.has(hiddenKey(root, '')) }))
  })
  handleBound('library:directoryChildren', (_e, root: string, directory: string) => {
    // Snapshot permitted roots before the first await; never reacquire profile state.
    const roots = [...new Set([...getProfileSettings(getActiveProfileId()).folders, ...getRoots().map(r => r.root)])].filter(root => root.trim())
    return readDirectoryChildren(roots, root, directory)
  })
  handleBound('library:indexedDirectories', () => readIndexedDirectories(getProfileSettings(getActiveProfileId()).folders))

  ipcMain.handle('library:roots', (): RootInfo[] => {
    const settings = getProfileSettings(getActiveProfileId())
    const order = settings.folders
    const hidden = new Set(settings.hiddenFolders ?? [])
    const rank = (root: string): number => {
      const i = order.indexOf(root)
      return i < 0 ? order.length : i
    }
    return getRoots()
      .map((r) => ({
        root: r.root,
        name: basename(r.root) || r.root,
        count: r.count,
        hidden: hidden.has(hiddenKey(r.root, ''))
      }))
      .sort((a, b) => rank(a.root) - rank(b.root))
  })

  ipcMain.handle('library:hiddenList', () => {
    const hidden = getProfileSettings(getActiveProfileId()).hiddenFolders ?? []
    return hidden.map((key) => {
      const { root, category } = parseHiddenKey(key)
      return { root, name: basename(root) || root, category }
    })
  })

  ipcMain.handle('library:subfolders', (_e, root: string): SubfolderInfo[] => {
    const hidden = new Set(getProfileSettings(getActiveProfileId()).hiddenFolders ?? [])
    return getSubfolders(root).map((s) => ({
      category: s.category,
      count: s.count,
      hidden: hidden.has(hiddenKey(root, s.category))
    }))
  })

  handleBound('library:renameCategory', (_e, root: string, oldName: string, newName: string) =>
    renameCategory(root, oldName, newName.trim() || oldName)
  )

  handleBound('library:renameCategoryGlobal', (_e, oldName: string, newName: string) =>
    renameCategoryGlobal(oldName, newName.trim() || oldName)
  )

  handleBound('library:removeSubfolder', (_e, root: string, category: string): MediaCounts => {
    const rows = getDb()
      .prepare('SELECT path FROM media WHERE root = ? AND category = ?')
      .all(root, category) as { path: string }[]
    for (const r of rows) removeMediaByPath(r.path)
    addIgnored(getActiveProfileId(), rows.map((r) => r.path))
    return getCounts()
  })

  handleBound('library:setHidden', (_e, root: string, category: string, hidden: boolean) => {
    updateActiveProfileSettings((s) => {
      const set = new Set(s.hiddenFolders ?? [])
      const key = hiddenKey(root, category)
      if (hidden) set.add(key)
      else set.delete(key)
      return { ...s, hiddenFolders: [...set] }
    })
  })

  handleBound('library:setFolderOrder', (_e, folders: string[]) => {
    updateActiveProfileSettings((s) => ({ ...s, folders }))
  })

  ipcMain.handle('library:getFolders', () => getProfileSettings(getActiveProfileId()).folders)

  ipcMain.handle('library:categories', () => {
    const rows = getDb()
      .prepare('SELECT DISTINCT category FROM media ORDER BY category COLLATE NOCASE')
      .all() as { category: string }[]
    return rows.map((r) => r.category)
  })

  ipcMain.handle('library:categoryTiles', () => {
    const settings = getProfileSettings(getActiveProfileId())
    const hiddenCats = new Set(settings.hiddenCategories ?? [])
    const pinnedCats = new Set(settings.pinnedCategories ?? [])
    return getCategoryTiles().map((t) => ({
      ...t,
      hidden: hiddenCats.has(t.name),
      pinned: pinnedCats.has(t.name)
    }))
  })
  ipcMain.handle('library:categorySources', (_e, category: string) => {
    if (!category) return []
    return categorySourceCounts(category)
  })
  ipcMain.handle('library:tags', () => getAllTags())

  handleBound('library:addFolders', async (): Promise<MediaCounts> => {
    const profileId = getActiveProfileId()
    const context = admitWriter(profileId)
    const folders = await pickFolders(getWin)
    if (isSwitching() || !context?.isValid()) throwRefused('Profilkontext der Ordnerauswahl ist nicht mehr aktiv.')
    if (folders.length) {
      unignore(profileId, folders) // re-adding a folder clears earlier removals under it
      try {
        await trackedImportFolders(folders, profileId, emitProgress)
        updateProfileSettings(profileId, (s) => ({ ...s, folders: [...new Set([...s.folders, ...folders])] }))
        rewatch(getWin, profileId)
      } catch (e) {
        ignoreRejected(e)
      }
    }
    return getCounts()
  })

  handleBound('library:addFiles', async (): Promise<MediaCounts> => {
    const profileId = getActiveProfileId()
    const context = admitWriter(profileId)
    const files = await pickFiles(getWin)
    if (isSwitching() || !context?.isValid()) throwRefused('Profilkontext der Dateiauswahl ist nicht mehr aktiv.')
    if (files.length) {
      unignore(profileId, files)
      await trackedImportPaths(files, profileId, emitProgress, true).catch(ignoreRejected)
    }
    return getCounts()
  })

  handleBound('library:importPaths', async (_e, paths: string[]): Promise<MediaCounts> => {
    if (paths?.length) {
      const profileId = getActiveProfileId()
      unignore(profileId, paths) // explicit drag & drop clears earlier removals
      await trackedImportPaths(paths, profileId, emitProgress).catch(ignoreRejected)
    }
    return getCounts()
  })

  handleBound('library:removeFolder', async (_e, folder: string): Promise<MediaCounts> => {
    const db = getDb()
    const rows = db.prepare('SELECT path FROM media WHERE root = ?').all(folder) as {
      path: string
    }[]
    const profileId = getActiveProfileId()
    const remaining = getProfileSettings(profileId).folders.filter(root => root !== folder)
    db.transaction(() => {
      for (const row of rows) {
        const owner = findRoot(row.path, remaining)
        if (owner) db.prepare('UPDATE media SET root = ? WHERE path = ?').run(owner, row.path)
        else retireMediaByPath(row.path, 'removed-root')
      }
    })()
    updateProfileSettings(profileId, (s) => ({ ...s, folders: s.folders.filter((f) => f !== folder) }))
    rewatch(getWin, profileId)
    return getCounts()
  })

  handleBound('library:rescanAll', async (_e, fullSync: boolean = true): Promise<RescanResult> => {
    const profile = getActiveProfile()
    const settings = getProfileSettings(profile.id)
    // Archive Mode exists specifically so a huge, mostly-static external drive
    // is NOT continuously processed. The silent startup scan (fullSync=false,
    // triggered unconditionally by TubeView on every app launch) used to walk
    // the ENTIRE archive on every start — for a slow HDD with tens of
    // thousands of files this was the actual cause of the reported startup
    // freeze. An explicit, user-triggered "Neu scannen" (fullSync=true) still
    // scans normally regardless of Archive Mode — only the silent/automatic
    // path is skipped.
    if (!fullSync && profile.archiveMode) {
      return { counts: getCounts(), added: 0, removed: 0, deduped: 0 }
    }
    // Both refresh paths reconcile completed reachable roots conservatively.
    // Offline/partial roots retain history; separate copies are never merged.
    try {
      return await rescanProfile(profile, settings.folders, fullSync, emitProgress)
    } catch (e) {
      ignoreRejected(e)
      return { counts: getCounts(), added: 0, removed: 0, deduped: 0 }
    }
  })

  handleBound('library:dedupe', async (): Promise<{ removed: number }> => {
    try {
      return await runProfileOperation('dedupe', getActiveProfileId(), (op) => dedupeLibrary(op), {
        cancellable: true
      })
    } catch (e) {
      ignoreRejected(e)
      return { removed: 0 }
    }
  })

  handleBound('library:setCategory', (_e, id: string, category: string) => setCategory(id, category), throwRefused)
  handleBound('library:setLiked', (_e, id: string, liked: boolean) => setLiked(id, liked), throwRefused)
  handleBound('library:remove', (_e, id: string) => {
    const m = getMedia(id)
    if (m) {
      removeMediaByPath(m.path)
      // Remember it so a rescan/watcher never re-adds it (until manually re-added).
      addIgnored(getActiveProfileId(), [m.path])
    }
  }, throwRefused)
}
