import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preferredLogin } from '../src/features/identity/loginPreference'

test('iOS and installed PWA prefer phone; normal browsers and WeChat prefer WeChat', () => {
  assert.equal(preferredLogin({ nativePlatform: 'ios', pwa: false, wechat: false }), 'phone')
  assert.equal(preferredLogin({ pwa: true, wechat: false }), 'phone')
  assert.equal(preferredLogin({ pwa: false, wechat: false }), 'wechat')
  assert.equal(preferredLogin({ nativePlatform: 'android', pwa: false, wechat: false }), 'wechat')
  assert.equal(preferredLogin({ nativePlatform: 'ios', pwa: true, wechat: true }), 'wechat')
})
