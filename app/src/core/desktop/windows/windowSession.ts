import type { MarketEntry } from '@t-box/app-contracts'
import type { WindowBounds, WindowLayout } from './geometry'
import type { AppWindow } from './windowWorkspace'
import { validRestoreParams, validWindowState } from './restorePoints'

interface SavedWindow {
  checkpoint?: AppWindow['checkpoint']
  space: number
  key: string
  appId: string
  binding: string
  params: Record<string, string>
  normal: WindowBounds | null
  layout: WindowLayout
  display: AppWindow['display']
}

const limit = 30
export function windowSessionKey(client: string, layout: string, user?: string) {
  return `tbox.windows.v1:${client}:${layout}:${user ? 'account:' + encodeURIComponent(user) : 'guest'}`
}

export function windowSessionKeys(client: string, layout: 'pc' | 'mobile', ipad: boolean, user?: string) {
  const current = windowSessionKey(client, layout, user)
  if (!ipad || client === 'mac') {
    return { key: current, legacyKeys: [] }
  }
  return {
    key: windowSessionKey(client, 'ipad', user),
    legacyKeys: [current, windowSessionKey(client, layout === 'pc' ? 'mobile' : 'pc', user)],
  }
}

export function windowBinding(entry?: MarketEntry) {
  const installation = entry?.installation
  const release = entry?.installedRelease ?? entry?.release
  if (!installation || installation.status !== 'active' || !release || installation.releaseId !== release.releaseId || installation.appId !== release.appId) {
    return
  }
  return JSON.stringify([entry.localOnly === true, installation.generation, entry.localBinding?.subject, [...new Set(installation.grants)].sort()])
}

export function snapshotWindows(items: readonly AppWindow[], activeKey: string | undefined, bindingFor: (item: AppWindow) => string | undefined, spaces: readonly number[] = [1], currentSpace = 1) {
  const windows: SavedWindow[] = []
  for (const item of [...items].sort((a, b) => a.order - b.order)) {
    const binding = bindingFor(item)
    if (!binding || item.restoreRevoked || item.restoreParams === null || item.destination.params?.incomingShare) {
      continue
    }
    // Never copy unsolicited URL parameters, document titles, or inferred form contents.
    const params = item.restoreParams ?? {}
    if (item.key !== item.appId && !item.restoreParams && Object.keys(item.destination.params ?? {}).length) {
      continue
    }
    const { key, appId, normal, layout, display } = item
    windows.push({ checkpoint: item.checkpoint, space: item.space, key, appId, binding, params, normal, layout, display })
  }
  return JSON.stringify({ spaces, currentSpace, activeKey, windows: windows.slice(-limit) })
}

function boundsValid(bounds: WindowBounds | null) {
  return bounds === null || (!!bounds && [bounds.width, bounds.height, bounds.x, bounds.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 100000) && bounds.width > 0 && bounds.height > 0)
}

export function readWindowSession(raw: string | null, bindingFor: (appId: string) => string | undefined) {
  const windows: SavedWindow[] = []
  let spaces = [1]
  let currentSpace = 1
  let activeKey: string | undefined
  try {
    const data = raw && raw.length <= 256000 + limit * 33000 && JSON.parse(raw)
    if (Array.isArray(data?.windows) && data.windows.length <= limit) {
      if (Array.isArray(data.spaces) && data.spaces.length && data.spaces.every((id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
        spaces = [...new Set<number>(data.spaces)]
        currentSpace = spaces.includes(data.currentSpace) ? data.currentSpace : spaces[0]!
      }
      const seen = new Set<string>()
      for (const row of data.windows as SavedWindow[]) {
        if (!row || typeof row.appId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(row.appId) ||
          typeof row.key !== 'string' || seen.has(row.key) || (row.key !== row.appId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.key)) ||
          typeof row.binding !== 'string' || row.binding !== bindingFor(row.appId) ||
          !['normal', 'maximized', 'left', 'right'].includes(row.layout) || !['visible', 'minimized'].includes(row.display) ||
          !boundsValid(row.normal) || !validRestoreParams(row.params)) {
          continue
        }
        if (row.checkpoint) {
          const { releaseId, fields } = row.checkpoint
          row.checkpoint = typeof releaseId === 'string' && validWindowState(fields) ? { releaseId, fields } : undefined
        }
        seen.add(row.key)
        row.space = spaces.includes(row.space) ? row.space : currentSpace
        windows.push(row)
        if (row.key === data.activeKey && row.display === 'visible') {
          activeKey = row.key
          currentSpace = row.space
        }
      }
      if (!activeKey && typeof data.activeKey === 'string') {
        activeKey = [...windows].reverse().find((row) => row.space === currentSpace && row.display === 'visible')?.key
      }
    }
  } catch { /* An unreadable snapshot must not block desktop startup. */ }
  return { windows, activeKey, spaces, currentSpace }
}
