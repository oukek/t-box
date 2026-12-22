// Fictional records for the production renderers. No network or credential access.
import type { ShellPanelApi } from '@t-box/app-shell-sdk'
import { calendarPanel } from '../../../../apps/calendar/shell/src/searchPanel'
import { notesSearch } from '../../../../apps/notes/shell/src/index'
import { timePanel } from '../../../../apps/time/shell/src/searchPanel'
import { localDay, newItem } from '../../../../apps/todo/contracts/src/index'
import { todoSearch } from '../../../../apps/todo/shell/src/index'

const now = Date.now()
const day = localDay()
const fixture = {
  async request(path: string) {
    if (path.includes('occurrences?')) {
      return { data: { occurrences: [{
        event: { id: 'd8c32305-0801-4a53-a80b-81ad2ca455ee', kind: 'event', title: '冬日画册评审', description: 'https://meet.google.com/abc-defg-hij' },
        displayDate: day,
        displayEndDate: day,
        startAt: new Date(now + 25 * 60000).toISOString(),
        endAt: new Date(now + 55 * 60000).toISOString(),
      }, {
        event: { id: '8a398ed1-7caa-48e8-976b-01dc4d70e37a', kind: 'event', title: '与印厂确认交付时间' },
        displayDate: day,
        displayEndDate: day,
        startAt: new Date(now + 90 * 60000).toISOString(),
        endAt: new Date(now + 110 * 60000).toISOString(),
      }] } }
    }
    if (path.includes('/todos?')) {
      return { data: [{ date: day, title: '核对印刷样张', time: '15:30', done: false }] }
    }
    if (path.includes('/time/timers')) {
      return { data: { timers: [], serverNow: new Date().toISOString() } }
    }
    return { data: { region: 'CN', year: Number(path.split('/').at(-1)), revision: 1 } }
  },
  async invoke(method: string, args: { preview?: string, revision?: number, id?: string }) {
    if (method === 'save') {
      return { revision: (args.revision ?? 0) + 1, created: new Date().toISOString() }
    }
    if (method === 'list' && args?.preview === 'read') {
      return { note: { id: args.id, title: '冬日画册 · 素材清单', updated: new Date().toISOString(), blocks: [{ kind: 'paragraph', text: '印刷样张、封面和扉页' }] } }
    }
    if (method === 'list' && args?.preview) {
      return { titles: [{ id: crypto.randomUUID(), title: '冬日画册 · 素材清单', updated: new Date().toISOString(), pinned: true }], more: false, version: 1 }
    }
    return { rows: ['核对印刷样张', '发送选片链接', '已归档', '校对目录页码', '更新封面底色'].map((title, index) => ({
      item: { ...newItem('task', day), title, time: ['15:30', '17:00', '15:40', '17:30', '18:00'][index], done: index === 2 },
      revision: 1,
      created: new Date().toISOString(),
    })), version: 1, next: null }
  },
} as unknown as ShellPanelApi

export const sources = [
  { name: '日历', provider: calendarPanel },
  { name: '待办事项', provider: todoSearch.panel },
  { name: '备忘录', provider: notesSearch.panel },
  { name: '时间', provider: timePanel },
].map((row, index) => ({ ...row, appId: `renamed-${index}`, panelId: `p-${index}`, api: () => fixture }))
