import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { packageSkill } from '../package-skill.mjs'
import { readJSON } from '../src/io.mjs'

test('the portable skill works from another directory without the host repository', {
  skip: !['zip', 'unzip'].every((name) => existsSync('/usr/bin/' + name)) && 'Requires zip and unzip',
}, (t) => {
  const base = mkdtempSync(join(tmpdir(), 'ark-skill-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const output = join(base, '安装包')
  const file = packageSkill(output)
  const original = readFileSync(file)
  assert.deepEqual(readFileSync(packageSkill(output)), original)
  const directory = join(base, '独立 工具')
  execFileSync('/usr/bin/unzip', ['-q', file, '-d', directory])
  const skill = join(directory, 'ark-launcher-plugin')
  const link = join(base, 'skill-link')
  symlinkSync(skill, link, 'dir')
  const env = { ...process.env, ARK_HOME: '', ARK_LAUNCHER_WORKER: join(base, 'absent') }
  const tool = (...args) => JSON.parse(execFileSync(join(link, 'scripts/ark'), [...args, '--json'], { cwd: base, env, encoding: 'utf8' }))
  const project = tool('create', 'my-demo', '--keyword', '测试').folder
  assert.equal(readJSON(join(project, 'plugin.json')).keyword, '测试')
  const result = tool('build', 'my-demo')
  assert.ok(readFileSync(join(result.output, 'main.js'), 'utf8').includes('export function search'))
  assert.ok(existsSync(tool('pack', 'my-demo').archive))
  const paths = execFileSync('/usr/bin/unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n')
  assert.ok(paths.every((path) => path.startsWith('ark-launcher-plugin/')))
  assert.ok(paths.every((path) => !/(?:^|\/)(?:\.env[^/]*|target|output|\.git|tbox-desktop|\.ark-[^/]+)(?:\/|$)/.test(path)))
  for (const path of ['SKILL.md', 'agents/openai.yaml', 'node_modules/typescript/LICENSE.txt', 'node_modules/typescript/ThirdPartyNoticeText.txt', 'tools/ark/sdk/python/ark.pyi', 'tools/ark/templates/rust/Cargo.lock']) {
    assert.ok(existsSync(join(skill, path)), path)
  }
})
