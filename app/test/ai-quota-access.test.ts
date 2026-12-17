import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('iOS suppresses quota notices while web opens the wallet; assistant placement is account-scoped with floating default', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' })
  const keys = ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'navigator', 'fetch'] as const
  const before = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of keys.filter((key) => key !== 'fetch')) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async () => new Response(JSON.stringify({ error: { code: 'QUOTA_INSUFFICIENT', message: '购买资源包' } }), { status: 402 }) })
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, watch: null }, logLevel: 'silent' })
  try {
    const { Capacitor } = await server.ssrLoadModule('@capacitor/core')
    const originalNative = Capacitor.isNativePlatform
    const originalPlatform = Capacitor.getPlatform
    try {
      const quota = await server.ssrLoadModule('/src/features/billing/quota-access.ts')
      const { request } = await server.ssrLoadModule('/src/core/network.ts')
      for (const native of [true, false]) {
        Capacitor.isNativePlatform = () => native
        Capacitor.getPlatform = () => native ? 'ios' : 'web'
        quota.quotaAccess.open = false
        await assert.rejects(request('/fixture'), (error: unknown) => {
          const failure = error as { message: string, code: string }
          assert.equal(failure.code, native ? 'SERVICE_UNAVAILABLE' : 'QUOTA_INSUFFICIENT')
          assert.equal(failure.message, native ? '此功能暂时不可用，请稍后再试' : '购买资源包')
          return true
        })
        assert.equal(quota.quotaAccess.open, !native)
        quota.quotaAccess.open = false
        await assert.rejects(request('/fixture', { canShowQuota: () => false }), { code: native ? 'SERVICE_UNAVAILABLE' : 'QUOTA_INSUFFICIENT' })
        assert.equal(quota.quotaAccess.open, false)
      }
      const { setSession } = await server.ssrLoadModule('/src/core/session.ts')
      const { preferences, setPreference } = await server.ssrLoadModule('/src/core/preferences.ts')
      const { nextTick } = await import('vue')
      const user = (id: string) => ({ token: id, user: { id, username: id, nickname: id } })
      setSession(user('a'))
      await nextTick()
      assert.equal(preferences.assistantPlacement, 'floating')
      setPreference('assistantPlacement', 'left')
      assert.equal(JSON.parse(localStorage.getItem('tbox.preferences.v1:a')!).assistantPlacement, 'left')
      setSession(user('b'))
      await nextTick()
      assert.equal(preferences.assistantPlacement, 'floating')
      setPreference('assistantPlacement', 'right')
      setSession(user('a'))
      await nextTick()
      assert.equal(preferences.assistantPlacement, 'left')
      setSession(null)
      await nextTick()
      assert.equal(preferences.assistantPlacement, 'floating')
    } finally {
      Capacitor.isNativePlatform = originalNative
      Capacitor.getPlatform = originalPlatform
    }
  } finally {
    await server.close()
    dom.window.close()
    for (const key of keys) {
      const descriptor = before.get(key)
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})
