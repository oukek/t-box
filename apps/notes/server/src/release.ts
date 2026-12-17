import type { AppRelease } from '@t-box/app-contracts'
import { manifest } from '@t-box/notes-contracts'

export const applicationRelease: AppRelease = {
  appId: 'notes',
  releaseId: `notes-${manifest.version}`,
  manifest,
  protocol: 1,
  kind: 'user',
  platforms: ['web', 'ios', 'android'],
  runtime: {
    type: 'web',
    entryUrl: 'http://localhost:5188/',
    integrity: 'sha256-' + '0'.repeat(64),
  },
  backend: { type: 'local', binding: 'notes' },
  permissions: ['actions.call', 'notes.list', 'notes.save', 'notes.purge', 'shares.receive.text', 'shares.receive.images', 'shares.receive.links'],
  clientTools: [],
  defaultInstalled: false,
}
