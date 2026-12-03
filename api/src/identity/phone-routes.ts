import type { FastifyInstance } from 'fastify'
import type { PlatformService } from '../platform/service.js'
import { ErrorCode } from '../error-codes.js'
import { deviceLabel } from './security.js'
import { bearer } from './service.js'
import { sessionDevice } from './session-policy.js'

export function registerPhoneLogin(app: FastifyInstance, platform: Pick<PlatformService, 'identity' | 'phoneLogin'>) {
  app.register(async (scope) => {
    scope.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store')
    })
    scope.get('/configuration', async () => ({ data: { enabled: await platform.phoneLogin.loginAvailable() } }))
    scope.get('/status', async (request) => ({ data: await platform.phoneLogin.status(await platform.identity.authenticate(bearer(request.headers.authorization))) }))
    scope.post('/select', async (request) => {
      if (!await platform.phoneLogin.enabled()) {
        throw ErrorCode.SMS_DISABLED()
      }
      return { data: await platform.identity.accounts.redeem(request.body) }
    })
    scope.post('/bind/confirm', async (request) => {
      if (!await platform.phoneLogin.enabled()) {
        throw ErrorCode.SMS_DISABLED()
      }
      return { data: await platform.identity.accounts.redeem(request.body, await platform.identity.authenticate(bearer(request.headers.authorization))) }
    })
    scope.post('/send', async (request) => ({ data: await platform.phoneLogin.send(request.body, request.ip) }))
    scope.post('/login', async (request) => ({ data: await platform.phoneLogin.verify(request.body, request.ip, sessionDevice(deviceLabel(request.headers['user-agent']), request.headers['x-tbox-client'])) }))
    scope.post('/bind/send', async (request) => ({ data: await platform.phoneLogin.send(request.body, request.ip, await platform.identity.authenticate(bearer(request.headers.authorization))) }))
    scope.post('/bind', async (request) => ({ data: await platform.phoneLogin.verify(request.body, request.ip, '', await platform.identity.authenticate(bearer(request.headers.authorization))) }))
  }, { prefix: '/api/v1/auth/phone' })
}
