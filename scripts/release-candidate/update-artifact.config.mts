import { defineConfig } from 'vitest/config'
export default defineConfig({ test: {
  environment: 'node', include: ['scripts/release-candidate/update-artifact.test.ts'], testTimeout: 60_000
} })
