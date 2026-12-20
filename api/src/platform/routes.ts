import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { PlatformService } from './service.js'
import { registerCaptureTranslation } from '@t-box/images-server'
import { registerLedger } from '@t-box/ledger-server'
import { momentsRoutes } from '@t-box/moments-server'
import { collectorRoutes } from '@t-box/shop-tools-server'
import { registerApplicationRoutes } from '../application-platform/routes-adapter.js'
import { ErrorCode } from '../error-codes.js'
import { registerAppleLogin } from '../identity/apple-routes.js'
import { registerPhoneLogin } from '../identity/phone-routes.js'
import { deviceLabel } from '../identity/security.js'
import { bearer } from '../identity/service.js'
import { sessionDevice } from '../identity/session-policy.js'
import { registerWechatLogin } from '../identity/wechat-routes.js'
import { registerPush } from '../notifications/push.js'
import { registerPromotions } from '../promotions/routes.js'

export function registerPlatform(app: FastifyInstance, p: PlatformService) {
  registerPhoneLogin(app, p)
  const appleAvailable = registerAppleLogin(app, p.identity)
  const principal = (req: FastifyRequest) =>
    p.identity.authenticate(bearer(req.headers.authorization))
  registerPush(app, p.notifications, principal)
  registerCaptureTranslation(app, p.translation, principal)
  app.get<{ Querystring: { filter?: string, cursor?: string } }>('/api/v1/notifications', async (req, reply) => {
    if ((req.query.filter !== undefined && !['all', 'unread'].includes(req.query.filter)) || (req.query.cursor !== undefined && typeof req.query.cursor !== 'string')) {
      throw ErrorCode.INVALID_ARGUMENTS('通知筛选或分页参数不正确')
    }
    reply.header('Cache-Control', 'no-store')
    return { data: await p.notifications.list(await principal(req), { ios: req.headers['x-tbox-client'] === 'ios', unread: req.query.filter === 'unread', cursor: req.query.cursor }) }
  })
  app.get<{ Params: { id: string } }>('/api/v1/notifications/:id/available', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.notifications.reminderAvailable(await principal(req), req.params.id) }
  })
  app.patch<{ Body: { key: string } }>('/api/v1/notifications/reminders/read', async (req, reply) => {
    if (!req.body || Object.keys(req.body).some((key) => key !== 'key') || typeof req.body.key !== 'string') {
      throw ErrorCode.INVALID_ARGUMENTS()
    }
    await p.notifications.readReminder(await principal(req), req.body.key)
    return reply.code(204).send()
  })
  app.patch('/api/v1/notifications/read', async (req, reply) => {
    await p.notifications.read(await principal(req))
    return reply.code(204).send()
  })
  app.patch<{ Params: { id: string }, Body: { read?: boolean } }>('/api/v1/notifications/:id/read', async (req, reply) => {
    if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => key !== 'read') || (req.body.read !== undefined && typeof req.body.read !== 'boolean'))) {
      throw ErrorCode.INVALID_ARGUMENTS()
    }
    await p.notifications.read(await principal(req), req.params.id, req.body?.read !== false)
    return reply.code(204).send()
  })
  registerApplicationRoutes(app, 'moments', momentsRoutes(p.moments), principal, (userId, appId) => p.applications.subject(userId, appId))
  registerApplicationRoutes(app, 'shop-tools', collectorRoutes(p.shopCatalog), principal, (userId, appId) => p.applications.subject(userId, appId))
  app.post('/api/v1/auth/password/login', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.identity.login(req.body, req.ip, sessionDevice(deviceLabel(req.headers['user-agent']), req.headers['x-tbox-client']), true) }
  })
  app.register(async (scope) => {
    scope.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store')
    })
    scope.post('/start', async (req) => ({ data: await p.loginHandoff.start(req.body, req.ip) }))
    scope.post('/approve', async (req, reply) => {
      await p.loginHandoff.approve(req.body, bearer(req.headers.authorization))
      return reply.code(204).send()
    })
    scope.post('/redeem', async (req) => ({ data: await p.loginHandoff.redeem(req.body, req.headers['x-tbox-client']) }))
  }, { prefix: '/api/v1/auth/handoff' })
  app.get('/api/v1/auth/accounts', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.identity.accounts.list(await principal(req)) }
  })
  app.post('/api/v1/auth/accounts/switch', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.identity.accounts.switch(req.body, await principal(req), sessionDevice(deviceLabel(req.headers['user-agent']), req.headers['x-tbox-client'])) }
  })
  app.post('/api/v1/auth/accounts/unbind', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const actor = await principal(req)
    const wechat = await p.wechatLogin?.configuration.view()
    return { data: await p.identity.accounts.unbind(req.body, actor, {
      phone: await p.phoneLogin.enabled(),
      apple: appleAvailable(req.headers['x-tbox-client']),
      wechatAppId: wechat?.enabled && wechat.hasAppSecret && wechat.frontendUrl ? wechat.appId : undefined,
    }) }
  })
  app.post('/api/v1/auth/account/deactivation/prepare', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.identity.deactivation.prepare(await principal(req)) }
  })
  app.post('/api/v1/auth/account/deactivation', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.identity.deactivation.confirm(req.body, await principal(req)) }
  })
  registerWechatLogin(app, p)
  registerPromotions(app, p)
  app.get('/api/v1/auth/me', async (req) => ({
    data: await p.identity.current(bearer(req.headers.authorization), req.headers['x-tbox-client']),
  }))
  app.patch('/api/v1/auth/me', async (req) => ({
    data: await p.identity.updateProfile(await principal(req), req.body),
  }))
  app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 }, (_request, body, done) => done(null, body))
    scope.post('/api/v1/auth/avatar', { bodyLimit: 2 * 1024 * 1024, onRequest: async (req) => {
      await principal(req)
    } }, async (req) => {
      if (!Buffer.isBuffer(req.body)) {
        throw ErrorCode.PROFILE_AVATAR_INVALID()
      }
      return { data: await p.avatars.upload(await principal(req), req.body) }
    })
  })
  app.delete('/api/v1/auth/avatar', async (req) => ({ data: await p.avatars.reset(await principal(req)) }))
  app.get<{ Params: { id: string } }>('/api/v1/users/:id/avatar', async (req, reply) => {
    return reply.header('Cache-Control', 'public, max-age=300').header('X-Content-Type-Options', 'nosniff').type('image/webp').send(await p.avatars.read(req.params.id))
  })
  app.delete('/api/v1/auth/session', async (req, reply) => {
    await p.identity.logout(await principal(req))
    return reply.code(204).send()
  })
  app.get('/api/v1/auth/sessions', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await p.accountSecurity.sessions(await principal(req)) }
  })
  app.delete<{ Params: { id: string } }>('/api/v1/auth/sessions/:id', async (req) => ({ data: await p.accountSecurity.revoke(await principal(req), req.params.id) }))
  app.delete('/api/v1/auth/sessions', async (req, reply) => {
    await p.accountSecurity.revokeOthers(await principal(req))
    return reply.code(204).send()
  })
  registerLedger(app, p)
}
