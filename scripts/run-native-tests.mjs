// Runs the *.native.test.ts suite under Electron's bundled Node, the only
// runtime that can load the Electron-ABI build of better-sqlite3.
// Usage: node scripts/run-native-tests.mjs [extra vitest args]
import { spawnSync } from 'child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// In plain Node, the `electron` package exports the path to its binary.
const electron = require('electron')
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')

const res = spawnSync(
  electron,
  [vitest, 'run', '--config', 'vitest.native.config.ts', ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
)
if (res.error) {
  console.error('[test:native] could not start Electron:', res.error.message)
  process.exit(1)
}
process.exit(res.status ?? 1)
