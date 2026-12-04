import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { stripVTControlCharacters } from 'node:util'
import { secretKey } from './environment.mjs'

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
export function redact(text, values) {
  let result = stripVTControlCharacters(text)
  for (const [key, value] of Object.entries(values)) {
    if (!secretKey(key) || !value) {
      continue
    }
    for (const secret of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), ...value.split(/\r?\n/)].sort((a, b) => b.length - a.length)) {
      if (secret) {
        result = result.split(secret).join('••••')
      }
    }
  }
  return result.replace(/(password|secret|token|authorization)(\s*[:=]\s*)\S+/gi, '$1$2••••')
}
async function available(port) {
  await new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', () => reject(new Error(`端口 ${port} 已占用。请先停止已有的开发进程，工作台不会结束其他进程。`)))
    server.listen(port, '127.0.0.1', () => server.close(resolve))
  })
}
export function createDevelopment(root, environment, options = {}) {
  let child
  let stopping
  let activeRevision
  let values = {}
  let busy = false
  let status = 'stopped'
  let startedAt
  let exitCode
  let sequence = 0
  let lines = []
  let lockId
  const notify = () => options.onChange?.()
  const cache = join(root, 'node_modules/.cache/tbox-workbench')
  const lock = join(cache, 'development.lock')
  const command = options.command || ['node', ['scripts/dev.mjs']]
  function log(message, stream = 'system') {
    lines.push({ id: ++sequence, time: new Date().toISOString(), stream, text: redact(message, values).slice(-16000) })
    notify()
    if (lines.length > 1500) {
      lines = lines.slice(-1500)
    }
  }
  function snapshot(after = 0) {
    return { apiOrigin: child ? `http://127.0.0.1:${Number(values.PORT) || 6868}` : undefined, status, busy, pid: child?.pid, startedAt, exitCode, revision: activeRevision, needsRestart: !!child && activeRevision !== environment.revision(), cursor: sequence, lines: lines.filter((line) => line.id > after), truncated: lines.length > 0 && after > 0 && after < lines[0].id - 1 }
  }
  function releaseLock() {
    try {
      if (JSON.parse(readFileSync(lock, 'utf8')).id === lockId) {
        unlinkSync(lock)
      }
    } catch { /* No owned lock remains. */ }
  }
  async function start() {
    if (child || busy) {
      throw new Error('开发环境正在启动或运行')
    }
    busy = true
    try {
      values = environment.values()
      if (!environment.snapshot().exists) {
        throw new Error('请先配置并保存 api/.env')
      }
      const port = Number(values.PORT || 6868)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error('API 端口无效')
      }
      if ([5173, 5175, 5176, 5177, 5178, 5179, 5180, 5181, 5182, 5185, 5187, 5188, 6176].includes(port)) {
        throw new Error('API 端口与前端服务端口冲突')
      }
      if (!options.skipPorts) {
        for (const p of [port, 5173, 5175, 5176, 5177, 5178, 5179, 5180, 5181, 5182, 5185, 5187, 5188, 6176]) {
          await available(p)
        }
      }
      mkdirSync(cache, { recursive: true })
      try {
        const owner = JSON.parse(readFileSync(lock, 'utf8'))
        if (alive(owner.owner) || (owner.pid && alive(owner.pid))) {
          throw new Error('已有工作台管理的开发进程，请在原工作台停止后重试。')
        }
        unlinkSync(lock)
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error
        }
      }
      lockId = randomUUID()
      writeFileSync(lock, JSON.stringify({ id: lockId, owner: process.pid }), { flag: 'wx', mode: 0o600 })
      activeRevision = environment.revision()
      startedAt = new Date().toISOString()
      lines = []
      exitCode = undefined
      status = 'starting'
      const env = { ...process.env, NODE_ENV: 'development', TBOX_DEV_API_ORIGIN: `http://127.0.0.1:${port}`, FORCE_COLOR: '0' }
      // api/.env is authoritative; do not let workbench shell credentials silently override it.
      for (const key of Object.keys(values)) {
        if (!['PATH', 'HOME', 'SHELL', 'NODE_ENV'].includes(key)) {
          delete env[key]
        }
      }
      env.TBOX_DEV_API_ORIGIN = `http://127.0.0.1:${port}`
      child = spawn(command[0], command[1], { cwd: root, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
      writeFileSync(lock, JSON.stringify({ id: lockId, owner: process.pid, pid: child.pid }), { mode: 0o600 })
      log('启动整套开发环境：pnpm dev')
      for (const [stream, name] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
        const decoder = new StringDecoder('utf8')
        let pending = ''
        const flush = () => {
          if (pending) {
            log(pending, name)
            pending = ''
          }
        }
        stream.on('data', (chunk) => {
          pending += decoder.write(chunk)
          const split = pending.split(/[\r\n]/)
          pending = split.pop()
          for (const line of split) {
            if (line) {
              if (line.includes('API 就绪：')) {
                status = 'running'
              }
              log(line, name)
            }
          }
          if (pending.length > 32000) {
            log('[过长的日志行已省略]', name)
            pending = ''
          }
        })
        stream.on('end', () => {
          pending += decoder.end()
          flush()
        })
      }
      child.on('error', (error) => log(error.message, 'stderr'))
      const ownedPid = child.pid
      child.on('close', (code) => {
        if (process.platform !== 'win32' && ownedPid) {
          try {
            process.kill(-ownedPid, 'SIGKILL')
          } catch { /* Group already exited. */ }
        }
        exitCode = code
        status = stopping || code === 0 ? 'stopped' : 'failed'
        log(stopping ? '开发环境已停止' : `开发进程退出（${code ?? '信号中断'}）`)
        child = undefined
        releaseLock()
        notify()
      })
    } catch (error) {
      if (!child) {
        releaseLock()
      }
      throw error
    } finally {
      busy = false
      notify()
    }
    return snapshot()
  }
  async function stop() {
    if (stopping) {
      return stopping
    }
    if (busy) {
      throw new Error('正在准备启动，请稍后停止')
    }
    if (!child) {
      return snapshot()
    }
    const current = child
    status = 'stopping'
    notify()
    const signal = (name) => {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(current.pid), '/T', '/F'])
        } else {
          process.kill(-current.pid, name)
        }
      } catch (error) {
        if (error.code !== 'ESRCH') {
          log(error.message, 'stderr')
        }
      }
    }
    stopping = new Promise((resolve) => {
      const timer = setTimeout(signal, 5000, 'SIGKILL')
      current.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      signal('SIGTERM')
    })
    await stopping
    stopping = undefined
    return snapshot()
  }
  return { snapshot, start, stop, async restart() {
    await stop()
    return start()
  } }
}
