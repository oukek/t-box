#!/usr/bin/env node
import { resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { build, bump, pack, readBuilt } from './src/build.mjs'
import { develop } from './src/dev.mjs'
import { doctor, setupPython } from './src/doctor.mjs'
import { json } from './src/io.mjs'
import { ensure } from './src/manifest.mjs'
import { preview } from './src/preview.mjs'
import { create } from './src/scaffold.mjs'
import { testProject } from './src/scenarios.mjs'

const help = `方舟 · macOS 快速启动插件开发工具
  ark create <新目录> [--lang ts|js|python|rust] [--name 名称] [--keyword 触发词] [--id local.demo]
  ark doctor                      检查开发依赖和真实执行器
  ark setup python                为当前仓库安装独立的 Python 编译环境
  ark build [目录]                编译到 target/plugin
  ark dev [目录] [--once]         保存后自动构建，首次在 Mac 管理插件 → 开发模式… 选择 target/plugin
  ark preview [目录] [--built]    模拟运行，--built 直接读取指定的成品目录
  ark test [目录]                 运行工程内的 ark-tests.json
  ark version [patch|minor|major|x.y.z] [目录]
  ark pack [目录] [--force]       生成 target/packages 下的版本化 ZIP，解压后在管理插件中导入
dev 和 preview 支持 --query 文本 --grant 权限,权限 --storage JSON
  --action 动作ID --fields JSON --data 模拟文本。预览不会执行真实系统操作。
可用 --json 输出结构化数据，未指定目录时使用当前目录。仅编译可信源码。`

const simulation = ['query', 'grant', 'action', 'fields', 'data', 'storage']
const flags = {
  create: ['id', 'name', 'keyword', 'lang'],
  setup: [],
  doctor: [],
  build: [],
  version: [],
  test: [],
  pack: ['force'],
  dev: [...simulation, 'once'],
  preview: [...simulation, 'built'],
}
function inputOptions(values) {
  const result = { ...values, permissions: values.grant?.split(',').map((item) => item.trim()) }
  for (const name of ['fields', 'storage']) {
    if (values[name] !== undefined) {
      result[name] = JSON.parse(values[name])
    }
  }
  ensure(values.action || (values.data === undefined && values.fields === undefined), '--data 和 --fields 需要 --action')
  return result
}
const print = (data) => process.stdout.write(typeof data === 'string' ? data + '\n' : json(data))
function showTrace(trace) {
  if (trace) {
    print((trace.input.action || 'search') + ' · ' + trace.elapsedMs + ' ms')
    for (const { level, message } of trace.logs) {
      print('[' + level + '] ' + message)
    }
  }
}

async function main() {
  const booleans = ['force', 'once', 'built', 'json']
  const options = Object.fromEntries([...new Set([...Object.values(flags).flat(), 'json'])].map((name) =>
    [name, { type: booleans.includes(name) ? 'boolean' : 'string' }]))
  const { values, positionals } = parseArgs({ options: { ...options, help: { type: 'boolean', short: 'h' } }, allowPositionals: true })
  const command = positionals.shift()
  if (!command || command === 'help' || values.help) {
    print(help)
    return
  }
  ensure(Object.hasOwn(flags, command), '未知命令，请查看 ark --help')
  for (const flag of Object.keys(values)) {
    ensure(flag === 'json' || flags[command].includes(flag), command + ' 不支持 --' + flag)
  }
  const report = (data) => {
    if (values.json) {
      print(JSON.stringify(data))
    } else if (data.error) {
      showTrace(data.trace)
      console.error(data.error)
    } else if (data.output) {
      print('构建成功 ' + data.version + ' · ' + data.output)
    } else {
      data.traces.forEach(showTrace)
      print(data.result)
    }
  }
  if (command === 'setup') {
    ensure(positionals.length === 1 && positionals[0] === 'python', '用法 ark setup python')
    const python = setupPython()
    print(values.json ? { python } : 'Python 编译环境已就绪 ' + python)
    return
  }
  if (command === 'doctor') {
    ensure(!positionals.length, 'doctor 无需目录')
    const checks = doctor()
    print(values.json ? checks : checks.map((c) => (c.ok ? '✓ ' : '✗ ') + c.name + ' · ' + c.detail).join('\n'))
    if (!checks[1].ok || !checks[2].ok) {
      process.exitCode = 1
    }
    return
  }
  const change = command === 'version' && /^(?:(?:major|minor|patch)$|\d+\.)/.test(positionals[0]) ? positionals.shift() : undefined
  ensure(positionals.length <= 1, '参数过多，请查看 ark --help')
  const folder = resolve(positionals[0] ?? '.')
  if (command === 'version') {
    const version = bump(folder, change)
    print(values.json ? { version } : version)
  } else if (command === 'create') {
    ensure(positionals[0], '请指定要创建的新目录')
    const manifest = create(folder, values)
    print(values.json ? { folder, manifest } : '已创建 ' + folder + '\n进入目录后执行 ark test 或 ark dev')
  } else if (command === 'dev') {
    ensure(values.query !== undefined || !simulation.some((key) => values[key] !== undefined), 'dev 模拟执行需要 --query')
    if (!values.json && !values.once) {
      print('开始监听源码。请在 Mac 版「管理插件 → 开发模式…」选择构建成功的目录，按 Ctrl+C 停止监听。')
    }
    await develop(folder, inputOptions(values), report)
  } else {
    const plugin = values.built ? readBuilt(folder) : await build(folder)
    if (command === 'preview') {
      report(preview(plugin, inputOptions(values)))
    } else if (command === 'test') {
      const results = testProject(folder, plugin)
      print(values.json ? results : results.map((r) => (r.ok ? '✓ ' : '✗ ') + r.name + (r.message ? ' · ' + r.message : '')).join('\n'))
      if (results.some((r) => !r.ok)) {
        process.exitCode = 1
      }
    } else if (command === 'pack') {
      const archive = pack(plugin, values.force)
      print(values.json ? { archive, output: plugin.output } : '压缩包 ' + archive + '\n在 Mac 版「管理插件 → 导入或更新…」选择 ' + plugin.output)
    } else {
      report({ output: plugin.output, version: plugin.manifest.version })
    }
  }
}

try {
  await main()
} catch (error) {
  if (process.argv.includes('--json')) {
    print({ error: error.code ?? 'cli', message: error.message, trace: error.trace })
  } else {
    showTrace(error.trace)
    console.error('方舟 · ' + error.message)
  }
  process.exitCode = 1
}
