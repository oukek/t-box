import type { ApplicationManifest } from '@t-box/app-contracts'
import { applicationIcon } from './icon.js'

export const manifest = {
  id: 'notes',
  name: '备忘录',
  quickActions: [{ id: 'create', title: '新建备忘录', requiresLogin: true, requiredGrants: ['notes.list', 'notes.save'] }],
  description: '随手写、列清单，把文字和照片记在一起',
  icon: 'file',
  iconAsset: applicationIcon,
  color: 'orange',
  version: '1.1.4',
  skillIds: [],
} as const satisfies ApplicationManifest
export * from './model.js'
