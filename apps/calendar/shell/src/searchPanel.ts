import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { MonthAgenda } from './panelAgenda'
import { calendarDayInfo, calendarWeekdays } from '@t-box/calendar-contracts'
import { islandAgenda } from './islandAgenda'
import { loadMonth } from './panelAgenda'

function selectedDate(today: Date, memory: Map<string, string>, action?: string) {
  // Start with the device's civil day. Use UTC only for arithmetic, including DST transitions.
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const date = new Date(action === 'today' ? now : memory.get('date') ?? now)
  if (action === 'previous' || action === 'next') {
    const target = date.getUTCMonth() + (action === 'next' ? 1 : -1)
    const year = date.getUTCFullYear()
    const last = new Date(Date.UTC(year, target + 1, 0))
    if (last.getUTCFullYear() >= 1900 && last.getUTCFullYear() <= 9999) {
      const preferred = Number(memory.get('day') ?? date.getUTCDate())
      date.setUTCMonth(target, Math.min(last.getUTCDate(), preferred))
    }
  } else if (!memory.has('date') || action === 'today' || action?.startsWith('day-')) {
    if (action?.startsWith('day-')) {
      date.setUTCDate(Number(action.slice(4)))
    }
    memory.set('day', String(date.getUTCDate()))
  }
  memory.set('date', date.toISOString().slice(0, 10))
  return { date, today: new Date(now) }
}

/**
 * Render the civil calendar immediately. Only the active, scoped session can
 * refresh it with this month's authorized events and published arrangements.
 */
export const calendarPanel: ShellSearchPanel = {
  previewOnSelect: true,
  islandRole: 'schedule',
  menu: {
    standalone: true,
    island: { label: '今日日程', symbol: 'calendar' },
    titles: [
      { id: 'date', label: '月日', format: 'M月d日' },
      { id: 'weekday', label: '星期', format: 'EEE' },
      { id: 'day', label: '日期和星期', format: 'M月d日 EEE' },
      { id: 'datetime', label: '日期、星期和时间', format: 'M月d日 EEE HH:mm' },
      { id: 'iso', label: '完整日期', format: 'yyyy-MM-dd' },
    ],
  },
  selectionOnly: true,
  usesApi: true,
  async render(request) {
    const { action, memory, api, signal, storage, surface } = request
    if (surface === 'island') {
      return islandAgenda(request)
    }
    const { date, today } = selectedDate(new Date(), memory, action)
    const iso = date.toISOString().slice(0, 10)
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth()
    const day = date.getUTCDate()
    const key = iso.slice(0, 7)
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    const cached = JSON.parse(memory.get('agenda') ?? 'null') as MonthAgenda | null
    const agenda = cached?.month === key ? cached : undefined
    let refresh: Promise<void> | undefined
    if ((!agenda || action === 'reload') && (api || storage)) {
      refresh = loadMonth(key + '-01', key + '-' + last, api, storage, signal).catch((): MonthAgenda => ({
        month: key,
        years: [],
        events: [],
        todos: [],
        partial: true,
        truncated: false,
      })).then((result) => {
        if (!signal.aborted) {
          memory.set('agenda', JSON.stringify(result))
        }
      })
    }
    const info = calendarDayInfo(iso, agenda?.years)
    const actions: SearchPanelAction[] = []
    function button(id: string, text: string, style?: 'quiet' | 'accent' | 'primary') {
      actions.push({ id, type: 'callback', title: id.startsWith('day-') ? text + ' 日' : text })
      return { kind: 'button' as const, action: id, text, style }
    }
    const header: SearchPanelNode[] = [{ kind: 'text', style: 'title', text: year + ' 年 ' + (month + 1) + ' 月' }]
    if (key !== '1900-01') {
      header.push({ ...button('previous', '上个月'), icon: 'left' })
    }
    header.push(button('today', '今天', 'accent'))
    if (key !== '9999-12') {
      header.push({ ...button('next', '下个月'), icon: 'right' })
    }
    if (surface === 'menu' && api) {
      actions.push({ id: 'create', type: 'open', title: '新建日程', quick: true, params: { date: iso } })
      header.push({ kind: 'button', action: 'create', text: '＋ 新建', style: 'accent' })
    }
    const cells: SearchPanelNode[] = calendarWeekdays.map(({ label }) => ({ kind: 'text', text: label, style: 'caption' }))
    const padding = new Date(Date.UTC(year, month, 1)).getUTCDay()
    for (let i = 0; i < padding; i++) {
      cells.push({ kind: 'text', text: '' })
    }
    const marked = new Set(agenda?.todos.map((todo) => todo.date))
    for (let i = 1; i <= last; i++) {
      const current = Date.UTC(year, month, i) === today.getTime()
      const target = key + '-' + String(i).padStart(2, '0')
      const detail = calendarDayInfo(target, agenda?.years)
      const tag = detail.arrangement ? (detail.arrangement.status === 'work' ? '班' : '休') : ''
      const label = detail.labelKind !== 'lunar' || surface === 'menu' ? detail.label : ''
      const special = !!((detail.labelKind !== 'lunar' && label) || tag)
      cells.push({
        ...button('day-' + i, String(i), i === day ? 'primary' : current || special ? 'accent' : 'quiet'),
        detail: [label.slice(0, 4), tag].filter(Boolean).join(' '),
        marked: marked.has(target) || !!agenda?.events.some((event) => event.from <= target && event.to >= target),
      })
    }
    // Keep the agenda anchored below six weeks, even for a four-week February.
    while (cells.length < 7 * 7) {
      cells.push({ kind: 'text', text: '' })
    }
    const events = agenda?.events.filter((event) => event.from <= iso && event.to >= iso) ?? []
    const todos = agenda?.todos.filter((todo) => todo.date === iso) ?? []
    const detail = [`${month + 1} 月 ${day} 日 周${calendarWeekdays[date.getUTCDay()]!.label}`, info.lunar && '农历' + info.lunar.label, ...new Set([info.solarTerm, ...info.festivals]), info.arrangement && info.arrangement.name + (info.arrangement.status === 'rest' ? '放假' : '补班')].filter(Boolean).join(' · ')
    const items: SearchPanelNode[] = []
    actions.push({ id: 'open', type: 'open', title: '查看日程', params: { view: 'month', date: iso } })
    const count = events.length + todos.length
    const summary = api && !agenda ? '正在读取日程…' : count ? `${count} 项安排` : '查看日程'
    items.push({ kind: 'item', text: detail, value: summary, action: 'open' })
    for (const event of events.slice(0, 12)) {
      const id = 'event-' + items.length
      actions.push({ id, type: 'open', title: '打开日程', params: { view: 'month', date: iso, eventId: event.id } })
      items.push({ kind: 'item', text: (event.done ? '已完成 · ' : '') + event.title, value: event.from < iso ? '跨天' : event.time, action: id })
    }
    for (const todo of todos.slice(0, 13 - items.length)) {
      items.push({ kind: 'item', text: todo.title, value: ['待办', todo.time].filter(Boolean).join(' · ') })
    }
    if (count > 12 || agenda?.truncated) {
      items.push({ kind: 'item', text: '更多安排', value: '在日历中查看', action: 'open' })
    }
    if (agenda?.partial) {
      items.push(button('reload', '部分日程未能读取，点击重试'))
    } else if (api && agenda && !count) {
      items.push({ kind: 'text', text: '当天没有安排', style: 'caption' })
    }
    return {
      refresh,
      panel: {
        view: {
          kind: 'column',
          children: [
            { kind: 'row', children: header },
            { kind: 'grid', columns: 7, children: cells },
            { kind: 'list', children: items },
          ],
        },
        actions,
        primary: 'open',
      },
    }
  },
}
