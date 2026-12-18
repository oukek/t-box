import type { ApplicationManifest } from '@t-box/app-contracts'
import { validQuickActions } from '@t-box/app-contracts'

export interface Entry { id: string, title: string, appId?: string, action?: string, icon?: string }
export const menuLabels = {
  search: '搜索框',
  apps: '应用入口',
  actions: '快捷操作',
  unread: '未读数量',
  progress: '任务状态和进度',
  shortcuts: '快捷键提示',
  show: '打开方舟',
  quit: '退出方舟',
}
type MenuOptions = Record<keyof typeof menuLabels, boolean>
export function menuOptions(saved?: Partial<MenuOptions>): MenuOptions {
  const options = {} as MenuOptions
  for (const key of Object.keys(menuLabels) as (keyof MenuOptions)[]) {
    options[key] = saved?.[key] !== false
  }
  return options
}
export function visibleEntry(row: Entry, menu: MenuOptions) {
  return !!row.appId && (row.action ? menu.actions : menu.apps)
}
export interface Preferences { enabled: boolean, menu: MenuOptions, pins?: string[], keys: Record<string, string> }
export function entries(apps: readonly ApplicationManifest[], signedIn: boolean, grants: (id: string) => readonly string[] = () => []) {
  const rows: Entry[] = [{ id: 'menu', title: '打开快捷中心' }, { id: 'toggle', title: '显示或隐藏方舟' }]
  for (const app of apps) {
    const appId = app.id
    const icon = app.iconAsset?.split(';base64,')[1]
    rows.push({ id: 'app:' + appId, title: app.name, appId, icon })
    if (validQuickActions(app.quickActions)) {
      for (const { id, title, requiresLogin, requiredGrants } of app.quickActions) {
        if ((!requiresLogin || signedIn) && (!requiredGrants || requiredGrants.every((key) => grants(appId).includes(key)))) {
          rows.push({ id: 'action:' + appId + ':' + id, title, appId, action: id, icon })
        }
      }
    }
  }
  return rows
}

export function chord(event: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'code'>) {
  const code = event.code.replace(/^(Key|Digit)/, '')
  if (!/^(?:[A-Z0-9]|Space)$/.test(code) || !(event.metaKey || event.ctrlKey || event.altKey)) {
    return ''
  }
  const value = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Cmd', code].filter(Boolean).join('+')
  return /^(?:Cmd\+(?:[QWHACVXZSNFPTL]|Space)|Ctrl\+Space|Alt\+Cmd\+I)$/.test(value) ? '' : value
}
export function formatKey(value = '') {
  return value.replace('Ctrl+', '⌃').replace('Alt+', '⌥').replace('Shift+', '⇧').replace('Cmd+', '⌘').replace('Space', '空格')
}
function validStoredKey(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const pieces = value.split('+')
  const code = pieces.pop() ?? ''
  return value === chord({ code, ctrlKey: pieces.includes('Ctrl'), altKey: pieces.includes('Alt'), shiftKey: pieces.includes('Shift'), metaKey: pieces.includes('Cmd') }) && !!value
}
export function readPreferences(raw: string | null): Preferences {
  try {
    const data = JSON.parse(raw || '{}')
    const keys: Record<string, string> = {}
    for (const [id, key] of Object.entries(data.keys ?? {})) {
      if (validStoredKey(key) && !Object.values(keys).includes(key) && Object.keys(keys).length < 64) {
        keys[id] = key
      }
    }
    return { menu: menuOptions(data.menu), enabled: data.enabled !== false, pins: Array.isArray(data.pins) ? [...new Set<string>(data.pins.filter((id: unknown) => typeof id === 'string'))] : undefined, keys }
  } catch {
    return { menu: menuOptions(), enabled: true, keys: {} }
  }
}
