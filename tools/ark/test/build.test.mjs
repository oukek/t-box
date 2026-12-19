import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { build, bump, pack } from '../src/build.mjs'
import { languageOf } from '../src/compiler.mjs'
import { json, readJSON } from '../src/io.mjs'
import { manifest, nextVersion, validateManifest } from '../src/manifest.mjs'
import { create } from '../src/scaffold.mjs'

function workspace(t, name = 'my-plugin') {
  const root = mkdtempSync(join(tmpdir(), 'ark-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, name)
}

const templates = [
  ['js', 'javascript', 'main.js', 'sdk/ark.d.ts', 'jsconfig.json'],
  ['ts', 'typescript', 'main.ts', 'sdk/ark.d.ts', 'tsconfig.json'],
  ['py', 'python', 'main.py', 'sdk/ark.pyi'],
  ['rs', 'rust', 'src/lib.rs', 'sdk/ark-launcher/src/lib.rs'],
]
for (const [lang, language, source, sdk, config] of templates) {
  test(`${language} scaffold includes its own SDK and runnable test cases`, (t) => {
    const folder = workspace(t, 'My Plugin')
    const created = create(folder, { lang })
    assert.deepEqual(manifest(folder), created)
    assert.equal(created.id, 'local.my-plugin')
    assert.equal(created.keyword, 'my-plugin')
    assert.equal(languageOf(folder, created), language)
    assert.equal(created.runtime, lang === 'rs' ? 'wasm' : 'javascript')
    assert.equal(created.entry, lang === 'rs' ? 'main.wasm' : 'main.js')
    assert.ok(statSync(join(folder, source)).size)
    assert.ok(statSync(join(folder, sdk)).size)
    assert.equal(existsSync(join(folder, 'target')), false)
    const cases = readJSON(join(folder, 'ark-tests.json'))
    assert.ok(cases.some((item) => item.steps.some((step) => step.expect?.['effect.type'] === 'copy')))
    assert.ok(cases.some((item) => item.steps.some((step) => step.expectError === 'permission')))
    if (config) {
      const { compilerOptions, files } = readJSON(join(folder, config))
      assert.equal(compilerOptions.strict, true)
      assert.ok(files.includes(sdk) && files.includes(source))
    }
    assert.throws(() => create(folder, { lang }), /已存在/)
    assert.deepEqual(manifest(folder), created)
  })
}

test('default template is TypeScript and non-ASCII folder names can supply an ID', (t) => {
  const folder = workspace(t, '方舟')
  assert.throws(() => create(folder, { lang: 'ruby' }), /--lang/)
  assert.throws(() => create(folder, {}), /--id/)
  assert.equal(existsSync(folder), false)
  const created = create(folder, { id: 'local.greeting', keyword: '你好' })
  assert.equal(created.keyword, '你好')
  assert.equal(languageOf(folder, created), 'typescript')
})

test('manifest confines assets to the plugin root and pairs network access with explicit domains', (t) => {
  const base = create(workspace(t), {})
  const network = { permissions: ['network.get'], domains: ['news.example.com'] }
  const valid = { ...base, ...network, ui: 'news.html', aliases: ['新闻'], frontmost: ['com.apple.Safari'] }
  assert.deepEqual(validateManifest(valid), valid)
  for (const change of [
    { entry: '../main.js' },
    { entry: '/main.js' },
    { entry: '.hidden.js' },
    { entry: 'main.wasm' },
    { ui: 'ui/main.html' },
    { ui: '..\\main.html' },
    { ui: 'ui.js' },
    { id: '../escape' },
    { aliases: [base.keyword.toUpperCase()] },
    { aliases: ['two words'] },
    { permissions: ['unknown'] },
    { permissions: ['file.read', 'file.read'] },
    { permissions: ['network.get'] },
    { domains: ['example.com'] },
    ...['*.example.com', 'localhost', 'api.local', '127.0.0.1', 'https://example.com', 'example.com:1234']
      .map((domain) => ({ ...network, domains: [domain] })),
  ]) {
    assert.throws(() => validateManifest({ ...base, ...change }), Error, JSON.stringify(change))
  }
})

for (const lang of ['js', 'ts']) {
  test(`${lang} builds strictly, preserves the last good revision on failure, and retries cleanly`, async (t) => {
    const folder = workspace(t)
    create(folder, { lang })
    const entry = join(folder, 'main.' + lang)
    const original = readFileSync(entry, 'utf8')
    const target = join(folder, 'target')
    const failure = join(target, '.ark-build-error')
    const first = await build(folder)
    const compiled = join(first.output, 'main.js')
    const revision = join(first.output, '.ark-reload')
    const before = readFileSync(revision, 'utf8')
    assert.ok(before)
    assert.equal(statSync(compiled).mode & 0o077, 0)
    assert.match(first.code.toString(), /export function search\(/)
    assert.doesNotMatch(first.code.toString(), /sourceMappingURL|: Ark\.Context/)
    if (lang === 'ts') {
      assert.deepEqual(first.map.sources, ['main.ts'])
    } else {
      assert.equal(first.code.toString(), original)
    }
    writeFileSync(entry, 'export function search(query) { return { view: ark.text(query) } }')
    await assert.rejects(build(folder), /TS7006/)
    assert.match(readFileSync(failure, 'utf8'), /TS7006/)
    assert.deepEqual(readFileSync(compiled), first.code)
    assert.equal(readFileSync(revision, 'utf8'), before)
    assert.deepEqual(readdirSync(target).sort(), ['.ark-build-error', 'plugin'])
    writeFileSync(entry, original + '\nexport const revision = 2\n')
    await build(folder)
    assert.match(readFileSync(compiled, 'utf8'), /revision = 2/)
    assert.notEqual(readFileSync(revision, 'utf8'), before)
    assert.deepEqual(readdirSync(target), ['plugin'])
  })
}

test('compiler rejects ambiguous sources, invalid SDK arguments, and external dependencies', async (t) => {
  const folder = workspace(t)
  create(folder, {})
  const input = join(folder, 'main.ts')
  for (const source of [
    'import x from "x"',
    'export { search } from "x"',
    'export function search() { return import("x") }',
  ]) {
    writeFileSync(input, source)
    await assert.rejects(build(folder), /import|模块加载器/)
  }
  writeFileSync(input, 'export function search() { return { view: ark.text("hi", "invalid-style") } }')
  await assert.rejects(build(folder), /TS2345/)
  writeFileSync(join(folder, 'main.js'), 'export function search() {}')
  await assert.rejects(build(folder), /一个入口/)
})

test('handler exports require a callable runtime value and allow local aliases', async (t) => {
  const folder = workspace(t)
  create(folder, {})
  const input = join(folder, 'main.ts')
  for (const source of [
    'export function missing() {}',
    'export const search = 1',
    'export type search = string',
    'function handler() {}; export type { handler as search }',
    'export declare function search(): Ark.Panel',
    'export declare const search: Ark.Search',
  ]) {
    writeFileSync(input, source)
    await assert.rejects(build(folder), /search/, source)
  }
  writeFileSync(input, 'export function search() {}; export const onAction = 1')
  await assert.rejects(build(folder), /onAction/)
  writeFileSync(input, 'function handler() {}; export { handler as search, handler as onAction }')
  assert.match((await build(folder)).code.toString(), /handler as search/)
})

test('editing the manifest during compilation cannot publish a mixed revision', async (t) => {
  const folder = workspace(t)
  const created = create(folder, {})
  const pending = build(folder)
  const changed = { ...created, version: '1.0.1' }
  writeFileSync(join(folder, 'plugin.json'), json(changed))
  await assert.rejects(pending, /清单已变化/)
  assert.equal(existsSync(join(folder, 'target/plugin')), false)
  const retry = await build(folder)
  assert.deepEqual(retry.manifest, changed)
  assert.deepEqual(manifest(retry.output), changed)
})

test('only a stale build lock can be reclaimed', async (t) => {
  const folder = workspace(t)
  create(folder, {})
  const target = join(folder, 'target')
  mkdirSync(target)
  const marker = join(target, '.ark-building')
  for (const owner of [String(process.pid), 'not-a-pid']) {
    writeFileSync(marker, owner)
    await assert.rejects(build(folder), /已有构建任务|无效的构建标记/)
    assert.equal(readFileSync(marker, 'utf8'), owner)
  }
  const exited = spawnSync(process.execPath, ['-e', ''])
  assert.equal(exited.status, 0)
  writeFileSync(marker, String(exited.pid))
  await build(folder)
  assert.equal(existsSync(marker), false)
})

test('input files and build directories cannot be redirected by symlinks', async (t) => {
  const folder = workspace(t)
  const created = create(folder, { lang: 'js' })
  writeFileSync(join(folder, 'plugin.json'), json({ ...created, ui: 'view.html' }))
  writeFileSync(join(folder, 'view.html'), '<p>预览</p>')
  for (const file of ['plugin.json', 'main.js', 'view.html']) {
    const path = join(folder, file)
    const outside = join(folder, '..', file)
    renameSync(path, outside)
    symlinkSync(outside, path)
    await assert.rejects(build(folder), /ELOOP|符号链接/)
    rmSync(path)
    renameSync(outside, path)
  }
  const elsewhere = join(folder, '../elsewhere')
  mkdirSync(elsewhere)
  for (const path of [join(folder, 'target/plugin'), join(folder, 'target')]) {
    rmSync(path, { force: true, recursive: true })
    symlinkSync(elsewhere, path, 'dir')
    await assert.rejects(build(folder), /符号链接/)
    assert.deepEqual(readdirSync(elsewhere), [])
  }
})

test('invalid UTF-8, oversized assets and empty files never become published assets', async (t) => {
  const folder = workspace(t)
  const created = create(folder, { lang: 'js' })
  const input = join(folder, 'main.js')
  const original = readFileSync(input)
  for (const content of [Buffer.from([0xFF]), Buffer.alloc(0), Buffer.alloc(4194305)]) {
    writeFileSync(input, content)
    await assert.rejects(build(folder), /utf-8|非空文件/i)
  }
  writeFileSync(input, original)
  writeFileSync(join(folder, 'plugin.json'), json({ ...created, ui: 'view.html' }))
  writeFileSync(join(folder, 'view.html'), Buffer.alloc(98305))
  await assert.rejects(build(folder), /98304/)
  assert.equal(existsSync(join(folder, 'target/plugin')), false)
})

test('a binary plugin must provide the launcher ABI without any Wasm imports', async (t) => {
  const folder = workspace(t)
  const created = create(folder, {})
  writeFileSync(join(folder, 'plugin.json'), json({ ...created, runtime: 'wasm', entry: 'app.wasm' }))
  const path = join(folder, 'app.wasm')
  // Empty module, then a module importing a single function from module "e".
  const header = '0061736d01000000'
  writeFileSync(path, Buffer.from(header, 'hex'))
  await assert.rejects(build(folder), /memory/)
  writeFileSync(path, Buffer.from(header + '010401600000020701016501660000', 'hex'))
  await assert.rejects(build(folder), /无导入|WASI/)
})

test('version changes increase monotonically and rejected updates preserve the manifest', (t) => {
  const folder = workspace(t)
  const created = create(folder, {})
  assert.equal(bump(folder), '1.0.0')
  assert.equal(bump(folder, 'patch'), '1.0.1')
  assert.equal(bump(folder, 'minor'), '1.1.0')
  assert.equal(bump(folder, 'major'), '2.0.0')
  assert.equal(bump(folder, '2.10.0'), '2.10.0')
  for (const change of ['2.9.99', '2.10.0', '1.11.99', '3.0', '3.0.0-beta']) {
    assert.throws(() => bump(folder, change), /版本/)
  }
  assert.throws(() => nextVersion('1.0.999999', 'patch'), /6 位/)
  assert.deepEqual(manifest(folder), { ...created, version: '2.10.0' })
})

test('ZIPs are reproducible, contain only declared assets, and protect an existing version', {
  skip: !existsSync('/usr/bin/zip') && 'zip is not installed',
}, async (t) => {
  const folder = workspace(t)
  const created = create(folder, {})
  const html = join(folder, 'view.html')
  writeFileSync(join(folder, 'plugin.json'), json({ ...created, ui: 'view.html' }))
  writeFileSync(html, '<p>第一版</p>')
  writeFileSync(join(folder, '.env'), 'not for release')
  const first = await build(folder)
  writeFileSync(join(first.output, 'stale.js'), 'leftover')
  const archive = pack(first, false)
  const original = readFileSync(archive)
  const prefix = created.id + '-' + created.version + '/'
  const expected = ['plugin.json', 'main.js', 'view.html']
  assert.deepEqual([...first.files.keys()].sort(), expected.toSorted())
  if (existsSync('/usr/bin/unzip')) {
    const list = execFileSync('/usr/bin/unzip', ['-Z1', archive], { encoding: 'utf8' })
    assert.deepEqual(list.trim().split('\n').sort(), expected.map((name) => prefix + name).sort())
  }
  assert.equal(pack(await build(folder), false), archive)
  assert.deepEqual(readFileSync(archive), original)
  writeFileSync(html, '<p>第二版</p>')
  const changed = await build(folder)
  assert.throws(() => pack(changed, false), /同版本/)
  assert.deepEqual(readFileSync(archive), original)
  pack(changed, true)
  assert.notDeepEqual(readFileSync(archive), original)
  assert.deepEqual(readdirSync(join(folder, 'target/packages')), [created.id + '-' + created.version + '.zip'])
})
