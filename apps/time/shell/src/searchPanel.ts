import type { SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import { commonTimezones, validTimezone } from '@t-box/time-contracts'
import { focusPanel } from './focusPanel'

function zoneName(zone: string) {
  return commonTimezones.find(({ value }) => zone === value)?.label ?? zone.split('/').at(-1)!.replaceAll('_', ' ').slice(0, 48)
}

function zoneId(value: unknown) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: validTimezone(value) }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

export const timePanel: ShellSearchPanel = {
  previewOnSelect: true,
  usesApi: true,
  islandRole: 'focus',
  menu: {
    island: { label: '专注计时', symbol: 'timer' },
    titles: [
      { id: 'time', label: '时分', format: 'HH:mm' },
      { id: 'seconds', label: '时分秒', format: 'HH:mm:ss' },
    ],
  },
  async render(request) {
    if (request.surface === 'island') {
      return focusPanel(request)
    }
    const { query, storage } = request
    const local = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const saved = await storage?.get('time.clocks.v1').catch(() => undefined)
    const zones = Array.isArray(saved) && saved.length <= 12 ? saved : ['America/New_York', 'Europe/London', 'Asia/Tokyo']
    const term = query.toLowerCase()
    const known = commonTimezones.find(({ label, value }) =>
      label.includes(query) || value.toLowerCase().replaceAll('_', ' ').includes(term))
    const match = query && (zoneId(query) ?? known?.value)
    const zone = match || local
    const children: SearchPanelNode[] = [
      { kind: 'clock', text: (zone === local ? '本地时间 · ' : '') + zoneName(zone), zone, style: 'title' },
    ]
    if (query && !match) {
      children.push({ kind: 'text', text: '未匹配到城市，可输入“时间 纽约”或 IANA 时区名称', style: 'caption' })
    }
    const others = [...new Set([local, ...zones.map(zoneId)])].filter((value): value is string => !!value && value !== zone)
    if (others.length) {
      children.push({ kind: 'list', children: others.slice(0, 7).map((zone) => ({ kind: 'clock', zone, text: zoneName(zone) })) })
    }
    children.push({ kind: 'row', children: [{ kind: 'button', action: 'open', text: '打开世界时钟' }] })
    return {
      panel: {
        view: { kind: 'column', children },
        actions: [{ id: 'open', type: 'open', title: '打开世界时钟', params: { tab: 'clock', timezone: zone } }],
        primary: 'open',
      },
    }
  },
}
