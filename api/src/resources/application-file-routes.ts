import type { FastifyInstance } from 'fastify'
import type { PlatformService } from '../platform/service.js'
import { transferFence } from '../application-platform/transfer-runs.js'
import { ErrorCode } from '../error-codes.js'
import { bearer } from '../identity/service.js'
import { withRequestSignal } from '../request-lifetime.js'
import { ApplicationFiles } from './application-files.js'
import { MAX_RESOURCE_SIZE } from './service.js'
import { registerUploadRoutes } from './upload-routes.js'

export function registerApplicationFiles(
  app: FastifyInstance,
  platform: PlatformService,
) {
  const files = new ApplicationFiles(platform.applications, platform.resources)
  app.get<{ Params: { id: string }, Querystring: { after?: string } }>(
    '/api/v1/host/file-grants/:id',
    async (request, reply) => {
      const actor = await platform.identity.authenticate(bearer(request.headers.authorization))
      reply.header('Cache-Control', 'private, no-store')
      return { data: await files.retained(actor, request.params.id, request.query.after) }
    },
  )
  app.post<{ Params: { id: string, resourceId: string }, Body: { generation: number } }>(
    '/api/v1/host/file-grants/:id/:resourceId',
    async (request, reply) => {
      const actor = await platform.identity.authenticate(bearer(request.headers.authorization))
      await files.restore(actor, request.params.id, request.body?.generation, request.params.resourceId)
      return reply.code(204).send()
    },
  )
  app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: MAX_RESOURCE_SIZE },
      (_request, body, done) => done(null, body),
    )
    registerUploadRoutes(scope, platform, files)
    scope.post<{ Params: { id: string } }>(
      '/api/v1/applications/:id/files',
      {
        bodyLimit: MAX_RESOURCE_SIZE,
        onRequest: async (request) => {
          await platform.identity.authenticate(
            bearer(request.headers.authorization),
          )
        },
      },
      async (request, reply) => {
        const actor = await platform.identity.authenticate(
          bearer(request.headers.authorization),
        )
        if (!Buffer.isBuffer(request.body)) {
          throw ErrorCode.INVALID_UPLOAD()
        }
        let name = '未命名文件'
        try {
          name = decodeURIComponent(
            String(request.headers['x-file-name'] || name),
          )
        } catch {}
        const file = await withRequestSignal(reply, (signal) => files.upload(
          actor,
          request.params.id,
          name,
          request.body as Buffer,
          signal,
        ))
        return reply.code(201).send({ data: file })
      },
    )
    scope.get<{ Params: { id: string, resourceId: string }, Querystring: { offset?: string } }>(
      '/api/v1/applications/:id/files/:resourceId',
      async (request, reply) => {
        const actor = await platform.identity.authenticate(
          bearer(request.headers.authorization),
        )
        reply.header('Cache-Control', 'private, no-store')
        const offset = request.query.offset
        if (offset !== undefined && (typeof offset !== 'string' || !/^(?:0|[1-9]\d{0,7})$/.test(offset))) {
          throw ErrorCode.INVALID_ARGUMENTS('文件下载位置无效')
        }
        const proof = request.headers['x-task-lease']
        const fence = proof === undefined
          ? undefined
          : transferFence(proof, actor.user.id, request.params.id, await files.context(actor, request.params.id), 'download', { fileId: request.params.resourceId })
        if (fence) {
          await platform.applications.transfers.check(fence)
        }
        const content = await files.read(actor, request.params.id, request.params.resourceId)
        if (offset === undefined) {
          return { data: content }
        }
        // Base64 boundaries must align to complete triples of input bytes.
        const start = Number(offset)
        if (start % 3 || start >= content.file.size) {
          throw ErrorCode.INVALID_ARGUMENTS('文件下载位置无效')
        }
        if (fence) {
          await platform.applications.transfers.check(fence, Math.min(99, Math.floor((start + 1536 * 1024) * 100 / content.file.size)))
        }
        const index = start / 3 * 4
        return { data: { file: content.file, offset: start, base64: content.base64.slice(index, index + 2 * 1024 * 1024) } }
      },
    )
  })
}
