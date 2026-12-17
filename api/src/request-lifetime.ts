import type { FastifyReply } from 'fastify'

/** The response socket can close after the request body has already arrived. */
export async function withRequestSignal<T>(reply: FastifyReply, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  reply.raw.once('close', abort)
  try {
    if (reply.raw.destroyed) {
      abort()
    }
    controller.signal.throwIfAborted()
    return await run(controller.signal)
  } finally {
    reply.raw.off('close', abort)
  }
}
