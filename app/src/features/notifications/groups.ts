import type { SystemNotification } from '@t-box/app-contracts'

export function uniqueNotifications(items: readonly SystemNotification[]) {
  const seen = new Map<string, SystemNotification>()
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.set(item.id, item)
    }
  }
  return [...seen.values()]
}

export function notificationGroups(items: readonly SystemNotification[]) {
  const groups = new Map<string, SystemNotification[]>()
  for (const item of items) {
    const group = groups.get(item.sourceAppId)
    if (group) {
      group.push(item)
    } else {
      groups.set(item.sourceAppId, [item])
    }
  }
  return [...groups].map(([id, rows]) => ({ id, rows, unread: rows.filter((row) => !row.read).length }))
}
