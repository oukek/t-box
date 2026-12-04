import type { ApplicationRoute } from '@t-box/server-foundation/application-route'
import type { ShopCatalog } from './catalog.js'

export function collectorRoutes(service: ShopCatalog): ApplicationRoute[] {
  return [{
    path: '/api/v1/collector/products',
    access: 'account',
    bodyLimit: 1600000,
    async execute(body, { subject }) {
      return { data: await service.collect(subject, (body as { products?: unknown })?.products) }
    },
  }]
}
