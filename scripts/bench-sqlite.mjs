// Runs scripts/bench-sqlite.ts under Electron's bundled Node (the only runtime
// that can load the Electron-ABI build of better-sqlite3) via vite-node.
import { spawnSync } from 'child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const res = spawnSync(
  require('electron'),
  [require.resolve('vite-node/cli'), join(root, 'scripts', 'bench-sqlite.ts')],
  { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
)
if (res.error) {
  console.error('[bench:sqlite] could not start Electron:', res.error.message)
  process.exit(1)
}
process.exit(res.status ?? 1)
