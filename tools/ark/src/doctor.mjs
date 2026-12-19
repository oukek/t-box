import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { directory, execute, python, pythonEnvironment, repo, worker } from './io.mjs'
import { invoke } from './preview.mjs'

export function setupPython() {
  directory(join(repo, 'output'))
  directory(pythonEnvironment)
  const binary = join(pythonEnvironment, 'bin/python')
  if (!existsSync(binary)) {
    execute('python3', ['-I', '-m', 'venv', pythonEnvironment], { cwd: repo })
  }
  execute(binary, ['-I', '-m', 'pip', 'install', '--require-hashes', '--only-binary', ':all:', '-r', join(repo, 'scripts/macos-tools/requirements-launcher.txt')], { cwd: repo })
  return binary
}

export function doctor() {
  const check = (name, read, help) => {
    try {
      return { name, ok: true, detail: read() }
    } catch (error) {
      return { name, ok: false, detail: help + ' · ' + error.message }
    }
  }
  return [
    check('Node.js', () => process.version, '请安装 Node.js 24'),
    check('JS / TS', () => import.meta.resolve('typescript'), '在方舟仓库执行 pnpm install'),
    check('macOS 执行器', () => {
      const plugin = { manifest: { runtime: 'javascript' }, code: Buffer.from('export function search(){return {view:ark.text(ark.utf8Length("方舟"))}}') }
      const { result } = invoke(plugin, { query: '', fields: {}, storage: {}, permissions: [], action: '', state: {} })
      if (result.view?.text !== '6') {
        throw new Error('执行器未正确响应')
      }
      return worker()
    }, '请检查客户端版本和插件执行器路径'),
    check('Python（可选）', () => {
      const version = execute(python(), ['-I', '-c', 'import sys, pscript, importlib.metadata as m; print(m.version("pscript") if sys.version_info >= (3,9) else "python < 3.9")']).trim()
      if (version !== '0.8.1') {
        throw new Error(version)
      }
      return python() + ' · PScript ' + version
    }, '运行 ark setup python'),
    check('Rust（可选）', () => {
      const path = execute('rustc', ['--target', 'wasm32-unknown-unknown', '--print', 'target-libdir']).trim()
      if (!existsSync(path)) {
        throw new Error('未安装 wasm32-unknown-unknown')
      }
      return execute('cargo', ['--version']).trim()
    }, '运行 rustup target add wasm32-unknown-unknown'),
  ]
}
