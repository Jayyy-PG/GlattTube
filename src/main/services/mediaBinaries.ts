import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

/** Only provisioned, version-matched binaries. Never search cwd or PATH. */
export function resolveMediaBinary(name: 'ffmpeg' | 'ffprobe'): string | null {
  const file = app.isPackaged
    ? join(process.resourcesPath, 'bin', 'ffmpeg', name + '.exe')
    : join(app.getAppPath(), 'resources', 'bin', 'ffmpeg', name + '.exe')
  return existsSync(file) ? file : null
}

export function resolveMediaRunner(): string {
  const root=app.isPackaged?process.resourcesPath:join(app.getAppPath(),'resources')
  const file=join(root,'bin','media-runner.exe')
  if(!existsSync(file))throw new Error('Windows-Medienprozessschutz fehlt; npm run runtime:media-runner ausführen.')
  return file
}
