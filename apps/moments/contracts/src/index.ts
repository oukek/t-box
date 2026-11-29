import type { ApplicationManifest } from '@t-box/app-contracts'
import { applicationIcon } from './icon.js'

export const manifest = {
  id: 'moments',
  name: '片刻',
  description: '记录生活片段，补写后来，编成故事',
  icon: 'task',
  iconAsset: applicationIcon,
  color: 'violet',
  version: '1.0.2',
  skillIds: [],
} as const satisfies ApplicationManifest
export * from './model.js'
