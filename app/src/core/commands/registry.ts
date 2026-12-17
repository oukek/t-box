import type { ApplicationCommand, CommandConflict } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

interface MenuCommand extends ApplicationCommand {
  registrationId: string
  execute(): boolean
}

const windows = shallowReactive(new Map<string, readonly MenuCommand[]>())
export function commandsFor(key?: string | null) {
  return key ? windows.get(key) ?? [] : []
}

// Only offer combinations that can be handled within a foreground WebView.
const allowed = /^Mod\+(?:Enter|S|\/|Shift\+Enter)$/

export function createCommandScope(key: string, active: () => boolean, send: (data: { registrationId: string, id: string }) => void, search: () => void) {
  let rows: readonly MenuCommand[] = []
  function clear() {
    if (windows.get(key) === rows) {
      windows.delete(key)
    }
    rows = []
  }
  function request(method: string, args: Record<string, unknown>) {
    const { registrationId, commands, shortcut } = args
    if (method === 'commands.shortcut') {
      if (!active()) {
        return false
      }
      if (shortcut === 'Mod+K') {
        search()
        return true
      }
      return typeof shortcut === 'string' && !!rows.find((row) => row.shortcut === shortcut)?.execute()
    }
    if (typeof registrationId !== 'string' || !/^[\w-]{1,64}$/.test(registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    if (method === 'commands.unregister') {
      if (windows.get(key) === rows) {
        rows = rows.filter((row) => row.registrationId !== registrationId)
        windows.set(key, rows)
      }
      return
    }
    if (!Array.isArray(commands) || !commands.length || commands.length + rows.length > 32 || rows.some((row) => row.registrationId === registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const conflicts: CommandConflict[] = []
    const next = [...rows]
    for (const item of commands) {
      if (!item || typeof item.id !== 'string' || !/^[\w.-]{1,64}$/.test(item.id) || next.some((row) => row.id === item.id) ||
        typeof item.title !== 'string' || !item.title.trim() || item.title.length > 40 || /[\r\n\t]/.test(item.title) ||
        (item.shortcut !== undefined && typeof item.shortcut !== 'string')) {
        throw SdkErrorCode.INVALID_ARGUMENTS()
      }
      const { id, title } = item
      let binding: string | undefined = item.shortcut
      if (binding !== undefined && (!allowed.test(binding) || next.some((row) => row.shortcut === binding))) {
        conflicts.push({ id, reason: allowed.test(binding) ? 'duplicate' : 'reserved' })
        binding = undefined
      }
      const row: MenuCommand = {
        id,
        title: title.trim(),
        registrationId,
        shortcut: binding,
        execute() {
          if (!active() || windows.get(key) !== rows || !rows.includes(row)) {
            return false
          }
          send({ registrationId, id })
          return true
        },
      }
      next.push(row)
    }
    rows = next
    windows.set(key, rows)
    return conflicts
  }
  return { clear, request }
}
