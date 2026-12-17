import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDockScope, dockStatus } from '../src/core/dock/status'

test('dock snapshots validate all fields before replacing the previous status', () => {
  const window = { key: 'alpha' }
  const owner = createDockScope(window.key)
  owner.set({ progress: 0, state: 'busy', unread: 101 })
  for (const input of [{ appId: 'other' }, { windowKey: 'other' }, { state: 'constructor' }, { state: null }, { unread: -1 }, { unread: 1.5 }, { unread: 1000000 }, { progress: '0' }, { progress: Number.NaN }, { progress: 101 }]) {
    assert.throws(() => owner.set(input))
  }
  assert.equal(dockStatus([window]).label, '101 条未读，处理中，0%')
  owner.set({ progress: 100 })
  assert.equal(dockStatus([window]).label, '100%')
  owner.set({})
  assert.equal(dockStatus([window]).label, '')
})
test('multiple windows never double-count unread or mix unrelated progress with an error', () => {
  const first = { key: 'doc1' }
  const second = { key: 'doc2' }
  const a = createDockScope(first.key)
  const b = createDockScope(second.key)
  a.set({ unread: 10, progress: 64, state: 'busy' })
  b.set({ unread: 10, state: 'error' })
  assert.equal(dockStatus([first, second]).label, '10 条未读，处理失败')
  assert.equal(dockStatus([first]).label, '10 条未读，处理中，64%')
  b.set({ unread: 4, state: 'paused', progress: 26 })
  assert.equal(dockStatus([first, second]).label, '10 条未读，已暂停，26%')
  b.set({ progress: 23 })
  assert.equal(dockStatus([second, first]).progress, 23)
  assert.equal(dockStatus([first, second]).progress, 64)
  a.clear()
  assert.equal(dockStatus([first, second]).label, '23%')
  b.clear()
})
test('a delayed close cannot clear a new session with the same window key', () => {
  const key = 'reused'
  const old = createDockScope(key)
  old.set({ unread: 5 })
  const current = createDockScope(key)
  current.set({ unread: 3 })
  old.clear()
  assert.equal(dockStatus([{ key }]).unread, 3)
  current.clear()
  assert.equal(dockStatus([{ key }]).label, '')
})
