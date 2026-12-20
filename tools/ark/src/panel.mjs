import { Buffer } from 'node:buffer'
import { ensure, object } from './manifest.mjs'

const groups = ['column', 'row', 'split', 'card', 'list', 'grid']
const leaves = ['text', 'field', 'button', 'result', 'item', 'html', 'clock']
const actions = ['callback', 'copy', 'close', 'fill', 'open', 'get', 'file']
export const grants = new Map([
  ['copy', 'clipboard.write'],
  ['open', 'application.open'],
  ['get', 'network.get'],
  ['file', 'file.read'],
])
const short = (value, max) => typeof value === 'string' && !!value && [...value].length <= max
const size = (text) => Buffer.byteLength(text ?? '')

// Mirror PluginPage.template without launching a browser or evaluating markup.
// Check the running length before concatenation so repeated placeholders stay bounded.
export function renderHTML(source, state, query) {
  const values = new Map(Object.entries(state ?? {}))
  values.set('query', query)
  const escaped = new Map()
  const parts = []
  let bytes = 0
  function append(text) {
    bytes += size(text)
    ensure(bytes <= 128 * 1024, 'HTML 模板展开后超过 128 KiB')
    parts.push(text)
  }
  let end = 0
  for (const match of source.matchAll(/\{\{([\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}.-]{1,64})\}\}/gu)) {
    append(source.slice(end, match.index))
    const key = match[1]
    if (!escaped.has(key)) {
      escaped.set(key, (values.get(key) ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\'', '&#39;'))
    }
    append(escaped.get(key))
    end = match.index + match[0].length
  }
  append(source.slice(end))
  return parts.join('')
}

export function strings(obj, name) {
  ensure(object(obj) && Object.values(obj).every((v) => typeof v === 'string'), name + ' 需要是字符串字典')
  return obj
}
export function fieldsOf(obj) {
  strings(obj, 'fields')
  ensure(Object.keys(obj).length <= 12 && Object.entries(obj).every(([k, v]) => short(k, 40) && size(v) <= 8192), '字段过多或过长')
  return obj
}
export function storageOf(obj) {
  strings(obj, 'storage')
  ensure(size(JSON.stringify(obj)) <= 16384, '偏好数据超过 16 KiB')
  return obj
}

// Match PluginOutput.validatedFields and PanelNode.validate before simulating any action.
export function validatePanel(panel) {
  ensure(object(panel), '返回值必须是面板对象')
  const list = panel.actions ?? []
  ensure(Array.isArray(list) && list.length <= 64, 'actions 必须是数组且最多 64 项')
  const ids = new Set()
  for (const a of list) {
    ensure(object(a) && short(a.id, 64) && !ids.has(a.id) && short(a.title, 48) && actions.includes(a.type) &&
      (a.value == null || typeof a.value === 'string'), '动作 ID 重复或按钮格式错误')
    ids.add(a.id)
  }
  for (const name of ['primary', 'alternate']) {
    ensure(panel[name] == null || ids.has(panel[name]), name + ' 必须引用已声明的动作')
  }
  const fields = Object.create(null)
  const inline = new Set()
  let count = 0
  let clocks = 0
  function visit(node, depth, path) {
    const check = (value) => ensure(value, '无效的面板节点 ' + path)
    check(object(node) && ++count <= 100 && depth < 9)
    const { kind, children, text, value, action, id } = node
    check([text, value, action, id, node.style].every((v) => v == null || typeof v === 'string'))
    check(node.columns == null || Number.isSafeInteger(node.columns))
    check(node.zone == null || typeof node.zone === 'string')
    check(node.detail == null || (kind === 'button' && typeof node.detail === 'string' && node.detail.length <= 24))
    check(node.marked == null || (kind === 'button' && typeof node.marked === 'boolean'))
    check(node.checked == null || (kind === 'item' && typeof node.checked === 'boolean'))
    check(size(text) <= (kind === 'html' ? 98304 : 8192))
    const items = children ?? []
    check(Array.isArray(items) && (groups.includes(kind) || (leaves.includes(kind) && !items.length)))
    if (kind === 'field') {
      check(short(id, 64) && !Object.hasOwn(fields, id) && Object.keys(fields).length < 12 && size(value) <= 8192)
      fields[id] = value ?? ''
    } else if (kind === 'button') {
      check(!!text && ids.has(action))
      check(node.style == null || ['primary', 'accent', 'quiet', 'key'].includes(node.style))
      inline.add(action)
    } else if (kind === 'item' || kind === 'result') {
      check(text != null && value != null && size(value) <= 8192 && (action == null || ids.has(action)))
      if (action) {
        inline.add(action)
      }
    } else if (kind === 'grid') {
      check(node.columns >= 1 && node.columns <= 8 && items.length > 0 && items.length <= 56)
      check(items.every((child) => child?.kind === 'text' || child?.kind === 'button'))
    } else if (kind === 'clock') {
      check(++clocks <= 8 && text != null && [...text].length <= 48 && short(node.zone, 80) &&
        /^[A-Z][\w+./-]*$/i.test(node.zone) && (node.style == null || ['body', 'title'].includes(node.style)))
      try {
        check(new Intl.DateTimeFormat('zh-CN', { timeZone: node.zone }).resolvedOptions().timeZone)
      } catch {
        check(false)
      }
    } else if (kind === 'html') {
      check(!depth)
    } else if (kind === 'split') {
      check(items.length === 2)
    } else if (kind === 'row') {
      check(items.length <= 8)
    }
    items.forEach((child, i) => visit(child, depth + 1, path + '.children.' + i))
  }
  visit(panel.view, 0, 'view')
  inline.delete(panel.primary ?? list[0]?.id)
  inline.delete(panel.alternate)
  ensure(ids.size - inline.size <= 16, '底部操作最多 16 项，请将其他动作放进面板中')
  strings(panel.state ?? {}, 'state')
  if (panel.storage != null) {
    storageOf(panel.storage)
  }
  return fields
}

export function allowedURL(value, domains) {
  if (typeof value !== 'string' || size(value) >= 2048 || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?]|$)/.test(value) || /[#\\\s]/u.test(value)) {
    return false
  }
  try {
    const url = new URL(value)
    return !url.port && !url.username && !url.password && domains.includes(url.hostname)
  } catch {
    return false
  }
}
