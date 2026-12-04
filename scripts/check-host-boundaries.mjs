import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
async function files(dir) {
  const result = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist'].includes(entry.name)) {
      continue
    }
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...await files(path))
    } else if (/\.(?:ts|vue)$/.test(entry.name)) {
      result.push(path)
    }
  }
  return result
}
const errors = []
const tables = new Set()
for (const app of await readdir(resolve(root, 'apps'))) {
  const server = resolve(root, 'apps', app, 'server/src')
  let sources
  try {
    sources = await files(server)
  } catch {
    continue
  }
  if (app !== 'images') {
    const index = await readFile(resolve(server, 'index.ts'), 'utf8')
    if (!index.includes('export { accountLifecycle } from \'./account-lifecycle.js\'')) {
      errors.push(`${app}: explicit account lifecycle declaration required`)
    }
    const registry = await readFile(resolve(root, 'api/src/applications/account-lifecycle.ts'), 'utf8')
    if (!registry.includes(`from '@t-box/${app}-server'`)) {
      errors.push(`${app}: account lifecycle registration required, including uninstalled applications`)
    }
  }
  for (const file of sources) {
    const source = await readFile(file, 'utf8')
    for (const match of source.matchAll(/(?:tableName:\s*['"]|CREATE TABLE\s+)([a-z][a-z0-9_]+)/g)) {
      tables.add(match[1])
    }
  }
}
for (const file of await files(resolve(root, 'api/src'))) {
  const name = relative(root, file)
  const source = await readFile(file, 'utf8')
  // Entity composition is the only host layer allowed to register application entity definitions.
  if (name !== 'api/src/db/entities.ts' && /from\s+['"]@t-box\/[\w-]+-server\/[^'"]*(?:entities|entity)['"]/.test(source)) {
    errors.push(`${name}: import application public services, not application entities`)
  }
  if (name.startsWith('api/src/identity/') && /from\s+['"]@t-box\/[\w-]+-server[/'"]/.test(source)) {
    errors.push(`${name}: identity must dispatch generic account lifecycle events`)
  }
  for (const match of source.matchAll(/(?:\.(?:from|into|update)\(\s*['"]|\b(?:FROM|JOIN|UPDATE|INTO)\s+)([a-z][a-z0-9_]+)/g)) {
    if (tables.has(match[1])) {
      errors.push(`${name}: direct access to application table ${match[1]}`)
    }
  }
}
// Keep app-ID business branching out of generic runtime code. Trusted static composition stays in applications/.
for (const file of await files(resolve(root, 'app/src/core/app-runtime'))) {
  const source = await readFile(file, 'utf8')
  if (/appId\s*===\s*['"](?:moments|shop-tools|ledger|calendar|time|todo|notes|baby-diary)['"]/.test(source)) {
    errors.push(`${relative(root, file)}: app-specific runtime policy must be declared by the trusted application adapter`)
  }
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log('Host/application data ownership and lifecycle registrations verified.')
}
