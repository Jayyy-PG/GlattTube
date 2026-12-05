import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { applyProductionCsp } from './src/main/services/windowSecurity'
import inventory from './scripts/build-inventory.cjs'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin(), inventory.inventoryPlugin()] },
  preload: { plugins: [externalizeDepsPlugin(), inventory.inventoryPlugin()] },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
    plugins: [react(), { name: 'production-content-security-policy', apply: 'build', transformIndexHtml: applyProductionCsp }, inventory.inventoryPlugin()]
  }
})
