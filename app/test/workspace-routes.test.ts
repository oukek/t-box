import assert from 'node:assert/strict'
import test from 'node:test'
import { browserDevice } from '@t-box/app-sdk'
import { clipboardRoutes, fileRoutes } from '../src/core/app-runtime/workspaceRoutes'
import { copyText } from '../src/core/clipboard'
import { canShareData, webDeviceCapabilities } from '../src/core/native-runtime/browserCapabilities'
import { deviceEnvironment } from '../src/core/native-runtime/host'

const file = new File(['123'], 'sample.csv', { type: 'text/csv' })
const browser = {
  platform: 'MacIntel',
  maxTouchPoints: 0,
  userAgent: 'Macintosh',
  share: async () => {},
  canShare: (data?: ShareData) => !!data?.text,
}

test('web phone hints exclude desktop iPad, touch PCs and Android tablets', () => {
  assert.equal(browserDevice({ ...browser, maxTouchPoints: 5 }).ipad, true)
  for (const device of [browser, { ...browser, maxTouchPoints: 5 }, { ...browser, platform: 'Win32', maxTouchPoints: 10 }, { ...browser, userAgent: 'Android 15' }]) {
    assert.deepEqual(webDeviceCapabilities(device), ['share.present'])
  }
  for (const userAgent of ['iPhone', 'Android 15 Mobile']) {
    assert.deepEqual(webDeviceCapabilities({ ...browser, userAgent }), ['phone.dial', 'share.present'])
  }
})

test('file sharing requires support for this payload and never substitutes a download silently', () => {
  assert.deepEqual(fileRoutes(file, true, browser), { save: 'native', share: 'native' })
  assert.deepEqual(fileRoutes(file, false, browser), { save: 'download', share: null })
  assert.deepEqual(fileRoutes(file, false, browser, undefined, false), { save: null, share: null })
  const files = { ...browser, canShare: (data?: ShareData) => data?.files?.[0] === file }
  assert.deepEqual(fileRoutes(file, false, files, async () => assert.fail()), { save: 'picker', share: 'web' })
  assert.equal(canShareData({ ...browser, canShare: () => {
    throw new Error('unsupported payload')
  } }, { files: [file] }), false)
  const legacy = { share: browser.share } as Navigator
  assert.equal(canShareData(legacy, { text: 'hello' }), true)
  assert.equal(canShareData(legacy, { files: [file] }), false)
})

test('clipboard detects read, text and PNG support independently', () => {
  assert.deepEqual(clipboardRoutes(undefined, undefined, false), { read: null, text: false, png: false })
  assert.deepEqual(clipboardRoutes({ readText: async () => '' }, undefined, true), { read: 'text', text: true, png: false })
  const api = { writeText: async () => {}, read: async () => [], write: async () => {} }
  assert.deepEqual(clipboardRoutes(api, { supports: () => true } as typeof ClipboardItem, false), { read: 'items', text: true, png: true })
  assert.equal(clipboardRoutes(api, { supports: () => false } as typeof ClipboardItem, false).png, false)
})

test('only declared unsupported web calendar calls advertise native guidance', async () => {
  for (const platform of ['web', 'macos', 'ios'] as const) {
    const env = await deviceEnvironment('sample', ['calendar.presentCreate', 'share.present'], {
      platform: () => platform,
      supported: async () => [],
      grants: async () => [],
      changeGrant: async () => {},
      invoke: async () => {},
    })
    assert.deepEqual(env.capabilities.filter((entry) => entry.fallback).map((entry) => entry.capability), platform === 'web' ? ['calendar.presentCreate'] : [])
  }
})

test('explicit clipboard denial never tries a legacy write', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const denied = new DOMException('Denied', 'NotAllowedError')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => {
    throw denied
  } } } })
  try {
    await assert.rejects(copyText('hello'), (error) => error === denied)
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'navigator', original)
    } else {
      Reflect.deleteProperty(globalThis, 'navigator')
    }
  }
})
