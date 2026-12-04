import type { ApplicationModule } from '@t-box/app-server-sdk'
import { manifest } from '@t-box/notes-contracts'

export function createNotesModule(): ApplicationModule {
  return {
    id: 'notes',
    contractVersion: '1.0',
    manifest,
    skills: {},
    tools: {},
    interactions: [],
    navigation: { properties: {}, parse: () => ({}) },
  }
}

export { notesEntities } from './entities.js'
export { applicationRelease } from './release.js'
export { notesSchema } from './schema.js'

export { NotesService } from './workspace.js'

export { accountLifecycle } from './account-lifecycle.js'
