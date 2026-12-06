import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { watchWorkbench } from './watch.mjs'

test('file events pick up atomic environment/state replacement and ignore generated output', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workbench-watch-'))
  for (const folder of ['api', '.git', 'scripts', 'apps/demo/dist']) {
    mkdirSync(join(root, folder), { recursive: true })
  }
  let releases = 0
  let environments = 0
  let guides = 0
  const errors = []
  const stop = watchWorkbench(root, join(root, '.git/tbox-local-release.json'), { release: () => releases++, guide: () => guides++, environment: () => environments++, error: (error) => errors.push(error) })
  t.after(() => {
    stop()
    rmSync(root, { recursive: true, force: true })
  })
  await setTimeout(100)
  writeFileSync(join(root, 'api/.env.tmp'), 'PORT=6868')
  renameSync(join(root, 'api/.env.tmp'), join(root, 'api/.env'))
  writeFileSync(join(root, '.git/tbox-local-release.json.tmp'), '{}')
  renameSync(join(root, '.git/tbox-local-release.json.tmp'), join(root, '.git/tbox-local-release.json'))
  writeFileSync(join(root, 'guide.tmp'), '# 操作单')
  renameSync(join(root, 'guide.tmp'), join(root, '更新与发布清单.md'))
  for (let tries = 0; tries < 100; tries++) {
    if (releases && environments && guides) {
      break
    }
    await setTimeout(20)
  }
  assert.ok(releases > 0)
  assert.ok(environments > 0)
  assert.ok(guides > 0)
  await setTimeout(100)
  const before = releases
  writeFileSync(join(root, 'apps/demo/dist/bundle.js'), 'ignored')
  await setTimeout(100)
  assert.equal(releases, before)
  assert.deepEqual(errors, [])
})
