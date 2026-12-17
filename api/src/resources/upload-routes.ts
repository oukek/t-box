import type { FastifyInstance } from 'fastify'
import type { PlatformService } from '../platform/service.js'
import type { ApplicationFiles } from './application-files.js'
import { transferFence } from '../application-platform/transfer-runs.js'
import { ErrorCode } from '../error-codes.js'
import { bearer } from '../identity/service.js'
import { withRequestSignal } from '../request-lifetime.js'
import { partSize, uploadIdentity, UploadParts } from './upload-parts.js'

export function registerUploadRoutes(scope: FastifyInstance, platform: PlatformService, files: ApplicationFiles) {
  const parts = new UploadParts()
  const timer = setInterval(() => parts.sweep(), 60_000)
  timer.unref()
  scope.addHook('onClose', async () => clearInterval(timer))
  scope.route<{ Params: { id: string, key: string }, Querystring: Record<string, string> }>({
    method: ['GET', 'POST', 'DELETE'],
    url: '/api/v1/applications/:id/file-uploads/:key',
    bodyLimit: partSize,
    async handler(request, reply) {
      reply.header('Cache-Control', 'private, no-store')
      const actor = await platform.identity.authenticate(bearer(request.headers.authorization))
      const { id: app, key } = request.params
      let name: string
      try {
        name = decodeURIComponent(String(request.headers['x-file-name'] ?? ''))
      } catch {
        throw ErrorCode.INVALID_UPLOAD()
      }
      const proof = request.headers['x-task-lease']
      if (request.query.shared !== undefined && proof === undefined) {
        throw ErrorCode.APP_RUNTIME_EXPIRED()
      }
      const meta = uploadIdentity(actor.user.id, app, key, name, request.query, proof !== undefined)
      const fence = transferFence(proof, actor.user.id, app, meta.generation, 'upload', { ...meta, name })
      const { generation, id } = meta
      if (await files.context(actor, app) !== generation) {
        throw ErrorCode.APP_RUNTIME_EXPIRED()
      }
      if (fence) {
        if (fence.id !== key || request.method === 'DELETE') {
          throw ErrorCode.INVALID_ARGUMENTS()
        }
        await platform.applications.transfers.check(fence)
      }
      if (request.method === 'DELETE') {
        parts.cancel(id)
        return reply.code(204).send()
      }
      const file = await files.committed(actor, app, generation, id)
      if (file) {
        return { data: { file, offset: meta.size } }
      }
      if (request.method === 'GET') {
        return { data: { offset: parts.offset(id) } }
      }
      if (!Buffer.isBuffer(request.body)) {
        throw ErrorCode.INVALID_UPLOAD()
      }
      const { offset, content } = parts.append(meta, Number(request.query.offset), request.body)
      if (!content) {
        if (fence) {
          await platform.applications.transfers.check(fence, Math.floor(offset * 100 / meta.size))
        }
        return { data: { offset } }
      }
      // Once all bytes have arrived, losing the client must not abandon the commit.
      const result = fence
        ? await files.commitUpload(actor, app, generation, id, name, content, new AbortController().signal, (db) => platform.applications.transfers.finish(db, fence, id, 'upload'))
        : await withRequestSignal(reply, (signal) => files.commitUpload(actor, app, generation, id, name, content, signal))
      parts.cancel(id)
      return { data: { file: result, offset } }
    },
  })
}
