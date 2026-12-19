import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { readBuilt } from '../src/build.mjs'
import { repo, tools } from '../src/io.mjs'
import { Simulation } from '../src/preview.mjs'

const cli = join(tools, 'cli.mjs')
function command(args, ok = true) {
  const result = spawnSync(process.execPath, [cli, ...args, '--json'], { encoding: 'utf8', timeout: 300000 })
  assert.equal(result.status, ok ? 0 : 1, result.stderr + result.stdout)
  return JSON.parse(result.stdout)
}
function project(t, lang) {
  const root = mkdtempSync(join(tmpdir(), 'ark-integration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'plugin')
  command(['create', path, '--lang', lang])
  return path
}

for (const lang of ['js', 'ts', 'python', 'rust']) {
  test(lang + ' · scaffold, callback, permission denial and distribution on real macOS worker', (t) => {
    const folder = project(t, lang)
    const tests = command(['test', folder])
    assert.equal(tests.length, 2)
    assert.ok(tests.every((item) => item.ok))
    const { archive, output } = command(['pack', folder])
    const extracted = join(folder, 'target/extracted')
    assert.equal(spawnSync('/usr/bin/unzip', ['-q', archive, '-d', extracted]).status, 0)
    const args = ['preview', '--built', join(extracted, 'local.plugin-1.0.0'), '--query', 'Hi方舟']
    const { traces, result } = command(args)
    assert.equal(result.actions[0].value, lang === 'rust' ? '4' : 'Hi方舟')
    assert.ok(traces[0].logs.length)
    assert.equal(command([...args, '--action', 'copy'], false).error, 'permission')
    const effect = command([...args, '--action', 'copy', '--grant', 'clipboard.write']).result.effect
    assert.equal(effect.value, result.actions[0].value)
    if (lang !== 'rust') {
      const built = args.slice(0, 3)
      const empty = command([...built, '--query', '']).result
      assert.equal(empty.primary, 'upper')
      assert.ok(!empty.actions.some((item) => item.type === 'copy'))
      const exact = command([...built, '--query', '🍎'.repeat(2048)]).result
      assert.equal(exact.view.children[0].kind, 'field')
      const long = '方舟🍎'.repeat(1365) + 'a'
      const transformed = command([...built, '--query', long, '--action', 'upper']).result
      assert.equal(transformed.view.children[0].kind, 'text')
      assert.equal(transformed.actions[0].value, long.toUpperCase())
      const copied = command([...built, '--query', long, '--action', 'copy', '--grant', 'clipboard.write']).result
      assert.equal(copied.effect.value, long)
    }
    assert.equal(existsSync(join(output, 'target')), false)
  })
}

test('file callbacks keep the selected text intact across edits and copies, without touching disk', () => {
  const plugin = readBuilt(join(repo, 'examples/macos-launcher/text-kit'))
  const session = new Simulation(plugin, { permissions: ['file.read', 'clipboard.write'] })
  session.render()
  const data = '方🍎a'.repeat(4096)
  assert.equal(session.step({ action: 'read', data }).actions[0].value, data)
  session.step({ action: 'upper' })
  assert.equal(session.step({ action: 'copy' }).effect.value, data.toUpperCase())
})

test('a built HTML preview renders the effective template with current state and escaped input', () => {
  const card = join(repo, 'examples/macos-launcher/web-card')
  const args = ['preview', '--built', card, '--query', '<img src=x>']
  const first = command(args).result
  assert.match(first.renderedHTML, /class="card blue"/)
  assert.ok(first.renderedHTML.includes('<h1>&lt;img src=x&gt;</h1>'))
  assert.match(command([...args, '--action', 'switch']).result.renderedHTML, /class="card green"/)
})

test('JS exception maps to TypeScript source and preserves logs', (t) => {
  const folder = project(t, 'ts')
  writeFileSync(join(folder, 'main.ts'), 'type Value = string\nexport function search(query: Value): Ark.Panel {\n  console.warn("warning")\n  throw new Error("crash")\n}\n')
  const error = command(['preview', folder], false)
  assert.match(error.message, /main\.ts:4:/)
  assert.equal(error.trace.logs[0].message, 'warning')
})

test('live watcher keeps the last successful artifact and resumes after correcting a type error', async (t) => {
  const folder = project(t, 'ts')
  const path = join(folder, 'main.ts')
  const source = readFileSync(path, 'utf8')
  const proc = spawn(process.execPath, [cli, 'dev', folder, '--query', 'Hello', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  proc.stdout.on('data', (data) => {
    log += data
  })
  proc.stderr.on('data', (data) => {
    log += data
  })
  const until = async (check) => {
    for (let n = 0; n < 150; n++) {
      if (check()) {
        return
      }
      await pause(100)
    }
    assert.fail(log)
  }
  const revision = () => readFileSync(join(folder, 'target/plugin/.ark-reload'), 'utf8')
  const failed = () => existsSync(join(folder, 'target/.ark-build-error'))
  try {
    await until(() => log.includes('"value":"Hello"'))
    const prior = revision()
    writeFileSync(path, 'export const search: string = 3\n')
    await until(failed)
    assert.equal(revision(), prior)
    writeFileSync(path, source.replace('?? query', '?? query + "!"'))
    await until(() => log.includes('"value":"Hello!"'))
    assert.equal(failed(), false)
    assert.notEqual(revision(), prior)
    assert.ok(log.includes('TS2322'))
    const stable = revision()
    await pause(700)
    assert.equal(revision(), stable)
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) {
      const done = once(proc, 'exit')
      proc.kill()
      await done
    }
  }
})
