import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { deviceApplicationScope, deviceStorageUsage } from '../src/core/app-runtime/deviceStorage'
import { grantSummary } from '../src/core/desktop/management/permissions'

test('usage is read-only, measures UTF-8 SDK values, and excludes other accounts, guests and applications', () => {
  const dom = new JSDOM('', { url: 'https://host.test/' })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = dom.window.localStorage
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  try {
    assert.deepEqual(deviceStorageUsage('editor', 'alice'), { records: 0, drafts: 0, bytes: 0 })
    assert.equal(storage.length, 0)
    for (const user of ['alice', 'bob', undefined]) {
      const scope = deviceApplicationScope('editor', user)
      storage.setItem(`tbox.app.editor.${scope}.config`, '"字"')
      storage.setItem(`tbox.drafts.v1.editor.${scope}.note`, '{}')
      storage.setItem(`tbox.app.other.${scope}.config`, '1234')
      storage.setItem(`tbox.app.editor.${scope}2.config`, '1234')
    }
    assert.deepEqual(deviceStorageUsage('editor', 'alice'), { records: 1, drafts: 1, bytes: 7 })
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() {
      throw new Error('storage denied')
    } })
    assert.equal(deviceStorageUsage('editor', 'alice'), undefined)
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, 'localStorage', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage')
    }
    dom.window.close()
  }
})

test('installation purposes group app-owned calls without claiming device consent', () => {
  assert.equal(grantSummary('editor', ['editor.save', 'editor.read', 'storage', 'events.updated', 'new.permission']), '应用内数据与功能、本机记录、应用事件、new.permission')
})
