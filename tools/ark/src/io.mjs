import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const tools = fileURLToPath(new URL('..', import.meta.url))
export const repo = resolve(tools, '../..')
export const compiler = join(repo, 'scripts/macos-tools/build-python-plugin.py')
export const pythonEnvironment = join(repo, 'output/launcher-python')
export function python() {
  const local = join(pythonEnvironment, 'bin/python')
  return process.env.ARK_LAUNCHER_PYTHON || (existsSync(local) ? local : 'python3')
}
export function worker() {
  const binary = process.env.ARK_LAUNCHER_WORKER ?? join(repo, 'desktop/src-tauri/target/release/bundle/macos/T方舟开发版.app/Contents/MacOS/tbox-desktop')
  if (!existsSync(binary)) {
    throw new Error('未找到方舟 macOS 执行器。请将 ARK_LAUNCHER_WORKER 设为新版客户端内的 Contents/MacOS/tbox-desktop 路径。完整仓库可运行 pnpm desktop:build')
  }
  return resolve(binary)
}
export function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 3 * 1024 * 1024, ...options })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error([result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join('\n') || basename(command) + ' 执行失败')
  }
  return result.stdout
}
export function directory(path) {
  if (!existsSync(path)) {
    mkdirSync(path, { mode: 0o700 })
  }
  if (!lstatSync(path).isDirectory()) {
    throw new Error('需要普通目录，不能是符号链接 ' + path)
  }
  return path
}
export function atomic(path, bytes) {
  const temp = join(dirname(path), '.ark-' + randomUUID())
  writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
export function read(path, maxBytes) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(file)
    if (!stat.isFile() || !stat.size || stat.size > maxBytes) {
      throw new Error(path + ' 需要是普通非空文件，最大 ' + maxBytes + ' 字节')
    }
    const bytes = readFileSync(file)
    if (bytes.length > maxBytes) {
      throw new Error(path + ' 超出大小限制')
    }
    return bytes
  } finally {
    closeSync(file)
  }
}
export function utf8(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
export function readJSON(path, limit = 16384) {
  const raw = utf8(read(path, limit))
  try {
    return JSON.parse(raw)
  } catch (cause) {
    throw new Error(path + ' 不是有效的 JSON，' + cause.message)
  }
}
export function json(data) {
  return JSON.stringify(data, null, 2) + '\n'
}
