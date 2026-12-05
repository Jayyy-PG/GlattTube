import { generateKeyPairSync, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { NsisUpdater, NoOpLogger, Provider } from 'electron-updater'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'
import { CancellationToken, type UpdateInfo } from 'builder-util-runtime'
import { parseSignedManifest, readUpdateBytes, verifyInstallerBytes } from '../../src/main/services/signedUpdates'

const folder = process.env.GT_UPDATE_FIXTURE_ROOT!
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
let origin: string
let setup: string
let latest: Buffer
let originalSignature = ''
let mode: 'valid' | 'corrupt' | 'interrupted' | 'waiting' = 'valid'
let assetRequests = 0
let manifestRequests = 0
let versionOverride: string | undefined
let signatureOverride: string | undefined
let mutate = false
let missingSignature = false
let updaterConfig: Buffer
const server = createServer((req, res) => {
  const raw = versionOverride ? Buffer.from(latest.toString().replace('version: 1.0.1', `version: ${versionOverride}`)) : latest
  const signature = versionOverride ? sign(null, raw, privateKey).toString('base64') : originalSignature
  if (req.url === '/latest.yml') {
    manifestRequests++
    res.end(mutate ? Buffer.concat([raw, Buffer.from('\n')]) : raw)
  } else if (req.url === '/latest.yml.sig') {
    if (missingSignature) res.writeHead(404).end()
    else res.end(signatureOverride ?? signature)
  } else {
    assetRequests++
    res.setHeader('Content-Length', String(size))
    if (mode === 'interrupted') { res.write('partial'); setImmediate(() => res.destroy()); return }
    if (mode === 'waiting') { res.write('partial'); return }
    const stream = createReadStream(setup)
    res.on('close', () => stream.destroy())
    if (mode === 'corrupt') {
      void (async () => {
        let first = true
        for await (const data of stream) {
          if (first) { data[0] ^= 1; first = false }
          if (!res.write(data)) await new Promise<void>(resolve => res.once('drain', resolve))
        }
        res.end()
      })().catch(() => res.destroy())
    } else stream.pipe(res)
  }
})
let size = 0

beforeAll(async () => {
  const manifest = JSON.parse(await readFile(join(folder, 'BUILD-MANIFEST.json'), 'utf8'))
  expect(manifest.mode).toBe('update-fixture')
  setup = manifest.setup
  size = (await stat(setup)).size
  latest = await readFile(join(folder, 'latest.yml'))
  updaterConfig = await readFile(join(folder, 'win-unpacked/resources/app-update.yml'))
  originalSignature = sign(null, latest, privateKey).toString('base64')
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(() => { server.closeAllConnections(); server.close() })

async function client(cacheRoot?: string) {
  const root = cacheRoot ?? await mkdtemp(join(tmpdir(), 'gt-update-http-'))
  const config = join(root, 'app-update.yml')
  await writeFile(config, updaterConfig)
  const executor = new class extends ElectronHttpExecutor {
    override createRequest(opts: Parameters<ElectronHttpExecutor['createRequest']>[0], cb: Parameters<ElectronHttpExecutor['createRequest']>[1]) {
      return request(opts, res => cb(res as never)) as unknown as ReturnType<ElectronHttpExecutor['createRequest']>
    }
  }(null)
  const provider = new class extends Provider<UpdateInfo> {
    constructor() { super({ executor, platform: 'win32', isUseMultipleRangeRequest: false }) }
    async getLatestVersion() {
      const signal = AbortSignal.timeout(4000)
      const trusted = (url: URL) => url.origin === origin
      return parseSignedManifest(await readUpdateBytes(new URL(origin + '/latest.yml'), 65536, signal, trusted),
        (await readUpdateBytes(new URL(origin + '/latest.yml.sig'), 128, signal, trusted)).toString(), pem)
    }
    resolveFiles(info: UpdateInfo) { return info.files.map(file => ({ info: file, url: new URL(origin + '/installer.exe') })) }
  }()
  const updater = new class extends NsisUpdater {
    protected override async getUpdateInfoAndProvider() { return { provider, info: await provider.getLatestVersion() } }
  }(null, {
    version: '1.0.0', name: 'GlattTube fixture', isPackaged: true, appUpdateConfigPath: config,
    userDataPath: root, baseCachePath: root, whenReady: async () => {}, onQuit: () => {},
    quit: () => { throw new Error('Fixture must never quit and install') },
    relaunch: () => { throw new Error('Fixture must never launch') }
  })
  Object.assign(updater, { httpExecutor: executor })
  updater.logger = new NoOpLogger()
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowDowngrade = false
  updater.disableDifferentialDownload = true
  updater.disableWebInstaller = true
  updater.verifyUpdateCodeSignature = vi.fn(async () => { throw new Error('Unexpected Authenticode verifier call') })
  return { updater, root }
}

it('accepts the authentic manifest and downloads and reuses the NSIS installer without Authenticode', async () => {
  const { updater, root } = await client()
  const start = manifestRequests
  const [a, b] = await Promise.all([updater.checkForUpdates(), updater.checkForUpdates()])
  expect(a).toBe(b)
  expect(manifestRequests - start).toBe(1)
  expect(a?.isUpdateAvailable).toBe(true)
  const [file] = await updater.downloadUpdate()
  await verifyInstallerBytes(file, a!.updateInfo.files[0])
  expect(updater.verifyUpdateCodeSignature).not.toHaveBeenCalled()
  const downloaded = assetRequests
  expect(await updater.downloadUpdate()).toEqual([file])
  expect(assetRequests).toBe(downloaded)
  const handle = await open(file, 'r+')
  try {
    const offset = size - 1
    const byte = Buffer.alloc(1)
    await handle.read(byte, 0, 1, offset)
    byte[0] ^= 1
    await handle.write(byte, 0, 1, offset)
  } finally { await handle.close() }
  await expect(verifyInstallerBytes(file, a!.updateInfo.files[0])).rejects.toThrow('Prüfsumme')
  const restarted = (await client(root)).updater
  await restarted.checkForUpdates()
  const [retried] = await restarted.downloadUpdate()
  expect(assetRequests).toBe(downloaded + 1)
  await verifyInstallerBytes(retried, a!.updateInfo.files[0])
})

it('rejects interruption, cancellation and corrupt bytes on the actual download path', async () => {
  for (const next of ['interrupted', 'waiting', 'corrupt'] as const) {
    mode = next
    const { updater } = await client()
    await updater.checkForUpdates()
    const token = new CancellationToken()
    const timer = next === 'waiting' ? setTimeout(() => token.cancel(), 80) : undefined
    try { await expect(updater.downloadUpdate(token)).rejects.toThrow() }
    finally { clearTimeout(timer) }
  }
  mode = 'valid'
})

it('rejects tamper, invalid signatures, prerelease, and offers no update for equal or older versions', async () => {
  const before = assetRequests
  const { updater } = await client()
  mutate = true
  await expect(updater.checkForUpdates()).rejects.toThrow('Signatur')
  mutate = false; signatureOverride = Buffer.alloc(64).toString('base64')
  await expect(updater.checkForUpdates()).rejects.toThrow('Signatur')
  signatureOverride = sign(null, latest, generateKeyPairSync('ed25519').privateKey).toString('base64')
  await expect(updater.checkForUpdates()).rejects.toThrow('Signatur')
  signatureOverride = undefined
  missingSignature = true
  await expect(updater.checkForUpdates()).rejects.toThrow()
  missingSignature = false
  for (const version of ['1.0.0', '0.9.9', '1.0.1-beta.1']) {
    versionOverride = version
    if (version.includes('-')) await expect(updater.checkForUpdates()).rejects.toThrow('stabilen Windows-Kanal')
    else {
      // The signed fixture must also use the exact filename for the selected version.
      const saved = latest
      latest = Buffer.from(latest.toString().replaceAll('1.0.1.exe', version + '.exe'))
      try { expect((await updater.checkForUpdates())?.isUpdateAvailable).toBe(false) }
      finally { latest = saved }
    }
  }
  versionOverride = undefined
  expect(assetRequests).toBe(before)
  await expect(readUpdateBytes(new URL('http://127.0.0.1:1/latest.yml'), 65536, AbortSignal.timeout(1000),
    url => url.hostname === '127.0.0.1')).rejects.toThrow()
})
