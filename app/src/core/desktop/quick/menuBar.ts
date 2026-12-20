import type { MenuBarTitle, PanelMenu } from '@t-box/app-contracts'
import type { PanelSource } from '../../search-panels/sources'
import { validPanelMenu } from '@t-box/app-contracts'

export interface MenuBarPreferences { titles: string[], icon: boolean, panel: string }

export function readMenuBar(value: unknown): MenuBarPreferences {
  const saved = value as Partial<MenuBarPreferences> | undefined
  const titles = Array.isArray(saved?.titles)
    ? saved.titles.filter((id) =>
        typeof id === 'string' && /^[\w.-]{1,80}:[\w-]{1,32}$/.test(id))
    : []
  const rawPanel = saved?.panel
  const panel = rawPanel === 'off' || rawPanel === 'auto'
    ? rawPanel
    : typeof rawPanel === 'string' && /^(?:app:)?[\w.-]{1,80}$/.test(rawPanel) ? 'app:' + rawPanel.replace(/^app:/, '') : 'auto'
  return { titles: [...new Set(titles)].slice(0, 3), icon: saved?.icon !== false, panel }
}

type Source = Pick<PanelSource, 'appId' | 'name'> & {
  panelId: string
  provider?: { menu?: PanelMenu }
  registration?: { menu?: PanelMenu }
}

export function menuBarCatalog(sources: readonly Source[]) {
  const titles: (MenuBarTitle & { key: string, appId: string, name: string })[] = []
  const panels: { id: string, appId: string, name: string }[] = []
  for (const source of sources) {
    const menu = source.provider?.menu ?? source.registration?.menu
    if (!validPanelMenu(menu)) {
      continue
    }
    const { appId, name } = source
    panels.push({ id: source.panelId, name, appId })
    for (const title of menu.titles ?? []) {
      titles.push({ ...title, key: appId + ':' + title.id, appId, name })
    }
  }
  return { titles, panels }
}

export function resolveMenuBar(catalog: ReturnType<typeof menuBarCatalog>, saved?: MenuBarPreferences) {
  const prefs = readMenuBar(saved)
  const titles = prefs.titles.flatMap((key) => catalog.titles.filter((item) => item.key === key))
  const preferred = prefs.panel === 'auto' ? titles[0]?.appId ?? catalog.titles[0]?.appId : prefs.panel.slice(4)
  const panels = prefs.panel === 'off' ? [] : catalog.panels
  const selected = panels.find((panel) => panel.appId === preferred) ?? (prefs.panel === 'auto' ? panels[0] : undefined)
  // If an explicit panel is no longer available, don't silently display some other app's data.
  return { titles, icon: prefs.icon || !titles.length, panels: selected ? panels : [], selected: selected?.id }
}
