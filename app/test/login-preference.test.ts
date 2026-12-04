import assert from 'node:assert/strict'
import { test } from 'node:test'
import { availableLogin, preferredLogin } from '../src/features/identity/loginPreference'

test('iOS and installed PWA prefer phone; normal browsers and WeChat prefer WeChat', () => {
  assert.equal(preferredLogin({ nativePlatform: 'ios', pwa: false, wechat: false }), 'phone')
  assert.equal(preferredLogin({ pwa: true, wechat: false }), 'phone')
  assert.equal(preferredLogin({ pwa: false, wechat: false }), 'wechat')
  assert.equal(preferredLogin({ nativePlatform: 'android', pwa: false, wechat: false }), 'wechat')
  assert.equal(preferredLogin({ nativePlatform: 'ios', pwa: true, wechat: true }), 'wechat')
})

test('unavailable login providers never become the fallback, regardless of platform preference', () => {
  for (const preferred of ['phone', 'wechat'] as const) {
    assert.equal(availableLogin(preferred, { phone: false, wechat: false }), null)
    assert.equal(availableLogin(preferred, { phone: true, wechat: false }), 'phone')
    assert.equal(availableLogin(preferred, { phone: false, wechat: true }), 'wechat')
    assert.equal(availableLogin(preferred, { phone: true, wechat: true }), preferred)
  }
})
