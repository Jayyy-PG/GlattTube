import { resolve } from 'path'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  // Same aliases as the renderer build (electron.vite.config.ts), so renderer
  // stores/libs can be unit-tested.
  resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
  test: {
    clearMocks: false, // Preserve explicit per-test cleanup across Vitest5's default change.
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // *.native.test.ts need the real better-sqlite3 driver, which is compiled
    // for Electron's ABI — they run under Electron via scripts/run-native-tests.mjs.
    exclude: [...configDefaults.exclude, 'src/**/*.native.test.ts'],
    globals: false
  }
})
