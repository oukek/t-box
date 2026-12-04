import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(new URL('../../api/package.json', import.meta.url))
const { parse } = require('dotenv')

const visible = /^(?:PORT|HOST|MYSQL_HOST|MYSQL_USERNAME|MYSQL_DATABASE|REDIS_ADDR|REDIS_DB|OSS_REGION|OSS_RESOURCE_BUCKET|TASK_WORKER_MODE|NODE_ENV|CORS_ORIGINS|ADMIN_ORIGINS|TRUSTED_PROXIES)$/
export const secretKey = (key) => !visible.test(key)
export const envRevision = (text) => createHash('sha256').update(text).digest('hex')
function serialize(value) {
  for (const quote of ['\'', '"', '`']) {
    if (!value.includes(quote)) {
      const encoded = quote + value + quote
      if (parse('VALUE=' + encoded).VALUE === value) {
        return encoded
      }
    }
  }
  throw new Error('配置值包含无法安全保存的引号组合，请直接在本地编辑该项。')
}
/**
 Preserve untouched entries/comments, including multiline quoted values
replace all duplicate assignments.
 */
export function patchEnvironment(text, changes) {
  const lines = text.split(/(?<=\n)/)
  const found = new Set()
  let output = ''
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*([^\r\n]*)/.exec(lines[i])
    let block = lines[i]
    if (match && /^['"`]/.test(match[2])) {
      const quote = match[2][0]
      if (!match[2].slice(1).includes(quote)) {
        while (i + 1 < lines.length) {
          const line = lines[++i]
          block += line
          if (line.includes(quote)) {
            break
          }
        }
      }
    }
    if (!match || !Object.hasOwn(changes, match[1])) {
      output += block
      continue
    }
    const key = match[1]
    if (!found.has(key)) {
      output += `${key}=${serialize(changes[key])}\n`
    }
    found.add(key)
  }
  for (const [key, value] of Object.entries(changes)) {
    if (!found.has(key)) {
      output += `${output && !output.endsWith('\n') ? '\n' : ''}${key}=${serialize(value)}\n`
    }
  }
  const parsed = parse(output)
  if (Object.entries(changes).some(([key, value]) => parsed[key] !== value)) {
    throw new Error('配置格式验证失败，原文件未修改。')
  }
  return output
}
export function createEnvironment(root) {
  const path = join(root, 'api/.env')
  function read() {
    try {
      if (lstatSync(path).isSymbolicLink()) {
        throw new Error('api/.env 是符号链接，请在本地文件中配置。')
      }
      return readFileSync(path, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') {
        return ''
      }
      throw error
    }
  }
  function snapshot() {
    const text = read()
    const values = parse(text)
    const example = readFileSync(join(root, 'api/.env.example'), 'utf8')
    const defaults = parse(example.replace(/^# ([A-Z][A-Z0-9_]*=)/gm, '$1'))
    const keys = [...new Set([...Object.keys(defaults), ...Object.keys(values)])]
    return { file: 'api/.env', exists: !!text, revision: envRevision(text), fields: keys.map((key) => ({ key, secret: secretKey(key), configured: Object.hasOwn(values, key), hasValue: !!values[key], value: secretKey(key) ? '' : values[key] ?? defaults[key] ?? '', group: key.startsWith('MYSQL_') ? 'MySQL' : key.startsWith('REDIS_') ? 'Redis' : key.startsWith('OSS_') ? '文件存储' : '服务与其他' })) }
  }
  function save({ revision, changes }) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length > 150) {
      throw new Error('配置格式无效')
    }
    for (const [key, value] of Object.entries(changes)) {
      if (!/^[A-Z][A-Z0-9_]{0,99}$/.test(key) || typeof value !== 'string' || value.length > 16000 || value.includes('\0')) {
        throw new Error('配置名称或长度无效')
      }
      if (key === 'PORT' && (!/^\d+$/.test(value) || +value < 1024 || +value > 65535)) {
        throw new Error('API 端口需为 1024–65535')
      }
    }
    const original = read()
    if (revision !== envRevision(original)) {
      throw new Error('api/.env 已被其他编辑器修改，请重新打开配置后再保存。')
    }
    const updated = patchEnvironment(original, changes)
    const temporary = path + '.workbench-' + randomUUID()
    try {
      writeFileSync(temporary, updated, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
    return snapshot()
  }
  return { snapshot, save, values: () => parse(read()), revision: () => envRevision(read()) }
}
