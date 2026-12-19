import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { build } from './build.mjs'
import { manifest } from './manifest.mjs'
import { preview } from './preview.mjs'

function fingerprint(folder) {
  const items = []
  function scan(root) {
    for (const file of readdirSync(root, { withFileTypes: true })) {
      const name = file.name
      const path = join(root, name)
      if (file.isDirectory() && !['target', 'node_modules', '.git', '.venv', '__pycache__'].includes(name)) {
        scan(path)
      } else if (file.isFile() && (/\.(?:rs|toml|pyi?|ts|js|html)$/.test(name) || ['Cargo.lock', 'plugin.json'].includes(name))) {
        const stat = statSync(path, { throwIfNoEntry: false })
        items.push([path, stat?.ino, stat?.mtimeMs, stat?.size])
      }
    }
  }
  scan(folder)
  return JSON.stringify(items)
}

export async function develop(folder, options, report) {
  // Refuse to recursively watch an unrelated directory on a mistyped command.
  if (!statSync(join(folder, 'plugin.json'), { throwIfNoEntry: false })?.isFile()) {
    manifest(folder)
  }
  const rebuild = async () => {
    const result = await build(folder)
    report({ output: result.output, version: result.manifest.version })
    if (options.query !== undefined) {
      report(preview(result, options))
    }
  }
  if (options.once) {
    await rebuild()
    return
  }
  let applied
  let observed
  for (;;) {
    const stamp = fingerprint(folder)
    if (applied === undefined || (stamp !== applied && stamp === observed)) {
      applied = stamp
      try {
        await rebuild()
      } catch (error) {
        report({ error: error.message, trace: error.trace })
      }
    }
    observed = stamp
    await pause(220)
  }
}
