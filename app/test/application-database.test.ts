import type { MarketEntry } from '@t-box/app-contracts'
import type { Snapshot } from '../src/core/app-runtime/database/engine'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applicationPayloadLimit } from '@t-box/app-contracts'
import { databaseAllowed } from '../src/core/app-runtime/database/access'
import { execute, parseDatabaseRequest } from '../src/core/app-runtime/database/engine'
import { applyPayloads, parsePayloads, payloadId, payloadQuota } from '../src/core/app-runtime/database/payloads'

function fixture() {
  let saved: Snapshot = { version: 0, revision: 0, bytes: 0, tables: new Map() }
  return (op: string, args: object = {}) => {
    const copy = structuredClone(saved)
    const response = execute(copy, parseDatabaseRequest({ name: 'local', version: 1, collection: 'items', op, ...structuredClone(args) }))
    if (response.change) {
      saved = copy
    }
    return response
  }
}

test('only the current installation and subject may open retained data', () => {
  const context = { appId: 'notes', releaseId: 'v1', generation: 2, subject: 'a' }
  const entry = {
    installation: { ...context, status: 'active', grants: ['storage'] },
    release: { ...context, permissions: ['storage'] },
    localBinding: { subject: 'a', storage: true },
  } as unknown as MarketEntry
  assert.equal(databaseAllowed(entry, context, true, false), true)
  assert.equal(databaseAllowed(entry, { ...context, generation: 1 }, true, false), false)
  assert.equal(databaseAllowed(entry, { ...context, subject: 'b' }, true, false), false)
  assert.equal(databaseAllowed(entry, { ...context, appId: 'time' }, true, false), false)
  assert.equal(databaseAllowed({ ...entry, installation: null }, context, true, false), false)
  assert.equal(databaseAllowed({ ...entry, installation: { ...entry.installation!, grants: [] } }, context, true, false), false)
  assert.equal(databaseAllowed({ ...entry, localOnly: true }, context, true, true), false)
  assert.equal(databaseAllowed({ ...entry, localOnly: true }, context, false, true), true)
})

test('migration maintains ordered indexes and rejects stale handles and skipped versions', () => {
  const run = fixture()
  run('open', { migrations: [] })
  run('write', { writes: [2, 1, 3].map((n) => ({ action: 'insert', collection: 'items', document: { id: String(n), score: n } })) })
  const migrations = [
    { version: 2, collection: 'items', action: 'index', field: 'score' },
    { version: 3, collection: 'items', action: 'rename', from: 'score', to: 'rank' },
    { version: 3, collection: 'items', action: 'default', field: 'active', value: true },
  ]
  assert.throws(() => run('open', { version: 3, migrations: migrations.slice(1) }), { code: 'DATABASE_VERSION' })
  const { change } = run('open', { version: 3, migrations })
  assert.deepEqual(change?.collections, ['items'])
  assert.equal(run('open', { version: 3, migrations }).change, undefined)
  assert.throws(() => run('info'), { code: 'DATABASE_VERSION' })
  assert.deepEqual(run('find', { version: 3, query: { orderBy: 'rank', offset: 1, direction: 'desc', limit: 1 } }).result, { total: 3, revision: 3, rows: [{ id: '2', rank: 2, active: true }] })
  assert.throws(() => run('write', { version: 3, expectedRevision: 2, writes: [{ collection: 'items', action: 'remove', id: '2' }] }), { code: 'DATABASE_CONFLICT' })
})

test('batch rollback, unsafe keys and malformed JSON never mutate the committed snapshot', () => {
  const run = fixture()
  run('open', { migrations: [] })
  const insert = { collection: 'items', action: 'insert', document: { id: 'one' } }
  assert.throws(() => run('write', { writes: [insert, insert] }), { code: 'DATABASE_CONFLICT' })
  for (const document of [{ id: 'x', invalid: NaN }, { id: 'x', value: new Date() }, { id: 'x', constructor: 1 }]) {
    assert.throws(() => run('write', { writes: [{ ...insert, document }] }), { code: 'INVALID_ARGUMENTS' })
  }
  assert.throws(() => run('find', { collection: '__proto__', query: {} }))
  assert.throws(() => run('find', { query: { limit: 101 } }))
  assert.deepEqual(run('find', { query: {} }).result, { rows: [], revision: 1, total: 0 })
})

test('payload batches are UTF-8 bounded and never relax ordinary database writes', () => {
  assert.equal(applicationPayloadLimit('database.request', { op: 'commit' }), 2200000)
  for (const op of ['write', 'payload', 'find', 'open', undefined]) {
    assert.equal(applicationPayloadLimit('database.request', { op }), 64000)
  }
  assert.throws(() => parseDatabaseRequest({ name: 'notes', version: 1, op: 'write', writes: [{ value: 'x'.repeat(64001) }] }))
  const rows = parsePayloads([{ id: 'v.1', data: '方舟📎' }, { id: 'v.2', data: null }])
  assert.deepEqual(rows.get('v.1'), { size: 10, data: '方舟📎' })
  assert.equal(payloadId('version.1-safe'), 'version.1-safe')
  assert.throws(() => payloadId('other/account'))
  const item = { id: 'a', data: 'b' }
  for (const invalid of [
    null,
    [],
    [{}],
    [item, item],
    [{ ...item, id: '' }],
    [{ ...item, data: 1 }],
    [{ ...item, data: '图'.repeat(350000) }],
    [{ ...item, data: 'x'.repeat(1024 * 1024) }, { id: 'b', data: '!' }],
    Array.from({ length: 33 }, (_, i) => ({ id: String(i), data: null })),
  ]) {
    assert.throws(() => parsePayloads(invalid), { code: 'INVALID_ARGUMENTS' })
  }
})

test('payload quota rejects the whole batch without publishing index sizes or callbacks', () => {
  const db = { payloads: new Map([['old', 8]]) }
  const usage = { payloadBytes: payloadQuota }
  const changed: (string | null)[][] = []
  const put = (id: string, data: string | null) => changed.push([id, data])
  const replace = (size: number) => parsePayloads([{ id: 'new', data: 'x'.repeat(size) }, { id: 'old', data: null }])
  assert.throws(() => applyPayloads(db, usage, replace(9), put), { code: 'DATABASE_QUOTA' })
  assert.deepEqual([...db.payloads], [['old', 8]])
  assert.equal(usage.payloadBytes, payloadQuota)
  assert.equal(changed.length, 0)
  applyPayloads(db, usage, replace(8), put)
  assert.deepEqual(changed, [['new', 'xxxxxxxx'], ['old', null]])
  applyPayloads(db, usage, parsePayloads([{ id: 'new', data: '字' }]), put)
  assert.equal(usage.payloadBytes, payloadQuota - 5)
  assert.deepEqual([...db.payloads], [['new', 3]])
  const full = { payloads: new Map(Array.from({ length: 10000 }, (_, i) => [String(i), 0] as const)) }
  assert.throws(() => applyPayloads(full, {}, parsePayloads([{ id: 'x', data: '' }]), put), { code: 'DATABASE_QUOTA' })
  assert.equal(full.payloads.size, 10000)
})
