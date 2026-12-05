/**
 * M1.1 Checkpoint C: config writes have real success/failure semantics.
 * Failures are injected on the REAL filesystem (a directory where the temp
 * file must go → EISDIR; a read-only config file → the atomic rename fails
 * with EPERM on Windows). "Restart" = a fresh config module re-reading disk.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, rmSync } from 'fs'
import type { BrowserWindow } from 'electron'
import { getCurrentDbFile } from '../db/connection'
import { getActiveProfileId, loadConfig, saveConfig, updateActiveProfileSettings, getProfileSettings } from './config'
import { paths } from './paths'
import { switchToProfile } from '../ipc/profiles'
import { setupProfiles } from '../test/fixtures'

vi.mock('./watcher', () => ({ startWatcher: vi.fn(), stopWatcher: vi.fn() }))
const getWin = (): BrowserWindow => ({ isDestroyed: () => false, webContents: { send: () => undefined } }) as unknown as BrowserWindow

const onDisk = (): { activeProfileId?: string; cloudPins?: string[]; profileSettings?: Record<string, { folders: string[] }> } =>
  JSON.parse(readFileSync(paths.configFile(), 'utf8'))

async function afterRestart(): Promise<typeof import('./config')> {
  vi.resetModules()
  return import('./config')
}

let readOnly = false
afterEach(() => {
  if (readOnly) chmodSync(paths.configFile(), 0o666)
  readOnly = false
  rmSync(paths.configFile() + '.tmp', { recursive: true, force: true })
})

describe('profile switch vs. failing config persistence', () => {
  it('rename failure (read-only config file): switch fails, DB rolled back, memory = disk = A, also after restart', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    chmodSync(paths.configFile(), 0o444)
    readOnly = true
    const r = await switchToProfile('B', getWin)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/EPERM|operation not permitted|Zugriff/i)
    expect(getActiveProfileId()).toBe('A')
    expect(getCurrentDbFile()).toBe(dbPath('A'))
    expect(onDisk().activeProfileId).toBe('A')
    expect((await afterRestart()).getActiveProfileId()).toBe('A')
  })

  it('once the disk is writable again, the next switch persists for real', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    mkdirSync(paths.configFile() + '.tmp') // EISDIR on the temp write
    expect((await switchToProfile('B', getWin)).ok).toBe(false)
    rmSync(paths.configFile() + '.tmp', { recursive: true, force: true })
    expect((await switchToProfile('B', getWin)).ok).toBe(true)
    expect(getCurrentDbFile()).toBe(dbPath('B'))
    expect(onDisk().activeProfileId).toBe('B')
    expect((await afterRestart()).getActiveProfileId()).toBe('B')
  })
})

describe('ordinary config writes', () => {
  it('a failed settings write throws and changes neither memory nor disk; unrelated prefs untouched', () => {
    setupProfiles(['A'], { A: { folders: ['C:\\one'] } })
    saveConfig({ ...loadConfig(), cloudPins: ['pin'] })
    chmodSync(paths.configFile(), 0o444)
    readOnly = true
    expect(() => updateActiveProfileSettings((s) => ({ ...s, folders: [...s.folders, 'C:\\two'] }))).toThrow()
    expect(getProfileSettings('A').folders).toEqual(['C:\\one'])
    expect(onDisk().profileSettings?.A.folders).toEqual(['C:\\one'])
    expect(loadConfig().cloudPins).toEqual(['pin'])
    expect(onDisk().cloudPins).toEqual(['pin'])
  })
})
