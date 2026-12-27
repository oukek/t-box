import type { ShellPanelApi, ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { PanelPresentation } from '../src/core/search-panels/session'
import type { PanelSource } from '../src/core/search-panels/sources'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validPanelMenu } from '@t-box/app-contracts'
import { calculatorPanel } from '../../apps/calculator/shell/src/searchPanel'
import { conferenceLink } from '../../apps/calendar/shell/src/islandAgenda'
import { calendarPanel } from '../../apps/calendar/shell/src/searchPanel'
import { validate } from '../../apps/notes/contracts/src/model'
import { notesSearch } from '../../apps/notes/shell/src/index'
import { timePanel } from '../../apps/time/shell/src/searchPanel'
import { localDay, newItem } from '../../apps/todo/contracts/src/index'
import { todoSearch } from '../../apps/todo/shell/src/index'
import { createIslandPanels, islandCatalog } from '../src/core/desktop/quick/islandPanels'
import { validPanel } from '../src/core/search-panels/validate'

function fixture(provider: ShellSearchPanel, api?: ShellPanelApi) {
  const source = { appId: 'demo', name: 'Demo', provider, panelId: 'demo-current', api: () => api! }
  let sources: (PanelSource & { panelId: string })[] = [source]
  const opened: unknown[] = []
  const host = createIslandPanels({ sources: () => sources, refresh() {}, async open(_app, params) {
    opened.push(params)
  } })
  const raw = (slot: string, method: string, id = source.panelId, term = '', size = 'compact') =>
    host.query(slot, JSON.stringify({ method, id, term, size }))
  const load = async (slot = 'a', size = 'compact', query = '') => {
    const result = await raw(slot, 'panel', source.panelId, query, size) as PanelPresentation
    assert.ok(validPanel(result.panel))
    return result
  }
  const invoke = (ticket: string, id: string, slot = 'a', size = 'compact', fields = {}) =>
    raw(slot, 'panelAction', ticket, JSON.stringify({ id, fields }), size)
  const update = async (...args: Parameters<typeof invoke>) => {
    const result = await invoke(...args)
    assert.ok(result && result.type === 'render' && validPanel(result.updated.panel))
    return result.updated
  }
  return { opened, host, raw, load, invoke, update, revoke() {
    sources = []
    host.prune()
  } }
}

test('only valid opted-in modules appear and runtime registrations cannot opt into passive requests', () => {
  assert.equal(validPanelMenu({ island: { symbol: 'timer', label: 'A', script: 'foo' } }), false)
  assert.equal(validPanelMenu({ island: { symbol: 'widget', label: 'A', unknownAction: 'paint' } }), false)
  assert.equal(validPanelMenu({ island: { symbol: 'widget', label: 'A', unknownAction: 'eval' } }), false)
  assert.equal(validPanelMenu({ island: { symbol: 'unknown', label: 'A' } }), false)
  assert.equal(validPanelMenu({ standalone: 'true' }), false)
  const catalog = islandCatalog([calendarPanel, timePanel, notesSearch.panel, todoSearch.panel, { menu: {} }]
    .map((provider, i) => ({ appId: 'different' + i, name: 'test', provider, panelId: 'scope' + i })))
  assert.deepEqual(catalog.map((item) => item.role), ['schedule', 'focus', 'notes', 'tasks'])
  assert.equal(calendarPanel.menu?.standalone, true)
})

test('sibling tickets, memory, cancellation and late replies are isolated', async () => {
  let finish!: () => void
  const provider: ShellSearchPanel = {
    menu: { island: { symbol: 'widget', label: 'Demo' } },
    async render({ memory, signal, action, query, surface, size }) {
      assert.equal(surface, 'island')
      if (query === 'wait') {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        assert.equal(signal.aborted, true)
      }
      if (action) {
        memory.set('count', String(Number(memory.get('count') ?? 0) + 1))
      }
      return { panel: { view: { kind: 'button', action: 'add', text: size + (memory.get('count') ?? 0) }, actions: [{ id: 'add', title: 'add', type: 'callback' }] } }
    },
  }
  const { load, raw, invoke, update, revoke } = fixture(provider)
  const [a, b] = await Promise.all([load(), load('b')])
  assert.ok(!await invoke(a.ticket, 'add', 'b'))
  assert.ok(!await invoke(a.ticket, 'add', 'a', 'detail'))
  assert.ok(!await raw('c', 'panel', undefined, '', 'activity'))
  const changed = await update(a.ticket, 'add')
  assert.match(JSON.stringify(changed.panel), /compact1/)
  assert.ok(!await invoke(a.ticket, 'add'))
  assert.match(JSON.stringify((await update(b.ticket, 'add', 'b')).panel), /compact1/)
  const late = raw('c', 'panel', undefined, 'wait')
  revoke()
  finish()
  assert.ok(!await late)
  assert.ok(!await invoke(changed.ticket, 'add'))
})

test('notes retain unsent input and retry with an identical validated body and key', async () => {
  const attempts: unknown[] = []
  const api = { async invoke(method: string, body: { item: unknown }, options: { idempotencyKey: string }) {
    assert.equal(method, 'save')
    validate(body.item)
    attempts.push([body, options.idempotencyKey])
    if (attempts.length === 1) {
      throw new Error('timeout')
    }
    return { revision: 1 }
  } } as unknown as ShellPanelApi
  const { load, raw, update } = fixture(notesSearch.panel, api)
  const fields = { note: '记录标题\n需要保存的正文' }
  const editing = await load('note', 'detail', 'compose')
  const retry = await update(editing.ticket, 'save-note', 'note', 'detail', fields)
  assert.match(JSON.stringify(retry.panel), /需要保存的正文/)
  await raw('note', 'panelCancel')
  const reopened = await load('new-slot', 'detail', 'compose')
  assert.doesNotMatch(JSON.stringify(reopened.panel), /需要保存的正文/)
  const saved = await update(reopened.ticket, 'save-note', 'new-slot', 'detail', fields)
  assert.deepEqual(attempts[0], attempts[1])
  assert.match(JSON.stringify(saved.panel), /已保存/)
  assert.doesNotMatch(JSON.stringify(saved.panel), /需要保存的正文/)
  const another = await update(saved.ticket, 'new-note', 'new-slot', 'detail')
  await update(another.ticket, 'save-note', 'new-slot', 'detail', fields)
  assert.notDeepEqual(attempts[1], attempts[2])
})

test('a revoked detail panel cannot resume a previous save even for identical text', async () => {
  const keys: string[] = []
  const api = { async invoke(_method: string, _body: unknown, options: { idempotencyKey: string }) {
    keys.push(options.idempotencyKey)
    throw new Error('unconfirmed')
  } } as unknown as ShellPanelApi
  const { load, update, host } = fixture(notesSearch.panel, api)
  for (const id of ['one', 'two']) {
    const form = await load(id, 'detail', 'compose')
    await update(form.ticket, 'save-note', id, 'detail', { note: '需要确认' })
    host.clear()
  }
  assert.equal(new Set(keys).size, 2)
})

test('completion disappears immediately, undo uses the saved revision', async () => {
  const row = { item: { ...newItem('task', localDay()), title: '确认样稿' }, revision: 1, created: '' }
  const changes: number[] = []
  const api = { async invoke(method: string, body: { revision: number }) {
    if (method === 'list') {
      return { rows: [row], version: 1, next: null }
    }
    changes.push(body.revision)
    return { revision: body.revision + 1, created: '' }
  } } as unknown as ShellPanelApi
  const { load, update } = fixture(todoSearch.panel, api)
  const before = await load()
  const done = await update(before.ticket, 'toggle-0')
  assert.doesNotMatch(JSON.stringify(done.panel), /确认样稿/)
  const restored = await update(done.ticket, 'undo')
  assert.match(JSON.stringify(restored.panel), /确认样稿/)
  assert.deepEqual(changes, [1, 2])
})

test('conference links stay outside the presentation until an explicit single-use action', async () => {
  for (const text of ['http://zoom.us/j/123', 'https://zoom.us.evil.test/j/123', 'https://name@zoom.us/j/123', 'https://meet.google.com/a', 'https://teams.microsoft.com:9000/meet/test', 'https://zoom.us/redirect?to=X']) {
    assert.equal(conferenceLink(text), undefined)
  }
  const link = 'https://us04web.zoom.us/j/12345678?pwd=hidden'
  const api = { async request() {
    return { data: { occurrences: [{ event: { id: 'meeting', kind: 'event', title: '会议', description: link }, startAt: new Date(Date.now() + 120000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() }] } }
  } } as unknown as ShellPanelApi
  const { load, invoke } = fixture(calendarPanel, api)
  const item = await load('live', 'activity')
  assert.equal(item.activity?.action, 'join')
  assert.doesNotMatch(JSON.stringify(item), /hidden/)
  assert.deepEqual(await invoke(item.ticket, 'join', 'live', 'activity'), { type: 'external', url: link })
  assert.ok(!await invoke(item.ticket, 'join', 'live', 'activity'))
})

test('a focus interval uses the time app API, survives reattachment and resumes by revision', async () => {
  let timer: Record<string, unknown> | undefined
  const calls: string[] = []
  const api = { async request(path: string, input: { method?: string, body?: Record<string, unknown> }) {
    if (!input.method) {
      return { data: { timers: timer ? [timer] : [], serverNow: new Date().toISOString() } }
    }
    const action = String(input.body?.action ?? 'create')
    calls.push(action)
    if (action === 'create') {
      assert.equal(path, '/time/timers')
      timer = { ...input.body, id: crypto.randomUUID(), revision: 1 }
    } else {
      assert.equal(input.body?.revision, timer?.revision)
      timer!.revision = Number(timer!.revision) + 1
    }
    const paused = action === 'pause'
    Object.assign(timer!, { status: paused ? 'paused' : 'running', remainingMs: 1500000, deadline: paused ? null : new Date(Date.now() + 1500000).toISOString() })
    return { data: timer }
  } } as unknown as ShellPanelApi
  const { load, raw, update } = fixture(timePanel, api)
  const start = await update((await load()).ticket, 'start')
  assert.ok(start.activity && start.activity.endsAt > Date.now())
  await raw('a', 'panelCancel')
  const paused = await update((await load()).ticket, 'pause')
  assert.equal(paused.activity?.endsAt, 0)
  const resumed = await update(paused.ticket, 'resume')
  assert.ok(resumed.activity?.remindAt)
  assert.deepEqual(calls, ['create', 'pause', 'resume'])
})

test('an offline focus panel uses the saved deadline without replaying a write', async () => {
  const end = Date.now() + 73_000
  const timer = {
    id: crypto.randomUUID(),
    label: '专注 · 25 分钟',
    durationSeconds: 1500,
    status: 'running',
    revision: 3,
    remainingMs: 1_500_000,
    deadline: new Date(end).toISOString(),
  }
  const storage = {
    async get() {
      return { timers: [timer], offset: 0 }
    },
    async set() {
      throw new Error('Unexpected offline write')
    },
    async prepend() {
      return []
    },
  }
  const render = () => timePanel.render({
    query: '',
    fields: {},
    surface: 'island',
    size: 'activity',
    storage,
    memory: new Map(),
    signal: new AbortController().signal,
  })
  const cached = await render()
  assert.equal(cached.activity?.endsAt, end)
  assert.match(JSON.stringify(cached.panel), /离线/)
  assert.ok(!cached.panel.actions?.some(({ id }) => id === 'start' || id === 'pause'))
  timer.deadline = new Date(Date.now() - 1000).toISOString()
  const expired = await render()
  assert.equal(expired.activity, undefined)
  assert.match(JSON.stringify(expired.panel), /00:00/)
})

test('the standalone calendar inside an island stack keeps independent month navigation and tickets', async () => {
  const api = { async request() {
    return { data: { occurrences: [] } }
  } } as unknown as ShellPanelApi
  const month = fixture(calendarPanel, api)
  const first = await month.load('full', 'menu')
  assert.ok(first.panel.actions.some((item) => item.id === 'create'))
  const next = await month.update(first.ticket, 'next', 'full', 'menu')
  assert.notDeepEqual(next.panel.view, first.panel.view)
  assert.ok(!await month.invoke(next.ticket, 'today', 'full', 'compact'))
  const agenda = await month.load('compact', 'compact')
  assert.ok(!agenda.panel.actions.some((item) => item.id === 'next'))
  month.revoke()
  assert.ok(!await month.invoke(next.ticket, 'today', 'full', 'menu'))
  assert.ok(!await fixture(notesSearch.panel).raw('notes', 'panel', undefined, '', 'menu'))
})

test('island text receivers opt in, prefill drafts without writes and reject unknown mini effects', async () => {
  const island = { label: 'Example', symbol: 'widget', accepts: ['url', 'text'], mini: { text: 'A', progress: 50, effect: 'pulse' } }
  assert.equal(validPanelMenu({ island }), true)
  assert.equal(validPanelMenu({ island: { ...island, accepts: ['clipboard'] } }), false)
  assert.equal(validPanelMenu({ island: { ...island, mini: { text: 'A', progress: 101 } } }), false)
  assert.equal(validPanelMenu({ island: { ...island, mini: { text: 'A', effect: 'js' } } }), false)
  const { load } = fixture(notesSearch.panel)
  const text = '测试投递'.repeat(60)
  const { panel } = await load('drop', 'detail', text)
  assert.ok(JSON.stringify(panel).includes(text))
})

test('dropped formulas and todos open only the chosen preview without writing', async () => {
  const math = fixture(calculatorPanel)
  const output = await math.load('math', 'detail', '=（12+7）*2')
  assert.match(JSON.stringify(output.panel), /"value":"38"/)
  assert.equal(math.opened.length, 0)
  const tasks = fixture(todoSearch.panel, { invoke() {
    assert.fail('no write during preview')
  } } as unknown as ShellPanelApi)
  const task = await tasks.load('task', 'detail', '核对会议室')
  assert.match(JSON.stringify(task.panel), /"value":"核对会议室"/)
  assert.equal(task.panel.primary, 'save')
  assert.equal(tasks.opened.length, 0)
})
