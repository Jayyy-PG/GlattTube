import { createHash, createPublicKey, verify } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { Provider, parseUpdateInfo, type ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider'
import type { UpdateInfo } from 'builder-util-runtime'

const manifestLimit = 64 * 1024
const maxInstallerSize = 1024 ** 3
const releaseHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
export const stableVersion = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/

export interface UpdateTrust {
  repository: string
  publicKey: string
  scheme: 'ed25519-v1'
}

export function parseUpdateTrust(input: unknown): UpdateTrust | null {
  if (!input || typeof input !== 'object') return null
  const { repository, publicKey, scheme } = input as Partial<UpdateTrust>
  if (repository !== 'Jayyy-PG/GlattTube' ||
      scheme !== 'ed25519-v1' || 'publisher' in input ||
      typeof publicKey !== 'string' || publicKey.length > 200) return null
  try {
    if (createPublicKey(publicKey).asymmetricKeyType !== 'ed25519') return null
  } catch { return null }
  return { repository, publicKey, scheme }
}

/** Verify exact builder output before invoking its YAML parser. */
export function parseSignedManifest(raw: Buffer, signature: string, publicKey: string): UpdateInfo {
  if (!raw.length || raw.length > manifestLimit || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, raw, createPublicKey(publicKey), Buffer.from(signature, 'base64'))) {
    throw new Error('Die Signatur der Update-Informationen ist ungültig.')
  }
  const manifest = parseUpdateInfo(raw.toString('utf8'), 'latest.yml', new URL('https://github.com/'))
  const file = manifest?.files?.[0]
  const version = manifest?.version
  if (typeof version !== 'string' || !stableVersion.test(version) || manifest.files?.length !== 1 || !file ||
      ![`GlattTube Setup ${version}.exe`, `GlattTube-Setup-${version}.exe`].includes(file.url) ||
      !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) || !Number.isSafeInteger(file.size) ||
      file.size! <= 0 || file.size! > maxInstallerSize || 'packages' in manifest || manifest.stagingPercentage !== undefined) {
    throw new Error('Die signierten Update-Informationen entsprechen nicht dem stabilen Windows-Kanal.')
  }
  // Only validated fields cross into the updater. Never consume a manifest URL or HTML.
  return {
    version, files: [{ url: file.url, sha512: file.sha512, size: file.size }],
    path: file.url, sha512: file.sha512, releaseDate: '',
    releaseNotes: typeof manifest.releaseNotes === 'string' ? manifest.releaseNotes.slice(0, 16_000) : undefined
  }
}

export async function readUpdateBytes(url: URL, limit: number, signal: AbortSignal, trusted: (url: URL) => boolean): Promise<Buffer> {
  for (let hop = 0; hop < 5; hop++) {
    if (!trusted(url) || url.username || url.password) throw new Error('Nicht zugelassene Update-Quelle.')
    const response = await fetch(url, { signal, redirect: 'manual', cache: 'no-store', credentials: 'omit' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location) break
      url = new URL(location, url)
      continue
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      throw new Error('Update-Informationen sind momentan nicht verfügbar.')
    }
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return Buffer.concat(chunks)
        size += value.length
        if (size > limit) throw new Error('Update-Informationen überschreiten das Grössenlimit.')
        chunks.push(Buffer.from(value))
      }
    } finally { await reader.cancel().catch(() => undefined) }
  }
  throw new Error('Ungültige Weiterleitung des Updatekanals.')
}

export class SignedGitHubProvider extends Provider<UpdateInfo> {
  constructor(private readonly trust: UpdateTrust, runtime: ProviderRuntimeOptions) {
    super({ ...runtime, isUseMultipleRangeRequest: false })
  }
  async getLatestVersion(): Promise<UpdateInfo> {
    const origin = `https://github.com/${this.trust.repository}/releases/latest/download/latest.yml`
    const signal = AbortSignal.timeout(15_000)
    const trusted = (url: URL): boolean => url.protocol === 'https:' && !url.port && releaseHosts.has(url.hostname)
    const [manifest, signature] = await Promise.all([
      readUpdateBytes(new URL(origin), manifestLimit, signal, trusted),
      readUpdateBytes(new URL(origin + '.sig'), 128, signal, trusted)
    ])
    return parseSignedManifest(manifest, signature.toString('ascii').trim(), this.trust.publicKey)
  }
  resolveFiles(updateInfo: UpdateInfo) {
    return updateInfo.files.map(info => ({
      info, url: new URL(`https://github.com/${this.trust.repository}/releases/download/v${updateInfo.version}/${encodeURIComponent(info.url)}`)
    }))
  }
}

/** Recheck the bytes on disk even when electron-updater serves a cached download. */
export async function verifyInstallerBytes(path: string, file: UpdateInfo['files'][number]): Promise<void> {
  const handle = await open(path, 'r')
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || Number(before.size) !== file.size) throw new Error('Die Grösse des Installers ist ungültig.')
    const hash = createHash('sha512')
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    const after = await handle.stat({ bigint: true })
    const current = await lstat(path, { bigint: true })
    if (hash.digest('base64') !== file.sha512 || after.ctimeNs !== before.ctimeNs || after.size !== before.size ||
        !current.isFile() || current.dev !== after.dev || current.ino !== after.ino ||
        current.ctimeNs !== after.ctimeNs || current.size !== after.size) {
      throw new Error('Die Prüfsumme des Installers ist ungültig.')
    }
  } finally { await handle.close() }
}
