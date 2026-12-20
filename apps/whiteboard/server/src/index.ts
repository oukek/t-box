import type { ApplicationModule } from '@t-box/app-server-sdk'
import { manifest, parseBoardParams } from '@t-box/whiteboard-contracts'

export function createWhiteboardModule(): ApplicationModule {
  return {
    id: manifest.id,
    contractVersion: '1.0',
    manifest,
    skills: {},
    tools: {},
    interactions: [],
    navigation: { properties: { boardId: { type: 'string' } }, parse: parseBoardParams },
  }
}
export { accountLifecycle } from './account-lifecycle.js'
export { whiteboardEntities } from './entities.js'
export type { DiagramPort } from './generation.js'
export { applicationRelease } from './release.js'
export { whiteboardSchema } from './schema.js'
export { WhiteboardService } from './workspace.js'
