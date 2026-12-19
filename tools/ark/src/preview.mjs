import { Buffer } from 'node:buffer'
import { SourceMap } from 'node:module'
import { performance } from 'node:perf_hooks'
import { execute, worker } from './io.mjs'
import { ensure } from './manifest.mjs'
import { allowedURL, fieldsOf, grants, renderHTML, storageOf, strings, validatePanel } from './panel.mjs'

function check(condition, code, message, trace) {
  if (!condition) {
    throw Object.assign(new Error(message), { code, trace })
  }
}
function sourceLines(text, map) {
  if (!map || !text) {
    return text
  }
  const source = new SourceMap(map)
  return text.replace(/main\.js:(\d+):(\d+)/g, (match, line, column) => {
    const pos = source.findEntry(Number(line) - 1, Number(column) - 1)
    return pos.originalLine === undefined ? match : 'main.ts:' + (pos.originalLine + 1) + ':' + (pos.originalColumn + 1)
  })
}
export function invoke(plugin, input) {
  const started = performance.now()
  const request = { runtime: plugin.manifest.runtime, code: plugin.code.toString('base64'), input, debug: true }
  let raw
  try {
    raw = execute(worker(), ['--ark-launcher-plugin-worker'], {
      input: JSON.stringify(request),
      timeout: 2500,
      cwd: '/',
      env: {},
      maxBuffer: 2 * 1024 * 1024,
    })
  } catch (error) {
    if (error.code === 'ETIMEDOUT') {
      throw Object.assign(new Error('执行器在 2.5 秒内未完成，请检查系统负载和插件耗时后重试'), { code: 'worker_timeout' })
    }
    throw error
  }
  const elapsedMs = Math.round((performance.now() - started) * 10) / 10
  const { result, error, detail, logs } = JSON.parse(raw)
  ensure(Array.isArray(logs), '执行器不支持调试，请运行 pnpm desktop:build 或更新 ARK_LAUNCHER_WORKER')
  const trace = { elapsedMs, logs, input }
  const message = error === 'timeout' ? '插件运行超时，请减少循环或处理的数据量' : '执行器错误 ' + error
  check(!error, error, sourceLines(detail, plugin.map) || message, trace)
  return { result, trace }
}

// One simulation per scenario. No access to a real user's applications, clipboard or preferences.
export class Simulation {
  constructor(plugin, options = {}, run = invoke) {
    this.plugin = plugin
    this.run = run
    const { query = '', permissions = [], storage = {} } = options
    ensure(typeof query === 'string' && [...query].length <= 4096 && Buffer.byteLength(query) <= 16384, 'query 最多 4096 个字符、16 KiB')
    ensure(Array.isArray(permissions) && permissions.every((p) => plugin.manifest.permissions?.includes(p)), '只能模拟清单中声明的权限')
    this.permissions = [...new Set(permissions)].sort()
    this.query = query
    this.storage = this.permissions.includes('storage.local') ? storageOf(storage) : {}
    this.state = {}
    this.fields = {}
    this.traces = []
  }

  render(action = '', data) {
    const input = { query: this.query, permissions: this.permissions, action, fields: this.fields, state: this.state, storage: this.storage, data }
    let reply
    try {
      reply = this.run(this.plugin, input)
    } catch (error) {
      if (error.trace) {
        this.traces.push(error.trace)
      }
      throw error
    }
    this.traces.push(reply.trace)
    const panel = reply.result
    let renderedHTML
    try {
      this.fields = validatePanel(panel)
      if (panel.view.kind === 'html') {
        const source = panel.view.text || this.plugin.html || ''
        renderedHTML = renderHTML(source, panel.state, this.query)
      }
    } catch (error) {
      throw Object.assign(error, { code: 'panel', trace: reply.trace })
    }
    if (panel.storage != null) {
      check(this.permissions.includes('storage.local'), 'permission', '缺少授权 storage.local', reply.trace)
      check(action, 'storage', '仅在用户操作后才能保存偏好', reply.trace)
      this.storage = panel.storage
    }
    this.state = panel.state ?? {}
    this.panel = panel
    return renderedHTML === undefined ? panel : { ...panel, renderedHTML }
  }

  step({ action, fields = {}, data }) {
    const button = this.panel?.actions?.find((a) => a.id === action)
    check(button, 'action', '当前面板没有动作 ' + action)
    const permission = grants.get(button.type)
    check(!permission || this.permissions.includes(permission), 'permission', '缺少授权 ' + permission)
    strings(fields, 'fields')
    if (this.panel.view.kind !== 'html') {
      ensure(Object.keys(fields).every((key) => Object.hasOwn(this.fields, key)), 'fields 包含未显示的输入字段')
    }
    this.fields = fieldsOf({ ...this.fields, ...fields })
    const { type, value = '' } = button
    if (type === 'get') {
      check(allowedURL(value, this.plugin.manifest.domains ?? []), 'domain', '网址不在获准的 HTTPS 域名中')
    }
    if (type === 'get' || type === 'file') {
      check(typeof data === 'string' && Buffer.byteLength(data) <= 32768, 'data', '请通过 data 提供不超过 32 KiB 的模拟响应')
      return this.render(action, data)
    }
    ensure(data === undefined, '仅 file 和 get 动作可以传入 data')
    if (type === 'callback') {
      return this.render(action)
    }
    check(type !== 'copy' || value, 'empty', '暂无可复制的内容')
    this.panel = undefined
    return { effect: { type, value } }
  }
}

export function preview(plugin, options) {
  const session = new Simulation(plugin, options)
  const first = session.render()
  const result = options.action ? session.step(options) : first
  return { result, traces: session.traces }
}
