import type { ApplicationRoute } from '@t-box/server-foundation/application-route'
import type { MomentsService } from './workspace.js'

export function momentsRoutes(service: MomentsService): ApplicationRoute[] {
  return [{
    path: '/api/v1/moments/shared',
    access: 'public',
    bodyLimit: 512,
    rateLimit: { max: 120, timeWindow: '1 minute' },
    async execute(value) {
      const body = value as { code?: unknown, index?: number } | null
      try {
        return { data: await service.readShare(body?.code, body?.index ?? 0) }
      } catch (error) {
        if ((error as { code?: string }).code !== 'MOMENTS_SHARE_UNAVAILABLE') {
          throw error
        }
        return { status: 404, error: { message: '分享码无效、内容已更新或分享已结束' } }
      }
    },
  }]
}
