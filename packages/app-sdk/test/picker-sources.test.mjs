import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickerOptions } from '../dist/browser-picker.js'

test('picker sources preserve menu order and file type constraints', () => {
  const combined = pickerOptions({ sources: ['files', 'camera', 'photos', 'camera'] })
  assert.deepEqual(combined.sources, ['files', 'camera', 'photos'])
  assert.equal(combined.accept, '')
  assert.equal(pickerOptions({ sources: ['camera', 'photos'] }).accept, 'image/*')
  assert.equal(pickerOptions({ sources: ['camera'], accept: 'image/png' }).accept, 'image/png')
  assert.equal(pickerOptions({ source: 'photos' }).accept, 'image/*')
  assert.deepEqual(pickerOptions(combined), combined)
})

test('invalid or ambiguous picker sources fail before opening the picker', () => {
  for (const options of [{ sources: [] }, { sources: 'camera' }, { sources: ['unknown'] }, { sources: ['files'], source: 'photos' }]) {
    assert.throws(() => pickerOptions(options))
  }
})
