import type { ApplicationActionCall } from '@t-box/app-contracts'
import type { FastifyInstance } from 'fastify'
import type { Actor } from '../application-sdk/contracts.js'
import type { ApplicationPlatform } from './service.js'
import { validId } from '@t-box/app-contracts'
import { ErrorCode } from '../error-codes.js'
import { applicationActor } from './actor-context.js'

const binding = (value: { releaseId?: unknown, generation?: unknown }) =>
  typeof value.releaseId === 'string' && value.releaseId.length > 0 && value.releaseId.length <= 256 && Number.isSafeInteger(value.generation)

export function registerCrossApplicationActions(app: FastifyInstance, service: ApplicationPlatform, actor: (authorization: string | undefined) => Promise<Actor>) {
  app.get<{ Params: { id: string }, Querystring: { releaseId: string, generation: string } }>('/api/v1/app-actions/:id', async (request, reply) => {
    const account = await actor(request.headers.authorization)
    const { id: appId } = request.params
    const { releaseId, generation } = request.query
    const source = { appId, releaseId, generation: Number(generation) }
    if (!validId(appId) || !/^[1-9]\d*$/.test(generation) || !binding(source)) {
      throw ErrorCode.INVALID_APP_INVOCATION()
    }
    reply.header('Cache-Control', 'no-store')
    return { data: await service.crossApplicationActions(account.user.id, source) }
  })

  app.post<{ Params: { id: string }, Body: ApplicationActionCall & { sourceSubject?: string, sourceReleaseId: string, sourceGeneration: number, releaseId: string, generation: number } }>('/api/v1/app-actions/:id', { bodyLimit: 65536 }, async (request, reply) => {
    const account = await actor(request.headers.authorization)
    const value = request.body
    const appId = request.params.id
    if (!validId(appId) || !value || Object.keys(value).some((key) => !['appId', 'actionId', 'version', 'arguments', 'sourceSubject', 'sourceReleaseId', 'sourceGeneration', 'releaseId', 'generation'].includes(key)) || !validId(value.appId) || !validId(value.actionId) || !Number.isSafeInteger(value.version) || !binding(value) || !value.arguments || typeof value.arguments !== 'object' || Array.isArray(value.arguments)) {
      throw ErrorCode.INVALID_APP_INVOCATION()
    }
    const source = { appId, releaseId: value.sourceReleaseId, generation: value.sourceGeneration }
    if (!binding(source)) {
      throw ErrorCode.INVALID_APP_INVOCATION()
    }
    const key = request.headers['idempotency-key']
    if (typeof key !== 'string' || !/^[\w-]{1,80}$/.test(key)) {
      throw ErrorCode.REQUEST_KEY_REQUIRED('调用标识无效')
    }
    const actions = await service.crossApplicationActions(account.user.id, source)
    const action = actions.find((item) => item.appId === value.appId && item.id === value.actionId && item.version === value.version && item.releaseId === value.releaseId && item.generation === value.generation)
    if (!action) {
      throw ErrorCode.APP_PERMISSION_DENIED('动作未开放、授权或安装状态已变化')
    }
    reply.header('Cache-Control', 'no-store')
    if (action.effect === 'write') {
      if (key.length < 8) {
        throw ErrorCode.REQUEST_KEY_REQUIRED('调用标识至少需要 8 个字符')
      }
      if (value.sourceSubject !== service.subject(account.user.id, appId)) {
        throw ErrorCode.APP_PERMISSION_DENIED()
      }
      const controller = new AbortController()
      const abort = () => controller.abort()
      reply.raw.once('close', abort)
      if (reply.raw.destroyed) {
        abort()
      }
      try {
        const data = await service.writes.execute(account.user.id, source, action, value.arguments, key, controller.signal)
        return { data }
      } finally {
        reply.raw.off('close', abort)
      }
    }
    const result = await applicationActor.run(account, () => service.invoke(account.user.id, action.appId, action.releaseId, action.generation, action.id, value.arguments, key))
    return { data: result ?? null }
  })
}
