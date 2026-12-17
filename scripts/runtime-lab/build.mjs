import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { build } = await import(createRequire(new URL('../../app/package.json', import.meta.url)).resolve('vite'))
const out = process.argv[2]
const ids = ['calculator', 'converter']
const packages = {}
function read(path) {
  return readFileSync(path, 'utf8')
}
function inline(dir, name) {
  const path = dir + '/assets/'
  const files = readdirSync(path)
  const source = (ext) => read(path + files.find((f) => f.startsWith('index-') && f.endsWith(ext)))
  const page = '<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + source('.css') + '</style><div id="app"></div><script type="module">' + source('.js').replaceAll('</script>', '<\\/script>') + '</script>'
  writeFileSync(out + '/' + name + '.html', page)
}
for (const id of ids) {
  const root = process.cwd() + '/apps/' + id + '/web'
  const outDir = out + '/' + id
  await build({ root, plugins: [{ name: 'lab-client', enforce: 'pre', transform(code, file) {
    if (file === root + '/src/main.ts') {
      return code.replace('connection.ready(', read(new URL('./client.txt', import.meta.url)) + '\nconnection.ready(')
    }
  } }], build: { outDir, emptyOutDir: true } })
  inline(outDir, id)
  const paths = ['index.html', 'tbox-offline.js', ...readdirSync(outDir + '/assets').map((f) => 'assets/' + f)]
  packages[id] = Object.fromEntries(paths.map((p) => [p, readFileSync(outDir + '/' + p).toString('base64')]))
}
const catalog = JSON.parse(read('capacitor/www/tbox-bundled-applications.json')).applications.filter((r) => ids.includes(r.appId))
const root = process.cwd() + '/app'
const outDir = out + '/host'
await build({ root, mode: 'desktop', plugins: [{ name: 'lab-host', enforce: 'pre', transform(_, file) {
  if (file === root + '/src/main.ts') {
    return read(new URL('./host.txt', import.meta.url)).replace('QA_CATALOG', JSON.stringify(catalog)).replace('QA_PACKAGES', JSON.stringify(packages))
  }
} }], build: { outDir, emptyOutDir: true, rollupOptions: { input: root + '/index.html', output: { codeSplitting: false } } } })
inline(outDir, 'index')
