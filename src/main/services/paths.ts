import { app } from 'electron'
import { join } from 'path'
import { mkdirSync } from 'fs'

const userData = (): string => app.getPath('userData')

export const paths = {
  /** @deprecated use dbFileForProfile — kept as the default profile's fixed filename. */
  dbFile: (): string => join(userData(), 'glatttube.db'),
  /** Absolute path for a profile's database file (dbFile is always app-generated). */
  dbFileForProfile: (dbFile: string): string => join(userData(), dbFile),
  configFile: (): string => join(userData(), 'glatttube-config.json'),
  casinoFile: (): string => join(userData(), 'glatt-casino.json'),
  thumbsDirPath: (): string => join(userData(), 'thumbnails'),
  thumbsDir: (): string => {
    const dir = join(userData(), 'thumbnails')
    mkdirSync(dir, { recursive: true })
    return dir
  },
  coversDir: (): string => {
    const dir = join(userData(), 'covers')
    mkdirSync(dir, { recursive: true })
    return dir
  }
}
