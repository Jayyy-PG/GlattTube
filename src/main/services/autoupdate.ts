import { app, type BrowserWindow } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CancellationToken, UpdateInfo as ReleaseInfo } from 'builder-util-runtime'
import type { NsisUpdater } from 'electron-updater'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'
import type { UpdateInfo } from '../../shared/types'
import { loadConfig, saveConfig } from './config'
import { parseUpdateTrust, SignedGitHubProvider, verifyInstallerBytes } from './signedUpdates'

type SignedManifestUpdater = NsisUpdater & { verifyDownloadedInstaller(path: string, info: ReleaseInfo): Promise<void> }

let updater: SignedManifestUpdater | undefined
let getWindow: () => BrowserWindow | null = () => null
let interval: ReturnType<typeof setInterval> | undefined
let state: UpdateInfo | undefined
let check: Promise<UpdateInfo> | undefined
let cancellation: CancellationToken | undefined
let download: Promise<void> | undefined
let release: ReleaseInfo | undefined
let readyFile: string | undefined
let installRequested = false
let stopped = false

export function updateState(): UpdateInfo {
  return { ...(state ?? { current: app.getVersion(), status: 'disabled', disabled: true, isNewer: false }) }
}

function publish(patch: Partial<UpdateInfo>): UpdateInfo {
  state = { ...updateState(), ...patch }
  const window = getWindow()
  if (window && !window.isDestroyed()) window.webContents.send('updates:stateChanged', state)
  return updateState()
}

/** Read trust solely from the ASAR packaged by the approved release job. */
export function initAutoUpdate(getWin: () => BrowserWindow | null): void {
  if (stopped || updater || !app.isPackaged || process.platform !== 'win32') return
  getWindow = getWin
  try {
    const pkg = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'))
    const trust = parseUpdateTrust(pkg.glatttubeUpdate)
    if (!trust) return
    const providerTrust = trust
    const { NsisUpdater, NoOpLogger } = require('electron-updater') as typeof import('electron-updater')
    class GlattTubeUpdater extends NsisUpdater {
      async verifyDownloadedInstaller(path: string, info: ReleaseInfo): Promise<void> {
        // BaseUpdater.install() uses this same cache path.
        try {
          if (this.installerPath !== path) throw new Error('Unerwarteter Pfad des Installers.')
          await verifyInstallerBytes(path, info.files[0])
        } catch (error) {
          // A retry must revalidate the on-disk cache instead of reusing the in-memory hit.
          this.downloadedUpdateHelper = null
          throw error
        }
      }

      // No default provider discovery or x-user-staging-id header.
      protected override async getUpdateInfoAndProvider() {
        const provider = new SignedGitHubProvider(providerTrust, {
          executor: (this as unknown as { httpExecutor: ElectronHttpExecutor }).httpExecutor,
          platform: 'win32', isUseMultipleRangeRequest: false
        })
        return { provider, info: await provider.getLatestVersion() }
      }
    }
    const client = new GlattTubeUpdater()
    client.logger = new NoOpLogger()
    client.autoDownload = false
    client.autoInstallOnAppQuit = false
    client.allowDowngrade = false
    client.allowPrerelease = false
    client.disableWebInstaller = true
    client.disableDifferentialDownload = true
    let lastProgress = 0
    client.on('download-progress', ({ percent, total, bytesPerSecond }) => {
      if (!cancellation || stopped || Date.now() - lastProgress < 250) return
      lastProgress = Date.now()
      publish({ progress: { percent: Math.min(100, Math.max(0, percent || 0)), total, bytesPerSecond } })
    })
    updater = client
    publish({ disabled: false, status: 'idle', automatic: loadConfig().automaticUpdateChecks !== false })
    interval = setInterval(poll, 6 * 60 * 60 * 1000)
    interval.unref()
    poll()
  } catch {
    updater = undefined
    publish({ disabled: true, status: 'disabled' })
  }
}

function poll(): void {
  if (updateState().automatic) void checkForUpdates()
}

export function setAutomaticUpdates(value: boolean): void {
  if (typeof value !== 'boolean' || !updater || stopped) return
  saveConfig({ ...loadConfig(), automaticUpdateChecks: value })
  publish({ automatic: value })
}

function offline(error: unknown): boolean {
  const { code, cause } = error as { code?: string; cause?: { code?: string } }
  return ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN'].includes(code ?? cause?.code ?? '')
}

export async function checkForUpdates(): Promise<UpdateInfo> {
  if (!updater || stopped || download || readyFile) return updateState()
  if (check) return check
  const client = updater
  release = undefined
  publish({ status: 'checking', error: undefined, isNewer: false })
  check = (async () => {
    try {
      const result = await client.checkForUpdates()
      if (stopped) return updateState()
      release = result?.isUpdateAvailable ? result.updateInfo : undefined
      return publish({ status: release ? 'available' : 'current', latest: result?.updateInfo.version,
        isNewer: !!release, notes: typeof result?.updateInfo.releaseNotes === 'string' ? result.updateInfo.releaseNotes : undefined,
        lastChecked: Date.now() })
    } catch (error) {
      if (stopped) return updateState()
      return publish({ status: offline(error) ? 'offline' : 'failed', latest: undefined, notes: undefined,
        lastChecked: Date.now(), error: 'Die Updateprüfung konnte nicht abgeschlossen werden.' })
    }
  })().finally(() => { check = undefined })
  return check
}

export function downloadUpdate(): Promise<void> {
  if (download) return download
  if (!updater || !release || check || readyFile || stopped) return Promise.resolve()
  const client = updater, info = release
  const { CancellationToken } = require('builder-util-runtime') as typeof import('builder-util-runtime')
  const token = cancellation = new CancellationToken()
  const timeout = setTimeout(() => token.cancel(), 30 * 60 * 1000)
  publish({ status: 'downloading', progress: undefined, error: undefined })
  download = (async () => {
    try {
      const [path, ...other] = await client.downloadUpdate(token)
      if (!path || other.length || token.cancelled || stopped) throw new Error('Download abgebrochen.')
      await client.verifyDownloadedInstaller(path, info)
      if (token.cancelled || stopped) throw new Error('Download abgebrochen.')
      readyFile = path
      publish({ status: 'ready', progress: undefined })
    } catch {
      if (!stopped) publish({ status: token.cancelled ? 'available' : 'failed', progress: undefined,
        error: token.cancelled ? undefined : 'Download oder Verifikation fehlgeschlagen. Bitte erneut versuchen.' })
    } finally { clearTimeout(timeout); download = undefined; cancellation = undefined }
  })()
  return download
}

export function cancelUpdateDownload(): void { cancellation?.cancel() }

export async function quitAndInstall(): Promise<void> {
  if (!updater || !release || !readyFile || stopped || installRequested) return
  installRequested = true
  publish({ status: 'installing', error: undefined })
  app.quit()
}

export async function stopUpdateChecks(): Promise<void> {
  stopped = true
  clearInterval(interval)
  cancelUpdateDownload()
  await download
  await check
}

/** Called only after profile admission has closed and the shutdown drain succeeded. */
export async function installAfterShutdown(): Promise<void> {
  if (!installRequested || !updater || !release || !readyFile) return
  try {
    await updater.verifyDownloadedInstaller(readyFile, release)
    // --updated and --force-run, with the existing NSIS identity and data settings.
    updater.install(true, true)
  } catch {
    console.error('[GlattTube] Das Update wurde vor der Installation abgewiesen.')
  }
}
