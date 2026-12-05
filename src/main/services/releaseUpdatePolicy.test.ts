import { expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getVersion: () => '4.0.0', isPackaged: true } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: { on() {}, checkForUpdates: () => { throw new Error('Network update forbidden') }, quitAndInstall: () => { throw new Error('Install forbidden') } } } }))
it('keeps startup, manual checks and installation disabled for the final local build', async () => {
  const { checkUpdates } = await import('./updates')
  const automatic = await import('./autoupdate')
  const fetch = vi.fn(() => { throw new Error('Network forbidden') }); vi.stubGlobal('fetch', fetch)
  try {
    expect(await checkUpdates()).toMatchObject({ disabled: true, isNewer: false })
    expect(await automatic.checkForUpdates()).toMatchObject({ disabled: true })
    expect(() => automatic.initAutoUpdate(() => null)).not.toThrow()
    expect(() => automatic.quitAndInstall()).not.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
