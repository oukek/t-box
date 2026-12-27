import { join } from 'node:path'
import { readJSON } from './io.mjs'

export const permissions = ['clipboard.write', 'application.open', 'storage.local', 'file.read', 'network.get']
const version = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const file = /^[\w-][\w.-]{0,95}$/
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const keyword = (word) => typeof word === 'string' && !!word && [...word].length <= 24 && !/\s/u.test(word)
const clipboardTriggers = new Set(['剪贴板', '剪切板', '粘贴板', '复制', '复制历史', '剪贴板历史', '剪切板历史', 'clipboard', 'copy', 'pasteboard'])

export function ensure(check, message) {
  if (!check) {
    throw new Error(message)
  }
}
export function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function validateManifest(m) {
  ensure(object(m), 'plugin.json 需要是对象')
  if (m.island !== undefined) {
    ensure(object(m.island), 'island 需要是对象')
    ensure(Object.keys(m.island).every((key) => ['label', 'accepts', 'mini'].includes(key)), 'island 包含不支持的字段')
    ensure(
      typeof m.island.label === 'string' && m.island.label.trim() && m.island.label.length <= 20 && !/[\r\n]/.test(m.island.label),
      'island.label 需要 1 至 20 个字符',
    )
    const mini = m.island.mini
    if (mini !== undefined) {
      ensure(object(mini) && Object.keys(mini).every((key) => ['text', 'effect', 'progress'].includes(key)) &&
        typeof mini.text === 'string' && mini.text.trim() && mini.text.length <= 4 && !/[\r\n]/.test(mini.text) &&
        (mini.effect === undefined || ['pulse', 'spark'].includes(mini.effect)) &&
        (mini.progress === undefined || (Number.isInteger(mini.progress) && mini.progress >= 0 && mini.progress <= 100)), '无效的灵动岛迷你活动')
    }
    const types = m.island.accepts ?? []
    ensure(Array.isArray(types) && types.length <= 6 && new Set(types).size === types.length &&
      types.every((type) => ['text', 'url', 'formula', 'json', 'color', 'timestamp'].includes(type)), '无效的灵动岛投递类型')
  }
  ensure(m.previewOnSelect === undefined || typeof m.previewOnSelect === 'boolean', 'previewOnSelect 必须为布尔值')
  ensure(typeof m.id === 'string' && /^[a-z][a-z0-9.-]{1,63}$/.test(m.id), '插件 id 为 2 至 64 位，必须以小写字母开头，只用小写字母、数字、点和连字符')
  ensure(typeof m.name === 'string' && m.name.trim() && !/[\r\n]/.test(m.name) && [...m.name].length <= 48, 'name 需要是 1 至 48 个字符的单行名称')
  ensure(m.description === undefined || (typeof m.description === 'string' && [...m.description].length <= 300), 'description 最多 300 个字符')
  ensure(typeof m.version === 'string' && version.test(m.version), 'version 使用三段数字，每段最多 6 位')
  ensure(['javascript', 'wasm'].includes(m.runtime), 'runtime 只支持 javascript 或 wasm')
  const entry = m.runtime === 'javascript' ? '.js' : '.wasm'
  ensure(typeof m.entry === 'string' && file.test(m.entry) && m.entry.endsWith(entry), 'entry 需要指向同目录的 ' + entry + ' 文件')
  ensure(m.ui === undefined || (typeof m.ui === 'string' && file.test(m.ui) && m.ui.endsWith('.html')), 'ui 只能指向同目录的 .html 文件')
  for (const key of ['aliases', 'permissions', 'domains', 'frontmost']) {
    ensure(m[key] === undefined || Array.isArray(m[key]), key + ' 应为数组')
  }
  const words = [m.keyword, ...m.aliases ?? []]
  ensure(words.length <= 8 && words.every(keyword) && new Set(words.map((k) => k.toLowerCase())).size === words.length, 'keyword 和 aliases 合计最多 8 个不重复触发词，每个 1 至 24 个字符，不能含空白')
  ensure(!words.some((word) => clipboardTriggers.has(word.toLowerCase())), '触发词已由方舟内置剪贴板使用，请更换关键词或别名')
  const grants = m.permissions ?? []
  ensure(grants.every((p) => permissions.includes(p)) && new Set(grants).size === grants.length, '存在重复或未知权限，可用 ' + permissions.join('、'))
  const hosts = m.domains ?? []
  ensure(hosts.length <= 8 && grants.includes('network.get') === !!hosts.length &&
    hosts.every((host) => typeof host === 'string' && host.length < 254 && !/\.local(?:host)?$/.test(host) && domain.test(host)), 'network.get 和 domains 必须同时声明，最多 8 个精确的小写域名')
  const apps = m.frontmost ?? []
  ensure(apps.length <= 12 && apps.every((id) => typeof id === 'string' && !!id && [...id].length <= 200), 'frontmost 最多 12 个应用标识')
  return m
}
export function manifest(folder) {
  return validateManifest(readJSON(join(folder, 'plugin.json')))
}

export function nextVersion(current, change) {
  const values = current.split('.').map(Number)
  const index = ['major', 'minor', 'patch'].indexOf(change)
  if (index < 0) {
    ensure(version.test(change), '请输入 major、minor、patch 或完整版本号')
    const numbers = change.split('.').map(Number)
    const changed = numbers.findIndex((part, i) => part !== values[i])
    ensure(changed >= 0 && numbers[changed] > values[changed], '新版本必须高于当前版本。回退请重新导入原有版本包')
    return numbers.join('.')
  }
  ensure(values[index] < 999999, '版本号不能超过每段 6 位')
  values[index]++
  return values.fill(0, index + 1).join('.')
}
