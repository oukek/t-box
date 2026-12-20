import assert from 'node:assert/strict'
import { test } from 'node:test'
import { documentSizes, validSize } from '../src/core/desktop/quick/documentSize'

test('quick documents only accept a bounded per-action size with no arbitrary window properties', () => {
  const size = { width: 640, height: 460 }
  assert.equal(validSize(size), true)
  for (const invalid of [{ width: 349 }, { height: 359 }, { width: 3841 }, { height: 2161 }, { width: 800.5 }, { height: '400' }]) {
    assert.equal(validSize({ ...size, ...invalid }), false)
  }
  const key = 'action:sketch:quick'
  assert.deepEqual(documentSizes({ [key]: { ...size, title: 'discard' }, 'action:unknown': size, 'app:other:action': size, 'action:other:key': { ...size, width: 0 } }), { [key]: size })
  assert.equal(documentSizes({}), undefined)
  assert.equal(documentSizes(null), undefined)
  assert.equal(Object.keys(documentSizes(Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['action:example:key' + i, size])))!).length, 64)
})
