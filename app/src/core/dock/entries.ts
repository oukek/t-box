import type { AppWindow } from '../desktop/windows/windowWorkspace'
import { dockStatus } from './status'

/** Pins control idle entries. Every running window stays reachable, including minimized windows. */
export function dockEntries<T extends Pick<AppWindow, 'appId' | 'key' | 'order'>>(
  pins: readonly string[],
  windows: readonly T[],
) {
  const groups = new Map<string, T[]>()
  for (const id of pins) {
    groups.set(id, [])
  }
  for (const item of windows) {
    const group = groups.get(item.appId)
    if (group) {
      group.push(item)
    } else {
      groups.set(item.appId, [item])
    }
  }
  return Array.from(groups, ([id, items]) => {
    items.sort((a, b) => b.order - a.order)
    return { id, items, status: dockStatus(items) }
  })
}
