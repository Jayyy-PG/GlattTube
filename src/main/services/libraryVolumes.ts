import { execFile } from 'child_process'
import { join, win32 } from 'path'
import type { LibraryVolume } from '../../shared/types'

export interface VolumeMetadata { DeviceID: string; VolumeName: string | null; Size: number | null }

/** Only group configured sources; never enumerate media or add a drive root. */
export function groupLibraryVolumes(roots: string[], metadata?: VolumeMetadata[]): LibraryVolume[] {
  const groups = new Map<string, LibraryVolume>()
  for (const root of roots) {
    if (!root || /[\x00-\x1f]/.test(root)) continue
    const path = root.replace(/\//g, '\\')
    const drive = /^[a-z]:\\/i.test(path) ? path.slice(0, 2).toUpperCase() : null
    const network = path.match(/^\\\\(?![?.]\\)([^\\]+)\\([^\\]+)(?:\\|$)/)
    if (!drive && !network) continue
    const id = drive ?? `\\\\${network![1]}\\${network![2]}`.toLowerCase()
    const key = id.toLowerCase()
    let group = groups.get(key)
    if (!group) {
      const info = metadata?.find(item => item.DeviceID.toUpperCase() === drive)
      group = { id, label: drive ? `${drive}${info?.VolumeName ? `  ${info.VolumeName}` : ''}` : id,
        kind: drive ? 'drive' : 'network', roots: [],
        available: drive && metadata ? !!info && typeof info.Size === 'number' && info.Size > 0 : null }
      groups.set(key, group)
    }
    if (!group.roots.some(item => win32.normalize(item).toLowerCase() === win32.normalize(root).toLowerCase())) group.roots.push(root)
  }
  return [...groups.values()]
}

let running: { key: string; result: Promise<VolumeMetadata[]> } | null = null
let cached: { key: string; until: number; value: VolumeMetadata[] | null } | null = null
let controller: AbortController | null = null
let stopping = false
export async function stopLibraryVolumeReads(): Promise<void> {
  stopping = true
  controller?.abort()
  await running?.result.catch(() => undefined)
}
/** One bounded, hidden metadata process. No shell interpolation of source paths. */
async function windowsVolumeMetadata(letters: string[]): Promise<VolumeMetadata[]> {
  if (stopping) throw new Error('Application is closing')
  if (process.platform !== 'win32') throw new Error('Windows volume metadata unavailable')
  const key = letters.slice().sort().join(',')
  if (cached?.key === key && cached.until > Date.now()) {
    if (cached.value === null) throw new Error('Volume metadata temporarily unavailable')
    return cached.value
  }
  if (running) {
    if (running.key === key) return running.result
    await running.result.catch(() => undefined)
    return windowsVolumeMetadata(letters)
  }
  if (letters.some(letter => !/^[A-Z]:$/.test(letter))) throw new Error('Invalid drive letter')
  const filter = letters.map(letter => `DeviceID='${letter}'`).join(' OR ')
  const command = `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); Get-CimInstance -ClassName Win32_LogicalDisk -Filter "${filter}" -OperationTimeoutSec 2 | Select-Object DeviceID,VolumeName,Size | ConvertTo-Json -Compress`
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  controller = new AbortController()
  const result = new Promise<VolumeMetadata[]>((resolve, reject) => {
    execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 4000, maxBuffer: 65536, encoding: 'utf8', signal: controller!.signal }, (error, stdout) => {
        if (error) return reject(error)
        try {
          const parsed: unknown = stdout.trim() ? JSON.parse(stdout.trim()) : []
          const rows = Array.isArray(parsed) ? parsed : [parsed]
          if (rows.some(row => !row || typeof row.DeviceID !== 'string' || !/^[A-Z]:$/i.test(row.DeviceID) ||
            (row.VolumeName !== null && typeof row.VolumeName !== 'string') || (row.Size !== null && typeof row.Size !== 'number'))) throw new Error('Invalid volume metadata')
          resolve(rows as VolumeMetadata[])
        } catch (error) { reject(error) }
      })
  })
  running = { key, result }
  try {
    const value = await result
    cached = { key, until: Date.now() + 30000, value }
    return value
  } catch (error) {
    cached = { key, until: Date.now() + 15000, value: null }
    throw error
  } finally { running = null; controller = null }
}

export async function readLibraryVolumes(roots: string[], query = windowsVolumeMetadata): Promise<LibraryVolume[]> {
  const groups = groupLibraryVolumes(roots)
  const letters = groups.filter(group => group.kind === 'drive').map(group => group.id)
  if (!letters.length) return groups
  try { return groupLibraryVolumes(roots, await query(letters)) } catch { return groups }
}
