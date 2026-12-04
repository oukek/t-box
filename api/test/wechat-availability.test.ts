import type { PlatformService } from '../src/platform/service.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import { registerWechatLogin } from '../src/identity/wechat-routes.js'

test('public WeChat availability hides missing or incomplete providers and never exposes configuration', async () => {
  const valid = { enabled: true, appId: 'fixture-app', hasAppSecret: true, frontendUrl: 'https://fixture.test/', revision: 1 }
  for (const [configuration, expected] of [[null, false], [valid, true], [{ ...valid, enabled: false }, false], [{ ...valid, hasAppSecret: false }, false], [{ ...valid, appId: '' }, false], [{ ...valid, frontendUrl: '' }, false]] as const) {
    const app = Fastify()
    registerWechatLogin(app, { wechatLogin: configuration ? { configuration: { view: async () => configuration } } : undefined } as unknown as PlatformService)
    try {
      const result = await app.inject('/api/v1/auth/wechat/configuration')
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.json(), { data: { enabled: expected } })
      assert.equal(result.headers['cache-control'], 'no-store')
    } finally {
      await app.close()
    }
  }
})
