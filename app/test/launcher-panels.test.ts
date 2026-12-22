import type { SearchPanel, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellPanelApi, ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { PanelSource } from '../src/core/search-panels/sources'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculatorPanel } from '../../apps/calculator/shell/src/searchPanel'
import { calendarPanel } from '../../apps/calendar/shell/src/searchPanel'
import { notesSearch } from '../../apps/notes/shell/src/index'
import { timePanel } from '../../apps/time/shell/src/searchPanel'
import { localDay, newItem, TodoError } from '../../apps/todo/contracts/src/index'
import { agenda, loadTasks, taskChange } from '../../apps/todo/shell/src/agenda'
import { todoSearch } from '../../apps/todo/shell/src/index'
import { panelEntry } from '../src/core/desktop/quick/panelEntry'
import { panelCandidates } from '../src/core/search-panels/candidates'
import { matchPanel } from '../src/core/search-panels/match'
import { createPanelSession } from '../src/core/search-panels/session'
import { validPanel } from '../src/core/search-panels/validate'

function nodes(view: SearchPanelNode): SearchPanelNode[] {
  return 'children' in view ? view.children.flatMap(nodes) : [view]
}

function preview(provider: ShellSearchPanel, initial: Record<string, string> = {}, api?: ShellPanelApi, surface?: 'menu' | 'search') {
  const memory = new Map(Object.entries(initial))
  const controller = new AbortController()
  async function render(action?: string, fields: Record<string, string> = {}, query = '') {
    const result = await provider.render({ memory, query, action, fields, signal: controller.signal, api, surface })
    assert.ok(validPanel(result.panel))
    return { ...result, nodes: nodes(result.panel.view), json: JSON.stringify(result.panel.view) }
  }
  return { memory, controller, render }
}

test('selection previews do not take over existing quick commands or disclose a fuzzy query', () => {
  const row = { id: 'app:calendar', appId: 'calendar', title: '日历' }
  const create = { ...row, id: 'action:calendar:create', action: 'create', input: { name: '日历', search: true } }
  const source = { ...calendarPanel, panelId: 'scope-a', appId: row.appId, name: row.title }
  assert.equal(matchPanel('日历 周会', [source]), undefined)
  assert.deepEqual(panelEntry(row, [row, create], source), { previewId: 'scope-a', input: undefined })
  const command = panelEntry(create, [row, create], source)
  assert.equal(command.previewId, undefined)
  assert.equal(command.input?.search, true)
  const apps = [{ id: 'calendar-more', name: '日历工具' }, { id: 'calendar', name: '日历' }, { id: 'time', name: '时间' }]
  const entries = new Map([['calendar', source], ['time', { ...source, appId: 'time', name: '时间' }]])
  const list = panelCandidates(apps, '日历', entries)
  assert.deepEqual(list.apps.map((item) => item.id), ['calendar', 'calendar-more', 'time'])
  assert.equal(list.extraStart, 2)
  assert.deepEqual(panelCandidates(apps, '正文关键词', entries).apps, [])
})

test('grids and clocks have bounded layout, style, check-state and action vocabularies', async () => {
  const { panel } = await preview(timePanel).render(undefined, {}, '纽约')
  const clock = nodes(panel.view)[0]!
  assert.ok(clock.kind === 'clock' && clock.zone === 'America/New_York')
  const text = { kind: 'text', text: 'a' }
  const grid = { kind: 'grid', columns: 7, children: [text] }
  const action = { id: 'test', title: '测试', type: 'callback' }
  const button = { kind: 'button', text: '1', action: 'test', detail: '小寒', marked: true, style: 'quiet' }
  assert.ok(validPanel({ view: { ...grid, children: [button] }, actions: [action] }))
  for (const view of [
    { ...grid, columns: 0 },
    { ...grid, columns: 9 },
    { ...grid, columns: 1.5 },
    { ...grid, children: [clock] },
    { ...grid, children: Array.from({ length: 57 }).fill(text) },
    { ...clock, zone: 'Wrong/Zone' },
    { kind: 'list', children: Array.from({ length: 9 }).fill(clock) },
    { ...button, detail: 'a'.repeat(25) },
    { ...button, marked: 1 },
    { ...button, checked: false },
    { ...button, icon: 'arbitrary-symbol' },
    { ...button, icon: 1 },
    { kind: 'item', text: 'a', value: 'b', checked: 1 },
  ]) {
    assert.equal(validPanel({ view, actions: [action] }), false)
  }
  const actions = Array.from({ length: 65 }, (_, i) => ({ ...action, id: 'op-' + i }))
  assert.equal(validPanel({ view: text, actions }), false)
  assert.equal(validPanel({ view: text, actions: actions.slice(1) }), true)
})

test('calendar arrows have accessible labels and keep four-, five- and six-week months at the same height', async () => {
  for (const surface of ['menu', 'search'] as const) {
    for (const date of ['2026-02-01', '2026-12-31', '2027-01-31', '1900-01-01', '9999-12-31']) {
      const { panel, nodes } = await preview(calendarPanel, { date }, undefined, surface).render()
      const header = nodes.filter((node) => node.kind === 'button' && node.icon)
      assert.deepEqual(header.map((node) => node.kind === 'button' && [node.action, node.icon, node.text]), [
        ...date.startsWith('1900') ? [] : [['previous', 'left', '上个月']],
        ...date.startsWith('9999') ? [] : [['next', 'right', '下个月']],
      ])
      const grid = 'children' in panel.view && panel.view.children[1]
      assert.ok(grid && grid.kind === 'grid' && grid.columns === 7)
      assert.equal(grid.children.length, 49)
      assert.equal(grid.children.filter((node) => node.kind === 'button').length, date.startsWith('2026-02') ? 28 : 31)
    }
  }
})

test('completed tasks never consume calendar markers, totals or list slots, and completed events remain visible', async () => {
  const date = '2026-12-21'
  const api = {
    async request(path: string) {
      if (path.includes('/todos?')) {
        return { data: [
          ...Array.from({ length: 15 }, () => ({ date, time: '', title: '归档清单', done: true })),
          { date: '2026-12-22', title: '归档步骤', time: '', done: true },
          { date, title: '仍待处理', time: '15:30', done: false },
        ] }
      }
      if (path.includes('/occurrences?')) {
        return { data: { occurrences: [
          { event: { id: 'a', kind: 'task', title: '归档任务', allDay: true }, displayDate: '2026-12-23', displayEndDate: '2026-12-24', completed: true },
          { event: { id: 'b', kind: 'event', title: '例会', allDay: true }, displayDate: date, displayEndDate: date, completed: true },
        ] } }
      }
      return {}
    },
  } as ShellPanelApi
  for (const surface of ['menu', 'search'] as const) {
    const { render, memory } = preview(calendarPanel, { date }, api, surface)
    const local = await render()
    assert.doesNotMatch(local.json, /当天没有安排/)
    await local.refresh
    const loaded = await render()
    assert.doesNotMatch(loaded.json, /归档|更多安排|重试/)
    assert.doesNotMatch(memory.get('agenda')!, /归档/)
    assert.match(loaded.json, /2 项安排/)
    assert.match(loaded.json, /例会/)
    assert.match(loaded.json, /仍待处理/)
    assert.equal(loaded.nodes.filter((node) => node.kind === 'button' && node.marked).length, 1)
    const retry = await render('reload')
    assert.match(retry.json, /仍待处理/)
    await retry.refresh
    assert.match((await render('day-22')).json, /当天没有安排/)
    const next = await render('next')
    assert.doesNotMatch(next.json, /仍待处理|例会|当天没有安排/)
    await next.refresh
  }
})

test('the menu todo panel pages only pending tasks and removes the completed row immediately', async () => {
  const today = localDay()
  const rows = Array.from({ length: 12 }, (_, index) => ({
    item: { ...newItem('task', today), title: index === 0 ? '待核对' : '归档任务', done: index === 0 ? '' : new Date().toISOString() },
    revision: 1,
    created: '',
  }))
  const api = {
    async invoke(method: string) {
      return method === 'list' ? { rows, version: 1, next: null } : { revision: 2, created: '' }
    },
  } as ShellPanelApi
  const { render } = preview(todoSearch.panel, {}, api, 'menu')
  const pending = await render()
  assert.match(pending.json, /待核对/)
  assert.doesNotMatch(pending.json, /归档任务|下一页/)
  assert.equal(pending.panel.actions?.some((action) => action.id === 'done'), false)
  assert.doesNotMatch((await render('toggle-0')).json, /待核对|归档任务/)
  assert.match((await render('due')).json, /这里暂时没有事项/)
})

test('local calendar preserves the preferred day across February and shows lunar festivals without a session', async () => {
  const { render, memory } = preview(calendarPanel, { date: '2024-01-31', day: '31' })
  const february = await render('next')
  assert.equal(memory.get('date'), '2024-02-29')
  assert.match(february.json, /春节/)
  await render('next')
  assert.equal(memory.get('date'), '2024-03-31')
  await render('previous')
  const festival = await render('day-10')
  assert.match(festival.json, /农历正月初一/)
  assert.equal(festival.refresh, undefined)
  assert.doesNotMatch(festival.json, /读取日程/)
})

test('calendar merges authorized events, multi-day markers, published holidays and todos after its first frame', async () => {
  const days = ['元旦', '春节', '清明', '劳动', '端午', '中秋', '国庆'].map((name, i) => ({ name, date: '2025-01-0' + (i + 1), status: 'rest' }))
  const visited: string[] = []
  const api = {
    async request(path: string) {
      visited.push(path)
      if (path.startsWith('/calendar/occurrences?')) {
        return { data: { truncated: false, occurrences: [{
          event: { id: 'event1', title: '跨年活动', allDay: true, description: '不进宿主' },
          displayDate: '2024-12-31',
          displayEndDate: '2025-01-02',
          completed: false,
        }] } }
      }
      if (path.includes('/todos?')) {
        return { data: [{ date: '2025-01-01', title: '核对清单', done: false, time: '12:00' }] }
      }
      const data = { year: 2025, papers: ['https://www.gov.cn/'], days }
      return { data: { year: 2025, region: 'CN', data, revision: 2 } }
    },
  } as ShellPanelApi
  const { memory, render } = preview(calendarPanel, { date: '2025-01-01', day: '1' }, api)
  const first = await render()
  assert.match(first.json, /正在读取日程/)
  await first.refresh
  const ready = await render()
  assert.equal(ready.refresh, undefined)
  assert.ok(visited.some((path) => path.includes('holiday-years/2024')))
  assert.match(ready.json, /元旦放假/)
  assert.match(ready.json, /核对清单/)
  assert.ok(!memory.get('agenda')?.includes('不进宿主'))
  assert.equal(ready.nodes.filter((n) => n.kind === 'button' && n.marked).length, 2)
  const next = await render('day-2')
  const detail = next.panel.actions?.find((item) => item.id.startsWith('event-'))
  assert.ok(detail?.type === 'open')
  assert.deepEqual(detail.params, { view: 'month', date: '2025-01-02', eventId: 'event1' })
  assert.match(next.json, /跨天/)
  assert.doesNotMatch(next.json, /核对清单/)
  const offline = preview(calendarPanel, {}, { async request() {
    throw new TypeError('offline')
  } } as ShellPanelApi)
  await (await offline.render()).refresh
  assert.match((await offline.render()).json, /点击重试/)
})

test('calendar keeps valid rows on an incomplete reply and reloads without leaking a cancelled selection', async () => {
  let attempts = 0
  const api = {
    async request(path: string) {
      if (path.includes('/todos?')) {
        return { data: [{ date: '2025-02-01', title: '仍可查看', time: '', done: false, private: 'omit' }] }
      }
      if (path.includes('/occurrences?')) {
        if (++attempts === 1) {
          return {}
        }
        return { data: { occurrences: attempts === 2 ? [null, { event: {} }] : [] } }
      }
      return {}
    },
  } as ShellPanelApi
  const { memory, render, controller } = preview(calendarPanel, { date: '2025-02-01' }, api)
  for (const action of [undefined, 'reload']) {
    await (await render(action)).refresh
    const result = await render()
    assert.match(result.json, /仍可查看/)
    assert.match(result.json, /点击重试/)
    assert.doesNotMatch(result.json, /正在读取/)
    assert.doesNotMatch(memory.get('agenda')!, /omit/)
  }
  await (await render('reload')).refresh
  assert.doesNotMatch((await render()).json, /点击重试|正在读取/)
  const saved = memory.get('agenda')
  const pending = await render('next')
  controller.abort()
  await pending.refresh
  assert.equal(memory.get('agenda'), saved)
})

test('todo retries preserve the original key, item and timestamp, then re-read conflicting edits', async () => {
  const today = localDay()
  const item = { ...newItem('task', today), title: '待确认', done: new Date().toISOString() }
  const attempts: unknown[] = []
  let conflict = false
  const api = {
    async invoke(method: string, body: unknown, options: { idempotencyKey?: string }) {
      if (method === 'list') {
        return { version: 1, rows: [{ item: { ...item, title: conflict ? '另一窗口已重命名' : item.title }, revision: 4 }], next: null }
      }
      attempts.push(structuredClone({ body, key: options.idempotencyKey }))
      if (conflict) {
        throw TodoError.TODO_CONFLICT()
      }
      if (attempts.length % 2) {
        throw new TypeError('connection lost')
      }
      return { revision: 5, created: '' }
    },
  } as ShellPanelApi
  const { render } = preview(todoSearch.panel, {}, api)
  assert.match((await render()).json, /待确认/)
  assert.equal((await render('toggle-0')).panel.primary, 'retry')
  assert.match((await render('retry')).json, /已恢复为未完成/)
  assert.deepEqual(attempts[0], attempts[1])
  assert.equal((await render('create')).panel.primary, 'save')
  assert.match((await render('save', { title: ' ' })).json, /200/)
  assert.match((await render('save', { title: '新事项' })).json, /可再次点添加/)
  assert.match((await render('save', { title: '新事项' })).json, /已添加到今天/)
  assert.deepEqual(attempts[2], attempts[3])
  assert.notDeepEqual(attempts[0], attempts[2])
  conflict = true
  const changed = await render('toggle-0')
  assert.match(changed.json, /另一窗口已重命名/)
  assert.doesNotMatch(changed.json, /新事项/)
  assert.equal(attempts.length, 5)
  const offline = await preview(todoSearch.panel).render()
  assert.deepEqual(offline.panel.actions?.map((a) => a.type), ['open'])
})

test('agenda reuses recurring instance and plan-step rules without mutating the source snapshot', async () => {
  const day = '2026-04-05'
  const recurring = { ...newItem('list', day), title: '跑步' }
  const plan = { ...newItem('plan', day), title: '旅行', steps: [{ id: crypto.randomUUID(), date: day, title: '订票', done: '' }] }
  const rows = [plan, recurring].map((item, i) => ({ item, revision: i + 5, created: '' }))
  const lines = agenda(rows, day)
  assert.equal(lines.length, 2)
  const occurrence = taskChange(lines.find((line) => line.title === '跑步')!, day)
  assert.equal(occurrence.item.id, recurring.id + '_' + day)
  assert.equal(occurrence.revision, 0)
  assert.equal(occurrence.seriesRevision, 6)
  assert.ok(occurrence.item.done)
  const step = taskChange(lines.find((line) => line.step)!, day)
  assert.ok(step.item.steps[0]!.done)
  assert.equal(plan.steps[0]!.done, '')
  const edited = [...rows, { ...occurrence, revision: 1, created: '' }]
  assert.equal(agenda(edited, day).filter((line) => line.title === '跑步').length, 1)
  let calls = 0
  const api = {
    async invoke() {
      calls++
      if (calls === 2) {
        throw TodoError.TODO_CONFLICT()
      }
      return { version: calls, rows, next: calls === 1 ? 'cursor' : null }
    },
  } as ShellPanelApi
  assert.deepEqual(await loadTasks(api, new AbortController().signal), rows)
  assert.equal(calls, 3)
})

test('notes read only an explicitly selected body, paginate emoji and skip removed content or attachments', async () => {
  const id = crypto.randomUUID()
  let reads = 0
  const api = {
    async invoke(method: string, args: { preview: string, id?: string }) {
      assert.equal(method, 'list')
      if (args.preview === 'titles') {
        return { titles: [{ id, title: '行程', pinned: true, updated: '2026-10-05' }], more: false, version: 1 }
      }
      assert.equal(args.id, id)
      reads++
      return { note: reads > 1
        ? null
        : { id, title: '行程', blocks: [
            { kind: 'check', text: '订票', checked: true },
            { kind: 'image', text: '图片地址不应显示' },
            { kind: 'paragraph', text: '🚆'.repeat(1000) + '最后一站' },
          ] } }
    },
  } as ShellPanelApi
  const { render } = preview(notesSearch.panel, {}, api)
  assert.match((await render()).json, /置顶/)
  assert.equal(reads, 0)
  const first = await render('read-' + id)
  assert.match(first.json, /☑ 订票/)
  assert.doesNotMatch(first.json, /图片地址不应显示|最后一站|�/)
  const last = await render('more-text')
  assert.match(last.json, /最后一站/)
  assert.equal(reads, 1)
  const open = last.panel.actions?.find((a) => a.id === 'open')
  assert.ok(open?.type === 'open')
  assert.deepEqual(open.params, { noteId: id })
  await render('back')
  assert.match((await render('read-' + id)).json, /已移除/)
  assert.doesNotMatch((await preview(notesSearch.panel).render()).json, /行程/)
})

test('a failed action can be retried until selection changes, then a late failure cannot restore its ticket', async () => {
  const panel: SearchPanel = { view: { kind: 'text', text: '重试' }, actions: [{ id: 'go', type: 'callback', title: '提交' }] }
  let called = 0
  let authorized = true
  const wait = Promise.withResolvers<void>()
  const source: PanelSource = { appId: 'preview', name: '测试', provider: {
    async render({ action, signal }) {
      if (action && ++called === 1) {
        throw new TypeError('network')
      }
      if (action && called === 3) {
        await wait.promise
        signal.throwIfAborted()
      }
      return { panel }
    },
  } }
  const session = createPanelSession({ current: () => authorized, invalidate() {}, async open() {}, async copy() {} })
  const initial = (await session.render(source, ''))!
  await assert.rejects(session.invoke(initial.ticket, 'go', {}), /network/)
  const second = await session.invoke(initial.ticket, 'go', {})
  assert.ok(second?.type === 'render')
  const pending = session.invoke(second.updated.ticket, 'go', {})
  const latest = (await session.render(source, 'new'))!
  wait.resolve()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(await session.invoke(second.updated.ticket, 'go', {}), undefined)
  authorized = false
  session.discardStaleSource()
  authorized = true
  assert.equal(await session.invoke(latest.ticket, 'go', {}), undefined)
  assert.equal(called, 3)
})

test('a late refresh cannot expose the previous account or replace the next selection', async () => {
  let allowed = true
  let invalidations = 0
  const late = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const source: PanelSource = { appId: 'calendar', name: '日历', provider: {
    async render(request) {
      signal = request.signal
      return { panel: { view: { kind: 'text', text: '日历' } }, refresh: late.promise }
    },
  } }
  const session = createPanelSession({ current: () => allowed, invalidate() {
    invalidations++
  }, async open() {}, async copy() {} })
  await session.render(source, '')
  allowed = false
  session.discardStaleSource()
  assert.ok(signal?.aborted)
  late.resolve()
  await late.promise
  assert.equal(invalidations, 0)
})

test('calculator grid handles negative results, continued calculation, failed saves and explicit confirmation only', async () => {
  const memory = new Map<string, string>()
  const saved: unknown[] = []
  let offline = true
  const storage = {
    async get() {
      return saved
    },
    async set() {},
    async prepend(_key: string, value: unknown) {
      if (offline) {
        throw new TypeError('disk full')
      }
      saved.unshift(value)
      return saved
    },
  }
  async function key(id: string) {
    const { panel } = await calculatorPanel.render({ memory, action: 'key-' + id, fields: {}, query: '', storage, signal: new AbortController().signal })
    assert.ok(validPanel(panel))
    return panel.actions?.find((a) => a.type === 'copy')?.value
  }
  await key('2')
  await key('minus')
  await key('1')
  assert.equal(await key('4'), '-12')
  assert.equal(saved.length, 0)
  await assert.rejects(key('equals'), /disk full/)
  offline = false
  assert.equal(await key('equals'), '-12')
  assert.equal(memory.get('keypad'), '(-12)')
  assert.equal(await key('delete'), '-1')
  await key('plus')
  await key('3')
  assert.equal(saved.length, 1)
  assert.equal(await key('equals'), '2')
  assert.equal(saved.length, 2)
  await key('equals')
  assert.equal(saved.length, 2)
})
