import type { Snapshot } from '../src/core/app-runtime/database/engine'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execute, parseDatabaseRequest } from '../src/core/app-runtime/database/engine'
import { acknowledge, enqueue, merge, nextMutation, register, resolveConflict } from '../src/core/app-runtime/database/outbox'

function fixture() {
  const db: Snapshot = { version: 1, revision: 0, bytes: 0, tables: new Map() }
  const queue = register(db, 'items', 1, 'manual')
  function put(id: string, text: string) {
    const writes = [{ action: 'put', collection: 'items', document: { id, text } }]
    execute(db, parseDatabaseRequest({ name: 'notes', version: 1, op: 'write', writes }), 1)
  }
  return { db, queue, put }
}

test('only registered collections queue work, replay retains keys and follows committed versions', () => {
  const { db, queue, put } = fixture()
  put('a', 'old')
  put('a', 'edit')
  enqueue(db, { collection: 'items', action: 'remove', id: 'a' }, 1)
  enqueue(db, { collection: 'private', action: 'remove', id: 'b' }, 1)
  assert.equal(register(db, 'items', 1, 'manual'), queue)
  assert.equal(queue.pending.length, 3)
  const first = nextMutation(queue)!
  assert.deepEqual(nextMutation(structuredClone(queue)), first)
  assert.equal(first.mutation.document?.text, 'old')
  acknowledge(queue, first.key, { applied: true, version: 9 })
  acknowledge(queue, first.key, { applied: true, version: 9 })
  const second = nextMutation(queue)!
  assert.equal(second.mutation.base, 9)
  acknowledge(queue, second.key, { applied: true, version: 12 })
  assert.deepEqual(nextMutation(queue)?.mutation, { base: 12, id: 'a', document: null })
  assert.notEqual(register(db, 'items', 2, 'manual').pending[0]?.key, queue.pending[0]?.key)
})

test('conflicts pause only the affected record and stale reviews cannot discard newer edits', () => {
  const { queue, put } = fixture()
  put('a', 'old')
  put('b', 'other')
  const { key } = nextMutation(queue)!
  acknowledge(queue, key, { applied: false, conflict: { id: 'a', version: 5, document: null } })
  assert.equal(nextMutation(queue)?.mutation.id, 'b')
  put('a', 'new')
  assert.throws(() => resolveConflict(queue, key, 'remote'), { code: 'DATABASE_CONFLICT' })
  const latest = queue.pending.find((item) => item.conflict)!
  resolveConflict(queue, latest.key, 'local')
  assert.equal(queue.pending.length, 2)
  assert.equal(queue.pending[1]?.document?.text, 'new')
  assert.equal(queue.versions.get('a'), 5)
  assert.notEqual(queue.pending[1]?.key, latest.key)
})

test('incoming changes and tombstones skip dirty rows, remote choice removes all superseded mutations', () => {
  const { queue, put } = fixture()
  put('a', 'local')
  put('a', 'local 2')
  const tombstone = { id: 'a', version: 5, document: null }
  const clean = { id: 'b', version: 6, document: { id: 'b' } }
  assert.deepEqual(merge(queue, { changes: [tombstone, clean], more: false }), [clean])
  assert.equal(queue.cursor, 6)
  assert.equal(nextMutation(queue)?.mutation.base, 0)
  const { key } = nextMutation(queue)!
  acknowledge(queue, key, { applied: false, conflict: tombstone })
  assert.deepEqual(resolveConflict(queue, key, 'remote'), tombstone)
  assert.equal(queue.pending.length, 0)
  assert.equal(queue.versions.get('a'), 5)
})
