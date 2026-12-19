import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { compile } from './compiler.mjs'
import { atomic, directory, execute, json, read, utf8 } from './io.mjs'
import { ensure, manifest, nextVersion } from './manifest.mjs'

function lock(target) {
  const path = join(target, '.ark-building')
  try {
    writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
    const pid = Number(utf8(read(path, 40)))
    ensure(Number.isSafeInteger(pid) && pid > 0, '无效的构建标记 ' + path)
    try {
      process.kill(pid, 0)
    } catch (cause) {
      if (cause.code === 'ESRCH') {
        unlinkSync(path)
        writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 })
        return path
      }
    }
    throw new Error('已有构建任务，进程 ' + pid)
  }
  return path
}

export function readBuilt(folder) {
  ensure(existsSync(join(folder, 'plugin.json')), '请选择直接包含 plugin.json 的成品目录。ZIP 解压后请进入 <插件 ID>-<版本号> 子目录')
  const m = manifest(folder)
  const code = read(join(folder, m.entry), 4194304)
  const html = m.ui ? utf8(read(join(folder, m.ui), 98304)) : undefined
  return { code, manifest: m, html, output: folder }
}

export async function build(folder) {
  ensure(existsSync(join(folder, 'plugin.json')) || existsSync(join(folder, 'target/plugin/.ark-reload')), '找不到插件清单 ' + join(folder, 'plugin.json'))
  ensure(!(basename(folder) === 'plugin' && basename(dirname(folder)) === 'target'), '请构建源码目录，预览产物请使用 preview --built')
  const target = directory(join(folder, 'target'))
  const marker = lock(target)
  const failure = join(target, '.ark-build-error')
  let stage
  try {
    stage = mkdtempSync(join(target, '.ark-stage-'))
    const m = manifest(folder)
    const result = await compile(folder, m, stage)
    ensure(result.code.length && result.code.length <= 4194304, '编译后入口大小必须在 1 字节和 4 MiB 之间')
    const html = m.ui ? utf8(read(join(folder, m.ui), 98304)) : undefined
    const files = new Map([['plugin.json', read(join(folder, 'plugin.json'), 16384)], [m.entry, result.code]])
    ensure(JSON.stringify(JSON.parse(utf8(files.get('plugin.json')))) === JSON.stringify(m), '编译期间清单已变化，请重新构建')
    if (m.ui) {
      files.set(m.ui, html)
    }
    const output = directory(join(target, 'plugin'))
    // Native readers wait for .ark-building to disappear before accepting a revision.
    for (const [key, value] of files) {
      atomic(join(output, key), value)
    }
    atomic(join(output, '.ark-reload'), randomUUID())
    rmSync(failure, { force: true })
    return { ...result, manifest: m, html, output, files }
  } catch (cause) {
    atomic(failure, String(cause.message).slice(0, 8000))
    throw cause
  } finally {
    if (stage) {
      rmSync(stage, { recursive: true, force: true })
    }
    rmSync(marker, { force: true })
  }
}

export function bump(folder, change) {
  const original = manifest(folder)
  if (!change) {
    return original.version
  }
  const version = nextVersion(original.version, change)
  atomic(join(folder, 'plugin.json'), json({ ...original, version }))
  return version
}

export function pack({ manifest: m, files, output }, force) {
  const packages = directory(join(output, '../packages'))
  const stage = mkdtempSync(join(packages, '.ark-pack-'))
  const name = m.id + '-' + m.version
  const archive = join(packages, name + '.zip')
  try {
    const folder = directory(join(stage, name))
    const paths = []
    for (const [file, content] of files) {
      const path = join(folder, file)
      writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
      utimesSync(path, 946684800, 946684800)
      paths.push(join(name, file))
    }
    const temp = join(stage, 'plugin.zip')
    execute('/usr/bin/zip', ['-q', '-X', temp, ...paths], { cwd: stage, env: { TZ: 'UTC' } })
    if (force) {
      renameSync(temp, archive)
    } else if (existsSync(archive)) {
      ensure(read(archive, 5 * 1024 * 1024).equals(readFileSync(temp)), '同版本已打包且内容不同。请先升级版本，或用 --force 确认覆盖开发包')
    } else {
      linkSync(temp, archive)
    }
    return archive
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
