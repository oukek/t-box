import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { verifiedOffline } from '../../../scripts/vite-offline.mjs'
import { workspaceSources } from '../../../scripts/vite-workspace.mjs'

export default defineConfig({
  plugins: [workspaceSources(), vue(), verifiedOffline({ application: true })],
  base: './',
  // Limit parallel entry requests in background WebViews. Feature panels remain lazy.
  build: { modulePreload: false, cssCodeSplit: false },
  server: {
    fs: {
      deny: ['**/.env', '**/.env.*', '**/*.{pem,key}', '**/.secrets/**'],
    },
  },
})
