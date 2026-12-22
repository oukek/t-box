// Render real application descriptors with a fictional agenda. No account,
// network or local application data is needed by the native panel regression.
import type { ShellPanelApi } from '@t-box/app-shell-sdk'
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { menuBarCatalog, resolveMenuBar } from '../../../../app/src/core/desktop/quick/menuBar'
import { createPanelSession } from '../../../../app/src/core/search-panels/session'
import { calculatorPanel } from '../../../../apps/calculator/shell/src/searchPanel'
import { calendarArtwork } from '../../../../apps/calendar/shell/src/quickArtwork'
import { calendarPanel } from '../../../../apps/calendar/shell/src/searchPanel'
import { notesSearch } from '../../../../apps/notes/shell/src/index'
import { timePanel } from '../../../../apps/time/shell/src/searchPanel'
import { todoSearch } from '../../../../apps/todo/shell/src/index'

const now = new Date()
const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
const fixture = {
  async request(path: string) {
    if (path.includes('occurrences?')) {
      return { data: { truncated: false, occurrences: [
        { event: { id: '12345678-0000-4000-8000-123456789abc', title: '周末露营 · 湖边营地', allDay: false }, completed: false, displayDate: day, displayEndDate: day, startAt: `${day}T07:30:00` },
      ] } }
    }
    if (path.includes('/todos?')) {
      return { data: [
        { date: day, title: '确认装备清单', time: '09:00', done: false },
        { date: day, title: '已归档的准备工作', time: '08:00', done: true },
      ] }
    }
    return { data: { region: 'CN', year: Number(path.split('/').at(-1)), revision: 1 } }
  },
} as ShellPanelApi
const providers = [
  { name: '日历', appId: 'calendar', provider: calendarPanel, api: () => fixture },
  { name: '时间', appId: 'time', provider: timePanel },
  { name: '待办事项', appId: todoSearch.appId, provider: todoSearch.panel },
  { name: '备忘录', appId: notesSearch.appId, provider: notesSearch.panel },
  { name: '计算器', appId: 'calculator', provider: calculatorPanel },
].map((source, index) => ({ ...source, panelId: `provider-${index}` }))
const presentation = resolveMenuBar(menuBarCatalog(providers), { titles: ['calendar:day', 'time:time'], icon: true, panel: 'auto' })

async function writeFixture() {
  const rows = await Promise.all(providers.map(async ({ name, appId }) => ({
    title: name,
    id: `app:${appId}`,
    pinned: true,
    detail: '',
    shortcut: '',
    icon: appId === 'calendar' ? calendarArtwork(now, 'calendar') : (await readFile(new URL(`../../../../apps/${appId}/icon.svg`, import.meta.url))).toString('base64'),
  })))
  const surface = createPanelSession({ surface: 'menu', current: () => true, invalidate() {}, async copy() {}, async open() {} })
  const calendar = providers[0]!
  await surface.render(calendar, '')
  await new Promise(resolve => setImmediate(resolve))
  const first = await surface.render(calendar, '')
  if (!first || !JSON.stringify(first).includes('确认装备清单') || JSON.stringify(first).includes('已归档的准备工作')) {
    throw new Error('Calendar fixture did not load')
  }
  const next = await surface.invoke(first.ticket, 'next', {})
  await new Promise(resolve => setImmediate(resolve))
  const ready = await surface.render(calendar, '')
  const time = await surface.render(providers[1]!, '')
  const calculator = await surface.render(providers[4]!, '12+3')
  const continued = await surface.invoke(calculator!.ticket, 'continue', {})
  surface.clear()
  const input = { name: '计算器', prefix: calculatorPanel.prefix, pattern: calculatorPanel.pattern, search: false, panel: true, panelId: providers[4]!.panelId }
  const search = createPanelSession({ surface: 'search', current: () => true, invalidate() {}, async copy() {}, async open() {} })
  const formulas: Record<string, unknown> = {}
  for (const expression of ['（）', '（4）', '（4（））', '5+', '5+（）', '3+', '3+（）', '3+（4）', '9+', '9+（）', '9+（（））']) {
    formulas[expression] = await search.render(providers[4]!, expression)
  }
  search.clear()
  await writeFile(process.argv[2]!, JSON.stringify({ presentation, rows, first, next, ready, time, calculator, continued, input, formulas }))
}

void writeFixture().catch((cause) => {
  console.error(cause)
  process.exitCode = 1
})
