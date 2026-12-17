import type { ApplicationDockStatus } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

const states = { busy: '处理中', paused: '已暂停', error: '处理失败' }
const priority = { busy: 1, paused: 2, error: 3 }
const snapshots = shallowReactive(new Map<string, ApplicationDockStatus>())

function validCount(value: unknown, max: number) {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max)
}

export function createDockScope(key: string) {
  let owned: ApplicationDockStatus | undefined
  function clear() {
    if (owned && snapshots.get(key) === owned) {
      snapshots.delete(key)
    }
    owned = undefined
  }
  function set(value: Record<string, unknown>) {
    const { unread, progress, state } = value
    if (Object.keys(value).some((field) => !['unread', 'progress', 'state'].includes(field)) ||
      !validCount(unread, 999999) || !validCount(progress, 100) ||
      (state !== undefined && (typeof state !== 'string' || !Object.hasOwn(states, state)))) {
      throw SdkErrorCode.INVALID_ARGUMENTS('应用状态无效')
    }
    if (!unread && progress === undefined && state === undefined) {
      clear()
      return
    }
    owned = { unread, progress, state } as ApplicationDockStatus
    snapshots.set(key, owned)
  }
  return { set, clear }
}

// The caller supplies only this application's live windows, most recent first.
// Unread is an application total, not a delta or a per-document count.
export function dockStatus(windows: readonly { key: string }[]) {
  let unread = 0
  let current: ApplicationDockStatus | undefined
  for (const item of windows) {
    const snapshot = snapshots.get(item.key)
    if (!snapshot) {
      continue
    }
    unread = Math.max(unread, snapshot.unread ?? 0)
    if ((snapshot.state || snapshot.progress !== undefined) &&
      (!current || priority[snapshot.state ?? 'busy'] > priority[current.state ?? 'busy'])) {
      current = snapshot
    }
  }
  const progress = current?.progress
  const state = current?.state
  const detail = [
    state ? states[state] : '',
    progress === undefined ? '' : `${progress}%`,
  ].filter(Boolean).join('，')
  const label = [unread ? `${unread} 条未读` : '', detail].filter(Boolean).join('，')
  return { unread, progress, state, detail, label }
}
