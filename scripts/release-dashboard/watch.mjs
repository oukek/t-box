import { existsSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'

/** Watch inputs, never build output or dependency trees. Rename events cover atomic saves. */
export function watchWorkbench(root, statePath, { release, environment, guide, error }) {
  const watchers = []
  function add(path, recursive, notify) {
    if (!existsSync(path)) {
      return
    }
    const watcher = watch(path, { recursive }, (_type, filename) => {
      const name = String(filename || '').replaceAll('\\', '/')
      if (/(?:^|\/)(?:node_modules|dist|build|target|\.cache|\.git)(?:\/|$)/.test(name)) {
        return
      }
      notify(name)
    })
    watcher.on('error', error)
    watchers.push(watcher)
  }
  add(root, false, (name) => {
    if (name === '更新与发布清单.md') {
      guide()
    }
    if (/\.(?:json|mjs|yaml|yml)$/.test(name)) {
      release()
    }
  })
  for (const folder of ['scripts', 'apps', 'packages', 'shared/src', 'api/src', 'app/src', 'admin/src', '.github']) {
    add(join(root, folder), true, release)
  }
  add(join(root, 'api'), false, (name) => {
    if (name === '.env' || name === '.env.example') {
      environment()
    }
    if (name === 'package.json') {
      release()
    }
  })
  add(dirname(statePath), false, (name) => {
    if (/^(?:tbox-local-release\.json|HEAD|index|packed-refs)/.test(name)) {
      release()
    }
  })
  add(join(dirname(statePath), 'refs'), true, release)
  return () => {
    for (const watcher of watchers) {
      watcher.close()
    }
  }
}
