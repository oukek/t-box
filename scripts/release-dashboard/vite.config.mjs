import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { workspaceSources } from '../vite-workspace.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const vue = require('@vitejs/plugin-vue').default

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: false,
  resolve: { alias: { vue: require.resolve('vue/dist/vue.runtime.esm-bundler.js') } },
  plugins: [workspaceSources(), vue()],
  build: { outDir: fileURLToPath(new URL('../../node_modules/.cache/tbox-workbench/ui', import.meta.url)), emptyOutDir: true, target: 'es2022' },
}
