import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

/**
 * Integration tests against the REAL better-sqlite3 driver. Only runnable under
 * Electron's Node runtime (the driver is built for Electron's ABI) — start them
 * with `npm run test:native`, never with plain `vitest`.
 *
 * Every test gets a disposable userData directory under the OS temp dir (see
 * nativeSetup.ts); nothing here may ever touch the real %APPDATA%\glatttube.
 */
export default defineConfig({
  plugins: [{ name: 'test-node-worker', enforce: 'pre', resolveId(id) {
    if (id.endsWith('watcherWorker?nodeWorker')) return resolve('src/main/test/watcherWorkerFactory.ts')
  } }],
  resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
  test: {
    clearMocks: false,
    environment: 'node',
    include: ['src/**/*.native.test.ts'],
    setupFiles: ['src/main/test/nativeSetup.ts'],
    globals: false,
    testTimeout: 30000, // Windows identity-bound filesystem calls include native helper startup.
    // DB files are per-test-file temp dirs, but the profile session and config
    // cache are module singletons — keep files isolated and sequential.
    fileParallelism: false
  }
})
