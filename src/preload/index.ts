import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppConfig,
  ProfileContext,
  ProfileActionApi,
  GlattApi,
  LibraryFilter,
  MediaCounts,
  MediaItem,
  ScannedItem
} from '../shared/types'

// A bound API closes over an immutable action token. It never reacquires the
// global profile after a timer, OS dialog or promise continuation.
let profileContext: ProfileContext | null = null
let view = 0
const capture = (): ProfileContext | null => profileContext && Object.freeze({ ...profileContext, __view: view })
const isCurrent = (ctx: ProfileContext | null | undefined): boolean => !!ctx && !!profileContext &&
  ctx.__profile === profileContext.__profile && ctx.__generation === profileContext.__generation &&
  (ctx.__view === undefined || ctx.__view === view)

function createApi(bound?: ProfileContext | null): GlattApi {
  async function invokeBound(channel: string, ...args: unknown[]): Promise<any> {
    const token = bound === undefined ? capture() : bound
    if (!isCurrent(token)) throw new Error('Profilkontext fehlt oder ist abgelaufen.')
    return ipcRenderer.invoke(channel, ...args, token)
  }
  return {
  session: {
    setProfile: (id, context) => {
      const next = id && context?.__profile === id && Number.isSafeInteger(context.__generation) ? context : null
      if (!next || next.__profile !== profileContext?.__profile || next.__generation !== profileContext?.__generation) view++
      profileContext = next && Object.freeze({ __profile: next.__profile, __generation: next.__generation })
    },
    current: () => profileContext?.__profile ?? null,
    capture,
    isCurrent,
    bind: (context = capture()): ProfileActionApi => {
      const token = context && Object.freeze({ ...context, __view: context.__view ?? view })
      const api = createApi(token)
      return { context: token, isCurrent: () => isCurrent(token), library: api.library, content: api.content,
        categories: api.categories, fileops: api.fileops, mediaOps: api.mediaOps, thumb: api.thumb, dialog: api.dialog, tasks: api.tasks }
    }
  },
  tasks: {
    snapshot: (offset, limit) => invokeBound('tasks:snapshot', offset, limit),
    cancel: id => invokeBound('tasks:cancel', id),
    retryWatcher: id => invokeBound('tasks:retryWatcher', id),
    clearWatcherHistory: () => invokeBound('tasks:clearWatcherHistory'),
    retryTransfer: id => invokeBound('tasks:retryTransfer', id),
    onChanged: cb => {
      const token = bound === undefined ? capture() : bound
      const listener = (_e: Electron.IpcRendererEvent, change: import('../shared/tasks').TaskChange & { context?: ProfileContext }): void => {
        if (isCurrent(token) && isCurrent(change.context) && Number.isSafeInteger(change.sequence) && typeof change.sessionId === 'string') cb({ sessionId: change.sessionId, sequence: change.sequence })
      }
      ipcRenderer.on('tasks:changed', listener)
      return () => ipcRenderer.removeListener('tasks:changed', listener)
    }
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close')
  },
  library: {
    volumes: () => invokeBound('library:volumes'),
    playbackView: (filter, anchorId) => invokeBound('library:playbackView', filter, anchorId),
    view: filter => invokeBound('library:view', filter),
    cancelView: () => invokeBound('library:cancelView'),
    list: (filter: LibraryFilter) => ipcRenderer.invoke('library:list', filter),
    counts: () => ipcRenderer.invoke('library:counts') as Promise<MediaCounts>,
    get: (id: string) => ipcRenderer.invoke('library:get', id) as Promise<MediaItem | null>,
    count: (filter: LibraryFilter) => ipcRenderer.invoke('library:count', filter) as Promise<number>,
    categories: () => ipcRenderer.invoke('library:categories') as Promise<string[]>,
    tags: () => ipcRenderer.invoke('library:tags') as Promise<string[]>,
    setFolderOrder: (folders: string[]) =>
      invokeBound('library:setFolderOrder', folders) as Promise<void>,
    getFolders: () => ipcRenderer.invoke('library:getFolders') as Promise<string[]>,
    randomId: (filter: LibraryFilter, excludeIds: string[]) =>
      ipcRenderer.invoke('library:randomId', filter, excludeIds) as Promise<string | null>,
    categoryTiles: () =>
      ipcRenderer.invoke('library:categoryTiles') as Promise<import('../shared/types').CategoryTile[]>,
    categorySources: (category: string) =>
      ipcRenderer.invoke('library:categorySources', category) as Promise<
        import('../shared/types').CategorySource[]
      >,
    directoryRoots: () => invokeBound('library:directoryRoots'),
    directoryChildren: (root, directory) => invokeBound('library:directoryChildren', root, directory),
    indexedDirectories: () => invokeBound('library:indexedDirectories'),
    roots: () => ipcRenderer.invoke('library:roots') as Promise<import('../shared/types').RootInfo[]>,
    subfolders: (root: string) =>
      ipcRenderer.invoke('library:subfolders', root) as Promise<
        import('../shared/types').SubfolderInfo[]
      >,
    renameCategory: (root: string, oldName: string, newName: string) =>
      invokeBound('library:renameCategory', root, oldName, newName) as Promise<void>,
    renameCategoryGlobal: (oldName: string, newName: string) =>
      invokeBound('library:renameCategoryGlobal', oldName, newName) as Promise<void>,
    setHidden: (root: string, category: string, hidden: boolean) =>
      invokeBound('library:setHidden', root, category, hidden) as Promise<void>,
    removeSubfolder: (root: string, category: string) =>
      invokeBound('library:removeSubfolder', root, category) as Promise<
        import('../shared/types').MediaCounts
      >,
    hiddenList: () =>
      ipcRenderer.invoke('library:hiddenList') as Promise<import('../shared/types').HiddenFolder[]>,
    addFolders: () => invokeBound('library:addFolders') as Promise<MediaCounts>,
    addFiles: () => invokeBound('library:addFiles') as Promise<MediaCounts>,
    importPaths: (paths: string[]) =>
      invokeBound('library:importPaths', paths) as Promise<MediaCounts>,
    removeFolder: (folder: string) =>
      invokeBound('library:removeFolder', folder) as Promise<MediaCounts>,
    rescanAll: (fullSync?: boolean) =>
      invokeBound('library:rescanAll', fullSync) as Promise<
        import('../shared/types').RescanResult
      >,
    dedupe: () => invokeBound('library:dedupe') as Promise<{ removed: number }>,
    setCategory: (id: string, category: string) =>
      invokeBound('library:setCategory', id, category),
    setLiked: (id: string, liked: boolean) => invokeBound('library:setLiked', id, liked),
    remove: (id: string) => invokeBound('library:remove', id),
    hideMedia: (id: string) => invokeBound('library:hideMedia', id),
    showMedia: (path: string) => invokeBound('library:showMedia', path),
    hiddenMediaList: () =>
      ipcRenderer.invoke('library:hiddenMediaList') as Promise<{ path: string; title: string }[]>
  },
  content: {
    setTags: (id, tags) => invokeBound('media:setTags', id, tags),
    update: (id, edit) => invokeBound('media:update', id, edit),
    setMpegType: (id, type) => invokeBound('media:setMpegType', id, type),
    ensureDuration: (id, path) => invokeBound('media:ensureDuration', id, path),
    recordHistory: (mediaId) => invokeBound('history:record', mediaId),
    history: () => ipcRenderer.invoke('history:list'),
    clearHistory: () => invokeBound('history:clear'),
    playlists: () => ipcRenderer.invoke('playlist:list'),
    createPlaylist: (name) => invokeBound('playlist:create', name),
    renamePlaylist: (id, name) => invokeBound('playlist:rename', id, name),
    deletePlaylist: (id) => invokeBound('playlist:delete', id),
    addToPlaylist: (playlistId, mediaId) =>
      invokeBound('playlist:addItem', playlistId, mediaId),
    removeFromPlaylist: (playlistId, mediaId) =>
      invokeBound('playlist:removeItem', playlistId, mediaId),
    playlistView: (playlistId, filter) => invokeBound('playlist:view', playlistId, filter),
    playlistItems: (playlistId) => ipcRenderer.invoke('playlist:items', playlistId),
    exportPlaylist: (playlistId, destDir, mode) =>
      invokeBound('playlist:export', playlistId, destDir, mode),
    onExportProgress: (cb) => {
      ipcRenderer.removeAllListeners('playlist:exportProgress')
      ipcRenderer.on('playlist:exportProgress', (_e, p) => cb(p))
    }
  },
  categories: {
    rename: (from: string, to: string) => invokeBound('categories:rename', from, to),
    merge: (sources: string[], target: string) =>
      invokeBound('categories:merge', sources, target),
    hide: (name: string) => invokeBound('categories:hide', name),
    show: (name: string) => invokeBound('categories:show', name),
    dissolve: (name: string) => invokeBound('categories:dissolve', name),
    pin: (name: string) => invokeBound('categories:pin', name),
    unpin: (name: string) => invokeBound('categories:unpin', name)
  },
  profiles: {
    context: () => ipcRenderer.invoke('profiles:context'),
    list: () => ipcRenderer.invoke('profiles:list') as Promise<import('../shared/types').ProfileMeta[]>,
    active: () => ipcRenderer.invoke('profiles:active') as Promise<string>,
    create: (name: string, opts?: { color?: string; icon?: string; archiveMode?: boolean }) =>
      ipcRenderer.invoke('profiles:create', name, opts) as Promise<
        import('../shared/types').ProfileMeta
      >,
    rename: (id: string, name: string) => ipcRenderer.invoke('profiles:rename', id, name) as Promise<void>,
    setAppearance: (id: string, opts: { color?: string; icon?: string }) =>
      ipcRenderer.invoke('profiles:setAppearance', id, opts) as Promise<void>,
    setArchiveMode: (id: string, archiveMode: boolean) =>
      ipcRenderer.invoke('profiles:setArchiveMode', id, archiveMode) as Promise<void>,
    remove: (id: string) =>
      ipcRenderer.invoke('profiles:remove', id) as Promise<
        import('../shared/types').ProfileSwitchResult & { switched: boolean }
      >,
    switch: (id: string) =>
      ipcRenderer.invoke('profiles:switch', id) as Promise<import('../shared/types').ProfileSwitchResult>
  },
  cloud: {
    get: () => ipcRenderer.invoke('cloud:get'),
    setFolder: () => ipcRenderer.invoke('cloud:setFolder'),
    switchFolder: (folder: string) => ipcRenderer.invoke('cloud:switchFolder', folder),
    removeFolder: (folder: string) => ipcRenderer.invoke('cloud:removeFolder', folder),
    clearFolder: () => ipcRenderer.invoke('cloud:clearFolder'),
    browse: (rel: string) => ipcRenderer.invoke('cloud:browse', rel),
    recent: () => ipcRenderer.invoke('cloud:recent'),
    flat: (rel: string) => ipcRenderer.invoke('cloud:flat', rel),
    marks: () => ipcRenderer.invoke('cloud:marks'),
    mark: (mediaPath: string, note: string) => ipcRenderer.invoke('cloud:mark', mediaPath, note),
    unmark: (mediaPath: string) => ipcRenderer.invoke('cloud:unmark', mediaPath),
    setMeta: (mediaPath: string, title: string, tags: string[]) =>
      ipcRenderer.invoke('cloud:setMeta', mediaPath, title, tags)
  },
  fileops: {
    destFolders: () =>
      ipcRenderer.invoke('fileops:destFolders') as Promise<
        import('../shared/types').DestFolder[]
      >,
    move: (id: string, destDir: string) =>
      invokeBound('fileops:move', id, destDir) as Promise<
        import('../shared/types').FileOpResult
      >,
    copy: (id: string, destDir: string) =>
      invokeBound('fileops:copy', id, destDir) as Promise<
        import('../shared/types').FileOpResult
      >,
    rename: (id: string, newBaseName: string) =>
      invokeBound('fileops:rename', id, newBaseName) as Promise<
        import('../shared/types').FileOpResult
      >,
    trash: (id: string) =>
      invokeBound('fileops:trash', id) as Promise<import('../shared/types').FileOpResult>
  },
  shell: {
    showInFolder: (p: string) => ipcRenderer.invoke('shell:showInFolder', p),
    openFile: (p: string) => ipcRenderer.invoke('shell:openFile', p),
    openWithNative: (p: string) => ipcRenderer.invoke('shell:openWithNative', p)
  },
  dialog: {
    saveFile: (opts) => invokeBound('dialog:saveFile', opts),
    pickFolder: () => invokeBound('dialog:pickFolder')
  },
  mediaOps: {
    trim: (opts) => invokeBound('media:trim', opts),
    trimOverwrite: (opts) => invokeBound('media:trimOverwrite', opts),
    compress: (opts) => invokeBound('media:compress', opts),
    cancel: () => invokeBound('media:cancel'),
    onProgress: (cb) => {
      ipcRenderer.removeAllListeners('media:progress')
      ipcRenderer.on('media:progress', (_e, pct: number) => cb(pct))
    },
    audioTracks: (path) => invokeBound('media:audioTracks', path),
    audioSwap: (path, ordinal) => invokeBound('media:audioSwap', path, ordinal),
    remux: (path) => invokeBound('media:remux', path) as Promise<string | null>,
    remuxTranscode: (path) => invokeBound('media:remuxTranscode', path) as Promise<string | null>,
    prepareMpegAudio: path => invokeBound('media:mpegAudio', path)
  },
  config: {
    load: () => ipcRenderer.invoke('config:load') as Promise<AppConfig>,
    save: (c: AppConfig) => ipcRenderer.invoke('config:save', c) as Promise<void>
  },
  app: {
    version: () => ipcRenderer.invoke('app:version') as Promise<string>,
    factoryReset: () => ipcRenderer.invoke('app:factoryReset') as Promise<void>,
    checkUpdates: () => ipcRenderer.invoke('updates:check') as Promise<import('../shared/types').UpdateInfo>,
    updateState: () => ipcRenderer.invoke('updates:state'),
    setAutomaticUpdates: enabled => ipcRenderer.invoke('updates:automatic', enabled),
    downloadUpdate: () => ipcRenderer.invoke('updates:download'),
    cancelUpdateDownload: () => ipcRenderer.invoke('updates:cancel'),
    installUpdate: () => ipcRenderer.invoke('updates:install') as Promise<void>,
    onUpdateState: cb => {
      const listener = (_e: Electron.IpcRendererEvent, state: import('../shared/types').UpdateInfo): void => cb(state)
      ipcRenderer.on('updates:stateChanged', listener)
      return () => ipcRenderer.removeListener('updates:stateChanged', listener)
    }
  },
  path: {
    toFileUrl: (p: string) => ipcRenderer.invoke('path:toFileUrl', p) as Promise<string>
  },
  thumb: {
    previewDiagnostics: () => invokeBound('thumb:previewDiagnostics'),
    demand: (id, priority) => invokeBound('thumb:demand', id, priority),
    ensure: (id, srcPath, force, demand) =>
      invokeBound('thumb:ensure', id, srcPath, force, demand) as Promise<
        import('../shared/types').ThumbResult
      >
  },
  onFilesNew: (cb: (item: ScannedItem) => void) => {
    ipcRenderer.removeAllListeners('files:new')
    const listener = (_e: Electron.IpcRendererEvent, item: ScannedItem): void => cb(item)
    ipcRenderer.on('files:new', listener)
    return () => { ipcRenderer.removeListener('files:new', listener) }
  },
  onFilesRemoved: (cb: (paths: string[]) => void) => {
    ipcRenderer.removeAllListeners('files:removed')
    const listener = (_e: Electron.IpcRendererEvent, paths: string[]): void => cb(paths)
    ipcRenderer.on('files:removed', listener)
    return () => { ipcRenderer.removeListener('files:removed', listener) }
  },
  onFolderNew: (cb) => {
    ipcRenderer.removeAllListeners('folder:new')
    ipcRenderer.on('folder:new', (_e, ev) => { if (isCurrent(ev.context)) cb(ev) })
  },
  onImportProgress: (cb) => {
    ipcRenderer.removeAllListeners('import:progress')
    const listener = (_e: Electron.IpcRendererEvent, p: import('../shared/types').ImportProgress): void => {
      if (isCurrent(p.context)) cb(p)
    }
    ipcRenderer.on('import:progress', listener)
    return () => { ipcRenderer.removeListener('import:progress', listener) }
  }
}

}

contextBridge.exposeInMainWorld('api', createApi())
