import type { ApplicationManifest } from '@t-box/app-contracts'
import { applicationIcon } from './icon.js'
import { boardId as isBoardId } from './model.js'

export * from './diagram.js'
export * from './error-codes.js'
export * from './model.js'
export const manifest = {
  id: 'whiteboard',
  name: '画板',
  description: '随手画图、标注截图，整理流程和思维导图，随时继续编辑。',
  icon: 'edit',
  iconAsset: applicationIcon,
  color: 'green',
  version: '1.0.0',
  skillIds: [],
  quickActions: [
    { id: 'draw', title: '随手画板' },
    { id: 'flow', title: '新建流程图' },
    { id: 'mind', title: '新建思维导图' },
    { id: 'recent', title: '最近画板' },
  ],
  quickInput: { action: 'draw', search: true },
} as const satisfies ApplicationManifest
export function parseBoardParams(value: unknown): Record<string, string> {
  const { boardId, start, documentWindow } = (value || {}) as Record<string, unknown>
  const result: Record<string, string> = {}
  if (isBoardId(boardId)) {
    result.boardId = boardId
  }
  if (typeof start === 'string' && ['draw', 'flow', 'mind', 'recent', 'continue'].includes(start)) {
    result.start = start
  }
  if (documentWindow === '1') {
    result.documentWindow = '1'
  }
  return result
}
