import type { DatabaseDocument, DatabaseMigration, DatabaseQuery, DatabaseWrite } from '@t-box/app-sdk'
import type { Outbox } from './outbox'
import { SdkErrorCode } from '@t-box/app-sdk'
import { enqueue } from './outbox'

interface Collection {
  rows: Map<string, DatabaseDocument>
  indexes: Map<string, string[]>
}
export interface Snapshot {
  version: number
  revision: number
  bytes: number
  tables: Map<string, Collection>
  payloads?: Map<string, number>
  sync?: Map<string, Outbox>
}
export const quota = 8 * 1024 * 1024
function valid(condition: unknown): asserts condition {
  if (!condition) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
}
export function identifier(value: unknown): asserts value is string {
  valid(typeof value === 'string' && /^[a-z][\w.-]{0,63}$/i.test(value) && !Object.hasOwn(Object.prototype, value) && value !== 'prototype')
}
function id(value: unknown): asserts value is string {
  valid(typeof value === 'string' && /^[\w.-]{1,128}$/.test(value))
}
function json(value: unknown, depth = 0) {
  valid(depth <= 20)
  if (typeof value === 'object' && value !== null) {
    valid(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
    for (const [key, child] of Object.entries(value)) {
      valid(key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
      json(child, depth + 1)
    }
  } else {
    valid(value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value))
  }
}
function compare(a: unknown, b: unknown) {
  if (a === b) {
    return 0
  }
  if (typeof a === 'number') {
    return typeof b === 'number' ? a - b : -1
  }
  if (typeof b === 'number') {
    return 1
  }
  return String(a) < String(b) ? -1 : 1
}
function reindex(table: Collection) {
  for (const field of table.indexes.keys()) {
    const ids = [...table.rows.keys()].filter((key) => {
      const value = table.rows.get(key)![field]
      valid(value == null || typeof value === 'string' || typeof value === 'number')
      return value != null
    })
    ids.sort((a, b) => compare(table.rows.get(a)![field], table.rows.get(b)![field]) || compare(a, b))
    table.indexes.set(field, ids)
  }
}
function migrate(table: Collection, step: DatabaseMigration) {
  if (step.action === 'rename') {
    identifier(step.from)
    identifier(step.to)
    valid(step.from !== 'id' && step.to !== 'id' && !table.indexes.has(step.to))
    for (const row of table.rows.values()) {
      if (Object.hasOwn(row, step.from)) {
        valid(!Object.hasOwn(row, step.to))
        row[step.to] = row[step.from]!
        delete row[step.from]
      }
    }
    if (table.indexes.delete(step.from)) {
      table.indexes.set(step.to, [])
    }
    return
  }
  identifier(step.field)
  valid(step.field !== 'id')
  if (step.action === 'default') {
    json(step.value)
    const size = JSON.stringify(step.value).length
    valid(size * Math.max(1, table.rows.size) <= quota)
    for (const row of table.rows.values()) {
      if (!Object.hasOwn(row, step.field)) {
        row[step.field] = step.value
      }
    }
  } else if (step.action === 'index') {
    table.indexes.set(step.field, [])
    valid(table.indexes.size <= 8)
  } else {
    valid(step.action === 'dropIndex')
    table.indexes.delete(step.field)
  }
}
function applyWrite(table: Collection, write: DatabaseWrite) {
  if (write.action === 'remove') {
    id(write.id)
    table.rows.delete(write.id)
    return
  }
  valid(write.action === 'put' || write.action === 'insert')
  const row = write.document
  valid(row && typeof row === 'object' && !Array.isArray(row))
  json(row)
  id(row.id)
  if (write.action === 'insert' && table.rows.has(row.id)) {
    throw SdkErrorCode.DATABASE_CONFLICT()
  }
  table.rows.set(row.id, row)
  valid(table.rows.size <= 10000)
}
function find(table: Collection, query: DatabaseQuery, revision: number) {
  valid(query && typeof query === 'object')
  const { orderBy = 'id', limit = 50, offset = 0, direction = 'asc', equals } = query
  identifier(orderBy)
  valid(Number.isSafeInteger(limit) && limit > 0 && limit <= 100 && Number.isSafeInteger(offset) && offset >= 0)
  valid(direction === 'asc' || direction === 'desc')
  valid(equals === undefined || typeof equals === 'string' || Number.isFinite(equals))
  const index = orderBy === 'id' ? [...table.rows.keys()].sort() : table.indexes.get(orderBy)
  valid(index)
  const ids = equals === undefined ? [...index] : index.filter((key) => table.rows.get(key)![orderBy] === equals)
  if (direction === 'desc') {
    ids.reverse()
  }
  const rows = ids.slice(offset, offset + limit).map((key) => table.rows.get(key)!)
  valid(JSON.stringify(rows).length <= 1024 * 1024)
  return { rows, revision, total: ids.length }
}

export function parseDatabaseRequest(input: Record<string, unknown>) {
  const { name, version, op } = input
  identifier(name)
  valid(typeof version === 'number' && Number.isSafeInteger(version) && version >= 1 && version <= 1000)
  valid(op === 'open' || op === 'find' || op === 'write' || op === 'info')
  valid(JSON.stringify(input).length <= 64000)
  return { name, version, op, input }
}

// Only mutate an IndexedDB transaction's private structured clone. A rejected
// batch or migration must leave both the committed records and indexes intact.
export function execute(db: Snapshot, request: ReturnType<typeof parseDatabaseRequest>, generation?: number) {
  const { input, op, version } = request
  const changed = new Set<string>()
  const table = (key: unknown, update: boolean) => {
    identifier(key)
    const result: Collection = db.tables.get(key) ?? { rows: new Map(), indexes: new Map() }
    if (update) {
      changed.add(key)
      db.tables.set(key, result)
      valid(db.tables.size <= 64)
    }
    return result
  }
  if (db.version > version || (db.version !== version && op !== 'open')) {
    throw SdkErrorCode.DATABASE_VERSION()
  }
  if (op === 'find') {
    return { result: find(table(input.collection, false), input.query as DatabaseQuery, db.revision) }
  }
  const upgrade = version > db.version
  if (upgrade) {
    const steps = input.migrations as DatabaseMigration[]
    valid(Array.isArray(steps) && steps.length <= 128)
    for (const step of steps) {
      valid(step && Number.isSafeInteger(step.version) && step.version > 0 && step.version <= version)
    }
    for (let next = db.version + 1; next <= version; next++) {
      const actions = steps.filter((step) => step.version === next)
      if (next > 1 && !actions.length) {
        throw SdkErrorCode.DATABASE_VERSION()
      }
      for (const step of actions) {
        migrate(table(step.collection, true), step)
      }
    }
    db.version = version
  }
  if (op === 'write') {
    if (input.expectedRevision !== undefined && db.revision !== input.expectedRevision) {
      throw SdkErrorCode.DATABASE_CONFLICT()
    }
    valid(Array.isArray(input.writes) && input.writes.length && input.writes.length <= 100)
    for (const write of input.writes) {
      valid(write && typeof write === 'object')
      applyWrite(table(write.collection, true), write)
      enqueue(db, write, generation)
    }
  }
  const dirty = upgrade || changed.size > 0
  if (dirty) {
    for (const key of changed) {
      reindex(db.tables.get(key)!)
    }
    db.revision++
    measure(db)
  }
  const result = { version, revision: db.revision, bytes: db.bytes, quota }
  return { result, change: dirty ? { name: request.name, version, revision: db.revision, collections: [...changed] } : undefined }
}

export function measure(db: Snapshot) {
  const content = db.sync?.size ? [db.tables, db.sync] : db.tables
  db.bytes = new TextEncoder().encode(JSON.stringify(content, (_, value) => value instanceof Map ? [...value] : value)).byteLength
  if (db.bytes > quota) {
    throw SdkErrorCode.DATABASE_QUOTA()
  }
}
