import { describe, it, expect } from 'vitest'
import {
  computeRemainingIgnored,
  migrateProfilesConfig,
  mirrorDefaultProfileToLegacy,
  canRemoveProfile,
  mergeRendererConfig,
  generateProfileId,
  dbFileForProfileId,
  DEFAULT_PROFILE_ID,
  DEFAULT_DB_FILE,
  type AppConfig,
  type ProfileMeta
} from './config'

describe('computeRemainingIgnored', () => {
  const ignored = [
    'C:\\Clips\\a.mp4',
    'C:\\Clips\\OBS\\b.mp4',
    'C:\\Other\\c.mp4'
  ]

  it('removes an exact re-added file', () => {
    expect(computeRemainingIgnored(ignored, ['C:\\Clips\\a.mp4'])).toEqual([
      'C:\\Clips\\OBS\\b.mp4',
      'C:\\Other\\c.mp4'
    ])
  })

  it('removes everything under a re-added directory', () => {
    expect(computeRemainingIgnored(ignored, ['C:\\Clips'])).toEqual(['C:\\Other\\c.mp4'])
  })

  it('keeps unrelated entries untouched', () => {
    expect(computeRemainingIgnored(ignored, ['C:\\Nope'])).toEqual(ignored)
  })

  it('does not treat a sibling prefix as "under" (Clips vs ClipsBackup)', () => {
    const list = ['C:\\ClipsBackup\\x.mp4']
    expect(computeRemainingIgnored(list, ['C:\\Clips'])).toEqual(list)
  })
})

describe('migrateProfilesConfig', () => {
  it('seeds a single "Standard" profile from legacy top-level fields, pointing at the existing glatttube.db', () => {
    const legacy: AppConfig = {
      folders: ['C:\\Clips'],
      hiddenFolders: ['C:\\Clips\x01OBS'],
      categoryAliases: { 'gta 5': 'GTA-FiveM' },
      hiddenCategories: ['Old'],
      pinnedCategories: ['Fav'],
      hiddenMediaPaths: ['C:\\Clips\\hidden.mp4'],
      ignoredPaths: ['C:\\Clips\\removed.mp4']
    }
    const migrated = migrateProfilesConfig(legacy)
    expect(migrated.profiles).toHaveLength(1)
    expect(migrated.profiles?.[0]).toMatchObject({
      id: DEFAULT_PROFILE_ID,
      dbFile: DEFAULT_DB_FILE,
      archiveMode: false
    })
    expect(migrated.activeProfileId).toBe(DEFAULT_PROFILE_ID)
    expect(migrated.profileSettings?.[DEFAULT_PROFILE_ID]).toEqual({
      folders: ['C:\\Clips'],
      hiddenFolders: ['C:\\Clips\x01OBS'],
      categoryAliases: { 'gta 5': 'GTA-FiveM' },
      hiddenCategories: ['Old'],
      pinnedCategories: ['Fav'],
      hiddenMediaPaths: ['C:\\Clips\\hidden.mp4'],
      ignoredPaths: ['C:\\Clips\\removed.mp4']
    })
    // Never touches the DB file itself — no rename/copy/recreate of any kind.
    expect(migrated.profiles?.[0].dbFile).toBe('glatttube.db')
  })

  it('is idempotent: running it again on an already-migrated config is a no-op', () => {
    const legacy: AppConfig = { folders: ['C:\\Clips'] }
    const once = migrateProfilesConfig(legacy)
    const twice = migrateProfilesConfig(once)
    expect(twice).toBe(once) // same reference — genuinely a no-op, not just equal content
  })

  it('handles a fresh install with no legacy fields at all', () => {
    const migrated = migrateProfilesConfig({})
    expect(migrated.profiles).toHaveLength(1)
    expect(migrated.profileSettings?.[DEFAULT_PROFILE_ID].folders).toEqual([])
  })
})

describe('mirrorDefaultProfileToLegacy', () => {
  it('copies the default profile settings onto the legacy top-level fields', () => {
    const cfg: AppConfig = { activeProfileId: DEFAULT_PROFILE_ID }
    const mirrored = mirrorDefaultProfileToLegacy(cfg, {
      folders: ['D:\\Archive'],
      hiddenCategories: ['Test']
    })
    expect(mirrored.folders).toEqual(['D:\\Archive'])
    expect(mirrored.hiddenCategories).toEqual(['Test'])
    // Never touches the profile registry itself.
    expect(mirrored.activeProfileId).toBe(DEFAULT_PROFILE_ID)
  })
})

describe('canRemoveProfile', () => {
  const profiles: ProfileMeta[] = [
    { id: 'a', name: 'A', dbFile: 'a.db', createdAt: '', archiveMode: false },
    { id: 'b', name: 'B', dbFile: 'b.db', createdAt: '', archiveMode: false }
  ]

  it('allows removing one of several profiles', () => {
    expect(canRemoveProfile(profiles, 'a')).toBe(true)
  })

  it('refuses to remove the last remaining profile', () => {
    expect(canRemoveProfile([profiles[0]], 'a')).toBe(false)
  })

  it('refuses an id that does not exist', () => {
    expect(canRemoveProfile(profiles, 'nope')).toBe(false)
  })
})

describe('profile id / db filename generation', () => {
  it('generates distinct app-only ids, never derived from user input', () => {
    const a = generateProfileId()
    const b = generateProfileId()
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[0-9a-f]+$/)
  })

  it('derives a deterministic, app-controlled db filename from the id', () => {
    expect(dbFileForProfileId('abc123')).toBe('glatttube-profile-abc123.db')
  })

  it('never produces the reserved default db filename for a new profile', () => {
    for (let i = 0; i < 20; i++) {
      expect(dbFileForProfileId(generateProfileId())).not.toBe(DEFAULT_DB_FILE)
    }
  })
})

describe('mergeRendererConfig (config:save from the renderer)', () => {
  const profileA: ProfileMeta = { id: 'A', name: 'A', dbFile: 'a.db', createdAt: '', archiveMode: false }
  const profileB: ProfileMeta = { id: 'B', name: 'B', dbFile: 'b.db', createdAt: '', archiveMode: false }

  it('a stale snapshot can never revert the active profile or profile settings', () => {
    // Renderer loaded the config while A was active…
    const stale: AppConfig = {
      profiles: [profileA, profileB],
      activeProfileId: 'A',
      profileSettings: { A: { folders: ['C:\a'] }, B: { folders: [] } },
      cloudFolder: 'N:\\old'
    }
    // …then the user switched to B and added a folder there.
    const current: AppConfig = {
      ...stale,
      activeProfileId: 'B',
      profileSettings: { A: { folders: ['C:\a'] }, B: { folders: ['D:\b'] } }
    }
    const next = mergeRendererConfig(current, { ...stale, cloudFolder: 'N:\\new', cloudPins: ['x'] })
    expect(next.activeProfileId).toBe('B')
    expect(next.profileSettings).toEqual(current.profileSettings)
    expect(next.cloudFolder).toBe('N:\\new')
    expect(next.cloudPins).toEqual(['x'])
  })

  it('leaves global keys the renderer did not send untouched', () => {
    const current: AppConfig = { cloudFolder: 'N:\\cloud', cloudPins: ['pin'] }
    expect(mergeRendererConfig(current, { cloudHidden: ['h'] })).toEqual({ ...current, cloudHidden: ['h'] })
  })

  it('preserves retired settings already on disk while rejecting new renderer writes to them', () => {
    const current = { cloudFolder: 'N:/cloud', downloadDir: 'C:/existing-downloads' }
    const next = mergeRendererConfig(current, { downloadDir: 'C:/replacement', cloudPins: ['pin'] } as Partial<AppConfig>)
    expect(next).toEqual({ ...current, cloudPins: ['pin'] })
  })
})
