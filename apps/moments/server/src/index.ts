import type { ApplicationModule } from '@t-box/app-server-sdk'
import { manifest } from '@t-box/moments-contracts'

export function createMomentsModule(): ApplicationModule {
  return {
    id: 'moments',
    contractVersion: '1.0',
    manifest,
    skills: {},
    tools: {},
    interactions: [],
    navigation: { properties: {}, parse: () => ({}) },
  }
}

export { momentsEntities } from './entities.js'
export { applicationRelease } from './release.js'
export { momentsSchema } from './schema.js'

export { MomentsService } from './workspace.js'

export { accountLifecycle } from './account-lifecycle.js'

export { momentsRoutes } from './public-routes.js'
