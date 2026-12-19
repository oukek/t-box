import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { json, tools } from './io.mjs'
import { ensure, validateManifest } from './manifest.mjs'

const names = new Map(Object.entries({
  js: 'javascript',
  javascript: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  py: 'python',
  python: 'python',
  rs: 'rust',
  rust: 'rust',
}))

export function create(folder, options) {
  const language = names.get(options.lang ?? 'typescript')
  ensure(language, '--lang 可选 js、ts、python、rust')
  ensure(!existsSync(folder), '目标目录已存在，创建操作不会覆盖它')
  const rust = language === 'rust'
  const slug = basename(folder).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 55)
  ensure(slug || options.id, '中文目录名请用 --id 指定插件 ID，例如 local.greeting')
  const m = validateManifest({
    id: options.id ?? ('local.' + slug),
    name: options.name ?? basename(folder),
    version: '1.0.0',
    keyword: options.keyword ?? (slug || basename(folder)).slice(0, 24),
    runtime: rust ? 'wasm' : 'javascript',
    entry: rust ? 'main.wasm' : 'main.js',
    permissions: ['clipboard.write'],
  })
  const template = join(tools, 'templates', language)
  const parent = dirname(folder)
  mkdirSync(parent, { recursive: true })
  const temp = mkdtempSync(join(parent, '.ark-create-'))
  try {
    const copy = (src, dest) => cpSync(src, dest, { recursive: true, filter: (file) => !['target', '__pycache__', '.DS_Store', '.git'].includes(basename(file)) })
    copy(template, temp)
    const sdk = language === 'typescript' ? 'javascript' : language
    copy(join(tools, 'sdk', sdk), join(temp, rust ? 'sdk/ark-launcher' : 'sdk'))
    const add = (name, value) => writeFileSync(join(temp, name), value, { flag: 'wx' })
    add('plugin.json', json(m))
    add('.gitignore', '/target/\n__pycache__/\n*.pyc\n.DS_Store\n')
    if (sdk === 'javascript') {
      const js = language === 'javascript'
      add(js ? 'jsconfig.json' : 'tsconfig.json', json({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          lib: ['ES2022'],
          types: [],
          strict: true,
          noEmit: true,
          ...(js && { allowJs: true, checkJs: true }),
        },
        files: ['sdk/ark.d.ts', js ? 'main.js' : 'main.ts'],
      }))
    }
    const first = rust ? '4' : 'Hello'
    const second = rust ? '8' : 'HELLO'
    add('ark-tests.json', json([
      {
        name: '初次预览和按钮回调',
        query: rust ? 'Hi方舟' : 'Hello',
        permissions: ['clipboard.write'],
        expect: { 'actions.0.value': first },
        steps: [
          { action: rust ? 'toggle' : 'upper', ...(!rust && { fields: { text: 'Hello' } }), expect: { 'actions.0.value': second } },
          { action: 'copy', expect: { 'effect.type': 'copy', 'effect.value': second } },
        ],
      },
      { name: '未授权时不可复制', query: 'Hello', steps: [{ action: 'copy', expectError: 'permission' }] },
    ]))
    ensure(!existsSync(folder), '目标目录已存在')
    renameSync(temp, folder)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return m
}
