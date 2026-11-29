import type { AppRelease } from '@t-box/app-contracts'
import { manifest } from '@t-box/moments-contracts'

export const applicationRelease: AppRelease = {
  appId: 'moments',
  releaseId: `moments-${manifest.version}`,
  manifest,
  protocol: 1,
  kind: 'user',
  platforms: ['web', 'ios', 'android'],
  runtime: {
    type: 'web',
    entryUrl: 'http://localhost:5187/',
    integrity: 'sha256-' + '0'.repeat(64),
  },
  backend: { type: 'local', binding: 'moments' },
  permissions: [
    'moments.list',
    'moments.save',
    'moments.share',
    'moments.revoke',
    'moments.read',
  ],
  clientTools: [],
  defaultInstalled: false,
}
