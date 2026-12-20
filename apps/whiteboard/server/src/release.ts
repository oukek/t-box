import type { AppRelease } from '@t-box/app-contracts'
import { manifest } from '@t-box/whiteboard-contracts'

export const applicationRelease: AppRelease = {
  appId: manifest.id,
  releaseId: manifest.id + '-' + manifest.version,
  manifest,
  protocol: 1,
  kind: 'system',
  defaultInstalled: true,
  guestAccess: 'local',
  platforms: ['web', 'ios', 'android'],
  runtime: { type: 'web', entryUrl: 'http://localhost:5189/', integrity: 'sha256-' + '0'.repeat(64) },
  backend: { type: 'local', binding: manifest.id },
  permissions: [
    'storage',
    'whiteboard.list',
    'whiteboard.load',
    'whiteboard.save',
    'whiteboard.versions',
    'whiteboard.eligibility',
    'whiteboard.generate',
    'whiteboard.asset',
    'whiteboard.upload',
    'shares.receive.images',
    'shares.receive.files',
    'shares.receive.text',
  ],
  receiveFileTypes: ['image/png', 'image/jpeg', 'image/webp', '.arkboard'],
  clientTools: [],
}
