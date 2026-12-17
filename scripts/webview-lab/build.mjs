import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { build } = await import(createRequire(new URL('../../app/package.json', import.meta.url)).resolve('vite'))

// Test-only local fixture. Build both application entry points from the checkout.
for (const id of ['calculator', 'converter']) {
  const root = process.cwd() + '/apps/' + id + '/web'
  const outDir = process.argv[2] + '/' + id
  await build({ root, build: { outDir, emptyOutDir: true } })
  const assets = outDir + '/assets/'
  const read = (suffix) => readFileSync(assets + readdirSync(assets).find((f) => f.startsWith('index-') && f.endsWith(suffix)), 'utf8')
  const html = '<meta name="viewport" content="width=device-width,initial-scale=1"><style>' + read('.css') + '</style><div id="app"></div><script type="module">' + read('.js').replaceAll('</script>', '<\\/script>') + '</script>'
  writeFileSync(process.argv[2] + '/' + id + '.html', html)
}
