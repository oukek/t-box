import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopLayout } from '../src/core/desktop/desktopLayout'

test('iPad uses PC ordering only with a wide landscape workspace', () => {
  for (const tablet of [
    { userAgent: 'iPad Safari', platform: 'iPad', maxTouchPoints: 5 },
    { userAgent: 'Macintosh Safari', platform: 'MacIntel', maxTouchPoints: 5 },
  ]) {
    assert.equal(desktopLayout(tablet, { width: 1180, height: 820 }), 'pc')
    assert.equal(desktopLayout(tablet, { width: 1024, height: 1366 }), 'mobile')
    assert.equal(desktopLayout(tablet, { width: 720, height: 600, landscape: true }), 'mobile')
    assert.equal(desktopLayout(tablet, { width: 950, height: 700, landscape: false }), 'mobile')
  }
})

test('resizing a computer or rotating a phone never selects the other layout', () => {
  const computer = { userAgent: 'Macintosh Safari', platform: 'MacIntel', maxTouchPoints: 0 }
  const phone = { userAgent: 'iPhone Safari', platform: 'iPhone', maxTouchPoints: 5 }
  assert.equal(desktopLayout(computer, { width: 498, height: 721 }), 'pc')
  assert.equal(desktopLayout(phone, { width: 932, height: 430, landscape: true }), 'mobile')
})
