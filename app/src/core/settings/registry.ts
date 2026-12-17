import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

interface Entry {
  id: string
  title: string
  registrationId: string
  open(): boolean
}
interface Owner {
  appId: string
  key: string
  order: number
}

const byWindow = shallowReactive(new Map<string, { appId: string, entries: readonly Entry[] }>())

/** A setting belongs to the app, but only a live registering window can handle it. */
export function settingsFor<T extends Owner>(windows: readonly T[], activeKey?: string) {
  const groups = new Map<string, Map<string, { item: T, entry: Entry }>>()
  const sorted = [...windows].sort((a, b) => Number(b.key === activeKey) - Number(a.key === activeKey) || b.order - a.order)
  for (const item of sorted) {
    const scope = byWindow.get(item.key)
    if (!scope || scope.appId !== item.appId) {
      continue
    }
    let rows = groups.get(item.appId)
    if (!rows) {
      rows = new Map()
      groups.set(item.appId, rows)
    }
    for (const entry of scope.entries) {
      if (!rows.has(entry.id)) {
        rows.set(entry.id, { item, entry })
      }
    }
  }
  return [...groups].map(([appId, rows]) => ({ appId, rows: [...rows.values()] }))
}

export function createSettingsScope(appId: string, key: string, active: () => boolean, send: (data: { registrationId: string, id: string }) => void) {
  let entries: readonly Entry[] = []
  function publish(next: readonly Entry[]) {
    if (!next.length) {
      if (byWindow.get(key)?.entries === entries) {
        byWindow.delete(key)
      }
    } else {
      byWindow.set(key, { appId, entries: next })
    }
    entries = next
  }
  function request(method: string, args: Record<string, unknown>) {
    const { registrationId, entries: batch } = args
    if (typeof registrationId !== 'string' || !/^[\w-]{1,64}$/.test(registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    if (method === 'settings.unregister') {
      if (byWindow.get(key)?.entries === entries) {
        publish(entries.filter((row) => row.registrationId !== registrationId))
      }
      return
    }
    if (method !== 'settings.register' || Object.keys(args).some((field) => !['registrationId', 'entries'].includes(field)) ||
      !Array.isArray(batch) || !batch.length || entries.length + batch.length > 16 || entries.some((row) => row.registrationId === registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const next = [...entries]
    for (const input of batch) {
      if (!input || Object.keys(input).some((field) => field !== 'id' && field !== 'title') ||
        typeof input.id !== 'string' || !/^[\w.-]{1,64}$/.test(input.id) ||
        typeof input.title !== 'string' || !input.title.trim() || input.title.length > 40 || /[\r\n\t]/.test(input.title)) {
        throw SdkErrorCode.INVALID_ARGUMENTS()
      }
      const { id } = input
      if (next.some((row) => row.id === id)) {
        throw SdkErrorCode.INVALID_ARGUMENTS('设置入口已注册')
      }
      const entry: Entry = {
        id,
        registrationId,
        title: input.title.trim(),
        open() {
          if (!active() || byWindow.get(key)?.entries !== entries || !entries.includes(entry)) {
            return false
          }
          send({ registrationId, id })
          return true
        },
      }
      next.push(entry)
    }
    publish(next)
  }
  return { request, clear: () => publish([]) }
}
