export type MediaType = 'video' | 'image' | 'sound' | 'unknown'

/** A media file found by the folder scanner (not yet persisted). */
export interface ScannedItem {
  path: string
  name: string
  ext: string
  type: MediaType
  category: string
  root: string
  size: number
  mtime: string
  /** OS file identity and change stamp; absent on filesystems without trustworthy IDs. */
  fileIdentity?: string
  fileVersion?: string
  mpegMetadata?: { type: 'sound' | 'video'; duration: number | null }
}

/** A media entry as stored in / read from the library DB. */
export interface MediaItem {
  id: string
  path: string
  type: MediaType
  title: string
  description: string
  category: string
  root: string
  liked: boolean
  added: string
  filedate: string
  size: number
  durationSecs: number | null
  thumbPath: string | null
  tags: string[]
}

export type SortField = 'filedate' | 'added' | 'title' | 'size'
export type SortDir = 'asc' | 'desc'

export interface LibraryFilter {
  type?: MediaType
  /** Optional allowed type set, intersected with type when both are supplied. */
  types?: MediaType[]
  category?: string
  /** Within a category: restrict to files whose original source folder matches. */
  srcCategory?: string
  /** Watched root folder path to restrict to. */
  folder?: string
  /** Registered roots selected as a volume group; no whole-drive import. */
  folders?: string[]
  /** Full physical directory path; includes descendants, independent of category. */
  directory?: string
  search?: string
  likedOnly?: boolean
  sort?: SortField
  dir?: SortDir
  limit?: number
  offset?: number
}

export interface MediaCounts {
  video: number
  image: number
  sound: number
}

export interface RescanResult {
  counts: MediaCounts
  added: number
  removed: number
  deduped: number
  /** Watched folders that were offline/partly unreadable — nothing was removed from those parts. */
  incompleteRoots?: number
}

export interface CategoryTile {
  name: string
  count: number
  /** Path to a representative thumbnail, or null. */
  cover: string | null
  /** Whether this category is globally hidden. */
  hidden?: boolean
  /** Whether this category is pinned (shown first, highlighted). */
  pinned?: boolean
}

/** An original source folder within a (possibly merged) category. */
export interface CategorySource {
  name: string
  count: number
}

export interface CategoriesApi {
  /** Rename (or merge into an existing name) a category — persistent. */
  rename: (from: string, to: string) => Promise<void>
  /** Merge several categories into a target (existing name or new). */
  merge: (sources: string[], target: string) => Promise<void>
  hide: (name: string) => Promise<void>
  show: (name: string) => Promise<void>
  /** Dissolve ("delete"): move the category's clips to "Allgemein". */
  dissolve: (name: string) => Promise<void>
  pin: (name: string) => Promise<void>
  unpin: (name: string) => Promise<void>
}

export interface MediaEdit {
  title: string
  /** Omit to leave the stored description untouched (the editor has no field for it). */
  description?: string
  category: string
  tags: string[]
}

export interface PlaylistSummary {
  id: string
  name: string
  created: string
  count: number
  cover: string | null
  /** Total duration (secs) of items that have a known duration. */
  duration: number
  /** Which media types this playlist contains. */
  types: MediaType[]
}

export type ExportMode = 'copy' | 'move'

export interface PlaylistExportResult {
  total: number
  /** copy mode: files copied. */
  copied: number
  /** move mode: files that now exist ONLY at the destination. */
  moved: number
  /** move mode: copied + library updated, but the original could not be deleted (file is in both places). */
  partial: number
  failed: number
  errors: string[]
  destDir: string
}

export interface ExportProgress {
  done: number
  total: number
  name: string
}

export interface AppConfig {
  folders: string[]
  /** Hidden subfolders as `${root} ${category}` keys. */
  hiddenFolders?: string[]
  /** Shared NAS folder for the Glatt Cloud area. */
  cloudFolder?: string
  /** Personal (local) pinned cloud top-level folders (rel paths). */
  cloudPins?: string[]
  /** Personal (local) hidden cloud top-level folders (rel paths). */
  cloudHidden?: string[]
}

export interface ProfileMeta {
  id: string
  name: string
  /** Optional accent color override (hex), shown in the switcher. */
  color?: string
  /** Optional short icon/emoji key. */
  icon?: string
  /** SQLite filename under userData() — always app-generated, never user input. */
  dbFile: string
  createdAt: string
  /** Recommended for large/static external drives — disables live watching. */
  archiveMode: boolean
}

export interface ProfilesApi {
  context: () => Promise<ProfileContext>
  list: () => Promise<ProfileMeta[]>
  active: () => Promise<string>
  create: (
    name: string,
    opts?: { color?: string; icon?: string; archiveMode?: boolean }
  ) => Promise<ProfileMeta>
  rename: (id: string, name: string) => Promise<void>
  setAppearance: (id: string, opts: { color?: string; icon?: string }) => Promise<void>
  setArchiveMode: (id: string, archiveMode: boolean) => Promise<void>
  /**
   * Never deletes the profile's database file or any media — see docs/profiles-design.md.
   * Removing the ACTIVE profile first switches (safely) to another one; `switched` says so.
   */
  remove: (id: string) => Promise<ProfileSwitchResult & { switched: boolean }>
  /**
   * Switches the active DB connection + watcher. Refused (ok: false, nothing
   * changed) while file operations/scans can't be stopped in time, or if the
   * target profile's database can't be opened.
   */
  switch: (id: string) => Promise<ProfileSwitchResult>
}

export interface ProfileSwitchResult {
  ok: boolean
  /** The profile that is active AFTER the call (unchanged on failure). */
  activeId: string
  /** Fresh counts for the newly active profile, when it changed. */
  counts?: MediaCounts
  error?: string
}

export interface DirectoryNode { root: string; path: string; name: string }
export interface DirectoryRoot extends DirectoryNode { hidden: boolean }
export interface DirectoryChildren { available: boolean; children: DirectoryNode[]; error?: string }

export interface RootInfo {
  root: string
  name: string
  count: number
  /** Whole root hidden from the library (re-showable via right-click). */
  hidden: boolean
}

export interface SubfolderInfo {
  category: string
  count: number
  hidden: boolean
}

export interface CloudInfo {
  /** The currently active cloud folder/drive. */
  folder: string | null
  /** All added cloud folders/drives (switchable). */
  folders: string[]
  /** The current user's own writable subfolder (their identity), or null. */
  myFolder: string | null
  /** Set when the last setFolder pick was rejected (e.g. not a network drive). */
  error?: 'not-network' | 'no-folder'
}

export interface CloudFolderEntry {
  name: string
  rel: string
}

export interface CloudBrowse {
  rel: string
  folders: CloudFolderEntry[]
  media: MediaItem[]
}

export interface MarkedItem {
  media: MediaItem
  markedBy: string
  note: string
  at: string
}

export interface FolderNewEvent {
  context: ProfileContext
  root: string
  category: string
}

export interface ImportCounts {
  updated?: number
  alreadyPresent?: number
  directories?: number
  files?: number
  roots?: number
  rootsCompleted?: number
  rootsIncomplete?: number
  /** Recognized supported candidates, including listed files whose stat failed. */
  discovered: number
  /** Candidates admitted to file/batch processing, including failed attempts. */
  attempted: number
  /** Successfully committed new or restored active rows. */
  imported: number
  /** Successfully committed refreshes of already active rows. */
  indexed: number
  ignored: number
  duplicates: number
  skipped: number
  filesystemErrors: number
  /** Eligible media affected by a failed/rolled-back transaction, not exception count. */
  databaseErrors: number
}

export interface ImportProgress {
  issues?: import('./tasks').TaskIssue[]
  phase: 'scan' | 'import' | 'reconcile'
  /** Supported media observed with stat metadata; never an import-success count. */
  done: number
  /** null while recursive discovery has no known total. */
  total: number | null
  /** Begun processing attempts (counts.attempted), including processing failures. */
  processed?: number
  status?: 'running' | 'completed' | 'cancelled' | 'failed' | 'partial'
  operationId?: number
  context?: ProfileContext
  /** Discovery is not successful persistence; these cumulative outcomes are separate. */
  counts?: ImportCounts
  error?: { stage: 'filesystem' | 'database'; code: string; message: string; path?: string }
}

export interface HiddenFolder {
  root: string
  name: string
  category: string
}

export interface WinApi {
  minimize: () => void
  maximize: () => void
  close: () => void
}

export interface LibraryView { items: MediaItem[]; totalCount: number }
export interface LibraryVolume {
  id: string
  label: string
  kind: 'drive' | 'network' | 'folder'
  roots: string[]
  /** null: status unavailable, especially for UNC without network probing. */
  available: boolean | null
}
export interface LibraryApi {
  volumes: () => Promise<LibraryVolume[]>
  playbackView: (filter: LibraryFilter, anchorId?: string) => Promise<PlaylistView>
  view: (filter: LibraryFilter) => Promise<LibraryView>
  cancelView: () => Promise<void>
  list: (filter: LibraryFilter) => Promise<MediaItem[]>
  /** Exact visible-row count for the same filter — agrees with list() by construction. */
  count: (filter: LibraryFilter) => Promise<number>
  counts: () => Promise<MediaCounts>
  get: (id: string) => Promise<MediaItem | null>
  categories: () => Promise<string[]>
  tags: () => Promise<string[]>
  /** Persist a new watched-folder order for the active profile. */
  setFolderOrder: (folders: string[]) => Promise<void>
  /** The active profile's configured watched folders, in order. */
  getFolders: () => Promise<string[]>
  /** One uniform-random id matching the filter, excluding ids already picked this round. */
  randomId: (filter: LibraryFilter, excludeIds: string[]) => Promise<string | null>
  categoryTiles: () => Promise<CategoryTile[]>
  /** Original source folders present within a (possibly merged) category. */
  categorySources: (category: string) => Promise<CategorySource[]>
  directoryRoots: () => Promise<DirectoryRoot[]>
  directoryChildren: (root: string, directory: string) => Promise<DirectoryChildren>
  indexedDirectories: () => Promise<Record<string, string[]>>
  roots: () => Promise<RootInfo[]>
  subfolders: (root: string) => Promise<SubfolderInfo[]>
  renameCategory: (root: string, oldName: string, newName: string) => Promise<void>
  renameCategoryGlobal: (oldName: string, newName: string) => Promise<void>
  setHidden: (root: string, category: string, hidden: boolean) => Promise<void>
  removeSubfolder: (root: string, category: string) => Promise<MediaCounts>
  hiddenList: () => Promise<HiddenFolder[]>
  /** Pick folders via dialog, scan + import them, persist + watch. Returns counts. */
  addFolders: () => Promise<MediaCounts>
  /** Pick files via dialog, import them. Returns counts. */
  addFiles: () => Promise<MediaCounts>
  /** Import explicit paths (drag & drop). Returns counts. */
  importPaths: (paths: string[]) => Promise<MediaCounts>
  removeFolder: (folder: string) => Promise<MediaCounts>
  /** Add new files; when fullSync (default), also prune missing + combine duplicates. */
  rescanAll: (fullSync?: boolean) => Promise<RescanResult>
  /** Remove duplicate library entries (identical content); keeps files on disk. */
  dedupe: () => Promise<{ removed: number }>
  setCategory: (id: string, category: string) => Promise<void>
  setLiked: (id: string, liked: boolean) => Promise<void>
  remove: (id: string) => Promise<void>
  /** Hide a single media file from the grid (re-showable in Settings). */
  hideMedia: (id: string) => Promise<void>
  showMedia: (path: string) => Promise<void>
  hiddenMediaList: () => Promise<{ path: string; title: string }[]>
}

export interface PlaylistViewFilter {
  search?: string
  types?: MediaType[]
  sort?: 'order' | 'date' | 'length' | 'name'
  limit?: number
  offset?: number
  /** Locate the page containing a clicked sound after narrowing a mixed playlist to audio. */
  anchorId?: string
}
export interface PlaylistView extends LibraryView { offset: number }

export interface ContentApi {
  /** Change tags only, preserving all other media metadata. */
  setTags: (id: string, tags: string[]) => Promise<void>
  update: (id: string, edit: MediaEdit) => Promise<void>
  setMpegType: (id: string, type: 'sound' | 'video' | null) => Promise<void>
  ensureDuration: (id: string, path: string) => Promise<number | null>
  recordHistory: (mediaId: string) => Promise<void>
  history: () => Promise<MediaItem[]>
  clearHistory: () => Promise<void>
  playlists: () => Promise<PlaylistSummary[]>
  createPlaylist: (name: string) => Promise<PlaylistSummary>
  renamePlaylist: (id: string, name: string) => Promise<void>
  deletePlaylist: (id: string) => Promise<void>
  addToPlaylist: (playlistId: string, mediaId: string) => Promise<void>
  removeFromPlaylist: (playlistId: string, mediaId: string) => Promise<void>
  playlistView: (playlistId: string, filter?: PlaylistViewFilter) => Promise<PlaylistView>
  playlistItems: (playlistId: string) => Promise<MediaItem[]>
  /** Copy or safely move a playlist's files into destDir. Never deletes before a verified copy. */
  exportPlaylist: (
    playlistId: string,
    destDir: string,
    mode: ExportMode
  ) => Promise<PlaylistExportResult>
  /** Fires per file while a playlist export runs. */
  onExportProgress: (cb: (p: ExportProgress) => void) => void
}

export interface CloudApi {
  get: () => Promise<CloudInfo>
  setFolder: () => Promise<CloudInfo>
  /** Switch the active cloud folder to one already added. */
  switchFolder: (folder: string) => Promise<CloudInfo>
  /** Remove a cloud folder from the list (switches active if it was active). */
  removeFolder: (folder: string) => Promise<CloudInfo>
  clearFolder: () => Promise<void>
  browse: (rel: string) => Promise<CloudBrowse>
  recent: () => Promise<MediaItem[]>
  flat: (rel: string) => Promise<MediaItem[]>
  marks: () => Promise<MarkedItem[]>
  mark: (mediaPath: string, note: string) => Promise<boolean>
  unmark: (mediaPath: string) => Promise<boolean>
  setMeta: (mediaPath: string, title: string, tags: string[]) => Promise<boolean>
}

export interface FileOpResult {
  ok: boolean
  code?: string
  error?: string
  newPath?: string
  /** ok, but only half done (e.g. copied, original could not be removed) — `error` explains. */
  partial?: boolean
  publication?: 'confirmed' | 'uncertain'
}

export interface DestFolder {
  label: string
  dir: string
}

export interface FileOpsApi {
  /** Existing library folders offered as move/copy targets. */
  destFolders: () => Promise<DestFolder[]>
  /** Move a file into destDir (safe: copy+verify, then delete original). */
  move: (id: string, destDir: string) => Promise<FileOpResult>
  /** Copy a file into destDir (safe: never overwrites). */
  copy: (id: string, destDir: string) => Promise<FileOpResult>
  /** Rename the real file (keeps extension); migrates playlist/tags/history. */
  rename: (id: string, newBaseName: string) => Promise<FileOpResult>
  /** Delete the real file to the OS Recycle Bin. */
  trash: (id: string) => Promise<FileOpResult>
}

export interface ShellApi {
  showInFolder: (path: string) => Promise<void>
  openFile: (path: string) => Promise<void>
  openWithNative: (path: string) => Promise<void>
}

export interface SaveFileOptions {
  defaultName?: string
  filters?: { name: string; extensions: string[] }[]
}

export interface DialogApi {
  saveFile: (opts: SaveFileOptions) => Promise<string | null>
  pickFolder: () => Promise<string | null>
}

export interface OpResult {
  success: boolean
  error?: string
}

export interface AudioTrackInfo {
  ordinal: number
  label: string
  language: string
}

export interface MediaOpsApi {
  trim: (opts: {
    input: string
    output: string
    start: number
    end: number
    /** Audio-stream ordinals to keep (0-based). Omit = keep all tracks. */
    audio?: number[]
  }) => Promise<OpResult>
  compress: (opts: {
    input: string
    output: string
    targetMB: number
    durationSecs: number
    /** Audio-stream ordinals to keep (0-based). Omit = keep all tracks. */
    audio?: number[]
  }) => Promise<OpResult>
  /** Trim in place: overwrite the same file, keeping ALL original audio tracks.
   *  Returns the new duration + byte size so the UI can refresh without a rescan. */
  trimOverwrite: (opts: {
    input: string
    start: number
    end: number
  }) => Promise<OpResult & { durationSecs?: number; size?: number }>
  cancel: () => void
  onProgress: (cb: (pct: number) => void) => void
  audioTracks: (path: string) => Promise<AudioTrackInfo[]>
  audioSwap: (path: string, ordinal: number) => Promise<string | null>
  /** Remux an unplayable container (e.g. .mkv) to a temp .mp4; null if it can't. */
  remux: (path: string) => Promise<string | null>
  /** Last-resort fallback: full H.264+AAC re-encode when a plain remux still isn't playable. */
  remuxTranscode: (path: string) => Promise<string | null>
  prepareMpegAudio: (path: string) => Promise<string | null>
}

export interface ConfigApi {
  load: () => Promise<AppConfig>
  save: (config: AppConfig) => Promise<void>
}

export interface UpdateInfo {
  current: string
  latest?: string
  isNewer?: boolean
  notes?: string
  disabled?: boolean
  automatic?: boolean
  lastChecked?: number
  status?: 'disabled' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'offline' | 'failed'
  progress?: { percent: number; total: number; bytesPerSecond: number }
  error?: string
}

export interface AppApi {
  version: () => Promise<string>
  factoryReset: () => Promise<void>
  checkUpdates: () => Promise<UpdateInfo>
  updateState: () => Promise<UpdateInfo>
  setAutomaticUpdates: (enabled: boolean) => Promise<void>
  downloadUpdate: () => Promise<void>
  cancelUpdateDownload: () => Promise<void>
  installUpdate: () => Promise<void>
  onUpdateState: (cb: (state: UpdateInfo) => void) => () => void
}

export interface PathApi {
  toFileUrl: (path: string) => Promise<string>
}

export interface ThumbResult {
  thumb: string | null
  duration: number | null
}

export interface ThumbnailDemand { id: string; priority: 'visible' | 'background' }
export interface ThumbApi {
  previewDiagnostics: () => Promise<PreviewResponse[]>
  /** Ensure a thumbnail (and duration) exists for a video. */
  ensure: (id: string, srcPath: string, force?: boolean, demand?: ThumbnailDemand) => Promise<ThumbResult>
  demand: (id: string, priority: 'visible' | 'background' | null) => Promise<void>
}

export interface PreviewResponse { at: number; token: string; profile: string; generation: number; status: number; ranged: boolean; trustedInitiator: boolean }

/** Main-issued session identity; a return to the same profile does not revive old actions. */
export interface ProfileContext {
  readonly __profile: string
  readonly __generation: number
  /** Renderer view lifetime, invalidated even if a switch request itself fails. */
  readonly __view?: number
}
export type ProfileActionApi = Pick<GlattApi, 'library' | 'content' | 'categories' | 'fileops' | 'mediaOps' | 'thumb' | 'dialog' | 'tasks'> & {
  readonly context: ProfileContext | null
  isCurrent: () => boolean
}
export interface SessionApi {
  setProfile: (id: string, context?: ProfileContext) => void
  current: () => string | null
  capture: () => ProfileContext | null
  isCurrent: (context: ProfileContext | null | undefined) => boolean
  /** Capture once when an action begins, before its first await/timer. */
  bind: (context?: ProfileContext | null) => ProfileActionApi
}

export interface GlattApi {
  tasks: import('./tasks').TasksApi
  session: SessionApi
  win: WinApi
  library: LibraryApi
  content: ContentApi
  categories: CategoriesApi
  profiles: ProfilesApi
  cloud: CloudApi
  fileops: FileOpsApi
  shell: ShellApi
  dialog: DialogApi
  mediaOps: MediaOpsApi
  config: ConfigApi
  app: AppApi
  path: PathApi
  thumb: ThumbApi
  onFilesNew: (cb: (item: ScannedItem) => void) => () => void
  onFilesRemoved: (cb: (paths: string[]) => void) => () => void
  onFolderNew: (cb: (ev: FolderNewEvent) => void) => void
  onImportProgress: (cb: (p: ImportProgress) => void) => () => void
}

declare global {
  interface Window {
    api: GlattApi
  }
}
