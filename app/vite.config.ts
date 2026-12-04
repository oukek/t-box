import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import navigationConfig from '../capacitor/navigation.config.json' with { type: 'json' }
import { parseSystemVersion } from '../packages/app-contracts/src/system-version.ts'
import releaseVersions from '../release-versions.json' with { type: 'json' }
import { developmentApplicationStatus } from '../scripts/vite-development-apps.mjs'
import { localApplicationDeclarations } from '../scripts/vite-local-applications.mjs'
import { verifiedOffline } from '../scripts/vite-offline.mjs'
import { workspaceSources } from '../scripts/vite-workspace.mjs'

const version = process.env.TBOX_UI_VERSION ?? releaseVersions.ui
parseSystemVersion(version)

const shellRelease = process.env.TBOX_WEB_BUILD_ID ?? randomUUID()
if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(shellRelease)) {
  throw new Error('Invalid web build ID')
}

export default defineConfig(({ mode }) => ({
  plugins: [mode === 'desktop' && {
    name: 'desktop-ui-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'desktop-ui-version.json', source: JSON.stringify({ version, build: shellRelease }) })
    },
  }, workspaceSources(), vue(), mode !== 'desktop' && verifiedOffline({ shellRelease, uiVersion: version }), developmentApplicationStatus(fileURLToPath(new URL('..', import.meta.url))), localApplicationDeclarations(fileURLToPath(new URL('..', import.meta.url)))],
  define: { __TBOX_UNIVERSAL_LINK_ORIGIN__: JSON.stringify(navigationConfig.universalLinkOrigin), __WEB_BUILD_ID__: JSON.stringify(shellRelease), __APP_VERSION__: JSON.stringify(version) },
  server: {
    fs: {
      deny: [
        '**/.env',
        '**/.env.*',
        '**/*.{crt,pem}',
        '**/.git/**',
        '**/.secrets/**',
      ],
    },
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: process.env.TBOX_DEV_API_ORIGIN || 'http://127.0.0.1:6868', ws: true } },
  },
  build: {
    rollupOptions: { input: mode === 'desktop' ? 'index.html' : ['index.html', 'open.html'] },
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
}))
