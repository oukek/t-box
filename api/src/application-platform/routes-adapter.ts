import type { Actor } from '@t-box/app-server-sdk'
import type { ApplicationRoute } from '@t-box/server-foundation/application-route'
import type { FastifyInstance, FastifyRequest } from 'fastify'

export function registerApplicationRoutes(app: FastifyInstance, appId: string, routes: readonly ApplicationRoute[], principal: (request: FastifyRequest) => Promise<Actor>, subject: (userId: string, appId: string) => string) {
  for (const route of routes) {
    app.post(route.path, { bodyLimit: route.bodyLimit, ...(route.rateLimit ? { config: { rateLimit: route.rateLimit } } : {}) }, async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const scopedSubject = route.access === 'account' ? subject((await principal(request)).user.id, appId) : ''
      const result = await route.execute(request.body, { subject: scopedSubject })
      if ('status' in result) {
        return reply.code(result.status).send({ error: result.error })
      }
      return result
    })
  }
}
