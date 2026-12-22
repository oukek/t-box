import type { ApplicationManifest } from '@t-box/app-contracts'
import type { DocumentSize } from './documentSize'
import type { MenuBarPreferences, NativeMetric } from './menuBar'

import { validQuickActions, validQuickInput } from '@t-box/app-contracts'
import { documentSizes } from './documentSize'
import { readMenuBar } from './menuBar'

export interface Entry { id: string, title: string, appId?: string, action?: string, icon?: string, iconVariant?: ApplicationManifest['iconVariant'], defaultKey?: string, systemUsesDefaultKey?: boolean, nativeMenu?: boolean, menuPanels?: boolean, nativePanel?: NativeMetric[], input?: { name: string, search: boolean, prefix?: string } }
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
  return !!row.nativeMenu || (!!row.appId && (row.action ? menu.actions : menu.apps))
}
export interface Preferences { sizes?: Record<string, DocumentSize>, menuBar?: MenuBarPreferences, enabled: boolean, dockVisible?: boolean, menu: MenuOptions, pins?: string[], unbound?: string[], shortcutVersion?: 2, keys: Record<string, string> }
export function entries(apps: readonly ApplicationManifest[], signedIn: boolean, grants: (id: string) => readonly string[] = () => []) {
  const rows: Entry[] = [{ id: 'menu', title: '打开快捷中心' }, { id: 'toggle', title: '显示或隐藏方舟' }]
  for (const app of apps) {
    const appId = app.id
    const icon = app.iconAsset?.split(';base64,')[1]
    const iconVariant = app.iconVariant
    rows.push({ id: 'app:' + appId, title: app.name, appId, icon, iconVariant })
    if (validQuickActions(app.quickActions)) {
      for (const { id, title, requiresLogin, requiredGrants } of app.quickActions) {
        if ((!requiresLogin || signedIn) && (!requiredGrants || requiredGrants.every((key) => grants(appId).includes(key)))) {
          const input = validQuickInput(app.quickInput, app.quickActions) && app.quickInput.action === id
            ? { name: app.name, search: signedIn && !!app.quickInput.search }
            : undefined
          rows.push({ id: 'action:' + appId + ':' + id, title, appId, action: id, icon, iconVariant, ...(input && { input }) })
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
  return /^(?:Cmd\+(?:[QWHACVXZSNFPTL]|Space)|Alt\+Cmd\+I)$/.test(value) ? '' : value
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
    const unbound = Array.isArray(data.unbound)
      ? data.unbound.filter((id: unknown) => typeof id === 'string' && id.length <= 128 && !keys[id]).slice(0, 64)
      : []
    const sizes = documentSizes(data.sizes)
    return {
      ...(sizes && { sizes }),
      ...(data.menuBar && { menuBar: readMenuBar(data.menuBar) }),
      ...(data.dockVisible === true && { dockVisible: true }),
      ...(unbound.length && { unbound }),
      ...(data.shortcutVersion === 2 && { shortcutVersion: 2 }),
      menu: menuOptions(data.menu),
      enabled: data.enabled !== false,
      pins: Array.isArray(data.pins) ? [...new Set<string>(data.pins.filter((id: unknown) => typeof id === 'string'))] : undefined,
      keys,
    }
  } catch {
    return { menu: menuOptions(), enabled: true, keys: {} }
  }
}

export function fillDefaultKeys(prefs: Preferences, commands: readonly Entry[]) {
  let migrated: { id: string, old: string } | undefined
  for (const { id, defaultKey } of commands) {
    // Old builds persisted defaults as ordinary bindings. Migrate once per account
    // so a later deliberate choice of the old chord survives relaunch.
    if (id === 'launcher' && defaultKey === 'Ctrl+Space' && !prefs.shortcutVersion) {
      prefs.shortcutVersion = 2
      if (prefs.keys[id] === 'Ctrl+Cmd+Space' && !Object.values(prefs.keys).includes(defaultKey)) {
        migrated = { id, old: prefs.keys[id] }
        prefs.keys[id] = defaultKey
      }
    }
    if (validStoredKey(defaultKey) && !prefs.keys[id] && !prefs.unbound?.includes(id) &&
      !Object.values(prefs.keys).includes(defaultKey) && Object.keys(prefs.keys).length < 64) {
      prefs.keys[id] = defaultKey
    }
  }
  return migrated
}
