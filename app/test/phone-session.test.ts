import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('phone sessions persist across reload and binding the same user preserves account data', async () => {
  const dom = new JSDOM('', { url: 'https://tboxos.cn/' })
  let reloads = 0
  const globals = ['window', 'navigator', 'localStorage', 'sessionStorage', 'location'] as const
  const before = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, value: key === 'location'
      ? { reload: () => {
          reloads++
        } }
      : dom.window[key] })
  }
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, watch: null }, logLevel: 'silent' })
  try {
    const session = await server.ssrLoadModule('/src/core/session.ts')
    const user = { id: 'phone-user', username: 'phone_fixture', nickname: '用户1000', createdAt: '2026-12-03T00:00:00.000Z' }
    session.setSession({ token: 'phone-token', user })
    assert.equal(localStorage.getItem('tbox.identity.wechat.v1'), 'phone-token')
    const reloaded = await server.ssrLoadModule('/src/core/session.ts?phone-resume')
    assert.equal(reloaded.identity.token, 'phone-token')
    assert.equal(reloaded.restoreLocalIdentity(), true)
    assert.equal(reloaded.identity.user.id, user.id)
    reloaded.setSession({ token: 'wechat-bound-token', user: { ...user, nickname: '原账号' } })
    assert.equal(reloaded.identity.user.id, user.id)
    assert.equal(reloaded.identity.token, 'wechat-bound-token')
    reloaded.enterAccountSession({ token: 'other-token', user: { ...user, id: 'other-user', nickname: '独立账号' } })
    assert.equal(reloads, 1)
    assert.equal(localStorage.getItem('tbox.identity.wechat.v1'), 'other-token')
    assert.equal(reloaded.identity.user.id, user.id, 'old running applications must not observe the destination identity before reload')
    assert.equal(reloaded.identity.token, 'wechat-bound-token', 'old in-flight requests retain the old token until reload')
  } finally {
    await server.close()
    dom.window.close()
    for (const key of globals) {
      const descriptor = before.get(key)
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})
