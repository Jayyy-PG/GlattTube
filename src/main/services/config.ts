import { randomBytes } from 'crypto'
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'fs'
import { paths } from './paths'
import { DEFAULT_PROFILE_COLOR, validateAppearance } from '../../shared/profileAppearance'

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
  /**
   * Archive profiles skip live filesystem watching (chokidar) — updated only
   * via manual/explicit rescans. For very large, mostly-static external-drive
   * libraries where live watching is pure overhead. User-chosen; never
   * inferred automatically.
   */
  archiveMode: boolean
}

/** Everything that describes "the shape of this library" rather than "the app". */
export interface ProfileLibrarySettings {
  folders: string[]
  hiddenFolders?: string[]
  categoryAliases?: Record<string, string>
  hiddenCategories?: string[]
  pinnedCategories?: string[]
  hiddenMediaPaths?: string[]
  ignoredPaths?: string[]
}

export const DEFAULT_PROFILE_ID = 'default'
export const DEFAULT_DB_FILE = 'glatttube.db'

const EMPTY_LIBRARY_SETTINGS: ProfileLibrarySettings = { folders: [] }

export interface AppConfig {
  automaticUpdateChecks?: boolean
  // ---- app-global (unrelated to which profile/library is active) ----
  /** Shared NAS folder for the Glatt Cloud area. */
  cloudFolder?: string
  cloudFolders?: string[]
  /** Personal (local) pinned cloud top-level folders (rel paths). */
  cloudPins?: string[]
  /** Personal (local) hidden cloud top-level folders (rel paths). */
  cloudHidden?: string[]

  // ---- profiles ----
  profiles?: ProfileMeta[]
  activeProfileId?: string
  profileSettings?: Record<string, ProfileLibrarySettings>

  // ---- legacy top-level library fields ----
  // Read by pre-profile GlattTube builds. Kept in sync with the DEFAULT
  // profile's settings (see mirrorDefaultProfileToLegacy) so a downgrade to an
  // older build still sees a coherent, up-to-date library configuration.
  folders?: string[]
  hiddenFolders?: string[]
  categoryAliases?: Record<string, string>
  hiddenCategories?: string[]
  pinnedCategories?: string[]
  hiddenMediaPaths?: string[]
  ignoredPaths?: string[]
}

const DEFAULT: AppConfig = { folders: [], hiddenFolders: [] }

// Path-safe separator (control char, never appears in folder names).
const HIDDEN_SEP = String.fromCharCode(1)

/** Key identifying a hidden subfolder within a root. */
export function hiddenKey(root: string, category: string): string {
  return root + HIDDEN_SEP + category
}

export function parseHiddenKey(key: string): { root: string; category: string } {
  const i = key.indexOf(HIDDEN_SEP)
  if (i < 0) return { root: '', category: key }
  return { root: key.slice(0, i), category: key.slice(i + 1) }
}

/** Atomic write: temp file → rename, so a crash never leaves a half-written file. */
export function atomicWrite(file: string, data: string): void {
  const tmp = file + '.tmp'
  try {
    writeFileSync(tmp, data, 'utf8')
    renameSync(tmp, file)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    throw e
  }
}

// In-memory, write-through cache. loadConfig()/getActiveProfile()/
// getProfileSettings() etc. are called very frequently — once or more per
// IPC round trip (library:list, library:count, thumbnail scheduling's
// archive-mode check, ...), including on hot paths like scrolling and fast
// thumbnail bursts. Re-reading and re-parsing the config file from disk on
// every single call was measured to cost ~0.25ms at a realistic config size
// and grows linearly with it (~4ms at an extreme ~1.8MB config with 20k
// individually-hidden files) — a real, avoidable cost on paths that fire
// dozens of times per second. Every write in this process goes through
// writeConfigFile() below, which keeps the cache authoritative — nothing
// else writes this file while the app is running, so no external
// invalidation (e.g. mtime polling) is needed.
let configCache: AppConfig | null = null

function readConfigFile(): AppConfig {
  if (configCache) return configCache
  let parsed: AppConfig
  try {
    parsed = { ...DEFAULT, ...JSON.parse(readFileSync(paths.configFile(), 'utf8')) }
  } catch {
    parsed = { ...DEFAULT }
  }
  configCache = parsed
  return parsed
}

/**
 * Persist first, cache second. The cache only ever holds what is actually on
 * disk: a failed write THROWS (callers and IPC see the error) and leaves the
 * cache — and so the whole running app — on the last persisted state.
 * Previously the cache was updated first and the error swallowed, so e.g. a
 * profile switch could look committed in memory (B) while disk still said A.
 */
function writeConfigFile(config: AppConfig): void {
  atomicWrite(paths.configFile(), JSON.stringify(config, null, 2))
  configCache = config
}

// ---- Profile migration (pure, idempotent) ----------------------------------

/**
 * Seed the profile registry from an installation that predates profiles. Pure
 * function: given a config, returns a new config with `profiles` populated iff
 * it was missing/empty — running it twice is a no-op the second time. The
 * EXISTING database file is referenced by name, never copied/renamed/recreated;
 * no media file, id, or row is touched by this migration.
 */
export function migrateProfilesConfig(cfg: AppConfig): AppConfig {
  if (cfg.profiles && cfg.profiles.length > 0) {
    if (cfg.profiles.every(p => p.color !== undefined && p.icon !== undefined)) return cfg
    return { ...cfg, profiles: cfg.profiles.map(p => ({ ...p, color: p.color ?? DEFAULT_PROFILE_COLOR, icon: p.icon ?? 'film' })) }
  }
  const settings: ProfileLibrarySettings = {
    folders: cfg.folders ?? [],
    hiddenFolders: cfg.hiddenFolders,
    categoryAliases: cfg.categoryAliases,
    hiddenCategories: cfg.hiddenCategories,
    pinnedCategories: cfg.pinnedCategories,
    hiddenMediaPaths: cfg.hiddenMediaPaths,
    ignoredPaths: cfg.ignoredPaths
  }
  const profile: ProfileMeta = {
    id: DEFAULT_PROFILE_ID,
    name: 'Standard',
    color: DEFAULT_PROFILE_COLOR,
    icon: 'film',
    dbFile: DEFAULT_DB_FILE,
    createdAt: new Date().toISOString(),
    archiveMode: false
  }
  return {
    ...cfg,
    profiles: [profile],
    activeProfileId: DEFAULT_PROFILE_ID,
    profileSettings: { ...(cfg.profileSettings ?? {}), [DEFAULT_PROFILE_ID]: settings }
  }
}

/**
 * Mirror the default profile's library settings back onto the legacy
 * top-level fields, so a build that predates profiles (which only ever reads
 * those top-level fields) keeps seeing a coherent, current configuration if
 * the user downgrades. Pure; only touches the legacy fields, never `profiles`/
 * `activeProfileId`/`profileSettings` itself.
 */
export function mirrorDefaultProfileToLegacy(
  cfg: AppConfig,
  settings: ProfileLibrarySettings
): AppConfig {
  return {
    ...cfg,
    folders: settings.folders,
    hiddenFolders: settings.hiddenFolders,
    categoryAliases: settings.categoryAliases,
    hiddenCategories: settings.hiddenCategories,
    pinnedCategories: settings.pinnedCategories,
    hiddenMediaPaths: settings.hiddenMediaPaths,
    ignoredPaths: settings.ignoredPaths
  }
}

/** A profile can be removed iff it exists and it isn't the last one. */
export function canRemoveProfile(profiles: ProfileMeta[], id: string): boolean {
  return profiles.length > 1 && profiles.some((p) => p.id === id)
}

/** App-generated, collision-resistant profile id (never derived from user input). */
export function generateProfileId(): string {
  return randomBytes(6).toString('hex')
}

/** Deterministic, app-only db filename for a new profile — never user-supplied. */
export function dbFileForProfileId(id: string): string {
  return `glatttube-profile-${id}.db`
}

// ---- Public config API ------------------------------------------------------

/** Load the config, applying the one-time profile migration if needed (idempotent). */
export function loadConfig(): AppConfig {
  const cfg = readConfigFile()
  const migrated = migrateProfilesConfig(cfg)
  if (migrated !== cfg) {
    try {
      writeConfigFile(migrated)
    } catch (e) {
      // The migration is a pure function of what is on disk, so serving its
      // result unpersisted is consistent; it is retried on the next load.
      console.error('[GlattTube] profile migration could not be saved:', (e as Error).message)
    }
  }
  return migrated
}

export function saveConfig(config: AppConfig): void {
  writeConfigFile(config)
}

/** The only keys the renderer may write via config:save — app-global, never profile state. */
const RENDERER_GLOBAL_KEYS = ['cloudFolder', 'cloudFolders', 'cloudPins', 'cloudHidden'] as const

/**
 * Pure: apply the app-global fields of a renderer-supplied config onto the
 * current one. The renderer sends back a whole snapshot it loaded earlier; if
 * a profile switch (or any profile edit) happened in between, writing that
 * snapshot verbatim would silently revert activeProfileId / profileSettings
 * and leave the config disagreeing with the open DB and watcher.
 */
export function mergeRendererConfig(current: AppConfig, incoming: Partial<AppConfig>): AppConfig {
  const next: AppConfig = { ...current }
  for (const key of RENDERER_GLOBAL_KEYS) {
    if (key in incoming) (next as Record<string, unknown>)[key] = incoming[key]
  }
  return next
}

// ---- Profile registry --------------------------------------------------------

export function getProfiles(): ProfileMeta[] {
  return loadConfig().profiles ?? []
}

export function getActiveProfileId(): string {
  const cfg = loadConfig()
  return cfg.activeProfileId ?? DEFAULT_PROFILE_ID
}

export function getActiveProfile(): ProfileMeta {
  const cfg = loadConfig()
  const id = cfg.activeProfileId ?? DEFAULT_PROFILE_ID
  return (cfg.profiles ?? []).find((p) => p.id === id) ?? (cfg.profiles ?? [])[0]
}

export function getProfileSettings(profileId: string): ProfileLibrarySettings {
  const cfg = loadConfig()
  return cfg.profileSettings?.[profileId] ?? EMPTY_LIBRARY_SETTINGS
}

/** Persist one profile's library settings; mirrors to legacy fields iff it's the default profile. */
export function saveProfileSettings(profileId: string, settings: ProfileLibrarySettings): void {
  let cfg = loadConfig()
  cfg = {
    ...cfg,
    profileSettings: { ...(cfg.profileSettings ?? {}), [profileId]: settings }
  }
  if (profileId === DEFAULT_PROFILE_ID) cfg = mirrorDefaultProfileToLegacy(cfg, settings)
  saveConfig(cfg)
}

/** Convenience: read → mutate → save the active profile's settings atomically. */
export function updateActiveProfileSettings(
  mutate: (settings: ProfileLibrarySettings) => ProfileLibrarySettings
): ProfileLibrarySettings {
  const id = getActiveProfileId()
  const next = mutate(getProfileSettings(id))
  saveProfileSettings(id, next)
  return next
}

export function createProfile(
  name: string,
  opts?: { color?: string; icon?: string; archiveMode?: boolean }
): ProfileMeta {
  validateAppearance(opts ?? {})
  const cfg = loadConfig()
  const id = generateProfileId()
  const profile: ProfileMeta = {
    id,
    name: name.trim() || 'Neues Profil',
    color: opts?.color ?? DEFAULT_PROFILE_COLOR,
    icon: opts?.icon ?? 'film',
    dbFile: dbFileForProfileId(id),
    createdAt: new Date().toISOString(),
    archiveMode: opts?.archiveMode ?? false
  }
  const next: AppConfig = {
    ...cfg,
    profiles: [...(cfg.profiles ?? []), profile],
    profileSettings: { ...(cfg.profileSettings ?? {}), [id]: { folders: [] } }
  }
  saveConfig(next)
  return profile
}

export function renameProfile(id: string, name: string): void {
  const cfg = loadConfig()
  const trimmed = name.trim()
  if (!trimmed) return
  const profiles = (cfg.profiles ?? []).map((p) => (p.id === id ? { ...p, name: trimmed } : p))
  saveConfig({ ...cfg, profiles })
}

export function setProfileAppearance(id: string, opts: { color?: string; icon?: string }): void {
  validateAppearance(opts)
  const cfg = loadConfig()
  if (!cfg.profiles?.some(p => p.id === id)) throw new Error('Profil existiert nicht')
  const profiles = (cfg.profiles ?? []).map((p) =>
    p.id === id ? { ...p, color: opts.color ?? p.color, icon: opts.icon ?? p.icon } : p
  )
  saveConfig({ ...cfg, profiles })
}

export function setProfileArchiveMode(id: string, archiveMode: boolean): void {
  const cfg = loadConfig()
  const profiles = (cfg.profiles ?? []).map((p) => (p.id === id ? { ...p, archiveMode } : p))
  saveConfig({ ...cfg, profiles })
}

/**
 * Remove a profile from the registry. Refuses on the last remaining profile.
 * NEVER deletes the profile's database file or any media — see product
 * decision in docs/profiles-design.md.
 *
 * Also refuses the ACTIVE profile: changing activeProfileId here would leave
 * the open DB connection and watcher on the removed profile. The caller
 * (ipc/profiles.ts) first performs a full, safe switch to another profile and
 * only then removes the now-inactive one.
 */
export function removeProfile(id: string): { ok: boolean; error?: string } {
  const cfg = loadConfig()
  const profiles = cfg.profiles ?? []
  if (!canRemoveProfile(profiles, id)) {
    return { ok: false, error: 'Das letzte verbleibende Profil kann nicht entfernt werden.' }
  }
  if ((cfg.activeProfileId ?? DEFAULT_PROFILE_ID) === id) {
    return { ok: false, error: 'Das aktive Profil muss vor dem Entfernen gewechselt werden.' }
  }
  const remaining = profiles.filter((p) => p.id !== id)
  const settings = { ...(cfg.profileSettings ?? {}) }
  delete settings[id]
  saveConfig({ ...cfg, profiles: remaining, profileSettings: settings })
  return { ok: true }
}

export function setActiveProfileId(id: string): void {
  const cfg = loadConfig()
  if (!(cfg.profiles ?? []).some((p) => p.id === id)) return
  saveConfig({ ...cfg, activeProfileId: id })
}

// ---- Ignore list: files the user removed from the library (profile-scoped) --

/** Set of paths currently ignored for a profile (removed and kept out on rescan). */
export function loadIgnored(profileId: string): Set<string> {
  return new Set(getProfileSettings(profileId).ignoredPaths ?? [])
}

/** Mark paths as ignored so scans/watcher won't re-add them, for one profile. */
export function addIgnored(profileId: string, paths: string[]): void {
  if (!paths.length) return
  updateProfileSettings(profileId, (s) => {
    const set = new Set(s.ignoredPaths ?? [])
    for (const p of paths) set.add(p)
    return { ...s, ignoredPaths: [...set] }
  })
}

/**
 * Pure filter: keep only ignored paths that are NOT being re-added (neither an
 * exact match nor located under a re-added directory).
 */
export function computeRemainingIgnored(current: string[], reAdded: string[]): string[] {
  const exact = new Set(reAdded)
  return current.filter((ip) => {
    if (exact.has(ip)) return false
    for (const p of reAdded) {
      if (ip.startsWith(p + '\\') || ip.startsWith(p + '/')) return false
    }
    return true
  })
}

/** Un-ignore exact paths and anything under a re-added directory, for one profile. */
export function unignore(profileId: string, paths: string[]): void {
  if (!paths.length) return
  updateProfileSettings(profileId, (s) => {
    const current = s.ignoredPaths ?? []
    if (!current.length) return s
    return { ...s, ignoredPaths: computeRemainingIgnored(current, paths) }
  })
}

/**
 * Read → mutate → save a SPECIFIC profile's settings (not necessarily the
 * active one). Use this — never updateActiveProfileSettings — for any write
 * that happens after an await: the active profile may have changed meanwhile.
 */
export function updateProfileSettings(
  profileId: string,
  mutate: (settings: ProfileLibrarySettings) => ProfileLibrarySettings
): void {
  saveProfileSettings(profileId, mutate(getProfileSettings(profileId)))
}
