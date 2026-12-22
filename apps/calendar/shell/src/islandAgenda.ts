import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { CalendarOccurrence } from '@t-box/calendar-contracts'

/** Never turn an arbitrary invitation, deep link or lookalike domain into a one-click action. */
export function conferenceLink(text: string) {
  for (const match of text.matchAll(/https:\/\/[^\s<>"'，。；、（）【】]+/giu)) {
    try {
      const url = new URL(match[0].replace(/[),.;]+$/, ''))
      if (url.username || url.password || url.port || url.href.length > 2048) {
        continue
      }
      const host = url.hostname
      const path = url.pathname
      if ((host === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(path)) ||
        (/^(?:[\w-]+\.)*zoom\.(?:us|com|com\.cn)$/.test(host) && /^\/(?:j|my|s|wc)\/[\w.-]+/.test(path)) ||
        (['teams.microsoft.com', 'teams.live.com'].includes(host) && /^\/(?:l\/meetup-join|meet)\/.+/.test(path)) ||
        (/^(?:[\w-]+\.)*webex\.com$/.test(host) && /^\/(?:meet|join|[\w-]+\/j\.php)/.test(path)) ||
        (host === 'meeting.tencent.com' && /^\/(?:dm|dw)\/[\w-]+/.test(path))) {
        return url.href
      }
    } catch { /* Try the next link in the invitation. */ }
  }
}

export const islandAgenda: ShellSearchPanel['render'] = async ({ size, api, signal, query }) => {
  const now = new Date()
  const date = [now.getFullYear(), ...[now.getMonth() + 1, now.getDate()].map((v) => String(v).padStart(2, '0'))].join('-')
  const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone })
  const actions: SearchPanelAction[] = [{ id: 'open', title: '查看日历', type: 'open', params: { view: 'month', date } }]
  const children: SearchPanelNode[] = []
  const panel = { view: { kind: 'column' as const, children }, actions, primary: 'open' }
  if (!api) {
    children.push({ kind: 'text', text: '登录并联网后查看日程', style: 'caption' })
    return { panel }
  }
  const result = await api.request<{ data: { occurrences: CalendarOccurrence[] } }>(
    '/calendar/occurrences?' + new URLSearchParams({ from: date, to: date, timezone }),
    {},
    { signal },
  ).catch(() => undefined)
  signal.throwIfAborted()
  if (!Array.isArray(result?.data?.occurrences)) {
    actions.push({ type: 'callback', id: 'retry', title: '重试' })
    children.push({ kind: 'button', text: '未能更新日程，重试', action: 'retry' })
    return { panel }
  }
  const entries = result.data.occurrences.filter((row) => !row.completed && row.event.kind !== 'task' &&
    (row.event.allDay || Date.parse(row.endAt) > now.getTime())).sort((a, b) =>
    Number(a.event.allDay) - Number(b.event.allDay) || Date.parse(a.startAt) - Date.parse(b.startAt))
  const key = (entry: CalendarOccurrence) => entry.event.id + '.' + Date.parse(entry.startAt)
  // A reminder opens its own occurrence, even if another meeting has since taken first place.
  const upcoming = entries.find((row) => !row.event.allDay && Date.parse(row.startAt) > now.getTime())
  const next = query ? entries.find((row) => key(row) === query) : upcoming ?? entries[0]
  if (!next) {
    children.push({ kind: 'text', text: query ? '这项日程已结束或变更' : '今天没有更多安排', style: 'caption' }, { kind: 'button', text: '查看日历', action: 'open', style: 'accent' })
    return { panel }
  }
  const { event, startAt, endAt } = next
  const start = Date.parse(startAt)
  const end = Date.parse(endAt)
  const minutes = Math.ceil((start - now.getTime()) / 60000)
  const range = event.allDay ? '全天' : clock.format(start) + ' – ' + clock.format(end)
  const when = event.allDay ? range : range + (minutes <= 0 ? ' · 进行中' : minutes < 60 ? ' · ' + minutes + ' 分钟后' : '')
  const join = conferenceLink([event.location, event.description].join(' '))
  actions.push({ type: 'open', id: 'event', title: '打开日程', params: { view: 'month', date, eventId: event.id } })
  panel.primary = 'event'
  children.push({ kind: 'text', text: when, style: 'accent' }, { kind: 'item', text: event.title.slice(0, 300), value: '', action: 'event' })
  if (join) {
    actions.push({ type: 'close', id: 'join', title: '加入会议' })
    if (size === 'detail') {
      children.push({ kind: 'button', action: 'join', text: '加入会议', style: 'primary' })
    }
  }
  if (size === 'detail') {
    if (event.location && !event.location.includes('https://')) {
      children.push({ kind: 'text', text: event.location.slice(0, 300), style: 'caption' })
    }
    children.push({ kind: 'button', action: 'open', text: '打开月历' })
  }
  if (size === 'compact' || size === 'detail') {
    const limit = size === 'compact' ? 1 : 8
    for (const other of entries.filter((item) => item !== next).slice(0, limit)) {
      const id = 'other-' + actions.length
      actions.push({ type: 'open', id, title: '查看日程', params: { view: 'month', date, eventId: other.event.id } })
      children.push({ kind: 'item', action: id, text: other.event.title.slice(0, 300), value: other.event.allDay ? '全天' : clock.format(Date.parse(other.startAt)) })
    }
  }
  return {
    panel,
    externalLinks: join ? { join } : undefined,
    activity: event.allDay || !Number.isFinite(start) || !Number.isFinite(end)
      ? undefined
      : {
          id: key(next),
          title: event.title.slice(0, 100),
          detail: range,
          startsAt: start,
          endsAt: end,
          remindAt: start - 5 * 60000,
          action: join ? 'join' : 'event',
        },
  }
}
