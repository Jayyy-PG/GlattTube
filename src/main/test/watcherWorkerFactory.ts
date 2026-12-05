import { Worker, type WorkerOptions } from 'worker_threads'
import { buildSync } from 'esbuild'
import { app } from 'electron'
import { join, resolve } from 'path'
import { existsSync } from 'fs'

/** Vitest equivalent of electron-vite's ?nodeWorker loader, using the real worker. */
export default function createWorker(options?: WorkerOptions): Worker {
  const outfile = join(app.getPath('userData'), 'watcher-worker.cjs')
  if (!existsSync(outfile)) buildSync({ entryPoints: [resolve('src/main/services/watcherWorker.ts')], outfile, bundle: true, platform: 'node', format: 'cjs' })
  return new Worker(outfile, options)
}
