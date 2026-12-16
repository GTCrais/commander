import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

// Entry points follow electron-vite's defaults: src/main, src/preload, src/renderer/index.html.
// Dependencies of the main process (node-pty) stay external and load from node_modules.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [vue()]
  }
})
