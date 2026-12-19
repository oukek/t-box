import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { directory, execute, readJSON, repo } from './src/io.mjs'
import { ensure } from './src/manifest.mjs'

const skill = 'ark-launcher-plugin'

// Copy only authored assets. Do not walk plugin projects, local environments,
// debug builds, installed plugins or application resources.
const assets = [
  '.node-version',
  'tools/ark/bin/ark',
  'tools/ark/cli.mjs',
  ...['build', 'compiler', 'dev', 'doctor', 'io', 'manifest', 'panel', 'preview', 'scaffold', 'scenarios'].map((name) => 'tools/ark/src/' + name + '.mjs'),
  ...['javascript/ark.d.ts', 'javascript/README.md', 'python/__init__.pyi', 'python/ark.pyi', 'python/README.md', 'rust/Cargo.toml', 'rust/README.md', 'rust/src/bridge.rs', 'rust/src/lib.rs', 'rust/src/panel.rs', 'rust/src/ui.rs'].map((file) => 'tools/ark/sdk/' + file),
  ...['javascript/main.js', 'typescript/main.ts', 'python/main.py', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/src/lib.rs'].map((file) => 'tools/ark/templates/' + file),
  'scripts/macos-tools/build-python-plugin.py',
  'scripts/macos-tools/requirements-launcher.txt',
  'examples/macos-launcher/web-card/plugin.json',
  'examples/macos-launcher/web-card/main.js',
  'examples/macos-launcher/web-card/index.html',
  'examples/macos-launcher/text-kit/plugin.json',
  'examples/macos-launcher/text-kit/main.js',
]

export function packageSkill(output) {
  const stage = mkdtempSync(join(directory(output), '.ark-kit-'))
  const archive = join(output, skill + '.zip')
  const files = []
  function include(source, name) {
    ensure(lstatSync(source).isFile(), '仅可分发普通文件 ' + name)
    const path = join(stage, skill, name)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(source, path)
    chmodSync(path, name.endsWith('/ark') ? 0o755 : 0o644)
    utimesSync(path, 946684800, 946684800)
    files.push(join(skill, name))
  }
  try {
    for (const name of ['SKILL.md', 'agents/openai.yaml', 'references/protocol.md', 'references/testing.md', 'references/setup.md', 'scripts/ark']) {
      include(join(repo, 'skills', skill, name), name)
    }
    for (const name of assets) {
      include(join(repo, name), name)
    }
    // Include the pinned TypeScript compiler and bundled standard libraries,
    // with their original license and third-party notice. No npm install hooks.
    const ts = dirname(dirname(fileURLToPath(import.meta.resolve('typescript'))))
    const pkg = readJSON(join(ts, 'package.json'))
    ensure(pkg.name === 'typescript' && pkg.version === readJSON(join(repo, 'package.json'), 262144).devDependencies.typescript, '请先安装仓库锁定的 TypeScript 版本')
    const libs = readdirSync(join(ts, 'lib')).filter((name) => /^lib(?:\.[a-z0-9]+)*\.d\.ts$/.test(name))
    for (const name of ['LICENSE.txt', 'ThirdPartyNoticeText.txt', 'package.json', 'lib/typescript.js', 'lib/typescript.d.ts', ...libs.map((file) => 'lib/' + file)]) {
      include(join(ts, name), join('node_modules/typescript', name))
    }
    const temp = join(stage, skill + '.zip')
    execute('/usr/bin/zip', ['-q', '-X', temp, ...files.sort()], { cwd: stage, env: { TZ: 'UTC' } })
    renameSync(temp, archive)
    return archive
  } finally {
    rmSync(stage, { force: true, recursive: true })
  }
}

if (import.meta.main) {
  process.stdout.write(packageSkill(join(directory(join(repo, 'output')), 'ark-sdk')) + '\n')
}
