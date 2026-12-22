import type { MenuBarTitle, PanelMenu } from '@t-box/app-contracts'
import type { PanelSource } from '../../search-panels/sources'
import { validPanelMenu } from '@t-box/app-contracts'

export interface MenuBarPreferences { titles: string[], icon: boolean, panel: string }
export interface NativeMetric { metric: string, label: string, example: string, preferred?: boolean }
type MenuTitle = (MenuBarTitle | (NativeMetric & { id: string, format?: never, text?: never })) & { key: string, appId: string, name: string, standalone?: boolean }
export const maximumTitles = 7

export function readMenuBar(value: unknown): MenuBarPreferences {
  const saved = value as Partial<MenuBarPreferences> | undefined
  const titles = Array.isArray(saved?.titles)
    ? saved.titles.filter((id) =>
        typeof id === 'string' && /^@?[\w.-]{1,80}:[\w-]{1,32}$/.test(id))
    : []
  const rawPanel = saved?.panel
  const panel = rawPanel === 'off' || rawPanel === 'auto'
    ? rawPanel
    : typeof rawPanel === 'string' && /^(?:app:)?@?[\w.-]{1,80}$/.test(rawPanel) ? 'app:' + rawPanel.replace(/^app:/, '') : 'auto'
  return { titles: [...new Set(titles)].slice(0, maximumTitles), icon: saved?.icon !== false, panel }
}

type Source = Pick<PanelSource, 'appId' | 'name'> & {
  panelId: string
  provider?: { menu?: PanelMenu }
  registration?: { menu?: PanelMenu }
}

export function menuBarCatalog(sources: readonly Source[], commands: readonly { id: string, title: string, nativePanel?: NativeMetric[] }[] = []) {
  const titles: MenuTitle[] = []
  const panels: { id: string, appId: string, name: string }[] = []
  // Only the signed native client can advertise these. An application cannot
  // register a metric via PanelMenu or access a sample through the SDK.
  for (const { id, title: name, nativePanel } of commands) {
    if (!/^machine:[a-z]{1,32}$/.test(id) || !Array.isArray(nativePanel) || panels.some((p) => p.id === id)) {
      continue
    }
    const appId = '@' + id.slice(8)
    panels.push({ id, name, appId })
    for (const field of nativePanel) {
      if (/^[a-z]{1,32}$/.test(field.metric) && !titles.some((t) => t.appId === appId && t.id === field.metric)) {
        titles.push({ ...field, key: appId + ':' + field.metric, id: field.metric, appId, name })
      }
    }
  }
  for (const source of sources) {
    const menu = source.provider?.menu ?? source.registration?.menu
    if (!validPanelMenu(menu) || source.appId.startsWith('@') || source.panelId.startsWith('machine:')) {
      continue
    }
    const { appId, name } = source
    panels.push({ id: source.panelId, name, appId })
    for (const title of menu.titles ?? []) {
      titles.push({ ...title, key: appId + ':' + title.id, appId, name, ...(menu.standalone && { standalone: true }) })
    }
  }
  return { titles, panels }
}

export function menuPreferences(catalog: ReturnType<typeof menuBarCatalog>, saved?: MenuBarPreferences) {
  const options = readMenuBar(saved)
  const preferred = catalog.titles.find((item) => 'preferred' in item && item.preferred)
  if (!saved && preferred) {
    options.titles = [preferred.key]
  }
  return options
}

export function resolveMenuBar(catalog: ReturnType<typeof menuBarCatalog>, saved?: MenuBarPreferences) {
  const prefs = menuPreferences(catalog, saved)
  const titles = prefs.titles.flatMap((key) => catalog.titles.filter((item) => item.key === key))
    .slice(0, catalog.panels.some((entry) => entry.appId.startsWith('@')) ? maximumTitles : 3)
  const preferred = prefs.panel === 'auto' ? titles[0]?.appId ?? catalog.titles[0]?.appId : prefs.panel.slice(4)
  const panels = prefs.panel === 'off' ? [] : catalog.panels
  const selected = panels.find((panel) => panel.appId === preferred) ?? (prefs.panel === 'auto' ? panels[0] : undefined)
  // If an explicit panel is no longer available, don't silently display some other app's data.
  return { titles, icon: prefs.icon || !titles.length, panels: selected ? panels : [], selected: selected?.id }
}
