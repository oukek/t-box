import assert from 'node:assert/strict'
import test from 'node:test'
import { readSession, writeSession } from '../src/core/desktop/windows/sessionJournal'
import { windowSessionKeys } from '../src/core/desktop/windows/windowSession'

test('iPad shares a window stack across layouts without merging accounts, clients or other devices', () => {
  const { key, legacyKeys } = windowSessionKeys('web', 'pc', true, 'alice')
  assert.equal(key, windowSessionKeys('web', 'mobile', true, 'alice').key)
  assert.equal(legacyKeys.length, 2)
  assert.equal(new Set([
    key,
    ...legacyKeys,
    windowSessionKeys('web', 'pc', true, 'bob').key,
    windowSessionKeys('web', 'pc', true).key,
    windowSessionKeys('pwa', 'pc', true, 'alice').key,
  ]).size, 6)
  assert.equal(windowSessionKeys('web', 'pc', false, 'alice').key, legacyKeys[0])
  assert.equal(windowSessionKeys('web', 'mobile', false, 'alice').key, legacyKeys[1])
  assert.deepEqual(windowSessionKeys('mac', 'pc', true, 'alice'), windowSessionKeys('mac', 'pc', false, 'alice'))
})

test('migrate the newest iPad orientation once, including an empty stack after closing all windows', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const records = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => records.get(k) ?? null,
    setItem: (k: string, v: string) => records.set(k, v),
  } })
  try {
    const { key, legacyKeys } = windowSessionKeys('web', 'mobile', true, 'a')
    records.set(legacyKeys[0]!, JSON.stringify({ at: 10, value: 'old' }))
    records.set(legacyKeys[1]!, JSON.stringify({ at: 20, value: 'latest' }))
    assert.equal(await readSession(key, legacyKeys), 'latest')
    records.set(legacyKeys[0]!, JSON.stringify({ at: 30, value: '[]' }))
    assert.equal(await readSession(key, legacyKeys), '[]')
    assert.equal(await writeSession(key, '[]'), true)
    records.set(legacyKeys[1]!, JSON.stringify({ at: Date.now() + 1, value: 'stale' }))
    assert.equal(await readSession(key, legacyKeys), '[]')
    const other = windowSessionKeys('web', 'mobile', true, 'b')
    assert.equal(await readSession(other.key, other.legacyKeys), null)
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, 'localStorage', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage')
    }
  }
})
